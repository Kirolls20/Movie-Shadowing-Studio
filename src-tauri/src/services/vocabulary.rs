//! Words and phrases saved from movie lines, and when to review them.

use crate::error::{AppError, AppResult};
use crate::services::db::Database;
use crate::services::media::{find_ffmpeg_tool, hide_console};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// Days until the next review for levels 1, 2, 3…
const INTERVAL_DAYS: &[i64] = &[1, 3, 7, 14, 30, 60, 120];
const AGAIN_MINUTES: i64 = 10;
/// A review is due a few hours early, so a daily habit does not have to happen
/// at exactly the same time.
const EARLY_MINUTES: i64 = 4 * 60;
const MAX_TEXT_CHARS: usize = 300;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Grade {
    Again,
    Good,
    Easy,
}

/// The level after a review and the minutes until the next one.
pub fn schedule(level: i64, grade: Grade) -> (i64, i64) {
    let step = match grade {
        Grade::Again => return (0, AGAIN_MINUTES),
        Grade::Good => 1,
        Grade::Easy => 2,
    };
    let next = (level.max(0) + step).min(INTERVAL_DAYS.len() as i64);
    let days = INTERVAL_DAYS[next as usize - 1];
    (next, days * 24 * 60 - EARLY_MINUTES)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewVocabulary {
    pub text: String,
    #[serde(default)]
    pub note: String,
    pub sentence: String,
    pub movie_id: i64,
    pub start_ms: i64,
    pub end_ms: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VocabularyEntry {
    pub id: i64,
    pub text: String,
    pub note: String,
    pub sentence: String,
    pub translation: Option<String>,
    pub movie_id: Option<i64>,
    pub movie_title: String,
    pub start_ms: i64,
    pub end_ms: i64,
    pub level: i64,
    pub reviews: i64,
    pub due_at: String,
    pub due: bool,
    pub created_at: String,
    /// Days until the next review after "good" and "easy".
    pub good_days: i64,
    pub easy_days: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedVocabulary {
    pub entry: VocabularyEntry,
    /// False when the word was already in the list.
    pub created: bool,
}

const NOW: &str = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const SELECT: &str = "SELECT id, text, note, sentence, translation, movie_id, movie_title, start_ms, \
    end_ms, level, reviews, due_at, due_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now'), created_at \
    FROM vocabulary";

fn days_after(level: i64, grade: Grade) -> i64 {
    INTERVAL_DAYS[schedule(level, grade).0 as usize - 1]
}

fn from_row(row: &Row<'_>) -> rusqlite::Result<VocabularyEntry> {
    let level = row.get(9)?;
    Ok(VocabularyEntry {
        id: row.get(0)?,
        text: row.get(1)?,
        note: row.get(2)?,
        sentence: row.get(3)?,
        translation: row.get(4)?,
        movie_id: row.get(5)?,
        movie_title: row.get(6)?,
        start_ms: row.get(7)?,
        end_ms: row.get(8)?,
        level,
        reviews: row.get(10)?,
        due_at: row.get(11)?,
        due: row.get(12)?,
        created_at: row.get(13)?,
        good_days: days_after(level, Grade::Good),
        easy_days: days_after(level, Grade::Easy),
    })
}

fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn get(conn: &Connection, id: i64) -> AppResult<VocabularyEntry> {
    conn.query_row(&format!("{SELECT} WHERE id = ?1"), params![id], from_row)
        .optional()?
        .ok_or_else(|| AppError::invalid_argument("This word is no longer in your list."))
}

/// True when most letters are Latin, false for Arabic, Cyrillic, Chinese…
fn is_latin(text: &str) -> bool {
    let (latin, other): (Vec<char>, Vec<char>) =
        text.chars().filter(|c| c.is_alphabetic()).partition(|c| (*c as u32) < 0x250);
    latin.len() >= other.len()
}

/// Imported files often have no language, then the writing system decides.
fn other_language(studied: Option<&str>, other: Option<&str>, sentence: &str, line: &str) -> bool {
    match (studied, other) {
        // "eng" and "en" are the same language.
        (Some(a), Some(b)) => a.get(..2) != b.get(..2),
        _ => is_latin(sentence) != is_latin(line),
    }
}

/// The line shown at the same time in a subtitle file of another language.
fn translation_of(conn: &Connection, item: &NewVocabulary) -> AppResult<Option<String>> {
    let studied: Option<String> = conn
        .query_row(
            "SELECT language FROM subtitle_files WHERE movie_id = ?1 AND selected = 1",
            params![item.movie_id],
            |row| row.get(0),
        )
        .optional()?
        .flatten();
    let files = conn
        .prepare(
            "SELECT id, language FROM subtitle_files WHERE movie_id = ?1 AND selected = 0 \
             ORDER BY updated_at DESC",
        )?
        .query_map(params![item.movie_id], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<Vec<(i64, Option<String>)>>>()?;
    // Lines that only touch the edge of this one belong to its neighbours.
    let mut statement = conn.prepare(
        "SELECT s.text FROM subtitle_segments s JOIN subtitle_files f ON f.id = s.file_id \
         WHERE s.file_id = ?1 AND \
           MIN(s.end_ms + f.offset_ms, ?3) - MAX(s.start_ms + f.offset_ms, ?2) \
             > MIN(s.end_ms - s.start_ms, ?3 - ?2) / 3 \
         ORDER BY s.sequence",
    )?;
    for (file, language) in files {
        let lines = statement
            .query_map(params![file, item.start_ms, item.end_ms], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let line = one_line(&lines.join(" "));
        if !line.is_empty()
            && other_language(studied.as_deref(), language.as_deref(), &item.sentence, &line)
        {
            return Ok(Some(line));
        }
    }
    Ok(None)
}

impl Database {
    /// Saves a word or phrase. A word that is already saved keeps its scene and
    /// review plan; only a new note replaces the old one.
    pub fn add_vocabulary(&self, item: &NewVocabulary) -> AppResult<SavedVocabulary> {
        let text = one_line(&item.text);
        let sentence = one_line(&item.sentence);
        if text.is_empty() || text.chars().count() > MAX_TEXT_CHARS {
            return Err(AppError::invalid_argument("Choose a word or a short phrase to save."));
        }
        if item.start_ms < 0 || item.end_ms <= item.start_ms {
            return Err(AppError::invalid_argument("The time of this line is not valid."));
        }
        let key = text.to_lowercase();
        let note = item.note.trim();
        let conn = self.lock()?;
        let title: String = conn
            .query_row("SELECT title FROM movies WHERE id = ?1", params![item.movie_id], |row| row.get(0))
            .optional()?
            .ok_or_else(|| AppError::movie_not_found(item.movie_id))?;
        let translation = translation_of(&conn, item)?;
        let created = conn.execute(
            &format!(
                "INSERT INTO vocabulary (text, text_key, note, sentence, translation, movie_id, \
                 movie_title, start_ms, end_ms, due_at, created_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, {NOW}, {NOW}) \
                 ON CONFLICT(text_key) DO NOTHING"
            ),
            params![text, key, note, sentence, translation, item.movie_id, title, item.start_ms, item.end_ms],
        )? == 1;
        if !created && !note.is_empty() {
            conn.execute("UPDATE vocabulary SET note = ?2 WHERE text_key = ?1", params![key, note])?;
        }
        let entry = conn.query_row(&format!("{SELECT} WHERE text_key = ?1"), params![key], from_row)?;
        Ok(SavedVocabulary { entry, created })
    }

    /// All saved words, newest first.
    pub fn list_vocabulary(&self) -> AppResult<Vec<VocabularyEntry>> {
        let conn = self.lock()?;
        let mut statement = conn.prepare(&format!("{SELECT} ORDER BY id DESC"))?;
        let rows = statement.query_map([], from_row)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn set_vocabulary_note(&self, id: i64, note: &str) -> AppResult<VocabularyEntry> {
        let conn = self.lock()?;
        conn.execute("UPDATE vocabulary SET note = ?2 WHERE id = ?1", params![id, note.trim()])?;
        get(&conn, id)
    }

    pub fn review_vocabulary(&self, id: i64, grade: Grade) -> AppResult<VocabularyEntry> {
        let conn = self.lock()?;
        let (level, minutes) = schedule(get(&conn, id)?.level, grade);
        conn.execute(
            "UPDATE vocabulary SET level = ?2, reviews = reviews + 1, \
             due_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?3) WHERE id = ?1",
            params![id, level, format!("+{minutes} minutes")],
        )?;
        get(&conn, id)
    }

    pub fn remove_vocabulary(&self, id: i64) -> AppResult<()> {
        self.lock()?.execute("DELETE FROM vocabulary WHERE id = ?1", params![id])?;
        Ok(())
    }
}

/// Sound and picture of the line, for reviewing without the movie.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SceneMedia {
    pub image: Option<String>,
    pub audio: Option<String>,
}

fn media_paths(folder: &Path, id: i64) -> (PathBuf, PathBuf) {
    (folder.join(format!("{id}.jpg")), folder.join(format!("{id}.m4a")))
}

pub fn read_scene(folder: &Path, id: i64) -> SceneMedia {
    let read = |path: PathBuf| std::fs::read(path).ok().map(|bytes| STANDARD.encode(bytes));
    let (image, audio) = media_paths(folder, id);
    SceneMedia { image: read(image), audio: read(audio) }
}

pub fn remove_scene(folder: &Path, id: i64) {
    let (image, audio) = media_paths(folder, id);
    let _ = std::fs::remove_file(image);
    let _ = std::fs::remove_file(audio);
}

/// Copies a picture and the sound of a line out of the movie. The movie is only
/// read. Without FFmpeg the word is saved without them.
pub fn save_scene(folder: &Path, movie: &str, entry: &VocabularyEntry, audio_stream: Option<i64>) {
    let Some(ffmpeg) = find_ffmpeg_tool("ffmpeg") else { return };
    if std::fs::create_dir_all(folder).is_err() {
        return;
    }
    let seconds = |ms: i64| format!("{:.3}", ms as f64 / 1000.0);
    let (image, audio) = media_paths(folder, entry.id);
    let run = |start_ms: i64, args: &[&str], output: &Path| {
        let mut command = Command::new(&ffmpeg);
        command
            .args(["-y", "-v", "error", "-nostdin", "-ss", &seconds(start_ms), "-i"])
            .arg(movie)
            .args(args)
            .arg(output)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        hide_console(&mut command);
        if !command.status().is_ok_and(|status| status.success()) {
            let _ = std::fs::remove_file(output);
        }
    };
    // Subtitles often cut the first and last sound of a line.
    let start = (entry.start_ms - 150).max(0);
    let length = seconds(entry.end_ms + 250 - start);
    let stream = audio_stream.map_or("0:a:0".to_string(), |index| format!("0:{index}"));
    run(start, &["-t", &length, "-map", &stream, "-ac", "1", "-c:a", "aac", "-b:a", "80k"], &audio);
    let middle = (entry.start_ms + entry.end_ms) / 2;
    run(middle, &["-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "4"], &image);
}
