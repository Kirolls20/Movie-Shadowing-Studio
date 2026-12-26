"""Subtitle search service: metadata, provider call, ranking and search cache."""

from __future__ import annotations

import threading
import time
import uuid

from . import repository
from .errors import ApiError
from .languages import language_name, languages
from .matching import DISCLAIMER, MatchContext, rank_results, sort_results
from .metadata import metadata_from_db, extract_release_tags
from .models import SearchRequest
from .providers import ProviderError, ProviderSearchParams, get_provider
from .providers.base import SubtitleResult

SEARCH_TTL_SECONDS = 30 * 60
MAX_CACHE_ENTRIES = 40


def _provider_error_to_api(error: ProviderError) -> ApiError:
    return ApiError(error.status_code, error.code, error.message)


class SubtitleSearchService:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._searches: dict[str, dict] = {}

    def _cleanup(self, now: float) -> None:
        expired = [key for key, entry in self._searches.items() if entry["expiresAt"] <= now]
        for key in expired:
            self._searches.pop(key, None)
        while len(self._searches) > MAX_CACHE_ENTRIES:
            oldest = min(self._searches, key=lambda key: self._searches[key]["createdAt"])
            self._searches.pop(oldest, None)

    def _require_language(self, code: str) -> str:
        cleaned = (code or "").strip()
        if not cleaned:
            raise ApiError(422, "INVALID_LANGUAGE", "Choose a subtitle language before searching.")
        known = {str(item["code"]).lower() for item in languages()}
        if cleaned.lower() not in known:
            raise ApiError(422, "INVALID_LANGUAGE", f"Language '{cleaned}' is not supported by the search.")
        return cleaned

    def search(self, db_path: str, request: SearchRequest) -> dict:
        language = self._require_language(request.language)
        provider = get_provider(request.provider)
        provider_name = provider.name

        # Movie metadata from SQLite + file-name parsing, with user overrides.
        from contextlib import closing

        with closing(repository._connect(db_path)) as conn:
            base = metadata_from_db(conn, request.movieId)

        title = (request.title or "").strip() or base.suggested_title or base.title
        if not title:
            raise ApiError(422, "MISSING_TITLE", "Enter a movie or series title before searching.")
        year = request.year if request.year is not None else base.year
        imdb_id = (request.imdbId or "").strip() or base.imdb_id
        media_type = request.mediaType or base.media_type
        season = request.season if request.season is not None else base.season
        episode = request.episode if request.episode is not None else base.episode
        duration_ms = request.durationMs if request.durationMs else base.duration_ms
        if media_type != "episode":
            season = None
            episode = None
        edition_text = (request.edition or "").strip()
        release_tags = extract_release_tags(base.file_name, edition_text)
        if edition_text and not release_tags.get("edition"):
            release_tags["edition"] = [edition_text.lower()]

        context = MatchContext(
            language=language,
            title=title,
            year=year,
            imdb_id=imdb_id,
            media_type=media_type,
            season=season,
            episode=episode,
            duration_ms=duration_ms,
            release_tags=release_tags,
            moviehash=base.moviehash,
            prefer_hearing_impaired=request.preferHearingImpaired,
        )
        params = ProviderSearchParams(
            query=title,
            language=language,
            year=year,
            imdb_id=imdb_id,
            media_type=media_type,
            season=season if media_type == "episode" else None,
            episode=episode if media_type == "episode" else None,
            page=max(1, request.page),
            duration_ms=duration_ms,
            moviehash=base.moviehash,
        )

        try:
            raw_results, total_count, total_pages = provider.search(params)
        except ProviderError as error:
            raise _provider_error_to_api(error) from error

        ranked = rank_results(context, raw_results)
        for item in ranked:
            item["languageName"] = language_name(str(item.get("language") or language))
        ranked = sort_results(ranked, request.sortBy)

        search_id = uuid.uuid4().hex
        now = time.time()
        query_info = {
            "title": title,
            "year": year,
            "imdbId": imdb_id,
            "mediaType": media_type,
            "season": season,
            "episode": episode,
            "durationMs": duration_ms,
            "language": language,
            "provider": provider_name,
        }
        response = {
            "searchId": search_id,
            "provider": provider_name,
            "language": language,
            "languageName": language_name(language),
            "query": query_info,
            "results": ranked,
            "totalCount": total_count,
            "page": max(1, request.page),
            "totalPages": total_pages,
            "disclaimer": DISCLAIMER,
            "generatedAt": repository.utc_now(),
        }
        with self._lock:
            self._cleanup(now)
            self._searches[search_id] = {
                "createdAt": now,
                "expiresAt": now + SEARCH_TTL_SECONDS,
                "movieId": request.movieId,
                "provider": provider_name,
                "language": language,
                "results": {item["id"]: item for item in ranked},
                "resultList": ranked,
                "query": query_info,
                "response": response,
            }
        return response

    def get(self, search_id: str) -> dict:
        now = time.time()
        with self._lock:
            self._cleanup(now)
            entry = self._searches.get(search_id)
            if entry is None:
                raise ApiError(
                    404,
                    "SEARCH_NOT_FOUND",
                    "This search has expired or the backend restarted. Run the search again.",
                )
            return entry["response"]

    def get_entry(self, search_id: str, result_id: str) -> dict:
        now = time.time()
        with self._lock:
            self._cleanup(now)
            entry = self._searches.get(search_id)
            if entry is None:
                raise ApiError(
                    404,
                    "SEARCH_NOT_FOUND",
                    "This search has expired or the backend restarted. Run the search again.",
                )
            result = entry["results"].get(result_id)
            if result is None:
                raise ApiError(404, "RESULT_NOT_FOUND", "That search result is not part of this search.")
            return {
                "movieId": entry["movieId"],
                "provider": entry["provider"],
                "language": entry["language"],
                "result": result,
            }


search_service = SubtitleSearchService()
