use super::blocking;
use crate::error::AppResult;
use crate::services::media::find_ffmpeg_tool;
use crate::services::mpv::locate_mpv;
use crate::services::settings::AppSettings;
use crate::state::{lock_settings, AppState};
use serde::Serialize;
use std::path::Path;
use std::process::{Command, Stdio};
use tauri::{AppHandle, Manager};

#[tauri::command]
pub fn settings_get(app: AppHandle) -> AppSettings {
    let state = app.state::<AppState>();
    let current = lock_settings(&state).clone();
    current
}

/// Normalizes and persists settings, returning the stored values.
#[tauri::command]
pub async fn settings_update(app: AppHandle, settings: AppSettings) -> AppResult<AppSettings> {
    blocking(move || {
        let state = app.state::<AppState>();
        let saved = state.settings_store.save(&settings)?;
        *lock_settings(&state) = saved.clone();
        Ok(saved)
    })
    .await
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsDto {
    pub mpv_path: Option<String>,
    pub mpv_version: Option<String>,
    pub mpv_source: Option<String>,
    pub mpv_error: Option<String>,
    pub ffmpeg_available: bool,
    pub ffprobe_available: bool,
    pub database_path: String,
    pub thumbnails_dir: String,
    pub logs_dir: String,
}

/// Reports the real state of MPV, FFmpeg and storage paths for the Settings page.
#[tauri::command]
pub async fn app_diagnostics(app: AppHandle) -> AppResult<DiagnosticsDto> {
    blocking(move || {
        let state = app.state::<AppState>();
        let configured = lock_settings(&state).mpv_path.clone();
        let resource_dir = app.path().resource_dir().ok();
        let exe_dir = std::env::current_exe()
            .ok()
            .and_then(|path| path.parent().map(|parent| parent.to_path_buf()));

        let (mpv_path, mpv_version, mpv_source, mpv_error) =
            match locate_mpv(configured.as_deref(), resource_dir.as_deref(), exe_dir.as_deref()) {
                Ok(location) => (
                    Some(location.path.to_string_lossy().into_owned()),
                    read_mpv_version(&location.path),
                    Some(location.source.to_string()),
                    None,
                ),
                Err(error) => (None, None, None, Some(error.message)),
            };

        Ok(DiagnosticsDto {
            mpv_path,
            mpv_version,
            mpv_source,
            mpv_error,
            ffmpeg_available: find_ffmpeg_tool("ffmpeg").is_some(),
            ffprobe_available: find_ffmpeg_tool("ffprobe").is_some(),
            database_path: state.db_path.to_string_lossy().into_owned(),
            thumbnails_dir: state.thumbnails_dir.to_string_lossy().into_owned(),
            logs_dir: state.logs_dir.to_string_lossy().into_owned(),
        })
    })
    .await
}

fn read_mpv_version(exe: &Path) -> Option<String> {
    let mut command = Command::new(exe);
    command
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let output = command.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    text.lines()
        .next()
        .map(|line| line.trim().to_string())
        .filter(|line| !line.is_empty())
}
