-- Migration 0003: subtitle discovery, downloads, selection and preferences

ALTER TABLE subtitle_files ADD COLUMN provider TEXT;
ALTER TABLE subtitle_files ADD COLUMN external_id TEXT;
ALTER TABLE subtitle_files ADD COLUMN release_name TEXT;
ALTER TABLE subtitle_files ADD COLUMN source TEXT NOT NULL DEFAULT 'imported';
ALTER TABLE subtitle_files ADD COLUMN selected INTEGER NOT NULL DEFAULT 0;
ALTER TABLE subtitle_files ADD COLUMN downloaded_at TEXT;
ALTER TABLE subtitle_files ADD COLUMN metadata_json TEXT;
ALTER TABLE subtitle_files ADD COLUMN file_size INTEGER;

CREATE UNIQUE INDEX idx_subtitle_files_provider_external
    ON subtitle_files (movie_id, provider, external_id)
    WHERE provider IS NOT NULL AND external_id IS NOT NULL;

CREATE INDEX idx_subtitle_files_selected ON subtitle_files (movie_id, selected);

CREATE TABLE subtitle_downloads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    movie_id INTEGER NOT NULL,
    subtitle_file_id INTEGER,
    provider TEXT NOT NULL,
    external_id TEXT NOT NULL,
    language TEXT,
    release_name TEXT,
    file_name TEXT,
    status TEXT NOT NULL CHECK (status IN ('completed', 'failed')),
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CONSTRAINT subtitle_downloads_movie_fk
        FOREIGN KEY (movie_id) REFERENCES movies (id) ON DELETE CASCADE,
    CONSTRAINT subtitle_downloads_file_fk
        FOREIGN KEY (subtitle_file_id) REFERENCES subtitle_files (id) ON DELETE SET NULL
);

CREATE INDEX idx_subtitle_downloads_movie_id ON subtitle_downloads (movie_id, created_at DESC);

CREATE TABLE subtitle_preferences (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
