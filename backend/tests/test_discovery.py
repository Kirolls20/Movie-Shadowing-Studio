"""Tests for subtitle discovery: languages, metadata, matching, safe downloads,
selection/history, preferences and credential storage."""

from __future__ import annotations

import io
import sqlite3
import zipfile

import pytest

from app import downloads as downloads_module
from app import search as search_module
from app.errors import ApiError
from app.metadata import build_metadata, extract_release_tags, opensubtitles_hash
from app.matching import LABEL_EXCELLENT, LABEL_GOOD, LABEL_POSSIBLE, MatchContext, rank_results
from app.providers.base import DownloadInstruction, ProviderError, ProviderSearchParams, SubtitleResult
from app.storage import prepare_downloaded_bytes

SIMPLE_SRT = """1
00:00:01,000 --> 00:00:02,500
Hello there.

2
00:00:03,000 --> 00:00:04,000
Second line.
"""


class FakeProvider:
    name = "fake"
    display_name = "Fake provider"

    def __init__(self) -> None:
        self.download_calls = 0
        self.results: list[SubtitleResult] = []
        self.download_bytes = SIMPLE_SRT.encode("utf-8")

    def status(self) -> dict:
        return {
            "provider": self.name,
            "displayName": self.display_name,
            "configured": True,
            "hasAccount": True,
            "apiKeySet": True,
            "username": "tester",
            "requirements": "none",
            "signupUrl": "https://example.invalid",
        }

    def search(self, params: ProviderSearchParams):
        return list(self.results), len(self.results), 1

    def download_link(self, external_id: str, file_id: int, sub_format=None):
        self.download_calls += 1
        return DownloadInstruction(
            url="https://downloads.example.invalid/sub.srt",
            file_name="Sample.Movie.2020.en.srt",
            remaining=9,
            reset_time="2026-12-27T00:00:00Z",
        )

    def invalidate_auth(self) -> None:
        pass


@pytest.fixture
def fake_provider(monkeypatch):
    provider = FakeProvider()
    monkeypatch.setattr(search_module, "get_provider", lambda name=None: provider)
    monkeypatch.setattr(downloads_module, "get_provider", lambda name=None: provider)
    monkeypatch.setattr(downloads_module, "_fetch_download_bytes", lambda url: provider.download_bytes)
    return provider


def _set_movie(env, *, title="Sample Movie", path="Sample.Movie.2020.tt1234567.1080p.BluRay.x264.mkv", duration=6_000_000):
    conn = sqlite3.connect(env.db_path)
    conn.execute(
        "UPDATE movies SET title = ?, file_path = ?, duration_ms = ? WHERE id = 1",
        (title, str(env.tmp_path / path), duration),
    )
    conn.commit()
    conn.close()


def _result(**overrides) -> SubtitleResult:
    base = dict(
        provider="fake",
        external_id="1001",
        file_id=501,
        language="en",
        release_name="Sample.Movie.2020.1080p.BluRay.x264-GROUP",
        file_name="Sample.Movie.2020.1080p.BluRay.en.srt",
        format="srt",
        hearing_impaired=False,
        machine_translated=False,
        download_count=1200,
        rating=None,
        feature_title="Sample Movie",
        year=2020,
        imdb_id="tt1234567",
        season=None,
        episode=None,
        episode_title=None,
        duration_ms=None,
        moviehash_match=False,
    )
    base.update(overrides)
    return SubtitleResult(**base)


# ---------------------------------------------------------------------------
# Languages and metadata
# ---------------------------------------------------------------------------


def test_languages_have_common_first_and_native_names(env):
    response = env.client.get("/api/subtitles/languages")
    assert response.status_code == 200
    items = response.json()
    assert items[0]["code"] == "en"
    assert items[0]["nativeName"] == "English"
    assert items[0]["common"] is True
    assert any(item["code"] == "es" and item["nativeName"] == "Español" for item in items)
    common_count = sum(1 for item in items if item["common"])
    assert all(item["common"] for item in items[:common_count])


def test_metadata_extracts_year_episode_edition_and_hash(env):
    meta = build_metadata(
        1,
        "Show",
        str(env.tmp_path / "Show.S02E03.The.Wait.2021.Extended.1080p.WEB-DL.mkv"),
        2_700_000,
    )
    assert meta.media_type == "episode"
    assert (meta.season, meta.episode) == (2, 3)
    assert meta.episode_title == "The Wait"
    assert meta.year == 2021
    assert "extended" in meta.edition_tags
    assert meta.release_tags["resolution"] == ["1080p"]
    assert "web dl" in meta.release_tags["source"] or "web-dl" in meta.release_tags["source"]

    movie = build_metadata(1, "Sample Movie", str(env.tmp_path / "Sample.Movie.2020.tt1234567.mkv"), 1000)
    assert movie.year == 2020
    assert movie.imdb_id == "tt1234567"
    assert movie.media_type == "movie"

    # Metadata endpoint returns parsed values from the library record.
    _set_movie(env)
    response = env.client.get("/api/movies/1/metadata")
    assert response.status_code == 200
    data = response.json()
    assert data["year"] == 2020
    assert data["durationMs"] == 6_000_000
    assert data["releaseTags"]["resolution"] == ["1080p"]


def test_opensubtitles_hash_is_stable_for_real_file(tmp_path):
    path = tmp_path / "video.bin"
    path.write_bytes(bytes(range(256)) * 1024)
    first = opensubtitles_hash(str(path))
    second = opensubtitles_hash(str(path))
    assert first is not None and len(first) == 16
    assert first == second
    # Small files have no OpenSubtitles hash.
    small = tmp_path / "small.bin"
    small.write_bytes(b"tiny")
    assert opensubtitles_hash(str(small)) is None


# ---------------------------------------------------------------------------
# Matching and ranking
# ---------------------------------------------------------------------------


def test_identifier_and_release_outweigh_popularity():
    context = MatchContext(
        language="en",
        title="Sample Movie",
        year=2020,
        imdb_id="tt1234567",
        media_type="movie",
        duration_ms=6_000_000,
        release_tags=extract_release_tags("Sample.Movie.2020.1080p.BluRay.x264.mkv"),
    )
    exact = _result(external_id="exact", download_count=5, release_name="Sample.Movie.2020.1080p.BluRay.x264")
    popular_wrong = _result(
        external_id="wrong",
        download_count=900_000,
        imdb_id="tt9999999",
        year=2015,
        release_name="Other.Movie.2015.720p.WEBRip",
        feature_title="Other Movie",
    )
    ranked = rank_results(context, [popular_wrong, exact])
    assert ranked[0]["externalId"] == "exact"
    assert ranked[0]["match"]["label"] == LABEL_EXCELLENT
    assert ranked[0]["match"]["recommended"] is True
    assert any("IMDb ID matches" in reason for reason in ranked[0]["match"]["reasons"])
    assert any("Resolution matches" in reason for reason in ranked[0]["match"]["reasons"])
    assert ranked[1]["match"]["label"] != LABEL_EXCELLENT
    assert ranked[1]["match"]["recommended"] is False
    assert any("differs" in warning for warning in ranked[1]["match"]["warnings"])


def test_title_year_duration_gives_good_match_and_title_only_is_possible():
    context = MatchContext(
        language="en",
        title="Sample Movie",
        year=2020,
        duration_ms=6_000_000,
        release_tags={},
    )
    good = _result(duration_ms=6_050_000, imdb_id=None)
    ranked = rank_results(context, [good])
    assert ranked[0]["match"]["label"] in (LABEL_EXCELLENT, LABEL_GOOD)
    assert any("Release year matches" in r for r in ranked[0]["match"]["reasons"])
    assert any("duration" in r.lower() for r in ranked[0]["match"]["reasons"])

    weak_context = MatchContext(language="en", title="Sample Movie")
    weak = _result(imdb_id=None, year=None, download_count=1, release_name="Sample.Movie.en")
    ranked_weak = rank_results(weak_context, [weak])
    assert ranked_weak[0]["match"]["label"] in (LABEL_POSSIBLE, LABEL_GOOD)
    assert ranked_weak[0]["match"]["recommended"] is False  # never silently recommend uncertain


def test_episode_match_and_mismatch_are_explained():
    context = MatchContext(
        language="en",
        title="Show",
        year=2021,
        media_type="episode",
        season=2,
        episode=3,
    )
    right = _result(
        external_id="right",
        feature_title="Show",
        year=2021,
        season=2,
        episode=3,
        imdb_id=None,
        release_name="Show.S02E03.1080p.WEB-DL",
    )
    wrong = _result(
        external_id="wrong",
        feature_title="Show",
        year=2021,
        season=2,
        episode=4,
        imdb_id=None,
        release_name="Show.S02E04.1080p.WEB-DL",
    )
    ranked = rank_results(context, [wrong, right])
    by_id = {item["externalId"]: item for item in ranked}
    assert any("Season 2 episode 3 matches" in r for r in by_id["right"]["match"]["reasons"])
    assert any("Different episode" in w for w in by_id["wrong"]["match"]["warnings"])
    assert ranked[0]["externalId"] == "right"


# ---------------------------------------------------------------------------
# Safe download and storage
# ---------------------------------------------------------------------------


def test_archive_path_traversal_and_bad_srt_are_rejected():
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("../evil.srt", SIMPLE_SRT)
    with pytest.raises(ApiError) as caught:
        prepare_downloaded_bytes(buffer.getvalue(), "sub.zip", "en")
    assert caught.value.code == "UNSAFE_ARCHIVE"

    with pytest.raises(ApiError) as caught:
        prepare_downloaded_bytes(b"not a subtitle at all", "broken.srt", "en")
    assert caught.value.code == "INVALID_SUBTITLE"

    with pytest.raises(ApiError) as caught:
        prepare_downloaded_bytes(b"binary\x00\x01\x02", "movie.rar", "en")
    assert caught.value.code == "UNSUPPORTED_ARCHIVE"


def test_zip_and_cp1252_downloads_are_normalized_to_utf8():
    utf_text = "1\n00:00:01,000 --> 00:00:02,000\nCafé — “hello”\n"
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("nested/english.srt", utf_text)
    prepared = prepare_downloaded_bytes(buffer.getvalue(), "sub.zip", "en")
    assert prepared.format == "srt"
    assert prepared.filename == "english.srt"
    assert prepared.data.decode("utf-8") == utf_text.replace("\r\n", "\n")
    assert len(prepared.cues or []) == 1

    cp1252 = "1\n00:00:01,000 --> 00:00:02,000\nCafé naïve\n".encode("cp1252")
    prepared = prepare_downloaded_bytes(cp1252, "Movie.en.srt", "en")
    assert "Café naïve" in prepared.data.decode("utf-8")


def test_announced_bad_encoding_falls_back_to_cp1252_end_to_end(env, fake_provider):
    _set_movie(env)
    fake_provider.results = [_result()]
    fake_provider.download_bytes = "1\n00:00:01,000 --> 00:00:02,000\nCafé naïve\n".encode("cp1252")
    searched = env.client.post(
        "/api/subtitles/search",
        json={"movieId": 1, "language": "en"},
    )
    assert searched.status_code == 200, searched.text
    search_id = searched.json()["searchId"]
    downloaded = env.client.post(
        "/api/subtitles/download",
        json={"searchId": search_id, "resultId": "fake:1001"},
    )
    assert downloaded.status_code == 200, downloaded.text
    detail = downloaded.json()["file"]
    assert detail["segments"][0]["text"] == "Café naïve"
    assert detail["source"] == "downloaded"


# ---------------------------------------------------------------------------
# Search, download, selection, history, preferences, credentials
# ---------------------------------------------------------------------------


def test_search_requests_language_before_search(env, fake_provider):
    _set_movie(env)
    missing = env.client.post("/api/subtitles/search", json={"movieId": 1, "language": ""})
    assert missing.status_code == 422
    assert missing.json()["detail"]["code"] == "INVALID_LANGUAGE"
    unknown = env.client.post("/api/subtitles/search", json={"movieId": 1, "language": "xx"})
    assert unknown.status_code == 422


def test_search_returns_ranked_results_with_reasons(env, fake_provider):
    _set_movie(env)
    fake_provider.results = [
        _result(external_id="a", download_count=10, imdb_id="tt1234567", release_name="Sample.Movie.2020.1080p.BluRay.x264"),
        _result(
            external_id="b",
            download_count=5000,
            imdb_id=None,
            year=2019,
            release_name="Sample.Movie.2019.720p.WEBRip",
            machine_translated=True,
            hearing_impaired=True,
        ),
    ]
    response = env.client.post(
        "/api/subtitles/search",
        json={"movieId": 1, "language": "en", "sortBy": "best"},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["provider"] == "fake"
    assert body["languageName"] == "English"
    assert len(body["results"]) == 2
    first = body["results"][0]
    assert first["externalId"] == "a"
    assert first["languageName"] == "English"
    assert first["match"]["label"] == LABEL_EXCELLENT
    assert first["match"]["reasons"]
    assert "guarantee" in body["disclaimer"].lower()

    # Cached search can be read back by id.
    fetched = env.client.get(f"/api/subtitles/search/{body['searchId']}")
    assert fetched.status_code == 200
    assert fetched.json()["searchId"] == body["searchId"]

    # Sorting by downloads moves the popular result up.
    downloads_sorted = env.client.post(
        "/api/subtitles/search",
        json={"movieId": 1, "language": "en", "sortBy": "downloads"},
    ).json()
    assert downloads_sorted["results"][0]["externalId"] == "b"


def test_download_saves_validated_file_does_not_replace_selected_and_is_deduplicated(env, fake_provider):
    _set_movie(env)
    fake_provider.results = [_result()]
    body = env.client.post("/api/subtitles/search", json={"movieId": 1, "language": "en"}).json()
    search_id = body["searchId"]

    downloaded = env.client.post(
        "/api/subtitles/download", json={"searchId": search_id, "resultId": "fake:1001"}
    )
    assert downloaded.status_code == 200, downloaded.text
    payload = downloaded.json()
    detail = payload["file"]
    assert detail["source"] == "downloaded"
    assert detail["provider"] == "fake"
    assert detail["releaseName"].startswith("Sample.Movie.2020")
    assert detail["segmentCount"] == 2
    assert detail["selected"] is False
    assert payload["alreadyDownloaded"] is False
    assert payload["playback"]["offsetMs"] == 0
    assert payload["playback"]["segmentsAvailable"] is True
    assert detail["fileExists"] is True

    managed = env.tmp_path / "data" / "subtitles" / "movie-1"
    assert any(path.suffix == ".srt" for path in managed.iterdir())
    assert fake_provider.download_calls == 1

    # Downloading the same result again reuses the file and does not call the provider.
    again = env.client.post(
        "/api/subtitles/download", json={"searchId": search_id, "resultId": "fake:1001"}
    )
    assert again.status_code == 200
    assert again.json()["alreadyDownloaded"] is True
    assert again.json()["file"]["id"] == detail["id"]
    assert fake_provider.download_calls == 1
    assert len(list(managed.iterdir())) == 1

    # Select it, then check persistence in SQLite (as after restart).
    file_id = detail["id"]
    selected = env.client.post(
        "/api/movies/1/subtitles/select", json={"fileId": file_id}
    )
    assert selected.status_code == 200
    assert selected.json()["selected"] is True
    listed = env.client.get("/api/movies/1/subtitles").json()
    assert listed[0]["selected"] is True

    # Offset persists with the selected downloaded subtitle.
    patched = env.client.patch(f"/api/subtitles/{file_id}/offset", json={"offsetMs": 500})
    assert patched.status_code == 200
    assert patched.json()["segments"][0]["startMs"] == 1500

    conn = sqlite3.connect(env.db_path)
    row = conn.execute(
        "SELECT selected, offset_ms FROM subtitle_files WHERE id = ?", (file_id,)
    ).fetchone()
    conn.close()
    assert row == (1, 500)


def test_failed_download_keeps_previous_selection_and_records_error(env, fake_provider, monkeypatch):
    _set_movie(env)
    fake_provider.results = [_result()]
    search_id = env.client.post("/api/subtitles/search", json={"movieId": 1, "language": "en"}).json()["searchId"]
    first = env.client.post("/api/subtitles/download", json={"searchId": search_id, "resultId": "fake:1001"}).json()
    env.client.post("/api/movies/1/subtitles/select", json={"fileId": first["file"]["id"]})

    def fail(url):
        raise ApiError(503, "DOWNLOAD_INTERRUPTED", "The subtitle download was interrupted.")

    monkeypatch.setattr(downloads_module, "_fetch_download_bytes", fail)
    fake_provider.results = [_result(external_id="1002", file_id=502, release_name="Other.Release")]
    search_id2 = env.client.post("/api/subtitles/search", json={"movieId": 1, "language": "en"}).json()["searchId"]
    failed = env.client.post("/api/subtitles/download", json={"searchId": search_id2, "resultId": "fake:1002"})
    assert failed.status_code == 503
    assert failed.json()["detail"]["code"] == "DOWNLOAD_INTERRUPTED"

    listed = env.client.get("/api/movies/1/subtitles").json()
    assert len(listed) == 1
    assert listed[0]["id"] == first["file"]["id"]
    assert listed[0]["selected"] is True
    conn = sqlite3.connect(env.db_path)
    errors = conn.execute("SELECT error FROM subtitle_downloads WHERE status = 'failed'").fetchall()
    conn.close()
    assert errors and "interrupted" in errors[0][0]


def test_corrupted_download_is_rejected_without_creating_record(env, fake_provider):
    _set_movie(env)
    fake_provider.results = [_result()]
    fake_provider.download_bytes = b"this is not srt"
    search_id = env.client.post("/api/subtitles/search", json={"movieId": 1, "language": "en"}).json()["searchId"]
    response = env.client.post("/api/subtitles/download", json={"searchId": search_id, "resultId": "fake:1001"})
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "INVALID_SUBTITLE"
    assert env.client.get("/api/movies/1/subtitles").json() == []


def test_redownload_restores_missing_managed_file(env, fake_provider):
    _set_movie(env)
    fake_provider.results = [_result()]
    search_id = env.client.post("/api/subtitles/search", json={"movieId": 1, "language": "en"}).json()["searchId"]
    detail = env.client.post(
        "/api/subtitles/download", json={"searchId": search_id, "resultId": "fake:1001"}
    ).json()["file"]
    path = env.tmp_path / "data" / "subtitles" / "movie-1"
    for file in path.iterdir():
        file.unlink()
    assert env.client.get(f"/api/subtitle-files/{detail['id']}").json()["fileExists"] is False

    restored = env.client.post("/api/movies/1/subtitles/redownload", json={"fileId": detail["id"]})
    assert restored.status_code == 200, restored.text
    assert restored.json()["file"]["fileExists"] is True
    assert restored.json()["file"]["segmentCount"] == 2


def test_remove_managed_download_deletes_disk_file_but_keeps_user_files(env, fake_provider):
    _set_movie(env)
    fake_provider.results = [_result()]
    search_id = env.client.post("/api/subtitles/search", json={"movieId": 1, "language": "en"}).json()["searchId"]
    detail = env.client.post(
        "/api/subtitles/download", json={"searchId": search_id, "resultId": "fake:1001"}
    ).json()["file"]
    managed_path = detail["filePath"]
    response = env.client.delete(f"/api/subtitles/{detail['id']}")
    assert response.status_code == 204
    assert not __import__("os").path.exists(managed_path)
    assert env.client.get("/api/movies/1/subtitles").json() == []

    # Imported user file: record removed, file stays.
    user_path = env.write_srt("User.en.srt", SIMPLE_SRT)
    imported = env.client.post("/api/movies/1/subtitle-files", json={"path": str(user_path)}).json()
    assert env.client.delete(f"/api/subtitles/{imported['id']}").status_code == 204
    assert user_path.is_file()


def test_preferences_remember_search_language(env):
    initial = env.client.get("/api/subtitles/preferences").json()
    assert initial["searchLanguage"] == "en"
    updated = env.client.put(
        "/api/subtitles/preferences",
        json={"searchLanguage": "es", "preferHearingImpaired": True},
    )
    assert updated.status_code == 200
    assert updated.json()["searchLanguage"] == "es"
    assert updated.json()["preferHearingImpaired"] is True
    assert env.client.get("/api/subtitles/preferences").json()["searchLanguage"] == "es"
    bad = env.client.put("/api/subtitles/preferences", json={"searchLanguage": "nope"})
    assert bad.status_code == 422


def test_credentials_are_stored_outside_responses_and_encrypted(env):
    setup = env.client.get("/api/subtitles/setup").json()
    assert setup["defaultProvider"] == "opensubtitles"
    provider = setup["providers"][0]
    assert provider["configured"] is False

    saved = env.client.put(
        "/api/subtitles/setup/credentials",
        json={
            "opensubtitlesApiKey": "secret-api-key-value",
            "opensubtitlesUsername": "user1",
            "opensubtitlesPassword": "secret-password-value",
        },
    )
    assert saved.status_code == 200
    status = saved.json()["providers"][0]
    assert status["configured"] is True
    assert status["hasAccount"] is True
    assert status["username"] == "user1"
    assert "secret" not in saved.text

    cred_file = env.tmp_path / "credentials.bin"
    assert cred_file.is_file()
    raw = cred_file.read_bytes()
    assert b"secret-api-key-value" not in raw
    assert b"secret-password-value" not in raw

    cleared = env.client.delete("/api/subtitles/setup/credentials").json()
    assert cleared["providers"][0]["configured"] is False


def test_unconfigured_provider_gives_clear_error(env, monkeypatch):
    _set_movie(env)
    # Use the real provider with no credentials.
    monkeypatch.setattr(search_module, "get_provider", lambda name=None: search_module.get_provider.__wrapped__(name) if hasattr(search_module.get_provider, "__wrapped__") else _real_provider())
    response = env.client.post("/api/subtitles/search", json={"movieId": 1, "language": "en"})
    assert response.status_code == 412
    assert response.json()["detail"]["code"] == "PROVIDER_NOT_CONFIGURED"


def _real_provider():
    from app.providers.opensubtitles import OpenSubtitlesProvider

    return OpenSubtitlesProvider()


def test_clear_selected_subtitle_keeps_files_but_clears_flag(env):
    _set_movie(env)
    user_path = env.write_srt("Clear.en.srt", SIMPLE_SRT)
    imported = env.client.post("/api/movies/1/subtitle-files", json={"path": str(user_path)}).json()
    # Importing the first file selects it.
    assert imported["selected"] is True
    assert env.client.get("/api/movies/1/subtitles").json()[0]["selected"] is True

    cleared = env.client.delete("/api/movies/1/subtitles/select")
    assert cleared.status_code == 204
    listed = env.client.get("/api/movies/1/subtitles").json()
    assert len(listed) == 1
    assert listed[0]["id"] == imported["id"]
    assert listed[0]["selected"] is False
    # The user's subtitle file itself is never touched or deleted.
    assert user_path.is_file()

    # Selecting again still works, and clearing is idempotent.
    assert env.client.post("/api/movies/1/subtitles/select", json={"fileId": imported["id"]}).json()["selected"] is True
    assert env.client.delete("/api/movies/1/subtitles/select").status_code == 204
    assert env.client.delete("/api/movies/1/subtitles/select").status_code == 204

    # Unknown movie is reported as not found.
    missing = env.client.delete("/api/movies/99999/subtitles/select")
    assert missing.status_code == 404
