use crate::error::{AppError, AppResult};
use crate::services::display::VideoTransform;
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

pub struct Migration {
    pub version: i64,
    pub name: &'static str,
    pub sql: &'static str,
}

/// Ordered list of migrations. SQL files live in `<repo>/database/migrations/`
/// and are embedded into the binary at compile time.
pub const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "initial_schema",
        sql: include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../database/migrations/0001_initial_schema.sql"
        )),
    },
    Migration {
        version: 2,
        name: "subtitles",
        sql: include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../database/migrations/0002_subtitles.sql"
        )),
    },
    Migration {
        version: 3,
        name: "subtitle_discovery",
        sql: include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../database/migrations/0003_subtitle_discovery.sql"
        )),
    },
    Migration {
        version: 4,
        name: "movie_display",
        sql: include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../database/migrations/0004_movie_display.sql"
        )),
    },
    Migration {
        version: 5,
        name: "vocabulary",
        sql: include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../database/migrations/0005_vocabulary.sql"
        )),
    },
];

/// The subtitle file selected for a movie (managed download or imported file).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SelectedSubtitle {
    pub file_path: String,
    pub offset_ms: i64,
    pub format: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Movie {
    pub id: i64,
    pub title: String,
    pub file_path: String,
    pub duration_ms: Option<i64>,
    pub file_size: Option<i64>,
    pub thumbnail_path: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LibraryEntry {
    pub movie: Movie,
    pub progress_ms: i64,
    pub progress_updated_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlaybackProgress {
    pub id: i64,
    pub movie_id: i64,
    pub position_ms: i64,
    pub updated_at: String,
}

pub struct Database {
    conn: Mutex<Connection>,
}

const NOW: &str = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

fn movie_from_row(row: &Row<'_>) -> rusqlite::Result<Movie> {
    Ok(Movie {
        id: row.get(0)?,
        title: row.get(1)?,
        file_path: row.get(2)?,
        duration_ms: row.get(3)?,
        file_size: row.get(4)?,
        thumbnail_path: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

fn library_entry_from_row(row: &Row<'_>) -> rusqlite::Result<LibraryEntry> {
    Ok(LibraryEntry {
        movie: movie_from_row(row)?,
        progress_ms: row.get(8)?,
        progress_updated_at: row.get(9)?,
    })
}

const LIBRARY_SELECT: &str = "SELECT m.id, m.title, m.file_path, m.duration_ms, m.file_size, m.thumbnail_path, \
    m.created_at, m.updated_at, COALESCE(p.position_ms, 0) AS progress_ms, p.updated_at AS progress_updated_at \
    FROM movies m LEFT JOIN playback_progress p ON p.movie_id = m.id";

impl Database {
    /// Opens (or creates) the SQLite database file, enables foreign keys and
    /// applies pending migrations.
    pub fn open(path: impl AsRef<Path>) -> AppResult<Self> {
        let path = path.as_ref();
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|e| {
                    AppError::database(format!("Could not create the database directory: {e}"))
                })?;
            }
        }
        let conn = Connection::open(path)
            .map_err(|e| AppError::database(format!("Could not open the database: {e}")))?;
        Self::from_connection(conn)
    }

    pub fn open_in_memory() -> AppResult<Self> {
        let conn = Connection::open_in_memory()
            .map_err(|e| AppError::database(format!("Could not open an in-memory database: {e}")))?;
        Self::from_connection(conn)
    }

    fn from_connection(mut conn: Connection) -> AppResult<Self> {
        conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;")?;
        // WAL keeps reads fast while progress is written during playback.
        let _ = conn.pragma_update(None, "journal_mode", "WAL");
        Self::run_migrations(&mut conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    fn run_migrations(conn: &mut Connection) -> AppResult<()> {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS schema_migrations (\
                version INTEGER PRIMARY KEY,\
                name TEXT NOT NULL,\
                applied_at TEXT NOT NULL\
            );",
        )?;
        let applied: Vec<i64> = {
            let mut stmt = conn.prepare("SELECT version FROM schema_migrations ORDER BY version")?;
            let rows = stmt.query_map([], |row| row.get(0))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        for migration in MIGRATIONS {
            if applied.contains(&migration.version) {
                continue;
            }
            let tx = conn.transaction()?;
            tx.execute_batch(migration.sql).map_err(|e| {
                AppError::database(format!(
                    "Migration {} ({}) failed: {e}",
                    migration.version, migration.name
                ))
            })?;
            tx.execute(
                "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
                params![migration.version, migration.name],
            )?;
            tx.commit()?;
        }
        Ok(())
    }

    pub(crate) fn lock(&self) -> AppResult<MutexGuard<'_, Connection>> {
        self.conn
            .lock()
            .map_err(|_| AppError::database("The database lock was poisoned."))
    }

    /// The last selected subtitle of a movie, when one is recorded.
    pub fn get_selected_subtitle(&self, movie_id: i64) -> AppResult<Option<SelectedSubtitle>> {
        let conn = self.lock()?;
        let subtitle = conn
            .query_row(
                "SELECT file_path, offset_ms, format FROM subtitle_files \
                 WHERE movie_id = ?1 AND selected = 1 \
                 ORDER BY updated_at DESC, id DESC LIMIT 1",
                params![movie_id],
                |row| {
                    Ok(SelectedSubtitle {
                        file_path: row.get(0)?,
                        offset_ms: row.get(1)?,
                        format: row.get(2)?,
                    })
                },
            )
            .optional()?;
        Ok(subtitle)
    }

    /// Returns the versions recorded in `schema_migrations`.
    pub fn applied_migrations(&self) -> AppResult<Vec<i64>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare("SELECT version FROM schema_migrations ORDER BY version")?;
        let rows = stmt.query_map([], |row| row.get(0))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// Inserts a movie or updates the existing record for the same `file_path`
    /// (upsert). Returns the stored row.
    pub fn upsert_movie(
        &self,
        title: &str,
        file_path: &str,
        duration_ms: Option<i64>,
        file_size: Option<i64>,
        thumbnail_path: Option<&str>,
    ) -> AppResult<Movie> {
        let conn = self.lock()?;
        conn.execute(
            &format!(
                "INSERT INTO movies (title, file_path, duration_ms, file_size, thumbnail_path, created_at, updated_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5, {NOW}, {NOW}) \
                 ON CONFLICT(file_path) DO UPDATE SET \
                   title = excluded.title, \
                   duration_ms = COALESCE(excluded.duration_ms, movies.duration_ms), \
                   file_size = COALESCE(excluded.file_size, movies.file_size), \
                   thumbnail_path = COALESCE(excluded.thumbnail_path, movies.thumbnail_path), \
                   updated_at = {NOW}"
            ),
            params![title, file_path, duration_ms, file_size, thumbnail_path],
        )?;
        let movie = conn.query_row(
            "SELECT id, title, file_path, duration_ms, file_size, thumbnail_path, created_at, updated_at \
             FROM movies WHERE file_path = ?1",
            params![file_path],
            movie_from_row,
        )?;
        Ok(movie)
    }

    pub fn get_movie(&self, id: i64) -> AppResult<Option<Movie>> {
        let conn = self.lock()?;
        let movie = conn
            .query_row(
                "SELECT id, title, file_path, duration_ms, file_size, thumbnail_path, created_at, updated_at \
                 FROM movies WHERE id = ?1",
                params![id],
                movie_from_row,
            )
            .optional()?;
        Ok(movie)
    }

    pub fn get_movie_by_path(&self, file_path: &str) -> AppResult<Option<Movie>> {
        let conn = self.lock()?;
        let movie = conn
            .query_row(
                "SELECT id, title, file_path, duration_ms, file_size, thumbnail_path, created_at, updated_at \
                 FROM movies WHERE file_path = ?1",
                params![file_path],
                movie_from_row,
            )
            .optional()?;
        Ok(movie)
    }

    pub fn get_entry(&self, movie_id: i64) -> AppResult<Option<LibraryEntry>> {
        let conn = self.lock()?;
        let entry = conn
            .query_row(
                &format!("{LIBRARY_SELECT} WHERE m.id = ?1"),
                params![movie_id],
                library_entry_from_row,
            )
            .optional()?;
        Ok(entry)
    }

    /// All library movies, newest first, with progress when it exists.
    pub fn list_library(&self) -> AppResult<Vec<LibraryEntry>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(&format!(
            "{LIBRARY_SELECT} ORDER BY m.created_at DESC, m.id DESC"
        ))?;
        let rows = stmt.query_map([], library_entry_from_row)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// Movies with saved progress, most recently watched first.
    pub fn recent_movies(&self, limit: i64) -> AppResult<Vec<LibraryEntry>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(&format!(
            "{LIBRARY_SELECT} WHERE p.id IS NOT NULL ORDER BY p.updated_at DESC LIMIT ?1"
        ))?;
        let rows = stmt.query_map(params![limit], library_entry_from_row)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// Movies that were started but not finished, most recently watched first.
    pub fn continue_watching(&self, limit: i64) -> AppResult<Vec<LibraryEntry>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(&format!(
            "{LIBRARY_SELECT} WHERE p.position_ms >= 3000 \
             AND (m.duration_ms IS NULL OR p.position_ms < m.duration_ms - 5000) \
             ORDER BY p.updated_at DESC LIMIT ?1"
        ))?;
        let rows = stmt.query_map(params![limit], library_entry_from_row)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// Removes a library record only. The original media file is never touched.
    /// Returns the thumbnail path of the removed movie so the caller can delete
    /// the app-generated thumbnail.
    pub fn remove_movie(&self, id: i64) -> AppResult<Option<String>> {
        let conn = self.lock()?;
        let thumbnail: Option<String> = conn
            .query_row(
                "SELECT thumbnail_path FROM movies WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()?
            .flatten();
        conn.execute("DELETE FROM movies WHERE id = ?1", params![id])?;
        Ok(thumbnail)
    }

    /// Fills in or corrects the duration (for example from MPV after load).
    pub fn set_duration(&self, movie_id: i64, duration_ms: i64) -> AppResult<()> {
        if duration_ms <= 0 {
            return Ok(());
        }
        let conn = self.lock()?;
        conn.execute(
            &format!(
                "UPDATE movies SET duration_ms = ?2, updated_at = {NOW} \
                 WHERE id = ?1 AND (duration_ms IS NULL OR duration_ms != ?2)"
            ),
            params![movie_id, duration_ms],
        )?;
        Ok(())
    }

    pub fn get_progress(&self, movie_id: i64) -> AppResult<Option<PlaybackProgress>> {
        let conn = self.lock()?;
        let progress = conn
            .query_row(
                "SELECT id, movie_id, position_ms, updated_at FROM playback_progress WHERE movie_id = ?1",
                params![movie_id],
                |row| {
                    Ok(PlaybackProgress {
                        id: row.get(0)?,
                        movie_id: row.get(1)?,
                        position_ms: row.get(2)?,
                        updated_at: row.get(3)?,
                    })
                },
            )
            .optional()?;
        Ok(progress)
    }

    /// Zoom, position and crop saved for a movie (defaults when none exist).
    pub fn get_video_transform(&self, movie_id: i64) -> AppResult<VideoTransform> {
        let conn = self.lock()?;
        let transform = conn
            .query_row(
                "SELECT zoom_percent, pan_x_percent, pan_y_percent, crop_top_percent, \
                 crop_bottom_percent, crop_left_percent, crop_right_percent, crop_source \
                 FROM movie_display WHERE movie_id = ?1",
                params![movie_id],
                |row| {
                    Ok(VideoTransform {
                        zoom_percent: row.get(0)?,
                        pan_x_percent: row.get(1)?,
                        pan_y_percent: row.get(2)?,
                        crop_top_percent: row.get(3)?,
                        crop_bottom_percent: row.get(4)?,
                        crop_left_percent: row.get(5)?,
                        crop_right_percent: row.get(6)?,
                        crop_source: row.get(7)?,
                    })
                },
            )
            .optional()?;
        Ok(transform.unwrap_or_default().normalized())
    }

    pub fn save_video_transform(&self, movie_id: i64, transform: &VideoTransform) -> AppResult<()> {
        let value = transform.clone().normalized();
        let conn = self.lock()?;
        conn.execute(
            &format!(
                "INSERT OR REPLACE INTO movie_display (movie_id, zoom_percent, pan_x_percent, \
                 pan_y_percent, crop_top_percent, crop_bottom_percent, crop_left_percent, \
                 crop_right_percent, crop_source, updated_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, {NOW})"
            ),
            params![
                movie_id,
                value.zoom_percent,
                value.pan_x_percent,
                value.pan_y_percent,
                value.crop_top_percent,
                value.crop_bottom_percent,
                value.crop_left_percent,
                value.crop_right_percent,
                value.crop_source,
            ],
        )?;
        Ok(())
    }

    /// Creates or updates the single progress row for a movie.
    pub fn upsert_progress(&self, movie_id: i64, position_ms: i64) -> AppResult<()> {
        let position = position_ms.max(0);
        let conn = self.lock()?;
        conn.execute(
            &format!(
                "INSERT INTO playback_progress (movie_id, position_ms, updated_at) VALUES (?1, ?2, {NOW}) \
                 ON CONFLICT(movie_id) DO UPDATE SET position_ms = excluded.position_ms, updated_at = excluded.updated_at"
            ),
            params![movie_id, position],
        )?;
        Ok(())
    }
}
