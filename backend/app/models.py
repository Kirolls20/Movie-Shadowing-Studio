"""Request and response models (camelCase JSON, as used by the frontend)."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field


class ImportRequest(BaseModel):
    path: str
    language: str | None = None


class OffsetRequest(BaseModel):
    offsetMs: int | None = Field(default=None, description="New absolute offset in milliseconds")
    deltaMs: int | None = Field(default=None, description="Offset change in milliseconds")


class SubtitleSegmentDto(BaseModel):
    """One subtitle sentence with stable identifiers for future features
    (recording, comparison, vocabulary)."""

    id: str
    segmentId: str
    movieId: int
    subtitleTrackId: str
    sequence: int
    startMs: int
    endMs: int
    sourceStartMs: int
    sourceEndMs: int
    text: str


class SubtitleFileSummary(BaseModel):
    id: int
    movieId: int
    filePath: str
    fileName: str
    format: str
    language: str | None
    offsetMs: int
    segmentCount: int
    fileExists: bool
    provider: str | None = None
    externalId: str | None = None
    releaseName: str | None = None
    source: str = "imported"
    selected: bool = False
    downloadedAt: str | None = None
    fileSize: int | None = None
    createdAt: str
    updatedAt: str


class SubtitleFileDetail(SubtitleFileSummary):
    segments: list[SubtitleSegmentDto]


class LanguageDto(BaseModel):
    code: str
    name: str
    nativeName: str
    common: bool


class MovieMetadataDto(BaseModel):
    movieId: int
    title: str
    filePath: str
    fileName: str
    durationMs: int | None
    mediaType: str
    year: int | None
    season: int | None
    episode: int | None
    episodeTitle: str | None
    imdbId: str | None
    editionTags: list[str]
    releaseTags: dict[str, list[str]]
    suggestedTitle: str
    moviehash: str | None


class CredentialsUpdateRequest(BaseModel):
    opensubtitlesApiKey: str | None = None
    opensubtitlesUsername: str | None = None
    opensubtitlesPassword: str | None = None


class SearchRequest(BaseModel):
    movieId: int
    language: str
    provider: str | None = None
    title: str | None = None
    year: int | None = None
    imdbId: str | None = None
    mediaType: Literal["movie", "episode"] | None = None
    season: int | None = None
    episode: int | None = None
    episodeTitle: str | None = None
    edition: str | None = None
    durationMs: int | None = None
    preferHearingImpaired: bool = False
    page: int = 1
    sortBy: Literal["best", "language", "compatibility", "downloads"] = "best"


class MatchInfo(BaseModel):
    label: str
    score: int
    recommended: bool
    reasons: list[str]
    warnings: list[str]
    releaseScore: int
    exactIdentifier: bool
    comparison: str


class SearchResultDto(BaseModel):
    id: str
    provider: str
    externalId: str
    fileId: int | None
    language: str
    languageName: str | None = None
    releaseName: str
    fileName: str
    format: str
    hearingImpaired: bool
    machineTranslated: bool
    downloadCount: int | None
    rating: float | None
    uploadDate: str | None
    featureTitle: str | None
    year: int | None
    imdbId: str | None
    season: int | None
    episode: int | None
    episodeTitle: str | None
    durationMs: int | None
    moviehashMatch: bool
    providerMetadata: dict[str, Any]
    match: MatchInfo


class SearchQueryInfo(BaseModel):
    title: str
    year: int | None
    imdbId: str | None
    mediaType: str
    season: int | None
    episode: int | None
    durationMs: int | None
    language: str
    provider: str


class SearchResponse(BaseModel):
    searchId: str
    provider: str
    language: str
    languageName: str
    query: SearchQueryInfo
    results: list[SearchResultDto]
    totalCount: int
    page: int
    totalPages: int
    disclaimer: str
    generatedAt: str


class DownloadRequest(BaseModel):
    searchId: str
    resultId: str


class PlaybackInfo(BaseModel):
    filePath: str
    offsetMs: int
    subDelaySeconds: float
    language: str | None
    format: str
    playable: bool
    segmentsAvailable: bool


class DownloadResponse(BaseModel):
    file: SubtitleFileDetail
    alreadyDownloaded: bool
    remainingDownloads: int | None = None
    resetTime: str | None = None
    message: str | None = None
    playback: PlaybackInfo


class SelectSubtitleRequest(BaseModel):
    fileId: int


class SubtitlePreferencesDto(BaseModel):
    searchLanguage: str = "en"
    preferHearingImpaired: bool = False


class RedownloadRequest(BaseModel):
    fileId: int


class ProviderStatusDto(BaseModel):
    provider: str
    displayName: str
    configured: bool
    hasAccount: bool
    apiKeySet: bool
    username: str | None = None
    requirements: str
    signupUrl: str


class SubtitleSetupDto(BaseModel):
    providers: list[ProviderStatusDto]
    defaultProvider: str
    credentialStorage: str
