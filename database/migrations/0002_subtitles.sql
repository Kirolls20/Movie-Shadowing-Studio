-- Migration 0002: study subtitle files and their sentence segments (Milestone 3)

CREATE TABLE subtitle_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    movie_id INTEGER NOT NULL,
    file_path TEXT NOT NULL,
    format TEXT NOT NULL DEFAULT 'srt',
    language TEXT,
    offset_ms INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CONSTRAINT subtitle_files_movie_fk
        FOREIGN KEY (movie_id) REFERENCES movies (id) ON DELETE CASCADE,
    CONSTRAINT subtitle_files_movie_path_unique UNIQUE (movie_id, file_path)
);

CREATE INDEX idx_subtitle_files_movie_id ON subtitle_files (movie_id);

CREATE TABLE subtitle_segments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    file_id INTEGER NOT NULL,
    sequence INTEGER NOT NULL CHECK (sequence >= 0),
    start_ms INTEGER NOT NULL CHECK (start_ms >= 0),
    end_ms INTEGER NOT NULL CHECK (end_ms > start_ms),
    text TEXT NOT NULL,
    CONSTRAINT subtitle_segments_file_fk
        FOREIGN KEY (file_id) REFERENCES subtitle_files (id) ON DELETE CASCADE,
    CONSTRAINT subtitle_segments_file_sequence_unique UNIQUE (file_id, sequence)
);

CREATE INDEX idx_subtitle_segments_file_id ON subtitle_segments (file_id);
