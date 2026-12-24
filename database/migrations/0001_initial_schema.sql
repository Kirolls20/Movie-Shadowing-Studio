-- Migration 0001: initial schema for Movie Shadowing Studio (Milestone 1)

CREATE TABLE movies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    file_path TEXT NOT NULL,
    duration_ms INTEGER,
    file_size INTEGER,
    thumbnail_path TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CONSTRAINT movies_file_path_unique UNIQUE (file_path)
);

CREATE INDEX idx_movies_created_at ON movies (created_at DESC);

CREATE TABLE playback_progress (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    movie_id INTEGER NOT NULL,
    position_ms INTEGER NOT NULL DEFAULT 0 CHECK (position_ms >= 0),
    updated_at TEXT NOT NULL,
    CONSTRAINT playback_progress_movie_unique UNIQUE (movie_id),
    CONSTRAINT playback_progress_movie_fk
        FOREIGN KEY (movie_id) REFERENCES movies (id) ON DELETE CASCADE
);

CREATE INDEX idx_playback_progress_updated_at ON playback_progress (updated_at DESC);
