//! Live subtitles: controls the transcription process and shows its text.
//!
//! `backend/app/live/worker.py` transcribes the movie's audio track a little
//! ahead of playback. This module tells it the playback position and hands
//! finished lines to MPV as a normal subtitle track, so they are timed by the
//! movie itself and use the same style and placement as every other subtitle.

use crate::error::{AppError, AppResult};
use crate::services::mpv::MpvPlayer;
use crate::services::pybackend::locate_backend_dir;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fmt::Write as _;
use std::io::{BufRead, BufReader, Write as _};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

/// File name of the subtitle track given to MPV. Track lists leave it out.
pub const LIVE_FILE_NAME: &str = "mss-live-subtitles.srt";
/// The model stays loaded this long after switching off, for a quick return.
const UNLOAD_AFTER: Duration = Duration::from_secs(60);
const UPDATE_INTERVAL: Duration = Duration::from_secs(1);
/// A position this far from the expected one is a seek.
const SEEK_JUMP_MS: i64 = 800;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct Cue {
    pub start: f64,
    pub end: f64,
    pub text: String,
    /// MPV has this line already.
    #[serde(skip)]
    pub shown: bool,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LiveStatus {
    /// "off", "starting" (loading or first text), "active" or "error".
    pub state: &'static str,
    /// Spoken language, once known.
    pub language: Option<String>,
    /// "accurate" or "fast": the model in use.
    pub quality: Option<String>,
    /// This PC cannot keep up at the current speed.
    pub behind: bool,
    pub message: Option<String>,
}

impl LiveStatus {
    fn new(state: &'static str) -> Self {
        Self {
            state,
            ..Self::default()
        }
    }
}

type StatusCallback = Arc<dyn Fn(LiveStatus) + Send + Sync>;

struct Session {
    id: u64,
    player: Arc<MpvPlayer>,
    cues: Vec<Cue>,
    /// Subtitle track and delay to return to when live subtitles end.
    previous: (Option<i64>, f64),
    position_ms: i64,
    sent_at: Instant,
    sent_position_ms: i64,
}

struct Process {
    child: Child,
    commands: Sender<String>,
}

struct Inner {
    srt_path: PathBuf,
    log_path: PathBuf,
    on_status: StatusCallback,
    status: Mutex<LiveStatus>,
    session: Mutex<Option<Session>>,
    process: Mutex<Option<Process>>,
    /// Held while the MPV subtitle track changes.
    track: Mutex<()>,
    next_session: AtomicU64,
}

/// What to transcribe and how.
#[derive(Debug, Clone)]
pub struct LiveOptions {
    pub movie_path: String,
    /// Whisper language code, `None` to detect it.
    pub language: Option<String>,
    pub quality: String,
}

#[derive(Clone)]
pub struct LiveSubtitles(Arc<Inner>);

impl LiveSubtitles {
    pub fn new(
        data_dir: &Path,
        logs_dir: &Path,
        on_status: impl Fn(LiveStatus) + Send + Sync + 'static,
    ) -> Self {
        Self(Arc::new(Inner {
            srt_path: data_dir.join(LIVE_FILE_NAME),
            log_path: logs_dir.join("live-subtitles.log"),
            on_status: Arc::new(on_status),
            status: Mutex::new(LiveStatus::new("off")),
            session: Mutex::new(None),
            process: Mutex::new(None),
            track: Mutex::new(()),
            next_session: AtomicU64::new(1),
        }))
    }

    pub fn status(&self) -> LiveStatus {
        lock(&self.0.status).clone()
    }

    /// Live text is timed by the movie, so the offset of a subtitle file must not
    /// move it. While live subtitles are on, the offset is kept for later.
    /// Returns false when they are off and the offset applies now.
    pub fn keep_delay(&self, seconds: f64) -> bool {
        match lock(&self.0.session).as_mut() {
            Some(session) => {
                session.previous.1 = seconds;
                true
            }
            None => false,
        }
    }

    pub fn is_on(&self) -> bool {
        lock(&self.0.session).is_some()
    }

    /// Turns live subtitles on, or restarts them with other options. Playback
    /// continues undisturbed.
    pub fn start(&self, player: Arc<MpvPlayer>, options: LiveOptions) -> AppResult<()> {
        let audio = player.selected_audio_source()?;
        let previous = self.end_session(false);
        let previous = match previous {
            Some(previous) => previous,
            None => player.subtitle_selection()?,
        };
        let snapshot = player.snapshot();
        let id = self.0.next_session.fetch_add(1, Ordering::SeqCst);
        self.0.set_status(LiveStatus::new("starting"));
        let begin = (|| {
            player.select_subtitle(None)?;
            player.set_subtitle_visibility(true)?;
            player.set_subtitle_delay(0.0)?;
            *lock(&self.0.session) = Some(Session {
                id,
                player: player.clone(),
                cues: Vec::new(),
                previous,
                position_ms: snapshot.position_ms,
                sent_at: Instant::now(),
                sent_position_ms: snapshot.position_ms,
            });
            self.0.send(json!({
                "command": "start",
                "session": id,
                "path": audio.path.unwrap_or(options.movie_path),
                "stream": audio.stream_index,
                "offset": audio.start_time,
                "position": snapshot.position_ms as f64 / 1000.0,
                "speed": snapshot.speed,
                "language": options.language,
                "quality": options.quality,
            }))
        })();
        if let Err(error) = &begin {
            self.end_session(true);
            self.0.fail(error.message.clone());
        }
        begin
    }

    /// Turns live subtitles off. `restore` returns to the subtitle that was
    /// selected before; pass `false` when the user has chosen another one.
    pub fn stop(&self, restore: bool) {
        if self.end_session(restore).is_none() {
            // Also clears an error that is still shown.
            self.0.set_status(LiveStatus::new("off"));
            return;
        }
        if lock(&self.0.process).is_some() {
            let _ = self.0.send(json!({ "command": "stop" }));
        }
        self.0.set_status(LiveStatus::new("off"));
        let inner = self.0.clone();
        let stopped_at = inner.next_session.load(Ordering::SeqCst);
        thread::spawn(move || {
            thread::sleep(UNLOAD_AFTER);
            if inner.next_session.load(Ordering::SeqCst) == stopped_at
                && lock(&inner.session).is_none()
            {
                inner.kill_process();
            }
        });
    }

    /// Ends the transcription process and removes the temporary file.
    pub fn shutdown(&self) {
        lock(&self.0.session).take();
        self.0.kill_process();
        let _ = std::fs::remove_file(&self.0.srt_path);
    }

    /// Follows playback. Called on MPV's reader thread, so it never waits.
    pub fn on_time(&self, position_ms: i64, speed: f64) {
        let update = {
            let mut session = lock(&self.0.session);
            let Some(session) = session.as_mut() else {
                return;
            };
            session.position_ms = position_ms;
            let elapsed = session.sent_at.elapsed();
            let expected =
                session.sent_position_ms + (elapsed.as_secs_f64() * 1000.0 * speed) as i64;
            if elapsed < UPDATE_INTERVAL && (position_ms - expected).abs() < SEEK_JUMP_MS {
                false
            } else {
                session.sent_at = Instant::now();
                session.sent_position_ms = position_ms;
                true
            }
        };
        if update {
            // The process may be starting: skipping one update is harmless.
            if let Ok(process) = self.0.process.try_lock() {
                if let Some(process) = process.as_ref() {
                    let position = position_ms as f64 / 1000.0;
                    let line = json!({ "command": "update", "position": position, "speed": speed });
                    let _ = process.commands.send(line.to_string());
                }
            }
        }
        self.0.publish_if_due();
    }

    fn end_session(&self, restore: bool) -> Option<(Option<i64>, f64)> {
        let _track = lock(&self.0.track);
        let session = lock(&self.0.session).take()?;
        let player = &session.player;
        let _ = player.remove_live_subtitles(LIVE_FILE_NAME);
        let _ = player.set_subtitle_delay(session.previous.1);
        if restore {
            if let Some(track) = session.previous.0 {
                let _ = player.select_subtitle(Some(track));
            }
        }
        Some(session.previous)
    }
}

impl Inner {
    fn set_status(&self, status: LiveStatus) {
        {
            let mut current = lock(&self.status);
            if *current == status {
                return;
            }
            *current = status.clone();
        }
        (self.on_status)(status);
    }

    fn change_status(&self, change: impl FnOnce(&mut LiveStatus)) {
        let mut status = lock(&self.status).clone();
        change(&mut status);
        self.set_status(status);
    }

    fn fail(&self, message: String) {
        self.set_status(LiveStatus {
            message: Some(message),
            ..LiveStatus::new("error")
        });
    }

    fn send(self: &Arc<Self>, message: Value) -> AppResult<()> {
        let mut process = lock(&self.process);
        let running = process
            .as_mut()
            .is_some_and(|process| matches!(process.child.try_wait(), Ok(None)));
        if !running {
            *process = Some(self.spawn()?);
        }
        process
            .as_ref()
            .and_then(|process| process.commands.send(message.to_string()).ok())
            .ok_or_else(|| AppError::internal("The live subtitle process is not running."))
    }

    fn spawn(self: &Arc<Self>) -> AppResult<Process> {
        let failed = |message: String| AppError::new("LIVE_SUBTITLES_FAILED", message);
        let backend = locate_backend_dir()?;
        let python = std::env::var_os("MSS_LIVE_PYTHON")
            .map(PathBuf::from)
            .unwrap_or_else(|| backend.join(".venv").join("Scripts").join("python.exe"));
        let models = std::env::var_os("MSS_MODELS_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| backend.join("models"));
        if !python.is_file() {
            return Err(failed(
                "Live subtitles are not installed. Run scripts/setup-live-subtitles.ps1.".into(),
            ));
        }
        let log = std::fs::File::create(&self.log_path)
            .map_err(|error| failed(format!("Could not create the live subtitle log: {error}")))?;
        let mut command = Command::new(python);
        command
            .args(["-m", "app.live.worker"])
            .arg(models)
            .current_dir(&backend)
            .env("PYTHONDONTWRITEBYTECODE", "1")
            .env("HF_HUB_OFFLINE", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::from(log));
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
            command.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
        }
        let mut child = command
            .spawn()
            .map_err(|error| failed(format!("Could not start live subtitles: {error}")))?;
        let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            return Err(failed("Could not connect to the live subtitle process.".into()));
        };
        let (commands, queue) = channel::<String>();
        // Closing the channel closes stdin, which ends the process.
        thread::spawn(move || {
            for line in queue {
                if writeln!(stdin, "{line}").and_then(|()| stdin.flush()).is_err() {
                    break;
                }
            }
        });
        let inner = self.clone();
        let pid = child.id();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Ok(event) = serde_json::from_str::<Value>(&line) {
                    inner.handle_event(&event);
                }
            }
            inner.process_ended(pid);
        });
        Ok(Process { child, commands })
    }

    fn kill_process(&self) {
        if let Some(mut process) = lock(&self.process).take() {
            drop(process.commands);
            let _ = process.child.kill();
            let _ = process.child.wait();
        }
    }

    /// The process stopped by itself (it is taken out before a wanted stop).
    fn process_ended(self: &Arc<Self>, pid: u32) {
        {
            let mut process = lock(&self.process);
            if process.as_ref().map(|process| process.child.id()) != Some(pid) {
                return;
            }
            *process = None;
        }
        if lock(&self.session).is_some() {
            LiveSubtitles(self.clone()).end_session(true);
            self.fail(format!(
                "Live subtitles stopped unexpectedly. Turn them on again, or see {}.",
                self.log_path.display()
            ));
        }
    }

    fn handle_event(self: &Arc<Self>, event: &Value) {
        let session_id = event.get("session").and_then(Value::as_u64);
        if lock(&self.session).as_ref().map(|session| session.id) != session_id {
            return; // From an earlier movie or language.
        }
        let text = |key: &str| event.get(key).and_then(Value::as_str).map(str::to_string);
        match event.get("event").and_then(Value::as_str) {
            Some("ready") => self.change_status(|status| status.quality = text("quality")),
            Some("language") => self.change_status(|status| status.language = text("language")),
            Some("cues") => {
                let cues: Vec<Cue> = event
                    .get("cues")
                    .and_then(|cues| serde_json::from_value(cues.clone()).ok())
                    .unwrap_or_default();
                if let Some(session) = lock(&self.session).as_mut() {
                    if Some(session.id) == session_id {
                        session.cues.extend(cues);
                        session.cues.sort_by(|a, b| a.start.total_cmp(&b.start));
                    }
                }
                let behind = event.get("behind").and_then(Value::as_bool).unwrap_or(false);
                self.change_status(|status| {
                    status.state = "active";
                    status.behind = behind;
                });
                self.publish_if_due();
            }
            Some("error") => {
                LiveSubtitles(self.clone()).end_session(true);
                self.fail(text("message").unwrap_or_else(|| "Live subtitles stopped.".into()));
            }
            _ => {}
        }
    }

    fn publish_if_due(self: &Arc<Self>) {
        let due = lock(&self.session)
            .as_ref()
            .is_some_and(|session| should_publish(&session.cues, session.position_ms));
        if due {
            let inner = self.clone();
            // MPV requests must not run on its reader thread.
            thread::spawn(move || inner.publish());
        }
    }

    fn publish(&self) {
        let Ok(_track) = self.track.try_lock() else {
            return; // Busy: the next position update tries again.
        };
        let (player, text) = {
            let mut session = lock(&self.session);
            let Some(session) = session.as_mut() else {
                return;
            };
            if !should_publish(&session.cues, session.position_ms) {
                return;
            }
            session.cues.iter_mut().for_each(|cue| cue.shown = true);
            (session.player.clone(), render_srt(&session.cues))
        };
        let result = std::fs::write(&self.srt_path, text)
            .map_err(|error| AppError::internal(error.to_string()))
            .and_then(|()| player.show_live_subtitles(&self.srt_path));
        if result.is_err() {
            if let Some(session) = lock(&self.session).as_mut() {
                session.cues.iter_mut().for_each(|cue| cue.shown = false);
            }
        }
    }
}

/// Updating the track redraws the subtitle, so new lines are handed over while
/// nothing is visible, unless one of them is needed now.
pub fn should_publish(cues: &[Cue], position_ms: i64) -> bool {
    let now = position_ms as f64 / 1000.0;
    let Some(next) = cues.iter().find(|cue| !cue.shown && cue.end > now) else {
        return false;
    };
    let visible = cues
        .iter()
        .any(|cue| cue.shown && cue.start <= now && now < cue.end + 0.05);
    !visible || next.start < now + 1.5
}

fn srt_time(seconds: f64) -> String {
    let ms = (seconds.max(0.0) * 1000.0).round() as u64;
    format!(
        "{:02}:{:02}:{:02},{:03}",
        ms / 3_600_000,
        ms / 60_000 % 60,
        ms / 1000 % 60,
        ms % 1000
    )
}

/// SRT text of sorted lines. A line never reaches into the next one.
pub fn render_srt(cues: &[Cue]) -> String {
    let mut text = String::new();
    for (index, cue) in cues.iter().enumerate() {
        let end = cues
            .get(index + 1)
            .map_or(cue.end, |next| cue.end.min(next.start))
            .max(cue.start + 0.05);
        // MPV reads markup in SRT files; speech never contains any.
        let line = cue.text.replace(['<', '>', '{', '}'], "");
        let _ = write!(
            text,
            "{}\n{} --> {}\n{}\n\n",
            index + 1,
            srt_time(cue.start),
            srt_time(end),
            line
        );
    }
    text
}
