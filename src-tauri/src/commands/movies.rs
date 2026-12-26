use super::blocking;
use crate::error::{AppError, AppResult};
use crate::services::library::{entry_to_dto, import_movie as import_movie_core, MovieDto};
use crate::state::{lock_player, lock_settings, AppState};
use std::path::Path;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

/// Opens the native Windows file picker and returns the selected path.
#[tauri::command]
pub async fn pick_movie_file(app: AppHandle) -> AppResult<Option<String>> {
    blocking(move || {
        let picked = app
            .dialog()
            .file()
            .set_title("Import a movie")
            .add_filter("Video files", &["mp4", "mkv", "avi", "mov"])
            .blocking_pick_file();
        Ok(picked
            .and_then(|file| file.into_path().ok())
            .map(|path| path.to_string_lossy().into_owned()))
    })
    .await
}

/// Validates a local video file, reads metadata, stores it in SQLite and
/// returns the library entry. The original file is never copied or modified.
#[tauri::command]
pub async fn import_movie(app: AppHandle, path: String) -> AppResult<MovieDto> {
    blocking(move || {
        let state = app.state::<AppState>();
        let movie = import_movie_core(&state.db, &state.thumbnails_dir, &path)?;
        let entry = state
            .db
            .get_entry(movie.id)?
            .ok_or_else(|| AppError::movie_not_found(movie.id))?;
        Ok(entry_to_dto(entry))
    })
    .await
}

#[tauri::command]
pub async fn movies_list(app: AppHandle) -> AppResult<Vec<MovieDto>> {
    blocking(move || {
        let state = app.state::<AppState>();
        let entries = state.db.list_library()?;
        Ok(entries.into_iter().map(entry_to_dto).collect())
    })
    .await
}

/// Removes a movie from the library. The original media file stays on disk.
#[tauri::command]
pub async fn remove_movie(app: AppHandle, id: i64) -> AppResult<()> {
    blocking(move || {
        let state = app.state::<AppState>();
        let Some(existing) = state.db.get_movie(id)? else {
            return Ok(());
        };
        let thumbnail = state.db.remove_movie(id)?;

        // Delete only the app-generated thumbnail, never the movie itself.
        if let Some(thumbnail) = thumbnail {
            if thumbnail != existing.file_path && Path::new(&thumbnail).is_file() {
                let _ = std::fs::remove_file(thumbnail);
            }
        }

        // Stop playback if this movie is the one currently open.
        let (player, hwnd) = {
            let mut slot = lock_player(&state);
            if slot.movie_id == Some(id) {
                let player = slot.player.clone();
                slot.movie_id = None;
                slot.title = None;
                slot.file_path = None;
                slot.last_position_ms = 0;
                slot.duration_ms = None;
                slot.last_error = None;
                slot.container_visible = false;
                (player, slot.container_hwnd)
            } else {
                (None, None)
            }
        };
        if let Some(hwnd) = hwnd {
            let _ = crate::commands::on_main(&app, move || {
                crate::services::embed::set_visible(hwnd, false)
            });
        }
        if let Some(player) = player {
            let _ = player.stop();
        }

        // Clear the "last opened movie" setting if it points at this movie.
        let mut settings = lock_settings(&state);
        if settings.last_opened_movie_id == Some(id) {
            settings.last_opened_movie_id = None;
            let _ = state.settings_store.save(&settings);
        }
        Ok(())
    })
    .await
}
