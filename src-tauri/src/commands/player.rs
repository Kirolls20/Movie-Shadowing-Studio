use super::{blocking, on_main};
use crate::error::{AppError, AppResult};
use crate::services::cropdetect::{detect_black_bars, CropDetection};
use crate::services::display::{SourceVideo, VideoTransform};
use crate::services::embed::{
    create_child_container, set_bounds, set_cutouts, set_visible, Cutout,
};
use crate::services::media::{check_readable, READ_TIMEOUT};
use crate::services::mpv::{
    locate_mpv, CinemaDisplay, CinemaSubtitleStyle, MpvPlayer, SpawnOptions,
};
use crate::services::settings::AppSettings;
use crate::state::{
    lock_player, lock_settings, persist_current_volume, AppState, PlayerStateDto,
};
use serde::Deserialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

fn resolve_mpv_for_app(app: &AppHandle, configured: Option<&str>) -> AppResult<PathBuf> {
    let resource_dir = app.path().resource_dir().ok();
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(|parent| parent.to_path_buf()));
    locate_mpv(configured, resource_dir.as_deref(), exe_dir.as_deref()).map(|location| location.path)
}

/// Returns the app-owned child window that hosts the MPV video surface.
/// The window is created on the GUI thread, and the player lock is not held
/// while waiting for the GUI thread.
fn ensure_container(app: &AppHandle, state: &AppState) -> AppResult<isize> {
    let existing = lock_player(state).container_hwnd;
    if let Some(hwnd) = existing {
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
    let container = on_main(app, move || create_child_container(parent))??;
    lock_player(state).container_hwnd = Some(container);
    let gui_app = app.clone();
    on_main(app, move || place_surface(&gui_app.state::<AppState>()))?;
    Ok(container)
}

/// Builds the MPV subtitle style from Settings.
fn cinema_style(settings: &AppSettings) -> CinemaSubtitleStyle {
    CinemaSubtitleStyle {
        font_family: settings.cinema_subtitle_font_family.clone(),
        font_size: settings.cinema_subtitle_font_size as f64,
        text_color: settings.cinema_subtitle_text_color.clone(),
        background_opacity: settings.cinema_subtitle_background_opacity,
        vertical_position: settings.cinema_subtitle_vertical_position as f64,
        max_width: settings.cinema_subtitle_max_width,
    }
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
pub async fn player_open(
    app: AppHandle,
    movie_id: i64,
    start_at_ms: Option<i64>,
) -> AppResult<PlayerStateDto> {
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

        check_readable(Path::new(&movie.file_path), READ_TIMEOUT)?;

        // Live subtitles belong to the movie that was playing.
        state.live_subtitles.stop(false);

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
        // A saved scene opens at its own time.
        start_ms = start_at_ms.unwrap_or(start_ms).max(0);

        {
            let mut slot = lock_player(&state);
            slot.movie_id = Some(movie_id);
            slot.title = Some(movie.title.clone());
            slot.file_path = Some(movie.file_path.clone());
            slot.last_position_ms = start_ms;
            slot.resume_ms = start_ms;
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

        // The surface stays hidden while the page shows its "Opening…"
        // overlay. `state::handle_mpv_event` shows it when MPV reports a
        // configured video output.
        let open_result = (|| -> AppResult<()> {
            player.set_speed(settings.default_playback_speed)?;
            let _ = player.set_volume(settings.volume);
            // Apply the cinema subtitle appearance before the first frame so
            // subtitles never flash with MPV's default look.
            let _ = player.apply_cinema_subtitle_style(&cinema_style(&settings));
            player.set_bottom_inset(lock_player(&state).bottom_inset);
            // The display mode is a general preference; zoom, position and crop
            // belong to this movie. MPV applies a crop as soon as it knows the
            // size of the video.
            let transform = saved_transform(&state, movie_id).unwrap_or_default();
            let _ = player.apply_cinema_display(&transform.to_display(&settings.cinema_display_mode));
            // Applies the default subtitle language when the file loads.
            player.set_preferred_subtitle_language(Some(settings.subtitle_language.clone()));
            // Restore the subtitle selected for this movie in the last session.
            match state.db.get_selected_subtitle(movie_id) {
                Ok(Some(selected)) => {
                    player.set_pending_subtitle(Some(selected.file_path), selected.offset_ms)
                }
                _ => player.set_pending_subtitle(None, 0),
            }
            player.open(&movie.file_path, start_ms)
        })();
        if let Err(error) = open_result {
            let _ = on_main(&app, move || set_visible(container, false));
            let mut slot = lock_player(&state);
            slot.last_error = Some(error.message.clone());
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
        let (player, movie_id, position, hwnd) = {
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
            let hwnd = slot.container_hwnd;
            (player, movie_id, position, hwnd)
        };
        if let Some(hwnd) = hwnd {
            let _ = on_main(&app, move || set_visible(hwnd, false));
            lock_player(&state).container_visible = false;
        }
        if let Some(id) = movie_id {
            if position > 0 {
                let _ = state.db.upsert_progress(id, position);
            }
        }
        state.live_subtitles.stop(false);
        if let Some(player) = player {
            persist_current_volume(&state);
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

/// Selects an audio track by MPV track id. Playback continues without a seek.
#[tauri::command]
pub async fn player_select_audio(app: AppHandle, track_id: i64) -> AppResult<()> {
    blocking(move || {
        let state = app.state::<AppState>();
        with_player(&state, |player| player.select_audio(track_id))?;
        if state.live_subtitles.is_on() {
            super::subtitles::start_live_subtitles(&state)?;
        }
        Ok(())
    })
    .await
}

/// Applies the Cinema display mode (Fit, Fill Screen, Stretch, Zoom), pan
/// offset and manual crop of encoded black borders to the running player.
/// Playback continues without pausing or seeking.
#[tauri::command]
pub async fn player_set_cinema_display(app: AppHandle, display: CinemaDisplay) -> AppResult<()> {
    blocking(move || {
        let state = app.state::<AppState>();
        with_player(&state, |player| player.apply_cinema_display(&display))
    })
    .await
}

/// Applies cinema subtitle appearance (font, size, color, box, position,
/// maximum width) to the running MPV player.
#[tauri::command]
pub async fn player_set_cinema_subtitle_style(
    app: AppHandle,
    style: CinemaSubtitleStyle,
) -> AppResult<()> {
    blocking(move || {
        let state = app.state::<AppState>();
        with_player(&state, |player| player.apply_cinema_subtitle_style(&style))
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

/// Selects a subtitle track by MPV track id and shows subtitles.
/// `None` turns subtitles off.
#[tauri::command]
pub async fn player_select_subtitle(app: AppHandle, track_id: Option<i64>) -> AppResult<()> {
    blocking(move || {
        let state = app.state::<AppState>();
        // Choosing a track, or none, replaces live subtitles.
        state.live_subtitles.stop(false);
        with_player(&state, |player| player.select_subtitle(track_id))
    })
    .await
}

/// Loads an external subtitle file (SRT, ASS, SSA, VTT, SUB) into the running
/// player and selects it. Only existing subtitle files are accepted.
#[tauri::command]
pub async fn player_add_subtitle(app: AppHandle, path: String) -> AppResult<()> {
    blocking(move || {
        let state = app.state::<AppState>();
        state.live_subtitles.stop(false);
        with_player(&state, |player| player.add_subtitle_file(&path))
    })
    .await
}

/// Arms (or clears, with `null`) the automatic pause boundary in media
/// milliseconds. Playback pauses when the MPV position reaches the boundary.
/// Returns the gate token that is reported in the `pauseAtReached` event
/// (0 when the gate is cleared or no player is running).
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn player_set_pause_at(app: AppHandle, target_ms: Option<i64>) -> AppResult<u64> {
    blocking(move || {
        let state = app.state::<AppState>();
        let player = lock_player(&state).player.clone();
        Ok(match player {
            Some(player) => player.set_pause_at(target_ms),
            None => 0,
        })
    })
    .await
}

/// Shifts the subtitles that MPV draws in the video (in seconds; positive
/// values show subtitles later).
#[tauri::command]
pub async fn player_set_subtitle_delay(app: AppHandle, seconds: f64) -> AppResult<()> {
    blocking(move || {
        let state = app.state::<AppState>();
        if state.live_subtitles.keep_delay(seconds) {
            return Ok(());
        }
        with_player(&state, |player| player.set_subtitle_delay(seconds))
    })
    .await
}

/// Re-reads the current external subtitle file from disk.
#[tauri::command]
pub async fn player_reload_subtitle(app: AppHandle) -> AppResult<()> {
    blocking(move || {
        let state = app.state::<AppState>();
        with_player(&state, |player| player.reload_subtitle())
    })
    .await
}

/// Removes a subtitle track from the running player (external files).
#[tauri::command]
pub async fn player_remove_subtitle(app: AppHandle, track_id: i64) -> AppResult<()> {
    blocking(move || {
        let state = app.state::<AppState>();
        with_player(&state, |player| player.remove_subtitle(track_id))
    })
    .await
}

/// Opens the native file picker for subtitle files. It starts in the folder of
/// the movie that is currently open, when there is one.
#[tauri::command]
pub async fn pick_subtitle_file(app: AppHandle) -> AppResult<Option<String>> {
    blocking(move || {
        let state = app.state::<AppState>();
        let start_dir = lock_player(&state)
            .file_path
            .as_ref()
            .and_then(|path| Path::new(path).parent().map(|dir| dir.to_path_buf()));
        let mut dialog = app
            .dialog()
            .file()
            .set_title("Load a subtitle file")
            .add_filter("Subtitle files", &["srt", "ass", "ssa", "vtt", "sub"]);
        if let Some(dir) = start_dir {
            if dir.is_dir() {
                dialog = dialog.set_directory(dir);
            }
        }
        let picked = dialog.blocking_pick_file();
        Ok(picked
            .and_then(|file| file.into_path().ok())
            .map(|path| path.to_string_lossy().into_owned()))
    })
    .await
}

/// Position of the video surface and the controls floating over it, in
/// physical pixels. Cutouts are relative to the surface.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SurfaceLayout {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    #[serde(default)]
    pub cutouts: Vec<Cutout>,
    #[serde(default)]
    pub bottom_inset: i32,
}

/// Moves the native surface to the latest reported layout. GUI thread only.
fn place_surface(state: &AppState) {
    let (hwnd, bounds, cutouts) = {
        let slot = lock_player(state);
        (slot.container_hwnd, slot.pending_bounds, slot.cutouts.clone())
    };
    if let (Some(hwnd), Some((x, y, width, height))) = (hwnd, bounds) {
        set_bounds(hwnd, x, y, width, height);
        set_cutouts(hwnd, &cutouts);
    }
}

/// Updates the native video surface when the video area or the floating
/// controls change. It is a synchronous command on purpose: Tauri runs those
/// in order on the GUI thread, so an older size can never replace a newer one.
#[tauri::command]
pub fn player_set_surface_layout(state: State<'_, AppState>, layout: SurfaceLayout) {
    let player = {
        let mut slot = lock_player(&state);
        slot.pending_bounds = Some((layout.x, layout.y, layout.width, layout.height));
        slot.cutouts = layout.cutouts;
        slot.bottom_inset = layout.bottom_inset;
        slot.player.clone()
    };
    place_surface(&state);
    if let Some(player) = player {
        player.set_bottom_inset(layout.bottom_inset);
    }
}

fn saved_transform(state: &AppState, movie_id: i64) -> AppResult<VideoTransform> {
    let transform = state.db.get_video_transform(movie_id)?;
    Ok(if lock_settings(state).cinema_auto_crop {
        transform
    } else {
        transform.without_automatic_crop()
    })
}

/// Zoom, position and crop saved for a movie.
#[tauri::command]
pub async fn video_transform_get(app: AppHandle, movie_id: i64) -> AppResult<VideoTransform> {
    blocking(move || saved_transform(&app.state::<AppState>(), movie_id)).await
}

#[tauri::command]
pub async fn video_transform_save(
    app: AppHandle,
    movie_id: i64,
    transform: VideoTransform,
) -> AppResult<()> {
    blocking(move || {
        app.state::<AppState>()
            .db
            .save_video_transform(movie_id, &transform)
    })
    .await
}

/// Looks for black borders encoded in the open movie. Takes a few seconds in
/// separate low-priority processes; playback continues undisturbed.
#[tauri::command]
pub async fn video_detect_black_bars(app: AppHandle, movie_id: i64) -> AppResult<CropDetection> {
    blocking(move || {
        let state = app.state::<AppState>();
        let (player, mpv, movie, duration) = {
            let slot = lock_player(&state);
            if slot.movie_id != Some(movie_id) {
                return Err(AppError::player_not_ready("This movie is not open."));
            }
            (
                slot.player.clone(),
                slot.mpv_path.clone(),
                slot.file_path.clone(),
                slot.duration_ms,
            )
        };
        let (Some(player), Some(mpv), Some(movie)) = (player, mpv, movie) else {
            return Err(AppError::player_not_ready("No movie is open in the player."));
        };
        let source = SourceVideo::from_params(&player.get_property("video-params")?)
            .ok_or_else(|| AppError::player_not_ready("The video is not ready yet."))?;
        detect_black_bars(
            Path::new(&mpv),
            Path::new(&movie),
            duration.unwrap_or(0),
            source.width,
            source.height,
        )
    })
    .await
}

/// Hides or restores the MPV surface while an HTML dialog covers the video area.
#[tauri::command]
pub async fn player_set_surface_visible(app: AppHandle, visible: bool) -> AppResult<()> {
    blocking(move || {
        crate::state::set_surface_suppressed(&app, !visible);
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
