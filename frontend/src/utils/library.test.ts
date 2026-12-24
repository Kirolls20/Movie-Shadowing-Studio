import { describe, expect, it } from "vitest";
import type { LibraryMovie } from "../types";
import { continueWatching, isContinueWatching, recentlyWatched } from "./library";

function movie(overrides: Partial<LibraryMovie>): LibraryMovie {
  return {
    id: 1,
    title: "Movie",
    filePath: "C:\\Movies\\movie.mp4",
    durationMs: 100_000,
    fileSize: 1000,
    thumbnailPath: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    progressMs: 0,
    progressUpdatedAt: null,
    thumbnailDataUrl: null,
    ...overrides,
  };
}

describe("continue watching", () => {
  it("ignores movies that were never started", () => {
    expect(isContinueWatching(movie({ progressMs: 0 }))).toBe(false);
    expect(isContinueWatching(movie({ progressMs: 2_000 }))).toBe(false);
  });

  it("includes movies in the middle", () => {
    expect(isContinueWatching(movie({ progressMs: 40_000 }))).toBe(true);
  });

  it("excludes finished movies", () => {
    expect(isContinueWatching(movie({ progressMs: 97_000 }))).toBe(false);
  });

  it("includes movies with unknown duration once started", () => {
    expect(isContinueWatching(movie({ durationMs: null, progressMs: 10_000 }))).toBe(true);
  });

  it("sorts by most recent progress", () => {
    const older = movie({ id: 1, progressMs: 20_000, progressUpdatedAt: "2026-01-01T10:00:00.000Z" });
    const newer = movie({ id: 2, progressMs: 20_000, progressUpdatedAt: "2026-01-02T10:00:00.000Z" });
    const untouched = movie({ id: 3, progressMs: 0, progressUpdatedAt: null });
    expect(continueWatching([older, untouched, newer]).map((m) => m.id)).toEqual([2, 1]);
  });
});

describe("recently watched", () => {
  it("includes only movies with saved progress, newest first", () => {
    const a = movie({ id: 1, progressMs: 100_000, progressUpdatedAt: "2026-01-01T10:00:00.000Z" });
    const b = movie({ id: 2, progressMs: 5_000, progressUpdatedAt: "2026-01-03T10:00:00.000Z" });
    const c = movie({ id: 3, progressMs: 0, progressUpdatedAt: null });
    expect(recentlyWatched([a, b, c]).map((m) => m.id)).toEqual([2, 1]);
  });
});
