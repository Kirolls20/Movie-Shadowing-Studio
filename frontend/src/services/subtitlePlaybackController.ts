// SubtitlePlaybackController: sentence-by-sentence playback logic.
//
// It is framework-free and testable. MPV is the clock: the controller arms an
// auto-pause boundary in Rust (`setPauseAt(endMs)`), MPV pauses itself when the
// real playback position reaches the boundary, and Rust reports the boundary
// with `pauseAtReached { token }`. Every sentence session gets a new
// `playbackSessionId`; every armed boundary gets a gate token. A stale event
// (old token or old session) can never pause or replay a newer selection.
//
// All native calls are serialized on one promise chain, and queued work checks
// whether its session is still current after every `await`, so rapid clicking
// cannot interleave seeks and plays.

import type {
  PlayerEvent,
  SubtitlePlaybackMode,
  SubtitlePlaybackState,
  SubtitleSegment,
} from "../types";

/** The player operations the controller needs (implemented by VideoPlayerService). */
export interface SentencePlayerPort {
  pause(): Promise<void>;
  play(): Promise<void>;
  seek(positionMs: number): Promise<void>;
  /** Arms (or clears with `null`) the auto-pause boundary. Returns the gate token. */
  setPauseAt(targetMs: number | null): Promise<number>;
}

export const MIN_REPEAT_COUNT = 2;
export const MAX_REPEAT_COUNT = 10;
export const DEFAULT_REPEAT_COUNT = 3;

/** A larger jump between two position reports counts as a seek. */
const SEEK_JUMP_MS = 2000;

export const INITIAL_SUBTITLE_PLAYBACK_STATE: SubtitlePlaybackState = {
  selectedSegmentId: null,
  activeSegmentId: null,
  playbackMode: "single",
  repeatCount: DEFAULT_REPEAT_COUNT,
  completedRepetitions: 0,
  isRepeating: false,
  isPausedAtSegmentEnd: false,
  playbackSessionId: 0,
  isSessionActive: false,
  isPlayerPaused: false,
};

type Listener = (state: SubtitlePlaybackState) => void;

export class SubtitlePlaybackController {
  private segments: SubtitleSegment[] = [];
  private state: SubtitlePlaybackState = { ...INITIAL_SUBTITLE_PLAYBACK_STATE };
  private listeners = new Set<Listener>();

  /** Token of the currently armed boundary (0 = none). */
  private gateToken = 0;
  /** Media time of the currently armed boundary. */
  private armedTargetMs: number | null = null;
  /** Target of the controller's own seek until MPV reports a position near it. */
  private pendingSeekMs: number | null = null;
  /** Current session number; bumped on every new selection or cancel. */
  private session = 0;
  /** Serializes native calls so rapid clicking cannot interleave seeks/plays. */
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly port: SentencePlayerPort) {}

  // -------------------------------------------------------------------------
  // State access
  // -------------------------------------------------------------------------

  getState(): SubtitlePlaybackState {
    return this.state;
  }

  setSegments(segments: SubtitleSegment[]): void {
    // Listeners are not notified: the playback state itself does not change.
    this.segments = [...segments];
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private update(patch: Partial<SubtitlePlaybackState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of Array.from(this.listeners)) {
      listener(this.state);
    }
  }

  private segmentById(id: string | null): SubtitleSegment | null {
    if (id == null) return null;
    return this.segments.find((segment) => segment.id === id) ?? null;
  }

  private indexOf(id: string | null): number {
    if (id == null) return -1;
    return this.segments.findIndex((segment) => segment.id === id);
  }

  private selectedSegment(): SubtitleSegment | null {
    return this.segmentById(this.state.selectedSegmentId) ?? this.segmentById(this.state.activeSegmentId);
  }

  // -------------------------------------------------------------------------
  // Native call serialization
  // -------------------------------------------------------------------------

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.chain.then(task, task);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async safe<T>(action: () => Promise<T>, fallback: T): Promise<T> {
    try {
      return await action();
    } catch {
      // Player closed or not ready: sentence actions are best-effort.
      return fallback;
    }
  }

  /**
   * Starts one play-through of `segment`:
   *   arm the auto-pause boundary, seek to the start, play.
   * The boundary is the sentence end, except in continuous mode where it is
   * the end of the last sentence. If a newer session starts before this one
   * finishes, the remaining steps are skipped. Any native error while the
   * session is cancelled is handled by the newer session.
   */
  private startPlayback(segment: SubtitleSegment, boundaryMs: number, generation: number): Promise<void> {
    return this.enqueue(async () => {
      if (generation !== this.session) return;
      const token = await this.safe(() => this.port.setPauseAt(boundaryMs), 0);
      if (generation !== this.session) return;
      this.gateToken = token;
      this.armedTargetMs = boundaryMs;
      // Expect this jump, so it is not mistaken for a manual seek.
      this.pendingSeekMs = segment.startMs;
      const sought = await this.safe(async () => {
        await this.port.seek(segment.startMs);
        return true;
      }, false);
      if (!sought) this.pendingSeekMs = null;
      if (generation !== this.session) return;
      await this.safe(() => this.port.play(), undefined);
    });
  }

  // -------------------------------------------------------------------------
  // User actions
  // -------------------------------------------------------------------------

  /** Plays a sentence from its start. A new session begins (old events are stale). */
  selectSegment(segmentId: string): Promise<void> {
    const segment = this.segmentById(segmentId);
    if (!segment) {
      return Promise.resolve();
    }
    this.session += 1;
    const generation = this.session;
    const mode = this.state.playbackMode;
    const boundary = mode === "continuous" ? this.lastSegmentEnd() : segment.endMs;
    this.armedTargetMs = boundary;
    this.update({
      selectedSegmentId: segment.id,
      activeSegmentId: segment.id,
      completedRepetitions: 0,
      isRepeating: mode !== "single",
      isPausedAtSegmentEnd: false,
      playbackSessionId: generation,
      isSessionActive: true,
    });
    return this.startPlayback(segment, boundary, generation);
  }

  private lastSegmentEnd(): number {
    if (this.segments.length === 0) return 0;
    return this.segments[this.segments.length - 1].endMs;
  }

  /** Replays the selected sentence from its start (new session, counters reset). */
  replay(): Promise<void> {
    const segment = this.selectedSegment();
    if (!segment) {
      return Promise.resolve();
    }
    return this.selectSegment(segment.id);
  }

  /**
   * Toolbar "Play sentence": resumes a paused sentence in place, or starts
   * the selected sentence again when it is paused at its end / not active.
   */
  playSelected(): Promise<void> {
    const segment = this.selectedSegment();
    if (!segment) {
      return Promise.resolve();
    }
    if (this.state.isSessionActive && !this.state.isPausedAtSegmentEnd) {
      // Paused halfway through (or already playing): just resume.
      return this.enqueue(async () => {
        await this.safe(() => this.port.play(), undefined);
      });
    }
    return this.selectSegment(segment.id);
  }

  /** Pauses playback. The armed boundary stays, so resuming still stops at the sentence end. */
  pausePlayback(): Promise<void> {
    return this.enqueue(async () => {
      await this.safe(() => this.port.pause(), undefined);
    });
  }

  /** Space key and Play button: pause a playing sentence, otherwise resume or play it. */
  togglePlayPause(): Promise<void> {
    const segment = this.selectedSegment();
    if (!segment) {
      return Promise.resolve();
    }
    if (
      this.state.isSessionActive &&
      !this.state.isPausedAtSegmentEnd &&
      !this.state.isPlayerPaused
    ) {
      return this.pausePlayback();
    }
    return this.playSelected();
  }

  previous(): Promise<void> {
    if (this.segments.length === 0) return Promise.resolve();
    const current = this.indexOf(this.state.selectedSegmentId ?? this.state.activeSegmentId);
    const target = current < 0 ? this.segments.length - 1 : Math.max(0, current - 1);
    return this.selectSegment(this.segments[target].id);
  }

  next(): Promise<void> {
    if (this.segments.length === 0) return Promise.resolve();
    const current = this.indexOf(this.state.selectedSegmentId ?? this.state.activeSegmentId);
    const target = current < 0 ? 0 : Math.min(this.segments.length - 1, current + 1);
    return this.selectSegment(this.segments[target].id);
  }

  setMode(mode: SubtitlePlaybackMode): void {
    if (mode === this.state.playbackMode) return;
    this.update({
      playbackMode: mode,
      isRepeating: this.state.isSessionActive && mode !== "single",
    });
  }

  setRepeatCount(count: number): void {
    const clamped = Math.min(MAX_REPEAT_COUNT, Math.max(MIN_REPEAT_COUNT, Math.round(count)));
    this.update({ repeatCount: clamped });
  }

  /** "Repeat" toggle (R): switches between single play and repeat indefinitely. */
  toggleRepeat(): void {
    this.setMode(this.state.playbackMode === "single" ? "repeat" : "single");
  }

  /**
   * Cancels the running sentence session (auto-pause and repeat) but keeps the
   * selection. Used when the subtitle timing changes (offset, reload).
   */
  cancelSession(): Promise<void> {
    this.session += 1;
    this.gateToken = 0;
    this.armedTargetMs = null;
    if (this.state.isSessionActive || this.state.isRepeating || this.state.isPausedAtSegmentEnd) {
      this.update({
        isRepeating: false,
        isPausedAtSegmentEnd: false,
        isSessionActive: false,
        completedRepetitions: 0,
      });
    }
    return this.enqueue(async () => {
      await this.safe(() => this.port.setPauseAt(null), 0);
    });
  }

  /**
   * The user moved the playback position by hand (seek bar, Shift+arrows).
   * Sentence repetition stops; the selected sentence stays highlighted and the
   * active highlight follows the new position.
   */
  onManualSeek(positionMs: number): Promise<void> {
    this.session += 1;
    this.gateToken = 0;
    this.armedTargetMs = null;
    const current = this.segmentAt(positionMs);
    this.update({
      activeSegmentId: current?.id ?? null,
      isRepeating: false,
      isPausedAtSegmentEnd: false,
      isSessionActive: false,
      completedRepetitions: 0,
    });
    return this.enqueue(async () => {
      await this.safe(() => this.port.setPauseAt(null), 0);
    });
  }

  /** Exits sentence repetition mode: clears the selection, the gate and the counters. */
  exit(): Promise<void> {
    this.session += 1;
    this.gateToken = 0;
    this.armedTargetMs = null;
    this.update({
      selectedSegmentId: null,
      activeSegmentId: null,
      isRepeating: false,
      isPausedAtSegmentEnd: false,
      isSessionActive: false,
      completedRepetitions: 0,
    });
    return this.enqueue(async () => {
      await this.safe(() => this.port.setPauseAt(null), 0);
    });
  }

  /** Fresh movie / closed player: clears the session but keeps mode preferences. */
  reset(): void {
    this.lastTimeMs = 0;
    this.pendingSeekMs = null;
    this.session += 1;
    this.gateToken = 0;
    this.armedTargetMs = null;
    this.update({
      selectedSegmentId: null,
      activeSegmentId: null,
      isRepeating: false,
      isPausedAtSegmentEnd: false,
      isSessionActive: false,
      completedRepetitions: 0,
    });
  }

  // -------------------------------------------------------------------------
  // Player events
  // -------------------------------------------------------------------------

  private segmentAt(positionMs: number): SubtitleSegment | null {
    for (const segment of this.segments) {
      if (positionMs >= segment.startMs && positionMs < segment.endMs) {
        return segment;
      }
    }
    return null;
  }

  /** Feeds real MPV events into the sentence state machine. */
  onPlayerEvent(event: PlayerEvent): void {
    switch (event.type) {
      case "pauseAtReached":
        void this.handleBoundary(event.token);
        break;
      case "time":
        this.handleTime(event.positionMs);
        break;
      case "paused":
        if (event.paused !== this.state.isPlayerPaused) {
          this.update({ isPlayerPaused: event.paused });
        }
        break;
      case "loading":
      case "loaded":
        this.reset();
        break;
      case "endFile":
        // The movie ended (or stopped): no sentence session can continue.
        if (this.state.isSessionActive || this.state.isPausedAtSegmentEnd || this.state.isRepeating) {
          this.session += 1;
          this.gateToken = 0;
          this.armedTargetMs = null;
          this.update({
            isRepeating: false,
            isPausedAtSegmentEnd: false,
            isSessionActive: false,
          });
        }
        break;
      case "mpvExited":
      case "error":
        this.reset();
        break;
      default:
        break;
    }
  }

  private lastTimeMs = 0;

  private handleTime(positionMs: number): void {
    if (this.segments.length === 0) return;
    if (this.state.isSessionActive && this.pendingSeekMs != null) {
      // Positions from before our own seek can still arrive; skip them.
      if (Math.abs(positionMs - this.pendingSeekMs) > SEEK_JUMP_MS) return;
      this.pendingSeekMs = null;
      this.lastTimeMs = positionMs;
    }
    // Detect a manual seek during an active sentence session: a jump larger
    // than two seconds cancels repetition (the armed boundary is cleared).
    if (this.state.isSessionActive && Math.abs(positionMs - this.lastTimeMs) > SEEK_JUMP_MS && this.lastTimeMs > 0) {
      void this.onManualSeek(positionMs);
      this.lastTimeMs = positionMs;
      return;
    }
    this.lastTimeMs = positionMs;
    // While paused at a sentence end the selected sentence stays highlighted,
    // even when the pause overshoots into the next cue.
    if (this.state.isPausedAtSegmentEnd) return;
    const current = this.segmentAt(positionMs);
    if (this.state.isSessionActive) {
      // Single / repeat / repeatCount: the chosen sentence stays active.
      // Continuous: the highlight follows the sentence that is playing.
      if (this.state.playbackMode !== "continuous") return;
      if (!current || current.id === this.state.activeSegmentId) return;
      this.update({ activeSegmentId: current.id, selectedSegmentId: current.id });
      return;
    }
    // Normal watching: highlight the sentence that is on screen.
    if ((current?.id ?? null) !== this.state.activeSegmentId) {
      this.update({ activeSegmentId: current?.id ?? null });
    }
  }

  /**
   * MPV paused itself at the armed boundary. Decide what happens next based
   * on the current mode. Stale tokens (an older gate or a cancelled session)
   * are ignored.
   */
  private async handleBoundary(token: number): Promise<void> {
    if (token === 0 || token !== this.gateToken) {
      return;
    }
    this.gateToken = 0;
    const armedTarget = this.armedTargetMs;
    this.armedTargetMs = null;
    const mode = this.state.playbackMode;
    const segment = this.selectedSegment();
    if (!segment) {
      this.update({ isRepeating: false, isSessionActive: false, isPausedAtSegmentEnd: true });
      return;
    }
    const completed = this.state.completedRepetitions + 1;
    const session = this.session;

    const replaySame = (): void => {
      this.update({
        completedRepetitions: completed,
        isPausedAtSegmentEnd: false,
        isRepeating: true,
        isSessionActive: true,
        activeSegmentId: segment.id,
        selectedSegmentId: segment.id,
      });
      void this.startPlayback(segment, segment.endMs, session);
    };

    const stopAtEnd = (): void => {
      this.session += 1; // nothing queued for this session may run any more
      this.armedTargetMs = null;
      this.update({
        completedRepetitions: completed,
        isPausedAtSegmentEnd: true,
        isRepeating: false,
        isSessionActive: false,
      });
    };

    switch (mode) {
      case "single":
        stopAtEnd();
        break;
      case "repeat":
        replaySame();
        break;
      case "repeatCount":
        if (completed < this.state.repeatCount) {
          replaySame();
        } else {
          stopAtEnd();
        }
        break;
      case "continuous": {
        // The boundary is the end of the last sentence, unless the mode was
        // switched to continuous while a shorter boundary was already armed.
        if (armedTarget != null && armedTarget >= this.lastSegmentEnd()) {
          stopAtEnd();
          break;
        }
        const index = this.indexOf(segment.id);
        const next = this.segments[index + 1] ?? null;
        if (!next) {
          stopAtEnd();
          break;
        }
        this.session += 1;
        const generation = this.session;
        const boundary = this.lastSegmentEnd();
        this.armedTargetMs = boundary;
        this.update({
          selectedSegmentId: next.id,
          activeSegmentId: next.id,
          completedRepetitions: completed,
          isPausedAtSegmentEnd: false,
          isRepeating: true,
          isSessionActive: true,
          playbackSessionId: generation,
        });
        void this.startPlayback(next, boundary, generation);
        break;
      }
    }
  }
}
