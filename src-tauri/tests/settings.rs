use movie_shadowing_studio_lib::services::settings::{AppSettings, SettingsStore};

#[test]
fn defaults_are_sensible() {
    let settings = AppSettings::default();
    assert_eq!(settings.theme, "dark");
    assert_eq!(settings.default_playback_speed, 1.0);
    assert_eq!(settings.last_opened_movie_id, None);
    assert_eq!(settings.mpv_path, None);
    assert_eq!(settings.subtitle_language, "en");
    assert_eq!(settings.subtitle_panel_height, 260);
    assert_eq!(settings.subtitle_panel_position, "right");
    assert_eq!(settings.subtitle_font_size, 15);
    assert_eq!(settings.subtitle_text_color, "#e9ecf1");
    assert_eq!(settings.subtitle_background_opacity, 0.85);
    assert_eq!(settings.subtitle_highlight_color, "#6aa4ff");
    assert!(settings.subtitle_auto_scroll);
    // Cinema Mode defaults.
    assert_eq!(settings.volume, 100.0);
    assert_eq!(settings.seek_step_seconds, 5);
    assert!(!settings.pause_on_minimize);
    assert_eq!(settings.cinema_subtitle_font_size, 42);
    assert_eq!(settings.cinema_subtitle_font_family, "Segoe UI");
    assert_eq!(settings.cinema_subtitle_text_color, "#f4f1ea");
    assert_eq!(settings.cinema_subtitle_background_opacity, 0.45);
    assert_eq!(settings.cinema_subtitle_vertical_position, 8);
    assert_eq!(settings.cinema_subtitle_max_width, 80);
    assert_eq!(settings.cinema_display_mode, "fit");
    assert_eq!(settings.cinema_zoom_percent, 100);
    assert_eq!(settings.cinema_pan_x_percent, 0);
    assert_eq!(settings.cinema_pan_y_percent, 0);
    assert_eq!(settings.cinema_crop_top_percent, 0);
    assert_eq!(settings.cinema_crop_bottom_percent, 0);
    assert_eq!(settings.window_width, 1280);
    assert_eq!(settings.window_height, 800);
    assert!(!settings.window_maximized);
}

#[test]
fn cinema_preferences_persist_and_are_clamped() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.json");
    let custom = AppSettings {
        volume: 62.5,
        seek_step_seconds: 10,
        pause_on_minimize: true,
        cinema_subtitle_font_size: 56,
        cinema_subtitle_font_family: "Georgia".into(),
        cinema_subtitle_text_color: "#FFE9A6".into(),
        cinema_subtitle_background_opacity: 0.7,
        cinema_subtitle_vertical_position: 14,
        cinema_subtitle_max_width: 65,
        cinema_display_mode: "zoom".into(),
        cinema_zoom_percent: 140,
        cinema_pan_x_percent: -25,
        cinema_pan_y_percent: 30,
        cinema_crop_top_percent: 8,
        cinema_crop_bottom_percent: 10,
        window_width: 1600,
        window_height: 900,
        window_maximized: true,
        ..AppSettings::default()
    };
    let saved = SettingsStore::new(&path).save(&custom).unwrap();
    assert_eq!(saved.cinema_subtitle_text_color, "#ffe9a6");
    let loaded = SettingsStore::new(&path).load();
    assert_eq!(loaded.volume, 62.5);
    assert_eq!(loaded.seek_step_seconds, 10);
    assert!(loaded.pause_on_minimize);
    assert_eq!(loaded.cinema_subtitle_font_size, 56);
    assert_eq!(loaded.cinema_subtitle_font_family, "Georgia");
    assert_eq!(loaded.cinema_subtitle_text_color, "#ffe9a6");
    assert_eq!(loaded.cinema_subtitle_background_opacity, 0.7);
    assert_eq!(loaded.cinema_subtitle_vertical_position, 14);
    assert_eq!(loaded.cinema_subtitle_max_width, 65);
    assert_eq!(loaded.cinema_display_mode, "zoom");
    assert_eq!(loaded.cinema_zoom_percent, 140);
    assert_eq!(loaded.cinema_pan_x_percent, -25);
    assert_eq!(loaded.cinema_pan_y_percent, 30);
    assert_eq!(loaded.cinema_crop_top_percent, 8);
    assert_eq!(loaded.cinema_crop_bottom_percent, 10);
    assert_eq!(loaded.window_width, 1600);
    assert_eq!(loaded.window_height, 900);
    assert!(loaded.window_maximized);

    let bad = AppSettings {
        volume: 900.0,
        seek_step_seconds: 0,
        cinema_subtitle_font_size: 500,
        cinema_subtitle_font_family: "  Bad;Font<>  ".into(),
        cinema_subtitle_text_color: "blue".into(),
        cinema_subtitle_background_opacity: 9.0,
        cinema_subtitle_vertical_position: 99,
        cinema_subtitle_max_width: 5,
        cinema_display_mode: "warp".into(),
        cinema_zoom_percent: 999,
        cinema_pan_x_percent: -500,
        cinema_pan_y_percent: 500,
        cinema_crop_top_percent: 99,
        cinema_crop_bottom_percent: 99,
        window_width: 10,
        window_height: 10,
        ..AppSettings::default()
    }
    .normalized();
    assert_eq!(bad.volume, 100.0);
    assert_eq!(bad.seek_step_seconds, 1);
    assert_eq!(bad.cinema_subtitle_font_size, 90);
    assert_eq!(bad.cinema_subtitle_font_family, "BadFont");
    assert_eq!(bad.cinema_subtitle_text_color, "#f4f1ea");
    assert_eq!(bad.cinema_subtitle_background_opacity, 1.0);
    assert_eq!(bad.cinema_subtitle_vertical_position, 40);
    assert_eq!(bad.cinema_subtitle_max_width, 40);
    assert_eq!(bad.cinema_display_mode, "fit");
    assert_eq!(bad.cinema_zoom_percent, 300);
    assert_eq!(bad.cinema_pan_x_percent, -100);
    assert_eq!(bad.cinema_pan_y_percent, 100);
    assert_eq!(bad.cinema_crop_top_percent, 30);
    assert_eq!(bad.cinema_crop_bottom_percent, 30);
    assert_eq!(bad.window_width, 1024);
    assert_eq!(bad.window_height, 660);
}

#[test]
fn missing_file_falls_back_to_defaults() {
    let dir = tempfile::tempdir().unwrap();
    let store = SettingsStore::new(dir.path().join("does-not-exist").join("settings.json"));
    assert_eq!(store.load(), AppSettings::default());
}

#[test]
fn saves_and_loads_settings_across_store_instances() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config").join("settings.json");
    let custom = AppSettings {
        theme: "light".into(),
        default_playback_speed: 0.75,
        last_opened_movie_id: Some(7),
        mpv_path: Some(r"C:\Tools\mpv\mpv.exe".into()),
        subtitle_language: "ES".into(),
        ..AppSettings::default()
    };
    {
        let store = SettingsStore::new(&path);
        let saved = store.save(&custom).unwrap();
        assert_eq!(saved.subtitle_language, "es");
    }
    let loaded = SettingsStore::new(&path).load();
    assert_eq!(loaded.theme, "light");
    assert_eq!(loaded.default_playback_speed, 0.75);
    assert_eq!(loaded.last_opened_movie_id, Some(7));
    assert_eq!(loaded.mpv_path.as_deref(), Some(r"C:\Tools\mpv\mpv.exe"));
    assert_eq!(loaded.subtitle_language, "es");
}

#[test]
fn normalizes_invalid_values() {
    let normalized = AppSettings {
        theme: "neon".into(),
        default_playback_speed: 99.0,
        last_opened_movie_id: None,
        mpv_path: Some("   ".into()),
        subtitle_language: "english language!".into(),
        ..AppSettings::default()
    }
    .normalized();
    assert_eq!(normalized.theme, "dark");
    assert_eq!(normalized.default_playback_speed, 4.0);
    assert_eq!(normalized.mpv_path, None);
    assert_eq!(normalized.subtitle_language, "en");

    let slow = AppSettings {
        default_playback_speed: 0.01,
        ..AppSettings::default()
    }
    .normalized();
    assert_eq!(slow.default_playback_speed, 0.25);
}

#[test]
fn subtitle_display_preferences_are_saved_and_normalized() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.json");
    let custom = AppSettings {
        subtitle_panel_height: 320,
        subtitle_panel_position: "bottom".into(),
        subtitle_font_size: 18,
        subtitle_text_color: "#FFEEDD".into(),
        subtitle_background_opacity: 0.6,
        subtitle_highlight_color: "#0f0".into(),
        subtitle_auto_scroll: false,
        ..AppSettings::default()
    };
    let saved = SettingsStore::new(&path).save(&custom).unwrap();
    assert_eq!(saved.subtitle_text_color, "#ffeedd");
    assert_eq!(saved.subtitle_highlight_color, "#00ff00");

    // A fresh store (as after an app restart) reads the same values.
    let loaded = SettingsStore::new(&path).load();
    assert_eq!(loaded.subtitle_panel_height, 320);
    assert_eq!(loaded.subtitle_panel_position, "bottom");
    assert_eq!(loaded.subtitle_font_size, 18);
    assert_eq!(loaded.subtitle_text_color, "#ffeedd");
    assert_eq!(loaded.subtitle_background_opacity, 0.6);
    assert_eq!(loaded.subtitle_highlight_color, "#00ff00");
    assert!(!loaded.subtitle_auto_scroll);

    // Out-of-range and invalid values fall back to safe defaults.
    let bad = AppSettings {
        subtitle_panel_height: 5000,
        subtitle_panel_position: "left".into(),
        subtitle_font_size: 2,
        subtitle_text_color: "red".into(),
        subtitle_background_opacity: 9.0,
        subtitle_highlight_color: "#12345".into(),
        ..AppSettings::default()
    }
    .normalized();
    assert_eq!(bad.subtitle_panel_height, 600);
    assert_eq!(bad.subtitle_panel_position, "right");
    assert_eq!(bad.subtitle_font_size, 11);
    assert_eq!(bad.subtitle_text_color, "#e9ecf1");
    assert_eq!(bad.subtitle_background_opacity, 1.0);
    assert_eq!(bad.subtitle_highlight_color, "#6aa4ff");

    let tiny = AppSettings {
        subtitle_panel_height: 10,
        subtitle_background_opacity: -1.0,
        ..AppSettings::default()
    }
    .normalized();
    assert_eq!(tiny.subtitle_panel_height, 140);
    assert_eq!(tiny.subtitle_background_opacity, 0.0);
}

#[test]
fn older_settings_files_without_subtitle_panel_fields_still_load() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.json");
    std::fs::write(&path, r#"{ "theme": "light", "subtitleLanguage": "es" }"#).unwrap();
    let loaded = SettingsStore::new(&path).load();
    assert_eq!(loaded.theme, "light");
    assert_eq!(loaded.subtitle_language, "es");
    assert_eq!(loaded.subtitle_font_size, 15);
    assert!(loaded.subtitle_auto_scroll);
}

#[test]
fn broken_json_falls_back_to_defaults() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.json");
    std::fs::write(&path, "{ this is not json").unwrap();
    let store = SettingsStore::new(&path);
    assert_eq!(store.load(), AppSettings::default());
}
