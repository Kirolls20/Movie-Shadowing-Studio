export type Theme = "dark" | "light";

export type SubtitlePanelPosition = "right" | "bottom";
export type SubtitleDisplayMode = "cinema" | "learning";
export type SubtitlePosition = "top" | "bottom";

export interface AppSettings {
  theme: Theme;
  defaultPlaybackSpeed: number;
  lastOpenedMovieId: number | null;
  mpvPath: string | null;
  subtitleLanguage: string;
  // Subtitle study panel appearance (Milestone 3).
  subtitlePanelHeight: number;
  subtitlePanelPosition: SubtitlePanelPosition;
  subtitleFontSize: number;
  subtitleTextColor: string;
  subtitleBackgroundOpacity: number;
  subtitleHighlightColor: string;
  subtitleAutoScroll: boolean;
  // Subtitle presentation (Milestone 4).
  subtitleMode: SubtitleDisplayMode;
  subtitlePanelVisible: boolean;
  subtitleFontFamily: string;
  subtitlePosition: SubtitlePosition;
  /** Maximum subtitle width as a percentage of the video area (40 - 100). */
  subtitleMaxWidth: number;
  defaultSubtitlePlaybackMode: SubtitlePlaybackMode;
  defaultRepeatCount: number;
  /** Shadow mode: time to speak, in percent of the sentence length. */
  shadowPausePercent: number;
  shadowAutoNext: boolean;
  shadowRecord: boolean;
  // Cinema watching preferences (Milestone 5).
  volume: number;
  seekStepSeconds: number;
  pauseOnMinimize: boolean;
  cinemaSubtitleFontSize: number;
  cinemaSubtitleFontFamily: string;
  cinemaSubtitleTextColor: string;
  cinemaSubtitleBackgroundOpacity: number;
  cinemaSubtitleVerticalPosition: number;
  cinemaSubtitleMaxWidth: number;
  cinemaDisplayMode: CinemaDisplayMode;
  /** Detect and crop encoded black borders when a movie opens. */
  cinemaAutoCrop: boolean;
  /** Spoken language for live subtitles, or "auto". */
  liveSubtitleLanguage: string;
  liveSubtitleQuality: "accurate" | "fast";
  windowWidth: number;
  windowHeight: number;
  windowMaximized: boolean;
}

/** Subtitles made from the movie's sound while it plays. */
export interface LiveSubtitleStatus {
  state: "off" | "starting" | "active" | "error";
  language: string | null;
  /** Model in use; "fast" when memory is too low for "accurate". */
  quality: "accurate" | "fast" | null;
  /** This PC cannot keep up at the current speed. */
  behind: boolean;
  message: string | null;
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

/** A subtitle track of the open movie (embedded or external file). */
export interface SubtitleTrack {
  /** MPV track id, used to select the track. */
  id: number;
  title: string | null;
  lang: string | null;
  external: boolean;
  forced: boolean;
  default: boolean;
  selected: boolean;
  /** File name of an external subtitle file, without its folder. */
  fileName: string | null;
  /** Full path of an external subtitle file, when available. */
  externalFilename: string | null;
  codec: string | null;
}

/** An audio track of the open movie (embedded or external). */
export interface AudioTrack {
  id: number;
  title: string | null;
  lang: string | null;
  codec: string | null;
  channels: number | null;
  default: boolean;
  selected: boolean;
  external: boolean;
}

/** Video display geometry for Cinema Mode, applied through MPV. */
export type CinemaDisplayMode = "fit" | "fill" | "stretch" | "zoom";

export interface CinemaDisplay {
  mode: CinemaDisplayMode;
  zoomPercent: number;
  panXPercent: number;
  panYPercent: number;
  cropTopPercent: number;
  cropBottomPercent: number;
  cropLeftPercent: number;
  cropRightPercent: number;
}

/** Zoom, position and crop saved for one movie. */
export interface VideoTransform extends Omit<CinemaDisplay, "mode"> {
  /** `null`: never decided, "auto": border detection, "manual": the user. */
  cropSource: "auto" | "manual" | null;
}

/** Result of looking for black borders encoded in the movie picture. */
export interface CropDetection {
  status: "found" | "none" | "uncertain";
  cropTopPercent: number;
  cropBottomPercent: number;
  cropLeftPercent: number;
  cropRightPercent: number;
  usableSamples: number;
}

/** Appearance sent to MPV for cinema subtitles drawn over the picture. */
export interface CinemaSubtitleStyle {
  fontFamily: string;
  fontSize: number;
  textColor: string;
  backgroundOpacity: number;
  verticalPosition: number;
  maxWidth: number;
}

/** An imported study subtitle file (SRT) stored by the Python backend. */
export interface SubtitleFileSummary {
  id: number;
  movieId: number;
  filePath: string;
  fileName: string;
  format: string;
  language: string | null;
  /** Subtitle timing shift in milliseconds (positive = subtitles appear later). */
  offsetMs: number;
  segmentCount: number;
  fileExists: boolean;
  /** Provider id for downloaded subtitles (for example "opensubtitles"). */
  provider: string | null;
  externalId: string | null;
  releaseName: string | null;
  /** "imported" (user file) or "downloaded" (app-managed copy). */
  source: string;
  selected: boolean;
  downloadedAt: string | null;
  fileSize: number | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * One subtitle sentence with stable identifiers for future features
 * (recording, comparison, vocabulary). Times include the file offset.
 */
export interface SubtitleSegment {
  /** Stable identifier: `<subtitleTrackId>#<sequence>`. */
  id: string;
  segmentId: string;
  movieId: number;
  /** Stable track identifier, for example `file-12`. */
  subtitleTrackId: string;
  /** Zero-based order in the subtitle file. */
  sequence: number;
  startMs: number;
  endMs: number;
  /** Times exactly as written in the SRT file (without offset). */
  sourceStartMs: number;
  sourceEndMs: number;
  /** Original subtitle text. */
  text: string;
}

export interface SubtitleFileDetail extends SubtitleFileSummary {
  segments: SubtitleSegment[];
}

/** How the sentence controller plays a selected sentence. */
export type SubtitlePlaybackMode = "single" | "repeat" | "repeatCount" | "continuous" | "shadow";

/** Sentence repetition state (owned by SubtitlePlaybackController). */
export interface SubtitlePlaybackState {
  /** Sentence the user picked. Stays selected until another sentence is picked or the user exits. */
  selectedSegmentId: string | null;
  /** Sentence that is playing now (follows playback in continuous mode). */
  activeSegmentId: string | null;
  playbackMode: SubtitlePlaybackMode;
  /** Number used by the "repeat N times" mode (1 - 10). */
  repeatCount: number;
  /** Completed plays of the selected sentence in the current session. */
  completedRepetitions: number;
  /** True while a repeating/continuous session is running. */
  isRepeating: boolean;
  /** True when playback was paused automatically at the sentence end. */
  isPausedAtSegmentEnd: boolean;
  /** Increases on every new sentence session; used to ignore stale events. */
  playbackSessionId: number;
  /** True while a sentence session is active (playing, paused mid-sentence, or repeating). */
  isSessionActive: boolean;
  /** True while MPV is paused, including a pause halfway through a sentence. */
  isPlayerPaused: boolean;
  /** Sentence shown as current: selected, playing, or the last one spoken. */
  focusSegmentId: string | null;
  /** Length of "your turn" in Shadow mode while the movie waits, otherwise null. */
  turnMs: number | null;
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
  subtitleTracks: SubtitleTrack[];
  audioTracks: AudioTrack[];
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
  | { type: "subtitleTracks"; tracks: SubtitleTrack[] }
  | { type: "audioTracks"; tracks: AudioTrack[] }
  | { type: "pauseAtReached"; token: number; positionMs: number }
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

/** A rounded hole in the video surface, relative to the surface. */
export interface VideoCutout extends VideoBounds {
  radius: number;
}

/** Video surface rectangle plus the controls floating over it (physical pixels). */
export interface SurfaceLayout extends VideoBounds {
  cutouts: VideoCutout[];
  /** Height covered by controls at the bottom; subtitles stay above it. */
  bottomInset: number;
}

export interface SubtitleBackendInfo {
  baseUrl: string;
}

// ---------------------------------------------------------------------------
// Subtitle discovery (Milestone 4)
// ---------------------------------------------------------------------------

export interface SubtitleLanguage {
  code: string;
  name: string;
  nativeName: string;
  common: boolean;
}

export interface MovieMetadata {
  movieId: number;
  title: string;
  filePath: string;
  fileName: string;
  durationMs: number | null;
  mediaType: "movie" | "episode";
  year: number | null;
  season: number | null;
  episode: number | null;
  episodeTitle: string | null;
  imdbId: string | null;
  editionTags: string[];
  releaseTags: { resolution?: string[]; source?: string[]; edition?: string[] };
  suggestedTitle: string;
  moviehash: string | null;
}

export interface SubtitleMatchInfo {
  label: string;
  score: number;
  recommended: boolean;
  reasons: string[];
  warnings: string[];
  releaseScore: number;
  exactIdentifier: boolean;
  comparison: "exact" | "strong" | "possible" | "uncertain" | string;
}

export interface SubtitleSearchResult {
  id: string;
  provider: string;
  externalId: string;
  fileId: number | null;
  language: string;
  languageName: string | null;
  releaseName: string;
  fileName: string;
  format: string;
  hearingImpaired: boolean;
  machineTranslated: boolean;
  downloadCount: number | null;
  rating: number | null;
  uploadDate: string | null;
  featureTitle: string | null;
  year: number | null;
  imdbId: string | null;
  season: number | null;
  episode: number | null;
  episodeTitle: string | null;
  durationMs: number | null;
  moviehashMatch: boolean;
  providerMetadata: Record<string, unknown>;
  match: SubtitleMatchInfo;
}

export interface SubtitleSearchResponse {
  searchId: string;
  provider: string;
  language: string;
  languageName: string;
  query: {
    title: string;
    year: number | null;
    imdbId: string | null;
    mediaType: string;
    season: number | null;
    episode: number | null;
    durationMs: number | null;
    language: string;
    provider: string;
  };
  results: SubtitleSearchResult[];
  totalCount: number;
  page: number;
  totalPages: number;
  disclaimer: string;
  generatedAt: string;
}

export interface SubtitleSearchRequest {
  movieId: number;
  language: string;
  provider?: string;
  title?: string;
  year?: number | null;
  imdbId?: string;
  mediaType?: "movie" | "episode";
  season?: number | null;
  episode?: number | null;
  episodeTitle?: string;
  edition?: string;
  durationMs?: number | null;
  preferHearingImpaired?: boolean;
  page?: number;
  sortBy?: SubtitleSort;
}

export type SubtitleSort = "best" | "language" | "compatibility" | "downloads";

export interface SubtitlePlaybackInfo {
  filePath: string;
  offsetMs: number;
  subDelaySeconds: number;
  language: string | null;
  format: string;
  playable: boolean;
  segmentsAvailable: boolean;
}

export interface SubtitleDownloadResponse {
  file: SubtitleFileDetail;
  alreadyDownloaded: boolean;
  remainingDownloads: number | null;
  resetTime: string | null;
  message: string | null;
  playback: SubtitlePlaybackInfo;
}

export interface SubtitleProviderStatus {
  provider: string;
  displayName: string;
  configured: boolean;
  hasAccount: boolean;
  apiKeySet: boolean;
  username: string | null;
  requirements: string;
  signupUrl: string;
}

export interface SubtitleSetup {
  providers: SubtitleProviderStatus[];
  defaultProvider: string;
  credentialStorage: string;
}

export interface SubtitlePreferences {
  searchLanguage: string;
  preferHearingImpaired: boolean;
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

/** A word or phrase saved from a movie line. */
export interface VocabularyEntry {
  id: number;
  text: string;
  /** Meaning written by the learner. */
  note: string;
  sentence: string;
  /** The same moment in a subtitle file of another language. */
  translation: string | null;
  /** Null when the movie was removed from the library. */
  movieId: number | null;
  movieTitle: string;
  startMs: number;
  endMs: number;
  level: number;
  reviews: number;
  dueAt: string;
  due: boolean;
  createdAt: string;
  goodDays: number;
  easyDays: number;
}

export interface NewVocabulary {
  text: string;
  note: string;
  sentence: string;
  movieId: number;
  startMs: number;
  endMs: number;
}

export interface SavedVocabulary {
  entry: VocabularyEntry;
  created: boolean;
}

export type ReviewGrade = "again" | "good" | "easy";

/** Base64 picture (JPEG) and sound (M4A) saved with a word. */
export interface SceneMedia {
  image: string | null;
  audio: string | null;
}
