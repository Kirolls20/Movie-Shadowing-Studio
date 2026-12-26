"""API tests: import, validation, offset, reload, remove, persistence."""

from __future__ import annotations

import sqlite3
from datetime import datetime, timezone

SIMPLE = """1
00:00:01,000 --> 00:00:02,500
Hello there.

2
00:00:03,000 --> 00:00:04,000
Second line.
"""


def import_srt(env, name: str = "Sample Movie.en.srt", content: str = SIMPLE, movie_id: int = 1):
    path = env.write_srt(name, content)
    response = env.client.post(
        f"/api/movies/{movie_id}/subtitle-files", json={"path": str(path)}
    )
    return path, response


def test_health(env):
    response = env.client.get("/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"


def test_import_parses_segments_with_stable_metadata(env):
    path, response = import_srt(env)
    assert response.status_code == 200, response.text
    detail = response.json()
    assert detail["movieId"] == 1
    assert detail["fileName"] == "Sample Movie.en.srt"
    assert detail["format"] == "srt"
    assert detail["offsetMs"] == 0
    assert detail["segmentCount"] == 2
    assert detail["fileExists"] is True

    first, second = detail["segments"]
    track_id = f"file-{detail['id']}"
    assert first["id"] == f"{track_id}#0"
    assert first["segmentId"] == first["id"]
    assert first["subtitleTrackId"] == track_id
    assert first["movieId"] == 1
    assert first["sequence"] == 0
    assert (first["startMs"], first["endMs"]) == (1000, 2500)
    assert (first["sourceStartMs"], first["sourceEndMs"]) == (1000, 2500)
    assert first["text"] == "Hello there."
    assert second["sequence"] == 1
    assert (second["startMs"], second["endMs"]) == (3000, 4000)
    assert second["text"] == "Second line."

    # The API lists the file for the movie.
    listed = env.client.get("/api/movies/1/subtitle-files").json()
    assert [item["id"] for item in listed] == [detail["id"]]
    assert listed[0]["segmentCount"] == 2

    # The source file was not changed.
    assert path.read_text(encoding="utf-8") == SIMPLE


def test_import_accepts_special_characters_bom_and_crlf(env):
    content = (
        "\ufeff1\r\n00:00:01,000 --> 00:00:02,000\r\n"
        "Café — “quoted” & 中文 العربية 😀\r\n"
    )
    _, response = import_srt(env, "Film ü 中文.en.srt", content)
    assert response.status_code == 200, response.text
    segments = response.json()["segments"]
    assert segments[0]["text"] == "Café — “quoted” & 中文 العربية 😀"


def test_invalid_srt_is_rejected_with_clear_error(env):
    _, response = import_srt(env, "broken.srt", "this is not an srt file")
    assert response.status_code == 422
    detail = response.json()["detail"]
    assert detail["code"] == "INVALID_SRT"
    assert "timestamp" in detail["message"].lower()

    _, bad_time = import_srt(env, "order.srt", "1\n00:00:05,000 --> 00:00:01,000\nBackwards\n")
    assert bad_time.status_code == 422
    assert "after the start" in bad_time.json()["detail"]["message"]

    # Nothing was stored for the bad files.
    assert env.client.get("/api/movies/1/subtitle-files").json() == []


def test_import_errors_for_missing_file_wrong_format_and_missing_movie(env):
    missing = env.tmp_path / "missing.srt"
    response = env.client.post("/api/movies/1/subtitle-files", json={"path": str(missing)})
    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "FILE_NOT_FOUND"

    ass = env.write_srt("Styled.ass", "not srt")
    response = env.client.post("/api/movies/1/subtitle-files", json={"path": str(ass)})
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "UNSUPPORTED_STUDY_FORMAT"

    valid = env.write_srt("Valid.srt", SIMPLE)
    response = env.client.post("/api/movies/99/subtitle-files", json={"path": str(valid)})
    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "MOVIE_NOT_FOUND"

    response = env.client.post("/api/movies/1/subtitle-files", json={"path": "   "})
    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "INVALID_PATH"


def test_reimport_same_path_updates_segments_and_keeps_offset(env):
    path, first = import_srt(env)
    file_id = first.json()["id"]
    assert env.client.patch(f"/api/subtitle-files/{file_id}/offset", json={"offsetMs": 500}).status_code == 200

    updated = SIMPLE.replace("Hello there.", "Hello again.") + "\n3\n00:00:05,000 --> 00:00:06,000\nThird\n"
    path.write_text(updated, encoding="utf-8")
    second = env.client.post("/api/movies/1/subtitle-files", json={"path": str(path)})
    assert second.status_code == 200
    detail = second.json()
    assert detail["id"] == file_id
    assert detail["offsetMs"] == 500
    assert detail["segmentCount"] == 3
    assert detail["segments"][0]["text"] == "Hello again."
    assert detail["segments"][0]["startMs"] == 1500
    assert len(env.client.get("/api/movies/1/subtitle-files").json()) == 1


def test_offset_controls_shift_segments_and_persist(env):
    _, response = import_srt(env)
    file_id = response.json()["id"]

    # Increase delay by 250 ms.
    shifted = env.client.patch(f"/api/subtitle-files/{file_id}/offset", json={"deltaMs": 250}).json()
    assert shifted["offsetMs"] == 250
    assert (shifted["segments"][0]["startMs"], shifted["segments"][0]["endMs"]) == (1250, 2750)
    assert (shifted["segments"][0]["sourceStartMs"], shifted["segments"][0]["sourceEndMs"]) == (1000, 2500)

    # Decrease by 500 ms (net -250 ms) and clamp at zero.
    shifted = env.client.patch(f"/api/subtitle-files/{file_id}/offset", json={"deltaMs": -500}).json()
    assert shifted["offsetMs"] == -250
    assert (shifted["segments"][0]["startMs"], shifted["segments"][0]["endMs"]) == (750, 2250)
    assert (shifted["segments"][1]["startMs"], shifted["segments"][1]["endMs"]) == (2750, 3750)

    far = env.client.patch(f"/api/subtitle-files/{file_id}/offset", json={"offsetMs": -5000}).json()
    assert far["segments"][0]["startMs"] == 0
    assert far["segments"][0]["endMs"] == 0 + 1 or far["segments"][0]["endMs"] >= 1

    # Reset, then reject out-of-range and missing values.
    reset = env.client.patch(f"/api/subtitle-files/{file_id}/offset", json={"offsetMs": 0}).json()
    assert reset["offsetMs"] == 0
    assert reset["segments"][0]["startMs"] == 1000

    too_big = env.client.patch(f"/api/subtitle-files/{file_id}/offset", json={"offsetMs": 60_001})
    assert too_big.status_code == 422
    assert too_big.json()["detail"]["code"] == "INVALID_ARGUMENT"

    neither = env.client.patch(f"/api/subtitle-files/{file_id}/offset", json={})
    assert neither.status_code == 422

    # Saved in SQLite: the value survives a new read (as after an app restart).
    persisted = env.client.patch(f"/api/subtitle-files/{file_id}/offset", json={"offsetMs": 750}).json()
    assert persisted["offsetMs"] == 750
    conn = sqlite3.connect(env.db_path)
    stored = conn.execute("SELECT offset_ms FROM subtitle_files WHERE id = ?", (file_id,)).fetchone()[0]
    conn.close()
    assert stored == 750
    reopened = env.client.get(f"/api/subtitle-files/{file_id}").json()
    assert reopened["offsetMs"] == 750
    assert (reopened["segments"][0]["startMs"], reopened["segments"][0]["endMs"]) == (1750, 3250)


def test_reload_rereads_file_and_keeps_old_segments_on_error(env):
    path, response = import_srt(env)
    file_id = response.json()["id"]

    path.write_text("1\n00:00:01,000 --> 00:00:02,000\nReloaded line.\n", encoding="utf-8")
    reloaded = env.client.post(f"/api/subtitle-files/{file_id}/reload")
    assert reloaded.status_code == 200
    detail = reloaded.json()
    assert detail["segmentCount"] == 1
    assert detail["segments"][0]["text"] == "Reloaded line."

    # A broken file gives an error and keeps the last good segments.
    path.write_text("broken now", encoding="utf-8")
    failed = env.client.post(f"/api/subtitle-files/{file_id}/reload")
    assert failed.status_code == 422
    assert failed.json()["detail"]["code"] == "INVALID_SRT"
    kept = env.client.get(f"/api/subtitle-files/{file_id}").json()
    assert kept["segments"][0]["text"] == "Reloaded line."

    # A deleted file gives FILE_NOT_FOUND and keeps the record.
    path.unlink()
    missing = env.client.post(f"/api/subtitle-files/{file_id}/reload")
    assert missing.status_code == 404
    assert missing.json()["detail"]["code"] == "FILE_NOT_FOUND"
    kept = env.client.get(f"/api/subtitle-files/{file_id}").json()
    assert kept["fileExists"] is False
    assert kept["segmentCount"] == 1


def test_remove_file_deletes_record_and_segments_only(env):
    path, response = import_srt(env)
    file_id = response.json()["id"]

    deleted = env.client.delete(f"/api/subtitle-files/{file_id}")
    assert deleted.status_code == 204
    assert env.client.get(f"/api/subtitle-files/{file_id}").status_code == 404
    assert env.client.get("/api/movies/1/subtitle-files").json() == []
    # Original subtitle file stays on disk.
    assert path.is_file()

    conn = sqlite3.connect(env.db_path)
    remaining = conn.execute("SELECT COUNT(*) FROM subtitle_segments").fetchone()[0]
    conn.close()
    assert remaining == 0


def test_subtitle_files_are_deleted_when_movie_is_removed_from_library(env):
    _, response = import_srt(env)
    file_id = response.json()["id"]
    conn = sqlite3.connect(env.db_path)
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("DELETE FROM movies WHERE id = 1")
    conn.commit()
    files = conn.execute("SELECT COUNT(*) FROM subtitle_files").fetchone()[0]
    segments = conn.execute("SELECT COUNT(*) FROM subtitle_segments").fetchone()[0]
    conn.close()
    assert files == 0
    assert segments == 0
    assert file_id > 0


def test_unknown_file_returns_404(env):
    response = env.client.get("/api/subtitle-files/12345")
    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "SUBTITLE_FILE_NOT_FOUND"
    assert env.client.get("/api/movies/1/subtitle-files").status_code == 200
