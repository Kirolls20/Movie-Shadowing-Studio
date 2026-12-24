import { createContext, useCallback, useMemo, useState, type ReactNode } from "react";
import type { Page } from "../types";

export interface NavigationValue {
  page: Page;
  activeMovieId: number | null;
  navigate: (page: Page) => void;
  openPlayer: (movieId: number) => void;
}

export const NavigationContext = createContext<NavigationValue | null>(null);

export function NavigationProvider({ children }: { children: ReactNode }) {
  const [page, setPage] = useState<Page>("home");
  const [activeMovieId, setActiveMovieId] = useState<number | null>(null);

  const navigate = useCallback((next: Page) => {
    setPage(next);
    if (next !== "player") {
      setActiveMovieId(null);
    }
  }, []);

  const openPlayer = useCallback((movieId: number) => {
    setActiveMovieId(movieId);
    setPage("player");
  }, []);

  const value = useMemo<NavigationValue>(
    () => ({ page, activeMovieId, navigate, openPlayer }),
    [page, activeMovieId, navigate, openPlayer],
  );

  return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>;
}
