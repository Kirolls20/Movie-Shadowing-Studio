//! Python subtitle backend (FastAPI) sidecar.
//!
//! SRT parsing, validation and subtitle persistence run in a small Python
//! service started on demand (when the first subtitle study command runs).
//! The service listens on a random loopback port and shares the app SQLite
//! database file. The frontend talks to it directly over HTTP; real-time
//! playback control stays with MPV, Rust and TypeScript.

use crate::error::{AppError, AppResult};
use crate::services::media::find_executable_on_path;
use std::fs::OpenOptions;
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const STARTUP_TIMEOUT: Duration = Duration::from_secs(30);

struct Running {
    child: Child,
    base_url: String,
}

/// Manages the Python sidecar process. `Default` (an empty value) is the
/// "not started yet" state.
#[derive(Default)]
pub struct PythonBackend {
    running: Mutex<Option<Running>>,
}

impl PythonBackend {
    pub fn new() -> Self {
        Self::default()
    }

    /// Starts the Python backend when it is not running and returns its base
    /// URL (for example `http://127.0.0.1:51234`).
    pub fn ensure_started(&self, db_path: &Path, logs_dir: &Path) -> AppResult<String> {
        let mut running = self
            .running
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(current) = running.as_mut() {
            match current.child.try_wait() {
                Ok(None) => return Ok(current.base_url.clone()),
                _ => *running = None,
            }
        }

        let python = locate_python()?;
        let backend_dir = locate_backend_dir()?;
        let port = free_loopback_port()?;
        std::fs::create_dir_all(logs_dir).map_err(|error| {
            AppError::internal(format!(
                "Could not create the log directory for the subtitle backend: {error}"
            ))
        })?;
        let log_path = logs_dir.join("subtitle-backend.log");
        let stdout = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .map_err(|error| {
                AppError::internal(format!(
                    "Could not open the subtitle backend log file: {error}"
                ))
            })?;
        let stderr = stdout.try_clone().map_err(|error| {
            AppError::internal(format!(
                "Could not open the subtitle backend log file: {error}"
            ))
        })?;

        let mut command = Command::new(&python);
        command
            .arg("-m")
            .arg("uvicorn")
            .arg("app.main:app")
            .arg("--host")
            .arg("127.0.0.1")
            .arg("--port")
            .arg(port.to_string())
            .arg("--app-dir")
            .arg(&backend_dir)
            .arg("--log-level")
            .arg("warning")
            .env("MSS_DB_PATH", db_path)
            .env("PYTHONUNBUFFERED", "1")
            .env("PYTHONDONTWRITEBYTECODE", "1")
            .current_dir(&backend_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::from(stdout))
            .stderr(Stdio::from(stderr));
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = command.spawn().map_err(|error| {
            AppError::new(
                "SUBTITLE_BACKEND_FAILED",
                format!(
                    "Could not start the Python subtitle backend ({}): {error}. Is Python with FastAPI and uvicorn installed?",
                    python.display()
                ),
            )
        })?;

        let deadline = Instant::now() + STARTUP_TIMEOUT;
        loop {
            if let Ok(Some(status)) = child.try_wait() {
                return Err(AppError::new(
                    "SUBTITLE_BACKEND_FAILED",
                    format!(
                        "The Python subtitle backend stopped during startup ({status}). See {}.",
                        log_path.display()
                    ),
                ));
            }
            if TcpStream::connect_timeout(
                &std::net::SocketAddr::from(([127, 0, 0, 1], port)),
                Duration::from_millis(200),
            )
            .is_ok()
            {
                break;
            }
            if Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                return Err(AppError::new(
                    "SUBTITLE_BACKEND_FAILED",
                    format!(
                        "The Python subtitle backend did not answer in time. See {}.",
                        log_path.display()
                    ),
                ));
            }
            std::thread::sleep(Duration::from_millis(60));
        }

        let base_url = format!("http://127.0.0.1:{port}");
        if let Some(previous) = running.take() {
            stop_child(previous.child);
        }
        *running = Some(Running {
            child,
            base_url: base_url.clone(),
        });
        Ok(base_url)
    }

    /// Stops the backend process. Safe to call when it was never started.
    pub fn stop(&self) {
        let mut running = self
            .running
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(current) = running.take() {
            stop_child(current.child);
        }
    }
}

fn stop_child(mut child: Child) {
    let _ = child.kill();
    let _ = child.wait();
}

/// Finds the Python interpreter: `MSS_PYTHON` first, then `python.exe` on PATH.
fn locate_python() -> AppResult<PathBuf> {
    if let Some(configured) = std::env::var_os("MSS_PYTHON") {
        let path = PathBuf::from(configured);
        if path.is_file() {
            return Ok(path);
        }
    }
    find_executable_on_path("python.exe").ok_or_else(|| {
        AppError::new(
            "SUBTITLE_BACKEND_FAILED",
            "Python was not found. Install Python 3 with FastAPI and uvicorn, or set the MSS_PYTHON environment variable to python.exe.",
        )
    })
}

/// Finds the folder that contains `app/main.py`.
pub fn locate_backend_dir() -> AppResult<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(configured) = std::env::var_os("MSS_BACKEND_DIR") {
        candidates.push(PathBuf::from(configured));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("backend"));
            candidates.push(dir.join("resources").join("backend"));
        }
    }
    #[cfg(debug_assertions)]
    {
        // Development: the repository's backend folder.
        candidates.insert(
            0,
            Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("backend"),
        );
    }
    for candidate in candidates {
        if candidate.join("app").join("main.py").is_file() {
            return Ok(candidate);
        }
    }
    Err(AppError::new(
        "SUBTITLE_BACKEND_FAILED",
        "The Python subtitle backend files (backend/app/main.py) were not found.",
    ))
}

/// Asks Windows for a free loopback port, then releases it for uvicorn.
fn free_loopback_port() -> AppResult<u16> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|error| {
        AppError::internal(format!(
            "Could not find a free local port for the subtitle backend: {error}"
        ))
    })?;
    listener
        .local_addr()
        .map(|address| address.port())
        .map_err(|error| {
            AppError::internal(format!(
                "Could not read the local port of the subtitle backend: {error}"
            ))
        })
}
