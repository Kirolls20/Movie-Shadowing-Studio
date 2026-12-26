"""Provider registry. Add new providers here."""

from __future__ import annotations

from .base import (
    DownloadInstruction,
    ProviderError,
    ProviderSearchParams,
    SubtitleProvider,
    SubtitleResult,
)
from .opensubtitles import OpenSubtitlesProvider

_REGISTRY: dict[str, SubtitleProvider] = {
    OpenSubtitlesProvider.name: OpenSubtitlesProvider(),
}

DEFAULT_PROVIDER = OpenSubtitlesProvider.name


def default_provider_name() -> str:
    return DEFAULT_PROVIDER


def get_provider(name: str | None = None) -> SubtitleProvider:
    key = (name or DEFAULT_PROVIDER).strip().lower()
    provider = _REGISTRY.get(key)
    if provider is None:
        raise ProviderError(
            "PROVIDER_NOT_FOUND",
            f"Subtitle provider '{key}' is not available in this version of the app.",
            status_code=400,
        )
    return provider


def providers() -> list[SubtitleProvider]:
    return list(_REGISTRY.values())


__all__ = [
    "DownloadInstruction",
    "ProviderError",
    "ProviderSearchParams",
    "SubtitleProvider",
    "SubtitleResult",
    "get_provider",
    "providers",
    "DEFAULT_PROVIDER",
    "default_provider_name",
]
