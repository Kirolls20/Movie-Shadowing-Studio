// Centralized native API layer.
// Every Tauri command and event is wrapped here with types. Page components
// never call `invoke` or `listen` directly.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AppSettings,
  Diagnostics,
  LibraryMovie,
  PlayerEvent,
  PlayerState,
  VideoBounds,
} from "../types";

export const PLAYER_EVENT_NAME = "player:event";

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
  playerSetBounds: (bounds: VideoBounds): Promise<void> =>
    invoke<void>("player_set_bounds", {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
    }),
  setFullscreen: (enabled: boolean): Promise<boolean> => invoke<boolean>("set_fullscreen", { enabled }),

  // Events
  onPlayerEvent: (handler: (event: PlayerEvent) => void): Promise<UnlistenFn> =>
    listen<PlayerEvent>(PLAYER_EVENT_NAME, (event) => handler(event.payload)),
};
