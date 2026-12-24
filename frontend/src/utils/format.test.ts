import { describe, expect, it } from "vitest";
import {
  fileNameFromPath,
  fileExtension,
  formatDuration,
  formatFileSize,
  formatSpeed,
  formatTime,
  nearestSpeed,
  progressPercent,
} from "./format";

describe("formatTime", () => {
  it("formats minutes and seconds", () => {
    expect(formatTime(0)).toBe("0:00");
    expect(formatTime(65_000)).toBe("1:05");
  });

  it("formats hours", () => {
    expect(formatTime(3_725_000)).toBe("1:02:05");
  });

  it("handles invalid input", () => {
    expect(formatTime(null)).toBe("0:00");
    expect(formatTime(undefined)).toBe("0:00");
    expect(formatTime(-5)).toBe("0:00");
    expect(formatTime(Number.NaN)).toBe("0:00");
  });
});

describe("formatDuration", () => {
  it("shows a dash when duration is unknown", () => {
    expect(formatDuration(null)).toBe("—");
    expect(formatDuration(0)).toBe("—");
  });

  it("formats a known duration", () => {
    expect(formatDuration(90_000)).toBe("1:30");
  });
});

describe("formatFileSize", () => {
  it("formats bytes, megabytes and gigabytes", () => {
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(1024 * 1024 * 5)).toBe("5 MB");
    expect(formatFileSize(1024 * 1024 * 1024 * 1.5)).toBe("1.5 GB");
  });

  it("shows a dash for empty values", () => {
    expect(formatFileSize(null)).toBe("—");
    expect(formatFileSize(0)).toBe("—");
  });
});

describe("paths", () => {
  it("handles Windows and POSIX separators", () => {
    expect(fileNameFromPath("C:\\Movies\\My Film.mkv")).toBe("My Film.mkv");
    expect(fileNameFromPath("/home/user/My Film.mp4")).toBe("My Film.mp4");
    expect(fileExtension("C:\\Movies\\My Film.MKV")).toBe("MKV");
    expect(fileExtension("C:\\Movies\\no-extension")).toBe("");
  });
});

describe("player helpers", () => {
  it("computes progress percent with clamping", () => {
    expect(progressPercent(30_000, 120_000)).toBe(25);
    expect(progressPercent(200_000, 120_000)).toBe(100);
    expect(progressPercent(1_000, null)).toBe(0);
  });

  it("finds the nearest speed option", () => {
    const options = [0.5, 0.75, 1, 1.25, 1.5, 2];
    expect(nearestSpeed(1.1, options)).toBe(1);
    expect(nearestSpeed(1.4, options)).toBe(1.5);
    expect(formatSpeed(1.5)).toBe("1.5×");
    expect(formatSpeed(1)).toBe("1×");
  });
});
