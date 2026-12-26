//! Commands for the Python subtitle backend (SRT parsing and persistence).

use super::blocking;
use crate::error::AppResult;
use crate::state::AppState;
use serde::Serialize;
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleBackendDto {
    /// Local base URL of the FastAPI sidecar, for example `http://127.0.0.1:51234`.
    pub base_url: String,
}

/// Starts the Python subtitle backend on first use and returns its base URL.
#[tauri::command]
pub async fn subtitle_backend_info(app: AppHandle) -> AppResult<SubtitleBackendDto> {
    blocking(move || {
        let state = app.state::<AppState>();
        let base_url = state
            .py_backend
            .ensure_started(&state.db_path, &state.logs_dir)?;
        Ok(SubtitleBackendDto { base_url })
    })
    .await
}
