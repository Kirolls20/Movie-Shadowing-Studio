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
//! is hidden. The surface is shown when MPV reports a configured video output
//! and hidden again on end of file, errors and when the movie closes.

use crate::error::{AppError, AppResult};

#[cfg(windows)]
mod platform {
    use super::*;
    use std::ffi::c_void;
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, SetWindowPos, ShowWindow, HWND_TOP, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_HIDE, WS_CHILD, WS_CLIPCHILDREN,
        WS_CLIPSIBLINGS,
    };

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// Creates a hidden container window as a child of `parent_hwnd`.
    pub fn create_child_container(parent_hwnd: isize) -> AppResult<isize> {
        let class = wide("STATIC");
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
pub use platform::{create_child_container, destroy, set_bounds, set_visible};

#[cfg(not(windows))]
mod stub {
    use super::*;

    pub fn create_child_container(_parent_hwnd: isize) -> AppResult<isize> {
        Err(AppError::internal(
            "Embedded video is only supported on Windows.",
        ))
    }
    pub fn set_bounds(_hwnd: isize, _x: i32, _y: i32, _width: i32, _height: i32) {}
    pub fn set_visible(_hwnd: isize, _visible: bool) {}
    pub fn destroy(_hwnd: isize) {}
}

#[cfg(not(windows))]
pub use stub::{create_child_container, destroy, set_bounds, set_visible};
