pub mod cinema;
pub mod movies;
pub mod player;
pub mod settings;
pub mod subtitles;
pub mod vocabulary;

use crate::error::{AppError, AppResult};
use std::sync::mpsc;
use std::time::Duration;
use tauri::AppHandle;

/// Runs `task` on the Tauri main (GUI) thread and waits for its result.
///
/// Win32 child windows are owned by the thread that created them and must be
/// created, moved and shown on the GUI thread: Windows sends messages to that
/// thread, and a worker thread that never pumps messages deadlocks both
/// threads. Never call this from the main thread itself.
///
pub fn on_main<T, F>(app: &AppHandle, task: F) -> AppResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> T + Send + 'static,
{
    let (sender, receiver) = mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = sender.send(task());
    })
    .map_err(|error| AppError::internal(format!("Could not reach the main thread: {error}")))?;
    receiver
        .recv_timeout(Duration::from_secs(5))
        .map_err(|_| AppError::internal("The main thread did not answer in time."))
}

/// Runs blocking work (database, ffmpeg, MPV IPC) on a worker thread so the
/// Tauri main thread and the React UI stay responsive.
pub async fn blocking<T, F>(task: F) -> AppResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> AppResult<T> + Send + 'static,
{
    match tauri::async_runtime::spawn_blocking(task).await {
        Ok(result) => result,
        Err(error) => Err(AppError::internal(format!(
            "A background task failed: {error}"
        ))),
    }
}
