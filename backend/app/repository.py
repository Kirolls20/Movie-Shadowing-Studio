"""SQLite access for study subtitle files and their sentence segments.

The Rust side owns the database schema (migrations 0001 - 0003). This module
reads and writes `subtitle_files`, `subtitle_segments`, `subtitle_downloads` and
`subtitle_preferences`. User-owned subtitle files on disk are only ever read,
never changed. Only app-managed downloaded files are removed with their record.
"""

from __future__ import annotations

import json
import os
import sqlite3
from contextlib import closing
from datetime import datetime, timezone

from .errors import ApiError
from .models import SubtitleFileDetail, SubtitleFileSummary, SubtitleSegmentDto
from .srt import Cue, SrtError, parse_srt_bytes
from .storage import SubtitleStorageService, PreparedSubtitle

OFFSET_LIMIT_MS = 60_000


def utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f") + "Z"


def file_name_of(path: str) -> str:
    name = path.replace("\\", "/").rstrip("/").rsplit("/", 1)[-1].strip()
    return name or path


def _connect(db_path: str) -> sqlite3.Connection:
    conn = sqlite3.connect(db_path, timeout=5.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 5000")
    return conn


def _clean_path(path: str) -> str:
    return (path or "").strip().strip('"').strip()


def _has_column(conn: sqlite3.Connection, table: str, column: str) -> bool:
    rows = conn.execute(f"PRAGMA table_info({table})").fetchall()
    return any(row["name"] == column for row in rows)


def _row_value(row: sqlite3.Row, key: str, default=None):
    try:
        return row[key]
    except (IndexError, KeyError):
        return default


def _summary(conn: sqlite3.Connection, row: sqlite3.Row) -> SubtitleFileSummary:
    count = conn.execute(
        "SELECT COUNT(*) AS n FROM subtitle_segments WHERE file_id = ?", (row["id"],)
    ).fetchone()["n"]
    return SubtitleFileSummary(
        id=row["id"],
        movieId=row["movie_id"],
        filePath=row["file_path"],
        fileName=file_name_of(row["file_path"]),
        format=row["format"],
        language=row["language"],
        offsetMs=row["offset_ms"],
        segmentCount=count,
        fileExists=os.path.isfile(row["file_path"]),
        provider=_row_value(row, "provider"),
        externalId=_row_value(row, "external_id"),
        releaseName=_row_value(row, "release_name"),
        source=_row_value(row, "source", "imported") or "imported",
        selected=bool(_row_value(row, "selected", 0)),
        downloadedAt=_row_value(row, "downloaded_at"),
        fileSize=_row_value(row, "file_size"),
        createdAt=row["created_at"],
        updatedAt=row["updated_at"],
    )


def _segments(conn: sqlite3.Connection, file_row: sqlite3.Row) -> list[SubtitleSegmentDto]:
    offset = int(file_row["offset_ms"])
    rows = conn.execute(
        "SELECT sequence, start_ms, end_ms, text FROM subtitle_segments "
        "WHERE file_id = ? ORDER BY sequence",
        (file_row["id"],),
    ).fetchall()
    track_id = f"file-{file_row['id']}"
    segments: list[SubtitleSegmentDto] = []
    for row in rows:
        source_start = int(row["start_ms"])
        source_end = int(row["end_ms"])
        start = max(0, source_start + offset)
        end = max(start + 1, source_end + offset)
        segment_id = f"{track_id}#{row['sequence']}"
        segments.append(
            SubtitleSegmentDto(
                id=segment_id,
                segmentId=segment_id,
                movieId=file_row["movie_id"],
                subtitleTrackId=track_id,
                sequence=row["sequence"],
                startMs=start,
                endMs=end,
                sourceStartMs=source_start,
                sourceEndMs=source_end,
                text=row["text"],
            )
        )
    return segments


def _detail(conn: sqlite3.Connection, row: sqlite3.Row) -> SubtitleFileDetail:
    summary = _summary(conn, row)
    return SubtitleFileDetail(**summary.model_dump(), segments=_segments(conn, row))


def _get_file_row(conn: sqlite3.Connection, file_id: int) -> sqlite3.Row:
    row = conn.execute("SELECT * FROM subtitle_files WHERE id = ?", (file_id,)).fetchone()
    if row is None:
        raise ApiError(404, "SUBTITLE_FILE_NOT_FOUND", f"Subtitle file {file_id} is not in the app library.")
    return row


def _require_movie(conn: sqlite3.Connection, movie_id: int) -> None:
    row = conn.execute("SELECT id FROM movies WHERE id = ?", (movie_id,)).fetchone()
    if row is None:
        raise ApiError(404, "MOVIE_NOT_FOUND", f"Movie {movie_id} is not in the library.")


def _read_and_parse(path: str) -> list[Cue]:
    if not os.path.isfile(path):
        raise ApiError(404, "FILE_NOT_FOUND", f"The subtitle file was not found: {path}")
    try:
        with open(path, "rb") as handle:
            data = handle.read()
    except OSError as error:
        raise ApiError(400, "INVALID_PATH", f"The subtitle file could not be read: {error}") from error
    try:
        return parse_srt_bytes(data)
    except SrtError as error:
        raise ApiError(422, "INVALID_SRT", str(error)) from error


def _replace_segments(conn: sqlite3.Connection, file_id: int, cues: list[Cue]) -> None:
    conn.execute("DELETE FROM subtitle_segments WHERE file_id = ?", (file_id,))
    conn.executemany(
        "INSERT INTO subtitle_segments (file_id, sequence, start_ms, end_ms, text) VALUES (?, ?, ?, ?, ?)",
        [(file_id, seq, cue.start_ms, cue.end_ms, cue.text) for seq, cue in enumerate(cues)],
    )


def list_files(db_path: str, movie_id: int) -> list[SubtitleFileSummary]:
    with closing(_connect(db_path)) as conn:
        _require_movie(conn, movie_id)
        rows = conn.execute(
            "SELECT * FROM subtitle_files WHERE movie_id = ? ORDER BY selected DESC, updated_at DESC, id DESC",
            (movie_id,),
        ).fetchall()
        return [_summary(conn, row) for row in rows]


def get_file(db_path: str, file_id: int) -> SubtitleFileDetail:
    with closing(_connect(db_path)) as conn:
        return _detail(conn, _get_file_row(conn, file_id))


def find_by_external(
    db_path: str, movie_id: int, provider: str, external_id: str
) -> SubtitleFileDetail | None:
    with closing(_connect(db_path)) as conn:
        row = conn.execute(
            "SELECT * FROM subtitle_files WHERE movie_id = ? AND provider = ? AND external_id = ?",
            (movie_id, provider, external_id),
        ).fetchone()
        if row is None:
            return None
        return _detail(conn, row)


def get_file_record(db_path: str, file_id: int) -> dict | None:
    with closing(_connect(db_path)) as conn:
        try:
            row = _get_file_row(conn, file_id)
        except ApiError:
            return None
        return dict(row)


def get_selected_file_record(db_path: str, movie_id: int) -> dict | None:
    """Used by the Rust player when opening a movie (latest selected subtitle)."""
    with closing(_connect(db_path)) as conn:
        row = conn.execute(
            "SELECT id, file_path, format, language, offset_ms, source FROM subtitle_files "
            "WHERE movie_id = ? AND selected = 1 ORDER BY updated_at DESC, id DESC LIMIT 1",
            (movie_id,),
        ).fetchone()
        if row is None:
            return None
        return dict(row)


def import_file(db_path: str, movie_id: int, path: str, language: str | None) -> SubtitleFileDetail:
    cleaned = _clean_path(path)
    if not cleaned:
        raise ApiError(400, "INVALID_PATH", "No subtitle file was provided.")
    extension = os.path.splitext(cleaned)[1].lower().lstrip(".")
    if extension != "srt":
        raise ApiError(
            422,
            "UNSUPPORTED_STUDY_FORMAT",
            "The sentence panel works with .srt files. Other formats can still be shown in the video.",
        )
    with closing(_connect(db_path)) as conn:
        _require_movie(conn, movie_id)
        cues = _read_and_parse(cleaned)
        now = utc_now()
        language_value = (language or "").strip().lower() or None
        conn.execute(
            "INSERT INTO subtitle_files (movie_id, file_path, format, language, offset_ms, source, created_at, updated_at) "
            "VALUES (?, ?, 'srt', ?, 0, 'imported', ?, ?) "
            "ON CONFLICT(movie_id, file_path) DO UPDATE SET "
            "format = excluded.format, "
            "language = COALESCE(excluded.language, subtitle_files.language), "
            "updated_at = excluded.updated_at",
            (movie_id, cleaned, language_value, now, now),
        )
        row = conn.execute(
            "SELECT * FROM subtitle_files WHERE movie_id = ? AND file_path = ?",
            (movie_id, cleaned),
        ).fetchone()
        _replace_segments(conn, row["id"], cues)
        has_selected = conn.execute(
            "SELECT 1 FROM subtitle_files WHERE movie_id = ? AND selected = 1 LIMIT 1", (movie_id,)
        ).fetchone()
        if has_selected is None:
            conn.execute("UPDATE subtitle_files SET selected = 1 WHERE id = ?", (row["id"],))
        conn.commit()
        return _detail(conn, _get_file_row(conn, row["id"]))


def select_file(db_path: str, movie_id: int, file_id: int) -> SubtitleFileDetail:
    with closing(_connect(db_path)) as conn:
        _require_movie(conn, movie_id)
        row = _get_file_row(conn, file_id)
        if int(row["movie_id"]) != int(movie_id):
            raise ApiError(404, "SUBTITLE_FILE_NOT_FOUND", "That subtitle does not belong to this movie.")
        conn.execute("UPDATE subtitle_files SET selected = 0 WHERE movie_id = ?", (movie_id,))
        conn.execute(
            "UPDATE subtitle_files SET selected = 1, updated_at = ? WHERE id = ?",
            (utc_now(), file_id),
        )
        conn.commit()
        return _detail(conn, _get_file_row(conn, file_id))


def clear_selection(db_path: str, movie_id: int) -> None:
    """Clears the saved external subtitle selection (for example when the
    user switches to an embedded track or turns subtitles off in MPV)."""
    with closing(_connect(db_path)) as conn:
        _require_movie(conn, movie_id)
        conn.execute(
            "UPDATE subtitle_files SET selected = 0, updated_at = ? WHERE movie_id = ? AND selected = 1",
            (utc_now(), movie_id),
        )
        conn.commit()


def set_offset(db_path: str, file_id: int, offset_ms: int | None, delta_ms: int | None) -> SubtitleFileDetail:
    if (offset_ms is None) == (delta_ms is None):
        raise ApiError(422, "INVALID_ARGUMENT", "Provide either offsetMs or deltaMs.")
    with closing(_connect(db_path)) as conn:
        row = _get_file_row(conn, file_id)
        current = int(row["offset_ms"])
        next_offset = int(offset_ms) if offset_ms is not None else current + int(delta_ms or 0)
        if abs(next_offset) > OFFSET_LIMIT_MS:
            raise ApiError(
                422,
                "INVALID_ARGUMENT",
                "The subtitle offset must stay between -60 and +60 seconds.",
            )
        conn.execute(
            "UPDATE subtitle_files SET offset_ms = ?, updated_at = ? WHERE id = ?",
            (next_offset, utc_now(), file_id),
        )
        conn.commit()
        return _detail(conn, _get_file_row(conn, file_id))


def reload_file(db_path: str, file_id: int) -> SubtitleFileDetail:
    with closing(_connect(db_path)) as conn:
        row = _get_file_row(conn, file_id)
        if row["format"] != "srt":
            raise ApiError(422, "UNSUPPORTED_STUDY_FORMAT", "Only SRT files can be parsed into study sentences.")
        cues = _read_and_parse(row["file_path"])
        _replace_segments(conn, file_id, cues)
        conn.execute(
            "UPDATE subtitle_files SET updated_at = ? WHERE id = ?", (utc_now(), file_id)
        )
        conn.commit()
        return _detail(conn, _get_file_row(conn, file_id))


def delete_file(db_path: str, file_id: int, storage: SubtitleStorageService | None = None) -> None:
    with closing(_connect(db_path)) as conn:
        row = _get_file_row(conn, file_id)
        movie_id = int(row["movie_id"])
        was_selected = bool(_row_value(row, "selected", 0))
        source = _row_value(row, "source", "imported")
        file_path = str(row["file_path"])
        conn.execute("DELETE FROM subtitle_files WHERE id = ?", (file_id,))
        if was_selected:
            replacement = conn.execute(
                "SELECT id FROM subtitle_files WHERE movie_id = ? ORDER BY updated_at DESC, id DESC LIMIT 1",
                (movie_id,),
            ).fetchone()
            if replacement is not None:
                conn.execute("UPDATE subtitle_files SET selected = 1 WHERE id = ?", (replacement["id"],))
        conn.commit()
    # Only app-managed downloaded files are removed from disk. User-owned files stay.
    if source == "downloaded" and storage is not None:
        storage.delete_managed(file_path)


def save_downloaded_file(
    db_path: str,
    movie_id: int,
    prepared: PreparedSubtitle,
    *,
    provider: str,
    external_id: str,
    language: str | None,
    release_name: str,
    metadata: dict,
    storage: SubtitleStorageService,
) -> tuple[SubtitleFileDetail, bool, str | None]:
    """Stores a validated download. Returns (detail, created, previous_managed_path).

    The existing selected subtitle is never changed here; selection is a
    separate step after the player has loaded the new file successfully.
    """
    with closing(_connect(db_path)) as conn:
        _require_movie(conn, movie_id)
        target = storage.managed_path(movie_id, prepared.filename, external_id)
        existing = conn.execute(
            "SELECT * FROM subtitle_files WHERE movie_id = ? AND provider = ? AND external_id = ?",
            (movie_id, provider, external_id),
        ).fetchone()
        if existing is None:
            existing = conn.execute(
                "SELECT * FROM subtitle_files WHERE movie_id = ? AND file_path = ?",
                (movie_id, str(target)),
            ).fetchone()
        previous_path: str | None = None
        now = utc_now()
        metadata_json = json.dumps(metadata, ensure_ascii=False)
        if existing is not None:
            previous_path = str(existing["file_path"])
            storage.save_atomic(target, prepared.data)
            conn.execute(
                "UPDATE subtitle_files SET file_path = ?, format = ?, language = ?, provider = ?, "
                "external_id = ?, release_name = ?, source = 'downloaded', downloaded_at = ?, "
                "metadata_json = ?, file_size = ?, updated_at = ? WHERE id = ?",
                (
                    str(target),
                    prepared.format,
                    (language or "").strip().lower() or None,
                    provider,
                    external_id,
                    release_name,
                    now,
                    metadata_json,
                    len(prepared.data),
                    now,
                    existing["id"],
                ),
            )
            file_id = int(existing["id"])
            _replace_segments(conn, file_id, prepared.cues or [])
        else:
            storage.save_atomic(target, prepared.data)
            cursor = conn.execute(
                "INSERT INTO subtitle_files (movie_id, file_path, format, language, offset_ms, provider, "
                "external_id, release_name, source, selected, downloaded_at, metadata_json, file_size, "
                "created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?, 'downloaded', 0, ?, ?, ?, ?, ?)",
                (
                    movie_id,
                    str(target),
                    prepared.format,
                    (language or "").strip().lower() or None,
                    provider,
                    external_id,
                    release_name,
                    now,
                    metadata_json,
                    len(prepared.data),
                    now,
                    now,
                ),
            )
            file_id = int(cursor.lastrowid)
            _replace_segments(conn, file_id, prepared.cues or [])
        conn.execute(
            "INSERT INTO subtitle_downloads (movie_id, subtitle_file_id, provider, external_id, language, "
            "release_name, file_name, status, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?)",
            (
                movie_id,
                file_id,
                provider,
                external_id,
                (language or "").strip().lower() or None,
                release_name,
                prepared.filename,
                now,
                now,
            ),
        )
        conn.commit()
        detail = _detail(conn, _get_file_row(conn, file_id))
    if previous_path and previous_path != str(target) and storage.is_managed_path(previous_path):
        storage.delete_managed(previous_path)
    return detail, existing is None, previous_path


def log_failed_download(
    db_path: str,
    movie_id: int,
    provider: str,
    external_id: str,
    language: str | None,
    release_name: str | None,
    file_name: str | None,
    error: str,
) -> None:
    try:
        with closing(_connect(db_path)) as conn:
            now = utc_now()
            conn.execute(
                "INSERT INTO subtitle_downloads (movie_id, provider, external_id, language, release_name, "
                "file_name, status, error, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, 'failed', ?, ?, ?)",
                (movie_id, provider, external_id, language, release_name, file_name, error[:1000], now, now),
            )
            conn.commit()
    except sqlite3.Error:
        pass


def get_preferences(db_path: str) -> dict[str, str]:
    with closing(_connect(db_path)) as conn:
        try:
            rows = conn.execute("SELECT key, value FROM subtitle_preferences").fetchall()
        except sqlite3.Error:
            return {}
        return {str(row["key"]): str(row["value"]) for row in rows}


def set_preferences(db_path: str, values: dict[str, str]) -> None:
    with closing(_connect(db_path)) as conn:
        now = utc_now()
        for key, value in values.items():
            conn.execute(
                "INSERT INTO subtitle_preferences (key, value, updated_at) VALUES (?, ?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                (key, value, now),
            )
        conn.commit()
