"""Shared fixtures: a temporary SQLite database with the app migrations."""

from __future__ import annotations

import os
import pathlib
import sqlite3
import sys

import pytest

BACKEND_DIR = pathlib.Path(__file__).resolve().parents[1]
ROOT_DIR = BACKEND_DIR.parent
sys.path.insert(0, str(BACKEND_DIR))

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402


class BackendEnv:
    def __init__(self, tmp_path: pathlib.Path, db_path: pathlib.Path) -> None:
        self.tmp_path = tmp_path
        self.db_path = db_path
        self.client = TestClient(app)

    def write_srt(self, name: str, content: str | bytes) -> pathlib.Path:
        path = self.tmp_path / name
        # Write bytes so Windows newline translation cannot change CRLF files.
        path.write_bytes(content.encode("utf-8") if isinstance(content, str) else content)
        return path


@pytest.fixture
def env(tmp_path: pathlib.Path, monkeypatch: pytest.MonkeyPatch) -> BackendEnv:
    db_path = tmp_path / "test.db"
    conn = sqlite3.connect(db_path)
    for migration in (
        "0001_initial_schema.sql",
        "0002_subtitles.sql",
        "0003_subtitle_discovery.sql",
        "0004_movie_display.sql",
    ):
        sql = (ROOT_DIR / "database" / "migrations" / migration).read_text(encoding="utf-8")
        conn.executescript(sql)
    now = "2026-01-01T00:00:00.000Z"
    conn.execute(
        "INSERT INTO movies (id, title, file_path, created_at, updated_at) VALUES (1, 'Sample Movie', ?, ?, ?)",
        (str(tmp_path / "Sample Movie.mp4"), now, now),
    )
    conn.commit()
    conn.close()

    monkeypatch.setenv("MSS_DB_PATH", str(db_path))
    monkeypatch.setenv("MSS_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("MSS_CREDENTIALS_PATH", str(tmp_path / "credentials.bin"))
    return BackendEnv(tmp_path, db_path)
