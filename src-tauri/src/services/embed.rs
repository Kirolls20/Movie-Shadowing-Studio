//! Native video surface for MPV.
//!
//! The app creates a child window inside the Tauri main window and MPV creates
//! its own rendering window inside it (`--wid`).
//!
//! The window is kept at the TOP of the z-order, above WebView2. WebView2 in
//! windowed mode composes through DWM against the top-level window, so its
//! transparent pixels show the desktop behind the window, never a sibling
//! child window placed below it. A surface below WebView2 is therefore
//! invisible. The window is sized to exactly the video rectangle reported by
//! the player page, so the picture appears inside the layout while every HTML
//! control (header, seek bar, buttons) stays outside that rectangle.
//!
//! Because the native surface covers the WebView inside the video rectangle,
//! HTML overlays (loading, error, finished) are only visible while the surface
//! is hidden. Floating controls use cutouts instead: rounded holes in the
//! window region through which the WebView is visible and clickable. MPV keeps
//! its full size, so showing controls never rescales the picture. The surface is shown when MPV reports a configured video output
//! and hidden again on end of file, errors and when the movie closes.

use crate::error::{AppError, AppResult};
use serde::Deserialize;

/// A rounded hole in the video surface (physical pixels, relative to it).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cutout {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub radius: i32,
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::ffi::c_void;
    use std::sync::Once;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::{
        CombineRgn, CreateRectRgn, CreateRoundRectRgn, DeleteObject, GetStockObject, SetWindowRgn,
        BLACK_BRUSH, RGN_DIFF,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, RegisterClassW, SetWindowPos, ShowWindow,
        HTTRANSPARENT, HWND_TOP, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_HIDE,
        WM_NCHITTEST, WNDCLASSW, WS_CHILD, WS_CLIPCHILDREN, WS_CLIPSIBLINGS,
    };

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    const CLASS_NAME: &str = "MovieShadowingStudioVideo";
    static REGISTER: Once = Once::new();

    unsafe extern "system" fn window_proc(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if message == WM_NCHITTEST {
            return HTTRANSPARENT as LRESULT;
        }
        DefWindowProcW(hwnd, message, wparam, lparam)
    }

    /// The window paints black, so growing it never flashes a light background
    /// before MPV has drawn the next frame.
    fn register_class() {
        REGISTER.call_once(|| {
            let name = wide(CLASS_NAME);
            unsafe {
                let mut class: WNDCLASSW = std::mem::zeroed();
                class.lpfnWndProc = Some(window_proc);
                class.hbrBackground = GetStockObject(BLACK_BRUSH) as _;
                class.lpszClassName = name.as_ptr();
                RegisterClassW(&class);
            }
        });
    }

    /// Creates a hidden container window as a child of `parent_hwnd`.
    pub fn create_child_container(parent_hwnd: isize) -> AppResult<isize> {
        register_class();
        let class = wide(CLASS_NAME);
        let title = wide("");
        let style = WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS;
        let null_menu: isize = 0;
        let null_instance: isize = 0;
        let hwnd = unsafe {
            CreateWindowExW(
                0,
                class.as_ptr(),
                title.as_ptr(),
                style,
                0,
                0,
                16,
                16,
                parent_hwnd as HWND,
                null_menu as _,
                null_instance as _,
                std::ptr::null::<c_void>(),
            )
        };
        if hwnd as isize == 0 {
            return Err(AppError::internal(
                "Could not create the embedded video window.",
            ));
        }
        // Keep the surface above WebView2 and hidden until a picture is ready.
        unsafe {
            SetWindowPos(
                hwnd,
                HWND_TOP,
                0,
                0,
                16,
                16,
                SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
            );
        }
        Ok(hwnd as isize)
    }

    /// Moves and resizes the surface (physical pixels, relative to the client
    /// area of the main window) and keeps it above WebView2.
    pub fn set_bounds(hwnd: isize, x: i32, y: i32, width: i32, height: i32) {
        unsafe {
            SetWindowPos(
                hwnd as HWND,
                HWND_TOP,
                x,
                y,
                width.max(1),
                height.max(1),
                SWP_NOACTIVATE,
            );
        }
    }

    /// Replaces the holes in the surface. An empty list shows it completely.
    pub fn set_cutouts(hwnd: isize, cutouts: &[Cutout]) {
        unsafe {
            if cutouts.is_empty() {
                SetWindowRgn(hwnd as HWND, std::ptr::null_mut(), 1);
                return;
            }
            // Larger than any display: resizing never needs a new region.
            let region = CreateRectRgn(0, 0, 32_000, 32_000);
            for cutout in cutouts {
                let hole = CreateRoundRectRgn(
                    cutout.x,
                    cutout.y,
                    cutout.x + cutout.width + 1,
                    cutout.y + cutout.height + 1,
                    cutout.radius * 2,
                    cutout.radius * 2,
                );
                CombineRgn(region, region, hole, RGN_DIFF);
                DeleteObject(hole as _);
            }
            // Windows owns the region after a successful call.
            if SetWindowRgn(hwnd as HWND, region, 1) == 0 {
                DeleteObject(region as _);
            }
        }
    }

    /// Shows or hides the surface without changing focus.
    pub fn set_visible(hwnd: isize, visible: bool) {
        unsafe {
            if visible {
                SetWindowPos(
                    hwnd as HWND,
                    HWND_TOP,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
                );
            } else {
                ShowWindow(hwnd as HWND, SW_HIDE);
            }
        }
    }

    pub fn destroy(hwnd: isize) {
        unsafe {
            let _ = DestroyWindow(hwnd as HWND);
        }
    }
}

#[cfg(windows)]
pub use platform::{create_child_container, destroy, set_bounds, set_cutouts, set_visible};

#[cfg(not(windows))]
mod stub {
    use super::*;

    pub fn create_child_container(_parent_hwnd: isize) -> AppResult<isize> {
        Err(AppError::internal(
            "Embedded video is only supported on Windows.",
        ))
    }
    pub fn set_bounds(_hwnd: isize, _x: i32, _y: i32, _width: i32, _height: i32) {}
    pub fn set_cutouts(_hwnd: isize, _cutouts: &[Cutout]) {}
    pub fn set_visible(_hwnd: isize, _visible: bool) {}
    pub fn destroy(_hwnd: isize) {}
}

#[cfg(not(windows))]
pub use stub::{create_child_container, destroy, set_bounds, set_cutouts, set_visible};
