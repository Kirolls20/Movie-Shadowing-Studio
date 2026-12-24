use movie_shadowing_studio_lib::services::settings::{AppSettings, SettingsStore};

#[test]
fn defaults_are_sensible() {
    let settings = AppSettings::default();
    assert_eq!(settings.theme, "dark");
    assert_eq!(settings.default_playback_speed, 1.0);
    assert_eq!(settings.last_opened_movie_id, None);
    assert_eq!(settings.mpv_path, None);
    assert_eq!(settings.subtitle_language, "en");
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
fn broken_json_falls_back_to_defaults() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.json");
    std::fs::write(&path, "{ this is not json").unwrap();
    let store = SettingsStore::new(&path);
    assert_eq!(store.load(), AppSettings::default());
}
