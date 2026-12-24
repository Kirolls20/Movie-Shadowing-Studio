pub mod commands;
pub mod error;
pub mod services;
pub mod state;

use services::db::Database;
use services::settings::SettingsStore;
use state::{AppState, PlayerSlot};
use std::sync::{Arc, Mutex};
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle().clone();

            let data_dir = handle
                .path()
                .app_data_dir()
                .map_err(|e| format!("Could not resolve the app data directory: {e}"))?;
            let config_dir = handle
                .path()
                .app_config_dir()
                .map_err(|e| format!("Could not resolve the app config directory: {e}"))?;
            let thumbnails_dir = data_dir.join("thumbnails");
            let logs_dir = data_dir.join("logs");
            std::fs::create_dir_all(&thumbnails_dir)?;
            std::fs::create_dir_all(&logs_dir)?;

            let db_path = data_dir.join("movie_shadowing_studio.db");
            let db = Database::open(&db_path).map_err(|e| e.message)?;

            let settings_store = SettingsStore::new(config_dir.join("settings.json"));
            let settings = settings_store.load();

            app.manage(AppState {
                db: Arc::new(db),
                settings_store,
                settings: Mutex::new(settings),
                data_dir,
                thumbnails_dir,
                logs_dir,
                db_path,
                player: Mutex::new(PlayerSlot::default()),
            });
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
            commands::player::player_set_bounds,
            commands::player::set_fullscreen,
            commands::settings::settings_get,
            commands::settings::settings_update,
            commands::settings::app_diagnostics,
        ])
        .build(tauri::generate_context!())
        .expect("failed to build the Movie Shadowing Studio application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                state::shutdown(app_handle);
            }
        });
}
