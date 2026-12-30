import { createContext, useCallback, useMemo, useState, type ReactNode } from "react";
import type { Page } from "../types";

export interface NavigationValue {
  page: Page;
  activeMovieId: number | null;
  /** Opens the active movie at this time instead of where it was left. */
  startAtMs: number | null;
  navigate: (page: Page) => void;
  openPlayer: (movieId: number, startAtMs?: number) => void;
}

export const NavigationContext = createContext<NavigationValue | null>(null);

export function NavigationProvider({ children }: { children: ReactNode }) {
  const [page, setPage] = useState<Page>("home");
  const [activeMovieId, setActiveMovieId] = useState<number | null>(null);
  const [startAtMs, setStartAtMs] = useState<number | null>(null);

  const navigate = useCallback((next: Page) => {
    setPage(next);
    if (next !== "player") {
      setActiveMovieId(null);
    }
  }, []);

  const openPlayer = useCallback((movieId: number, startAt?: number) => {
    setStartAtMs(startAt ?? null);
    setActiveMovieId(movieId);
    setPage("player");
  }, []);

  const value = useMemo<NavigationValue>(
    () => ({ page, activeMovieId, startAtMs, navigate, openPlayer }),
    [page, activeMovieId, startAtMs, navigate, openPlayer],
  );

  return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>;
}
