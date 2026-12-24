mod common;

use common::{generate_clip, mpv_exe, wait_for_event, wait_until};
use movie_shadowing_studio_lib::services::mpv::{locate_mpv, MpvPlayer, PlayerEvent, SpawnOptions};
use std::path::Path;
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const EVENT_TIMEOUT: Duration = Duration::from_secs(20);

/// Spawns a real MPV process with null video/audio output for headless tests.
/// The IPC protocol, decoder and playback clock are the real ones.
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

#[test]
fn locates_the_bundled_mpv_executable() {
    let location = locate_mpv(None, None, None).expect("mpv should be located");
    assert!(location.path.is_file(), "{}", location.path.display());
    let x = location.path.to_string_lossy().to_lowercase();
    assert!(x.ends_with("mpv.exe"));
}

#[test]
fn configured_path_takes_priority_and_bad_path_reports_mpv_not_found() {
    let exe = mpv_exe();
    let location = locate_mpv(Some(exe.to_str().unwrap()), None, None).unwrap();
    assert_eq!(location.source, "settings");
    assert_eq!(location.path, exe);

    let error = locate_mpv(Some(r"C:\missing\mpv.exe"), None, None).unwrap_err();
    assert_eq!(error.code, "MPV_NOT_FOUND");
}

#[test]
fn spawning_with_missing_executable_fails_cleanly() {
    let error = MpvPlayer::spawn(Path::new(r"C:\missing\mpv.exe"), SpawnOptions::default(), |_| {})
        .err()
        .expect("spawn should fail");
    assert_eq!(error.code, "MPV_NOT_FOUND");
    assert!(error.message.contains("missing"));
}

#[test]
fn plays_pauses_seeks_and_controls_a_real_mp4() {
    let dir = tempfile::tempdir().unwrap();
    // Spaces and non-English characters in the media path.
    let video = generate_clip(dir.path(), "Test Movie ü 中文 日本語.mp4", 20);
    let (player, events) = spawn_test_player();
    assert!(player.is_alive());

    player.open(video.to_str().unwrap(), 0).unwrap();

    let loaded = wait_for_event(&events, EVENT_TIMEOUT, |event| {
        matches!(event, PlayerEvent::Loaded { .. })
    });
    let duration_ms = match loaded {
        PlayerEvent::Loaded { duration_ms, .. } => duration_ms.expect("duration should be reported"),
        _ => unreachable!(),
    };
    assert!(duration_ms > 15_000, "duration was {duration_ms} ms");

    // Playback advances.
    wait_until(Duration::from_secs(10), || player.snapshot().position_ms > 400);
    let snapshot = player.snapshot();
    assert!(snapshot.loaded);
    assert!(!snapshot.paused);
    assert!(!snapshot.ended);
    let time_pos = player.get_property("time-pos").unwrap();
    assert!(time_pos.as_f64().unwrap() > 0.2, "time-pos was {time_pos}");
    let reported_duration = player.get_property("duration").unwrap();
    assert!(reported_duration.as_f64().unwrap() > 15.0);

    // Pause: position must stop changing.
    player.pause().unwrap();
    wait_until(Duration::from_secs(5), || player.snapshot().paused);
    let paused_at = player.snapshot().position_ms;
    std::thread::sleep(Duration::from_millis(300));
    let still_at = player.snapshot().position_ms;
    assert!(
        (still_at - paused_at).abs() <= 150,
        "position moved while paused: {paused_at} -> {still_at}"
    );

    // Seek while paused lands near the requested position.
    player.seek_ms(5_000).unwrap();
    wait_until(Duration::from_secs(5), || {
        let position = player.snapshot().position_ms;
        (4_600..=5_600).contains(&position)
    });

    // Resume from the new position.
    player.play().unwrap();
    wait_until(Duration::from_secs(5), || !player.snapshot().paused);
    wait_until(Duration::from_secs(10), || player.snapshot().position_ms > 5_400);

    // Speed change (and clamping).
    player.set_speed(1.5).unwrap();
    wait_until(Duration::from_secs(5), || (player.snapshot().speed - 1.5).abs() < 0.01);
    let speed = player.get_property("speed").unwrap();
    assert!((speed.as_f64().unwrap() - 1.5).abs() < 0.01);
    player.set_speed(99.0).unwrap();
    wait_until(Duration::from_secs(5), || (player.snapshot().speed - 4.0).abs() < 0.01);
    player.set_speed(1.0).unwrap();
    wait_until(Duration::from_secs(5), || (player.snapshot().speed - 1.0).abs() < 0.01);

    // Volume change (and clamping).
    player.set_volume(35.0).unwrap();
    wait_until(Duration::from_secs(5), || (player.snapshot().volume - 35.0).abs() < 0.01);
    let volume = player.get_property("volume").unwrap();
    assert!((volume.as_f64().unwrap() - 35.0).abs() < 0.01);
    player.set_volume(-10.0).unwrap();
    wait_until(Duration::from_secs(5), || player.snapshot().volume <= 0.01);
    player.set_volume(80.0).unwrap();
    wait_until(Duration::from_secs(5), || (player.snapshot().volume - 80.0).abs() < 0.01);

    // Subtitle visibility toggle.
    player.set_subtitle_visibility(false).unwrap();
    wait_until(Duration::from_secs(5), || !player.snapshot().subtitle_visible);
    player.set_subtitle_visibility(true).unwrap();
    wait_until(Duration::from_secs(5), || player.snapshot().subtitle_visible);

    // End of file: keep-open shows the last frame and reports "eof".
    player.seek_ms(duration_ms - 300).unwrap();
    let ended = wait_for_event(&events, EVENT_TIMEOUT, |event| {
        matches!(event, PlayerEvent::EndFile { reason } if reason == "eof")
    });
    assert!(matches!(ended, PlayerEvent::EndFile { .. }));
    wait_until(Duration::from_secs(5), || player.snapshot().ended);

    // "Watch again" restarts from the beginning.
    player.play().unwrap();
    wait_until(Duration::from_secs(10), || {
        let state = player.snapshot();
        !state.ended && !state.paused && state.position_ms < 6_000
    });

    // Stop returns the player to idle.
    player.stop().unwrap();
    wait_for_event(&events, EVENT_TIMEOUT, |event| {
        matches!(event, PlayerEvent::EndFile { reason } if reason == "stop")
    });
    wait_until(Duration::from_secs(5), || !player.snapshot().loaded);

    // The same MPV process opens a second file (MKV) at a start position.
    let second = generate_clip(dir.path(), "Second Clip.mkv", 12);
    player.open(second.to_str().unwrap(), 2_000).unwrap();
    let second_loaded = wait_for_event(&events, EVENT_TIMEOUT, |event| {
        matches!(event, PlayerEvent::Loaded { path, .. } if path == second.to_str().unwrap())
    });
    match second_loaded {
        PlayerEvent::Loaded { duration_ms, .. } => {
            assert!(duration_ms.unwrap_or(0) > 8_000);
        }
        _ => unreachable!(),
    }
    // Resume position is applied after file-loaded.
    wait_until(Duration::from_secs(10), || {
        let state = player.snapshot();
        state.position_ms >= 1_800 && state.position_ms < 11_000 && !state.paused
    });

    player.dispose();
    assert!(!player.is_alive());
    // Dispose is safe to call twice.
    player.dispose();
    assert!(!player.is_alive());
}

#[test]
fn reports_end_file_error_for_a_missing_file() {
    let dir = tempfile::tempdir().unwrap();
    let missing = dir.path().join("no such movie.mp4");
    let (player, events) = spawn_test_player();
    player.open(missing.to_str().unwrap(), 0).unwrap();
    let event = wait_for_event(&events, EVENT_TIMEOUT, |event| {
        matches!(event, PlayerEvent::EndFile { .. })
    });
    match event {
        PlayerEvent::EndFile { reason } => assert_eq!(reason, "error"),
        _ => unreachable!(),
    }
    // The process stays alive after a failed load and can play another file.
    assert!(player.is_alive());
    let video = generate_clip(dir.path(), "After Error.mp4", 4);
    player.open(video.to_str().unwrap(), 0).unwrap();
    wait_for_event(&events, EVENT_TIMEOUT, |event| {
        matches!(event, PlayerEvent::Loaded { .. })
    });
    player.dispose();
}

#[test]
fn dispose_terminates_the_mpv_process() {
    let (player, _events) = spawn_test_player();
    assert!(player.is_alive());
    player.dispose();
    assert!(!player.is_alive());
    // Commands after dispose fail with a clean error instead of hanging.
    let error = player.pause().unwrap_err();
    assert!(
        error.code == "PLAYER_NOT_READY" || error.code == "MPV_COMMAND_FAILED",
        "unexpected error: {error:?}"
    );
}
