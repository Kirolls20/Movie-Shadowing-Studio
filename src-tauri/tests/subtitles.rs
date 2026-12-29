mod common;

use common::{generate_clip, hide_console, mpv_exe, require_ffmpeg, wait_for_event, wait_until};
use movie_shadowing_studio_lib::services::mpv::{
    CinemaDisplay, CinemaSubtitleStyle, MpvPlayer, PlayerEvent, SpawnOptions,
};
use movie_shadowing_studio_lib::services::subtitles::{
    language_matches, parse_audio_tracks, parse_track_list, pick_preferred_subtitle,
    validate_subtitle_file, SubtitleTrack,
};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const EVENT_TIMEOUT: Duration = Duration::from_secs(20);

fn spawn_test_player() -> (Arc<MpvPlayer>, Receiver<PlayerEvent>) {
    let exe = mpv_exe();
    let (sender, receiver) = channel();
    let sender = Mutex::new(sender);
    let player = MpvPlayer::spawn(
        &exe,
        SpawnOptions {
            embed_hwnd: None,
            log_file: None,
            extra_args: vec!["--vo=null".into(), "--ao=null".into()],
        },
        move |event| {
            let _ = sender.lock().unwrap().send(event);
        },
    )
    .expect("MPV should start and complete the IPC handshake");
    (player, receiver)
}

fn write_file(path: &Path, content: &str) {
    std::fs::write(path, content).expect("write test file");
}

fn track(id: i64, lang: Option<&str>, forced: bool, default: bool) -> SubtitleTrack {
    SubtitleTrack {
        id,
        title: None,
        lang: lang.map(|value| value.to_string()),
        external: false,
        forced,
        default,
        selected: false,
        file_name: None,
        external_filename: None,
        codec: None,
    }
}

fn has_language(tracks: &[SubtitleTrack], language: &str) -> bool {
    tracks
        .iter()
        .any(|track| track.lang.as_deref().map(|lang| language_matches(language, lang)).unwrap_or(false))
}

fn selected_track(tracks: &[SubtitleTrack]) -> Option<&SubtitleTrack> {
    tracks.iter().find(|track| track.selected)
}

const SRT: &str = "1\n00:00:00,500 --> 00:00:02,000\nHello there.\n\n2\n00:00:02,500 --> 00:00:04,000\nSecond line.\n";

const ARABIC_SRT: &str = "1\n00:00:00,500 --> 00:00:02,000\nمرحبا\n\n2\n00:00:02,500 --> 00:00:04,000\nسطر ثان\n";

const ASS: &str = "[Script Info]\nScriptType: v4.00+\nPlayResX: 640\nPlayResY: 480\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,2,2,10,10,10,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:00.50,0:00:02.00,Default,,0,0,0,,Styled line.\n";

const VTT: &str = "WEBVTT\n\n00:00:00.500 --> 00:00:02.000\nWeb subtitle line.\n";

/// Creates an 8 second MKV with two embedded subtitle tracks:
/// English (`eng`, marked default) and Arabic (`ara`).
fn generate_movie_with_subtitles(dir: &Path) -> PathBuf {
    let base = generate_clip(dir, "Subtitle Source.mp4", 8);
    let eng = dir.join("source.eng.srt");
    let ara = dir.join("source.ara.srt");
    write_file(&eng, SRT);
    write_file(&ara, ARABIC_SRT);
    let output = dir.join("Movie with Subs.mkv");
    let mut command = Command::new("ffmpeg");
    command
        .args(["-y", "-v", "error", "-i"])
        .arg(&base)
        .arg("-i")
        .arg(&eng)
        .arg("-i")
        .arg(&ara)
        .args([
            "-map",
            "0:v:0",
            "-map",
            "0:a:0",
            "-map",
            "1:0",
            "-map",
            "2:0",
            "-c:v",
            "copy",
            "-c:a",
            "copy",
            "-c:s",
            "srt",
            "-metadata:s:s:0",
            "language=eng",
            "-metadata:s:s:0",
            "title=English",
            "-metadata:s:s:1",
            "language=ara",
            "-metadata:s:s:1",
            "title=Arabic",
            "-disposition:s:0",
            "default",
            "-disposition:s:1",
            "0",
        ])
        .arg(&output)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    hide_console(&mut command);
    let result = command.output().expect("ffmpeg should start");
    assert!(
        result.status.success(),
        "ffmpeg failed: {}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert!(output.is_file());
    output
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

#[test]
fn language_matching_handles_iso_code_variants() {
    assert!(language_matches("en", "eng"));
    assert!(language_matches("EN", "en"));
    assert!(language_matches("en", "en-US"));
    assert!(language_matches("en", "eng-USA"));
    assert!(language_matches("ar", "ara"));
    assert!(language_matches("zh", "chi"));
    assert!(language_matches("zh", "zho"));
    assert!(language_matches("fr", "fre"));
    assert!(language_matches("de", "ger"));
    assert!(language_matches("he", "iw"));
    assert!(!language_matches("en", "ara"));
    assert!(!language_matches("en", "und"));
    assert!(!language_matches("en", ""));
    assert!(!language_matches("", "eng"));
    // Unknown but equal codes still match.
    assert!(language_matches("xx", "xx"));
}

#[test]
fn preferred_subtitle_picks_regular_track_then_default_then_first() {
    let tracks = vec![
        track(1, Some("eng"), true, false),
        track(2, Some("eng"), false, true),
        track(3, Some("eng"), false, false),
        track(4, Some("ara"), false, false),
    ];
    assert_eq!(pick_preferred_subtitle(&tracks, "en"), Some(2));
    assert_eq!(pick_preferred_subtitle(&tracks, "ar"), Some(4));
    assert_eq!(pick_preferred_subtitle(&tracks, "ja"), None);

    // Only a forced track matches the language: it is still selected.
    let forced_only = vec![track(5, Some("spa"), true, false), track(6, Some("eng"), false, false)];
    assert_eq!(pick_preferred_subtitle(&forced_only, "es"), Some(5));

    // Same rank: file order wins.
    let same_rank = vec![track(7, Some("eng"), false, false), track(8, Some("eng"), false, false)];
    assert_eq!(pick_preferred_subtitle(&same_rank, "en"), Some(7));

    // Tracks without a language never match.
    let unknown = vec![track(9, None, false, true)];
    assert_eq!(pick_preferred_subtitle(&unknown, "en"), None);
}

#[test]
fn parses_only_subtitle_tracks_from_mpv_track_list() {
    let value = json!([
        { "id": 1, "type": "video", "codec": "hevc", "selected": true },
        { "id": 1, "type": "audio", "lang": "eng", "codec": "aac", "selected": true },
        {
            "id": 1, "type": "sub", "lang": "eng", "title": "English", "default": true,
            "selected": true, "main-selection": 0, "codec": "subrip", "external": false
        },
        {
            "id": 2, "type": "sub", "lang": "ara", "forced": true, "selected": false,
            "main-selection": 1, "codec": "subrip", "external": false
        },
        {
            "id": 3, "type": "sub", "lang": "und", "external": true, "selected": false,
            "external-filename": "C:\\Movies\\My Film\\Subs\\My Film.en.srt", "codec": "subrip"
        },
        { "type": "sub", "title": "No id" }
    ]);
    let tracks = parse_track_list(&value);
    assert_eq!(tracks.len(), 3);

    assert_eq!(tracks[0].id, 1);
    assert_eq!(tracks[0].lang.as_deref(), Some("eng"));
    assert_eq!(tracks[0].title.as_deref(), Some("English"));
    assert!(tracks[0].default && tracks[0].selected && !tracks[0].external);
    assert_eq!(tracks[0].codec.as_deref(), Some("subrip"));

    assert_eq!(tracks[1].id, 2);
    assert!(tracks[1].forced);
    // main-selection 1 is the secondary subtitle, not the selected `sid`.
    assert!(!tracks[1].selected);

    assert_eq!(tracks[2].id, 3);
    assert!(tracks[2].external);
    // "und" means undetermined and is dropped.
    assert_eq!(tracks[2].lang, None);
    assert_eq!(tracks[2].file_name.as_deref(), Some("My Film.en.srt"));

    assert!(parse_track_list(&json!(null)).is_empty());
}

#[test]
fn deduplicates_an_auto_loaded_and_app_added_external_subtitle() {
    let value = json!([
        {
            "id": 1, "type": "sub", "lang": "eng", "external": false,
            "selected": false, "main-selection": 2
        },
        {
            "id": 2, "type": "sub", "external": true, "selected": false,
            "external-filename": "C:\\Movies\\Film\\Film.srt", "codec": "subrip"
        },
        {
            "id": 3, "type": "sub", "external": true, "selected": true,
            "main-selection": 0, "external-filename": "c:/movies/film/film.SRT", "codec": "subrip"
        }
    ]);
    let tracks = parse_track_list(&value);
    assert_eq!(tracks.len(), 2);
    let external: Vec<_> = tracks.iter().filter(|track| track.external).collect();
    assert_eq!(external.len(), 1);
    // The selected duplicate (id 3) is the one kept.
    assert_eq!(external[0].id, 3);
    assert!(external[0].selected);

    // With no external selected, the first entry is kept so the row stays stable.
    let off = json!([
        { "id": 2, "type": "sub", "external": true, "external-filename": "C:\\a.srt" },
        { "id": 3, "type": "sub", "external": true, "external-filename": "C:\\A.SRT" }
    ]);
    let tracks = parse_track_list(&off);
    assert_eq!(tracks.len(), 1);
    assert_eq!(tracks[0].id, 2);
}

#[test]
fn parses_audio_tracks_from_mpv_track_list() {
    let value = json!([
        { "id": 1, "type": "video", "codec": "h264", "selected": true },
        {
            "id": 1, "type": "audio", "lang": "eng", "title": "English 5.1", "codec": "aac",
            "demux-channel-count": 6, "default": true, "selected": true,
            "main-selection": 0, "external": false
        },
        {
            "id": 2, "type": "audio", "lang": "ara", "codec": "ac3", "channels": 2,
            "default": false, "selected": false, "main-selection": 1, "external": false
        },
        {
            "id": 3, "type": "audio", "lang": "und", "title": "Commentary",
            "selected": true, "main-selection": 0, "external": true
        },
        { "type": "audio", "title": "No id" }
    ]);
    let tracks = parse_audio_tracks(&value);
    assert_eq!(tracks.len(), 3);

    assert_eq!(tracks[0].id, 1);
    assert_eq!(tracks[0].lang.as_deref(), Some("eng"));
    assert_eq!(tracks[0].title.as_deref(), Some("English 5.1"));
    assert_eq!(tracks[0].codec.as_deref(), Some("aac"));
    assert_eq!(tracks[0].channels, Some(6));
    assert!(tracks[0].default && tracks[0].selected && !tracks[0].external);

    assert_eq!(tracks[1].id, 2);
    assert_eq!(tracks[1].lang.as_deref(), Some("ara"));
    assert_eq!(tracks[1].channels, Some(2));
    assert!(!tracks[1].selected && !tracks[1].default);

    assert_eq!(tracks[2].id, 3);
    // "und" is undetermined and must not be shown as a language.
    assert_eq!(tracks[2].lang, None);
    assert_eq!(tracks[2].title.as_deref(), Some("Commentary"));
    assert_eq!(tracks[2].codec, None);
    assert!(tracks[2].external);
    assert!(tracks[2].selected, "main-selection 0 marks the active track");

    assert!(parse_audio_tracks(&json!(null)).is_empty());
}

#[test]
fn validates_subtitle_files() {
    let dir = tempfile::tempdir().unwrap();
    for name in ["Movie.srt", "Movie.ASS", "Movie.vtt", "Movie.ssa", "Movie.sub", "Film ü 中文.srt"] {
        let path = dir.path().join(name);
        write_file(&path, "x");
        let resolved = validate_subtitle_file(path.to_str().unwrap()).expect(name);
        assert_eq!(resolved, path);
    }

    let missing = dir.path().join("missing.srt");
    assert_eq!(
        validate_subtitle_file(missing.to_str().unwrap()).unwrap_err().code,
        "FILE_NOT_FOUND"
    );

    let text = dir.path().join("notes.txt");
    write_file(&text, "not subtitles");
    assert_eq!(
        validate_subtitle_file(text.to_str().unwrap()).unwrap_err().code,
        "UNSUPPORTED_FORMAT"
    );

    assert_eq!(
        validate_subtitle_file(dir.path().to_str().unwrap()).unwrap_err().code,
        "NOT_A_FILE"
    );
    assert_eq!(validate_subtitle_file("  ").unwrap_err().code, "INVALID_PATH");
}

// ---------------------------------------------------------------------------
// Real MPV: embedded and external subtitle tracks
// ---------------------------------------------------------------------------

#[test]
fn default_language_selects_matching_embedded_track() {
    let dir = tempfile::tempdir().unwrap();
    let movie = generate_movie_with_subtitles(dir.path());
    let (player, events) = spawn_test_player();

    // The default subtitle language from Settings is applied at file load.
    player.set_preferred_subtitle_language(Some("ar".to_string()));
    player.open(movie.to_str().unwrap(), 0).unwrap();
    wait_for_event(&events, EVENT_TIMEOUT, |event| {
        matches!(event, PlayerEvent::Loaded { .. })
    });
    wait_until(Duration::from_secs(10), || player.subtitle_tracks().len() == 2);

    let tracks = player.subtitle_tracks();
    assert!(has_language(&tracks, "en"), "tracks: {tracks:?}");
    assert!(has_language(&tracks, "ar"), "tracks: {tracks:?}");
    assert!(tracks.iter().all(|track| !track.external));
    assert!(tracks.iter().any(|track| track.title.as_deref() == Some("Arabic")));
    assert!(tracks.iter().any(|track| track.default), "English should be the default track");

    // Arabic was chosen by the preference, not by the container default.
    wait_until(Duration::from_secs(5), || {
        selected_track(&player.subtitle_tracks())
            .and_then(|track| track.lang.as_deref())
            .map(|lang| language_matches("ar", lang))
            .unwrap_or(false)
    });

    let arabic_id = selected_track(&player.subtitle_tracks()).unwrap().id;
    let english_id = player
        .subtitle_tracks()
        .iter()
        .find(|track| {
            track
                .lang
                .as_deref()
                .map(|lang| language_matches("en", lang))
                .unwrap_or(false)
        })
        .unwrap()
        .id;
    assert_ne!(arabic_id, english_id);

    // Pick the English track explicitly.
    player.select_subtitle(Some(english_id)).unwrap();
    wait_until(Duration::from_secs(10), || {
        selected_track(&player.subtitle_tracks()).map(|track| track.id) == Some(english_id)
    });
    wait_until(Duration::from_secs(5), || player.snapshot().subtitle_visible);
    assert_eq!(player.get_property("sid").unwrap().as_i64(), Some(english_id));

    // Turn subtitles off.
    player.select_subtitle(None).unwrap();
    wait_until(Duration::from_secs(10), || {
        player.subtitle_tracks().iter().all(|track| !track.selected)
    });
    // MPV reports a turned-off `sid` as JSON `false` (or null on some builds).
    let sid = player.get_property("sid").unwrap();
    assert!(
        sid.is_null() || sid == json!(false) || sid.as_str() == Some("no"),
        "sid should be off, was {sid}"
    );
    // The tracks stay listed while subtitles are off.
    assert_eq!(player.subtitle_tracks().len(), 2);

    // Invalid track ids are rejected cleanly.
    assert_eq!(
        player.select_subtitle(Some(0)).unwrap_err().code,
        "INVALID_ARGUMENT"
    );

    player.dispose();
}

#[test]
fn loads_external_srt_ass_and_vtt_subtitle_files() {
    let dir = tempfile::tempdir().unwrap();
    let movie = generate_movie_with_subtitles(dir.path());
    let (player, events) = spawn_test_player();
    player.open(movie.to_str().unwrap(), 0).unwrap();
    wait_for_event(&events, EVENT_TIMEOUT, |event| {
        matches!(event, PlayerEvent::Loaded { .. })
    });
    wait_until(Duration::from_secs(10), || player.subtitle_tracks().len() == 2);

    // External SRT with spaces and non-English characters in the path.
    let srt_path = dir.path().join("External Sub ü 中文.srt");
    write_file(&srt_path, SRT);
    player.add_subtitle_file(srt_path.to_str().unwrap()).unwrap();
    wait_until(Duration::from_secs(10), || {
        let tracks = player.subtitle_tracks();
        tracks.len() == 3 && selected_track(&tracks).map(|track| track.external) == Some(true)
    });
    let tracks = player.subtitle_tracks();
    let external = selected_track(&tracks).unwrap();
    assert!(external.external);
    assert_eq!(external.file_name.as_deref(), Some("External Sub ü 中文.srt"));
    assert!(player.snapshot().subtitle_visible);
    let sid = player.get_property("sid").unwrap();
    assert!(
        sid.as_i64() == Some(external.id) || sid.as_str() == Some(&external.id.to_string()),
        "sid was {sid}"
    );

    // ASS file: added as a new external track and selected.
    let ass_path = dir.path().join("Styled.ass");
    write_file(&ass_path, ASS);
    player.add_subtitle_file(ass_path.to_str().unwrap()).unwrap();
    wait_until(Duration::from_secs(10), || {
        let tracks = player.subtitle_tracks();
        tracks.len() == 4
            && selected_track(&tracks).and_then(|track| track.file_name.as_deref())
                == Some("Styled.ass")
    });

    // WebVTT file.
    let vtt_path = dir.path().join("Web.vtt");
    write_file(&vtt_path, VTT);
    player.add_subtitle_file(vtt_path.to_str().unwrap()).unwrap();
    wait_until(Duration::from_secs(10), || {
        let tracks = player.subtitle_tracks();
        tracks.len() == 5
            && selected_track(&tracks).and_then(|track| track.file_name.as_deref())
                == Some("Web.vtt")
    });

    // Back to an embedded track after external ones.
    let embedded_id = player
        .subtitle_tracks()
        .iter()
        .find(|track| !track.external)
        .unwrap()
        .id;
    player.select_subtitle(Some(embedded_id)).unwrap();
    wait_until(Duration::from_secs(10), || {
        selected_track(&player.subtitle_tracks()).map(|track| track.id) == Some(embedded_id)
    });

    // Bad subtitle files give clean errors and do not break playback.
    let missing = dir.path().join("missing.srt");
    assert_eq!(
        player.add_subtitle_file(missing.to_str().unwrap()).unwrap_err().code,
        "FILE_NOT_FOUND"
    );
    let text = dir.path().join("notes.txt");
    write_file(&text, "not subtitles");
    assert_eq!(
        player.add_subtitle_file(text.to_str().unwrap()).unwrap_err().code,
        "UNSUPPORTED_FORMAT"
    );
    assert!(player.is_alive());
    assert_eq!(player.subtitle_tracks().len(), 5);
    assert!(matches!(
        player.get_property("time-pos"),
        Ok(value) if value.is_number()
    ));

    player.dispose();
}

/// Creates an 8 second MKV with two audio tracks (English default, Arabic).
fn generate_movie_with_audio_tracks(dir: &Path) -> PathBuf {
    let base = generate_clip(dir, "Audio Source.mp4", 8);
    let output = dir.join("Multi Audio.mkv");
    let mut command = Command::new("ffmpeg");
    command
        .arg("-y")
        .args(["-v", "error", "-i"])
        .arg(&base)
        .args(["-map", "0:v:0", "-map", "0:a:0", "-map", "0:a:0", "-c", "copy"])
        .args(["-metadata:s:a:0", "language=eng", "-metadata:s:a:0", "title=English"])
        .args(["-metadata:s:a:1", "language=ara", "-metadata:s:a:1", "title=Arabic"])
        .args(["-disposition:a:0", "default", "-disposition:a:1", "0"])
        .arg(&output)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    hide_console(&mut command);
    let result = command.output().expect("ffmpeg should start");
    assert!(
        result.status.success(),
        "ffmpeg failed: {}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert!(output.is_file());
    output
}

#[test]
fn lists_and_switches_audio_tracks_without_restarting_playback() {
    let dir = tempfile::tempdir().unwrap();
    let movie = generate_movie_with_audio_tracks(dir.path());
    let (player, events) = spawn_test_player();
    player.open(movie.to_str().unwrap(), 0).unwrap();
    wait_for_event(&events, EVENT_TIMEOUT, |event| {
        matches!(event, PlayerEvent::Loaded { .. })
    });
    wait_until(Duration::from_secs(10), || player.audio_tracks().len() == 2);
    wait_until(Duration::from_secs(10), || {
        player.audio_tracks().iter().filter(|track| track.selected).count() == 1
    });

    let tracks = player.audio_tracks();
    assert!(tracks.iter().any(|track| track.lang.as_deref() == Some("eng")));
    assert!(tracks.iter().any(|track| track.lang.as_deref() == Some("ara")));
    assert!(tracks.iter().any(|track| track.title.as_deref() == Some("English")));
    assert!(tracks.iter().any(|track| track.title.as_deref() == Some("Arabic")));
    assert!(tracks.iter().all(|track| track.codec.is_some()));
    assert!(tracks.iter().any(|track| track.default));
    assert_eq!(tracks.iter().filter(|track| track.selected).count(), 1);

    let selected = tracks.iter().find(|track| track.selected).unwrap().id;
    let other = tracks.iter().find(|track| track.id != selected).unwrap().id;

    // Let playback advance, then switch tracks. The position must keep moving
    // forward and the player must stay in the playing state.
    wait_until(Duration::from_secs(5), || {
        player.snapshot().position_ms >= 600
    });
    let before = player.snapshot().position_ms;
    player.select_audio(other).unwrap();
    wait_until(Duration::from_secs(10), || {
        player
            .audio_tracks()
            .iter()
            .find(|track| track.selected)
            .map(|track| track.id)
            == Some(other)
    });
    let after = player.snapshot();
    assert!(!after.paused, "switching audio must not pause playback");
    assert!(
        after.position_ms >= before,
        "switching audio must not reset playback (before {before}, after {})",
        after.position_ms
    );
    assert_eq!(player.get_property("aid").unwrap().as_i64(), Some(other));

    // Invalid ids fail cleanly.
    assert_eq!(
        player.select_audio(0).unwrap_err().code,
        "INVALID_ARGUMENT"
    );
    assert!(player.is_alive());
    player.dispose();
}

#[test]
fn applies_cinema_subtitle_style_to_mpv_properties() {
    let dir = tempfile::tempdir().unwrap();
    let movie = generate_movie_with_subtitles(dir.path());
    let (player, events) = spawn_test_player();
    player.open(movie.to_str().unwrap(), 0).unwrap();
    wait_for_event(&events, EVENT_TIMEOUT, |event| {
        matches!(event, PlayerEvent::Loaded { .. })
    });

    let style = CinemaSubtitleStyle {
        font_family: "Georgia".into(),
        font_size: 48.0,
        text_color: "#ffe9a6".into(),
        background_opacity: 0.45,
        vertical_position: 10.0,
        max_width: 70,
    };
    player.apply_cinema_subtitle_style(&style).unwrap();
    assert_eq!(player.get_property("sub-font").unwrap().as_str(), Some("Georgia"));
    assert_eq!(player.get_property("sub-font-size").unwrap().as_f64(), Some(48.0));
    // MPV reports colors in canonical #AARRGGBB form.
    assert_eq!(player.get_property("sub-color").unwrap().as_str(), Some("#FFFFE9A6"));
    assert_eq!(player.get_property("sub-pos").unwrap().as_f64(), Some(90.0));
    assert_eq!(player.get_property("sub-margin-x").unwrap().as_i64(), Some(192));
    assert_eq!(player.get_property("sub-border-style").unwrap().as_str(), Some("background-box"));
    // 0.45 * 255 rounds to 0x73 in MPV's #AARRGGBB syntax.
    assert_eq!(player.get_property("sub-back-color").unwrap().as_str(), Some("#73000000"));
    assert_eq!(player.get_property("sub-ass-override").unwrap().as_str(), Some("force"));

    // Zero background opacity switches to outlined text without a box.
    let outlined = CinemaSubtitleStyle {
        background_opacity: 0.0,
        text_color: "#bad".into(),
        ..style
    };
    player.apply_cinema_subtitle_style(&outlined).unwrap();
    assert_eq!(player.get_property("sub-border-style").unwrap().as_str(), Some("outline-and-shadow"));
    assert_eq!(player.get_property("sub-color").unwrap().as_str(), Some("#FFBBAADD"));

    player.dispose();
}

#[test]
fn cinema_display_modes_apply_mpv_properties_without_interrupting_playback() {
    let dir = tempfile::tempdir().unwrap();
    let movie = generate_clip(dir.path(), "Display Source.mp4", 8);
    let (player, events) = spawn_test_player();
    player.open(movie.to_str().unwrap(), 0).unwrap();
    wait_for_event(&events, EVENT_TIMEOUT, |event| {
        matches!(event, PlayerEvent::Loaded { .. })
    });
    wait_until(Duration::from_secs(10), || player.snapshot().position_ms >= 600);
    let before = player.snapshot().position_ms;

    // Fit: keep the whole frame, no crop or stretch.
    player
        .apply_cinema_display(&CinemaDisplay {
            mode: "fit".into(),
            ..CinemaDisplay::default()
        })
        .unwrap();
    assert_eq!(player.get_property("keepaspect").unwrap().as_bool(), Some(true));
    assert_eq!(player.get_property("panscan").unwrap().as_f64(), Some(0.0));
    assert_eq!(player.get_property("video-zoom").unwrap().as_f64(), Some(0.0));
    let crop = player.get_property("video-crop").unwrap();
    assert!(
        crop.is_null() || crop.as_str() == Some(""),
        "fit must not crop the video, video-crop was {crop}"
    );

    // Fill Screen: keep aspect and pan-scan to 1.0 (crop the excess edges).
    player
        .apply_cinema_display(&CinemaDisplay {
            mode: "fill".into(),
            ..CinemaDisplay::default()
        })
        .unwrap();
    assert_eq!(player.get_property("keepaspect").unwrap().as_bool(), Some(true));
    assert_eq!(player.get_property("panscan").unwrap().as_f64(), Some(1.0));

    // Stretch: fill the area without preserving aspect ratio.
    player
        .apply_cinema_display(&CinemaDisplay {
            mode: "stretch".into(),
            ..CinemaDisplay::default()
        })
        .unwrap();
    assert_eq!(player.get_property("keepaspect").unwrap().as_bool(), Some(false));
    assert_eq!(player.get_property("panscan").unwrap().as_f64(), Some(0.0));

    // Zoom: 200% -> video-zoom = log2(2) = 1.0, with pan offsets.
    player
        .apply_cinema_display(&CinemaDisplay {
            mode: "zoom".into(),
            zoom_percent: 200.0,
            pan_x_percent: 50.0,
            pan_y_percent: -25.0,
            ..CinemaDisplay::default()
        })
        .unwrap();
    assert_eq!(player.get_property("keepaspect").unwrap().as_bool(), Some(true));
    let video_zoom = player.get_property("video-zoom").unwrap().as_f64().unwrap();
    assert!((video_zoom - 1.0).abs() < 1e-6, "video-zoom was {video_zoom}");
    assert_eq!(player.get_property("video-pan-x").unwrap().as_f64(), Some(0.5));
    assert_eq!(player.get_property("video-pan-y").unwrap().as_f64(), Some(-0.25));

    // Manual crop of encoded black borders: the test clip is 320x240.
    // 10% top + 10% bottom = 24 px each -> 320x192+0+24.
    player
        .apply_cinema_display(&CinemaDisplay {
            mode: "fit".into(),
            crop_top_percent: 10.0,
            crop_bottom_percent: 10.0,
            ..CinemaDisplay::default()
        })
        .unwrap();
    assert_eq!(
        player.get_property("video-crop").unwrap().as_str(),
        Some("320x192+0+24")
    );
    // The video output picks up the crop (allow the next frame to configure).
    wait_until(Duration::from_secs(3), || {
        player
            .get_property("video-out-params")
            .ok()
            .map(|out| {
                out.get("crop-h").and_then(|v| v.as_i64()) == Some(192)
                    && out.get("crop-y").and_then(|v| v.as_i64()) == Some(24)
            })
            .unwrap_or(false)
    });

    // Changing the crop again uses the original source size, not 192.
    player
        .apply_cinema_display(&CinemaDisplay {
            mode: "fit".into(),
            crop_top_percent: 5.0,
            crop_bottom_percent: 0.0,
            ..CinemaDisplay::default()
        })
        .unwrap();
    assert_eq!(
        player.get_property("video-crop").unwrap().as_str(),
        Some("320x228+0+12")
    );

    // Reset crop.
    player.apply_cinema_display(&CinemaDisplay::default()).unwrap();
    let crop = player.get_property("video-crop").unwrap();
    assert!(
        crop.is_null() || crop.as_str() == Some(""),
        "reset crop must clear video-crop, was {crop}"
    );

    // None of the mode changes paused, seeked backwards or stopped playback.
    let after = player.snapshot();
    assert!(!after.paused, "changing display mode must not pause playback");
    assert!(
        after.position_ms >= before,
        "changing display mode must not reset playback (before {before}, after {})",
        after.position_ms
    );
    assert!(player.is_alive());

    // Out-of-range values are clamped safely.
    player
        .apply_cinema_display(&CinemaDisplay {
            mode: "bogus".into(),
            zoom_percent: 9999.0,
            pan_x_percent: -999.0,
            pan_y_percent: 999.0,
            crop_top_percent: -5.0,
            crop_bottom_percent: -5.0,
            crop_left_percent: -5.0,
            crop_right_percent: f64::NAN,
        })
        .unwrap();
    assert_eq!(player.get_property("keepaspect").unwrap().as_bool(), Some(true));
    assert_eq!(player.get_property("panscan").unwrap().as_f64(), Some(0.0));
    assert_eq!(player.get_property("video-zoom").unwrap().as_f64(), Some(0.0));

    player.dispose();
}

fn cinema_test_subtitle_style() -> CinemaSubtitleStyle {
    CinemaSubtitleStyle {
        font_family: "Segoe UI".into(),
        font_size: 42.0,
        text_color: "#f4f1ea".into(),
        background_opacity: 0.45,
        vertical_position: 8.0,
        max_width: 80,
    }
}

fn assert_cinema_subtitles_visible(player: &MpvPlayer, track_id: i64, context: &str) {
    assert!(
        !player.snapshot().paused,
        "{context}: display change must not pause playback"
    );
    wait_until(Duration::from_secs(5), || player.snapshot().subtitle_visible);
    let sid = player.get_property("sid").unwrap();
    assert!(
        sid.as_i64() == Some(track_id) || sid.as_str() == Some(&track_id.to_string()),
        "{context}: subtitles must stay selected, sid was {sid}"
    );
    assert_eq!(
        player.get_property("sub-visibility").unwrap().as_bool(),
        Some(true),
        "{context}: subtitles must stay visible"
    );
    assert_eq!(
        player.get_property("sub-use-margins").unwrap().as_bool(),
        Some(true),
        "{context}: subtitle margins must stay enabled"
    );
    assert_eq!(
        player.get_property("sub-ass-force-margins").unwrap().as_bool(),
        Some(true),
        "{context}: forced subtitle margins must stay enabled"
    );
}

/// Creates a short MKV with one embedded English subtitle track for a given
/// source size/filter (used for 4:3, 21:9 and encoded black bar movie shapes).
fn generate_cinema_aspect_movie(
    dir: &Path,
    file_name: &str,
    video_source: &str,
    seconds: u32,
) -> PathBuf {
    require_ffmpeg();
    let base = dir.join(format!("{file_name}.source.mp4"));
    let srt = dir.join(format!("{file_name}.eng.srt"));
    write_file(
        &srt,
        &format!(
            "1\n00:00:00,000 --> 00:00:{seconds:02},000\nSubtitle line one stays visible.\n\n"
        ),
    );
    let mut command = Command::new("ffmpeg");
    command
        .args(["-y", "-v", "error", "-f", "lavfi", "-i", video_source])
        .args([
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=48000",
            "-t",
            &seconds.to_string(),
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "64k",
            "-shortest",
        ])
        .arg(&base)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    hide_console(&mut command);
    let result = command.output().expect("ffmpeg should start");
    assert!(
        result.status.success(),
        "ffmpeg failed for {file_name}: {}",
        String::from_utf8_lossy(&result.stderr)
    );

    // Remux separately so `-shortest` cannot drop the subtitle stream.
    let output = dir.join(file_name);
    let mut mux = Command::new("ffmpeg");
    mux.args(["-y", "-v", "error", "-i"])
        .arg(&base)
        .arg("-i")
        .arg(&srt)
        .args([
            "-map",
            "0:v:0",
            "-map",
            "0:a:0",
            "-map",
            "1:0",
            "-c:v",
            "copy",
            "-c:a",
            "copy",
            "-c:s",
            "srt",
            "-metadata:s:s:0",
            "language=eng",
            "-disposition:s:0",
            "default",
        ])
        .arg(&output)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    hide_console(&mut mux);
    let result = mux.output().expect("ffmpeg should start");
    assert!(
        result.status.success(),
        "ffmpeg mux failed for {file_name}: {}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert!(output.is_file());
    output
}

#[test]
fn cinema_display_modes_keep_aspect_crop_and_subtitles_for_4_3_21_9_and_encoded_bars() {
    let dir = tempfile::tempdir().unwrap();
    // file name, lavfi video source, source width, source height, crop for 10% bars.
    let cases = [
        (
            "4x3 Movie.mkv",
            "testsrc2=size=960x720:rate=12",
            960_i64,
            720_i64,
            None,
        ),
        (
            "21x9 Movie.mkv",
            "testsrc2=size=840x360:rate=12",
            840_i64,
            360_i64,
            None,
        ),
        (
            "Encoded Bars Movie.mkv",
            "testsrc2=size=480x216:rate=12,pad=480:270:0:27:black",
            480_i64,
            270_i64,
            Some("480x216+0+27"),
        ),
    ];
    for (file_name, video_source, width, height, encoded_crop) in cases {
        let movie = generate_cinema_aspect_movie(dir.path(), file_name, video_source, 10);
        let (player, events) = spawn_test_player();
        player.set_preferred_subtitle_language(Some("en".to_string()));
        player.open(movie.to_str().unwrap(), 0).unwrap();
        wait_for_event(&events, EVENT_TIMEOUT, |event| {
            matches!(event, PlayerEvent::Loaded { .. })
        });
        wait_until(Duration::from_secs(10), || {
            player
                .get_property("video-params")
                .ok()
                .map(|params| {
                    params.get("w").and_then(|value| value.as_i64()) == Some(width)
                        && params.get("h").and_then(|value| value.as_i64()) == Some(height)
                })
                .unwrap_or(false)
        });
        wait_until(Duration::from_secs(10), || {
            player.subtitle_tracks().iter().any(|track| track.selected)
        });
        let track_id = player
            .subtitle_tracks()
            .iter()
            .find(|track| track.selected)
            .unwrap()
            .id;
        player.select_subtitle(Some(track_id)).unwrap();
        player
            .apply_cinema_subtitle_style(&cinema_test_subtitle_style())
            .unwrap();
        wait_until(Duration::from_secs(5), || player.snapshot().subtitle_visible);
        wait_until(Duration::from_secs(10), || player.snapshot().position_ms >= 200);
        let start_position = player.snapshot().position_ms;

        // Fit: complete source frame, no pan-scan, zoom or crop.
        player
            .apply_cinema_display(&CinemaDisplay {
                mode: "fit".into(),
                ..CinemaDisplay::default()
            })
            .unwrap();
        assert_eq!(
            player.get_property("keepaspect").unwrap().as_bool(),
            Some(true),
            "{file_name} Fit keepaspect"
        );
        assert_eq!(
            player.get_property("panscan").unwrap().as_f64(),
            Some(0.0),
            "{file_name} Fit panscan"
        );
        assert_eq!(
            player.get_property("video-zoom").unwrap().as_f64(),
            Some(0.0),
            "{file_name} Fit zoom"
        );
        let crop = player.get_property("video-crop").unwrap();
        assert!(
            crop.is_null() || crop.as_str() == Some(""),
            "{file_name} Fit must keep the full frame, video-crop was {crop}"
        );
        let params = player.get_property("video-params").unwrap();
        assert_eq!(
            params.get("w").and_then(|value| value.as_i64()),
            Some(width),
            "{file_name} source width"
        );
        assert_eq!(
            params.get("h").and_then(|value| value.as_i64()),
            Some(height),
            "{file_name} source height"
        );
        assert_cinema_subtitles_visible(&player, track_id, &format!("{file_name} Fit"));

        // Fill Screen: aspect kept, pan-scan fills the area by cropping edges.
        player
            .apply_cinema_display(&CinemaDisplay {
                mode: "fill".into(),
                ..CinemaDisplay::default()
            })
            .unwrap();
        assert_eq!(
            player.get_property("keepaspect").unwrap().as_bool(),
            Some(true),
            "{file_name} Fill keepaspect"
        );
        assert_eq!(
            player.get_property("panscan").unwrap().as_f64(),
            Some(1.0),
            "{file_name} Fill panscan"
        );
        assert_eq!(
            player.get_property("video-zoom").unwrap().as_f64(),
            Some(0.0),
            "{file_name} Fill zoom"
        );
        assert_cinema_subtitles_visible(&player, track_id, &format!("{file_name} Fill"));

        // Zoom 115%: log2 exponent, aspect kept, no pan-scan.
        player
            .apply_cinema_display(&CinemaDisplay {
                mode: "zoom".into(),
                zoom_percent: 115.0,
                ..CinemaDisplay::default()
            })
            .unwrap();
        assert_eq!(
            player.get_property("keepaspect").unwrap().as_bool(),
            Some(true),
            "{file_name} Zoom keepaspect"
        );
        assert_eq!(
            player.get_property("panscan").unwrap().as_f64(),
            Some(0.0),
            "{file_name} Zoom panscan"
        );
        let zoom = player.get_property("video-zoom").unwrap().as_f64().unwrap();
        let expected_zoom = 1.15_f64.log2();
        assert!(
            (zoom - expected_zoom).abs() < 1e-6,
            "{file_name} Zoom video-zoom was {zoom}, expected {expected_zoom}"
        );
        assert_cinema_subtitles_visible(&player, track_id, &format!("{file_name} Zoom"));

        if let Some(expected_crop) = encoded_crop {
            // Manual crop of the 10% top/bottom black borders encoded in the file.
            let crop_fit = CinemaDisplay {
                mode: "fit".into(),
                crop_top_percent: 10.0,
                crop_bottom_percent: 10.0,
                ..CinemaDisplay::default()
            };
            player.apply_cinema_display(&crop_fit).unwrap();
            assert_eq!(
                player.get_property("video-crop").unwrap().as_str(),
                Some(expected_crop),
                "{file_name} manual crop"
            );
            wait_until(Duration::from_secs(3), || {
                player
                    .get_property("video-out-params")
                    .ok()
                    .map(|out| {
                        out.get("crop-h").and_then(|value| value.as_i64()) == Some(216)
                            && out.get("crop-y").and_then(|value| value.as_i64()) == Some(27)
                    })
                    .unwrap_or(false)
            });
            assert_cinema_subtitles_visible(&player, track_id, "Encoded Bars Fit + crop");

            // Crop also applies with Fill and Zoom; subtitles stay visible.
            player
                .apply_cinema_display(&CinemaDisplay {
                    mode: "fill".into(),
                    ..crop_fit.clone()
                })
                .unwrap();
            assert_eq!(
                player.get_property("panscan").unwrap().as_f64(),
                Some(1.0),
                "Encoded Bars Fill + crop panscan"
            );
            assert_eq!(
                player.get_property("video-crop").unwrap().as_str(),
                Some(expected_crop),
                "Encoded Bars Fill + crop must keep the manual crop"
            );
            assert_cinema_subtitles_visible(&player, track_id, "Encoded Bars Fill + crop");

            player
                .apply_cinema_display(&CinemaDisplay {
                    mode: "zoom".into(),
                    zoom_percent: 115.0,
                    ..crop_fit.clone()
                })
                .unwrap();
            let zoom_with_crop = player.get_property("video-zoom").unwrap().as_f64().unwrap();
            assert!(
                (zoom_with_crop - expected_zoom).abs() < 1e-6,
                "Encoded Bars Zoom + crop video-zoom was {zoom_with_crop}"
            );
            assert_eq!(
                player.get_property("video-crop").unwrap().as_str(),
                Some(expected_crop),
                "Encoded Bars Zoom + crop must keep the manual crop"
            );
            assert_cinema_subtitles_visible(&player, track_id, "Encoded Bars Zoom + crop");

            // Reset crop restores the full source frame.
            player.apply_cinema_display(&CinemaDisplay::default()).unwrap();
            let reset_crop = player.get_property("video-crop").unwrap();
            assert!(
                reset_crop.is_null() || reset_crop.as_str() == Some(""),
                "reset crop must clear video-crop, was {reset_crop}"
            );
            let params = player.get_property("video-params").unwrap();
            assert_eq!(
                params.get("h").and_then(|value| value.as_i64()),
                Some(height),
                "crop reset must keep the source height"
            );
            assert_cinema_subtitles_visible(&player, track_id, "Encoded Bars reset crop");
        }

        // Display changes never pause or restart playback.
        let after = player.snapshot();
        assert!(!after.paused, "{file_name}: display changes must not pause playback");
        assert!(
            after.position_ms >= start_position,
            "{file_name}: display changes must not reset playback (before {start_position}, after {})",
            after.position_ms
        );
        assert!(
            after.position_ms - start_position < 8_000,
            "{file_name}: playback should continue normally"
        );
        player.dispose();
    }
}
