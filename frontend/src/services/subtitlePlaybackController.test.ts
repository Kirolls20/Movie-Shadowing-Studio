import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SubtitlePlaybackController, type SentencePlayerPort } from "./subtitlePlaybackController";
import type { SubtitleSegment } from "../types";

function segment(sequence: number, startMs: number, endMs: number): SubtitleSegment {
  const id = `file-1#${sequence}`;
  return {
    id,
    segmentId: id,
    movieId: 1,
    subtitleTrackId: "file-1",
    sequence,
    startMs,
    endMs,
    sourceStartMs: startMs,
    sourceEndMs: endMs,
    text: `Sentence ${sequence}`,
  };
}

const SEGMENTS = [segment(0, 1000, 2000), segment(1, 2500, 3500), segment(2, 4000, 5000)];

interface FakePort extends SentencePlayerPort {
  calls: string[];
  nextToken: number;
}

function fakePort(): FakePort {
  const port: FakePort = {
    calls: [],
    nextToken: 0,
    async pause() {
      port.calls.push("pause");
    },
    async play() {
      port.calls.push("play");
    },
    async seek(ms) {
      port.calls.push(`seek:${ms}`);
    },
    async setPauseAt(ms) {
      port.calls.push(ms == null ? "boundary:null" : `boundary:${ms}`);
      port.nextToken += 1;
      return ms == null ? 0 : port.nextToken;
    },
  };
  return port;
}

function makeController() {
  const port = fakePort();
  const controller = new SubtitlePlaybackController(port);
  controller.setSegments(SEGMENTS);
  return { port, controller };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("SubtitlePlaybackController", () => {
  it("seeks to the start, plays, and arms the sentence end", async () => {
    const { port, controller } = makeController();
    await controller.selectSegment(SEGMENTS[0].id);
    expect(port.calls).toEqual(["boundary:2000", "seek:1000", "play"]);
    expect(controller.getState()).toMatchObject({
      selectedSegmentId: SEGMENTS[0].id,
      activeSegmentId: SEGMENTS[0].id,
      isSessionActive: true,
      isPausedAtSegmentEnd: false,
    });
  });

  it("pauses at the sentence end in single mode and ignores stale tokens", async () => {
    const { port, controller } = makeController();
    await controller.selectSegment(SEGMENTS[0].id);
    const token = port.nextToken;
    controller.onPlayerEvent({ type: "pauseAtReached", token, positionMs: 2000 });
    await flush();
    expect(controller.getState()).toMatchObject({
      isPausedAtSegmentEnd: true,
      isSessionActive: false,
      isRepeating: false,
      selectedSegmentId: SEGMENTS[0].id,
    });
    // A stale token from an older gate must not change state.
    controller.onPlayerEvent({ type: "pauseAtReached", token: token - 1, positionMs: 2000 });
    await flush();
    expect(controller.getState().isPausedAtSegmentEnd).toBe(true);
  });

  it("repeats indefinitely in repeat mode", async () => {
    const { port, controller } = makeController();
    controller.setMode("repeat");
    await controller.selectSegment(SEGMENTS[0].id);
    const firstToken = port.nextToken;
    controller.onPlayerEvent({ type: "pauseAtReached", token: firstToken, positionMs: 2000 });
    await flush();
    expect(port.calls).toEqual(["boundary:2000", "seek:1000", "play", "boundary:2000", "seek:1000", "play"]);
    expect(controller.getState().isRepeating).toBe(true);
  });

  it("plays exactly N times in repeatCount mode", async () => {
    const { port, controller } = makeController();
    controller.setMode("repeatCount");
    controller.setRepeatCount(3);
    await controller.selectSegment(SEGMENTS[0].id);
    for (let i = 0; i < 3; i += 1) {
      controller.onPlayerEvent({ type: "pauseAtReached", token: port.nextToken, positionMs: 2000 });
      await flush();
    }
    expect(controller.getState()).toMatchObject({
      completedRepetitions: 3,
      isPausedAtSegmentEnd: true,
      isRepeating: false,
      isSessionActive: false,
    });
    expect(port.calls.filter((call) => call === "play")).toHaveLength(3);
  });

  it("continues to the next sentence in continuous mode and stops at the last end", async () => {
    const { port, controller } = makeController();
    controller.setMode("continuous");
    await controller.selectSegment(SEGMENTS[0].id);
    // The highlight follows playback into the next sentence.
    controller.onPlayerEvent({ type: "time", positionMs: 2600 });
    expect(controller.getState()).toMatchObject({
      selectedSegmentId: SEGMENTS[1].id,
      activeSegmentId: SEGMENTS[1].id,
      isSessionActive: true,
    });
    // The armed boundary is the end of the last sentence.
    expect(port.calls).toContain("boundary:5000");
    controller.onPlayerEvent({ type: "pauseAtReached", token: port.nextToken, positionMs: 5000 });
    await flush();
    expect(controller.getState()).toMatchObject({
      isPausedAtSegmentEnd: true,
      isSessionActive: false,
      isRepeating: false,
    });
  });

  it("ignores an old sentence-end event after rapid selection", async () => {
    const { port, controller } = makeController();
    await controller.selectSegment(SEGMENTS[0].id);
    const oldToken = port.nextToken;
    await controller.selectSegment(SEGMENTS[1].id);
    controller.onPlayerEvent({ type: "pauseAtReached", token: oldToken, positionMs: 2000 });
    await flush();
    expect(controller.getState()).toMatchObject({
      selectedSegmentId: SEGMENTS[1].id,
      isSessionActive: true,
      isPausedAtSegmentEnd: false,
    });
  });

  it("navigates previous and next", async () => {
    const { controller } = makeController();
    await controller.selectSegment(SEGMENTS[1].id);
    await controller.next();
    expect(controller.getState().selectedSegmentId).toBe(SEGMENTS[2].id);
    await controller.previous();
    expect(controller.getState().selectedSegmentId).toBe(SEGMENTS[1].id);
  });

  it("cancels repetition on a manual seek but keeps the selection", async () => {
    const { port, controller } = makeController();
    await controller.selectSegment(SEGMENTS[0].id);
    controller.onPlayerEvent({ type: "time", positionMs: 1500 });
    controller.onPlayerEvent({ type: "time", positionMs: 4500 });
    await flush();
    expect(controller.getState()).toMatchObject({
      selectedSegmentId: SEGMENTS[0].id,
      activeSegmentId: SEGMENTS[2].id,
      isSessionActive: false,
    });
    expect(port.calls).toContain("boundary:null");
  });

  it("keeps the session when its own seek jumps far, even with late old positions", async () => {
    const { port, controller } = makeController();
    controller.setSegments([SEGMENTS[0], segment(1, 10000, 14000)]);
    controller.onPlayerEvent({ type: "time", positionMs: 1200 });
    await controller.selectSegment("file-1#1");
    controller.onPlayerEvent({ type: "time", positionMs: 1240 });
    controller.onPlayerEvent({ type: "time", positionMs: 10000 });
    await flush();
    expect(controller.getState()).toMatchObject({ isSessionActive: true, selectedSegmentId: "file-1#1" });
    expect(port.calls).not.toContain("boundary:null");
    // A real manual seek after landing still cancels the session.
    controller.onPlayerEvent({ type: "time", positionMs: 1500 });
    await flush();
    expect(controller.getState().isSessionActive).toBe(false);
    expect(port.calls).toContain("boundary:null");
  });

  it("keeps repeating a sentence longer than two seconds", async () => {
    const { port, controller } = makeController();
    controller.setSegments([segment(0, 10000, 14000)]);
    controller.setMode("repeat");
    await controller.selectSegment("file-1#0");
    for (let pass = 1; pass <= 3; pass += 1) {
      for (const positionMs of [10000, 11500, 13000, 14000]) {
        controller.onPlayerEvent({ type: "time", positionMs });
      }
      controller.onPlayerEvent({ type: "pauseAtReached", token: port.nextToken, positionMs: 14000 });
      await flush();
      expect(controller.getState()).toMatchObject({ isSessionActive: true, completedRepetitions: pass });
    }
    expect(port.calls).not.toContain("boundary:null");
  });

  it("still detects a manual seek after its own seek failed", async () => {
    const { port, controller } = makeController();
    port.seek = async () => {
      throw new Error("seek failed");
    };
    controller.onPlayerEvent({ type: "time", positionMs: 1200 });
    await controller.selectSegment(SEGMENTS[2].id);
    controller.onPlayerEvent({ type: "time", positionMs: 60000 });
    await flush();
    expect(controller.getState().isSessionActive).toBe(false);
  });

  it("resumes a sentence paused halfway without restarting it", async () => {
    const { port, controller } = makeController();
    await controller.selectSegment(SEGMENTS[0].id);
    await controller.togglePlayPause();
    controller.onPlayerEvent({ type: "paused", paused: true });
    await controller.togglePlayPause();
    controller.onPlayerEvent({ type: "paused", paused: false });
    await controller.togglePlayPause();
    expect(port.calls).toEqual(["boundary:2000", "seek:1000", "play", "pause", "play", "pause"]);
  });

  it("does not notify listeners when only the segments change", () => {
    const { controller } = makeController();
    let notifications = 0;
    controller.subscribe(() => {
      notifications += 1;
    });
    controller.setSegments([]);
    expect(notifications).toBe(0);
  });

  it("exits sentence repetition mode", async () => {
    const { controller } = makeController();
    await controller.selectSegment(SEGMENTS[0].id);
    await controller.exit();
    expect(controller.getState()).toMatchObject({
      selectedSegmentId: null,
      activeSegmentId: null,
      isSessionActive: false,
      isRepeating: false,
    });
  });
});

describe("watching and practising", () => {
  const time = (positionMs: number) => ({ type: "time", positionMs }) as const;

  it("pauses and resumes the movie with Space while just watching", async () => {
    const { port, controller } = makeController();
    controller.onPlayerEvent(time(1500));
    await controller.togglePlayPause();
    controller.onPlayerEvent({ type: "paused", paused: true });
    await controller.togglePlayPause();
    expect(port.calls).toEqual(["pause", "play"]);
  });

  it("keeps the last spoken sentence in view between sentences", () => {
    const { controller } = makeController();
    controller.onPlayerEvent(time(1500));
    controller.onPlayerEvent(time(2200));
    expect(controller.getState()).toMatchObject({
      activeSegmentId: null,
      focusSegmentId: SEGMENTS[0].id,
    });
  });

  it("moves from the current position, not to the ends of the movie", async () => {
    for (const [position, previous, next] of [
      [2200, 0, 1], // between sentences: the one just spoken, and the coming one
      [2700, 0, 2], // inside the second sentence
      [100, 0, 0], // before the first sentence
    ]) {
      for (const [action, expected] of [["previous", previous], ["next", next]] as const) {
        const { controller } = makeController();
        controller.onPlayerEvent(time(position));
        await controller[action]();
        expect(controller.getState().selectedSegmentId).toBe(SEGMENTS[expected].id);
      }
    }
  });

  it("follows the movie again when it is resumed after practice", async () => {
    const { port, controller } = makeController();
    await controller.selectSegment(SEGMENTS[0].id);
    controller.onPlayerEvent({ type: "paused", paused: true });
    controller.onPlayerEvent({ type: "pauseAtReached", token: port.nextToken, positionMs: 2000 });
    controller.onPlayerEvent({ type: "paused", paused: false });
    controller.onPlayerEvent(time(2100));
    controller.onPlayerEvent(time(2600));
    expect(controller.getState()).toMatchObject({
      selectedSegmentId: null,
      isPausedAtSegmentEnd: false,
      focusSegmentId: SEGMENTS[1].id,
    });
  });

  it("stops at the sentence end after switching from continuous to single", async () => {
    const { port, controller } = makeController();
    controller.setMode("continuous");
    await controller.selectSegment(SEGMENTS[0].id);
    controller.setMode("single");
    await flush();
    expect(port.calls.at(-1)).toBe("boundary:2000");
    controller.onPlayerEvent({ type: "pauseAtReached", token: port.nextToken, positionMs: 2000 });
    expect(controller.getState().isPausedAtSegmentEnd).toBe(true);
  });

  it("adds a little sound around a sentence but never a neighbour", async () => {
    const port = fakePort();
    const controller = new SubtitlePlaybackController(port, { leadMs: 300, tailMs: 800 });
    controller.setSegments(SEGMENTS);
    await controller.selectSegment(SEGMENTS[1].id);
    expect(port.calls).toEqual(["boundary:4000", "seek:2200", "play"]);
  });
});

describe("Shadow mode", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  async function start(autoNext = true) {
    const made = makeController();
    made.controller.setMode("shadow");
    made.controller.setRepeatCount(2);
    made.controller.setShadowOptions({ pausePercent: 200, autoNext });
    await made.controller.selectSegment(SEGMENTS[0].id);
    const reachEnd = async () => {
      made.controller.onPlayerEvent({ type: "paused", paused: true });
      made.controller.onPlayerEvent({
        type: "pauseAtReached",
        token: made.port.nextToken,
        positionMs: 2000,
      });
      await vi.advanceTimersByTimeAsync(0);
    };
    return { ...made, reachEnd };
  }
  const plays = (port: FakePort) => port.calls.filter((call) => call === "play").length;

  it("waits for the learner, repeats, then goes to the next sentence", async () => {
    const { port, controller, reachEnd } = await start();
    await reachEnd();
    expect(controller.getState()).toMatchObject({ turnMs: 2000, isSessionActive: true });
    await vi.advanceTimersByTimeAsync(1900);
    expect(plays(port)).toBe(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(plays(port)).toBe(2);
    expect(controller.getState().turnMs).toBeNull();
    await reachEnd();
    await vi.advanceTimersByTimeAsync(2100);
    expect(controller.getState()).toMatchObject({
      selectedSegmentId: SEGMENTS[1].id,
      completedRepetitions: 0,
    });
  });

  it("stays on the sentence without automatic next", async () => {
    const { controller, reachEnd } = await start(false);
    for (let i = 0; i < 2; i += 1) {
      await reachEnd();
      await vi.advanceTimersByTimeAsync(2100);
    }
    expect(controller.getState()).toMatchObject({
      selectedSegmentId: SEGMENTS[0].id,
      isPausedAtSegmentEnd: true,
    });
  });

  it("never continues after a pause, exit or choice during the turn", async () => {
    const actions: ((c: SubtitlePlaybackController) => unknown)[] = [
      (c) => c.togglePlayPause(),
      (c) => c.exit(),
      (c) => c.reset(),
      (c) => c.setMode("single"),
      (c) => c.onPlayerEvent({ type: "paused", paused: false }),
    ];
    for (const action of actions) {
      const { port, controller, reachEnd } = await start();
      await reachEnd();
      action(controller);
      expect(controller.getState().turnMs).toBeNull();
      await vi.advanceTimersByTimeAsync(5000);
      expect(plays(port)).toBe(1);
    }
  });

  it("plays a sentence once for comparing, then reports the end", async () => {
    const { controller, reachEnd } = await start();
    const done = vi.fn();
    await controller.playOnce(done);
    await reachEnd();
    expect(done).toHaveBeenCalledOnce();
    expect(controller.getState()).toMatchObject({ turnMs: null, isPausedAtSegmentEnd: true });
  });
});
