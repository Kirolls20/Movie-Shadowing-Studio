// Typed video player abstraction. React components use this service (through
// PlayerContext), never the MPV implementation details directly.

import type { PlayerEvent, PlayerState, VideoBounds } from "../types";
import { nativeApi } from "./native";

export type PlaybackListener = (event: PlayerEvent) => void;

export class VideoPlayerService {
  private listeners = new Set<PlaybackListener>();
  private eventUnlisten: (() => void) | null = null;
  private subscribing: Promise<void> | null = null;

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
  async openMovie(movieId: number): Promise<PlayerState> {
    await this.ensureSubscribed();
    return nativeApi.playerOpen(movieId);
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

  async getPosition(): Promise<number> {
    const state = await nativeApi.playerState();
    return state.positionMs;
  }

  async getDuration(): Promise<number | null> {
    const state = await nativeApi.playerState();
    return state.durationMs;
  }

  async setVideoBounds(bounds: VideoBounds): Promise<void> {
    await nativeApi.playerSetBounds(bounds);
  }

  async setFullscreen(enabled: boolean): Promise<boolean> {
    return nativeApi.setFullscreen(enabled);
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
