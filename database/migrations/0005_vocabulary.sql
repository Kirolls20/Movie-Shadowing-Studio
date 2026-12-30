-- Migration 0005: words and phrases saved from movie lines, with their review plan.
-- An entry stays when its movie is removed from the library.

CREATE TABLE vocabulary (
    -- Also names the sound and picture files in the app data folder; never reused.
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    text TEXT NOT NULL,
    -- Lower-case text: the same word is saved once.
    text_key TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    sentence TEXT NOT NULL,
    -- The same moment in a subtitle file of another language, when there is one.
    translation TEXT,
    movie_id INTEGER,
    movie_title TEXT NOT NULL,
    start_ms INTEGER NOT NULL CHECK (start_ms >= 0),
    end_ms INTEGER NOT NULL CHECK (end_ms > start_ms),
    level INTEGER NOT NULL DEFAULT 0 CHECK (level >= 0),
    reviews INTEGER NOT NULL DEFAULT 0,
    due_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    CONSTRAINT vocabulary_text_unique UNIQUE (text_key),
    CONSTRAINT vocabulary_movie_fk
        FOREIGN KEY (movie_id) REFERENCES movies (id) ON DELETE SET NULL
);

CREATE INDEX idx_vocabulary_due_at ON vocabulary (due_at);
