// SubtitleService: talks to the Python/FastAPI subtitle backend.
//
// SRT parsing, validation and subtitle persistence (files, segments, offset)
// run in Python. The frontend gets the backend address from Rust (the sidecar
// is started on first use) and calls it over local HTTP.

import type {
  MovieMetadata,
  SubtitleDownloadResponse,
  SubtitleFileDetail,
  SubtitleFileSummary,
  SubtitleLanguage,
  SubtitlePreferences,
  SubtitleSearchRequest,
  SubtitleSearchResponse,
  SubtitleSetup,
} from "../types";
import { nativeApi } from "./native";

export class SubtitleServiceError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(message: string, code: string, status: number) {
    super(message);
    this.name = "SubtitleServiceError";
    this.code = code;
    this.status = status;
  }
}

type ErrorDetail = { detail?: { code?: string; message?: string } | string };

function parseError(status: number, body: string): SubtitleServiceError {
  try {
    const parsed = JSON.parse(body) as ErrorDetail;
    const detail = parsed.detail;
    if (detail && typeof detail === "object" && typeof detail.message === "string") {
      return new SubtitleServiceError(detail.message, detail.code ?? "SUBTITLE_BACKEND_ERROR", status);
    }
    if (typeof detail === "string") {
      return new SubtitleServiceError(detail, "SUBTITLE_BACKEND_ERROR", status);
    }
  } catch {
    // Not JSON: fall through to a plain message.
  }
  return new SubtitleServiceError(
    `The subtitle service answered with an error (${status}).`,
    "SUBTITLE_BACKEND_ERROR",
    status,
  );
}

export class SubtitleService {
  private baseUrl: string | null = null;
  private starting: Promise<string> | null = null;

  /** Returns the local URL of the Python subtitle backend, starting it once. */
  private async url(): Promise<string> {
    if (this.baseUrl) {
      return this.baseUrl;
    }
    if (!this.starting) {
      this.starting = nativeApi
        .subtitleBackendInfo()
        .then((info) => {
          this.baseUrl = info.baseUrl.replace(/\/+$/, "");
          this.starting = null;
          return this.baseUrl;
        })
        .catch((error) => {
          this.starting = null;
          throw error;
        });
    }
    return this.starting;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const base = await this.url();
    let response: Response;
    try {
      response = await fetch(`${base}${path}`, {
        method,
        headers: body === undefined ? undefined : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      // The sidecar may have stopped (for example after a restart): try once more.
      this.baseUrl = null;
      const freshBase = await this.url();
      try {
        response = await fetch(`${freshBase}${path}`, {
          method,
          headers: body === undefined ? undefined : { "Content-Type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch {
        throw new SubtitleServiceError(
          "The subtitle service is not reachable. Check that Python with FastAPI and uvicorn is installed.",
          "SUBTITLE_BACKEND_UNAVAILABLE",
          0,
        );
      }
    }
    if (!response.ok) {
      throw parseError(response.status, await response.text());
    }
    if (response.status === 204) {
      return undefined as T;
    }
    return (await response.json()) as T;
  }

  /** Imported study subtitle files of a movie, most recently updated first. */
  listFiles(movieId: number): Promise<SubtitleFileSummary[]> {
    return this.request("GET", `/api/movies/${movieId}/subtitle-files`);
  }

  /** One subtitle file with all of its sentence segments. */
  getFile(fileId: number): Promise<SubtitleFileDetail> {
    return this.request("GET", `/api/subtitle-files/${fileId}`);
  }

  /** Validates, parses and stores an SRT file for sentence practice. */
  importFile(movieId: number, path: string, language?: string | null): Promise<SubtitleFileDetail> {
    return this.request("POST", `/api/movies/${movieId}/subtitle-files`, { path, language: language ?? null });
  }

  /** Sets the subtitle offset (milliseconds, positive = subtitles later). */
  setOffset(fileId: number, offsetMs: number): Promise<SubtitleFileDetail> {
    return this.request("PATCH", `/api/subtitle-files/${fileId}/offset`, { offsetMs });
  }

  /** Shifts the subtitle offset by `deltaMs` (for the +0.25 s / -0.25 s buttons). */
  adjustOffset(fileId: number, deltaMs: number): Promise<SubtitleFileDetail> {
    return this.request("PATCH", `/api/subtitle-files/${fileId}/offset`, { deltaMs });
  }

  /** Re-reads the SRT file from disk and replaces its segments (keeps the offset). */
  reloadFile(fileId: number): Promise<SubtitleFileDetail> {
    return this.request("POST", `/api/subtitle-files/${fileId}/reload`);
  }

  /** Removes the subtitle file record and its segments. The SRT file stays on disk. */
  async removeFile(fileId: number): Promise<void> {
    await this.request<void>("DELETE", `/api/subtitle-files/${fileId}`);
  }

  /** Marks a subtitle file as the selected one for a movie. */
  selectFile(movieId: number, fileId: number): Promise<SubtitleFileDetail> {
    return this.request("POST", `/api/movies/${movieId}/subtitles/select`, { fileId });
  }

  /** Clears the saved external selection (embedded track or subtitles off). */
  clearSelection(movieId: number): Promise<void> {
    return this.request<void>("DELETE", `/api/movies/${movieId}/subtitles/select`);
  }

  /** Languages for the discovery search, common languages first. */
  listLanguages(): Promise<SubtitleLanguage[]> {
    return this.request("GET", "/api/subtitles/languages");
  }

  /** Movie metadata extracted from the library record and file name. */
  movieMetadata(movieId: number): Promise<MovieMetadata> {
    return this.request("GET", `/api/movies/${movieId}/metadata`);
  }

  /** Provider configuration status (no secrets are returned). */
  setup(): Promise<SubtitleSetup> {
    return this.request("GET", "/api/subtitles/setup");
  }

  saveCredentials(values: {
    opensubtitlesApiKey?: string;
    opensubtitlesUsername?: string;
    opensubtitlesPassword?: string;
  }): Promise<SubtitleSetup> {
    return this.request("PUT", "/api/subtitles/setup/credentials", values);
  }

  clearCredentials(): Promise<SubtitleSetup> {
    return this.request("DELETE", "/api/subtitles/setup/credentials");
  }

  getPreferences(): Promise<SubtitlePreferences> {
    return this.request("GET", "/api/subtitles/preferences");
  }

  savePreferences(values: SubtitlePreferences): Promise<SubtitlePreferences> {
    return this.request("PUT", "/api/subtitles/preferences", values);
  }

  searchSubtitles(payload: SubtitleSearchRequest): Promise<SubtitleSearchResponse> {
    return this.request("POST", "/api/subtitles/search", payload);
  }

  getSearch(searchId: string): Promise<SubtitleSearchResponse> {
    return this.request("GET", `/api/subtitles/search/${encodeURIComponent(searchId)}`);
  }

  downloadSubtitle(searchId: string, resultId: string): Promise<SubtitleDownloadResponse> {
    return this.request("POST", "/api/subtitles/download", { searchId, resultId });
  }

  redownloadSubtitle(movieId: number, fileId: number): Promise<SubtitleDownloadResponse> {
    return this.request("POST", `/api/movies/${movieId}/subtitles/redownload`, { fileId });
  }

  /** Forgets the cached backend address (for tests or after a backend restart). */
  reset(): void {
    this.baseUrl = null;
  }
}

export const subtitleService = new SubtitleService();
