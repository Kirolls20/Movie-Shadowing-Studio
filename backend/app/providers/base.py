"""Subtitle provider abstraction."""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field


class ProviderError(Exception):
    """A provider failure with a stable code and a user-facing message."""

    def __init__(self, code: str, message: str, status_code: int = 502, retry_after: int | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.retry_after = retry_after


@dataclass
class ProviderSearchParams:
    query: str
    language: str
    year: int | None = None
    imdb_id: str | None = None
    media_type: str = "movie"  # "movie" or "episode"
    season: int | None = None
    episode: int | None = None
    page: int = 1
    duration_ms: int | None = None
    moviehash: str | None = None


@dataclass
class SubtitleResult:
    provider: str
    external_id: str
    file_id: int | None
    language: str
    release_name: str
    file_name: str
    format: str
    hearing_impaired: bool = False
    machine_translated: bool = False
    download_count: int | None = None
    rating: float | None = None
    upload_date: str | None = None
    feature_title: str | None = None
    year: int | None = None
    imdb_id: str | None = None
    season: int | None = None
    episode: int | None = None
    episode_title: str | None = None
    duration_ms: int | None = None
    moviehash_match: bool = False
    provider_metadata: dict = field(default_factory=dict)

    def to_dict(self) -> dict:
        return {
            "id": f"{self.provider}:{self.external_id}",
            "provider": self.provider,
            "externalId": self.external_id,
            "fileId": self.file_id,
            "language": self.language,
            "releaseName": self.release_name,
            "fileName": self.file_name,
            "format": self.format,
            "hearingImpaired": self.hearing_impaired,
            "machineTranslated": self.machine_translated,
            "downloadCount": self.download_count,
            "rating": self.rating,
            "uploadDate": self.upload_date,
            "featureTitle": self.feature_title,
            "year": self.year,
            "imdbId": self.imdb_id,
            "season": self.season,
            "episode": self.episode,
            "episodeTitle": self.episode_title,
            "durationMs": self.duration_ms,
            "moviehashMatch": self.moviehash_match,
            "providerMetadata": self.provider_metadata,
        }


@dataclass
class DownloadInstruction:
    url: str
    file_name: str | None = None
    remaining: int | None = None
    reset_time: str | None = None
    message: str | None = None


class SubtitleProvider(ABC):
    """A subtitle source with an official API.

    New providers implement this interface and register themselves in
    `providers/__init__.py`; the rest of the backend and UI do not change.
    """

    name: str
    display_name: str

    @abstractmethod
    def status(self) -> dict:
        """Describes configuration state without exposing secret values."""

    @abstractmethod
    def search(self, params: ProviderSearchParams) -> tuple[list[SubtitleResult], int, int]:
        """Returns (results, total_count, total_pages)."""

    @abstractmethod
    def download_link(
        self, external_id: str, file_id: int, sub_format: str | None = None
    ) -> DownloadInstruction:
        """Requests a temporary download link from the provider."""

    def invalidate_auth(self) -> None:
        """Drops any cached login token (called after an auth failure)."""
