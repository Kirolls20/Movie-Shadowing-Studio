//! MPV playback service.
//!
//! MPV runs as a managed child process. The app talks to it through MPV's
//! JSON IPC protocol over a Windows named pipe (`--input-ipc-server`):
//!
//! - Requests carry a unique `request_id`; responses are matched back to the
//!   waiting caller with an `mpsc` channel (no sleep-based synchronization).
//! - MPV events / observed properties are translated into `PlayerEvent`s and
//!   forwarded to the event callback.
//! - Video is rendered by MPV into a child window (`--wid`) owned by the app.

use crate::error::{AppError, AppResult};
use crate::services::media::find_executable_on_path;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex, MutexGuard, RwLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

pub const PIPE_PREFIX: &str = "MovieShadowingStudio";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
const STARTUP_TIMEOUT: Duration = Duration::from_secs(20);
const TIME_EMIT_INTERVAL_MS: u128 = 100;
const SPEED_MIN: f64 = 0.25;
const SPEED_MAX: f64 = 4.0;
const VOLUME_MIN: f64 = 0.0;
const VOLUME_MAX: f64 = 100.0;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Events sent to the rest of the application (and to the frontend).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum PlayerEvent {
    Loading { path: String },
    Loaded { path: String, duration_ms: Option<i64> },
    Duration { duration_ms: i64 },
    Time { position_ms: i64 },
    Paused { paused: bool },
    Volume { volume: f64 },
    Speed { speed: f64 },
    SubtitleVisibility { visible: bool },
    VideoReady { ready: bool },
    EndFile { reason: String },
    MpvExited { code: Option<i32> },
    Error { message: String },
}

/// Snapshot of the player state, maintained from observed MPV properties.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MpvSnapshot {
    pub loaded: bool,
    pub paused: bool,
    pub position_ms: i64,
    pub duration_ms: Option<i64>,
    pub volume: f64,
    pub speed: f64,
    pub subtitle_visible: bool,
    pub video_ready: bool,
    pub ended: bool,
    pub path: Option<String>,
    pub alive: bool,
}

impl Default for MpvSnapshot {
    fn default() -> Self {
        Self {
            loaded: false,
            paused: false,
            position_ms: 0,
            duration_ms: None,
            volume: 100.0,
            speed: 1.0,
            subtitle_visible: true,
            video_ready: false,
            ended: false,
            path: None,
            alive: false,
        }
    }
}

pub struct SpawnOptions {
    /// Parent HWND for embedded rendering. `None` lets MPV open its own window.
    pub embed_hwnd: Option<isize>,
    /// Optional path of the MPV log file (useful for troubleshooting).
    pub log_file: Option<PathBuf>,
    /// Extra MPV arguments (tests use `--vo=null --ao=null`).
    pub extra_args: Vec<String>,
}

impl Default for SpawnOptions {
    fn default() -> Self {
        Self {
            embed_hwnd: None,
            log_file: None,
            extra_args: Vec::new(),
        }
    }
}

// ---------------------------------------------------------------------------
// JSON IPC client
// ---------------------------------------------------------------------------

type PendingMap = Arc<Mutex<HashMap<u64, Sender<Result<Value, String>>>>>;

struct Ipc {
    writer: Mutex<Option<File>>,
    pending: PendingMap,
    next_id: AtomicU64,
    closed: Arc<AtomicBool>,
    reader: Mutex<Option<JoinHandle<()>>>,
}

impl Ipc {
    fn connect(
        pipe_name: &str,
        timeout: Duration,
        on_message: impl Fn(Value) + Send + Sync + 'static,
        on_disconnect: impl FnOnce() + Send + 'static,
    ) -> Result<Arc<Ipc>, String> {
        let pipe_path = format!(r"\\.\pipe\{pipe_name}");
        let deadline = Instant::now() + timeout;
        let mut last_error: Option<std::io::Error> = None;
        let file = loop {
            match OpenOptions::new().read(true).write(true).open(&pipe_path) {
                Ok(file) => break file,
                Err(error) => {
                    last_error = Some(error);
                    // The pipe appears as soon as MPV finishes starting.
                    if Instant::now() >= deadline {
                        return Err(format!(
                            "Could not connect to the MPV control pipe: {}",
                            last_error.map(|e| e.to_string()).unwrap_or_default()
                        ));
                    }
                    thread::sleep(Duration::from_millis(20));
                }
            }
        };
        let writer_file = file
            .try_clone()
            .map_err(|e| format!("Could not clone the MPV pipe handle: {e}"))?;
        let pending: PendingMap = Arc::new(Mutex::new(HashMap::new()));
        let closed = Arc::new(AtomicBool::new(false));
        let reader_pending = pending.clone();
        let reader_closed = closed.clone();
        let reader = thread::spawn(move || {
            let reader = BufReader::new(file);
            for line in reader.lines() {
                let line = match line {
                    Ok(line) => line,
                    Err(_) => break,
                };
                if line.trim().is_empty() {
                    continue;
                }
                let message: Value = match serde_json::from_str(&line) {
                    Ok(value) => value,
                    Err(_) => continue,
                };
                if let Some(request_id) = message.get("request_id").and_then(Value::as_u64) {
                    let waiter = lock(&reader_pending).remove(&request_id);
                    if let Some(waiter) = waiter {
                        let _ = waiter.send(Ok(message));
                    }
                } else if let Some(event) = message.get("event").and_then(Value::as_str) {
                    if event == "log-message" {
                        continue;
                    }
                    on_message(message);
                }
            }
            reader_closed.store(true, Ordering::SeqCst);
            {
                let mut pending = lock(&reader_pending);
                for (_, waiter) in pending.drain() {
                    let _ = waiter.send(Err("The MPV IPC connection closed.".to_string()));
                }
            }
            on_disconnect();
        });
        Ok(Arc::new(Ipc {
            writer: Mutex::new(Some(writer_file)),
            pending,
            next_id: AtomicU64::new(1),
            closed,
            reader: Mutex::new(Some(reader)),
        }))
    }

    fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }

    fn send(&self, payload: &Value) -> Result<(), String> {
        let mut guard = lock(&self.writer);
        let writer = guard
            .as_mut()
            .ok_or_else(|| "The MPV IPC writer is closed.".to_string())?;
        let mut line = payload.to_string();
        line.push('\n');
        writer
            .write_all(line.as_bytes())
            .and_then(|_| writer.flush())
            .map_err(|e| format!("Could not write to the MPV IPC pipe: {e}"))
    }

    /// Sends a request and waits for the response with the same request_id.
    fn request(&self, command: Value) -> Result<Value, String> {
        if self.is_closed() {
            return Err("The MPV IPC connection is closed.".to_string());
        }
        let request_id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (sender, receiver) = mpsc::channel();
        lock(&self.pending).insert(request_id, sender);
        let payload = json!({ "command": command, "request_id": request_id });
        if let Err(error) = self.send(&payload) {
            lock(&self.pending).remove(&request_id);
            return Err(error);
        }
        match receiver.recv_timeout(REQUEST_TIMEOUT) {
            Ok(Ok(response)) => {
                let error = response
                    .get("error")
                    .and_then(Value::as_str)
                    .unwrap_or("unknown error");
                if error == "success" {
                    Ok(response)
                } else {
                    let detail = response
                        .get("data")
                        .map(|data| format!(" ({data})"))
                        .unwrap_or_default();
                    Err(format!("MPV rejected the command: {error}{detail}"))
                }
            }
            Ok(Err(message)) => Err(message),
            Err(_) => {
                lock(&self.pending).remove(&request_id);
                Err("MPV did not answer the request in time.".to_string())
            }
        }
    }

    /// Drops the writer handle and waits for the reader thread to finish.
    fn close(&self) {
        lock(&self.writer).take();
        let handle = lock(&self.reader).take();
        if let Some(handle) = handle {
            let _ = handle.join();
        }
    }
}

// ---------------------------------------------------------------------------
// Player core (shared with reader thread callbacks)
// ---------------------------------------------------------------------------

type EventCallback = Arc<dyn Fn(PlayerEvent) + Send + Sync>;

struct PlayerCore {
    ipc: Mutex<Option<Arc<Ipc>>>,
    state: Mutex<MpvSnapshot>,
    event_cb: RwLock<Option<EventCallback>>,
    pending_start_ms: Mutex<Option<i64>>,
    last_time_emit: Mutex<Option<Instant>>,
    shutting_down: AtomicBool,
}

impl PlayerCore {
    fn emit(&self, event: PlayerEvent) {
        let callback = self.event_cb.read().unwrap_or_else(|e| e.into_inner()).clone();
        if let Some(callback) = callback {
            callback(event);
        }
    }

    fn handle_message(self: &Arc<Self>, message: Value) {
        let Some(event) = message.get("event").and_then(Value::as_str) else {
            return;
        };
        match event {
            "property-change" => self.handle_property(message),
            "start-file" => {
                {
                    let mut state = lock(&self.state);
                    state.loaded = false;
                    state.ended = false;
                    state.position_ms = 0;
                }
                let path = lock(&self.state).path.clone().unwrap_or_default();
                self.emit(PlayerEvent::Loading { path });
            }
            "file-loaded" => {
                let (path, duration_ms) = {
                    let mut state = lock(&self.state);
                    state.loaded = true;
                    state.ended = false;
                    (state.path.clone().unwrap_or_default(), state.duration_ms)
                };
                self.emit(PlayerEvent::Loaded {
                    path,
                    duration_ms,
                });
                // Resume position must be applied from a different thread:
                // requests wait for responses that this reader thread delivers.
                let start_ms = lock(&self.pending_start_ms).take();
                if let Some(start_ms) = start_ms.filter(|ms| *ms > 0) {
                    let ipc = lock(&self.ipc).clone();
                    if let Some(ipc) = ipc {
                        thread::spawn(move || {
                            let seconds = start_ms as f64 / 1000.0;
                            let _ = ipc.request(json!(["seek", seconds, "absolute+exact"]));
                            let _ = ipc.request(json!(["set_property", "pause", false]));
                        });
                    }
                }
            }
            "end-file" => {
                let reason = message
                    .get("reason")
                    .and_then(Value::as_str)
                    .unwrap_or("unknown")
                    .to_string();
                {
                    let mut state = lock(&self.state);
                    state.loaded = false;
                    if reason == "eof" {
                        state.ended = true;
                    }
                }
                self.emit(PlayerEvent::EndFile { reason });
            }
            _ => {}
        }
    }

    fn handle_property(self: &Arc<Self>, message: Value) {
        let name = message.get("name").and_then(Value::as_str).unwrap_or("");
        let data = message.get("data").cloned().unwrap_or(Value::Null);
        match name {
            "pause" => {
                if let Some(paused) = data.as_bool() {
                    lock(&self.state).paused = paused;
                    self.emit(PlayerEvent::Paused { paused });
                }
            }
            "time-pos" => {
                if let Some(seconds) = data.as_f64() {
                    let position_ms = (seconds.max(0.0) * 1000.0).round() as i64;
                    let paused = {
                        let mut state = lock(&self.state);
                        state.position_ms = position_ms;
                        state.paused
                    };
                    // Throttle high-frequency time updates while playing;
                    // always emit on pause/seek so the UI feels instant.
                    let should_emit = {
                        let mut last = lock(&self.last_time_emit);
                        match *last {
                            Some(at)
                                if !paused
                                    && at.elapsed().as_millis() < TIME_EMIT_INTERVAL_MS =>
                            {
                                false
                            }
                            _ => {
                                *last = Some(Instant::now());
                                true
                            }
                        }
                    };
                    if should_emit {
                        self.emit(PlayerEvent::Time { position_ms });
                    }
                }
            }
            "duration" => {
                if let Some(seconds) = data.as_f64() {
                    let duration_ms = (seconds.max(0.0) * 1000.0).round() as i64;
                    if duration_ms > 0 {
                        lock(&self.state).duration_ms = Some(duration_ms);
                        self.emit(PlayerEvent::Duration { duration_ms });
                    }
                }
            }
            "volume" => {
                if let Some(volume) = data.as_f64() {
                    lock(&self.state).volume = volume;
                    self.emit(PlayerEvent::Volume { volume });
                }
            }
            "speed" => {
                if let Some(speed) = data.as_f64() {
                    lock(&self.state).speed = speed;
                    self.emit(PlayerEvent::Speed { speed });
                }
            }
            "sub-visibility" => {
                if let Some(visible) = data.as_bool() {
                    lock(&self.state).subtitle_visible = visible;
                    self.emit(PlayerEvent::SubtitleVisibility { visible });
                }
            }
            "vo-configured" => {
                if let Some(ready) = data.as_bool() {
                    lock(&self.state).video_ready = ready;
                    self.emit(PlayerEvent::VideoReady { ready });
                }
            }
            "path" => {
                if let Some(path) = data.as_str() {
                    lock(&self.state).path = Some(path.to_string());
                }
            }
            _ => {}
        }
    }
}

// ---------------------------------------------------------------------------
// Public player API
// ---------------------------------------------------------------------------

pub struct MpvPlayer {
    core: Arc<PlayerCore>,
    ipc: Arc<Ipc>,
    child: Mutex<Option<Child>>,
}

impl MpvPlayer {
    /// Starts mpv.exe with JSON IPC enabled and connects to its pipe.
    pub fn spawn(
        exe: &Path,
        options: SpawnOptions,
        on_event: impl Fn(PlayerEvent) + Send + Sync + 'static,
    ) -> AppResult<Arc<MpvPlayer>> {
        if !exe.is_file() {
            return Err(AppError::mpv_not_found(format!(
                "The MPV executable was not found at {}.",
                exe.display()
            )));
        }
        let pipe_name = format!(
            "{}-{}-{}",
            PIPE_PREFIX,
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        );
        let ipc_path = format!(r"\\.\pipe\{pipe_name}");

        let mut args: Vec<String> = vec![
            "--idle=yes".into(),
            "--no-config".into(),
            format!("--input-ipc-server={ipc_path}"),
            "--input-default-bindings=no".into(),
            "--input-builtin-bindings=no".into(),
            "--osc=no".into(),
            "--osd-level=0".into(),
            "--hwdec=auto-safe".into(),
            "--keep-open=yes".into(),
            "--keep-open-pause=yes".into(),
            "--force-window=no".into(),
            "--resume-playback=no".into(),
            "--save-position-on-quit=no".into(),
            "--ytdl=no".into(),
            "--load-scripts=no".into(),
            "--audio-client-name=Movie Shadowing Studio".into(),
            "--title=Movie Shadowing Studio Player".into(),
        ];
        if let Some(hwnd) = options.embed_hwnd {
            // MPV expects the HWND cast to uint32_t on Windows.
            let wid = (hwnd as usize & 0xffff_ffff) as u32;
            args.push(format!("--wid={wid}"));
        }
        if let Some(log_file) = &options.log_file {
            if let Some(parent) = log_file.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            args.push("--msg-level=all=v".into());
            args.push(format!("--log-file={}", log_file.to_string_lossy()));
        } else {
            args.push("--msg-level=all=no".into());
        }
        args.extend(options.extra_args.iter().cloned());

        let mut command = Command::new(exe);
        command
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let child = command.spawn().map_err(|e| {
            AppError::mpv_start_failed(format!("Could not start MPV ({}): {e}", exe.display()))
        })?;

        let core = Arc::new(PlayerCore {
            ipc: Mutex::new(None),
            state: Mutex::new(MpvSnapshot::default()),
            event_cb: RwLock::new(Some(Arc::new(on_event))),
            pending_start_ms: Mutex::new(None),
            last_time_emit: Mutex::new(None),
            shutting_down: AtomicBool::new(false),
        });

        let message_core = core.clone();
        let disconnect_core = core.clone();
        let ipc = match Ipc::connect(
            &pipe_name,
            STARTUP_TIMEOUT,
            move |message| message_core.handle_message(message),
            move || {
                if !disconnect_core.shutting_down.load(Ordering::SeqCst) {
                    {
                        let mut state = lock(&disconnect_core.state);
                        state.alive = false;
                        state.loaded = false;
                    }
                    disconnect_core.emit(PlayerEvent::MpvExited { code: None });
                }
            },
        ) {
            Ok(ipc) => ipc,
            Err(error) => {
                let mut child = child;
                let _ = child.kill();
                let _ = child.wait();
                return Err(AppError::mpv_start_failed(format!(
                    "MPV started but its control pipe did not open: {error}"
                )));
            }
        };
        *lock(&core.ipc) = Some(ipc.clone());

        // Handshake plus property observation. The handshake proves that the
        // IPC channel is live before we report the player as ready.
        let init = (|| -> Result<(), String> {
            ipc.request(json!(["get_property", "mpv-version"]))?;
            for (id, name) in [
                (1, "pause"),
                (2, "time-pos"),
                (3, "duration"),
                (4, "volume"),
                (5, "speed"),
                (6, "sub-visibility"),
                (7, "vo-configured"),
                (8, "path"),
            ] {
                ipc.request(json!(["observe_property", id, name]))?;
            }
            Ok(())
        })();
        if let Err(error) = init {
            let mut child = child;
            let _ = child.kill();
            let _ = child.wait();
            ipc.close();
            return Err(AppError::mpv_start_failed(format!(
                "MPV did not complete the startup handshake: {error}"
            )));
        }
        lock(&core.state).alive = true;

        Ok(Arc::new(MpvPlayer {
            core,
            ipc,
            child: Mutex::new(Some(child)),
        }))
    }

    pub fn is_alive(&self) -> bool {
        !self.ipc.is_closed()
    }

    pub fn snapshot(&self) -> MpvSnapshot {
        lock(&self.core.state).clone()
    }

    fn command(&self, command: Value) -> AppResult<Value> {
        self.ipc.request(command).map_err(|message| {
            if self.ipc.is_closed() {
                AppError::player_not_ready(format!("The video player is not running: {message}"))
            } else {
                AppError::mpv_command_failed(message)
            }
        })
    }

    /// Loads a local file. `start_ms` is applied once MPV reports `file-loaded`.
    pub fn open(&self, path: &str, start_ms: i64) -> AppResult<()> {
        if path.trim().is_empty() {
            return Err(AppError::invalid_path("No media path was provided."));
        }
        {
            let mut state = lock(&self.core.state);
            state.loaded = false;
            state.ended = false;
        }
        *lock(&self.core.pending_start_ms) = Some(start_ms.max(0));
        self.command(json!(["loadfile", path, "replace"]))?;
        self.command(json!(["set_property", "pause", false]))?;
        Ok(())
    }

    /// Starts or resumes playback. After end-of-file it restarts from 0.
    pub fn play(&self) -> AppResult<()> {
        let ended = lock(&self.core.state).ended;
        if ended {
            self.command(json!(["seek", 0.0, "absolute+exact"]))?;
            lock(&self.core.state).ended = false;
        }
        self.command(json!(["set_property", "pause", false]))?;
        Ok(())
    }

    pub fn pause(&self) -> AppResult<()> {
        self.command(json!(["set_property", "pause", true]))?;
        Ok(())
    }

    pub fn set_paused(&self, paused: bool) -> AppResult<()> {
        self.command(json!(["set_property", "pause", paused]))?;
        Ok(())
    }

    /// Toggles pause and returns the new paused state.
    pub fn toggle_pause(&self) -> AppResult<bool> {
        let (paused, ended) = {
            let state = lock(&self.core.state);
            (state.paused, state.ended)
        };
        if ended {
            self.play()?;
            return Ok(false);
        }
        let next = !paused;
        self.set_paused(next)?;
        Ok(next)
    }

    pub fn stop(&self) -> AppResult<()> {
        self.command(json!(["stop"]))?;
        Ok(())
    }

    pub fn seek_ms(&self, position_ms: i64) -> AppResult<()> {
        let position = position_ms.max(0);
        let seconds = position as f64 / 1000.0;
        self.command(json!(["seek", seconds, "absolute+exact"]))?;
        lock(&self.core.state).ended = false;
        Ok(())
    }

    pub fn set_speed(&self, speed: f64) -> AppResult<()> {
        let speed = if speed.is_finite() {
            speed.clamp(SPEED_MIN, SPEED_MAX)
        } else {
            1.0
        };
        self.command(json!(["set_property", "speed", speed]))?;
        Ok(())
    }

    pub fn set_volume(&self, volume: f64) -> AppResult<()> {
        let volume = if volume.is_finite() {
            volume.clamp(VOLUME_MIN, VOLUME_MAX)
        } else {
            100.0
        };
        self.command(json!(["set_property", "volume", volume]))?;
        Ok(())
    }

    pub fn set_subtitle_visibility(&self, visible: bool) -> AppResult<()> {
        self.command(json!(["set_property", "sub-visibility", visible]))?;
        Ok(())
    }

    pub fn get_property(&self, name: &str) -> AppResult<Value> {
        let response = self.command(json!(["get_property", name]))?;
        Ok(response.get("data").cloned().unwrap_or(Value::Null))
    }

    /// Sends a command without waiting for a response (used for `quit`).
    fn send_quit(&self) {
        let _ = self.ipc.send(&json!({ "command": ["quit"] }));
    }

    /// Quits MPV, waits for the process to exit, kills it if needed, and
    /// joins the reader thread. Safe to call more than once.
    pub fn dispose(&self) {
        let already = self.core.shutting_down.swap(true, Ordering::SeqCst);
        if already {
            let mut guard = lock(&self.child);
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            return;
        }
        self.send_quit();
        {
            let mut guard = lock(&self.child);
            if let Some(mut child) = guard.take() {
                let deadline = Instant::now() + Duration::from_millis(1500);
                loop {
                    match child.try_wait() {
                        Ok(Some(_)) => break,
                        Ok(None) => {
                            if Instant::now() >= deadline {
                                let _ = child.kill();
                                let _ = child.wait();
                                break;
                            }
                            thread::sleep(Duration::from_millis(20));
                        }
                        Err(_) => {
                            let _ = child.kill();
                            let _ = child.wait();
                            break;
                        }
                    }
                }
            }
        }
        self.ipc.close();
        lock(&self.core.state).alive = false;
        if let Ok(mut callback) = self.core.event_cb.write() {
            *callback = None;
        }
    }
}

impl Drop for MpvPlayer {
    fn drop(&mut self) {
        let already = self.core.shutting_down.swap(true, Ordering::SeqCst);
        if !already {
            self.send_quit();
        }
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

// ---------------------------------------------------------------------------
// MPV executable resolution
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct MpvLocation {
    pub path: PathBuf,
    pub source: &'static str,
}

/// Finds mpv.exe in this order:
/// 1. explicit path from settings,
/// 2. bundled resources (`<resources>/mpv/mpv.exe`),
/// 3. development resources (`src-tauri/resources/mpv/mpv.exe` in debug builds),
/// 4. the system PATH.
pub fn locate_mpv(
    configured: Option<&str>,
    resource_dir: Option<&Path>,
    exe_dir: Option<&Path>,
) -> AppResult<MpvLocation> {
    if let Some(raw) = configured {
        let trimmed = raw.trim().trim_matches('"').trim();
        if !trimmed.is_empty() {
            let path = PathBuf::from(trimmed);
            if path.is_file() {
                return Ok(MpvLocation {
                    path,
                    source: "settings",
                });
            }
            return Err(AppError::mpv_not_found(format!(
                "The MPV path set in Settings does not exist: {}",
                path.display()
            )));
        }
    }
    for base in [resource_dir, exe_dir].into_iter().flatten() {
        for candidate in [
            base.join("mpv").join("mpv.exe"),
            base.join("resources").join("mpv").join("mpv.exe"),
        ] {
            if candidate.is_file() {
                return Ok(MpvLocation {
                    path: candidate,
                    source: "resources",
                });
            }
        }
    }
    #[cfg(debug_assertions)]
    {
        let development = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("mpv")
            .join("mpv.exe");
        if development.is_file() {
            return Ok(MpvLocation {
                path: development,
                source: "development",
            });
        }
    }
    if let Some(path) = find_executable_on_path("mpv.exe") {
        return Ok(MpvLocation {
            path,
            source: "path",
        });
    }
    Err(AppError::mpv_not_found(
        "MPV was not found. Install mpv, place mpv.exe in the app resources/mpv folder, or set the MPV path in Settings.",
    ))
}
