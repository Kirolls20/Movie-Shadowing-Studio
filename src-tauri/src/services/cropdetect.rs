//! Detection of black borders that are encoded in the movie picture.
//!
//! A separate, windowless MPV process decodes a few frames at points spread
//! over the movie and runs FFmpeg's `cropdetect` on them. Playback is not
//! touched (no filter, no loss of hardware decoding) and nothing keeps running
//! afterwards. The movie file is only read.

use crate::error::{AppError, AppResult};
use crate::services::display::MAX_CROP_PERCENT;
use serde::Serialize;
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const SAMPLE_COUNT: usize = 10;
const FRAMES_PER_SAMPLE: u32 = 6;
const SAMPLE_TIMEOUT: Duration = Duration::from_secs(15);
/// Borders thinner than this are encoder edges, not black bars.
const MIN_BORDER_PERCENT: f64 = 1.0;

/// Visible picture found in one sample, in source pixels (inclusive edges).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VisibleArea {
    pub left: i64,
    pub right: i64,
    pub top: i64,
    pub bottom: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CropDetection {
    /// "found", "none" (no borders) or "uncertain" (not safe to crop).
    pub status: &'static str,
    pub crop_top_percent: f64,
    pub crop_bottom_percent: f64,
    pub crop_left_percent: f64,
    pub crop_right_percent: f64,
    /// Samples bright enough to be used.
    pub usable_samples: usize,
}

impl CropDetection {
    fn without_crop(status: &'static str, usable_samples: usize) -> Self {
        Self {
            status,
            crop_top_percent: 0.0,
            crop_bottom_percent: 0.0,
            crop_left_percent: 0.0,
            crop_right_percent: 0.0,
            usable_samples,
        }
    }
}

/// Reads the last `cropdetect` result from MPV output. Black frames have no
/// visible area and return `None`.
pub fn parse_visible_area(output: &str) -> Option<VisibleArea> {
    let line = output.lines().rev().find(|line| line.contains("crop="))?;
    let field = |name: &str| -> Option<i64> {
        line.split_whitespace()
            .find_map(|part| part.strip_prefix(name))
            .and_then(|value| value.parse().ok())
    };
    let area = VisibleArea {
        left: field("x1:")?,
        right: field("x2:")?,
        top: field("y1:")?,
        bottom: field("y2:")?,
    };
    (area.right > area.left && area.bottom > area.top).then_some(area)
}

/// Combines samples into a crop that is safe for the whole movie.
///
/// The visible areas are united, so a pixel seen in any sample is never cut
/// (this also covers movies that change aspect ratio). Dark scenes make the
/// picture look smaller than it is, so every cropped edge must be confirmed by
/// several samples, and opposite borders must be about the same size.
pub fn evaluate_samples(samples: &[Option<VisibleArea>], width: i64, height: i64) -> CropDetection {
    let areas: Vec<VisibleArea> = samples.iter().flatten().copied().collect();
    let usable = areas.len();
    if width <= 0 || height <= 0 || usable < 4 {
        return CropDetection::without_crop("uncertain", usable);
    }
    let left = areas.iter().map(|a| a.left).min().unwrap_or(0).max(0);
    let top = areas.iter().map(|a| a.top).min().unwrap_or(0).max(0);
    let right_edge = areas.iter().map(|a| a.right).max().unwrap_or(width - 1).min(width - 1);
    let bottom_edge = areas.iter().map(|a| a.bottom).max().unwrap_or(height - 1).min(height - 1);
    let (right, bottom) = (width - 1 - right_edge, height - 1 - bottom_edge);

    let mut result = CropDetection::without_crop("found", usable);
    let mut found = false;
    let axes = [
        (
            (left, right),
            width,
            areas.iter().map(|a| (a.left, width - 1 - a.right)).collect::<Vec<_>>(),
        ),
        (
            (top, bottom),
            height,
            areas.iter().map(|a| (a.top, height - 1 - a.bottom)).collect::<Vec<_>>(),
        ),
    ];
    for (axis, ((near, far), size, edges)) in axes.into_iter().enumerate() {
        let percent = |pixels: i64| pixels as f64 * 100.0 / size as f64;
        if percent(near) < MIN_BORDER_PERCENT || percent(far) < MIN_BORDER_PERCENT {
            // A border on one side only is picture content, not a black bar.
            continue;
        }
        let tolerance = (size as f64 * 0.01).max(2.0) as i64;
        let confirmed = edges
            .iter()
            .filter(|(a, b)| a - near <= tolerance && b - far <= tolerance)
            .count();
        let symmetric = (percent(near) - percent(far)).abs() <= 2.0;
        let plausible = percent(near.max(far)) <= MAX_CROP_PERCENT;
        if confirmed < 3.max(usable.div_ceil(2)) || !symmetric || !plausible {
            return CropDetection::without_crop("uncertain", usable);
        }
        found = true;
        if axis == 0 {
            result.crop_left_percent = percent(near);
            result.crop_right_percent = percent(far);
        } else {
            result.crop_top_percent = percent(near);
            result.crop_bottom_percent = percent(far);
        }
    }
    if found {
        result
    } else {
        CropDetection::without_crop("none", usable)
    }
}

fn sample(mpv: &Path, movie: &Path, start_seconds: f64) -> AppResult<Option<VisibleArea>> {
    let mut command = Command::new(mpv);
    command
        .args([
            "--no-config",
            "--vo=null",
            "--no-audio",
            "--no-sub",
            "--untimed",
            "--hr-seek=no",
            "--load-scripts=no",
            "--ytdl=no",
            "--vd-lavc-threads=2",
            // The limit is a fraction so 8, 10 and 12 bit video behave the same.
            "--vf=lavfi=[cropdetect=limit=0.094:round=2:reset=0:skip=0]",
            "--msg-level=all=no,ffmpeg=v",
        ])
        .arg(format!("--start={start_seconds:.3}"))
        .arg(format!("--frames={FRAMES_PER_SAMPLE}"))
        .arg("--")
        .arg(movie)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
        command.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
    }
    let mut child = command
        .spawn()
        .map_err(|error| AppError::internal(format!("Could not analyse the picture: {error}")))?;
    let reader = child.stdout.take().map(|mut stdout| {
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = stdout.read_to_end(&mut bytes);
            String::from_utf8_lossy(&bytes).into_owned()
        })
    });
    let deadline = Instant::now() + SAMPLE_TIMEOUT;
    while matches!(child.try_wait(), Ok(None)) {
        if Instant::now() >= deadline {
            let _ = child.kill();
            break;
        }
        std::thread::sleep(Duration::from_millis(15));
    }
    let _ = child.wait();
    let output = reader.and_then(|handle| handle.join().ok()).unwrap_or_default();
    Ok(parse_visible_area(&output))
}

/// Samples the movie and reports its encoded black borders, if any.
pub fn detect_black_bars(
    mpv: &Path,
    movie: &Path,
    duration_ms: i64,
    width: i64,
    height: i64,
) -> AppResult<CropDetection> {
    if duration_ms <= 0 {
        return Ok(CropDetection::without_crop("uncertain", 0));
    }
    // Skip the first and last 8 percent: logos, fades and credits.
    let starts: Vec<f64> = (0..SAMPLE_COUNT)
        .map(|i| {
            let share = 0.08 + 0.84 * i as f64 / (SAMPLE_COUNT - 1) as f64;
            duration_ms as f64 / 1000.0 * share
        })
        .collect();
    // Two workers keep the check short without competing with playback.
    let results = std::thread::scope(|scope| {
        let workers: Vec<_> = starts
            .chunks(SAMPLE_COUNT.div_ceil(2))
            .map(|chunk| {
                scope.spawn(move || {
                    chunk
                        .iter()
                        .map(|start| sample(mpv, movie, *start))
                        .collect::<AppResult<Vec<_>>>()
                })
            })
            .collect();
        workers
            .into_iter()
            .map(|worker| {
                worker
                    .join()
                    .unwrap_or_else(|_| Err(AppError::internal("Picture analysis failed.")))
            })
            .collect::<AppResult<Vec<_>>>()
    })?;
    Ok(evaluate_samples(&results.concat(), width, height))
}
