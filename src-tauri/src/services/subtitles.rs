//! Subtitle track helpers.
//!
//! The player lists subtitle tracks (embedded and external) by parsing MPV's
//! `track-list` property. These helpers turn that JSON into a small typed
//! model, match the default subtitle language from Settings against track
//! language tags, and validate external subtitle files before they are handed
//! to MPV.

use crate::error::{AppError, AppResult};
use crate::services::live_subtitles::LIVE_FILE_NAME;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// File extensions accepted for external subtitle files.
pub const SUBTITLE_EXTENSIONS: &[&str] = &["srt", "ass", "ssa", "vtt", "sub"];

/// One subtitle track as reported by MPV (embedded in the movie or external).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleTrack {
    /// MPV track id (the value used for `sid`).
    pub id: i64,
    pub title: Option<String>,
    /// Language tag from the file, for example `eng` or `en`.
    pub lang: Option<String>,
    pub external: bool,
    pub forced: bool,
    pub default: bool,
    /// True for the subtitle track that is currently selected (shown).
    pub selected: bool,
    /// File name of an external subtitle file, without its directory.
    pub file_name: Option<String>,
    /// Full path of an external subtitle file, when MPV reports it.
    pub external_filename: Option<String>,
    pub codec: Option<String>,
}

/// One audio track as reported by MPV (embedded or external).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AudioTrack {
    /// MPV track id (the value used for `aid`).
    pub id: i64,
    pub title: Option<String>,
    /// Language tag from the file, for example `eng` or `en`.
    pub lang: Option<String>,
    /// Audio codec reported by MPV (for example `aac`, `ac3`, `dts`).
    pub codec: Option<String>,
    /// Number of channels reported by MPV, when available.
    pub channels: Option<i64>,
    pub default: bool,
    pub selected: bool,
    pub external: bool,
}

fn non_empty_string(value: Option<&Value>) -> Option<String> {
    let text = value.and_then(Value::as_str)?.trim();
    if text.is_empty() {
        return None;
    }
    Some(text.to_string())
}

fn file_name_of(path: &str) -> Option<String> {
    let name = path
        .rsplit(|c| c == '/' || c == '\\')
        .next()
        .unwrap_or(path)
        .trim();
    if name.is_empty() {
        None
    } else {
        Some(name.to_string())
    }
}

/// Extracts the subtitle tracks from an MPV `track-list` value.
/// Entries that are not subtitle tracks, or have no usable id, are skipped.
pub fn parse_track_list(value: &Value) -> Vec<SubtitleTrack> {
    let Some(items) = value.as_array() else {
        return Vec::new();
    };
    let mut tracks = Vec::new();
    for item in items {
        if item.get("type").and_then(Value::as_str) != Some("sub") {
            continue;
        }
        let Some(id) = item.get("id").and_then(Value::as_i64) else {
            continue;
        };
        let file_name =
            non_empty_string(item.get("external-filename")).and_then(|p| file_name_of(&p));
        // Live subtitles have their own switch and are not a file to choose.
        if file_name.as_deref() == Some(LIVE_FILE_NAME) {
            continue;
        }
        let lang = non_empty_string(item.get("lang"))
            .filter(|tag| !tag.eq_ignore_ascii_case("und"));
        let external = item
            .get("external")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        // `main-selection` is 0 for the track selected as `sid`. Older
        // versions only report `selected`.
        let selected = match item.get("main-selection").and_then(Value::as_i64) {
            Some(order) => order == 0,
            None => item
                .get("selected")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        };
        tracks.push(SubtitleTrack {
            id,
            title: non_empty_string(item.get("title")),
            lang,
            external,
            forced: item
                .get("forced")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            default: item
                .get("default")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            selected,
            file_name,
            external_filename: non_empty_string(item.get("external-filename")),
            codec: non_empty_string(item.get("codec")),
        });
    }
    // MPV auto-loads sibling subtitle files and the app may also add the
    // same file as the selected external subtitle. Both appear in
    // `track-list`; keep a single entry per external file (preferring the
    // selected track) so the UI never shows a duplicate.
    let mut unique: Vec<SubtitleTrack> = Vec::with_capacity(tracks.len());
    let mut seen_external: HashMap<String, usize> = HashMap::new();
    for track in tracks {
        if track.external {
            if let Some(path) = track.external_filename.as_deref() {
                let key = path.replace('/', "\\").to_lowercase();
                if let Some(&index) = seen_external.get(&key) {
                    if track.selected && !unique[index].selected {
                        unique[index] = track;
                    }
                    continue;
                }
                seen_external.insert(key, unique.len());
            }
        }
        unique.push(track);
    }
    unique
}

/// Extracts the audio tracks from an MPV `track-list` value. Entries that are
/// not audio tracks, or have no usable id, are skipped.
pub fn parse_audio_tracks(value: &Value) -> Vec<AudioTrack> {
    let Some(items) = value.as_array() else {
        return Vec::new();
    };
    let mut tracks = Vec::new();
    for item in items {
        if item.get("type").and_then(Value::as_str) != Some("audio") {
            continue;
        }
        let Some(id) = item.get("id").and_then(Value::as_i64) else {
            continue;
        };
        let lang = non_empty_string(item.get("lang"))
            .filter(|tag| !tag.eq_ignore_ascii_case("und"));
        let selected = match item.get("main-selection").and_then(Value::as_i64) {
            Some(order) => order == 0,
            None => item
                .get("selected")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        };
        let channels = item
            .get("demux-channel-count")
            .and_then(Value::as_i64)
            .or_else(|| item.get("channels").and_then(Value::as_i64));
        tracks.push(AudioTrack {
            id,
            title: non_empty_string(item.get("title")),
            lang,
            codec: non_empty_string(item.get("codec")),
            channels,
            default: item
                .get("default")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            selected,
            external: item
                .get("external")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        });
    }
    tracks
}

/// ISO 639-1 codes with their ISO 639-2/T and 639-2/B equivalents.
const LANGUAGE_TABLE: &[(&str, &[&str])] = &[
    ("af", &["afr"]),
    ("ar", &["ara"]),
    ("az", &["aze"]),
    ("be", &["bel"]),
    ("bg", &["bul"]),
    ("bn", &["ben"]),
    ("bs", &["bos"]),
    ("ca", &["cat"]),
    ("cs", &["ces", "cze"]),
    ("cy", &["cym", "wel"]),
    ("da", &["dan"]),
    ("de", &["deu", "ger"]),
    ("el", &["ell", "gre"]),
    ("en", &["eng"]),
    ("es", &["spa"]),
    ("et", &["est"]),
    ("eu", &["eus", "baq"]),
    ("fa", &["fas", "per"]),
    ("fi", &["fin"]),
    ("fr", &["fra", "fre"]),
    ("ga", &["gle"]),
    ("gl", &["glg"]),
    ("he", &["heb", "iw"]),
    ("hi", &["hin"]),
    ("hr", &["hrv"]),
    ("hu", &["hun"]),
    ("hy", &["hye", "arm"]),
    ("id", &["ind", "in"]),
    ("is", &["isl", "ice"]),
    ("it", &["ita"]),
    ("ja", &["jpn"]),
    ("ka", &["kat", "geo"]),
    ("kk", &["kaz"]),
    ("km", &["khm"]),
    ("ko", &["kor"]),
    ("lt", &["lit"]),
    ("lv", &["lav"]),
    ("mk", &["mkd", "mac"]),
    ("ms", &["msa", "may"]),
    ("nb", &["nob"]),
    ("nl", &["nld", "dut"]),
    ("nn", &["nno"]),
    ("no", &["nor"]),
    ("pl", &["pol"]),
    ("pt", &["por"]),
    ("ro", &["ron", "rum"]),
    ("ru", &["rus"]),
    ("sk", &["slk", "slo"]),
    ("sl", &["slv"]),
    ("sq", &["sqi", "alb"]),
    ("sr", &["srp"]),
    ("sv", &["swe"]),
    ("sw", &["swa"]),
    ("ta", &["tam"]),
    ("te", &["tel"]),
    ("th", &["tha"]),
    ("tl", &["tgl", "fil"]),
    ("tr", &["tur"]),
    ("uk", &["ukr"]),
    ("ur", &["urd"]),
    ("vi", &["vie"]),
    ("zh", &["zho", "chi"]),
];

/// Maps a language tag (`en`, `eng`, `en-US`, `EN`) to a normalized code
/// (preferably ISO 639-1). Returns `None` for empty or undetermined tags.
pub fn canonical_language(tag: &str) -> Option<String> {
    let lower = tag.trim().to_ascii_lowercase().replace('_', "-");
    let primary = lower.split('-').next().unwrap_or("").trim();
    if primary.is_empty() || matches!(primary, "und" | "unknown" | "mul" | "zxx" | "mis") {
        return None;
    }
    if let Some((code, _)) = LANGUAGE_TABLE.iter().find(|(code, _)| *code == primary) {
        return Some((*code).to_string());
    }
    if let Some((code, _)) = LANGUAGE_TABLE
        .iter()
        .find(|(_, aliases)| aliases.contains(&primary))
    {
        return Some((*code).to_string());
    }
    if primary.len() >= 2 && primary.len() <= 3 && primary.chars().all(|c| c.is_ascii_alphabetic()) {
        // Unknown but well-formed code: keep it so equal codes still match.
        return Some(primary.to_string());
    }
    None
}

/// True when a Settings language code selects a track with `track_lang`.
pub fn language_matches(preferred: &str, track_lang: &str) -> bool {
    match (canonical_language(preferred), canonical_language(track_lang)) {
        (Some(left), Some(right)) => left == right,
        _ => false,
    }
}

/// Chooses the subtitle track for the preferred language.
///
/// Among tracks in that language, a regular track is preferred over a forced
/// one, then a track flagged as default, then the first in file order.
/// Returns `None` when no track matches the language.
pub fn pick_preferred_subtitle(tracks: &[SubtitleTrack], preferred: &str) -> Option<i64> {
    let mut candidates: Vec<&SubtitleTrack> = tracks
        .iter()
        .filter(|track| {
            track
                .lang
                .as_deref()
                .map(|lang| language_matches(preferred, lang))
                .unwrap_or(false)
        })
        .collect();
    if candidates.is_empty() {
        return None;
    }
    // Stable sort keeps file order for equal ranks.
    candidates.sort_by_key(|track| (track.forced, !track.default));
    candidates.first().map(|track| track.id)
}

/// Validates a subtitle path chosen by the user. The file must exist, be a
/// regular file and have a supported subtitle extension.
pub fn validate_subtitle_file(path: &str) -> AppResult<PathBuf> {
    let trimmed = path.trim().trim_matches('"');
    if trimmed.is_empty() {
        return Err(AppError::invalid_path("No subtitle file was provided."));
    }
    let candidate = Path::new(trimmed);
    if !candidate.exists() {
        return Err(AppError::file_not_found(format!(
            "The subtitle file was not found: {trimmed}"
        )));
    }
    if !candidate.is_file() {
        return Err(AppError::not_a_file(format!(
            "The subtitle path is not a file: {trimmed}"
        )));
    }
    let extension = candidate
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .unwrap_or_default();
    if !SUBTITLE_EXTENSIONS.contains(&extension.as_str()) {
        return Err(AppError::unsupported_format(format!(
            "Unsupported subtitle format \".{extension}\". Use SRT, ASS, SSA, VTT or SUB files."
        )));
    }
    Ok(candidate.to_path_buf())
}
