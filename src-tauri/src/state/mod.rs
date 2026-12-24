use crate::services::db::Database;
use crate::services::mpv::{MpvPlayer, MpvSnapshot, PlayerEvent};
use crate::services::settings::{AppSettings, SettingsStore};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

pub const EVENT_PLAYER: &str = "player:event";
pub const PROGRESS_SAVE_INTERVAL: Duration = Duration::from_millis(2000);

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
    pub duration_ms: Option<i64>,
    pub last_saved_at: Option<Instant>,
    pub last_error: Option<String>,
    pub container_hwnd: Option<isize>,
    pub container_visible: bool,
    pub pending_bounds: Option<(i32, i32, i32, i32)>,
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
            let to_save = {
                let mut slot = lock_player(&state);
                slot.last_position_ms = *position_ms;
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
        }
        PlayerEvent::Loaded { duration_ms, .. } => {
            apply_duration(&state, *duration_ms);
        }
        PlayerEvent::Duration { duration_ms } => {
            apply_duration(&state, Some(*duration_ms));
        }
        PlayerEvent::EndFile { reason } => {
            let (movie_id, position, duration) = {
                let slot = lock_player(&state);
                (slot.movie_id, slot.last_position_ms, slot.duration_ms)
            };
            if let Some(id) = movie_id {
                if reason == "eof" {
                    // Finished: store the end position so the movie is not
                    // offered as "continue watching".
                    let final_position = duration.unwrap_or(position).max(position);
                    if final_position > 0 {
                        let _ = state.db.upsert_progress(id, final_position);
                    }
                } else if reason != "redirect" && position > 0 {
                    let _ = state.db.upsert_progress(id, position);
                }
            }
        }
        PlayerEvent::MpvExited { .. } => {
            let mut slot = lock_player(&state);
            slot.player = None;
            slot.last_error = Some(
                "The MPV process stopped unexpectedly. Open the movie again to restart the player."
                    .to_string(),
            );
        }
        PlayerEvent::Error { message } => {
            lock_player(&state).last_error = Some(message.clone());
        }
        _ => {}
    }
    let _ = app.emit(EVENT_PLAYER, event);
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
        player.dispose();
    }
    if let Some(hwnd) = hwnd {
        crate::services::embed::destroy(hwnd);
    }
}
