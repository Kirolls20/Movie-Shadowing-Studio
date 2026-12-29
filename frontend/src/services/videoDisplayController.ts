import type {
  CinemaDisplay,
  CinemaDisplayMode,
  CropDetection,
  VideoTransform,
} from "../types";

export const DEFAULT_TRANSFORM: VideoTransform = {
  zoomPercent: 100,
  panXPercent: 0,
  panYPercent: 0,
  cropTopPercent: 0,
  cropBottomPercent: 0,
  cropLeftPercent: 0,
  cropRightPercent: 0,
  cropSource: null,
};

/** Zoom used when Zoom mode is chosen for a movie without its own zoom yet. */
export const INITIAL_ZOOM_PERCENT = 115;

export type DetectionStatus = "idle" | "running" | "failed" | CropDetection["status"];

export interface VideoDisplayState {
  transform: VideoTransform;
  detection: DetectionStatus;
}

export type CropEdges = Partial<
  Pick<
    VideoTransform,
    "cropTopPercent" | "cropBottomPercent" | "cropLeftPercent" | "cropRightPercent"
  >
>;

/** The parts of VideoPlayerService used here (replaceable in tests). */
export interface VideoDisplayPlayer {
  applyCinemaDisplay(display: CinemaDisplay): Promise<void>;
  getVideoTransform(movieId: number): Promise<VideoTransform>;
  saveVideoTransform(movieId: number, transform: VideoTransform): Promise<void>;
  detectBlackBars(movieId: number): Promise<CropDetection>;
}

const NO_CROP = {
  cropTopPercent: 0,
  cropBottomPercent: 0,
  cropLeftPercent: 0,
  cropRightPercent: 0,
} as const;

/**
 * Display choices of the open movie. The mode is a general preference owned by
 * Settings; zoom, position and crop belong to one movie. All changes go to MPV
 * through VideoPlayerService and never pause, seek or reload the movie.
 */
export class VideoDisplayController {
  private state: VideoDisplayState = { transform: DEFAULT_TRANSFORM, detection: "idle" };
  private readonly listeners = new Set<() => void>();
  private movieId: number | null = null;
  private mode: CinemaDisplayMode | null = null;
  private loaded = false;
  private applying = false;
  private applyAgain = false;

  constructor(private readonly player: VideoDisplayPlayer) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getState = (): VideoDisplayState => this.state;

  /** Loads the saved adjustments of a movie. Rust has applied them on open. */
  async setMovie(movieId: number | null): Promise<void> {
    if (this.movieId === movieId) return;
    this.movieId = movieId;
    this.loaded = false;
    this.update({ transform: DEFAULT_TRANSFORM, detection: "idle" });
    if (movieId == null) return;
    const transform = await this.player.getVideoTransform(movieId).catch(() => DEFAULT_TRANSFORM);
    if (this.movieId !== movieId) return;
    this.loaded = true;
    this.update({ transform });
    this.apply();
  }

  setDisplayMode(mode: CinemaDisplayMode): void {
    if (this.mode === mode) return;
    const chosenByUser = this.mode != null;
    this.mode = mode;
    if (chosenByUser && mode === "zoom" && this.loaded && this.state.transform.zoomPercent <= 100) {
      this.change({ zoomPercent: INITIAL_ZOOM_PERCENT }, true);
    } else {
      this.apply();
    }
  }

  /** `save: false` previews a value while a slider is being dragged. */
  setZoomLevel(zoomPercent: number, save = true): void {
    this.change({ zoomPercent }, save);
  }

  setVideoPosition(position: { panXPercent?: number; panYPercent?: number }, save = true): void {
    this.change(position, save);
  }

  setCrop(edges: CropEdges, save = true): void {
    this.change({ ...edges, cropSource: "manual" }, save);
  }

  clearCrop(): void {
    // "manual" also keeps automatic detection from cropping this movie again.
    this.change({ ...NO_CROP, cropSource: "manual" }, true);
    this.update({ detection: "idle" });
  }

  /** Zoom and position back to the untouched picture; the crop is kept. */
  resetVideoTransform(): void {
    this.change({ zoomPercent: 100, panXPercent: 0, panYPercent: 0 }, true);
  }

  resetAll(): void {
    this.change({ ...DEFAULT_TRANSFORM, cropSource: "manual" }, true);
    this.update({ detection: "idle" });
  }

  /** Removes a crop that was set automatically (the option was turned off). */
  dropAutomaticCrop(): void {
    if (this.state.transform.cropSource !== "auto") return;
    this.change({ ...NO_CROP, cropSource: null }, true);
    this.update({ detection: "idle" });
  }

  /** The option was turned on: check this movie unless it already has a crop. */
  startAutomaticCrop(): void {
    const { transform } = this.state;
    const cropped = Object.keys(NO_CROP).some((edge) => transform[edge as keyof typeof NO_CROP] > 0);
    if (!cropped) void this.detectBlackBars("auto");
  }

  /** Automatic detection runs once per movie and never over a user decision. */
  needsAutomaticDetection(): boolean {
    return (
      this.loaded && this.state.transform.cropSource == null && this.state.detection === "idle"
    );
  }

  async detectBlackBars(source: "auto" | "manual"): Promise<void> {
    const movieId = this.movieId;
    if (movieId == null || !this.loaded || this.state.detection === "running") return;
    const before = this.state.transform;
    this.update({ detection: "running" });
    let result: CropDetection;
    try {
      result = await this.player.detectBlackBars(movieId);
    } catch {
      if (this.movieId === movieId) this.update({ detection: "failed" });
      return;
    }
    if (this.movieId !== movieId) return;
    // The user adjusted the crop while the movie was analysed: keep that.
    if (this.state.transform.cropSource !== before.cropSource) {
      this.update({ detection: "idle" });
      return;
    }
    if (result.status === "found") {
      this.change(
        {
          cropTopPercent: result.cropTopPercent,
          cropBottomPercent: result.cropBottomPercent,
          cropLeftPercent: result.cropLeftPercent,
          cropRightPercent: result.cropRightPercent,
          cropSource: source,
        },
        true,
      );
    } else if (source === "auto") {
      // Remember the answer so the movie is not analysed on every open.
      this.change({ cropSource: "auto" }, true);
    }
    this.update({ detection: result.status });
  }

  private change(patch: Partial<VideoTransform>, save: boolean): void {
    const movieId = this.movieId;
    if (movieId == null || !this.loaded) return;
    this.update({ transform: { ...this.state.transform, ...patch } });
    this.apply();
    if (save) {
      void this.player.saveVideoTransform(movieId, this.state.transform).catch(() => undefined);
    }
  }

  /** One command at a time; a burst of slider values ends with the latest. */
  private apply(): void {
    if (!this.loaded || this.mode == null) return;
    if (this.applying) {
      this.applyAgain = true;
      return;
    }
    this.applying = true;
    const { cropSource: _source, ...geometry } = this.state.transform;
    void this.player
      .applyCinemaDisplay({ mode: this.mode, ...geometry })
      .catch(() => undefined)
      .finally(() => {
        this.applying = false;
        if (this.applyAgain) {
          this.applyAgain = false;
          this.apply();
        }
      });
  }

  private update(patch: Partial<VideoDisplayState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener());
  }
}
