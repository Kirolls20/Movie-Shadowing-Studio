pub mod commands;
pub mod error;
pub mod services;
pub mod state;

use services::db::Database;
use services::settings::SettingsStore;
use state::{AppState, PlayerSlot};
use std::sync::{Arc, Mutex};
use std::path::PathBuf;
use tauri::{Emitter, LogicalSize, Manager, WindowEvent};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle().clone();

            // MSS_DATA_DIR keeps everything in one other folder, for example in tests.
            let (data_dir, config_dir): (PathBuf, PathBuf) = match std::env::var_os("MSS_DATA_DIR") {
                Some(folder) => (folder.clone().into(), folder.into()),
                None => (
                    handle
                        .path()
                        .app_data_dir()
                        .map_err(|e| format!("Could not resolve the app data directory: {e}"))?,
                    handle
                        .path()
                        .app_config_dir()
                        .map_err(|e| format!("Could not resolve the app config directory: {e}"))?,
                ),
            };
            let thumbnails_dir = data_dir.join("thumbnails");
            let logs_dir = data_dir.join("logs");
            std::fs::create_dir_all(&thumbnails_dir)?;
            std::fs::create_dir_all(&logs_dir)?;

            let live_handle = handle.clone();
            let live_subtitles = services::live_subtitles::LiveSubtitles::new(
                &data_dir,
                &logs_dir,
                move |status| {
                    let _ = live_handle.emit(state::EVENT_LIVE_SUBTITLES, status);
                },
            );

            let db_path = data_dir.join("movie_shadowing_studio.db");
            let db = Database::open(&db_path).map_err(|e| e.message)?;

            let settings_store = SettingsStore::new(config_dir.join("settings.json"));
            let settings = settings_store.load();

            app.manage(AppState {
                db: Arc::new(db),
                settings_store,
                settings: Mutex::new(settings.clone()),
                data_dir,
                thumbnails_dir,
                logs_dir,
                db_path,
                player: Mutex::new(PlayerSlot::default()),
                py_backend: services::pybackend::PythonBackend::new(),
                live_subtitles,
            });
            // Restore the last window size (or maximized state).
            if let Some(window) = app.get_webview_window("main") {
                if settings.window_maximized {
                    let _ = window.maximize();
                } else {
                    let _ = window.set_size(LogicalSize::new(
                        settings.window_width as f64,
                        settings.window_height as f64,
                    ));
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::movies::pick_movie_file,
            commands::movies::import_movie,
            commands::movies::movies_list,
            commands::movies::remove_movie,
            commands::player::player_state,
            commands::player::player_open,
            commands::player::player_close,
            commands::player::player_play,
            commands::player::player_pause,
            commands::player::player_toggle_pause,
            commands::player::player_seek,
            commands::player::player_set_speed,
            commands::player::player_set_volume,
            commands::player::player_set_subtitle_visibility,
            commands::player::player_select_subtitle,
            commands::player::player_select_audio,
            commands::player::player_set_cinema_subtitle_style,
            commands::player::player_set_cinema_display,
            commands::cinema::cinema_mouse_watch,
            commands::player::player_add_subtitle,
            commands::player::pick_subtitle_file,
            commands::player::player_set_surface_layout,
            commands::player::video_transform_get,
            commands::player::video_transform_save,
            commands::player::video_detect_black_bars,
            commands::player::player_set_surface_visible,
            commands::player::set_fullscreen,
            commands::player::player_set_pause_at,
            commands::player::player_set_subtitle_delay,
            commands::player::player_reload_subtitle,
            commands::player::player_remove_subtitle,
            commands::subtitles::subtitle_backend_info,
            commands::subtitles::subtitle_extract_embedded,
            commands::subtitles::live_subtitles_start,
            commands::subtitles::live_subtitles_stop,
            commands::subtitles::live_subtitles_status,
            commands::vocabulary::vocabulary_add,
            commands::vocabulary::vocabulary_list,
            commands::vocabulary::vocabulary_set_note,
            commands::vocabulary::vocabulary_review,
            commands::vocabulary::vocabulary_remove,
            commands::vocabulary::vocabulary_scene,
            commands::settings::settings_get,
            commands::settings::settings_update,
            commands::settings::app_diagnostics,
        ])
        .on_window_event(|window, event| {
            // Optional: pause when the main window is minimized.
            if let WindowEvent::Resized(_) = event {
                if window.is_minimized().unwrap_or(false) {
                    let app = window.app_handle();
                    let should_pause = {
                        let state = app.state::<AppState>();
                        let value = state::lock_settings(&state).pause_on_minimize;
                        value
                    };
                    if should_pause {
                        let state = app.state::<AppState>();
                        let player = state::lock_player(&state).player.clone();
                        if let Some(player) = player {
                            let _ = player.pause();
                        }
                    }
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to build the Mimicut application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                state::save_window_preferences(app_handle);
                state::shutdown(app_handle);
            }
        });
}
