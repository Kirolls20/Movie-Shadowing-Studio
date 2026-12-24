import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { databaseService } from "../services/databaseService";
import { mediaService } from "../services/mediaService";
import type { LibraryMovie } from "../types";
import { errorMessage } from "../utils/errors";

export interface LibraryValue {
  movies: LibraryMovie[];
  loading: boolean;
  importing: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  importWithDialog: () => Promise<LibraryMovie | null>;
  removeMovie: (id: number) => Promise<void>;
  clearError: () => void;
}

export const LibraryContext = createContext<LibraryValue | null>(null);

export function LibraryProvider({ children }: { children: ReactNode }) {
  const [movies, setMovies] = useState<LibraryMovie[]>([]);
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const list = await databaseService.listMovies();
      setMovies(list);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    databaseService
      .listMovies()
      .then((list) => {
        if (!cancelled) setMovies(list);
      })
      .catch((caught) => {
        if (!cancelled) setError(errorMessage(caught));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const importWithDialog = useCallback(async (): Promise<LibraryMovie | null> => {
    setError(null);
    setImporting(true);
    try {
      const imported = await mediaService.importWithDialog();
      if (imported) {
        await refresh();
      }
      return imported;
    } catch (caught) {
      setError(errorMessage(caught));
      return null;
    } finally {
      setImporting(false);
    }
  }, [refresh]);

  const removeMovie = useCallback(
    async (id: number) => {
      setError(null);
      try {
        await databaseService.removeMovie(id);
        await refresh();
      } catch (caught) {
        setError(errorMessage(caught));
      }
    },
    [refresh],
  );

  const clearError = useCallback(() => setError(null), []);

  const value = useMemo<LibraryValue>(
    () => ({ movies, loading, importing, error, refresh, importWithDialog, removeMovie, clearError }),
    [movies, loading, importing, error, refresh, importWithDialog, removeMovie, clearError],
  );

  return <LibraryContext.Provider value={value}>{children}</LibraryContext.Provider>;
}
