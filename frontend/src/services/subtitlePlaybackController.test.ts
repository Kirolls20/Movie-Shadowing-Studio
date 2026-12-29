import { describe, expect, it } from "vitest";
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
