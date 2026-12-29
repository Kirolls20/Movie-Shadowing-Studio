import { describe, expect, it, vi } from "vitest";
import type { CinemaDisplay, CropDetection, VideoTransform } from "../types";
import {
  DEFAULT_TRANSFORM,
  INITIAL_ZOOM_PERCENT,
  VideoDisplayController,
} from "./videoDisplayController";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const FOUND: CropDetection = {
  status: "found",
  cropTopPercent: 12.8,
  cropBottomPercent: 12.8,
  cropLeftPercent: 0,
  cropRightPercent: 0,
  usableSamples: 10,
};

function setup(saved: Record<number, VideoTransform> = {}, detection: CropDetection = FOUND) {
  const applied: CinemaDisplay[] = [];
  const player = {
    applyCinemaDisplay: vi.fn(async (display: CinemaDisplay) => {
      applied.push(display);
    }),
    getVideoTransform: vi.fn(async (id: number) => saved[id] ?? DEFAULT_TRANSFORM),
    saveVideoTransform: vi.fn(async (id: number, transform: VideoTransform) => {
      saved[id] = transform;
    }),
    detectBlackBars: vi.fn(async (_id: number) => detection),
  };
  return { controller: new VideoDisplayController(player), player, applied, saved };
}

describe("VideoDisplayController", () => {
  it("keeps zoom and position with their movie", async () => {
    const { controller, applied, saved } = setup();
    controller.setDisplayMode("zoom");
    await controller.setMovie(1);
    controller.setZoomLevel(150);
    controller.setVideoPosition({ panXPercent: 40 });
    await flush();
    expect(applied.at(-1)).toMatchObject({ mode: "zoom", zoomPercent: 150, panXPercent: 40 });

    await controller.setMovie(2);
    await flush();
    expect(applied.at(-1)).toMatchObject({ zoomPercent: 100, panXPercent: 0 });
    expect(saved[2]).toBeUndefined();

    await controller.setMovie(1);
    expect(controller.getState().transform).toMatchObject({ zoomPercent: 150, panXPercent: 40 });
  });

  it("starts Zoom with a visible zoom and resets without losing the crop", async () => {
    const { controller } = setup();
    controller.setDisplayMode("fit");
    await controller.setMovie(1);
    controller.setDisplayMode("zoom");
    expect(controller.getState().transform.zoomPercent).toBe(INITIAL_ZOOM_PERCENT);
    controller.setCrop({ cropTopPercent: 8 });
    controller.resetVideoTransform();
    expect(controller.getState().transform).toMatchObject({ zoomPercent: 100, cropTopPercent: 8 });
  });

  it("previews slider values without saving and ends with the latest one", async () => {
    const { controller, player, applied } = setup();
    controller.setDisplayMode("zoom");
    await controller.setMovie(1);
    await flush();
    applied.length = 0;
    for (let zoom = 105; zoom <= 200; zoom += 5) controller.setZoomLevel(zoom, false);
    await flush();
    expect(player.saveVideoTransform).not.toHaveBeenCalled();
    expect(applied).toHaveLength(2);
    expect(applied.at(-1)?.zoomPercent).toBe(200);
  });

  it("detects borders automatically once and never over a manual choice", async () => {
    const { controller } = setup();
    controller.setDisplayMode("fit");
    await controller.setMovie(1);
    expect(controller.needsAutomaticDetection()).toBe(true);
    await controller.detectBlackBars("auto");
    expect(controller.getState()).toMatchObject({
      detection: "found",
      transform: { cropTopPercent: 12.8, cropSource: "auto" },
    });
    controller.clearCrop();
    expect(controller.getState().transform).toMatchObject({
      cropTopPercent: 0,
      cropSource: "manual",
    });
    expect(controller.needsAutomaticDetection()).toBe(false);
  });

  it("does not crop when detection is uncertain and remembers the check", async () => {
    const uncertain = { ...FOUND, status: "uncertain" as const, cropTopPercent: 0 };
    const { controller, saved } = setup({}, uncertain);
    await controller.setMovie(1);
    await controller.detectBlackBars("auto");
    expect(controller.getState().detection).toBe("uncertain");
    expect(saved[1]).toMatchObject({ cropTopPercent: 0, cropSource: "auto" });
    await controller.setMovie(2);
    await controller.setMovie(1);
    expect(controller.needsAutomaticDetection()).toBe(false);
  });

  it("ignores a detection result that arrives after another movie was opened", async () => {
    const { controller, player, saved } = setup();
    let finish: (result: CropDetection) => void = () => undefined;
    player.detectBlackBars.mockImplementation(
      () => new Promise<CropDetection>((resolve) => (finish = resolve)),
    );
    await controller.setMovie(1);
    const pending = controller.detectBlackBars("auto");
    await controller.setMovie(2);
    finish(FOUND);
    await pending;
    expect(controller.getState().transform).toEqual(DEFAULT_TRANSFORM);
    expect(saved).toEqual({});
  });
});
