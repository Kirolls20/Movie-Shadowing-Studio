export type Theme = "dark" | "light";

export interface AppSettings {
  theme: Theme;
  defaultPlaybackSpeed: number;
  lastOpenedMovieId: number | null;
  mpvPath: string | null;
  subtitleLanguage: string;
}

export interface Movie {
  id: number;
  title: string;
  filePath: string;
  durationMs: number | null;
  fileSize: number | null;
  thumbnailPath: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Movie record as sent by the backend, with progress and an inlined thumbnail. */
export interface LibraryMovie extends Movie {
  progressMs: number;
  progressUpdatedAt: string | null;
  thumbnailDataUrl: string | null;
}

export type PlayerStatus = "idle" | "loading" | "playing" | "paused" | "ended" | "error";

/** Full player state, as returned by Rust commands. */
export interface PlayerState {
  ready: boolean;
  mpvVersion: string | null;
  mpvPath: string | null;
  movieId: number | null;
  title: string | null;
  filePath: string | null;
  status: PlayerStatus;
  positionMs: number;
  durationMs: number | null;
  volume: number;
  speed: number;
  paused: boolean;
  subtitleVisible: boolean;
  videoReady: boolean;
  error: string | null;
}

export type PlayerEvent =
  | { type: "loading"; path: string }
  | { type: "loaded"; path: string; durationMs: number | null }
  | { type: "duration"; durationMs: number }
  | { type: "time"; positionMs: number }
  | { type: "paused"; paused: boolean }
  | { type: "volume"; volume: number }
  | { type: "speed"; speed: number }
  | { type: "subtitleVisibility"; visible: boolean }
  | { type: "videoReady"; ready: boolean }
  | { type: "endFile"; reason: string }
  | { type: "mpvExited"; code: number | null }
  | { type: "error"; message: string };

/** Rectangle of the video hole inside the window, in physical pixels. */
export interface VideoBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Diagnostics {
  mpvPath: string | null;
  mpvVersion: string | null;
  mpvSource: string | null;
  mpvError: string | null;
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
  databasePath: string;
  thumbnailsDir: string;
  logsDir: string;
}

export type Page = "home" | "library" | "player" | "practice" | "vocabulary" | "settings";
