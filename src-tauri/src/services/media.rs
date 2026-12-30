use crate::error::{AppError, AppResult};
use std::ffi::OsStr;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

/// A sleeping hard disk needs several seconds to start.
pub const READ_TIMEOUT: Duration = Duration::from_secs(15);

/// Video containers supported in Milestone 1.
pub const SUPPORTED_EXTENSIONS: [&str; 4] = ["mp4", "mkv", "avi", "mov"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MediaMetadata {
    pub title: String,
    pub duration_ms: Option<i64>,
    pub file_size: Option<i64>,
}

pub fn is_supported_extension(ext: &str) -> bool {
    SUPPORTED_EXTENSIONS
        .iter()
        .any(|supported| supported.eq_ignore_ascii_case(ext))
}

/// Removes surrounding whitespace and quotes that shells or drag-drop add.
pub fn clean_path_input(raw: &str) -> String {
    raw.trim().trim_matches('"').trim().to_string()
}

/// Checks that a path is an existing, supported video file.
/// The original file is only read, never modified.
pub fn validate_media_file(raw_path: &str) -> AppResult<PathBuf> {
    let path_string = clean_path_input(raw_path);
    if path_string.is_empty() {
        return Err(AppError::invalid_path("No file path was provided."));
    }
    let path = PathBuf::from(&path_string);
    if !path.exists() {
        return Err(AppError::file_not_found(format!(
            "The file does not exist: {path_string}"
        )));
    }
    if !path.is_file() {
        return Err(AppError::not_a_file(format!(
            "The path is not a file: {path_string}"
        )));
    }
    let ext = path
        .extension()
        .and_then(OsStr::to_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext.is_empty() {
        return Err(AppError::unsupported_format(
            "The file has no extension. Supported formats: mp4, mkv, avi, mov.",
        ));
    }
    if !is_supported_extension(&ext) {
        return Err(AppError::unsupported_format(format!(
            "The .{ext} format is not supported. Supported formats: mp4, mkv, avi, mov."
        )));
    }
    Ok(path)
}

/// Windows errors that mean "the drive does not answer", not "this file is bad":
/// not ready, bad network path, device gone, timeouts and I/O device errors.
const DRIVE_ERRORS: [i32; 9] = [21, 31, 53, 55, 121, 433, 483, 1117, 1167];

/// Reads small pieces across a movie. A failing or badly connected drive can
/// still list its files and return the cached start of a movie, so existing is
/// not enough. A drive that hangs counts as unreadable after `timeout`.
pub fn check_readable(path: &Path, timeout: Duration) -> AppResult<()> {
    let drive = path
        .components()
        .next()
        .map(|part| part.as_os_str().to_string_lossy().into_owned())
        .unwrap_or_default();
    let drive_error = || {
        AppError::new(
            "DRIVE_NOT_RESPONDING",
            format!(
                "Drive {drive} is connected but does not answer when the movie is read. The movie may \
                 be fine. Unplug the drive, plug it into another USB port or use another cable, then \
                 try again."
            ),
        )
    };
    let (sender, receiver) = mpsc::channel();
    let target = path.to_path_buf();
    std::thread::spawn(move || {
        let _ = sender.send(read_samples(&target));
    });
    match receiver.recv_timeout(timeout) {
        Ok(Ok(())) => Ok(()),
        Ok(Err(error)) if error.raw_os_error().is_some_and(|code| DRIVE_ERRORS.contains(&code)) => {
            Err(drive_error())
        }
        Ok(Err(error)) => Err(AppError::new(
            "FILE_NOT_READABLE",
            format!("The movie file cannot be read: {error}"),
        )),
        Err(_) => Err(drive_error()),
    }
}

fn read_samples(path: &Path) -> std::io::Result<()> {
    let mut file = std::fs::File::open(path)?;
    let size = file.metadata()?.len();
    let mut buffer = vec![0; 64 * 1024];
    for eighths in 0..8 {
        file.seek(SeekFrom::Start(size / 8 * eighths))?;
        file.read(&mut buffer)?;
    }
    Ok(())
}

#[cfg(windows)]
pub fn hide_console(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
pub fn hide_console(_cmd: &mut Command) {}

/// Finds an executable on the PATH environment variable.
pub fn find_executable_on_path(name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// FFmpeg / FFprobe are optional in Milestone 1: when absent, metadata and
/// thumbnails are skipped and MPV fills in the duration when a movie loads.
pub fn find_ffmpeg_tool(name: &str) -> Option<PathBuf> {
    find_executable_on_path(&format!("{name}.exe"))
}

/// Reads the container duration with ffprobe. Returns None if ffprobe is
/// missing or the file cannot be read.
pub fn probe_duration_ms(path: &Path) -> Option<i64> {
    let ffprobe = find_ffmpeg_tool("ffprobe")?;
    let mut cmd = Command::new(ffprobe);
    cmd.args([
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
    ])
    .arg(path)
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::null());
    hide_console(&mut cmd);
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let seconds: f64 = text.trim().parse().ok()?;
    if !seconds.is_finite() || seconds <= 0.0 {
        return None;
    }
    Some((seconds * 1000.0).round() as i64)
}

/// Reads metadata from the filesystem and (when available) ffprobe.
pub fn probe_metadata(path: &Path) -> MediaMetadata {
    let title = path
        .file_stem()
        .and_then(OsStr::to_str)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Untitled".to_string());
    let file_size = std::fs::metadata(path).ok().map(|m| m.len() as i64);
    let duration_ms = probe_duration_ms(path);
    MediaMetadata {
        title,
        duration_ms,
        file_size,
    }
}

/// Extracts a JPEG thumbnail with ffmpeg. Returns None when ffmpeg is missing
/// or the frame cannot be written. The output file lives in app data, never
/// next to the original movie.
pub fn extract_thumbnail(path: &Path, output: &Path, duration_ms: Option<i64>) -> Option<PathBuf> {
    let ffmpeg = find_ffmpeg_tool("ffmpeg")?;
    if let Some(parent) = output.parent() {
        std::fs::create_dir_all(parent).ok()?;
    }
    let seek_seconds = match duration_ms {
        Some(d) if d > 20_000 => 5.0,
        Some(d) if d > 4_000 => (d as f64 / 1000.0) * 0.25,
        _ => 0.5,
    };
    // Some very short clips have no frame at the seek point: retry at 0.
    for attempt in [seek_seconds, 0.0] {
        if output.exists() {
            let _ = std::fs::remove_file(output);
        }
        let mut cmd = Command::new(&ffmpeg);
        cmd.args(["-y", "-v", "error", "-ss", &format!("{attempt:.3}")])
            .arg("-i")
            .arg(path)
            .args(["-frames:v", "1", "-vf", "scale=480:-2", "-q:v", "4"])
            .arg(output)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        hide_console(&mut cmd);
        if let Ok(status) = cmd.status() {
            let valid = status.success()
                && output.is_file()
                && std::fs::metadata(output).map(|m| m.len() > 512).unwrap_or(false);
            if valid {
                return Some(output.to_path_buf());
            }
        }
    }
    None
}
