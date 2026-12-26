// Centralized native API layer.
// Every Tauri command and event is wrapped here with types. Page components
// never call `invoke` or `listen` directly.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AppSettings,
  CinemaDisplay,
  CinemaSubtitleStyle,
  Diagnostics,
  LibraryMovie,
  PlayerEvent,
  PlayerState,
  SubtitleBackendInfo,
  VideoBounds,
} from "../types";

export const PLAYER_EVENT_NAME = "player:event";
export const CINEMA_ACTIVITY_EVENT = "cinema:activity";
export type CinemaActivity = "move" | "doubleClick";

export const nativeApi = {
  // Movies / library
  pickMovieFile: (): Promise<string | null> => invoke<string | null>("pick_movie_file"),
  importMovie: (path: string): Promise<LibraryMovie> => invoke<LibraryMovie>("import_movie", { path }),
  listMovies: (): Promise<LibraryMovie[]> => invoke<LibraryMovie[]>("movies_list"),
  removeMovie: (id: number): Promise<void> => invoke<void>("remove_movie", { id }),

  // Settings / diagnostics
  settingsGet: (): Promise<AppSettings> => invoke<AppSettings>("settings_get"),
  settingsUpdate: (settings: AppSettings): Promise<AppSettings> =>
    invoke<AppSettings>("settings_update", { settings }),
  appDiagnostics: (): Promise<Diagnostics> => invoke<Diagnostics>("app_diagnostics"),

  // Player
  playerState: (): Promise<PlayerState> => invoke<PlayerState>("player_state"),
  playerOpen: (movieId: number): Promise<PlayerState> => invoke<PlayerState>("player_open", { movieId }),
  playerClose: (): Promise<void> => invoke<void>("player_close"),
  playerPlay: (): Promise<void> => invoke<void>("player_play"),
  playerPause: (): Promise<void> => invoke<void>("player_pause"),
  playerTogglePause: (): Promise<boolean> => invoke<boolean>("player_toggle_pause"),
  playerSeek: (positionMs: number): Promise<void> => invoke<void>("player_seek", { positionMs }),
  playerSetSpeed: (speed: number): Promise<void> => invoke<void>("player_set_speed", { speed }),
  playerSetVolume: (volume: number): Promise<void> => invoke<void>("player_set_volume", { volume }),
  playerSetSubtitleVisibility: (visible: boolean): Promise<void> =>
    invoke<void>("player_set_subtitle_visibility", { visible }),
  playerSelectSubtitle: (trackId: number | null): Promise<void> =>
    invoke<void>("player_select_subtitle", { trackId }),
  playerSelectAudio: (trackId: number): Promise<void> =>
    invoke<void>("player_select_audio", { trackId }),
  playerSetCinemaSubtitleStyle: (style: CinemaSubtitleStyle): Promise<void> =>
    invoke<void>("player_set_cinema_subtitle_style", { style }),
  playerSetCinemaDisplay: (display: CinemaDisplay): Promise<void> =>
    invoke<void>("player_set_cinema_display", { display }),
  /** Enables or disables the native cursor watcher used by Cinema Mode. */
  cinemaMouseWatch: (active: boolean): Promise<void> =>
    invoke<void>("cinema_mouse_watch", { active }),
  playerAddSubtitle: (path: string): Promise<void> => invoke<void>("player_add_subtitle", { path }),
  pickSubtitleFile: (): Promise<string | null> => invoke<string | null>("pick_subtitle_file"),
  /** Arms (or clears with null) the sentence-end auto-pause boundary. Returns the gate token. */
  playerSetPauseAt: (targetMs: number | null): Promise<number> =>
    invoke<number>("player_set_pause_at", { targetMs }),
  /** Shifts MPV-drawn subtitles in seconds (positive = later). */
  playerSetSubtitleDelay: (seconds: number): Promise<void> =>
    invoke<void>("player_set_subtitle_delay", { seconds }),
  playerReloadSubtitle: (): Promise<void> => invoke<void>("player_reload_subtitle"),
  playerRemoveSubtitle: (trackId: number): Promise<void> =>
    invoke<void>("player_remove_subtitle", { trackId }),
  playerSetBounds: (bounds: VideoBounds): Promise<void> =>
    invoke<void>("player_set_bounds", {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
    }),
  setFullscreen: (enabled: boolean): Promise<boolean> => invoke<boolean>("set_fullscreen", { enabled }),
  /** Hides or restores the native MPV surface while an HTML dialog covers the video area. */
  playerSetSurfaceVisible: (visible: boolean): Promise<void> =>
    invoke<void>("player_set_surface_visible", { visible }),

  // Subtitles backend (Python/FastAPI sidecar): parsing, segments, offset.
  subtitleBackendInfo: (): Promise<SubtitleBackendInfo> => invoke<SubtitleBackendInfo>("subtitle_backend_info"),

  // Events
  onPlayerEvent: (handler: (event: PlayerEvent) => void): Promise<UnlistenFn> =>
    listen<PlayerEvent>(PLAYER_EVENT_NAME, (event) => handler(event.payload)),
  /** Mouse activity over the native video surface in Cinema Mode. */
  onCinemaActivity: (handler: (activity: CinemaActivity) => void): Promise<UnlistenFn> =>
    listen<CinemaActivity>(CINEMA_ACTIVITY_EVENT, (event) => handler(event.payload)),
};
