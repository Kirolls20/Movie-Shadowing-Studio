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
  LiveSubtitleStatus,
  NewVocabulary,
  PlayerEvent,
  PlayerState,
  ReviewGrade,
  SavedVocabulary,
  SceneMedia,
  SubtitleBackendInfo,
  CropDetection,
  SurfaceLayout,
  VideoTransform,
  VocabularyEntry,
} from "../types";

export const PLAYER_EVENT_NAME = "player:event";
export const LIVE_SUBTITLES_EVENT = "live-subtitles:status";
export const CINEMA_ACTIVITY_EVENT = "cinema:activity";
export type CinemaActivity = "move" | "doubleClick";

export const nativeApi = {
  // Movies / library
  pickMovieFile: (): Promise<string | null> => invoke<string | null>("pick_movie_file"),
  importMovie: (path: string): Promise<LibraryMovie> => invoke<LibraryMovie>("import_movie", { path }),
  listMovies: (): Promise<LibraryMovie[]> => invoke<LibraryMovie[]>("movies_list"),
  removeMovie: (id: number): Promise<void> => invoke<void>("remove_movie", { id }),

  // Vocabulary
  vocabularyList: (): Promise<VocabularyEntry[]> => invoke<VocabularyEntry[]>("vocabulary_list"),
  vocabularyAdd: (item: NewVocabulary): Promise<SavedVocabulary> =>
    invoke<SavedVocabulary>("vocabulary_add", { item }),
  vocabularySetNote: (id: number, note: string): Promise<VocabularyEntry> =>
    invoke<VocabularyEntry>("vocabulary_set_note", { id, note }),
  vocabularyReview: (id: number, grade: ReviewGrade): Promise<VocabularyEntry> =>
    invoke<VocabularyEntry>("vocabulary_review", { id, grade }),
  vocabularyRemove: (id: number): Promise<void> => invoke<void>("vocabulary_remove", { id }),
  vocabularyScene: (id: number): Promise<SceneMedia> => invoke<SceneMedia>("vocabulary_scene", { id }),

  // Settings / diagnostics
  settingsGet: (): Promise<AppSettings> => invoke<AppSettings>("settings_get"),
  settingsUpdate: (settings: AppSettings): Promise<AppSettings> =>
    invoke<AppSettings>("settings_update", { settings }),
  appDiagnostics: (): Promise<Diagnostics> => invoke<Diagnostics>("app_diagnostics"),

  // Player
  playerState: (): Promise<PlayerState> => invoke<PlayerState>("player_state"),
  playerOpen: (movieId: number, startAtMs: number | null = null): Promise<PlayerState> =>
    invoke<PlayerState>("player_open", { movieId, startAtMs }),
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
  playerSetSurfaceLayout: (layout: SurfaceLayout): Promise<void> =>
    invoke<void>("player_set_surface_layout", { layout }),
  videoTransformGet: (movieId: number): Promise<VideoTransform> =>
    invoke<VideoTransform>("video_transform_get", { movieId }),
  videoTransformSave: (movieId: number, transform: VideoTransform): Promise<void> =>
    invoke<void>("video_transform_save", { movieId, transform }),
  videoDetectBlackBars: (movieId: number): Promise<CropDetection> =>
    invoke<CropDetection>("video_detect_black_bars", { movieId }),
  setFullscreen: (enabled: boolean): Promise<boolean> => invoke<boolean>("set_fullscreen", { enabled }),
  /** Hides or restores the native MPV surface while an HTML dialog covers the video area. */
  playerSetSurfaceVisible: (visible: boolean): Promise<void> =>
    invoke<void>("player_set_surface_visible", { visible }),

  // Subtitles backend (Python/FastAPI sidecar): parsing, segments, offset.
  subtitleBackendInfo: (): Promise<SubtitleBackendInfo> => invoke<SubtitleBackendInfo>("subtitle_backend_info"),

  /** Copies a text subtitle track out of the movie; resolves to an SRT path. */
  subtitleExtractEmbedded: (trackId: number): Promise<string> =>
    invoke<string>("subtitle_extract_embedded", { trackId }),

  // Live subtitles: made from the movie's own audio while it plays.
  liveSubtitlesStart: (): Promise<void> => invoke<void>("live_subtitles_start"),
  liveSubtitlesStop: (): Promise<void> => invoke<void>("live_subtitles_stop"),
  liveSubtitlesStatus: (): Promise<LiveSubtitleStatus> =>
    invoke<LiveSubtitleStatus>("live_subtitles_status"),

  // Events
  onLiveSubtitles: (handler: (status: LiveSubtitleStatus) => void): Promise<UnlistenFn> =>
    listen<LiveSubtitleStatus>(LIVE_SUBTITLES_EVENT, (event) => handler(event.payload)),
  onPlayerEvent: (handler: (event: PlayerEvent) => void): Promise<UnlistenFn> =>
    listen<PlayerEvent>(PLAYER_EVENT_NAME, (event) => handler(event.payload)),
  /** Mouse activity over the native video surface in Cinema Mode. */
  onCinemaActivity: (handler: (activity: CinemaActivity) => void): Promise<UnlistenFn> =>
    listen<CinemaActivity>(CINEMA_ACTIVITY_EVENT, (event) => handler(event.payload)),
};
