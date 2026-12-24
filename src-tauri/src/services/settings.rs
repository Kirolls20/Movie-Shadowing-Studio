use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    /// "dark" or "light"
    pub theme: String,
    /// Default MPV speed applied when a movie is opened (0.25 - 4.0).
    pub default_playback_speed: f64,
    /// Movie opened most recently in the player.
    pub last_opened_movie_id: Option<i64>,
    /// Optional explicit path to mpv.exe. Empty means auto-detect.
    pub mpv_path: Option<String>,
    /// Preferred subtitle language code (for example "en").
    pub subtitle_language: String,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: "dark".to_string(),
            default_playback_speed: 1.0,
            last_opened_movie_id: None,
            mpv_path: None,
            subtitle_language: "en".to_string(),
        }
    }
}

impl AppSettings {
    /// Clamps and cleans values so bad input cannot reach MPV or the UI.
    pub fn normalized(mut self) -> Self {
        if self.theme != "light" {
            self.theme = "dark".to_string();
        }
        if !self.default_playback_speed.is_finite() {
            self.default_playback_speed = 1.0;
        }
        self.default_playback_speed = self.default_playback_speed.clamp(0.25, 4.0);
        self.subtitle_language = self.subtitle_language.trim().to_lowercase();
        if self.subtitle_language.is_empty()
            || self.subtitle_language.len() > 16
            || !self
                .subtitle_language
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            self.subtitle_language = "en".to_string();
        }
        self.mpv_path = self
            .mpv_path
            .map(|p| p.trim().trim_matches('"').trim().to_string())
            .filter(|p| !p.is_empty());
        self
    }
}

/// Persists settings as a small JSON file in the app config directory.
#[derive(Debug, Clone)]
pub struct SettingsStore {
    path: PathBuf,
}

impl SettingsStore {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self { path: path.into() }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Loads settings. Missing files and broken JSON fall back to defaults.
    pub fn load(&self) -> AppSettings {
        match fs::read_to_string(&self.path) {
            Ok(raw) => serde_json::from_str::<AppSettings>(&raw)
                .map(AppSettings::normalized)
                .unwrap_or_default(),
            Err(_) => AppSettings::default(),
        }
    }

    /// Saves settings atomically (write temp file, then rename).
    pub fn save(&self, settings: &AppSettings) -> AppResult<AppSettings> {
        let normalized = settings.clone().normalized();
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent).map_err(|e| {
                AppError::settings(format!("Could not create the settings directory: {e}"))
            })?;
        }
        let json = serde_json::to_string_pretty(&normalized)?;
        let tmp = self.path.with_extension("json.tmp");
        fs::write(&tmp, json)
            .map_err(|e| AppError::settings(format!("Could not write settings: {e}")))?;
        fs::rename(&tmp, &self.path)
            .map_err(|e| AppError::settings(format!("Could not save settings: {e}")))?;
        Ok(normalized)
    }
}
