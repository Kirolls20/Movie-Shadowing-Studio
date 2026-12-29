//! Live subtitles: pure rules, and the complete chain with real MPV, the real
//! speech model and spoken audio with known times.

mod common;

use common::{hide_console, mpv_exe, wait_until};
use movie_shadowing_studio_lib::services::live_subtitles::{
    render_srt, should_publish, Cue, LiveOptions, LiveSubtitles,
};
use movie_shadowing_studio_lib::services::mpv::{MpvPlayer, PlayerEvent, SpawnOptions};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

fn cue(start: f64, end: f64, text: &str, shown: bool) -> Cue {
    Cue { start, end, text: text.into(), shown }
}

#[test]
fn srt_lines_never_overlap_and_contain_no_markup() {
    let cues = [cue(1.0, 4.0, "One <b>two</b>", false), cue(3.5, 5.0, "Three\nfour", false)];
    assert_eq!(
        render_srt(&cues),
        "1\n00:00:01,000 --> 00:00:03,500\nOne btwo/b\n\n\
         2\n00:00:03,500 --> 00:00:05,000\nThree\nfour\n\n"
    );
}

#[test]
fn updates_wait_until_no_subtitle_is_visible() {
    let visible = cue(10.0, 13.0, "visible", true);
    let later = cue(20.0, 22.0, "later", false);
    let soon = cue(13.2, 15.0, "soon", false);
    assert!(!should_publish(&[visible.clone(), later.clone()], 11_000));
    assert!(should_publish(&[visible.clone(), later.clone()], 14_000));
    assert!(should_publish(&[visible.clone(), soon], 12_000), "needed now");
    assert!(!should_publish(&[visible], 14_000), "nothing new");
    assert!(!should_publish(&[later], 30_000), "too old to matter");
}

/// Ends the programs of a test, also when it fails.
struct Cleanup(Arc<MpvPlayer>, LiveSubtitles);

impl Drop for Cleanup {
    fn drop(&mut self) {
        self.1.shutdown();
        self.0.dispose();
    }
}

const SENTENCES: [(f64, &str); 5] = [
    (3.0, "The weather is beautiful this morning."),
    (12.0, "Where did you leave the car keys?"),
    (30.0, "My brother works in a small hospital."),
    (60.0, "Please close the window before you leave."),
    (75.0, "Thank you very much for your help."),
];

fn backend() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../backend")
}

/// Speech from the voice that comes with Windows, at known times.
fn spoken_movie(dir: &Path) -> PathBuf {
    let mut script = String::from(
        "Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer;",
    );
    let mut ffmpeg = Command::new("ffmpeg");
    ffmpeg.args(["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=24:d=90"]);
    let (mut filter, mut labels) = (String::new(), String::new());
    for (index, (start, text)) in SENTENCES.iter().enumerate() {
        let wav = dir.join(format!("{index}.wav"));
        script += &format!("$s.SetOutputToWaveFile('{}'); $s.Speak('{text}');", wav.display());
        ffmpeg.arg("-i").arg(&wav);
        // The voice adds silence before the first word; remove it.
        filter += &format!(
            "[{}]silenceremove=1:0:-45dB,aresample=48000,asetpts=N/SR/TB,adelay={}[a{index}];",
            index + 1,
            (start * 1000.0) as u32
        );
        labels += &format!("[a{index}]");
    }
    script += "$s.Dispose()";
    let mut speak = Command::new("powershell");
    speak.args(["-NoProfile", "-Command", &script]);
    hide_console(&mut speak);
    assert!(speak.status().unwrap().success(), "Windows speech is required");
    let movie = dir.join("Spoken.mkv");
    filter += &format!("{labels}amix=inputs={}:normalize=0,asetpts=N/SR/TB,apad=whole_dur=90[a]", SENTENCES.len());
    ffmpeg.args(["-filter_complex", &filter, "-map", "0:v", "-map", "[a]", "-t", "90"]);
    ffmpeg.args(["-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac"]).arg(&movie);
    hide_console(&mut ffmpeg);
    assert!(ffmpeg.status().unwrap().success());
    movie
}

fn shown_text(player: &MpvPlayer) -> String {
    let value = player.get_property("sub-text").unwrap_or_default();
    value.as_str().unwrap_or("").replace('\n', " ")
}

/// Waits for text that contains `word` and returns the movie position then.
fn wait_for_word(dir: &Path, player: &MpvPlayer, word: &str) -> f64 {
    let deadline = Instant::now() + Duration::from_secs(25);
    loop {
        if shown_text(player).to_lowercase().contains(word) {
            return player.get_property("time-pos").unwrap().as_f64().unwrap();
        }
        if Instant::now() >= deadline {
            let read = |name: &str| std::fs::read_to_string(dir.join(name)).unwrap_or_default();
            panic!(
                "'{word}' never appeared; position {:?}\nsubtitles:\n{}\nlog:\n{}\ntracks: {:?}",
                player.get_property("time-pos"),
                read("mss-live-subtitles.srt"),
                read("live-subtitles.log"),
                player.get_property("track-list").map(|tracks| tracks.to_string())
            );
        }
        std::thread::sleep(Duration::from_millis(15));
    }
}

#[test]
fn transcribes_shows_and_follows_a_real_movie() {
    if !backend().join("models/base/model.bin").is_file() {
        eprintln!("SKIPPED: run scripts/setup-live-subtitles.ps1 to test live subtitles");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let movie = spoken_movie(dir.path());
    let external = dir.path().join("Other.srt");
    std::fs::write(&external, "1\n00:00:00,000 --> 00:01:30,000\nExternal file\n").unwrap();

    let live: Arc<OnceLock<LiveSubtitles>> = Arc::default();
    let statuses = Arc::new(Mutex::new(Vec::new()));
    let (hook, events) = (live.clone(), Arc::new(Mutex::new(Vec::new())));
    let seen = events.clone();
    let options = SpawnOptions {
        extra_args: vec!["--vo=null".into(), "--ao=null".into()],
        ..SpawnOptions::default()
    };
    let player = MpvPlayer::spawn(&mpv_exe(), options, move |event| {
        if let (PlayerEvent::Time { position_ms }, Some(live)) = (&event, hook.get()) {
            live.on_time(*position_ms, 1.0);
        }
        if matches!(event, PlayerEvent::Paused { .. } | PlayerEvent::EndFile { .. }) {
            seen.lock().unwrap().push(event);
        }
    })
    .unwrap();
    let sink = statuses.clone();
    let _ = live.set(LiveSubtitles::new(dir.path(), dir.path(), move |status| {
        sink.lock().unwrap().push(status)
    }));
    let live = live.get().unwrap();
    let _cleanup = Cleanup(player.clone(), live.clone());

    player.open(movie.to_str().unwrap(), 0).unwrap();
    wait_until(Duration::from_secs(10), || player.snapshot().position_ms > 300);
    player.add_subtitle_file(external.to_str().unwrap()).unwrap();
    player.set_subtitle_delay(0.4).unwrap();
    events.lock().unwrap().clear();

    let start = |language: Option<&str>| {
        let options = LiveOptions {
            movie_path: movie.to_string_lossy().into_owned(),
            language: language.map(str::to_string),
            quality: "fast".into(),
        };
        live.start(player.clone(), options).unwrap();
    };
    start(None);
    assert_ne!(shown_text(&player), "External file");

    // Normal playback: the text appears when the sentence is spoken.
    let at = wait_for_word(dir.path(), &player, "keys");
    assert!((at - 12.0).abs() < 0.6, "shown at {at}");
    assert_eq!(live.status().language.as_deref(), Some("en"));
    assert_eq!(player.subtitle_tracks().len(), 1, "the live track is not listed as a file");

    // Forwards, then back to a part that is already done.
    player.seek_ms(57_000).unwrap();
    let at = wait_for_word(dir.path(), &player, "window");
    assert!((at - 60.0).abs() < 0.6, "shown at {at}");
    let back = Instant::now();
    player.seek_ms(12_500).unwrap();
    wait_for_word(dir.path(), &player, "keys");
    assert!(back.elapsed() < Duration::from_millis(500), "replay must be immediate");

    // Paused: work continues, the text stays.
    player.pause().unwrap();
    player.seek_ms(30_600).unwrap();
    wait_for_word(dir.path(), &player, "hospital");
    player.play().unwrap();

    // Double speed keeps the text with the movie.
    player.set_speed(2.0).unwrap();
    player.seek_ms(72_000).unwrap();
    let at = wait_for_word(dir.path(), &player, "thank");
    assert!((at - 75.0).abs() < 0.7, "shown at {at}");
    player.set_speed(1.0).unwrap();

    // The offset of a file does not move live text, but is kept for the file.
    assert!(live.keep_delay(0.4));
    assert_eq!(player.get_property("sub-delay").unwrap().as_f64(), Some(0.0));

    // Off and on repeatedly; off returns to the external file and its delay.
    for _ in 0..5 {
        live.stop(true);
        wait_until(Duration::from_secs(2), || shown_text(&player) == "External file");
        assert_eq!(player.get_property("sub-delay").unwrap().as_f64(), Some(0.4));
        start(Some("en"));
    }
    player.seek_ms(29_000).unwrap();
    wait_for_word(dir.path(), &player, "hospital");
    live.stop(false);
    assert_eq!(live.status().state, "off");

    let interruptions = events.lock().unwrap().iter().filter(|event| {
        !matches!(event, PlayerEvent::Paused { .. })
    }).count();
    assert_eq!(interruptions, 0, "playback must not stop");
    assert_eq!(events.lock().unwrap().len(), 2, "only the pause and play of this test");
    assert!(statuses.lock().unwrap().iter().all(|status| status.state != "error"));

    live.shutdown();
    // Everything is gone after the shutdown.
    assert!(!dir.path().join("mss-live-subtitles.srt").exists());
    player.dispose();
}
