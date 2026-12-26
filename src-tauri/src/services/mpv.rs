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
use crate::services::subtitles::{
    parse_audio_tracks, parse_track_list, pick_preferred_subtitle, validate_subtitle_file,
    AudioTrack, SubtitleTrack,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU64, Ordering};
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

/// Returns a six digit upper-case RGB hex string from `#rgb` or `#rrggbb`.
fn normalize_mpv_hex(value: &str) -> Option<String> {
    let raw = value.trim().trim_start_matches('#').to_ascii_uppercase();
    let hex = if raw.len() == 3 {
        raw.chars().flat_map(|c| [c, c]).collect::<String>()
    } else {
        raw
    };
    if hex.len() == 6 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
        Some(hex)
    } else {
        None
    }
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
    SubtitleTracks { tracks: Vec<SubtitleTrack> },
    AudioTracks { tracks: Vec<AudioTrack> },
    /// Playback was paused automatically at the armed boundary (end of a
    /// subtitle sentence). `token` identifies the gate that fired.
    PauseAtReached { token: u64, position_ms: i64 },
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
    /// Subtitle tracks of the loaded file (embedded and external).
    pub subtitle_tracks: Vec<SubtitleTrack>,
    /// Audio tracks of the loaded file (embedded and external).
    pub audio_tracks: Vec<AudioTrack>,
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
            subtitle_tracks: Vec::new(),
            audio_tracks: Vec::new(),
            video_ready: false,
            ended: false,
            path: None,
            alive: false,
        }
    }
}

/// Style preferences for cinema subtitles drawn by MPV over the video.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CinemaSubtitleStyle {
    pub font_family: String,
    pub font_size: f64,
    pub text_color: String,
    pub background_opacity: f64,
    /// Distance of the subtitle baseline from the bottom of the picture, in percent.
    pub vertical_position: f64,
    /// Maximum subtitle width as a percentage of the video width (40 - 100).
    pub max_width: u32,
}

/// Video display preferences for Cinema Mode, applied through MPV's own
/// scaling, pan-scan, zoom and crop properties.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct CinemaDisplay {
    /// "fit" (complete original frame), "fill" (crop to fill), "stretch"
    /// (non-uniform fill) or "zoom" (magnify with aspect ratio kept).
    pub mode: String,
    /// Zoom magnification in percent (100 - 300) for Zoom mode.
    pub zoom_percent: f64,
    /// Horizontal pan in percent (-100 - 100) for Zoom mode.
    pub pan_x_percent: f64,
    /// Vertical pan in percent (-100 - 100) for Zoom mode.
    pub pan_y_percent: f64,
    /// Manual crop of black borders encoded in the video: top percent (0 - 30).
    pub crop_top_percent: f64,
    /// Manual crop of black borders encoded in the video: bottom percent (0 - 30).
    pub crop_bottom_percent: f64,
}

impl Default for CinemaDisplay {
    fn default() -> Self {
        Self {
            mode: "fit".to_string(),
            zoom_percent: 100.0,
            pan_x_percent: 0.0,
            pan_y_percent: 0.0,
            crop_top_percent: 0.0,
            crop_bottom_percent: 0.0,
        }
    }
}

impl CinemaDisplay {
    /// Clamps values so bad input cannot reach MPV.
    pub fn normalized(self) -> Self {
        let mode = match self.mode.trim() {
            "fill" => "fill",
            "stretch" => "stretch",
            "zoom" => "zoom",
            _ => "fit",
        };
        let clean = |value: f64, fallback: f64, min: f64, max: f64| {
            if value.is_finite() {
                value.clamp(min, max)
            } else {
                fallback
            }
        };
        Self {
            mode: mode.to_string(),
            zoom_percent: clean(self.zoom_percent, 100.0, 100.0, 300.0),
            pan_x_percent: clean(self.pan_x_percent, 0.0, -100.0, 100.0),
            pan_y_percent: clean(self.pan_y_percent, 0.0, -100.0, 100.0),
            crop_top_percent: clean(self.crop_top_percent, 0.0, 0.0, 30.0),
            crop_bottom_percent: clean(self.crop_bottom_percent, 0.0, 0.0, 30.0),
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

// ---------------------------------------------------------------------------
// Named-pipe transport
// ---------------------------------------------------------------------------
//
// MPV serves its JSON IPC on a message-mode named pipe and does its own
// reads/writes with overlapped I/O. A synchronous client handle cannot keep a
// read pending while another thread writes: Windows serializes synchronous
// operations on the same pipe, and MPV sees the client as disconnected.
// The client therefore opens the pipe with FILE_FLAG_OVERLAPPED and uses
// OVERLAPPED ReadFile / WriteFile on one handle (a pending read from the
// reader thread and a write from a command thread can then coexist).

#[cfg(windows)]
mod transport {
    use super::*;
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, GENERIC_READ, GENERIC_WRITE, ERROR_IO_PENDING, HANDLE,
        INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, ReadFile, WriteFile, FILE_FLAG_OVERLAPPED, OPEN_EXISTING,
    };
    use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
    use windows_sys::Win32::System::Threading::{CreateEventW, WaitForSingleObject, INFINITE};

    fn os_error(code: u32) -> String {
        std::io::Error::from_raw_os_error(code as i32).to_string()
    }

    /// Manual-reset event used by overlapped operations.
    pub struct PipeEvent(HANDLE);

    // The event handle is owned by PipeEvent and only used on the thread that
    // created it.
    unsafe impl Send for PipeEvent {}

    impl PipeEvent {
        pub fn new() -> Result<Self, String> {
            let event = unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) };
            if event.is_null() {
                return Err(format!(
                    "Could not create a pipe event: {}",
                    os_error(unsafe { GetLastError() })
                ));
            }
            Ok(Self(event))
        }
    }

    impl Drop for PipeEvent {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }

    struct IoState {
        handle: HANDLE,
        closed: bool,
    }

    pub struct Pipe {
        io: Mutex<IoState>,
        raw_handle: AtomicIsize,
        closing: AtomicBool,
    }

    // The Win32 handle is owned by Pipe and all access is synchronized.
    unsafe impl Send for Pipe {}
    unsafe impl Sync for Pipe {}

    impl Pipe {
        /// Opens the pipe, retrying until MPV has created it or `timeout` ends.
        pub fn open(pipe_path: &str, timeout: Duration) -> Result<Self, String> {
            let wide: Vec<u16> = pipe_path
                .encode_utf16()
                .chain(std::iter::once(0))
                .collect();
            let deadline = Instant::now() + timeout;
            loop {
                let handle = unsafe {
                    CreateFileW(
                        wide.as_ptr(),
                        GENERIC_READ | GENERIC_WRITE,
                        0,
                        std::ptr::null(),
                        OPEN_EXISTING,
                        FILE_FLAG_OVERLAPPED,
                        std::ptr::null_mut(),
                    )
                };
                if handle != INVALID_HANDLE_VALUE {
                    return Ok(Self {
                        io: Mutex::new(IoState {
                            handle,
                            closed: false,
                        }),
                        raw_handle: AtomicIsize::new(handle as isize),
                        closing: AtomicBool::new(false),
                    });
                }
                let error = unsafe { GetLastError() };
                // The pipe appears as soon as MPV finishes starting.
                if Instant::now() >= deadline {
                    return Err(format!(
                        "Could not connect to the MPV control pipe: {}",
                        os_error(error)
                    ));
                }
                thread::sleep(Duration::from_millis(15));
            }
        }

        pub fn is_closing(&self) -> bool {
            self.closing.load(Ordering::SeqCst)
        }

        /// Writes all bytes with an overlapped WriteFile that owns the writer
        /// lock for its whole duration, so no write overlaps another.
        pub fn write_all(&self, data: &[u8]) -> Result<(), String> {
            let io = lock(&self.io);
            if io.closed || self.is_closing() {
                return Err("The MPV IPC pipe is closed.".to_string());
            }
            let event = PipeEvent::new()?;
            let mut offset = 0usize;
            while offset < data.len() {
                let chunk = &data[offset..];
                let mut overlapped = OVERLAPPED::default();
                overlapped.hEvent = event.0;
                let mut written: u32 = 0;
                let ok = unsafe {
                    WriteFile(
                        io.handle,
                        chunk.as_ptr(),
                        chunk.len() as u32,
                        &mut written,
                        &mut overlapped,
                    )
                };
                if ok != 0 {
                    if written == 0 {
                        return Err(
                            "Could not write to the MPV IPC pipe: no bytes were written."
                                .to_string(),
                        );
                    }
                    offset += written as usize;
                    continue;
                }
                let error = unsafe { GetLastError() };
                if error != ERROR_IO_PENDING {
                    return Err(format!(
                        "Could not write to the MPV IPC pipe: {}",
                        os_error(error)
                    ));
                }
                unsafe { WaitForSingleObject(event.0, INFINITE) };
                let ok = unsafe { GetOverlappedResult(io.handle, &overlapped, &mut written, 1) };
                if ok == 0 {
                    let error = unsafe { GetLastError() };
                    return Err(format!(
                        "Could not write to the MPV IPC pipe: {}",
                        os_error(error)
                    ));
                }
                offset += written as usize;
            }
            Ok(())
        }

        /// Reads the next available bytes. Returns `Ok(0)` when the pipe ends
        /// cleanly and `Err` for any failure (including a cancelled read).
        pub fn read(&self, buffer: &mut [u8], event: &PipeEvent) -> Result<usize, u32> {
            let handle = {
                let io = lock(&self.io);
                if io.closed {
                    return Err(0);
                }
                io.handle
            };
            let mut overlapped = OVERLAPPED::default();
            overlapped.hEvent = event.0;
            let mut read: u32 = 0;
            let ok = unsafe {
                ReadFile(
                    handle,
                    buffer.as_mut_ptr(),
                    buffer.len() as u32,
                    &mut read,
                    &mut overlapped,
                )
            };
            if ok != 0 {
                return Ok(read as usize);
            }
            let error = unsafe { GetLastError() };
            if error != ERROR_IO_PENDING {
                return Err(error);
            }
            unsafe { WaitForSingleObject(event.0, INFINITE) };
            let ok = unsafe { GetOverlappedResult(handle, &overlapped, &mut read, 1) };
            if ok != 0 {
                Ok(read as usize)
            } else {
                Err(unsafe { GetLastError() })
            }
        }

        /// Cancels in-flight I/O so a blocked reader thread can wake up.
        pub fn cancel(&self) {
            let raw = self.raw_handle.load(Ordering::SeqCst);
            if raw != 0 {
                unsafe { CancelIoEx(raw as HANDLE, std::ptr::null()) };
            }
        }

        /// Blocks new writes; called before cancelling I/O during close.
        pub fn begin_close(&self) {
            self.closing.store(true, Ordering::SeqCst);
        }

        /// Closes the handle once. Safe to call more than once.
        pub fn close(&self) {
            let mut io = lock(&self.io);
            if !io.closed {
                io.closed = true;
                self.raw_handle.store(0, Ordering::SeqCst);
                unsafe { CloseHandle(io.handle) };
            }
        }
    }
}

#[cfg(not(windows))]
mod transport {
    use super::*;

    pub struct PipeEvent;

    impl PipeEvent {
        pub fn new() -> Result<Self, String> {
            Err("MPV JSON IPC is supported on Windows only.".to_string())
        }
    }

    pub struct Pipe;

    impl Pipe {
        pub fn open(_pipe_path: &str, _timeout: Duration) -> Result<Self, String> {
            Err("MPV JSON IPC is supported on Windows only.".to_string())
        }
        pub fn is_closing(&self) -> bool {
            true
        }
        pub fn write_all(&self, _data: &[u8]) -> Result<(), String> {
            Err("MPV JSON IPC is supported on Windows only.".to_string())
        }
        pub fn read(&self, _buffer: &mut [u8], _event: &PipeEvent) -> Result<usize, u32> {
            Err(0)
        }
        pub fn cancel(&self) {}
        pub fn begin_close(&self) {}
        pub fn close(&self) {}
    }
}

struct Ipc {
    pipe: Arc<transport::Pipe>,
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
        let pipe = Arc::new(transport::Pipe::open(&pipe_path, timeout)?);
        let ipc = Arc::new(Ipc {
            pipe: pipe.clone(),
            pending: Arc::new(Mutex::new(HashMap::new())),
            next_id: AtomicU64::new(1),
            closed: Arc::new(AtomicBool::new(false)),
            reader: Mutex::new(None),
        });
        let reader_ipc = ipc.clone();
        let spawned = thread::Builder::new()
            .name("mpv-ipc-reader".into())
            .spawn(move || reader_loop(reader_ipc, on_message, on_disconnect));
        match spawned {
            Ok(handle) => {
                *lock(&ipc.reader) = Some(handle);
                Ok(ipc)
            }
            Err(error) => {
                pipe.close();
                Err(format!("Could not start the MPV IPC reader thread: {error}"))
            }
        }
    }

    fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }

    fn send(&self, payload: &Value) -> Result<(), String> {
        if self.is_closed() {
            return Err("The MPV IPC connection is closed.".to_string());
        }
        let mut line = payload.to_string();
        line.push('\n');
        self.pipe.write_all(line.as_bytes())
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

    /// Blocks new requests, cancels pending I/O and waits for the reader
    /// thread to finish. Safe to call more than once.
    fn close(&self) {
        self.pipe.begin_close();
        self.pipe.cancel();
        let handle = lock(&self.reader).take();
        if let Some(handle) = handle {
            let _ = handle.join();
        }
        self.pipe.close();
    }
}

/// Reader thread: turns pipe bytes into JSON lines, routes responses to the
/// waiting request and forwards MPV events.
fn reader_loop(ipc: Arc<Ipc>, on_message: impl Fn(Value), on_disconnect: impl FnOnce()) {
    if let Ok(event) = transport::PipeEvent::new() {
        let mut buffer = [0u8; 8192];
        let mut pending_bytes: Vec<u8> = Vec::new();
        loop {
            if ipc.pipe.is_closing() {
                break;
            }
            match ipc.pipe.read(&mut buffer, &event) {
                Ok(0) => break,
                Ok(count) => {
                    pending_bytes.extend_from_slice(&buffer[..count]);
                    while let Some(position) = pending_bytes.iter().position(|byte| *byte == b'\n') {
                        let line: Vec<u8> = pending_bytes.drain(..=position).collect();
                        let text = String::from_utf8_lossy(&line);
                        let trimmed = text.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        let Ok(message) = serde_json::from_str::<Value>(trimmed) else {
                            continue;
                        };
                        if let Some(request_id) = message.get("request_id").and_then(Value::as_u64) {
                            let waiter = lock(&ipc.pending).remove(&request_id);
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
                }
                Err(_) => break,
            }
        }
    }
    ipc.pipe.close();
    ipc.closed.store(true, Ordering::SeqCst);
    {
        let mut pending = lock(&ipc.pending);
        for (_, waiter) in pending.drain() {
            let _ = waiter.send(Err("The MPV IPC connection closed.".to_string()));
        }
    }
    on_disconnect();
}

// ---------------------------------------------------------------------------
// Player core (shared with reader thread callbacks)
// ---------------------------------------------------------------------------

/// Auto-pause boundary: pause playback when the observed position reaches
/// `target_ms` (used to stop at the end of a subtitle sentence). `epoch`
/// changes whenever the gate is armed or cleared, so a late worker from an
/// old gate never pauses a newly selected sentence.
#[derive(Debug, Clone, Copy)]
struct PauseGate {
    target_ms: i64,
    token: u64,
    epoch: u64,
}

type EventCallback = Arc<dyn Fn(PlayerEvent) + Send + Sync>;

/// Subtitle file loaded automatically after the movie finishes loading
/// (the subtitle selected for this movie in the previous session).
#[derive(Debug, Clone)]
struct PendingSubtitle {
    path: String,
    offset_ms: i64,
}

struct PlayerCore {
    ipc: Mutex<Option<Arc<Ipc>>>,
    state: Mutex<MpvSnapshot>,
    event_cb: RwLock<Option<EventCallback>>,
    pending_start_ms: Mutex<Option<i64>>,
    /// Subtitle file selected for the movie, loaded once the file is ready.
    pending_subtitle: Mutex<Option<PendingSubtitle>>,
    /// Preferred subtitle language code from Settings, applied when a file loads.
    preferred_subtitle_language: Mutex<Option<String>>,
    last_time_emit: Mutex<Option<Instant>>,
    /// Armed auto-pause boundary, if any.
    pause_gate: Mutex<Option<PauseGate>>,
    gate_token: AtomicU64,
    gate_epoch: AtomicU64,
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
                    state.subtitle_tracks.clear();
                    state.audio_tracks.clear();
                }
                let path = lock(&self.state).path.clone().unwrap_or_default();
                self.emit(PlayerEvent::Loading { path });
            }
            "file-loaded" => {
                lock(&self.state).loaded = true;
                lock(&self.state).ended = false;
                // The `duration` property change can arrive after `file-loaded`.
                // Requests wait for responses that this reader thread delivers,
                // so the duration lookup and the resume seek run on a worker
                // thread. `Loaded` is emitted once the duration is known.
                let core = self.clone();
                thread::spawn(move || {
                    let ipc = lock(&core.ipc).clone();
                    let mut duration_ms = lock(&core.state).duration_ms;
                    if let Some(ipc) = &ipc {
                        if let Ok(response) = ipc.request(json!(["get_property", "duration"])) {
                            if let Some(seconds) = response.get("data").and_then(Value::as_f64) {
                                if seconds.is_finite() && seconds > 0.0 {
                                    duration_ms = Some((seconds * 1000.0).round() as i64);
                                }
                            }
                        }
                    }
                    // Default subtitle language: select a matching track before
                    // the file is announced, so the UI opens with it selected.
                    let preferred = lock(&core.preferred_subtitle_language).clone();
                    if let (Some(ipc), Some(language)) = (&ipc, preferred) {
                        if let Ok(response) = ipc.request(json!(["get_property", "track-list"])) {
                            if let Some(data) = response.get("data") {
                                let tracks = parse_track_list(data);
                                if let Some(track_id) = pick_preferred_subtitle(&tracks, &language) {
                                    let _ = ipc.request(json!(["set_property", "sid", track_id]));
                                }
                            }
                        }
                    }
                    // Restore the subtitle selected for this movie in the previous
                    // session. It is added after the default-language selection so
                    // the saved choice wins.
                    let pending = lock(&core.pending_subtitle).take();
                    if let (Some(ipc), Some(pending)) = (&ipc, pending) {
                        if Path::new(&pending.path).is_file() {
                            let _ = ipc.request(json!(["sub-add", pending.path, "select"]));
                            let delay = pending.offset_ms as f64 / 1000.0;
                            let _ = ipc.request(json!(["set_property", "sub-delay", delay]));
                        }
                    }
                    let path = {
                        let mut state = lock(&core.state);
                        if duration_ms.is_some() {
                            state.duration_ms = duration_ms;
                        }
                        state.path.clone().unwrap_or_default()
                    };
                    if let Some(duration_ms) = duration_ms {
                        core.emit(PlayerEvent::Duration { duration_ms });
                    }
                    core.emit(PlayerEvent::Loaded {
                        path,
                        duration_ms,
                    });
                    let start_ms = lock(&core.pending_start_ms).take();
                    if let Some(start_ms) = start_ms.filter(|ms| *ms > 0) {
                        if let Some(ipc) = ipc {
                            let seconds = start_ms as f64 / 1000.0;
                            let _ = ipc.request(json!(["seek", seconds, "absolute+exact"]));
                            let _ = ipc.request(json!(["set_property", "pause", false]));
                        }
                    }
                });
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

    /// Pauses playback when the observed position reaches the armed boundary.
    /// The gate fires once. A worker thread sends the pause, because the IPC
    /// reader thread must never wait for a request. A new gate (or a clear)
    /// changes the epoch, so a late worker from an old gate does nothing: an
    /// old sentence end can never pause a newly selected sentence.
    fn maybe_fire_pause_gate(self: &Arc<Self>, position_ms: i64) {
        let fired = {
            let mut gate = lock(&self.pause_gate);
            match *gate {
                Some(current) if position_ms >= current.target_ms => {
                    *gate = None;
                    Some(current)
                }
                _ => None,
            }
        };
        let Some(gate) = fired else { return };
        let core = self.clone();
        thread::spawn(move || {
            if core.gate_epoch.load(Ordering::SeqCst) != gate.epoch {
                return;
            }
            let Some(ipc) = lock(&core.ipc).clone() else {
                return;
            };
            if ipc
                .request(json!(["set_property", "pause", true]))
                .is_err()
            {
                return;
            }
            if core.gate_epoch.load(Ordering::SeqCst) != gate.epoch {
                return;
            }
            core.emit(PlayerEvent::PauseAtReached {
                token: gate.token,
                position_ms,
            });
        });
    }

    /// Reads MPV's `track-list` and reports changed subtitle/audio tracks.
    /// Must run on a worker thread (never on the IPC reader thread).
    fn refresh_tracks(self: &Arc<Self>) {
        let ipc = lock(&self.ipc).clone();
        let Some(ipc) = ipc else { return };
        let Ok(response) = ipc.request(json!(["get_property", "track-list"])) else {
            return;
        };
        let Some(data) = response.get("data") else {
            return;
        };
        let subtitles = parse_track_list(data);
        let audios = parse_audio_tracks(data);
        let (subtitles_changed, audios_changed) = {
            let mut state = lock(&self.state);
            let subtitles_changed = state.subtitle_tracks != subtitles;
            if subtitles_changed {
                state.subtitle_tracks = subtitles.clone();
            }
            let audios_changed = state.audio_tracks != audios;
            if audios_changed {
                state.audio_tracks = audios.clone();
            }
            (subtitles_changed, audios_changed)
        };
        if subtitles_changed {
            self.emit(PlayerEvent::SubtitleTracks {
                tracks: subtitles,
            });
        }
        if audios_changed {
            self.emit(PlayerEvent::AudioTracks { tracks: audios });
        }
    }

    /// Disarms the auto-pause boundary and invalidates any worker in flight.
    fn clear_gate(&self) {
        *lock(&self.pause_gate) = None;
        self.gate_epoch.fetch_add(1, Ordering::SeqCst);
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
                    self.maybe_fire_pause_gate(position_ms);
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
            "track-list" => {
                let subtitles = parse_track_list(&data);
                let audios = parse_audio_tracks(&data);
                {
                    let mut state = lock(&self.state);
                    state.subtitle_tracks = subtitles.clone();
                    state.audio_tracks = audios.clone();
                }
                self.emit(PlayerEvent::SubtitleTracks { tracks: subtitles });
                self.emit(PlayerEvent::AudioTracks { tracks: audios });
            }
            "sid" | "aid" => {
                // The selected subtitle or audio track changed. Re-read the
                // track list on a worker thread (requests must not run on the
                // reader thread) so the `selected` flags stay correct even if
                // MPV does not send a `track-list` change by itself.
                let core = self.clone();
                thread::spawn(move || {
                    core.refresh_tracks();
                });
            }
            "vo-configured" => {
                if let Some(ready) = data.as_bool() {
                    lock(&self.state).video_ready = ready;
                    self.emit(PlayerEvent::VideoReady { ready });
                }
            }
            "eof-reached" => {
                // With `--keep-open=yes --keep-open-pause=yes` MPV pauses at the
                // last frame and does not send `end-file`; the end of the movie
                // is reported through this property instead.
                if let Some(reached) = data.as_bool() {
                    if reached {
                        let should_emit = {
                            let mut state = lock(&self.state);
                            if state.loaded && !state.ended {
                                state.ended = true;
                                true
                            } else {
                                false
                            }
                        };
                        if should_emit {
                            self.emit(PlayerEvent::EndFile {
                                reason: "eof".to_string(),
                            });
                        }
                    } else {
                        lock(&self.state).ended = false;
                    }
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
            // Hide the mouse pointer over the video after a short idle period.
            "--cursor-autohide=1500".into(),
            "--cursor-autohide-fs-only=no".into(),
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
            pending_subtitle: Mutex::new(None),
            preferred_subtitle_language: Mutex::new(None),
            last_time_emit: Mutex::new(None),
            pause_gate: Mutex::new(None),
            gate_token: AtomicU64::new(0),
            gate_epoch: AtomicU64::new(0),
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
                (9, "eof-reached"),
                (10, "track-list"),
                (11, "sid"),
                (12, "aid"),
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
            state.subtitle_tracks.clear();
            state.audio_tracks.clear();
        }
        self.core.clear_gate();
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
        self.core.clear_gate();
        self.command(json!(["stop"]))?;
        Ok(())
    }

    /// Arms the automatic pause boundary in media milliseconds (the end of a
    /// subtitle sentence). Playback pauses when the MPV position first reaches
    /// the boundary. Returns the gate token reported in `PauseAtReached`;
    /// `None` clears the gate and returns 0.
    pub fn set_pause_at(&self, target_ms: Option<i64>) -> u64 {
        let mut gate = lock(&self.core.pause_gate);
        match target_ms {
            Some(target_ms) if target_ms > 0 => {
                let token = self.core.gate_token.fetch_add(1, Ordering::SeqCst) + 1;
                let epoch = self.core.gate_epoch.fetch_add(1, Ordering::SeqCst) + 1;
                *gate = Some(PauseGate {
                    target_ms,
                    token,
                    epoch,
                });
                token
            }
            _ => {
                *gate = None;
                self.core.gate_epoch.fetch_add(1, Ordering::SeqCst);
                0
            }
        }
    }

    /// Shifts the subtitles that MPV draws in the video by `seconds`
    /// (MPV property `sub-delay`). Positive values make subtitles appear later.
    pub fn set_subtitle_delay(&self, seconds: f64) -> AppResult<()> {
        let seconds = if seconds.is_finite() {
            seconds.clamp(-60.0, 60.0)
        } else {
            0.0
        };
        self.command(json!(["set_property", "sub-delay", seconds]))?;
        Ok(())
    }

    /// Applies the cinema subtitle appearance to MPV so subtitles are drawn
    /// over the picture with the chosen font, color, box, position and width.
    pub fn apply_cinema_subtitle_style(
        &self,
        style: &CinemaSubtitleStyle,
        margin_x: i64,
    ) -> AppResult<()> {
        let font_family: String = style
            .font_family
            .trim()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '-' | '_' | ',' | '\''))
            .take(80)
            .collect();
        let font_family = if font_family.trim().is_empty() {
            "Segoe UI".to_string()
        } else {
            font_family.trim().to_string()
        };
        let font_size = if style.font_size.is_finite() {
            style.font_size.clamp(20.0, 100.0)
        } else {
            42.0
        };
        let rgb = normalize_mpv_hex(&style.text_color).unwrap_or_else(|| "F4F1EA".to_string());
        let text_color = format!("#FF{rgb}");
        let opacity = if style.background_opacity.is_finite() {
            style.background_opacity.clamp(0.0, 1.0)
        } else {
            0.45
        };
        let alpha = (opacity * 255.0).round() as u8;
        // MPV color syntax is #AARRGGBB.
        let box_color = format!("#{alpha:02X}000000");
        let vertical = if style.vertical_position.is_finite() {
            style.vertical_position.clamp(0.0, 80.0)
        } else {
            8.0
        };
        let sub_pos = (100.0 - vertical).clamp(0.0, 150.0);
        let border_style = if opacity > 0.05 {
            "background-box"
        } else {
            "outline-and-shadow"
        };
        let margin = margin_x.clamp(0, 2000);
        let properties: Vec<(&str, Value)> = vec![
            ("sub-font", json!(font_family)),
            ("sub-font-size", json!(font_size)),
            ("sub-color", json!(text_color)),
            ("sub-border-style", json!(border_style)),
            ("sub-back-color", json!(box_color)),
            ("sub-outline-size", json!(2.0)),
            ("sub-outline-color", json!("#CC000000")),
            ("sub-shadow-offset", json!(1.5)),
            ("sub-pos", json!(sub_pos)),
            ("sub-margin-x", json!(margin)),
            ("sub-use-margins", json!(true)),
            ("sub-ass-override", json!("force")),
            ("sub-ass-force-margins", json!(true)),
        ];
        for (name, value) in properties {
            self.command(json!(["set_property", name, value]))?;
        }
        Ok(())
    }

    /// Applies a Cinema display mode (Fit, Fill Screen, Stretch, Zoom) and a
    /// manual crop of encoded black borders using MPV properties. Playback is
    /// never paused or seeked; only the video output geometry changes.
    pub fn apply_cinema_display(&self, display: &CinemaDisplay) -> AppResult<()> {
        let options = display.clone().normalized();
        // `video-params` reports the original source size and aspect even while
        // a crop is active, so it is safe to query before every update. It is
        // unavailable before a file is loaded; crop and pan are then skipped
        // and applied again once the file is ready.
        let source = self.get_property("video-params").ok();

        // One crop calculation feeds both the manual crop of encoded black
        // borders and the visible aspect used to limit zoom panning. It uses
        // the original source size, so repeated slider changes stay stable.
        let crop = source.as_ref().and_then(|params| {
            let width = params.get("w").and_then(Value::as_i64).filter(|v| *v > 0)?;
            let height = params.get("h").and_then(Value::as_i64).filter(|v| *v > 0)?;
            let top = (height as f64 * options.crop_top_percent / 100.0).round() as i64;
            let bottom = (height as f64 * options.crop_bottom_percent / 100.0).round() as i64;
            let visible_height = height - top - bottom;
            (top >= 0 && top + bottom < height && visible_height >= 16).then(|| {
                (width, top, visible_height, width as f64 / visible_height as f64)
            })
        });
        let cropping = options.crop_top_percent > 0.01 || options.crop_bottom_percent > 0.01;
        if let (true, Some((width, top, visible_height, _))) = (cropping, crop) {
            let rect = format!("{width}x{visible_height}+0+{top}");
            self.command(json!(["set_property", "video-crop", rect]))?;
        } else if !cropping {
            self.command(json!(["set_property", "video-crop", ""]))?;
        }

        // Fit and Fill keep the original aspect ratio (Fill crops the edges
        // by pan-scanning to 1.0). Stretch disables keepaspect. Zoom uses a
        // base-2 exponent and pan offsets; all are relative to the window, so
        // resizing and toggling fullscreen re-scale without another command.
        let keep_aspect = options.mode != "stretch";
        let zoom_factor = options.zoom_percent / 100.0;
        let mut pan_x = options.pan_x_percent / 100.0;
        let mut pan_y = options.pan_y_percent / 100.0;
        let (panscan, video_zoom) = match options.mode.as_str() {
            "fill" => {
                pan_x = 0.0;
                pan_y = 0.0;
                (1.0, 0.0)
            }
            "zoom" => {
                pan_x = pan_x.clamp(-1.0, 1.0);
                pan_y = pan_y.clamp(-1.0, 1.0);
                (0.0, zoom_factor.log2())
            }
            _ => {
                pan_x = 0.0;
                pan_y = 0.0;
                (0.0, 0.0)
            }
        };

        // MPV pan offsets are a fraction of the scaled video. Convert the
        // user-facing -100..100% slider into that fraction, but cap it at the
        // real overflow around the window so the image can be repositioned
        // within its zoomed area without being pushed off-screen. When the
        // window size is unavailable (for example a headless test) the
        // requested fraction is used as-is.
        if options.mode == "zoom" && (pan_x != 0.0 || pan_y != 0.0) {
            if let Some((_, _, _, aspect)) = crop {
                let osd_w = self
                    .get_property("osd-width")
                    .ok()
                    .and_then(|value| value.as_f64())
                    .unwrap_or(0.0);
                let osd_h = self
                    .get_property("osd-height")
                    .ok()
                    .and_then(|value| value.as_f64())
                    .unwrap_or(0.0);
                if osd_w >= 2.0 && osd_h >= 2.0 {
                    let (base_w, base_h) = if osd_w / osd_h >= aspect {
                        (osd_h * aspect, osd_h)
                    } else {
                        (osd_w, osd_w / aspect)
                    };
                    let scaled_w = base_w * zoom_factor;
                    let scaled_h = base_h * zoom_factor;
                    let max_x = ((scaled_w - osd_w) / 2.0).max(0.0) / scaled_w;
                    let max_y = ((scaled_h - osd_h) / 2.0).max(0.0) / scaled_h;
                    pan_x *= max_x;
                    pan_y *= max_y;
                }
            }
        }

        let properties: Vec<(&str, Value)> = vec![
            ("keepaspect", json!(keep_aspect)),
            ("panscan", json!(panscan)),
            ("video-zoom", json!(video_zoom)),
            ("video-pan-x", json!(pan_x)),
            ("video-pan-y", json!(pan_y)),
            ("video-align-x", json!(0.0)),
            ("video-align-y", json!(0.0)),
        ];
        for (name, value) in properties {
            self.command(json!(["set_property", name, value]))?;
        }
        Ok(())
    }

    /// Selects an audio track by MPV track id. Playback continues without a
    /// seek or pause.
    pub fn select_audio(&self, track_id: i64) -> AppResult<()> {
        if track_id <= 0 {
            return Err(AppError::invalid_argument(
                "An audio track id must be a positive number.",
            ));
        }
        self.command(json!(["set_property", "aid", track_id]))?;
        Ok(())
    }

    /// Re-reads the current external subtitle file from disk (MPV command
    /// `sub-reload`).
    pub fn reload_subtitle(&self) -> AppResult<()> {
        self.command(json!(["sub-reload"]))?;
        Ok(())
    }

    /// Removes a subtitle track from the running player. Meant for external
    /// subtitle files added by the app.
    pub fn remove_subtitle(&self, track_id: i64) -> AppResult<()> {
        if track_id <= 0 {
            return Err(AppError::invalid_argument(
                "A subtitle track id must be a positive number.",
            ));
        }
        // `sub-remove` removes the current subtitle track, so select it first.
        self.command(json!(["set_property", "sid", track_id]))?;
        self.command(json!(["sub-remove"]))?;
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

    /// Sets an external subtitle file (and its offset in milliseconds) to load
    /// automatically after the next `open()`. Pass `None` to clear it.
    pub fn set_pending_subtitle(&self, path: Option<String>, offset_ms: i64) {
        *lock(&self.core.pending_subtitle) = path.map(|path| PendingSubtitle {
            path,
            offset_ms: offset_ms.clamp(-60_000, 60_000),
        });
    }

    /// Sets the preferred subtitle language (for example `en`) that is
    /// selected automatically when the next file loads. Pass `None` to keep
    /// MPV's own track selection.
    pub fn set_preferred_subtitle_language(&self, language: Option<String>) {
        let normalized = language
            .map(|code| code.trim().to_ascii_lowercase())
            .filter(|code| !code.is_empty());
        *lock(&self.core.preferred_subtitle_language) = normalized;
    }

    /// Subtitle tracks of the loaded file as last reported by MPV.
    pub fn subtitle_tracks(&self) -> Vec<SubtitleTrack> {
        lock(&self.core.state).subtitle_tracks.clone()
    }

    /// Audio tracks of the loaded file as last reported by MPV.
    pub fn audio_tracks(&self) -> Vec<AudioTrack> {
        lock(&self.core.state).audio_tracks.clone()
    }

    /// Selects a subtitle track by MPV track id and makes sure subtitles are
    /// visible. `None` turns subtitles off (`sid=no`).
    pub fn select_subtitle(&self, track_id: Option<i64>) -> AppResult<()> {
        match track_id {
            Some(id) if id <= 0 => Err(AppError::invalid_argument(
                "A subtitle track id must be a positive number.",
            )),
            Some(id) => {
                self.command(json!(["set_property", "sid", id]))?;
                self.command(json!(["set_property", "sub-visibility", true]))?;
                Ok(())
            }
            None => {
                self.command(json!(["set_property", "sid", "no"]))?;
                Ok(())
            }
        }
    }

    /// Loads an external subtitle file (SRT, ASS, SSA, VTT, SUB), selects it
    /// and makes sure subtitles are visible.
    pub fn add_subtitle_file(&self, path: &str) -> AppResult<()> {
        let path = validate_subtitle_file(path)?;
        let text = path.to_string_lossy().into_owned();
        // Selecting the same file again must not add a duplicate MPV track;
        // reuse the existing external track instead.
        let existing = self
            .subtitle_tracks()
            .into_iter()
            .find(|track| {
                track.external
                    && track
                        .external_filename
                        .as_deref()
                        .map(|name| name.eq_ignore_ascii_case(&text))
                        .unwrap_or(false)
            })
            .map(|track| track.id);
        if let Some(track_id) = existing {
            self.select_subtitle(Some(track_id))?;
            self.command(json!(["set_property", "sub-visibility", true]))?;
            return Ok(());
        }
        self.command(json!(["sub-add", text, "select"]))?;
        self.command(json!(["set_property", "sub-visibility", true]))?;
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
        self.core.clear_gate();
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
