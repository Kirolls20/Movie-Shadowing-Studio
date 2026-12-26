"""FastAPI application for subtitles: parsing, discovery, downloads and study data.

Started by the Tauri backend as a local sidecar on 127.0.0.1. The database
path is passed in the MSS_DB_PATH environment variable. Credentials for
subtitle providers are stored encrypted on disk (Windows DPAPI), never in the
frontend.
"""

from __future__ import annotations

import os
from contextlib import closing

from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from . import repository
from .credentials import clear_credentials, load_credentials, save_credentials
from .downloads import SubtitleDownloadService
from .errors import ApiError
from .languages import language_name, languages
from .metadata import metadata_from_db
from .models import (
    CredentialsUpdateRequest,
    DownloadRequest,
    ImportRequest,
    LanguageDto,
    MovieMetadataDto,
    OffsetRequest,
    ProviderStatusDto,
    RedownloadRequest,
    SearchRequest,
    SearchResponse,
    SelectSubtitleRequest,
    SubtitleFileDetail,
    SubtitleFileSummary,
    SubtitlePreferencesDto,
    SubtitleSetupDto,
)
from .providers import ProviderError, default_provider_name, get_provider, providers
from .search import search_service
from .storage import SubtitleStorageService

APP_VERSION = "0.4.0"
download_service = SubtitleDownloadService()


def _db_path() -> str:
    path = os.environ.get("MSS_DB_PATH", "").strip()
    if not path:
        raise ApiError(503, "BACKEND_NOT_READY", "The subtitle database path is not configured.")
    return path


def _setup_dto() -> SubtitleSetupDto:
    statuses = []
    for provider in providers():
        statuses.append(ProviderStatusDto(**provider.status()))
    storage_note = (
        "Windows DPAPI (encrypted for the current Windows user)"
        if os.name == "nt"
        else "Local development storage"
    )
    return SubtitleSetupDto(
        providers=statuses,
        defaultProvider=default_provider_name(),
        credentialStorage=storage_note,
    )


def _preferences(db_path: str) -> SubtitlePreferencesDto:
    stored = repository.get_preferences(db_path)
    language = stored.get("search_language", "en") or "en"
    if language.lower() not in {str(item["code"]).lower() for item in languages()}:
        language = "en"
    return SubtitlePreferencesDto(
        searchLanguage=language,
        preferHearingImpaired=stored.get("prefer_hearing_impaired") == "1",
    )


def create_app() -> FastAPI:
    application = FastAPI(title="Movie Shadowing Studio subtitles", version=APP_VERSION)

    # The app UI runs on tauri://localhost (or the Vite dev server) and talks
    # to this loopback-only service, so any local origin is allowed.
    application.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @application.exception_handler(ApiError)
    async def _api_error(_request: Request, error: ApiError) -> JSONResponse:
        headers = {}
        if getattr(error, "retry_after", None):
            headers["Retry-After"] = str(error.retry_after)
        return JSONResponse(
            status_code=error.status_code,
            content={"detail": {"code": error.code, "message": error.message}},
            headers=headers or None,
        )

    @application.exception_handler(ProviderError)
    async def _provider_error(_request: Request, error: ProviderError) -> JSONResponse:
        headers = {"Retry-After": str(error.retry_after)} if error.retry_after else None
        return JSONResponse(
            status_code=error.status_code,
            content={"detail": {"code": error.code, "message": error.message}},
            headers=headers,
        )

    @application.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok", "version": APP_VERSION}

    # ------------------------------------------------------------------
    # Existing study-file endpoints (kept compatible)
    # ------------------------------------------------------------------

    @application.get("/api/movies/{movie_id}/subtitle-files", response_model=list[SubtitleFileSummary])
    def list_files(movie_id: int) -> list[SubtitleFileSummary]:
        return repository.list_files(_db_path(), movie_id)

    @application.post("/api/movies/{movie_id}/subtitle-files", response_model=SubtitleFileDetail)
    def import_file(movie_id: int, payload: ImportRequest) -> SubtitleFileDetail:
        return repository.import_file(_db_path(), movie_id, payload.path, payload.language)

    @application.get("/api/subtitle-files/{file_id}", response_model=SubtitleFileDetail)
    def get_file(file_id: int) -> SubtitleFileDetail:
        return repository.get_file(_db_path(), file_id)

    @application.patch("/api/subtitle-files/{file_id}/offset", response_model=SubtitleFileDetail)
    def set_offset(file_id: int, payload: OffsetRequest) -> SubtitleFileDetail:
        return repository.set_offset(_db_path(), file_id, payload.offsetMs, payload.deltaMs)

    @application.post("/api/subtitle-files/{file_id}/reload", response_model=SubtitleFileDetail)
    def reload_file(file_id: int) -> SubtitleFileDetail:
        return repository.reload_file(_db_path(), file_id)

    @application.delete("/api/subtitle-files/{file_id}", status_code=204)
    def delete_file(file_id: int) -> Response:
        repository.delete_file(_db_path(), file_id, SubtitleStorageService())
        return Response(status_code=204)

    # ------------------------------------------------------------------
    # Discovery: languages, metadata, setup, search, download
    # ------------------------------------------------------------------

    @application.get("/api/subtitles/languages", response_model=list[LanguageDto])
    def list_languages() -> list[LanguageDto]:
        return [LanguageDto(**item) for item in languages()]

    @application.get("/api/movies/{movie_id}/metadata", response_model=MovieMetadataDto)
    def movie_metadata(movie_id: int) -> MovieMetadataDto:
        db_path = _db_path()
        with closing(repository._connect(db_path)) as conn:
            meta = metadata_from_db(conn, movie_id)
        return MovieMetadataDto(**meta.to_dict())

    @application.get("/api/subtitles/setup", response_model=SubtitleSetupDto)
    def subtitle_setup() -> SubtitleSetupDto:
        return _setup_dto()

    @application.put("/api/subtitles/setup/credentials", response_model=SubtitleSetupDto)
    def update_credentials(payload: CredentialsUpdateRequest) -> SubtitleSetupDto:
        current = load_credentials()
        updates = {
            "opensubtitlesApiKey": payload.opensubtitlesApiKey,
            "opensubtitlesUsername": payload.opensubtitlesUsername,
            "opensubtitlesPassword": payload.opensubtitlesPassword,
        }
        for key, value in updates.items():
            if value is None:
                continue
            cleaned = value.strip()
            if cleaned:
                if len(cleaned) > 500:
                    raise ApiError(422, "INVALID_CREDENTIALS", "A credential value is too long.")
                current[key] = cleaned
            else:
                current.pop(key, None)
        save_credentials(current)
        try:
            get_provider().invalidate_auth()
        except ProviderError:
            pass
        return _setup_dto()

    @application.delete("/api/subtitles/setup/credentials", response_model=SubtitleSetupDto)
    def remove_credentials() -> SubtitleSetupDto:
        clear_credentials()
        try:
            get_provider().invalidate_auth()
        except ProviderError:
            pass
        return _setup_dto()

    @application.get("/api/subtitles/preferences", response_model=SubtitlePreferencesDto)
    def get_preferences() -> SubtitlePreferencesDto:
        return _preferences(_db_path())

    @application.put("/api/subtitles/preferences", response_model=SubtitlePreferencesDto)
    def update_preferences(payload: SubtitlePreferencesDto) -> SubtitlePreferencesDto:
        db_path = _db_path()
        language = (payload.searchLanguage or "").strip()
        if language.lower() not in {str(item["code"]).lower() for item in languages()}:
            raise ApiError(422, "INVALID_LANGUAGE", f"Language '{language}' is not supported.")
        repository.set_preferences(
            db_path,
            {
                "search_language": language,
                "prefer_hearing_impaired": "1" if payload.preferHearingImpaired else "0",
            },
        )
        return _preferences(db_path)

    @application.post("/api/subtitles/search", response_model=SearchResponse)
    async def search_subtitles(payload: SearchRequest) -> SearchResponse:
        db_path = _db_path()
        response = await run_in_threadpool(search_service.search, db_path, payload)
        return SearchResponse(**response)

    @application.get("/api/subtitles/search/{search_id}", response_model=SearchResponse)
    def get_search(search_id: str) -> SearchResponse:
        # Touch the database path so the backend is confirmed ready.
        _db_path()
        return SearchResponse(**search_service.get(search_id))

    @application.post("/api/subtitles/download")
    async def download_subtitle(payload: DownloadRequest) -> dict:
        db_path = _db_path()
        result = await run_in_threadpool(download_service.download, db_path, payload.searchId, payload.resultId)
        return result.model_dump()

    @application.post("/api/movies/{movie_id}/subtitles/redownload")
    async def redownload_subtitle(movie_id: int, payload: RedownloadRequest) -> dict:
        db_path = _db_path()
        result = await run_in_threadpool(
            download_service.redownload, db_path, movie_id, payload.fileId
        )
        return result.model_dump()

    # ------------------------------------------------------------------
    # History, selection, offset, managed removal
    # ------------------------------------------------------------------

    @application.get("/api/movies/{movie_id}/subtitles", response_model=list[SubtitleFileSummary])
    def movie_subtitles(movie_id: int) -> list[SubtitleFileSummary]:
        return repository.list_files(_db_path(), movie_id)

    @application.post("/api/movies/{movie_id}/subtitles/select", response_model=SubtitleFileDetail)
    def select_subtitle(movie_id: int, payload: SelectSubtitleRequest) -> SubtitleFileDetail:
        return repository.select_file(_db_path(), movie_id, payload.fileId)

    @application.delete("/api/movies/{movie_id}/subtitles/select", status_code=204)
    def clear_selected_subtitle(movie_id: int) -> Response:
        repository.clear_selection(_db_path(), movie_id)
        return Response(status_code=204)

    @application.delete("/api/subtitles/{subtitle_id}", status_code=204)
    def remove_subtitle(subtitle_id: int) -> Response:
        repository.delete_file(_db_path(), subtitle_id, SubtitleStorageService())
        return Response(status_code=204)

    @application.patch("/api/subtitles/{subtitle_id}/offset", response_model=SubtitleFileDetail)
    def patch_offset(subtitle_id: int, payload: OffsetRequest) -> SubtitleFileDetail:
        return repository.set_offset(_db_path(), subtitle_id, payload.offsetMs, payload.deltaMs)

    return application


app = create_app()
