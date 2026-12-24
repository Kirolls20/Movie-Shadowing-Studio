//! Native video surface for MPV.
//!
//! The app creates a child window inside the Tauri main window. The child
//! window is placed at the bottom of the z-order, below WebView2. The WebView
//! is transparent, and the player page leaves a transparent "hole" over the
//! video area, so the MPV picture shows through while all UI (controls,
//! overlays) stays on top in React.
//!
//! MPV creates its own rendering window inside this container (`--wid`).

use crate::error::{AppError, AppResult};

#[cfg(windows)]
mod platform {
    use super::*;
    use std::ffi::c_void;
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, SetWindowPos, ShowWindow, HWND_BOTTOM, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOSIZE, SW_SHOWNOACTIVATE, SW_HIDE, WS_CHILD, WS_CLIPCHILDREN,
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
        // Keep the surface below WebView2 and hidden until a movie opens.
        unsafe {
            SetWindowPos(
                hwnd,
                HWND_BOTTOM,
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
    /// area of the main window) and keeps it at the bottom of the z-order.
    pub fn set_bounds(hwnd: isize, x: i32, y: i32, width: i32, height: i32) {
        unsafe {
            SetWindowPos(
                hwnd as HWND,
                HWND_BOTTOM,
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
                    HWND_BOTTOM,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
                );
                ShowWindow(hwnd as HWND, SW_SHOWNOACTIVATE);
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
