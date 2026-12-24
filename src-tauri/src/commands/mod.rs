pub mod movies;
pub mod player;
pub mod settings;

use crate::error::{AppError, AppResult};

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
