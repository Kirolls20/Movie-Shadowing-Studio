import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { settingsService } from "../services/settingsService";
import type { AppSettings } from "../types";
import { errorMessage } from "../utils/errors";

export interface SettingsValue {
  settings: AppSettings | null;
  loading: boolean;
  error: string | null;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  refresh: () => Promise<void>;
  clearError: () => void;
}

export const SettingsContext = createContext<SettingsValue | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const settingsRef = useRef<AppSettings | null>(null);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const refresh = useCallback(async () => {
    try {
      const loaded = await settingsService.get();
      settingsRef.current = loaded;
      setSettings(loaded);
      setError(null);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    settingsService
      .get()
      .then((loaded) => {
        if (cancelled) return;
        settingsRef.current = loaded;
        setSettings(loaded);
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

  // Apply the theme to the document root.
  useEffect(() => {
    document.documentElement.dataset.theme = settings?.theme ?? "dark";
  }, [settings?.theme]);

  const updateSettings = useCallback(async (patch: Partial<AppSettings>) => {
    const current = settingsRef.current;
    if (!current) return;
    const next: AppSettings = { ...current, ...patch };
    settingsRef.current = next;
    setSettings(next);
    try {
      const saved = await settingsService.update(next);
      settingsRef.current = saved;
      setSettings(saved);
      setError(null);
    } catch (caught) {
      settingsRef.current = current;
      setSettings(current);
      setError(errorMessage(caught));
    }
  }, []);

  const clearError = useCallback(() => setError(null), []);

  const value = useMemo<SettingsValue>(
    () => ({ settings, loading, error, updateSettings, refresh, clearError }),
    [settings, loading, error, updateSettings, refresh, clearError],
  );

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}
