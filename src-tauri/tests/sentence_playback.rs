mod common;

use common::{generate_clip, mpv_exe, wait_for_event, wait_until};
use movie_shadowing_studio_lib::services::mpv::{MpvPlayer, PlayerEvent, SpawnOptions};
use serde_json::Value;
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

fn open_loaded(player: &MpvPlayer, events: &Receiver<PlayerEvent>, path: &Path) {
    player.open(path.to_str().unwrap(), 0).unwrap();
    wait_for_event(events, EVENT_TIMEOUT, |event| {
        matches!(event, PlayerEvent::Loaded { .. })
    });
}

fn sub_text(player: &MpvPlayer) -> String {
    match player.get_property("sub-text") {
        Ok(Value::String(text)) => text,
        _ => String::new(),
    }
}

const SRT: &str = "1\n00:00:00,500 --> 00:00:02,000\nHello there.\n\n2\n00:00:02,500 --> 00:00:04,000\nSecond line.\n";

// ---------------------------------------------------------------------------
// Sentence-end pause boundary
// ---------------------------------------------------------------------------

#[test]
fn pause_gate_pauses_at_sentence_end_and_can_replay_the_sentence() {
    let dir = tempfile::tempdir().unwrap();
    let video = generate_clip(dir.path(), "Sentence Clip.mp4", 20);
    let (player, events) = spawn_test_player();
    open_loaded(&player, &events, &video);

    // Select the sentence [1000 ms, 1500 ms] three times: like replaying it.
    for round in 0..3 {
        let token = player.set_pause_at(Some(1500));
        assert!(token > 0);
        player.seek_ms(1000).unwrap();
        player.set_paused(false).unwrap();

        let reached = wait_for_event(&events, EVENT_TIMEOUT, |event| {
            matches!(event, PlayerEvent::PauseAtReached { .. })
        });
        match reached {
            PlayerEvent::PauseAtReached {
                token: got_token,
                position_ms,
            } => {
                assert_eq!(got_token, token, "round {round}");
                assert!(
                    position_ms >= 1500,
                    "round {round}: paused before the end: {position_ms} ms"
                );
                assert!(
                    position_ms <= 1500 + 300,
                    "round {round}: paused too late: {position_ms} ms"
                );
            }
            _ => unreachable!(),
        }
        wait_until(Duration::from_secs(3), || player.snapshot().paused);
        let paused_at = player.snapshot().position_ms;
        assert!(paused_at >= 1500, "round {round}: paused at {paused_at} ms");
        // The pause holds: the position does not move on.
        std::thread::sleep(Duration::from_millis(250));
        let later = player.snapshot().position_ms;
        assert!(
            (later - paused_at).abs() <= 40,
            "round {round}: position moved while paused ({paused_at} -> {later})"
        );
    }
    player.dispose();
}

#[test]
fn pause_gate_works_at_changed_playback_speed() {
    let dir = tempfile::tempdir().unwrap();
    let video = generate_clip(dir.path(), "Speed Clip.mp4", 20);
    let (player, events) = spawn_test_player();
    open_loaded(&player, &events, &video);

    player.set_speed(2.0).unwrap();
    let token = player.set_pause_at(Some(2000));
    player.seek_ms(1500).unwrap();
    player.set_paused(false).unwrap();

    let reached = wait_for_event(&events, EVENT_TIMEOUT, |event| {
        matches!(event, PlayerEvent::PauseAtReached { .. })
    });
    match reached {
        PlayerEvent::PauseAtReached {
            token: got_token,
            position_ms,
        } => {
            assert_eq!(got_token, token);
            assert!(position_ms >= 2000, "paused early: {position_ms} ms");
            assert!(position_ms <= 2000 + 450, "paused late: {position_ms} ms");
        }
        _ => unreachable!(),
    }
    wait_until(Duration::from_secs(3), || player.snapshot().paused);
    assert!((player.snapshot().speed - 2.0).abs() < 0.01);

    // Still at 2x: pause halfway through a sentence and resume to its end.
    player.seek_ms(1500).unwrap();
    player.set_paused(true).unwrap();
    wait_until(Duration::from_secs(3), || player.snapshot().paused);
    let token2 = player.set_pause_at(Some(4000));
    player.set_paused(false).unwrap();
    let reached = wait_for_event(&events, EVENT_TIMEOUT, |event| {
        matches!(event, PlayerEvent::PauseAtReached { .. })
    });
    match reached {
        PlayerEvent::PauseAtReached {
            token: got_token,
            position_ms,
        } => {
            assert_eq!(got_token, token2);
            assert!(position_ms >= 4000, "paused early: {position_ms} ms");
        }
        _ => unreachable!(),
    }
    wait_until(Duration::from_secs(3), || player.snapshot().paused);
    player.dispose();
}

#[test]
fn clearing_or_replacing_the_gate_ignores_stale_sentence_ends() {
    let dir = tempfile::tempdir().unwrap();
    let video = generate_clip(dir.path(), "Gate Clip.mp4", 20);
    let (player, events) = spawn_test_player();
    open_loaded(&player, &events, &video);

    // 1. Clearing the gate: the old sentence end must not pause playback.
    let _old = player.set_pause_at(Some(1200));
    player.seek_ms(1000).unwrap();
    player.set_paused(false).unwrap();
    assert_eq!(player.set_pause_at(None), 0);
    std::thread::sleep(Duration::from_millis(900));
    assert!(
        !player.snapshot().paused,
        "a cleared gate must not pause playback"
    );
    assert!(player.snapshot().position_ms > 1500);
    while let Ok(event) = events.try_recv() {
        assert!(
            !matches!(event, PlayerEvent::PauseAtReached { .. }),
            "a cleared gate must not report a boundary"
        );
    }

    // 2. Rapid switch to another sentence: the new gate replaces the old one.
    let first = player.set_pause_at(Some(1600));
    player.seek_ms(1300).unwrap();
    player.set_paused(false).unwrap();
    let second = player.set_pause_at(Some(4000));
    assert_ne!(first, second);
    player.seek_ms(3300).unwrap();
    player.set_paused(false).unwrap();

    let reached = wait_for_event(&events, EVENT_TIMEOUT, |event| {
        matches!(event, PlayerEvent::PauseAtReached { .. })
    });
    match reached {
        PlayerEvent::PauseAtReached {
            token: got_token,
            position_ms,
        } => {
            assert_eq!(got_token, second, "only the newest gate may fire");
            assert!(
                position_ms >= 4000,
                "the new sentence was paused at its old boundary: {position_ms} ms"
            );
        }
        _ => unreachable!(),
    }
    wait_until(Duration::from_secs(3), || player.snapshot().paused);

    // 3. A user seek during repeat is followed by a fresh gate.
    let token = player.set_pause_at(Some(5000));
    player.seek_ms(4600).unwrap();
    player.set_paused(false).unwrap();
    let reached = wait_for_event(&events, EVENT_TIMEOUT, |event| {
        matches!(event, PlayerEvent::PauseAtReached { .. })
    });
    assert!(matches!(reached, PlayerEvent::PauseAtReached { token: got, .. } if got == token));
    wait_until(Duration::from_secs(3), || player.snapshot().paused);

    player.dispose();
}

#[test]
fn choosing_an_earlier_sentence_while_playing_does_not_pause_before_the_seek() {
    let dir = tempfile::tempdir().unwrap();
    let video = generate_clip(dir.path(), "Earlier Clip.mp4", 20);
    let (player, events) = spawn_test_player();
    open_loaded(&player, &events, &video);

    for round in 0..3 {
        player.seek_ms(8000).unwrap();
        player.set_paused(false).unwrap();
        wait_until(Duration::from_secs(5), || {
            player.snapshot().position_ms > 8100
        });

        // The new sentence end is already behind the playback position. The
        // seek follows a moment later, like separate calls from the UI.
        let token = player.set_pause_at(Some(2000));
        std::thread::sleep(Duration::from_millis(150));
        player.seek_ms(1500).unwrap();
        player.set_paused(false).unwrap();

        let reached = wait_for_event(&events, EVENT_TIMEOUT, |event| {
            matches!(event, PlayerEvent::PauseAtReached { .. })
        });
        match reached {
            PlayerEvent::PauseAtReached {
                token: got_token,
                position_ms,
            } => {
                assert_eq!(got_token, token, "round {round}");
                assert!(
                    (2000..=2300).contains(&position_ms),
                    "round {round}: paused at {position_ms} ms instead of the sentence end"
                );
            }
            _ => unreachable!(),
        }
        wait_until(Duration::from_secs(3), || player.snapshot().paused);
    }
    player.dispose();
}

// ---------------------------------------------------------------------------
// Subtitle delay (synchronization), reload and remove
// ---------------------------------------------------------------------------

#[test]
fn subtitle_delay_reload_and_remove_work_with_a_real_srt_file() {
    let dir = tempfile::tempdir().unwrap();
    let video = generate_clip(dir.path(), "Subtitle Clip.mp4", 10);
    let srt_path = dir.path().join("Study Sub ü 中文.srt");
    std::fs::write(&srt_path, SRT).unwrap();
    let (player, events) = spawn_test_player();
    open_loaded(&player, &events, &video);

    player.add_subtitle_file(srt_path.to_str().unwrap()).unwrap();
    wait_until(Duration::from_secs(10), || player.subtitle_tracks().len() == 1);
    let track_id = player.subtitle_tracks()[0].id;
    assert!(player.subtitle_tracks()[0].external);

    // At 700 ms the first cue ("Hello there.") is on screen.
    player.set_paused(true).unwrap();
    player.seek_ms(700).unwrap();
    wait_until(Duration::from_secs(5), || {
        sub_text(&player).contains("Hello there.")
    });

    // +1.5 s delay: at 700 ms the cue is not shown yet.
    player.set_subtitle_delay(1.5).unwrap();
    player.seek_ms(700).unwrap();
    wait_until(Duration::from_secs(5), || sub_text(&player).trim().is_empty());

    // At 2700 ms the delayed cue is on screen, and the second cue is not.
    player.seek_ms(2700).unwrap();
    wait_until(Duration::from_secs(5), || {
        sub_text(&player).contains("Hello there.")
    });

    // Reset the delay: the original timing is back.
    player.set_subtitle_delay(0.0).unwrap();
    player.seek_ms(2700).unwrap();
    wait_until(Duration::from_secs(5), || sub_text(&player).trim().is_empty());
    player.seek_ms(700).unwrap();
    wait_until(Duration::from_secs(5), || {
        sub_text(&player).contains("Hello there.")
    });

    // Reload after the file changed on disk.
    let updated = std::fs::read_to_string(&srt_path)
        .unwrap()
        .replace("Hello there.", "Reloaded line.");
    std::fs::write(&srt_path, updated).unwrap();
    player.reload_subtitle().unwrap();
    player.seek_ms(650).unwrap();
    player.seek_ms(700).unwrap();
    wait_until(Duration::from_secs(5), || {
        sub_text(&player).contains("Reloaded line.")
    });

    // Invalid track ids are rejected cleanly.
    assert_eq!(
        player.remove_subtitle(0).unwrap_err().code,
        "INVALID_ARGUMENT"
    );

    // Removing the external track removes only that track.
    player.remove_subtitle(track_id).unwrap();
    wait_until(Duration::from_secs(10), || player.subtitle_tracks().is_empty());
    assert!(player.is_alive());
    assert!(matches!(player.get_property("time-pos"), Ok(value) if value.is_number()));

    // The original subtitle file is untouched by the player.
    assert!(std::fs::read_to_string(&srt_path)
        .unwrap()
        .contains("Reloaded line."));

    player.dispose();
}
