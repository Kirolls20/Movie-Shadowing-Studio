//! Copies a subtitle track out of a movie into an SRT file for sentence study.
//! The movie file is only read.

use crate::error::{AppError, AppResult};
use crate::services::media::{find_ffmpeg_tool, hide_console};
use std::path::Path;
use std::process::{Command, Stdio};

/// Subtitles stored as pictures have no text to study.
const PICTURE_CODECS: &[&str] = &["hdmv_pgs", "dvd_sub", "dvb_sub", "xsub"];

fn failed(message: impl Into<String>) -> AppError {
    AppError::new("SUBTITLE_EXTRACTION_FAILED", message)
}

pub fn is_picture_codec(codec: &str) -> bool {
    PICTURE_CODECS.iter().any(|name| codec.starts_with(name))
}

/// Keeps cues that have text and a duration, without position codes. The study
/// parser is strict, and movies contain empty cues.
pub fn clean_srt(text: &str) -> String {
    let normalized = text.replace("\r\n", "\n");
    let mut cues: Vec<(String, Vec<String>)> = Vec::new();
    let mut lines = normalized.lines().peekable();
    while let Some(line) = lines.next() {
        if line.contains(" --> ") {
            cues.push((line.trim().to_string(), Vec::new()));
        } else if let Some((_, body)) = cues.last_mut() {
            // The number before the next time line does not belong to this cue.
            let number = !line.trim().is_empty() && line.trim().chars().all(|c| c.is_ascii_digit());
            if number && lines.peek().is_some_and(|next| next.contains(" --> ")) {
                continue;
            }
            let line = strip_codes(line);
            if !line.is_empty() {
                body.push(line);
            }
        }
    }
    let mut output = String::new();
    let mut number = 0;
    for (time, body) in cues {
        let mut ends = time.split(" --> ");
        if body.is_empty() || ends.next() == ends.next() {
            continue;
        }
        number += 1;
        output += &format!("{number}\n{time}\n{}\n\n", body.join("\n"));
    }
    output
}

/// Removes `{\an8}` codes and `<font …>` tags; `<i>` and `<b>` are kept.
fn strip_codes(line: &str) -> String {
    let mut output = String::new();
    let mut rest = line;
    while let Some(start) = rest.find(['{', '<']) {
        let close = if rest[start..].starts_with('{') { '}' } else { '>' };
        let Some(length) = rest[start..].find(close) else {
            break;
        };
        let code = &rest[start..=start + length];
        output += &rest[..start];
        let remove = code.starts_with("{\\") || code.starts_with("<font") || code == "</font>";
        if !remove {
            output += code;
        }
        rest = &rest[start + length + 1..];
    }
    (output + rest).trim().to_string()
}

/// Writes track `stream_index` of `movie` to `output`. The whole movie has to be
/// read once, which takes a while for large files, so a finished copy is reused.
pub fn extract(movie: &str, stream_index: i64, output: &Path) -> AppResult<()> {
    if output.is_file() {
        return Ok(());
    }
    let ffmpeg = find_ffmpeg_tool("ffmpeg").ok_or_else(|| {
        failed("FFmpeg is needed to read subtitles from inside a movie. Install it and add it to PATH.")
    })?;
    let folder = output
        .parent()
        .ok_or_else(|| AppError::invalid_path("The subtitle folder is not valid."))?;
    std::fs::create_dir_all(folder).map_err(|error| failed(error.to_string()))?;
    let mut command = Command::new(ffmpeg);
    command
        .args(["-v", "error", "-nostdin", "-i"])
        .arg(movie)
        .args(["-map", &format!("0:{stream_index}"), "-c:s", "srt", "-f", "srt", "-"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_console(&mut command);
    let result = command
        .output()
        .map_err(|error| failed(format!("Could not start FFmpeg: {error}")))?;
    let text = clean_srt(&String::from_utf8_lossy(&result.stdout));
    if text.is_empty() {
        let reason = String::from_utf8_lossy(&result.stderr);
        let reason = reason.lines().next().unwrap_or("the track is empty");
        return Err(failed(format!("No text could be read from this subtitle track: {reason}")));
    }
    // A half-written file must never look finished.
    let partial = output.with_extension("part");
    std::fs::write(&partial, text)
        .and_then(|()| std::fs::rename(&partial, output))
        .map_err(|error| failed(format!("Could not save the subtitle: {error}")))
}
