"""OpenSubtitles official REST API provider.

API documentation: https://opensubtitles.stoplight.io/docs/opensubtitles-api
Authentication:
  - `Api-Key` header (consumer key from https://www.opensubtitles.com/en/consumers)
    is required for every request.
  - `User-Agent` header must name the app and version.
  - `Authorization: Bearer <token>` from POST /login is used for downloads when a
    username and password are configured (free accounts have a small daily quota;
    API keys on paid plans can download without login).

Credentials come from the encrypted backend credential store and never reach the
frontend. Tokens live only in this process's memory.
"""

from __future__ import annotations

import json
import os
import threading
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

from ..credentials import load_credentials
from .base import (
    DownloadInstruction,
    ProviderError,
    ProviderSearchParams,
    SubtitleProvider,
    SubtitleResult,
)

APP_USER_AGENT = "Movie Shadowing Studio v0.3.0"
DEFAULT_BASE_URL = "https://api.opensubtitles.com/api/v1"
REQUEST_TIMEOUT = 20


def _base_url() -> str:
    return os.environ.get("MSS_OPENSUBTITLES_BASE_URL", DEFAULT_BASE_URL).rstrip("/")


def _int_or_none(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, str):
        try:
            return int(value.strip())
        except ValueError:
            return None
    return None


def _float_or_none(value: Any) -> float | None:
    if isinstance(value, bool) or value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def _extension_of(name: str) -> str:
    base = (name or "").replace("\\", "/").rsplit("/", 1)[-1]
    if "." in base:
        ext = base.rsplit(".", 1)[-1].lower()
        if ext in {"srt", "ass", "ssa", "vtt", "sub"}:
            return ext
    return "srt"


class OpenSubtitlesProvider(SubtitleProvider):
    name = "opensubtitles"
    display_name = "OpenSubtitles"

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._token: str | None = None
        self._token_base_url: str | None = None
        self._token_username: str | None = None

    # ------------------------------------------------------------------
    # Status / auth
    # ------------------------------------------------------------------

    def status(self) -> dict:
        creds = load_credentials()
        api_key = bool(creds.get("opensubtitlesApiKey"))
        username = creds.get("opensubtitlesUsername", "")
        password = bool(creds.get("opensubtitlesPassword"))
        return {
            "provider": self.name,
            "displayName": self.display_name,
            "configured": api_key,
            "hasAccount": bool(username and password),
            "apiKeySet": api_key,
            "username": username or None,
            "requirements": (
                "Create a free API consumer key at opensubtitles.com/en/consumers. "
                "An account username and password are recommended for downloads."
            ),
            "signupUrl": "https://www.opensubtitles.com/en/consumers",
        }

    def invalidate_auth(self) -> None:
        with self._lock:
            self._token = None
            self._token_base_url = None
            self._token_username = None

    def _ensure_credentials(self) -> dict[str, str]:
        creds = load_credentials()
        if not creds.get("opensubtitlesApiKey"):
            raise ProviderError(
                "PROVIDER_NOT_CONFIGURED",
                "OpenSubtitles is not configured. Add your API key in the subtitle setup panel.",
                status_code=412,
            )
        return creds

    def _raw_request(
        self,
        method: str,
        url: str,
        *,
        api_key: str,
        headers: dict[str, str] | None = None,
        params: dict[str, Any] | None = None,
        body: dict[str, Any] | None = None,
        timeout: int = REQUEST_TIMEOUT,
    ) -> dict[str, Any]:
        if params:
            query = urllib.parse.urlencode(
                sorted((str(k), str(v)) for k, v in params.items() if v is not None and str(v) != "")
            )
            if query:
                url = f"{url}?{query}"
        request_headers = {
            "Api-Key": api_key,
            "User-Agent": APP_USER_AGENT,
            "Accept": "application/json",
        }
        if headers:
            request_headers.update(headers)
        data: bytes | None = None
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            request_headers["Content-Type"] = "application/json"
        request = urllib.request.Request(url, data=data, method=method, headers=request_headers)
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                raw = response.read(4 * 1024 * 1024)
        except urllib.error.HTTPError as error:
            detail = ""
            try:
                detail = error.read().decode("utf-8", errors="replace")[:500]
            except Exception:
                detail = ""
            message = detail
            try:
                parsed = json.loads(detail)
                message = parsed.get("message") or parsed.get("error") or detail
            except Exception:
                pass
            if error.code == 429:
                retry_after = _int_or_none(error.headers.get("Retry-After")) if error.headers else None
                raise ProviderError(
                    "PROVIDER_RATE_LIMITED",
                    "OpenSubtitles rate limit reached. Wait a moment and try again."
                    + (f" Retry after {retry_after} seconds." if retry_after else ""),
                    status_code=429,
                    retry_after=retry_after,
                ) from error
            if error.code in (401, 403):
                code = "PROVIDER_AUTH_FAILED"
                if error.code == 403 and "consumer" in str(message).lower():
                    text = "OpenSubtitles rejected the API key. Check the API consumer key in the setup panel."
                else:
                    text = (
                        "OpenSubtitles rejected the credentials or the account cannot download this subtitle. "
                        "Check the API key, username and password in the setup panel."
                    )
                raise ProviderError(code, text, status_code=502) from error
            if error.code == 404:
                raise ProviderError("PROVIDER_NOT_FOUND", "OpenSubtitles has no record of that subtitle.", 404) from error
            raise ProviderError(
                "PROVIDER_API_ERROR",
                f"OpenSubtitles returned an error ({error.code}). {str(message).strip()}".strip(),
                status_code=502,
            ) from error
        except (urllib.error.URLError, TimeoutError, OSError) as error:
            raise ProviderError(
                "PROVIDER_UNAVAILABLE",
                "Could not reach OpenSubtitles. Check your internet connection and try again.",
                status_code=503,
            ) from error
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except Exception as error:
            raise ProviderError(
                "PROVIDER_INVALID_RESPONSE",
                "OpenSubtitles sent a response the app could not read.",
                status_code=502,
            ) from error
        if not isinstance(parsed, dict):
            raise ProviderError(
                "PROVIDER_INVALID_RESPONSE",
                "OpenSubtitles sent a response the app could not read.",
                status_code=502,
            )
        return parsed

    def _login(self, creds: dict[str, str], force: bool = False) -> tuple[str, str] | None:
        username = creds.get("opensubtitlesUsername", "").strip()
        password = creds.get("opensubtitlesPassword", "")
        if not username or not password:
            return None
        api_key = creds["opensubtitlesApiKey"]
        with self._lock:
            if (
                not force
                and self._token
                and self._token_username == username
                and self._token_base_url
            ):
                return self._token, self._token_base_url
        url = f"{_base_url()}/login"
        parsed = self._raw_request(
            "POST", url, api_key=api_key, body={"username": username, "password": password}
        )
        token = parsed.get("token")
        if not isinstance(token, str) or not token.strip():
            raise ProviderError(
                "PROVIDER_AUTH_FAILED",
                "OpenSubtitles login failed. Check your username and password in the setup panel.",
                status_code=502,
            )
        login_base = parsed.get("base_url")
        if not isinstance(login_base, str) or not login_base.strip().startswith("https://"):
            login_base = _base_url()
        login_base = login_base.rstrip("/")
        if login_base.endswith("/api"):
            login_base = login_base[:-4]
        # `/login` returns e.g. https://api.opensubtitles.com/api/v1.
        if not login_base.endswith("/api/v1"):
            login_base = f"{login_base}/api/v1"
        with self._lock:
            self._token = token.strip()
            self._token_username = username
            self._token_base_url = login_base
        return self._token, login_base

    # ------------------------------------------------------------------
    # Search
    # ------------------------------------------------------------------

    def search(self, params: ProviderSearchParams) -> tuple[list[SubtitleResult], int, int]:
        creds = self._ensure_credentials()
        query: dict[str, Any] = {
            "languages": params.language,
            "query": params.query,
            "page": max(1, params.page),
        }
        if params.year:
            query["year"] = params.year
        if params.imdb_id:
            digits = "".join(ch for ch in params.imdb_id if ch.isdigit())
            if digits:
                query["imdb_id"] = digits
        if params.season is not None and params.episode is not None:
            query["season_number"] = params.season
            query["episode_number"] = params.episode
            query["type"] = "episode"
        elif params.media_type == "episode":
            query["type"] = "episode"
        else:
            query["type"] = "movie"
        if params.moviehash:
            query["moviehash"] = params.moviehash

        payload = self._raw_request(
            "GET", f"{_base_url()}/subtitles", api_key=creds["opensubtitlesApiKey"], params=query
        )
        items = payload.get("data")
        if not isinstance(items, list):
            items = []
        results: list[SubtitleResult] = []
        for item in items:
            if not isinstance(item, dict):
                continue
            parsed = self._parse_result(item)
            if parsed is not None:
                results.append(parsed)
        total = _int_or_none(payload.get("total_count")) or len(results)
        pages = _int_or_none(payload.get("total_pages")) or 1
        return results, total, pages

    def _parse_result(self, item: dict[str, Any]) -> SubtitleResult | None:
        attrs = item.get("attributes")
        if not isinstance(attrs, dict):
            return None
        external_id = str(item.get("id") or "").strip()
        if not external_id:
            return None
        files = attrs.get("files")
        file_id: int | None = None
        file_name = ""
        if isinstance(files, list):
            for entry in files:
                if isinstance(entry, dict) and _int_or_none(entry.get("file_id")):
                    file_id = _int_or_none(entry.get("file_id"))
                    file_name = str(entry.get("file_name") or "")
                    break
        if file_id is None:
            return None
        details = attrs.get("feature_details")
        if not isinstance(details, dict):
            details = {}
        language_raw = str(attrs.get("language") or "").strip().lower()
        if not language_raw:
            return None
        release = str(attrs.get("release") or "").strip()
        if not release:
            release = str(details.get("movie_name") or details.get("title") or file_name or f"Subtitle {external_id}")
        if not file_name:
            file_name = release if "." in release else f"{release}.srt"
        rating = _float_or_none(attrs.get("ratings"))
        if rating is not None and rating > 10:
            rating = None
        duration_ms: int | None = None
        raw_duration = details.get("duration") or details.get("duration_ms")
        if raw_duration is not None:
            as_int = _int_or_none(raw_duration)
            if as_int:
                duration_ms = as_int if as_int > 10_000 else as_int * 1000
        season = _int_or_none(details.get("season_number"))
        episode = _int_or_none(details.get("episode_number"))
        imdb = details.get("imdb_id")
        imdb_id = str(imdb).strip() if imdb not in (None, "") else None
        if imdb_id and imdb_id.isdigit():
            imdb_id = f"tt{imdb_id}"
        return SubtitleResult(
            provider=self.name,
            external_id=external_id,
            file_id=file_id,
            language=language_raw,
            release_name=release,
            file_name=file_name,
            format=_extension_of(file_name),
            hearing_impaired=bool(attrs.get("hearing_impaired")),
            machine_translated=bool(attrs.get("machine_translated")),
            download_count=_int_or_none(attrs.get("download_count")),
            rating=rating,
            upload_date=str(attrs.get("upload_date") or "").strip() or None,
            feature_title=str(details.get("movie_name") or details.get("title") or "").strip() or None,
            year=_int_or_none(details.get("year")),
            imdb_id=imdb_id,
            season=season,
            episode=episode,
            episode_title=str(details.get("episode_title") or "").strip() or None,
            duration_ms=duration_ms,
            moviehash_match=bool(attrs.get("moviehash_match")),
            provider_metadata={
                "featureType": details.get("feature_type"),
                "featureId": details.get("feature_id"),
                "tmdbId": details.get("tmdb_id"),
                "foreignPartsOnly": bool(attrs.get("foreign_parts_only")),
                "fromTrustedUploader": bool(attrs.get("from_trusted_uploader")),
                "uploader": (attrs.get("uploader") or {}).get("name")
                if isinstance(attrs.get("uploader"), dict)
                else None,
            },
        )

    # ------------------------------------------------------------------
    # Download
    # ------------------------------------------------------------------

    def download_link(
        self, external_id: str, file_id: int, sub_format: str | None = None
    ) -> DownloadInstruction:
        creds = self._ensure_credentials()
        api_key = creds["opensubtitlesApiKey"]
        auth = self._login(creds)
        base = auth[1] if auth else _base_url()
        body: dict[str, Any] = {"file_id": int(file_id)}
        if sub_format:
            body["sub_format"] = sub_format

        def request_download(token: str | None, target_base: str) -> dict[str, Any]:
            headers = {"Authorization": f"Bearer {token}"} if token else {}
            return self._raw_request(
                "POST",
                f"{target_base}/download",
                api_key=api_key,
                headers=headers,
                body=body,
                timeout=30,
            )

        try:
            payload = request_download(auth[0] if auth else None, base)
        except ProviderError as error:
            # A cached token may have expired: log in once more and retry.
            if error.code == "PROVIDER_AUTH_FAILED" and auth and creds.get("opensubtitlesUsername"):
                self.invalidate_auth()
                fresh = self._login(creds, force=True)
                if fresh is None:
                    raise
                payload = request_download(fresh[0], fresh[1])
            else:
                raise
        data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
        link = payload.get("link") or data.get("link")
        if not isinstance(link, str) or not link.strip():
            message = payload.get("message") or "OpenSubtitles did not return a download link."
            raise ProviderError("DOWNLOAD_LINK_FAILED", str(message), status_code=502)
        link = link.strip()
        parsed_link = urllib.parse.urlparse(link)
        if parsed_link.scheme != "https" or not parsed_link.netloc:
            raise ProviderError(
                "DOWNLOAD_LINK_INVALID",
                "OpenSubtitles returned an unsafe download link. The download was stopped.",
                status_code=502,
            )
        return DownloadInstruction(
            url=link,
            file_name=str(payload.get("file_name") or data.get("file_name") or "").strip() or None,
            remaining=_int_or_none(payload.get("remaining", data.get("remaining"))),
            reset_time=str(payload.get("reset_time_utc") or data.get("reset_time_utc") or "").strip() or None,
            message=str(payload.get("message") or "").strip() or None,
        )
