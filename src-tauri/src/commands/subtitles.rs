//! Commands for the Python subtitle backend (SRT parsing and persistence) and
//! live subtitles.

use super::blocking;
use crate::error::{AppError, AppResult};
use crate::services::embedded_subtitles;
use crate::services::live_subtitles::{LiveOptions, LiveStatus};
use crate::state::{lock_player, lock_settings, AppState};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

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

/// Copies a text subtitle track out of the open movie and returns the SRT path.
#[tauri::command]
pub async fn subtitle_extract_embedded(app: AppHandle, track_id: i64) -> AppResult<String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let (player, movie_path, movie_id) = {
            let slot = lock_player(&state);
            (slot.player.clone(), slot.file_path.clone(), slot.movie_id)
        };
        let (Some(player), Some(movie_path), Some(movie_id)) = (player, movie_path, movie_id)
        else {
            return Err(AppError::player_not_ready("No movie is open in the player."));
        };
        let (stream_index, codec) = player.embedded_subtitle_source(track_id)?;
        if embedded_subtitles::is_picture_codec(&codec) {
            return Err(AppError::new(
                "PICTURE_SUBTITLE",
                "These subtitles are pictures, not text. Use Find Subtitles to get a text version.",
            ));
        }
        let folder = state.db_path.with_file_name("subtitles");
        let output = folder
            .join(format!("movie-{movie_id}"))
            .join(format!("embedded-{stream_index}.srt"));
        embedded_subtitles::extract(&movie_path, stream_index, &output)?;
        Ok(output.to_string_lossy().into_owned())
    })
    .await
}

/// Starts live subtitles for the open movie with the options from Settings.
/// Also used to apply changed options or another audio track.
pub fn start_live_subtitles(state: &AppState) -> AppResult<()> {
    let (player, movie_path) = {
        let slot = lock_player(state);
        (slot.player.clone(), slot.file_path.clone())
    };
    let (Some(player), Some(movie_path)) = (player, movie_path) else {
        return Err(AppError::player_not_ready("No movie is open in the player."));
    };
    let options = {
        let settings = lock_settings(state);
        LiveOptions {
            movie_path,
            language: Some(settings.live_subtitle_language.clone())
                .filter(|language| language != "auto"),
            quality: settings.live_subtitle_quality.clone(),
        }
    };
    state.live_subtitles.start(player, options)
}

#[tauri::command]
pub async fn live_subtitles_start(app: AppHandle) -> AppResult<()> {
    blocking(move || start_live_subtitles(&app.state::<AppState>())).await
}

/// Turns live subtitles off and returns to the subtitle selected before.
#[tauri::command]
pub async fn live_subtitles_stop(app: AppHandle) -> AppResult<()> {
    blocking(move || {
        app.state::<AppState>().live_subtitles.stop(true);
        Ok(())
    })
    .await
}

#[tauri::command]
pub fn live_subtitles_status(state: State<'_, AppState>) -> LiveStatus {
    state.live_subtitles.status()
}
