//! Cinema Mode helpers that must run outside the WebView.
//!
//! MPV draws the video into a native child window above the WebView, so mouse
//! movement and double-clicks over the picture never reach the React page.
//! While Cinema Mode is active, a small watcher thread polls the Windows
//! cursor and the left mouse button and emits lightweight activity events to
//! the frontend. This lets controls fade back in when the mouse moves and lets
//! a double-click on the video toggle fullscreen.

use super::blocking;
use crate::error::AppResult;
use crate::state::{lock_player, AppState};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

pub const EVENT_CINEMA_ACTIVITY: &str = "cinema:activity";

static ACTIVE: AtomicBool = AtomicBool::new(false);
/// Incremented for every start/stop request. A watcher thread stops as soon as
/// a newer generation exists, so overlapping start/stop calls (for example
/// React StrictMode mounting effects twice) cannot leave a stale thread or an
/// inactive watcher behind.
static GENERATION: AtomicU64 = AtomicU64::new(0);

/// Stops the cursor watcher (called on app exit).
pub fn stop_mouse_watch() {
    GENERATION.fetch_add(1, Ordering::SeqCst);
    ACTIVE.store(false, Ordering::SeqCst);
}

/// Enables or disables the Cinema Mode cursor watcher.
#[tauri::command]
pub async fn cinema_mouse_watch(app: AppHandle, active: bool) -> AppResult<()> {
    let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    ACTIVE.store(active, Ordering::SeqCst);
    if !active {
        return Ok(());
    }
    blocking(move || {
        let thread_app = app.clone();
        if let Ok(handle) = thread::Builder::new()
            .name(format!("cinema-cursor-watch-{generation}"))
            .spawn(move || watch_loop(thread_app, generation))
        {
            watcher_slot().lock().unwrap_or_else(|p| p.into_inner()).replace(handle);
        }
        Ok(())
    })
    .await
}

fn watcher_slot() -> &'static Mutex<Option<thread::JoinHandle<()>>> {
    static SLOT: Mutex<Option<thread::JoinHandle<()>>> = Mutex::new(None);
    &SLOT
}

fn still_active(generation: u64) -> bool {
    ACTIVE.load(Ordering::SeqCst) && GENERATION.load(Ordering::SeqCst) == generation
}

#[cfg(windows)]
fn watch_loop(app: AppHandle, generation: u64) {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetAncestor, GetCursorPos, WindowFromPoint, GA_ROOT,
    };
    use std::time::Instant;

    let mut last_pos: Option<(i32, i32)> = None;
    let mut left_was_down = false;
    let mut last_click: Option<Instant> = None;

    while still_active(generation) {
        let mut point = POINT { x: 0, y: 0 };
        let ok = unsafe { GetCursorPos(&mut point) } != 0;
        if ok {
            let inside_video = |x: i32, y: i32| -> bool {
                let state = app.state::<AppState>();
                let (suppressed, bounds, cutouts) = {
                    let slot = lock_player(&state);
                    (slot.surface_suppressed, slot.pending_bounds, slot.cutouts.clone())
                };
                if suppressed {
                    return false;
                }
                let Some((bx, by, bw, bh)) = bounds else {
                    return false;
                };
                let Some(window) = app.get_webview_window("main") else {
                    return false;
                };
                // Ignore the mouse while another window covers the video.
                let Ok(main_hwnd) = window.hwnd() else {
                    return false;
                };
                let top = unsafe { GetAncestor(WindowFromPoint(POINT { x, y }), GA_ROOT) };
                if top as isize != main_hwnd.0 as isize {
                    return false;
                }
                // inner_position is the client-area origin in physical screen pixels;
                // pending_bounds is relative to that client area in the same units.
                let Ok(origin) = window.inner_position() else {
                    return false;
                };
                let rel_x = x - origin.x;
                let rel_y = y - origin.y;
                // Floating controls belong to the WebView, not to the picture.
                let on_controls = cutouts.iter().any(|hole| {
                    let (hx, hy) = (rel_x - bx - hole.x, rel_y - by - hole.y);
                    hx >= 0 && hx < hole.width && hy >= 0 && hy < hole.height
                });
                !on_controls
                    && rel_x >= bx
                    && rel_x < bx + bw
                    && rel_y >= by
                    && rel_y < by + bh
            };

            let moved = last_pos.map_or(true, |(x, y)| x != point.x || y != point.y);
            if moved {
                last_pos = Some((point.x, point.y));
                if inside_video(point.x, point.y) {
                    let _ = app.emit(EVENT_CINEMA_ACTIVITY, "move");
                }
            }

            let left_down =
                (unsafe { GetAsyncKeyState(VK_LBUTTON as i32) } as u16 & 0x8000) != 0;
            if left_down && !left_was_down {
                if inside_video(point.x, point.y) {
                    let now = Instant::now();
                    if let Some(previous) = last_click {
                        if now.duration_since(previous) <= Duration::from_millis(450) {
                            last_click = None;
                            let _ = app.emit(EVENT_CINEMA_ACTIVITY, "doubleClick");
                        } else {
                            last_click = Some(now);
                        }
                    } else {
                        last_click = Some(now);
                    }
                } else {
                    last_click = None;
                }
            }
            left_was_down = left_down;
        }
        thread::sleep(Duration::from_millis(70));
    }
}

#[cfg(not(windows))]
fn watch_loop(_app: AppHandle, generation: u64) {
    while still_active(generation) {
        thread::sleep(Duration::from_millis(200));
    }
}
