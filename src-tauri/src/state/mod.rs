use crate::services::db::Database;
use crate::services::embed::Cutout;
use crate::services::live_subtitles::LiveSubtitles;
use crate::services::media::{check_readable, READ_TIMEOUT};
use crate::services::mpv::{MpvPlayer, MpvSnapshot, PlayerEvent};
use crate::services::pybackend::PythonBackend;
use crate::services::settings::{AppSettings, SettingsStore};
use crate::services::subtitles::{AudioTrack, SubtitleTrack};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

pub const EVENT_PLAYER: &str = "player:event";
pub const EVENT_LIVE_SUBTITLES: &str = "live-subtitles:status";
pub const PROGRESS_SAVE_INTERVAL: Duration = Duration::from_millis(2000);
pub const VOLUME_SAVE_INTERVAL: Duration = Duration::from_millis(600);

/// State owned by the Rust side for the MPV player and video surface.
#[derive(Default)]
pub struct PlayerSlot {
    pub player: Option<Arc<MpvPlayer>>,
    pub mpv_path: Option<String>,
    pub mpv_version: Option<String>,
    pub movie_id: Option<i64>,
    pub title: Option<String>,
    pub file_path: Option<String>,
    pub last_position_ms: i64,
    /// Last position before the end. After a read error MPV jumps to the end.
    pub resume_ms: i64,
    pub duration_ms: Option<i64>,
    pub last_saved_at: Option<Instant>,
    pub last_error: Option<String>,
    pub container_hwnd: Option<isize>,
    pub container_visible: bool,
    /// True while an HTML modal/overlay must be visible over the video area
    /// (for example the Find Subtitles dialog).
    pub surface_suppressed: bool,
    pub last_volume_save: Option<Instant>,
    pub pending_bounds: Option<(i32, i32, i32, i32)>,
    /// Holes in the video surface where floating controls are visible.
    pub cutouts: Vec<Cutout>,
    /// Height covered by controls at the bottom of the video surface.
    pub bottom_inset: i32,
}

pub struct AppState {
    pub db: Arc<Database>,
    pub settings_store: SettingsStore,
    pub settings: Mutex<AppSettings>,
    pub data_dir: PathBuf,
    pub thumbnails_dir: PathBuf,
    pub logs_dir: PathBuf,
    pub db_path: PathBuf,
    pub player: Mutex<PlayerSlot>,
    /// Python (FastAPI) sidecar for subtitle parsing and persistence.
    pub py_backend: PythonBackend,
    pub live_subtitles: LiveSubtitles,
}

/// Player state returned to the frontend.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerStateDto {
    pub ready: bool,
    pub mpv_version: Option<String>,
    pub mpv_path: Option<String>,
    pub movie_id: Option<i64>,
    pub title: Option<String>,
    pub file_path: Option<String>,
    /// "idle" | "loading" | "playing" | "paused" | "ended" | "error"
    pub status: String,
    pub position_ms: i64,
    pub duration_ms: Option<i64>,
    pub volume: f64,
    pub speed: f64,
    pub paused: bool,
    pub subtitle_visible: bool,
    pub subtitle_tracks: Vec<SubtitleTrack>,
    pub audio_tracks: Vec<AudioTrack>,
    pub video_ready: bool,
    pub error: Option<String>,
}

impl AppState {
    pub fn player_state(&self) -> PlayerStateDto {
        let slot = lock_player(self);
        let snapshot = slot
            .player
            .as_ref()
            .map(|player| player.snapshot())
            .unwrap_or_else(MpvSnapshot::default);
        let alive = slot
            .player
            .as_ref()
            .map(|player| player.is_alive())
            .unwrap_or(false);
        let status = if slot.last_error.is_some() {
            "error"
        } else if slot.movie_id.is_none() {
            "idle"
        } else if snapshot.ended {
            "ended"
        } else if !snapshot.loaded {
            "loading"
        } else if snapshot.paused {
            "paused"
        } else {
            "playing"
        };
        PlayerStateDto {
            ready: alive,
            mpv_version: slot.mpv_version.clone(),
            mpv_path: slot.mpv_path.clone(),
            movie_id: slot.movie_id,
            title: slot.title.clone(),
            file_path: slot.file_path.clone(),
            status: status.to_string(),
            position_ms: if slot.movie_id.is_some() {
                snapshot.position_ms
            } else {
                0
            },
            duration_ms: snapshot.duration_ms.or(slot.duration_ms),
            volume: snapshot.volume,
            speed: snapshot.speed,
            paused: snapshot.paused,
            subtitle_visible: snapshot.subtitle_visible,
            subtitle_tracks: snapshot.subtitle_tracks.clone(),
            audio_tracks: snapshot.audio_tracks.clone(),
            video_ready: snapshot.video_ready,
            error: slot.last_error.clone(),
        }
    }
}

pub fn lock_player(state: &AppState) -> MutexGuard<'_, PlayerSlot> {
    state
        .player
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub fn lock_settings(state: &AppState) -> MutexGuard<'_, AppSettings> {
    state
        .settings
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Handles events from the MPV reader thread: persists progress and forwards
/// the event to the frontend.
pub fn handle_mpv_event(app: &AppHandle, event: &PlayerEvent) {
    let state = app.state::<AppState>();
    match event {
        PlayerEvent::Time { position_ms } => {
            let speed = {
                let slot = lock_player(&state);
                slot.player.as_ref().map_or(1.0, |player| player.snapshot().speed)
            };
            state.live_subtitles.on_time(*position_ms, speed);
            let to_save = {
                let mut slot = lock_player(&state);
                slot.last_position_ms = *position_ms;
                if slot.duration_ms.is_some_and(|duration| *position_ms < duration - 2000) {
                    slot.resume_ms = *position_ms;
                }
                let due = slot.movie_id.is_some()
                    && slot
                        .last_saved_at
                        .map_or(true, |at| at.elapsed() >= PROGRESS_SAVE_INTERVAL);
                if due {
                    slot.last_saved_at = Some(Instant::now());
                    slot.movie_id.map(|id| (id, *position_ms))
                } else {
                    None
                }
            };
            if let Some((movie_id, position)) = to_save {
                if position > 0 {
                    let _ = state.db.upsert_progress(movie_id, position);
                }
            }
        }
        PlayerEvent::Paused { paused: true } => {
            save_progress_now(&state);
            persist_current_volume(&state);
        }
        PlayerEvent::Paused { paused: false } => {
            // Covers resuming playback and "Watch again" after the end of the
            // movie, where the surface was hidden to show the HTML overlay.
            if surface_should_show(&state) {
                set_surface_visible(app, true);
            }
        }
        PlayerEvent::VideoReady { ready } => {
            let show = *ready && surface_should_show(&state);
            set_surface_visible(app, show);
        }
        PlayerEvent::Loaded { duration_ms, .. } => {
            apply_duration(&state, *duration_ms);
        }
        PlayerEvent::Duration { duration_ms } => {
            apply_duration(&state, Some(*duration_ms));
        }
        PlayerEvent::EndFile { reason } if reason == "eof" => {
            // MPV also reports the end when it can no longer read the file. The
            // check may wait for a slow drive: never on the MPV reader thread.
            let app = app.clone();
            std::thread::spawn(move || finish_movie(&app));
            return;
        }
        PlayerEvent::EndFile { reason } => {
            // Hide the native picture so the page can show its overlays
            // (finished card, error card) in the video area.
            set_surface_visible(app, false);
            let (movie_id, position) = {
                let slot = lock_player(&state);
                (slot.movie_id, slot.last_position_ms)
            };
            if let Some(id) = movie_id {
                if reason != "redirect" && position > 0 {
                    let _ = state.db.upsert_progress(id, position);
                }
            }
        }
        PlayerEvent::Volume { volume } => {
            let due = {
                let mut slot = lock_player(&state);
                let due = slot.movie_id.is_some()
                    && slot
                        .last_volume_save
                        .map_or(true, |at| at.elapsed() >= VOLUME_SAVE_INTERVAL);
                if due {
                    slot.last_volume_save = Some(Instant::now());
                }
                due
            };
            if due {
                persist_volume(&state, *volume);
            }
        }
        PlayerEvent::MpvExited { .. } => {
            let live = state.live_subtitles.clone();
            std::thread::spawn(move || live.stop(false));
            set_surface_visible(app, false);
            let mut slot = lock_player(&state);
            slot.player = None;
            slot.last_error = Some(
                "The MPV process stopped unexpectedly. Open the movie again to restart the player."
                    .to_string(),
            );
        }
        PlayerEvent::Error { message } => {
            set_surface_visible(app, false);
            lock_player(&state).last_error = Some(message.clone());
        }
        _ => {}
    }
    let _ = app.emit(EVENT_PLAYER, event);
}

/// The end of a movie: watched to the end, or stopped by a read error.
fn finish_movie(app: &AppHandle) {
    let state = app.state::<AppState>();
    let (movie_id, path, position, duration, resume) = {
        let slot = lock_player(&state);
        let (Some(id), Some(path)) = (slot.movie_id, slot.file_path.clone()) else { return };
        (id, path, slot.last_position_ms, slot.duration_ms, slot.resume_ms)
    };
    let readable = check_readable(Path::new(&path), READ_TIMEOUT);
    if lock_player(&state).movie_id != Some(movie_id) {
        return; // Another movie was opened meanwhile.
    }
    set_surface_visible(app, false);
    let event = match readable {
        Ok(()) => {
            // Finished: store the end position so the movie is not offered as
            // "continue watching".
            let end = duration.unwrap_or(position).max(position);
            if end > 0 {
                let _ = state.db.upsert_progress(movie_id, end);
            }
            PlayerEvent::EndFile { reason: "eof".to_string() }
        }
        Err(error) => {
            let _ = state.db.upsert_progress(movie_id, resume);
            let mut slot = lock_player(&state);
            slot.last_position_ms = resume;
            slot.last_error = Some(error.message.clone());
            PlayerEvent::Error { message: error.message }
        }
    };
    let _ = app.emit(EVENT_PLAYER, &event);
}

/// True when a movie is open and MPV has a picture to show (video output
/// configured and not at the end of the file).
fn surface_should_show(state: &AppState) -> bool {
    let slot = lock_player(state);
    if slot.surface_suppressed || slot.movie_id.is_none() || slot.last_error.is_some() {
        return false;
    }
    slot.player
        .as_ref()
        .map(|player| {
            let snapshot = player.snapshot();
            snapshot.video_ready && !snapshot.ended
        })
        .unwrap_or(false)
}

/// Hides the MPV surface while an HTML dialog covers the video area, then
/// restores it when the dialog closes.
pub fn set_surface_suppressed(app: &AppHandle, suppressed: bool) {
    let state = app.state::<AppState>();
    {
        let mut slot = lock_player(&state);
        slot.surface_suppressed = suppressed;
    }
    let show = !suppressed && surface_should_show(&state);
    set_surface_visible(app, show);
}

/// Shows or hides the native video surface. Runs the Win32 call on the GUI
/// thread. Called from the MPV reader thread and must not be called while the
/// player lock is held.
fn set_surface_visible(app: &AppHandle, visible: bool) {
    let state = app.state::<AppState>();
    let hwnd = {
        let mut slot = lock_player(&state);
        if slot.container_visible == visible {
            return;
        }
        slot.container_visible = visible;
        slot.container_hwnd
    };
    if let Some(hwnd) = hwnd {
        let _ = crate::commands::on_main(app, move || {
            crate::services::embed::set_visible(hwnd, visible)
        });
    }
}

fn apply_duration(state: &AppState, duration_ms: Option<i64>) {
    let movie_id = {
        let mut slot = lock_player(state);
        if duration_ms.is_some() {
            slot.duration_ms = duration_ms;
        }
        slot.movie_id
    };
    if let (Some(id), Some(duration_ms)) = (movie_id, duration_ms) {
        let _ = state.db.set_duration(id, duration_ms);
    }
}

fn persist_volume(state: &AppState, volume: f64) {
    if !volume.is_finite() || volume <= 0.5 {
        // Mute is a temporary session state; keep the last audible volume as
        // the saved preference so the next movie starts with sound.
        return;
    }
    let volume = volume.clamp(0.0, 100.0);
    let mut current = lock_settings(state);
    if (current.volume - volume).abs() < 0.5 {
        return;
    }
    current.volume = volume;
    let snapshot = current.clone();
    let _ = state.settings_store.save(&snapshot);
}

/// Saves the current MPV volume to the settings file (used on pause, close
/// and app exit so the last slider position is not lost between throttled saves).
pub fn persist_current_volume(state: &AppState) {
    let volume = {
        let slot = lock_player(state);
        slot.player
            .as_ref()
            .map(|player| player.snapshot().volume)
    };
    if let Some(volume) = volume.filter(|value| *value > 0.5) {
        let changed = {
            let current = lock_settings(state);
            (current.volume - volume.clamp(0.0, 100.0)).abs() >= 0.5
        };
        if changed {
            persist_volume(state, volume);
        }
    }
}

/// Saves the last normal window size and maximized flag so the next start
/// reopens with the same window layout.
pub fn save_window_preferences(app: &AppHandle) {
    let state = app.state::<AppState>();
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    // The fullscreen size is not a window size: keep the last saved layout.
    if window.is_minimized().unwrap_or(false) || window.is_fullscreen().unwrap_or(false) {
        return;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    let mut current = lock_settings(&state);
    current.window_maximized = maximized;
    if !maximized {
        if let Ok(size) = window.inner_size() {
            let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
            let width = (size.width as f64 / scale).round() as u32;
            let height = (size.height as f64 / scale).round() as u32;
            if width >= 800 && height >= 500 {
                current.window_width = width;
                current.window_height = height;
            }
        }
    }
    let snapshot = current.clone();
    let _ = state.settings_store.save(&snapshot);
}

fn save_progress_now(state: &AppState) {
    let to_save = {
        let mut slot = lock_player(state);
        let movie_id = slot.movie_id;
        slot.last_saved_at = Some(Instant::now());
        movie_id.map(|id| (id, slot.last_position_ms))
    };
    if let Some((id, position)) = to_save {
        if position > 0 {
            let _ = state.db.upsert_progress(id, position);
        }
    }
}

/// Saves the last position, stops MPV and destroys the video surface.
/// Called when the application exits.
pub fn shutdown(app: &AppHandle) {
    let state = app.state::<AppState>();
    let (player, movie_id, position, hwnd) = {
        let mut slot = lock_player(&state);
        let position = slot.last_position_ms;
        (
            slot.player.take(),
            slot.movie_id.take(),
            position,
            slot.container_hwnd.take(),
        )
    };
    if let Some(id) = movie_id {
        if position > 0 {
            let _ = state.db.upsert_progress(id, position);
        }
    }
    if let Some(player) = player {
        persist_volume(&state, player.snapshot().volume);
        player.dispose();
    }
    if let Some(hwnd) = hwnd {
        crate::services::embed::destroy(hwnd);
    }
    crate::commands::cinema::stop_mouse_watch();
    state.py_backend.stop();
    state.live_subtitles.shutdown();
}
