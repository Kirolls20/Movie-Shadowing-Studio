use crate::error::AppResult;
use crate::services::db::{Database, LibraryEntry, Movie};
use crate::services::media::{
    check_readable, clean_path_input, extract_thumbnail, probe_metadata, validate_media_file,
    READ_TIMEOUT,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use std::path::Path;

/// Movie record plus the extra fields the UI needs.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MovieDto {
    #[serde(flatten)]
    pub movie: Movie,
    pub progress_ms: i64,
    pub progress_updated_at: Option<String>,
    pub thumbnail_data_url: Option<String>,
}

fn thumbnail_data_url(path: &Path) -> Option<String> {
    let bytes = std::fs::read(path).ok()?;
    if bytes.is_empty() {
        return None;
    }
    let joined = format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes));
    // Guard against unreadably large files.
    if joined.len() > 4_000_000 {
        return None;
    }
    Some(joined)
}

/// Converts a DB library row into the DTO sent to the frontend.
pub fn entry_to_dto(entry: LibraryEntry) -> MovieDto {
    let thumbnail_data_url = entry
        .movie
        .thumbnail_path
        .as_deref()
        .and_then(|p| thumbnail_data_url(Path::new(p)));
    MovieDto {
        movie: entry.movie,
        progress_ms: entry.progress_ms,
        progress_updated_at: entry.progress_updated_at,
        thumbnail_data_url,
    }
}

/// Imports a local video file into the library without copying or moving it.
///
/// - Validates path, existence and extension.
/// - Reads size and duration (ffprobe when available).
/// - Generates a thumbnail into `thumbnails_dir` (ffmpeg when available).
/// - Upserts the movie by `file_path`, so importing the same file twice
///   returns the existing record instead of duplicating it.
pub fn import_movie(db: &Database, thumbnails_dir: &Path, raw_path: &str) -> AppResult<Movie> {
    let path = validate_media_file(raw_path)?;
    check_readable(&path, READ_TIMEOUT)?;
    let path_string = clean_path_input(raw_path);
    let metadata = probe_metadata(&path);

    let existing = db.get_movie_by_path(&path_string)?;
    let mut thumbnail_path: Option<String> = existing
        .as_ref()
        .and_then(|movie| movie.thumbnail_path.clone())
        .filter(|p| Path::new(p).is_file());

    if thumbnail_path.is_none() {
        let output = thumbnails_dir.join(format!("thumb-{}.jpg", uuid::Uuid::new_v4().simple()));
        if let Some(created) = extract_thumbnail(&path, &output, metadata.duration_ms) {
            thumbnail_path = Some(created.to_string_lossy().into_owned());
        }
    }

    let movie = db.upsert_movie(
        &metadata.title,
        &path_string,
        metadata.duration_ms,
        metadata.file_size,
        thumbnail_path.as_deref(),
    )?;

    // Clean up an app-generated thumbnail that was replaced.
    if let Some(old_thumbnail) = existing.and_then(|m| m.thumbnail_path) {
        let replaced = movie.thumbnail_path.as_deref() != Some(old_thumbnail.as_str());
        if replaced && Path::new(&old_thumbnail).is_file() && old_thumbnail != path_string {
            let _ = std::fs::remove_file(old_thumbnail);
        }
    }

    Ok(movie)
}
