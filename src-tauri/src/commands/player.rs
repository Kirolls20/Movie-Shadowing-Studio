use super::blocking;
use crate::error::{AppError, AppResult};
use crate::services::embed::{create_child_container, set_bounds, set_visible};
use crate::services::mpv::{locate_mpv, MpvPlayer, SpawnOptions};
use crate::state::{lock_player, lock_settings, AppState, PlayerStateDto};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

fn resolve_mpv_for_app(app: &AppHandle, configured: Option<&str>) -> AppResult<PathBuf> {
    let resource_dir = app.path().resource_dir().ok();
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(|parent| parent.to_path_buf()));
    locate_mpv(configured, resource_dir.as_deref(), exe_dir.as_deref()).map(|location| location.path)
}

/// Returns the app-owned child window that hosts the MPV video surface.
fn ensure_container(app: &AppHandle, state: &AppState) -> AppResult<isize> {
    let mut slot = lock_player(state);
    if let Some(hwnd) = slot.container_hwnd {
        return Ok(hwnd);
    }
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| AppError::internal("The main window was not found."))?;
    let hwnd = window.hwnd().map_err(|e| {
        AppError::internal(format!(
            "Could not read the handle of the main window: {e}"
        ))
    })?;
    let parent = hwnd.0 as isize;
    let container = create_child_container(parent)?;
    if let Some((x, y, width, height)) = slot.pending_bounds {
        set_bounds(container, x, y, width, height);
    }
    slot.container_hwnd = Some(container);
    Ok(container)
}

fn with_player<T, F>(state: &AppState, action: F) -> AppResult<T>
where
    F: FnOnce(&MpvPlayer) -> AppResult<T>,
{
    let player = lock_player(state)
        .player
        .clone()
        .ok_or_else(|| AppError::player_not_ready("No movie is open in the player."))?;
    action(&player)
}

#[tauri::command]
pub async fn player_state(app: AppHandle) -> AppResult<PlayerStateDto> {
    blocking(move || {
        let state = app.state::<AppState>();
        Ok(state.player_state())
    })
    .await
}

/// Opens a library movie in MPV, resuming from the saved position when it is
/// in the middle of the movie. Starts MPV on first use.
#[tauri::command]
pub async fn player_open(app: AppHandle, movie_id: i64) -> AppResult<PlayerStateDto> {
    blocking(move || {
        let state = app.state::<AppState>();
        let movie = state
            .db
            .get_movie(movie_id)?
            .ok_or_else(|| AppError::movie_not_found(movie_id))?;
        if !Path::new(&movie.file_path).is_file() {
            return Err(AppError::file_not_found(format!(
                "The movie file is missing on disk: {}",
                movie.file_path
            )));
        }

        let container = ensure_container(&app, &state)?;
        let settings = lock_settings(&state).clone();

        // Spawn MPV outside the player lock: spawn performs IPC requests and
        // initial property events arrive on the reader thread meanwhile.
        let existing = {
            let slot = lock_player(&state);
            slot.player.clone().filter(|player| player.is_alive())
        };
        let player = match existing {
            Some(player) => player,
            None => {
                let exe = resolve_mpv_for_app(&app, settings.mpv_path.as_deref())?;
                let event_app = app.clone();
                let spawned = MpvPlayer::spawn(
                    &exe,
                    SpawnOptions {
                        embed_hwnd: Some(container),
                        log_file: Some(state.logs_dir.join("mpv.log")),
                        extra_args: Vec::new(),
                    },
                    move |event| crate::state::handle_mpv_event(&event_app, &event),
                )?;
                let version = spawned
                    .get_property("mpv-version")
                    .ok()
                    .and_then(|value| value.as_str().map(|text| text.to_string()));
                {
                    let mut slot = lock_player(&state);
                    slot.player = Some(spawned.clone());
                    slot.mpv_path = Some(exe.to_string_lossy().into_owned());
                    slot.mpv_version = version;
                }
                spawned
            }
        };

        // Resume from the saved position unless the movie was (nearly) finished.
        let mut start_ms = state
            .db
            .get_progress(movie_id)?
            .map(|progress| progress.position_ms)
            .unwrap_or(0);
        if let Some(duration) = movie.duration_ms {
            if duration > 0 && start_ms >= duration.saturating_sub(2000) {
                start_ms = 0;
            }
        }
        start_ms = start_ms.max(0);

        {
            let mut slot = lock_player(&state);
            slot.movie_id = Some(movie_id);
            slot.title = Some(movie.title.clone());
            slot.file_path = Some(movie.file_path.clone());
            slot.last_position_ms = start_ms;
            slot.last_saved_at = None;
            slot.duration_ms = movie.duration_ms;
            slot.last_error = None;
        }

        {
            let mut current = lock_settings(&state);
            if current.last_opened_movie_id != Some(movie_id) {
                current.last_opened_movie_id = Some(movie_id);
                let _ = state.settings_store.save(&current);
            }
        }

        set_visible(container, true);
        lock_player(&state).container_visible = true;

        let open_result = (|| -> AppResult<()> {
            player.set_speed(settings.default_playback_speed)?;
            player.open(&movie.file_path, start_ms)
        })();
        if let Err(error) = open_result {
            let mut slot = lock_player(&state);
            slot.last_error = Some(error.message.clone());
            set_visible(container, false);
            slot.container_visible = false;
            return Err(error);
        }

        Ok(state.player_state())
    })
    .await
}

/// Stops playback, hides the video surface and saves the position.
/// The MPV process stays alive (idle) so reopening is fast.
#[tauri::command]
pub async fn player_close(app: AppHandle) -> AppResult<()> {
    blocking(move || {
        let state = app.state::<AppState>();
        let (player, movie_id, position) = {
            let mut slot = lock_player(&state);
            let movie_id = slot.movie_id.take();
            let position = slot.last_position_ms;
            let player = slot.player.clone();
            slot.title = None;
            slot.file_path = None;
            slot.duration_ms = None;
            slot.last_error = None;
            slot.last_position_ms = 0;
            slot.last_saved_at = None;
            if let Some(hwnd) = slot.container_hwnd {
                set_visible(hwnd, false);
                slot.container_visible = false;
            }
            (player, movie_id, position)
        };
        if let Some(id) = movie_id {
            if position > 0 {
                let _ = state.db.upsert_progress(id, position);
            }
        }
        if let Some(player) = player {
            let _ = player.stop();
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn player_play(app: AppHandle) -> AppResult<()> {
    blocking(move || {
        let state = app.state::<AppState>();
        with_player(&state, |player| player.play())
    })
    .await
}

#[tauri::command]
pub async fn player_pause(app: AppHandle) -> AppResult<()> {
    blocking(move || {
        let state = app.state::<AppState>();
        with_player(&state, |player| player.pause())
    })
    .await
}

/// Toggles pause. Returns the new paused state.
#[tauri::command]
pub async fn player_toggle_pause(app: AppHandle) -> AppResult<bool> {
    blocking(move || {
        let state = app.state::<AppState>();
        with_player(&state, |player| player.toggle_pause())
    })
    .await
}

#[tauri::command]
pub async fn player_seek(app: AppHandle, position_ms: i64) -> AppResult<()> {
    blocking(move || {
        let state = app.state::<AppState>();
        with_player(&state, |player| {
            let snapshot = player.snapshot();
            let maximum = snapshot.duration_ms.unwrap_or(i64::MAX).max(0);
            player.seek_ms(position_ms.clamp(0, maximum))
        })
    })
    .await
}

#[tauri::command]
pub async fn player_set_speed(app: AppHandle, speed: f64) -> AppResult<()> {
    blocking(move || {
        let state = app.state::<AppState>();
        with_player(&state, |player| player.set_speed(speed))
    })
    .await
}

#[tauri::command]
pub async fn player_set_volume(app: AppHandle, volume: f64) -> AppResult<()> {
    blocking(move || {
        let state = app.state::<AppState>();
        with_player(&state, |player| player.set_volume(volume))
    })
    .await
}

#[tauri::command]
pub async fn player_set_subtitle_visibility(app: AppHandle, visible: bool) -> AppResult<()> {
    blocking(move || {
        let state = app.state::<AppState>();
        with_player(&state, |player| player.set_subtitle_visibility(visible))
    })
    .await
}

/// Updates the rectangle (physical pixels, relative to the main window client
/// area) of the native video surface. Called by the player page whenever the
/// video area moves or resizes.
#[tauri::command]
pub async fn player_set_bounds(
    app: AppHandle,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> AppResult<()> {
    blocking(move || {
        let state = app.state::<AppState>();
        let mut slot = lock_player(&state);
        slot.pending_bounds = Some((x, y, width, height));
        if let Some(hwnd) = slot.container_hwnd {
            set_bounds(hwnd, x, y, width, height);
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub fn set_fullscreen(window: tauri::WebviewWindow, enabled: bool) -> AppResult<bool> {
    window.set_fullscreen(enabled).map_err(|error| {
        AppError::internal(format!("Could not change fullscreen mode: {error}"))
    })?;
    Ok(enabled)
}
