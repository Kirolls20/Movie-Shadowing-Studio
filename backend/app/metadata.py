"""Movie metadata extraction and release-tag helpers for subtitle matching."""

from __future__ import annotations

import os
import re
from dataclasses import dataclass, field

RESOLUTION_TAGS = ("2160p", "1440p", "1080p", "720p", "576p", "480p", "4k", "uhd")
SOURCE_TAGS = (
    "bluray",
    "blu-ray",
    "bdrip",
    "brrip",
    "web-dl",
    "webdl",
    "webrip",
    "web",
    "hdtv",
    "dvdrip",
    "dvd",
    "remux",
    "hdrip",
    "cam",
    "telesync",
)
EDITION_TAGS = (
    "extended",
    "directors cut",
    "director's cut",
    "unrated",
    "theatrical",
    "imax",
    "remastered",
    "special edition",
    "ultimate edition",
    "final cut",
    "open matte",
)

_YEAR = re.compile(r"(?<![0-9])(19[0-9]{2}|20[0-9]{2})(?![0-9])")
_SXXEXX = re.compile(r"(?i)\bS(\d{1,2})[ ._-]?E(\d{1,3})\b")
_NXNN = re.compile(r"(?i)\b(\d{1,2})x(\d{1,2})\b")
_SEASON_EP = re.compile(r"(?i)\bseason[ ._-]?(\d{1,2})[ ._-]*episode[ ._-]?(\d{1,3})\b")
_IMDB = re.compile(r"(?i)\b(tt\d{6,10})\b")


def _parse_int(value: str | None) -> int | None:
    if value is None or str(value).strip() == "":
        return None
    try:
        return int(str(value).strip())
    except ValueError:
        return None


def normalize_title(text: str) -> str:
    cleaned = re.sub(r"[\W_]+", " ", (text or "").lower(), flags=re.UNICODE)
    return " ".join(cleaned.split())


def _clean_filename_title(text: str) -> str:
    cleaned = re.sub(r"[\[\(].*?[\]\)]", " ", text)
    cleaned = re.sub(r"[._]+", " ", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" -_")
    return cleaned.strip()


def extract_title_guess(file_path: str) -> str:
    name = os.path.splitext(os.path.basename(file_path or ""))[0]
    name = name.replace(".", " ")
    # Cut at SxxExx, year, or common quality tags.
    cut_positions = [len(name)]
    for pattern in (_SXXEXX, _NXNN, _SEASON_EP, _YEAR):
        match = pattern.search(name)
        if match:
            cut_positions.append(match.start())
    for tag in RESOLUTION_TAGS + SOURCE_TAGS:
        match = re.search(rf"(?i)(?<![a-z0-9]){re.escape(tag)}(?![a-z0-9])", name)
        if match:
            cut_positions.append(match.start())
    title = name[: min(cut_positions)]
    title = _clean_filename_title(title)
    return title or _clean_filename_title(name)


def extract_release_tags(*texts: str | None) -> dict[str, list[str]]:
    """Finds resolution, source and edition tags in movie/subtitle names."""
    joined = " ".join(t or "" for t in texts).lower()
    joined = joined.replace("_", " ").replace(".", " ").replace("-", " ")

    def find(tags: tuple[str, ...]) -> list[str]:
        found: list[str] = []
        for tag in tags:
            plain = tag.replace("-", " ").replace("'", "")
            if re.search(rf"(?<![a-z0-9]){re.escape(plain)}(?![a-z0-9])", joined):
                canonical = tag.replace("-", " ").replace("'", "").strip()
                if canonical not in found:
                    found.append(canonical)
        return found

    resolutions = find(RESOLUTION_TAGS)
    sources = find(SOURCE_TAGS)
    editions = find(EDITION_TAGS)
    # "blu ray" / "web dl" already covered by plain conversion above.
    if "web" in sources and "web dl" in sources:
        sources.remove("web")
    if "bluray" in sources and "blu ray" in sources:
        sources.remove("bluray")
    if "4k" in resolutions and "2160p" in resolutions:
        resolutions.remove("4k")
    if "uhd" in resolutions and "2160p" in resolutions:
        resolutions.remove("uhd")
    return {"resolution": resolutions, "source": sources, "edition": editions}


def opensubtitles_hash(file_path: str) -> str | None:
    """Computes the OpenSubtitles movie hash (first + last 64 KiB + file size)."""
    try:
        size = os.path.getsize(file_path)
        if size < 131072:
            return None
        chunk_size = 65536
        total = size
        with open(file_path, "rb") as handle:
            for _ in range(chunk_size // 8):
                chunk = handle.read(8)
                if len(chunk) < 8:
                    return None
                total = (total + int.from_bytes(chunk, "little")) & 0xFFFFFFFFFFFFFFFF
            handle.seek(max(0, size - chunk_size))
            for _ in range(chunk_size // 8):
                chunk = handle.read(8)
                if len(chunk) < 8:
                    return None
                total = (total + int.from_bytes(chunk, "little")) & 0xFFFFFFFFFFFFFFFF
        return f"{total:016x}"
    except OSError:
        return None


@dataclass
class MovieMetadata:
    movie_id: int
    title: str
    file_path: str
    file_name: str
    duration_ms: int | None
    media_type: str = "movie"
    year: int | None = None
    season: int | None = None
    episode: int | None = None
    episode_title: str | None = None
    imdb_id: str | None = None
    edition_tags: list[str] = field(default_factory=list)
    release_tags: dict[str, list[str]] = field(default_factory=dict)
    suggested_title: str = ""
    moviehash: str | None = None

    def to_dict(self) -> dict:
        return {
            "movieId": self.movie_id,
            "title": self.title,
            "filePath": self.file_path,
            "fileName": self.file_name,
            "durationMs": self.duration_ms,
            "mediaType": self.media_type,
            "year": self.year,
            "season": self.season,
            "episode": self.episode,
            "episodeTitle": self.episode_title,
            "imdbId": self.imdb_id,
            "editionTags": self.edition_tags,
            "releaseTags": self.release_tags,
            "suggestedTitle": self.suggested_title,
            "moviehash": self.moviehash,
        }


def build_metadata(
    movie_id: int,
    title: str,
    file_path: str,
    duration_ms: int | None,
    *,
    stored_metadata: dict | None = None,
) -> MovieMetadata:
    file_name = os.path.basename(file_path or "")
    stem = os.path.splitext(file_name)[0]
    year: int | None = None
    season: int | None = None
    episode: int | None = None
    episode_title: str | None = None
    imdb_id: str | None = None
    media_type = "movie"

    stored = stored_metadata or {}
    if stored.get("imdbId"):
        imdb_id = str(stored.get("imdbId"))
    if stored.get("year"):
        year = _parse_int(str(stored.get("year")))
    if stored.get("season") is not None and stored.get("episode") is not None:
        season = _parse_int(str(stored.get("season")))
        episode = _parse_int(str(stored.get("episode")))
        episode_title = stored.get("episodeTitle") or None
        media_type = "episode"

    # Year from the file name, preferring the text right before quality tags.
    year_matches = list(_YEAR.finditer(stem))
    if year is None and year_matches:
        year = int(year_matches[-1].group(1))
        if year > 2050:
            year = None
    imdb_match = _IMDB.search(stem)
    if imdb_id is None and imdb_match:
        imdb_id = imdb_match.group(1).lower()

    if season is None or episode is None:
        for pattern in (_SXXEXX, _NXNN, _SEASON_EP):
            match = pattern.search(stem)
            if match:
                season = int(match.group(1))
                episode = int(match.group(2))
                media_type = "episode"
                rest = stem[match.end() :]
                cleaned_rest = extract_title_guess(rest + ".mkv")
                episode_title = cleaned_rest[:120] or None
                break

    tags = extract_release_tags(file_name)
    db_title = (title or "").strip()
    guessed = extract_title_guess(file_path)
    # Library titles are often the raw file name (for example
    # "Inception.2010.720p.x264"). Use the cleaned file-name guess in that case.
    looks_like_file_name = (
        "." in db_title
        or "_" in db_title
        or bool(re.search(r"(?i)(?:2160p|1080p|720p|bluray|web-dl|webrip|x264|x265)", db_title))
    )
    suggested = guessed if (guessed and (not db_title or looks_like_file_name)) else (db_title or guessed or stem)

    return MovieMetadata(
        movie_id=movie_id,
        title=db_title or suggested,
        file_path=file_path,
        file_name=file_name,
        duration_ms=duration_ms,
        media_type=media_type,
        year=year,
        season=season,
        episode=episode,
        episode_title=episode_title,
        imdb_id=imdb_id,
        edition_tags=tags.get("edition", []),
        release_tags=tags,
        suggested_title=suggested,
        moviehash=opensubtitles_hash(file_path) if file_path and os.path.isfile(file_path) else None,
    )


def metadata_from_db(conn, movie_id: int) -> MovieMetadata:
    row = conn.execute(
        "SELECT id, title, file_path, duration_ms FROM movies WHERE id = ?", (movie_id,)
    ).fetchone()
    if row is None:
        from .errors import ApiError

        raise ApiError(404, "MOVIE_NOT_FOUND", f"Movie {movie_id} is not in the library.")
    stored_metadata = None
    try:
        meta_rows = conn.execute(
            "SELECT metadata_json FROM subtitle_files WHERE movie_id = ? AND metadata_json IS NOT NULL "
            "ORDER BY updated_at DESC LIMIT 1",
            (movie_id,),
        ).fetchone()
        if meta_rows and meta_rows[0]:
            import json

            stored_metadata = json.loads(meta_rows[0])
    except Exception:
        stored_metadata = None
    return build_metadata(
        int(row["id"]),
        str(row["title"]),
        str(row["file_path"]),
        int(row["duration_ms"]) if row["duration_ms"] is not None else None,
        stored_metadata=stored_metadata if isinstance(stored_metadata, dict) else None,
    )
