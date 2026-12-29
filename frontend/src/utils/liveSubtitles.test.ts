import { describe, expect, it } from "vitest";
import type { LiveSubtitleStatus } from "../types";
import { isLiveOn, LIVE_LANGUAGES, liveStatusText } from "./liveSubtitles";

const live = (patch: Partial<LiveSubtitleStatus>): LiveSubtitleStatus => ({
  state: "active",
  language: null,
  quality: "accurate",
  behind: false,
  message: null,
  ...patch,
});

describe("live subtitle status", () => {
  it("is on while starting and active only", () => {
    expect(["off", "starting", "active", "error"].map((state) =>
      isLiveOn(live({ state: state as LiveSubtitleStatus["state"] })),
    )).toEqual([false, true, true, false]);
  });

  it("explains problems and what is in use", () => {
    expect(liveStatusText(live({ state: "error", message: "No audio." }), "accurate")).toBe("No audio.");
    expect(liveStatusText(live({ behind: true }), "accurate")).toContain("cannot keep up");
    expect(liveStatusText(live({ language: "en" }), "accurate")).toBe(
      "Live subtitles are on · English detected.",
    );
    expect(liveStatusText(live({ quality: "fast" }), "accurate")).toContain("memory is low");
    expect(liveStatusText(live({ quality: "fast" }), "fast")).not.toContain("memory");
  });

  it("offers each language once, without an unsupported code", () => {
    expect(new Set(LIVE_LANGUAGES.map((item) => item.code)).size).toBe(LIVE_LANGUAGES.length);
    expect(LIVE_LANGUAGES.some((item) => item.code === "nb")).toBe(false);
  });
});
