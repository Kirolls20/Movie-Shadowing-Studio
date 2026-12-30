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

/** One is useful in Shadow mode: listen once, speak once. */
export const MIN_REPEAT_COUNT = 1;
export const MAX_REPEAT_COUNT = 10;
export const DEFAULT_REPEAT_COUNT = 3;

/** A larger jump between two position reports counts as a seek. */
const SEEK_JUMP_MS = 2000;

export interface ShadowOptions {
  /** Length of "your turn" as a percentage of the sentence length. */
  pausePercent: number;
  /** Go to the next sentence after the last repetition. */
  autoNext: boolean;
}

export const DEFAULT_SHADOW_OPTIONS: ShadowOptions = { pausePercent: 150, autoNext: true };

/** Even a one-word sentence leaves time to react and speak. */
const MIN_TURN_MS = 1800;

/**
 * Subtitles often cut the first or last sound of a sentence, so playback starts
 * a little earlier and ends a little later, but never inside a neighbour.
 */
export interface SentencePadding {
  leadMs: number;
  tailMs: number;
}

/** Index of the last sentence that has started at `positionMs`, or -1. */
export function lastStartedIndex(segments: SubtitleSegment[], positionMs: number): number {
  let low = 0;
  let high = segments.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (segments[middle].startMs <= positionMs) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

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
  focusSegmentId: null,
  turnMs: null,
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

  private shadow: ShadowOptions = DEFAULT_SHADOW_OPTIONS;
  private turnTimer: ReturnType<typeof setTimeout> | null = null;
  /** Called at the end of a sentence started with `playOnce`. */
  private onceDone: (() => void) | null = null;

  constructor(
    private readonly port: SentencePlayerPort,
    private readonly padding: SentencePadding = { leadMs: 0, tailMs: 0 },
  ) {}

  /** Everything that belongs to the previous session becomes stale. */
  private newSession(): void {
    this.session += 1;
    this.onceDone = null;
    this.endTurn();
  }

  private endTurn(): void {
    if (this.turnTimer != null) clearTimeout(this.turnTimer);
    this.turnTimer = null;
    if (this.state.turnMs != null) this.update({ turnMs: null });
  }

  setShadowOptions(options: ShadowOptions): void {
    this.shadow = options;
  }

  private playStart(segment: SubtitleSegment): number {
    const before = this.segments[this.indexOf(segment.id) - 1];
    const start = Math.max(0, segment.startMs - this.padding.leadMs);
    return before ? Math.min(segment.startMs, Math.max(start, before.endMs)) : start;
  }

  private playEnd(segment: SubtitleSegment): number {
    const after = this.segments[this.indexOf(segment.id) + 1];
    const end = segment.endMs + this.padding.tailMs;
    return after ? Math.max(segment.endMs, Math.min(end, after.startMs)) : end;
  }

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
    return (
      this.segmentById(this.state.selectedSegmentId) ??
      this.segmentById(this.state.activeSegmentId) ??
      this.segmentById(this.state.focusSegmentId)
    );
  }

  /** True while practising a sentence; false while just watching. */
  private practising(): boolean {
    return this.state.isSessionActive || this.state.isPausedAtSegmentEnd;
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
      const startMs = this.playStart(segment);
      this.pendingSeekMs = startMs;
      const sought = await this.safe(async () => {
        await this.port.seek(startMs);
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
  selectSegment(segmentId: string, once = false): Promise<void> {
    const segment = this.segmentById(segmentId);
    if (!segment) {
      return Promise.resolve();
    }
    this.newSession();
    const generation = this.session;
    const mode = once ? "single" : this.state.playbackMode;
    const boundary = mode === "continuous" ? this.lastSegmentEnd() : this.playEnd(segment);
    this.armedTargetMs = boundary;
    this.update({
      selectedSegmentId: segment.id,
      activeSegmentId: segment.id,
      focusSegmentId: segment.id,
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
    return this.playEnd(this.segments[this.segments.length - 1]);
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
    if (this.state.isSessionActive && this.state.turnMs == null) {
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

  /**
   * Space key and Play button. While practising it pauses or plays the sentence;
   * while just watching it pauses or resumes the movie where it is.
   */
  togglePlayPause(): Promise<void> {
    if (!this.practising()) {
      const paused = this.state.isPlayerPaused;
      return this.enqueue(async () => {
        await this.safe(() => (paused ? this.port.play() : this.port.pause()), undefined);
      });
    }
    if (this.state.turnMs != null) {
      // Pause during "your turn": Play starts the sentence again.
      this.stopAtEnd();
      return Promise.resolve();
    }
    if (this.state.isSessionActive && !this.state.isPlayerPaused) {
      return this.pausePlayback();
    }
    return this.playSelected();
  }

  /** Plays the current sentence one time in any mode, then calls `done`. */
  playOnce(done: () => void): Promise<void> {
    const segment = this.selectedSegment();
    if (!segment) return Promise.resolve();
    const started = this.selectSegment(segment.id, true);
    this.onceDone = done;
    return started;
  }

  previous(): Promise<void> {
    return this.step(-1);
  }

  next(): Promise<void> {
    return this.step(1);
  }

  private step(direction: 1 | -1): Promise<void> {
    if (this.segments.length === 0) return Promise.resolve();
    let index = this.practising() ? this.indexOf(this.state.selectedSegmentId) : -1;
    if (index < 0) {
      index = lastStartedIndex(this.segments, this.lastTimeMs);
      // Between two sentences, "previous" is the one that was just spoken.
      const between = this.segmentAt(this.lastTimeMs) == null;
      if (direction === -1 && between) index += 1;
    }
    const target = Math.min(this.segments.length - 1, Math.max(0, index + direction));
    return this.selectSegment(this.segments[target].id);
  }

  setMode(mode: SubtitlePlaybackMode): void {
    if (mode === this.state.playbackMode) return;
    this.update({
      playbackMode: mode,
      isRepeating: this.state.isSessionActive && mode !== "single",
    });
    const segment = this.selectedSegment();
    if (!this.state.isSessionActive || !segment) return;
    if (this.state.turnMs != null) {
      this.stopAtEnd();
      return;
    }
    // The running sentence must stop where the new mode expects it.
    const boundary = mode === "continuous" ? this.lastSegmentEnd() : this.playEnd(segment);
    if (boundary === this.armedTargetMs) return;
    const generation = this.session;
    void this.enqueue(async () => {
      if (generation !== this.session) return;
      const token = await this.safe(() => this.port.setPauseAt(boundary), 0);
      if (generation !== this.session) return;
      this.gateToken = token;
      this.armedTargetMs = boundary;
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
    this.newSession();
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
    this.newSession();
    this.gateToken = 0;
    this.armedTargetMs = null;
    const current = this.segmentAt(positionMs);
    this.lastTimeMs = positionMs;
    this.update({
      activeSegmentId: current?.id ?? null,
      focusSegmentId: this.followedId(positionMs),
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
    this.newSession();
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
    this.newSession();
    this.gateToken = 0;
    this.armedTargetMs = null;
    this.update({
      selectedSegmentId: null,
      activeSegmentId: null,
      focusSegmentId: null,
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

  /** While watching: the sentence on screen, or the last one that was spoken. */
  private followedId(positionMs: number): string | null {
    const index = Math.max(0, lastStartedIndex(this.segments, positionMs));
    return this.segments[index]?.id ?? null;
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
        // The movie was resumed with the player's own controls while practice
        // was waiting: the user went back to watching.
        if (!event.paused && (this.state.isPausedAtSegmentEnd || this.state.turnMs != null)) {
          this.update({ selectedSegmentId: null });
          void this.cancelSession();
        }
        break;
      case "loading":
      case "loaded":
        this.reset();
        break;
      case "endFile":
        // The movie ended (or stopped): no sentence session can continue.
        if (this.state.isSessionActive || this.state.isPausedAtSegmentEnd || this.state.isRepeating) {
          this.newSession();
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
    if (this.segments.length === 0) {
      this.lastTimeMs = positionMs;
      return;
    }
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
    if (this.state.isPausedAtSegmentEnd || this.state.turnMs != null) return;
    const current = this.segmentAt(positionMs);
    if (this.state.isSessionActive) {
      // Single / repeat / repeatCount: the chosen sentence stays active.
      // Continuous: the highlight follows the sentence that is playing.
      if (this.state.playbackMode !== "continuous") return;
      if (!current || current.id === this.state.activeSegmentId) return;
      this.update({
        activeSegmentId: current.id,
        selectedSegmentId: current.id,
        focusSegmentId: current.id,
      });
      return;
    }
    // Normal watching: highlight the sentence that is on screen.
    const activeSegmentId = current?.id ?? null;
    const focusSegmentId = this.followedId(positionMs);
    if (
      activeSegmentId !== this.state.activeSegmentId ||
      focusSegmentId !== this.state.focusSegmentId ||
      this.state.selectedSegmentId != null
    ) {
      this.update({ activeSegmentId, focusSegmentId, selectedSegmentId: null });
    }
  }

  /** Practice waits at the end of the sentence for the next action. */
  private stopAtEnd(completed = this.state.completedRepetitions): void {
    this.newSession(); // nothing queued for this session may run any more
    this.gateToken = 0;
    this.armedTargetMs = null;
    this.update({
      completedRepetitions: completed,
      isPausedAtSegmentEnd: true,
      isRepeating: false,
      isSessionActive: false,
    });
  }

  /** Shadow mode: the movie waits while the learner repeats the sentence. */
  private startTurn(segment: SubtitleSegment, completed: number, replaySame: () => void): void {
    const spokenMs = segment.endMs - segment.startMs;
    const turnMs = Math.max(MIN_TURN_MS, Math.round((spokenMs * this.shadow.pausePercent) / 100));
    this.update({ completedRepetitions: completed, turnMs });
    this.turnTimer = setTimeout(() => {
      this.endTurn();
      if (completed < this.state.repeatCount) {
        replaySame();
        return;
      }
      const next = this.segments[this.indexOf(segment.id) + 1];
      if (this.shadow.autoNext && next) void this.selectSegment(next.id);
      else this.stopAtEnd(completed);
    }, turnMs);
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
      void this.startPlayback(segment, this.playEnd(segment), session);
    };

    const stopAtEnd = (): void => this.stopAtEnd(completed);

    const once = this.onceDone;
    if (once) {
      stopAtEnd();
      once();
      return;
    }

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
      case "shadow":
        this.startTurn(segment, completed, replaySame);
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
        this.newSession();
        const generation = this.session;
        const boundary = this.lastSegmentEnd();
        this.armedTargetMs = boundary;
        this.update({
          selectedSegmentId: next.id,
          activeSegmentId: next.id,
          focusSegmentId: next.id,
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
