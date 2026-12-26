"""Downloads a chosen subtitle result, validates it and saves it locally."""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

from . import repository
from .errors import ApiError
from .models import DownloadResponse, PlaybackInfo, SubtitleFileDetail
from .providers import ProviderError, get_provider
from .providers.base import DownloadInstruction, SubtitleResult
from .providers.opensubtitles import APP_USER_AGENT, _int_or_none
from .search import search_service
from .storage import (
    MAX_DOWNLOAD_BYTES,
    SubtitleStorageService,
    prepare_downloaded_bytes,
)

DOWNLOAD_TIMEOUT = 40


def _download_error(error: ProviderError) -> ApiError:
    return ApiError(error.status_code, error.code, error.message)


def playback_info(detail: SubtitleFileDetail) -> PlaybackInfo:
    return PlaybackInfo(
        filePath=detail.filePath,
        offsetMs=detail.offsetMs,
        subDelaySeconds=detail.offsetMs / 1000.0,
        language=detail.language,
        format=detail.format,
        playable=bool(detail.fileExists),
        segmentsAvailable=len(detail.segments) > 0,
    )


def _download_response(
    detail: SubtitleFileDetail,
    *,
    already_downloaded: bool,
    instruction: DownloadInstruction | None = None,
) -> DownloadResponse:
    return DownloadResponse(
        file=detail,
        alreadyDownloaded=already_downloaded,
        remainingDownloads=instruction.remaining if instruction else None,
        resetTime=instruction.reset_time if instruction else None,
        message=instruction.message if instruction else None,
        playback=playback_info(detail),
    )


def _fetch_download_bytes(url: str) -> bytes:
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme != "https" or not parsed.netloc:
        raise ApiError(502, "DOWNLOAD_LINK_INVALID", "The provider returned an unsafe download link.")
    request = urllib.request.Request(
        url,
        headers={"User-Agent": APP_USER_AGENT, "Accept": "*/*"},
        method="GET",
    )
    try:
        with urllib.request.urlopen(request, timeout=DOWNLOAD_TIMEOUT) as response:
            length_header = response.headers.get("Content-Length")
            length = _int_or_none(length_header)
            if length is not None and length > MAX_DOWNLOAD_BYTES:
                raise ApiError(413, "SUBTITLE_TOO_LARGE", "The downloaded subtitle is larger than the 20 MB limit.")
            chunks: list[bytes] = []
            total = 0
            while True:
                chunk = response.read(65536)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_DOWNLOAD_BYTES:
                    raise ApiError(
                        413, "SUBTITLE_TOO_LARGE", "The downloaded subtitle is larger than the 20 MB limit."
                    )
                chunks.append(chunk)
            content_type = (response.headers.get("Content-Type") or "").lower()
            data = b"".join(chunks)
            if not data:
                raise ApiError(502, "DOWNLOAD_EMPTY", "The provider returned an empty file.")
            if "text/html" in content_type and b"<html" in data[:512].lower():
                raise ApiError(
                    502,
                    "DOWNLOAD_FAILED",
                    "The download link returned a web page instead of a subtitle file. The link may have expired.",
                )
            return data
    except urllib.error.HTTPError as error:
        if error.code in (401, 403):
            raise ApiError(
                502,
                "DOWNLOAD_AUTH_FAILED",
                "The download link was rejected or has expired. Try downloading the result again.",
            ) from error
        if error.code == 429:
            raise ApiError(
                429,
                "PROVIDER_RATE_LIMITED",
                "The download server rate limit was reached. Wait a moment and try again.",
            ) from error
        raise ApiError(
            502,
            "DOWNLOAD_FAILED",
            f"The subtitle download failed (HTTP {error.code}). Try again or choose another result.",
        ) from error
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        raise ApiError(
            503,
            "DOWNLOAD_INTERRUPTED",
            "The subtitle download was interrupted. Check your internet connection and try again.",
        ) from error


class SubtitleDownloadService:
    def __init__(self, storage: SubtitleStorageService | None = None) -> None:
        self.storage = storage or SubtitleStorageService()

    def download(self, db_path: str, search_id: str, result_id: str) -> DownloadResponse:
        entry = search_service.get_entry(search_id, result_id)
        movie_id = int(entry["movieId"])
        provider_name = str(entry["provider"])
        result = entry["result"]
        external_id = str(result["externalId"])
        language = str(result.get("language") or entry["language"])
        release_name = str(result.get("releaseName") or "Subtitle")

        # Reuse an existing downloaded file when it is still on disk.
        existing = repository.find_by_external(db_path, movie_id, provider_name, external_id)
        if existing is not None and existing.fileExists:
            return _download_response(existing, already_downloaded=True)

        file_id = result.get("fileId")
        if not isinstance(file_id, int):
            raise ApiError(422, "RESULT_NOT_DOWNLOADABLE", "This search result has no downloadable file.")
        provider = get_provider(provider_name)
        instruction: DownloadInstruction | None = None
        try:
            instruction = provider.download_link(external_id, file_id)
            raw = _fetch_download_bytes(instruction.url)
            filename = instruction.file_name or str(result.get("fileName") or f"{release_name}.srt")
            prepared = prepare_downloaded_bytes(raw, filename, language)
            metadata = {
                "result": result,
                "query": entry.get("query"),
                "providerFileId": file_id,
                "providerFileName": filename,
                "downloadUrl": None,
                "remainingDownloads": instruction.remaining,
                "resetTime": instruction.reset_time,
            }
            detail, created, _previous = repository.save_downloaded_file(
                db_path,
                movie_id,
                prepared,
                provider=provider_name,
                external_id=external_id,
                language=language,
                release_name=release_name,
                metadata=metadata,
                storage=self.storage,
            )
            return _download_response(detail, already_downloaded=not created, instruction=instruction)
        except ProviderError as error:
            repository.log_failed_download(
                db_path,
                movie_id,
                provider_name,
                external_id,
                language,
                release_name,
                result.get("fileName"),
                error.message,
            )
            raise _download_error(error) from error
        except ApiError as error:
            repository.log_failed_download(
                db_path,
                movie_id,
                provider_name,
                external_id,
                language,
                release_name,
                result.get("fileName"),
                error.message,
            )
            raise
        except Exception as error:  # noqa: BLE001 - keep the UI message clear
            repository.log_failed_download(
                db_path,
                movie_id,
                provider_name,
                external_id,
                language,
                release_name,
                result.get("fileName"),
                str(error),
            )
            raise ApiError(
                500, "DOWNLOAD_FAILED", f"The subtitle could not be downloaded or validated: {error}"
            ) from error

    def redownload(self, db_path: str, movie_id: int, file_id: int) -> DownloadResponse:
        record = repository.get_file_record(db_path, file_id)
        if record is None:
            raise ApiError(404, "SUBTITLE_FILE_NOT_FOUND", f"Subtitle file {file_id} is not in the app library.")
        if int(record["movie_id"]) != int(movie_id):
            raise ApiError(404, "SUBTITLE_FILE_NOT_FOUND", "That subtitle does not belong to this movie.")
        if record.get("source") != "downloaded" or not record.get("provider") or not record.get("external_id"):
            raise ApiError(
                422,
                "REDOWNLOAD_NOT_AVAILABLE",
                "This subtitle was imported from your computer, not downloaded. Use Import to load it again.",
            )
        try:
            metadata = json.loads(record.get("metadata_json") or "{}")
        except Exception:
            metadata = {}
        provider_file_id = metadata.get("providerFileId")
        if not isinstance(provider_file_id, int):
            raise ApiError(
                422,
                "REDOWNLOAD_NOT_AVAILABLE",
                "The provider file id is missing. Run Find Subtitles and download the result again.",
            )
        provider_name = str(record["provider"])
        external_id = str(record["external_id"])
        provider = get_provider(provider_name)
        language = record.get("language") or "en"
        release_name = record.get("release_name") or record.get("file_path") or "Subtitle"
        try:
            instruction = provider.download_link(external_id, provider_file_id)
            raw = _fetch_download_bytes(instruction.url)
            filename = instruction.file_name or os.path.basename(str(record["file_path"]))
            prepared = prepare_downloaded_bytes(raw, filename, language)
            updated_metadata: dict[str, Any] = dict(metadata)
            updated_metadata["redownloadedAt"] = repository.utc_now()
            detail, created, _previous = repository.save_downloaded_file(
                db_path,
                movie_id,
                prepared,
                provider=provider_name,
                external_id=external_id,
                language=language,
                release_name=release_name,
                metadata=updated_metadata,
                storage=self.storage,
            )
            return _download_response(detail, already_downloaded=not created, instruction=instruction)
        except ProviderError as error:
            repository.log_failed_download(
                db_path, movie_id, provider_name, external_id, language, release_name,
                os.path.basename(str(record["file_path"])), error.message,
            )
            raise _download_error(error) from error
        except ApiError as error:
            repository.log_failed_download(
                db_path, movie_id, provider_name, external_id, language, release_name,
                os.path.basename(str(record["file_path"])), error.message,
            )
            raise
        except Exception as error:  # noqa: BLE001
            raise ApiError(
                500, "DOWNLOAD_FAILED", f"The subtitle could not be downloaded or validated: {error}"
            ) from error
