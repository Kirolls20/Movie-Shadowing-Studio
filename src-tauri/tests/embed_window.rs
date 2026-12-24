#![cfg(windows)]

use movie_shadowing_studio_lib::services::embed::{
    create_child_container, destroy, set_bounds, set_visible,
};
use windows_sys::Win32::Foundation::HWND;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DestroyWindow, WS_OVERLAPPEDWINDOW,
};

/// Verifies the Win32 child window used to host the embedded MPV surface:
/// create, move/resize, show, hide and destroy.
#[test]
fn creates_moves_shows_and_destroys_the_video_surface() {
    let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
    let zero: isize = 0;
    let parent = unsafe {
        CreateWindowExW(
            0,
            class.as_ptr(),
            std::ptr::null(),
            WS_OVERLAPPEDWINDOW,
            0,
            0,
            640,
            360,
            zero as HWND,
            zero as _,
            zero as _,
            std::ptr::null(),
        )
    };
    assert!(parent as isize != 0, "parent window creation failed");

    let container = create_child_container(parent as isize).expect("container creation failed");
    assert!(container != 0);
    set_bounds(container, 10, 20, 320, 180);
    set_visible(container, true);
    set_visible(container, false);
    destroy(container);

    unsafe {
        let _ = DestroyWindow(parent);
    }
}
