import { Check, FolderOpen } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../components/common/Button";
import { ErrorNote } from "../components/common/ErrorNote";
import { PageHeader } from "../components/common/PageHeader";
import { Spinner } from "../components/common/Spinner";
import { useLibrary } from "../hooks/useLibrary";
import { useSettings } from "../hooks/useSettings";
import { settingsService } from "../services/settingsService";
import type { AppSettings, Diagnostics, Theme } from "../types";
import { cn } from "../utils/cn";
import { errorMessage } from "../utils/errors";
import { formatSpeed, nearestSpeed } from "../utils/format";

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const LANGUAGES = [
  { code: "en", label: "English" },
  { code: "es", label: "Spanish" },
  { code: "fr", label: "French" },
  { code: "de", label: "German" },
  { code: "it", label: "Italian" },
  { code: "pt", label: "Portuguese" },
  { code: "ja", label: "Japanese" },
  { code: "ko", label: "Korean" },
  { code: "zh", label: "Chinese" },
];

const selectClass =
  "h-9 w-full rounded-lg border border-border bg-panel-2 px-2.5 text-sm text-text outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent";

function sourceLabel(source: string | null): string {
  switch (source) {
    case "settings":
      return "Path from Settings";
    case "resources":
      return "Bundled with the app";
    case "development":
      return "Project resources (development)";
    case "path":
      return "Found on system PATH";
    default:
      return "Not found";
  }
}

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="rounded-xl border border-border bg-panel p-5">
      <h2 className="text-sm font-semibold text-text">{title}</h2>
      {description && <p className="mt-1 text-xs leading-relaxed text-muted">{description}</p>}
      <div className="mt-4 space-y-4">{children}</div>
    </section>
  );
}

function FieldRow({
  label,
  hint,
  htmlFor,
  children,
}: {
  label: string;
  hint?: string;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
      <div className="sm:max-w-[320px]">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="text-[13px] font-medium text-text">
            {label}
          </label>
        ) : (
          <span className="text-[13px] font-medium text-text">{label}</span>
        )}
        {hint && <p className="mt-0.5 text-xs leading-relaxed text-muted">{hint}</p>}
      </div>
      <div className="min-w-0 sm:w-[340px] sm:shrink-0">{children}</div>
    </div>
  );
}

function DiagRow({
  label,
  value,
  ok,
  mono,
}: {
  label: string;
  value: string;
  ok?: boolean;
  mono?: boolean;
}) {
  return (
    <div className="flex gap-3">
      <dt className="w-36 shrink-0 text-muted">{label}</dt>
      <dd
        className={cn(
          "min-w-0 flex-1 break-words text-text",
          ok === false && "text-danger",
          ok === true && "text-success",
          mono && "font-mono text-[11px] leading-relaxed",
        )}
      >
        {value}
      </dd>
    </div>
  );
}

export function SettingsPage() {
  const { settings, loading, error, updateSettings, refresh, clearError } = useSettings();
  const { movies } = useLibrary();
  const [diagnostics, setDiagnostics] = useState<Diagnostics | null>(null);
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null);
  const [mpvInput, setMpvInput] = useState("");
  const [saved, setSaved] = useState(false);
  const savedTimer = useRef<number | null>(null);

  const flashSaved = useCallback(() => {
    setSaved(true);
    if (savedTimer.current != null) {
      window.clearTimeout(savedTimer.current);
    }
    savedTimer.current = window.setTimeout(() => setSaved(false), 1800);
  }, []);

  useEffect(
    () => () => {
      if (savedTimer.current != null) {
        window.clearTimeout(savedTimer.current);
      }
    },
    [],
  );

  const loadDiagnostics = useCallback(async () => {
    try {
      setDiagnostics(await settingsService.diagnostics());
      setDiagnosticsError(null);
    } catch (caught) {
      setDiagnosticsError(errorMessage(caught));
    }
  }, []);

  useEffect(() => {
    void refresh();
    void loadDiagnostics();
  }, [refresh, loadDiagnostics]);

  const currentMpvPath = settings?.mpvPath ?? null;
  useEffect(() => {
    setMpvInput(currentMpvPath ?? "");
  }, [currentMpvPath]);

  const change = async (patch: Partial<AppSettings>) => {
    await updateSettings(patch);
    flashSaved();
  };

  const applyMpvPath = async (value: string | null) => {
    const trimmed = value?.trim() ?? "";
    await updateSettings({ mpvPath: trimmed ? trimmed : null });
    flashSaved();
    await loadDiagnostics();
  };

  if (loading || !settings) {
    return (
      <div className="flex h-full items-center justify-center gap-2.5 text-sm text-muted">
        <Spinner />
        Loading settings…
      </div>
    );
  }

  const lastOpened =
    settings.lastOpenedMovieId != null
      ? movies.find((movie) => movie.id === settings.lastOpenedMovieId)
      : null;

  return (
    <div className="h-full overflow-y-auto">
      <PageHeader
        title="Settings"
        description="Settings are stored locally on this computer and saved automatically."
        actions={
          saved ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-success">
              <Check size={14} />
              Saved
            </span>
          ) : undefined
        }
      />

      <div className="mx-auto max-w-4xl space-y-4 px-8 pb-12">
        {error && <ErrorNote message={error} onDismiss={clearError} />}
        {diagnosticsError && <ErrorNote message={diagnosticsError} />}

        <Section title="Appearance">
          <FieldRow
            label="Theme"
            hint="Dark is designed for watching movies. Light is easier to read in a bright room."
            htmlFor="setting-theme"
          >
            <select
              id="setting-theme"
              className={selectClass}
              value={settings.theme}
              onChange={(event) => void change({ theme: event.target.value as Theme })}
            >
              <option value="dark">Dark</option>
              <option value="light">Light</option>
            </select>
          </FieldRow>
        </Section>

        <Section title="Playback">
          <FieldRow
            label="Default playback speed"
            hint="Applied when a movie opens. You can still change speed at any time in the player."
            htmlFor="setting-speed"
          >
            <select
              id="setting-speed"
              className={selectClass}
              value={nearestSpeed(settings.defaultPlaybackSpeed, SPEED_OPTIONS)}
              onChange={(event) =>
                void change({ defaultPlaybackSpeed: Number(event.target.value) })
              }
            >
              {SPEED_OPTIONS.map((speed) => (
                <option key={speed} value={speed}>
                  {formatSpeed(speed)}
                </option>
              ))}
            </select>
          </FieldRow>

          <FieldRow
            label="Default subtitle language"
            hint="Preferred language for subtitles and future subtitle features."
            htmlFor="setting-language"
          >
            <select
              id="setting-language"
              className={selectClass}
              value={settings.subtitleLanguage}
              onChange={(event) => void change({ subtitleLanguage: event.target.value })}
            >
              {LANGUAGES.map((language) => (
                <option key={language.code} value={language.code}>
                  {language.label} ({language.code})
                </option>
              ))}
            </select>
          </FieldRow>

          <FieldRow label="Last opened movie" hint="The most recent movie opened in the player.">
            <div
              id="setting-last-opened"
              className="flex h-9 items-center truncate rounded-lg border border-border bg-panel-2 px-2.5 text-sm text-muted"
            >
              {lastOpened
                ? lastOpened.title
                : settings.lastOpenedMovieId != null
                  ? `Movie #${settings.lastOpenedMovieId}`
                  : "None"}
            </div>
          </FieldRow>
        </Section>

        <Section
          title="MPV player"
          description="MPV decodes and renders the video. The app bundles mpv.exe. You can point to a different mpv.exe here if needed."
        >
          <FieldRow
            label="MPV executable path"
            hint="Leave empty to auto-detect: bundled MPV first, then the system PATH."
            htmlFor="setting-mpv-path"
          >
            <div className="space-y-2">
              <input
                id="setting-mpv-path"
                type="text"
                spellCheck={false}
                value={mpvInput}
                onChange={(event) => setMpvInput(event.target.value)}
                placeholder="Auto-detect"
                className="h-9 w-full rounded-lg border border-border bg-panel-2 px-2.5 text-sm text-text outline-none placeholder:text-faint focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent"
              />
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<FolderOpen size={14} />}
                  onClick={() => void applyMpvPath(mpvInput)}
                >
                  Save path
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setMpvInput("");
                    void applyMpvPath(null);
                  }}
                  disabled={!settings.mpvPath}
                >
                  Use auto-detect
                </Button>
              </div>
            </div>
          </FieldRow>

          <div className="rounded-lg border border-border bg-panel-2 px-3.5 py-3 text-xs">
            {diagnostics ? (
              <dl className="space-y-1.5">
                <DiagRow
                  label="MPV status"
                  value={
                    diagnostics.mpvPath
                      ? `Available — ${diagnostics.mpvVersion ?? "version unknown"}`
                      : (diagnostics.mpvError ?? "Not found")
                  }
                  ok={Boolean(diagnostics.mpvPath)}
                />
                <DiagRow label="Executable" value={diagnostics.mpvPath ?? "—"} mono />
                <DiagRow label="Source" value={sourceLabel(diagnostics.mpvSource)} />
                <DiagRow
                  label="FFmpeg (thumbnails)"
                  value={
                    diagnostics.ffmpegAvailable
                      ? "Available"
                      : "Not found — thumbnails are skipped"
                  }
                  ok={diagnostics.ffmpegAvailable}
                />
                <DiagRow
                  label="FFprobe (duration)"
                  value={
                    diagnostics.ffprobeAvailable
                      ? "Available"
                      : "Not found — MPV reports duration during playback"
                  }
                  ok={diagnostics.ffprobeAvailable}
                />
              </dl>
            ) : (
              <span className="text-muted">Checking the player…</span>
            )}
          </div>
        </Section>

        <Section
          title="Data & storage"
          description="Your movies are never copied. Only library records, progress and thumbnails live in the app data folder."
        >
          {diagnostics ? (
            <dl className="space-y-1.5 text-xs">
              <DiagRow label="Database" value={diagnostics.databasePath} mono />
              <DiagRow label="Thumbnails" value={diagnostics.thumbnailsDir} mono />
              <DiagRow label="MPV log" value={`${diagnostics.logsDir}\\mpv.log`} mono />
            </dl>
          ) : (
            <span className="text-xs text-muted">Reading storage paths…</span>
          )}
        </Section>
      </div>
    </div>
  );
}
