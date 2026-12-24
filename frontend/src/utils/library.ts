import type { LibraryMovie } from "../types";

export const CONTINUE_MIN_MS = 3_000;
export const CONTINUE_END_MARGIN_MS = 5_000;

/** A movie that was started but not finished (mirrors the Rust query rules). */
export function isContinueWatching(movie: LibraryMovie): boolean {
  if (movie.progressMs < CONTINUE_MIN_MS) {
    return false;
  }
  if (movie.durationMs && movie.durationMs > 0) {
    return movie.progressMs < movie.durationMs - CONTINUE_END_MARGIN_MS;
  }
  return true;
}

function byProgressUpdatedDesc(a: LibraryMovie, b: LibraryMovie): number {
  return (b.progressUpdatedAt ?? "").localeCompare(a.progressUpdatedAt ?? "");
}

export function continueWatching(movies: LibraryMovie[], limit = 6): LibraryMovie[] {
  return movies.filter(isContinueWatching).sort(byProgressUpdatedDesc).slice(0, limit);
}

export function recentlyWatched(movies: LibraryMovie[], limit = 6): LibraryMovie[] {
  return movies
    .filter((movie) => movie.progressUpdatedAt != null)
    .sort(byProgressUpdatedDesc)
    .slice(0, limit);
}
