#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::Receiver;
use std::time::{Duration, Instant};

pub fn hide_console(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
}

pub fn require_ffmpeg() {
    let available = Command::new("ffmpeg")
        .arg("-version")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false);
    assert!(
        available,
        "ffmpeg is required for this test and was not found on PATH"
    );
}

/// Generates a small real video clip (H.264 + AAC) with ffmpeg.
pub fn generate_clip(dir: &Path, file_name: &str, seconds: u32) -> PathBuf {
    require_ffmpeg();
    std::fs::create_dir_all(dir).expect("create media dir");
    let output = dir.join(file_name);
    if output.is_file() {
        return output;
    }
    let mut command = Command::new("ffmpeg");
    command
        .args([
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc=size=320x240:rate=24",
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
    assert!(output.is_file(), "ffmpeg did not create {}", output.display());
    output
}

/// Resolves the real mpv.exe used by tests (bundled project resources).
pub fn mpv_exe() -> PathBuf {
    movie_shadowing_studio_lib::services::mpv::locate_mpv(None, None, None)
        .expect("mpv.exe should resolve from src-tauri/resources/mpv or PATH (run scripts/fetch-mpv.ps1)")
        .path
}

/// Polls a condition until it becomes true or the timeout expires.
pub fn wait_until<F: FnMut() -> bool>(timeout: Duration, mut predicate: F) {
    let deadline = Instant::now() + timeout;
    loop {
        if predicate() {
            return;
        }
        if Instant::now() >= deadline {
            panic!("condition was not met within {timeout:?}");
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

/// Waits for the next event that matches `predicate`, ignoring others.
pub fn wait_for_event<F>(
    receiver: &Receiver<movie_shadowing_studio_lib::services::mpv::PlayerEvent>,
    timeout: Duration,
    predicate: F,
) -> movie_shadowing_studio_lib::services::mpv::PlayerEvent
where
    F: Fn(&movie_shadowing_studio_lib::services::mpv::PlayerEvent) -> bool,
{
    let deadline = Instant::now() + timeout;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            panic!("timed out waiting for a matching player event");
        }
        match receiver.recv_timeout(remaining) {
            Ok(event) => {
                if predicate(&event) {
                    return event;
                }
            }
            Err(_) => panic!("timed out waiting for a matching player event"),
        }
    }
}
