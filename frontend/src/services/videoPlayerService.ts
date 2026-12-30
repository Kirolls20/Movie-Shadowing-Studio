// Typed video player abstraction. React components use this service (through
// PlayerContext), never the MPV implementation details directly.

import type {
  CinemaDisplay,
  CinemaSubtitleStyle,
  LiveSubtitleStatus,
  PlayerEvent,
  PlayerState,
  CropDetection,
  SurfaceLayout,
  VideoTransform,
} from "../types";
import { nativeApi, type CinemaActivity } from "./native";

export type PlaybackListener = (event: PlayerEvent) => void;

export class VideoPlayerService {
  private listeners = new Set<PlaybackListener>();
  private eventUnlisten: (() => void) | null = null;
  private subscribing: Promise<void> | null = null;
  private cinemaWatchQueue: Promise<void> = Promise.resolve();

  private async ensureSubscribed(): Promise<void> {
    if (this.eventUnlisten) {
      return;
    }
    if (!this.subscribing) {
      this.subscribing = nativeApi
        .onPlayerEvent((event) => {
          for (const listener of Array.from(this.listeners)) {
            listener(event);
          }
        })
        .then((unlisten) => {
          this.eventUnlisten = unlisten;
          this.subscribing = null;
        })
        .catch((error) => {
          this.subscribing = null;
          throw error;
        });
    }
    await this.subscribing;
  }

  /** Subscribes to playback events. Returns an unsubscribe function. */
  subscribe(listener: PlaybackListener): () => void {
    this.listeners.add(listener);
    void this.ensureSubscribed().catch(() => undefined);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Connects to the native player and returns its current state. */
  async init(): Promise<PlayerState> {
    await this.ensureSubscribed();
    return nativeApi.playerState();
  }

  async getState(): Promise<PlayerState> {
    return nativeApi.playerState();
  }

  /** Opens a library movie in MPV and returns the resulting player state. */
  async openMovie(movieId: number, startAtMs: number | null = null): Promise<PlayerState> {
    await this.ensureSubscribed();
    return nativeApi.playerOpen(movieId, startAtMs);
  }

  async play(): Promise<void> {
    await nativeApi.playerPlay();
  }

  async pause(): Promise<void> {
    await nativeApi.playerPause();
  }

  async togglePause(): Promise<boolean> {
    return nativeApi.playerTogglePause();
  }

  /** Stops playback and hides the video surface. */
  async stop(): Promise<void> {
    await nativeApi.playerClose();
  }

  async seek(positionMs: number): Promise<void> {
    await nativeApi.playerSeek(positionMs);
  }

  async setSpeed(speed: number): Promise<void> {
    await nativeApi.playerSetSpeed(speed);
  }

  async setVolume(volume: number): Promise<void> {
    await nativeApi.playerSetVolume(volume);
  }

  async setSubtitleVisibility(visible: boolean): Promise<void> {
    await nativeApi.playerSetSubtitleVisibility(visible);
  }

  /** Selects a subtitle track by id, or turns subtitles off with `null`. */
  /** Copies subtitles from inside the movie to an SRT file for sentence study. */
  extractEmbeddedSubtitle(trackId: number): Promise<string> {
    return nativeApi.subtitleExtractEmbedded(trackId);
  }

  /** Turns live subtitles on (again with current settings) or off. */
  async setLiveSubtitles(enabled: boolean): Promise<void> {
    await (enabled ? nativeApi.liveSubtitlesStart() : nativeApi.liveSubtitlesStop());
  }

  /** Reports the current status and every change until the result is called. */
  watchLiveSubtitles(listener: (status: LiveSubtitleStatus) => void): () => void {
    let stopped = false;
    const unlisten = nativeApi.onLiveSubtitles((status) => {
      if (!stopped) listener(status);
    });
    unlisten
      .then(() => nativeApi.liveSubtitlesStatus())
      .then((status) => {
        if (!stopped) listener(status);
      })
      .catch(() => undefined);
    return () => {
      stopped = true;
      void unlisten.then((stop) => stop()).catch(() => undefined);
    };
  }

  async selectSubtitle(trackId: number | null): Promise<void> {
    await nativeApi.playerSelectSubtitle(trackId);
  }

  /** Selects an embedded/external audio track by MPV track id. */
  async selectAudio(trackId: number): Promise<void> {
    await nativeApi.playerSelectAudio(trackId);
  }

  /** Applies cinema subtitle appearance to MPV (drawn over the picture). */
  async applyCinemaSubtitleStyle(style: CinemaSubtitleStyle): Promise<void> {
    await nativeApi.playerSetCinemaSubtitleStyle(style);
  }

  /** Applies the cinema display mode (Fit, Fill Screen, Stretch, Zoom),
   * pan offset and manual crop of encoded black borders through MPV. */
  async applyCinemaDisplay(display: CinemaDisplay): Promise<void> {
    await nativeApi.playerSetCinemaDisplay(display);
  }

  /** Enables or disables cursor activity events over the native video.
   * Calls are serialized so fast mount/unmount/mount cycles (for example
   * React StrictMode in development) always leave the watcher in the last
   * requested state. */
  async setCinemaMouseWatch(active: boolean): Promise<void> {
    this.cinemaWatchQueue = this.cinemaWatchQueue
      .then(() => nativeApi.cinemaMouseWatch(active))
      .catch(() => undefined);
    await this.cinemaWatchQueue;
  }

  /** Subscribes to mouse activity over the native video surface. */
  async onCinemaActivity(handler: (activity: CinemaActivity) => void): Promise<() => void> {
    return nativeApi.onCinemaActivity(handler);
  }

  /** Loads an external subtitle file (SRT, ASS, SSA, VTT, SUB) and selects it. */
  async addSubtitleFile(path: string): Promise<void> {
    await nativeApi.playerAddSubtitle(path);
  }

  /** Opens the subtitle file picker. Returns `null` when the user cancels. */
  async pickSubtitleFile(): Promise<string | null> {
    return nativeApi.pickSubtitleFile();
  }

  /**
   * Arms the sentence-end auto-pause boundary in media milliseconds.
   * `null` clears it. Returns the gate token reported in `pauseAtReached`.
   */
  async setPauseAt(targetMs: number | null): Promise<number> {
    return nativeApi.playerSetPauseAt(targetMs);
  }

  /** Shifts MPV-drawn subtitles in seconds (positive = subtitles appear later). */
  async setSubtitleDelay(seconds: number): Promise<void> {
    await nativeApi.playerSetSubtitleDelay(seconds);
  }

  /** Re-reads the current external subtitle file from disk. */
  async reloadSubtitle(): Promise<void> {
    await nativeApi.playerReloadSubtitle();
  }

  /** Removes a subtitle track (external subtitle files added by the app). */
  async removeSubtitle(trackId: number): Promise<void> {
    await nativeApi.playerRemoveSubtitle(trackId);
  }

  async getPosition(): Promise<number> {
    const state = await nativeApi.playerState();
    return state.positionMs;
  }

  async getDuration(): Promise<number | null> {
    const state = await nativeApi.playerState();
    return state.durationMs;
  }

  /** Places the native video surface and the holes for floating controls. */
  async setSurfaceLayout(layout: SurfaceLayout): Promise<void> {
    await nativeApi.playerSetSurfaceLayout(layout);
  }

  /** Zoom, position and crop saved for a movie. */
  async getVideoTransform(movieId: number): Promise<VideoTransform> {
    return nativeApi.videoTransformGet(movieId);
  }

  async saveVideoTransform(movieId: number, transform: VideoTransform): Promise<void> {
    await nativeApi.videoTransformSave(movieId, transform);
  }

  /** Looks for encoded black borders in the open movie (takes a few seconds). */
  async detectBlackBars(movieId: number): Promise<CropDetection> {
    return nativeApi.videoDetectBlackBars(movieId);
  }

  async setFullscreen(enabled: boolean): Promise<boolean> {
    return nativeApi.setFullscreen(enabled);
  }

  /** Hides or restores the native video surface for HTML dialogs over the video area. */
  async setSurfaceVisible(visible: boolean): Promise<void> {
    await nativeApi.playerSetSurfaceVisible(visible);
  }

  /** Removes listeners and stops the native player safely. */
  async dispose(): Promise<void> {
    this.listeners.clear();
    if (this.eventUnlisten) {
      this.eventUnlisten();
      this.eventUnlisten = null;
    }
    await nativeApi.playerClose().catch(() => undefined);
  }
}

export const videoPlayerService = new VideoPlayerService();
