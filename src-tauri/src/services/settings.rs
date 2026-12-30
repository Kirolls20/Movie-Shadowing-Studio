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
    /// Study subtitle panel: height in pixels when the panel is below the video.
    pub subtitle_panel_height: u32,
    /// Study subtitle panel position: "right" (beside the video) or "bottom".
    pub subtitle_panel_position: String,
    /// Font size of subtitle sentences in the study panel, in pixels.
    pub subtitle_font_size: u32,
    /// Text color of subtitle sentences in the study panel ("#rrggbb").
    pub subtitle_text_color: String,
    /// Opacity of the study panel background (0.0 - 1.0).
    pub subtitle_background_opacity: f64,
    /// Color of the highlight for the active sentence ("#rrggbb").
    pub subtitle_highlight_color: String,
    /// Scroll the subtitle panel to keep the active sentence visible.
    pub subtitle_auto_scroll: bool,
    /// Subtitle presentation mode: "cinema" or "learning".
    pub subtitle_mode: String,
    /// Show the learning panel (Learning Mode).
    pub subtitle_panel_visible: bool,
    /// Subtitle font family for the cinema subtitle strip and learning panel.
    pub subtitle_font_family: String,
    /// Cinema subtitle position: "bottom" or "top".
    pub subtitle_position: String,
    /// Maximum subtitle width as a percentage of the video area (40 - 100).
    pub subtitle_max_width: u32,
    /// Default sentence repetition mode when a movie opens.
    pub default_subtitle_playback_mode: String,
    /// Default repeat count used by "Repeat N" (2 - 10).
    pub default_repeat_count: u32,
    /// Shadow mode: time to speak, as a percentage of the sentence length.
    pub shadow_pause_percent: u32,
    /// Shadow mode: go to the next sentence after the last repetition.
    pub shadow_auto_next: bool,
    /// Shadow mode: record the learner during their turn.
    pub shadow_record: bool,
    /// Last audible/selected volume (0 - 100). Restored when a movie opens.
    pub volume: f64,
    /// Arrow-key seek step in seconds (1 - 60).
    pub seek_step_seconds: u32,
    /// Pause playback when the main window is minimized.
    pub pause_on_minimize: bool,
    /// Cinema subtitle font size passed to MPV (24 - 90).
    pub cinema_subtitle_font_size: u32,
    /// Cinema subtitle font family.
    pub cinema_subtitle_font_family: String,
    /// Cinema subtitle text color ("#rrggbb").
    pub cinema_subtitle_text_color: String,
    /// Cinema subtitle background box opacity (0.0 - 1.0).
    pub cinema_subtitle_background_opacity: f64,
    /// Cinema subtitle distance from the bottom of the picture, in percent (0 - 40).
    pub cinema_subtitle_vertical_position: u32,
    /// Cinema subtitle maximum width as a percentage of the video (40 - 100).
    pub cinema_subtitle_max_width: u32,
    /// Cinema video display mode: "fit", "fill", "stretch" or "zoom".
    pub cinema_display_mode: String,
    /// Detect and crop encoded black borders when a movie opens. Off by default.
    pub cinema_auto_crop: bool,
    /// Live subtitles: spoken language (Whisper code) or "auto".
    pub live_subtitle_language: String,
    /// Live subtitles: "accurate" or "fast".
    pub live_subtitle_quality: String,
    /// Last normal window size and maximized state.
    pub window_width: u32,
    pub window_height: u32,
    pub window_maximized: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: "dark".to_string(),
            default_playback_speed: 1.0,
            last_opened_movie_id: None,
            mpv_path: None,
            subtitle_language: "en".to_string(),
            subtitle_panel_height: 260,
            subtitle_panel_position: "right".to_string(),
            subtitle_font_size: 15,
            subtitle_text_color: "#e9ecf1".to_string(),
            subtitle_background_opacity: 0.85,
            subtitle_highlight_color: "#6aa4ff".to_string(),
            subtitle_auto_scroll: true,
            subtitle_mode: "cinema".to_string(),
            subtitle_panel_visible: true,
            subtitle_font_family: "Segoe UI".to_string(),
            subtitle_position: "bottom".to_string(),
            subtitle_max_width: 80,
            default_subtitle_playback_mode: "single".to_string(),
            default_repeat_count: 3,
            shadow_pause_percent: 150,
            shadow_auto_next: true,
            shadow_record: false,
            volume: 100.0,
            seek_step_seconds: 5,
            pause_on_minimize: false,
            cinema_subtitle_font_size: 42,
            cinema_subtitle_font_family: "Segoe UI".to_string(),
            cinema_subtitle_text_color: "#f4f1ea".to_string(),
            cinema_subtitle_background_opacity: 0.45,
            cinema_subtitle_vertical_position: 8,
            cinema_subtitle_max_width: 80,
            cinema_display_mode: "fit".to_string(),
            cinema_auto_crop: false,
            live_subtitle_language: "auto".to_string(),
            live_subtitle_quality: "accurate".to_string(),
            window_width: 1280,
            window_height: 800,
            window_maximized: false,
        }
    }
}

/// Returns a lower-case "#rrggbb" color, or `fallback` when the value is not
/// a hex color. Accepts the short "#rgb" form.
fn normalize_hex_color(value: &str, fallback: &str) -> String {
    let lower = value.trim().to_ascii_lowercase();
    let hex = lower.strip_prefix('#').unwrap_or("");
    let valid = (hex.len() == 3 || hex.len() == 6) && hex.chars().all(|c| c.is_ascii_hexdigit());
    if !valid {
        return fallback.to_string();
    }
    if hex.len() == 3 {
        let expanded: String = hex.chars().flat_map(|c| [c, c]).collect();
        return format!("#{expanded}");
    }
    lower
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

        // Subtitle study panel preferences.
        self.subtitle_panel_height = self.subtitle_panel_height.clamp(140, 600);
        self.subtitle_panel_position = if self.subtitle_panel_position.trim() == "bottom" {
            "bottom".to_string()
        } else {
            "right".to_string()
        };
        self.subtitle_font_size = self.subtitle_font_size.clamp(11, 30);
        self.subtitle_text_color = normalize_hex_color(&self.subtitle_text_color, "#e9ecf1");
        if !self.subtitle_background_opacity.is_finite() {
            self.subtitle_background_opacity = 0.85;
        }
        self.subtitle_background_opacity = self.subtitle_background_opacity.clamp(0.0, 1.0);
        self.subtitle_highlight_color = normalize_hex_color(&self.subtitle_highlight_color, "#6aa4ff");
        self.subtitle_mode = if self.subtitle_mode.trim() == "learning" {
            "learning".to_string()
        } else {
            "cinema".to_string()
        };
        self.subtitle_font_family = self
            .subtitle_font_family
            .trim()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '-' | '_' | ',' | '\''))
            .take(80)
            .collect::<String>()
            .trim()
            .to_string();
        if self.subtitle_font_family.is_empty() {
            self.subtitle_font_family = "Segoe UI".to_string();
        }
        self.subtitle_position = if self.subtitle_position.trim() == "top" {
            "top".to_string()
        } else {
            "bottom".to_string()
        };
        self.subtitle_max_width = self.subtitle_max_width.clamp(40, 100);
        self.default_subtitle_playback_mode = match self.default_subtitle_playback_mode.trim() {
            "repeat" => "repeat".to_string(),
            "repeatCount" => "repeatCount".to_string(),
            "shadow" => "shadow".to_string(),
            "continuous" => "continuous".to_string(),
            _ => "single".to_string(),
        };
        self.default_repeat_count = self.default_repeat_count.clamp(2, 10);
        self.shadow_pause_percent = self.shadow_pause_percent.clamp(100, 300);

        // Cinema audio and subtitle preferences.
        if !self.volume.is_finite() {
            self.volume = 100.0;
        }
        self.volume = self.volume.clamp(0.0, 100.0);
        self.seek_step_seconds = self.seek_step_seconds.clamp(1, 60);
        self.cinema_subtitle_font_size = self.cinema_subtitle_font_size.clamp(24, 90);
        self.cinema_subtitle_font_family = self
            .cinema_subtitle_font_family
            .trim()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '-' | '_' | ',' | '\''))
            .take(80)
            .collect::<String>()
            .trim()
            .to_string();
        if self.cinema_subtitle_font_family.is_empty() {
            self.cinema_subtitle_font_family = "Segoe UI".to_string();
        }
        self.cinema_subtitle_text_color =
            normalize_hex_color(&self.cinema_subtitle_text_color, "#f4f1ea");
        if !self.cinema_subtitle_background_opacity.is_finite() {
            self.cinema_subtitle_background_opacity = 0.45;
        }
        self.cinema_subtitle_background_opacity =
            self.cinema_subtitle_background_opacity.clamp(0.0, 1.0);
        self.cinema_subtitle_vertical_position = self.cinema_subtitle_vertical_position.clamp(0, 40);
        self.cinema_subtitle_max_width = self.cinema_subtitle_max_width.clamp(40, 100);

        // Cinema video display preferences.
        self.cinema_display_mode = match self.cinema_display_mode.trim() {
            "fill" => "fill".to_string(),
            "stretch" => "stretch".to_string(),
            "zoom" => "zoom".to_string(),
            _ => "fit".to_string(),
        };

        // Live subtitles.
        let language = self.live_subtitle_language.trim().to_ascii_lowercase();
        let valid = (2..=3).contains(&language.len())
            && language.chars().all(|c| c.is_ascii_lowercase());
        self.live_subtitle_language = if valid { language } else { "auto".to_string() };
        self.live_subtitle_quality = match self.live_subtitle_quality.trim() {
            "fast" => "fast".to_string(),
            _ => "accurate".to_string(),
        };

        // Window state.
        self.window_width = self.window_width.clamp(1024, 7680);
        self.window_height = self.window_height.clamp(660, 4320);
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
