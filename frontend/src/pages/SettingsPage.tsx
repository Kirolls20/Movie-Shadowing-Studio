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
  { code: "ar", label: "Arabic" },
  { code: "es", label: "Spanish" },
  { code: "fr", label: "French" },
  { code: "de", label: "German" },
  { code: "it", label: "Italian" },
  { code: "pt", label: "Portuguese" },
  { code: "ru", label: "Russian" },
  { code: "nl", label: "Dutch" },
  { code: "pl", label: "Polish" },
  { code: "tr", label: "Turkish" },
  { code: "uk", label: "Ukrainian" },
  { code: "sv", label: "Swedish" },
  { code: "hi", label: "Hindi" },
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
            hint="When a movie opens, a subtitle track in this language is selected if the movie has one (embedded or loaded external file). You can change the track in the player."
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
          title="Study subtitles"
          description="Appearance of the sentence study panel and how it behaves while you practice."
        >
          <FieldRow label="Font size" htmlFor="setting-subtitle-font-size" hint="Size of the subtitle text in the study panel, in pixels (11–30).">
            <input
              id="setting-subtitle-font-size"
              type="range"
              min={11}
              max={30}
              step={1}
              value={settings.subtitleFontSize}
              onChange={(event) => void change({ subtitleFontSize: Number(event.target.value) })}
              className="w-full accent-[var(--accent)]"
            />
          </FieldRow>

          <FieldRow label="Text color" htmlFor="setting-subtitle-text-color" hint="Color of the subtitle sentence text.">
            <input
              id="setting-subtitle-text-color"
              type="color"
              value={settings.subtitleTextColor}
              onChange={(event) => void change({ subtitleTextColor: event.target.value })}
              className="h-9 w-20 cursor-pointer rounded-lg border border-border bg-panel-2"
            />
          </FieldRow>

          <FieldRow label="Active highlight" htmlFor="setting-subtitle-highlight" hint="Background color of the sentence that is playing now.">
            <input
              id="setting-subtitle-highlight"
              type="color"
              value={settings.subtitleHighlightColor}
              onChange={(event) => void change({ subtitleHighlightColor: event.target.value })}
              className="h-9 w-20 cursor-pointer rounded-lg border border-border bg-panel-2"
            />
          </FieldRow>

          <FieldRow label="Panel opacity" htmlFor="setting-subtitle-opacity" hint={`Background opacity of the study panel (${Math.round(settings.subtitleBackgroundOpacity * 100)}%).`}>
            <input
              id="setting-subtitle-opacity"
              type="range"
              min={0.3}
              max={1}
              step={0.05}
              value={settings.subtitleBackgroundOpacity}
              onChange={(event) => void change({ subtitleBackgroundOpacity: Number(event.target.value) })}
              className="w-full accent-[var(--accent)]"
            />
          </FieldRow>

          <FieldRow label="Panel height" htmlFor="setting-subtitle-height" hint="Height of the study panel when it is at the bottom (140–600 px). On the right it sets the panel width.">
            <input
              id="setting-subtitle-height"
              type="range"
              min={140}
              max={600}
              step={10}
              value={settings.subtitlePanelHeight}
              onChange={(event) => void change({ subtitlePanelHeight: Number(event.target.value) })}
              className="w-full accent-[var(--accent)]"
            />
          </FieldRow>

          <FieldRow label="Panel position" htmlFor="setting-subtitle-position" hint="Place the study panel below the video or on its right side.">
            <select
              id="setting-subtitle-position"
              className={selectClass}
              value={settings.subtitlePanelPosition}
              onChange={(event) =>
                void change({ subtitlePanelPosition: event.target.value as AppSettings["subtitlePanelPosition"] })
              }
            >
              <option value="bottom">Bottom</option>
              <option value="right">Right</option>
            </select>
          </FieldRow>

          <FieldRow label="Auto-scroll" htmlFor="setting-subtitle-autoscroll" hint="Keep the active sentence in view as playback moves through the subtitles.">
            <label className="inline-flex items-center gap-2 text-sm text-text">
              <input
                id="setting-subtitle-autoscroll"
                type="checkbox"
                checked={settings.subtitleAutoScroll}
                onChange={(event) => void change({ subtitleAutoScroll: event.target.checked })}
                className="h-4 w-4 accent-[var(--accent)]"
              />
              Scroll to the active sentence
            </label>
          </FieldRow>
        </Section>

        <Section
          title="Subtitle display & practice"
          description="Choose how subtitles appear while watching and how sentence practice starts."
        >
          <FieldRow
            label="Subtitle presentation"
            hint="Cinema Mode shows only the current subtitle without interrupting the movie. Learning Mode adds the sentence panel with previous, current and next sentences."
            htmlFor="setting-subtitle-mode"
          >
            <select
              id="setting-subtitle-mode"
              className={selectClass}
              value={settings.subtitleMode}
              onChange={(event) =>
                void change({ subtitleMode: event.target.value as AppSettings["subtitleMode"] })
              }
            >
              <option value="cinema">Cinema Mode</option>
              <option value="learning">Learning Mode</option>
            </select>
          </FieldRow>

          <FieldRow
            label="Learning panel visible"
            hint="Show the sentence panel in Learning Mode. You can also hide and show it from the player header."
            htmlFor="setting-subtitle-panel-visible"
          >
            <label className="inline-flex items-center gap-2 text-sm text-text">
              <input
                id="setting-subtitle-panel-visible"
                type="checkbox"
                checked={settings.subtitlePanelVisible}
                onChange={(event) => void change({ subtitlePanelVisible: event.target.checked })}
                className="h-4 w-4 accent-[var(--accent)]"
              />
              Show the learning panel
            </label>
          </FieldRow>

          <FieldRow
            label="Default repetition behavior"
            hint="The repetition mode used when sentence practice starts."
            htmlFor="setting-default-repeat-mode"
          >
            <select
              id="setting-default-repeat-mode"
              className={selectClass}
              value={settings.defaultSubtitlePlaybackMode}
              onChange={(event) =>
                void change({
                  defaultSubtitlePlaybackMode: event.target
                    .value as AppSettings["defaultSubtitlePlaybackMode"],
                })
              }
            >
              <option value="shadow">Shadow (listen, then speak)</option>
              <option value="single">Single play</option>
              <option value="repeat">Repeat until stopped</option>
              <option value="repeatCount">Repeat a number of times</option>
              <option value="continuous">Continuous (all sentences)</option>
            </select>
          </FieldRow>

          <FieldRow
            label="Default repetition count"
            hint="Plays of each sentence in Shadow and Repeat modes (2–10)."
            htmlFor="setting-default-repeat-count"
          >
            <select
              id="setting-default-repeat-count"
              className={selectClass}
              value={settings.defaultRepeatCount}
              onChange={(event) => void change({ defaultRepeatCount: Number(event.target.value) })}
            >
              {[2, 3, 4, 5, 6, 7, 8, 9, 10].map((count) => (
                <option key={count} value={count}>
                  {count} times
                </option>
              ))}
            </select>
          </FieldRow>
        </Section>

        <Section
          title="Cinema Mode"
          description="Cinema Mode is for pure movie watching. These preferences are also available in the player's subtitle appearance menu and are saved automatically."
        >
          <FieldRow label="Subtitle font size" htmlFor="setting-cinema-font-size" hint="24–90. MPV scales this to the video size.">
            <input
              id="setting-cinema-font-size"
              type="range"
              min={24}
              max={90}
              step={1}
              value={settings.cinemaSubtitleFontSize}
              onChange={(event) => void change({ cinemaSubtitleFontSize: Number(event.target.value) })}
              className="w-full accent-[var(--accent)]"
            />
          </FieldRow>
          <FieldRow label="Subtitle font family" htmlFor="setting-cinema-font-family">
            <select
              id="setting-cinema-font-family"
              className={selectClass}
              value={settings.cinemaSubtitleFontFamily}
              onChange={(event) => void change({ cinemaSubtitleFontFamily: event.target.value })}
            >
              {["Segoe UI", "Arial", "Calibri", "Georgia", "Times New Roman", "Verdana", "Tahoma", "Trebuchet MS"].map(
                (family) => (
                  <option key={family} value={family}>
                    {family}
                  </option>
                ),
              )}
            </select>
          </FieldRow>
          <FieldRow label="Subtitle text color" htmlFor="setting-cinema-text-color">
            <input
              id="setting-cinema-text-color"
              type="color"
              value={settings.cinemaSubtitleTextColor}
              onChange={(event) => void change({ cinemaSubtitleTextColor: event.target.value })}
              className="h-9 w-20 cursor-pointer rounded-lg border border-border bg-panel-2"
            />
          </FieldRow>
          <FieldRow
            label="Subtitle background opacity"
            htmlFor="setting-cinema-bg-opacity"
            hint={`${Math.round(settings.cinemaSubtitleBackgroundOpacity * 100)}% translucent dark box behind subtitle text.`}
          >
            <input
              id="setting-cinema-bg-opacity"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={settings.cinemaSubtitleBackgroundOpacity}
              onChange={(event) =>
                void change({ cinemaSubtitleBackgroundOpacity: Number(event.target.value) })
              }
              className="w-full accent-[var(--accent)]"
            />
          </FieldRow>
          <FieldRow
            label="Subtitle vertical position"
            htmlFor="setting-cinema-vertical"
            hint={`${settings.cinemaSubtitleVerticalPosition}% above the bottom edge of the picture (0–40%).`}
          >
            <input
              id="setting-cinema-vertical"
              type="range"
              min={0}
              max={40}
              step={1}
              value={settings.cinemaSubtitleVerticalPosition}
              onChange={(event) =>
                void change({ cinemaSubtitleVerticalPosition: Number(event.target.value) })
              }
              className="w-full accent-[var(--accent)]"
            />
          </FieldRow>
          <FieldRow
            label="Subtitle maximum width"
            htmlFor="setting-cinema-max-width"
            hint={`Long subtitles wrap inside ${settings.cinemaSubtitleMaxWidth}% of the picture width (40–100%).`}
          >
            <input
              id="setting-cinema-max-width"
              type="range"
              min={40}
              max={100}
              step={1}
              value={settings.cinemaSubtitleMaxWidth}
              onChange={(event) => void change({ cinemaSubtitleMaxWidth: Number(event.target.value) })}
              className="w-full accent-[var(--accent)]"
            />
          </FieldRow>
        </Section>

        <Section
          title="Cinema playback & window"
          description="Default seek distance, volume memory and what happens when the window is minimized. The last normal window size is restored on startup."
        >
          <FieldRow
            label="Seek interval"
            htmlFor="setting-seek-step"
            hint="Distance for the Left/Right arrow keys and the skip buttons in the player."
          >
            <select
              id="setting-seek-step"
              className={selectClass}
              value={settings.seekStepSeconds}
              onChange={(event) => void change({ seekStepSeconds: Number(event.target.value) })}
            >
              {[1, 2, 3, 5, 10, 15, 30].map((seconds) => (
                <option key={seconds} value={seconds}>
                  {seconds} seconds
                </option>
              ))}
            </select>
          </FieldRow>
          <FieldRow
            label="When minimized"
            hint="Choose whether minimizing the window pauses the movie or keeps it playing."
            htmlFor="setting-pause-on-minimize"
          >
            <label className="inline-flex items-center gap-2 text-sm text-text">
              <input
                id="setting-pause-on-minimize"
                type="checkbox"
                checked={settings.pauseOnMinimize}
                onChange={(event) => void change({ pauseOnMinimize: event.target.checked })}
                className="h-4 w-4 accent-[var(--accent)]"
              />
              Pause playback when minimized
            </label>
          </FieldRow>
          <FieldRow
            label="Volume"
            hint="The last volume used in the player is remembered and restored when a movie opens."
          >
            <div className="flex h-9 items-center rounded-lg border border-border bg-panel-2 px-2.5 text-sm text-muted">
              {Math.round(settings.volume)}%
            </div>
          </FieldRow>
        </Section>

        <Section
          title="Keyboard shortcuts"
          description="Shortcuts work on the player page when focus is not in a text field."
        >
          <dl className="grid grid-cols-1 gap-x-8 gap-y-1.5 text-xs sm:grid-cols-2">
            {[
              ["Space / K", "Play or pause (sentence practice in Learning Mode)"],
              ["Left / Right", "Seek by the configured interval (previous/next sentence in Learning Mode)"],
              ["Up / Down", "Volume up / down"],
              ["M", "Mute or unmute"],
              ["F", "Toggle fullscreen"],
              ["Double-click video", "Toggle fullscreen (Cinema Mode)"],
              ["C", "Show or hide subtitles"],
              ["Escape", "Close the cinema menu, then exit fullscreen (return to playback in Learning Mode)"],
              ["Enter / R", "Replay selected sentence / toggle repeat (Learning Mode)"],
              ["S", "Start or stop shadowing (Learning Mode)"],
              ["H", "Hide or show the text (Learning Mode)"],
              ["V", "Save the whole line to your vocabulary (Learning Mode)"],
              ["P", "Compare the movie with your recording (Learning Mode)"],
            ].map(([key, action]) => (
              <div key={key} className="flex items-center gap-3">
                <dt className="w-28 shrink-0 rounded border border-border bg-panel-2 px-2 py-0.5 font-mono text-[11px] text-text">
                  {key}
                </dt>
                <dd className="text-muted">{action}</dd>
              </div>
            ))}
          </dl>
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
