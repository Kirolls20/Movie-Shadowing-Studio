-- Migration 0004: per-movie video display adjustments (zoom, position, crop).
-- They only change how MPV shows the picture; movie files are never modified.

CREATE TABLE movie_display (
    movie_id INTEGER PRIMARY KEY,
    zoom_percent REAL NOT NULL DEFAULT 100,
    pan_x_percent REAL NOT NULL DEFAULT 0,
    pan_y_percent REAL NOT NULL DEFAULT 0,
    crop_top_percent REAL NOT NULL DEFAULT 0,
    crop_bottom_percent REAL NOT NULL DEFAULT 0,
    crop_left_percent REAL NOT NULL DEFAULT 0,
    crop_right_percent REAL NOT NULL DEFAULT 0,
    -- NULL: never decided, 'auto': set by border detection, 'manual': set by the user.
    crop_source TEXT CHECK (crop_source IS NULL OR crop_source IN ('auto', 'manual')),
    updated_at TEXT NOT NULL,
    CONSTRAINT movie_display_movie_fk
        FOREIGN KEY (movie_id) REFERENCES movies (id) ON DELETE CASCADE
);
