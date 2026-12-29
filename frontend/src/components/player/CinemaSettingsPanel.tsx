import {
  Captions,
  Check,
  FolderOpen,
  Monitor,
  Palette,
  RotateCcw,
  Search,
  Volume2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { usePlayer } from "../../hooks/usePlayer";
import { useSettings } from "../../hooks/useSettings";
import type { useVideoDisplay } from "../../hooks/useVideoDisplay";
import type { DetectionStatus } from "../../services/videoDisplayController";
import type { CinemaDisplayMode, SubtitleFileSummary } from "../../types";
import { cn } from "../../utils/cn";
import { LiveSubtitleOptions } from "./LiveSubtitleOptions";
import { isLiveOn } from "../../utils/liveSubtitles";
import { languageName, trackDisplayName } from "../../utils/subtitles";

export type CinemaSettingsTab = "subtitles" | "display" | "audio" | "appearance";

export const DISPLAY_MODE_LABELS: Record<CinemaDisplayMode, string> = {
  fit: "Fit",
  fill: "Fill Screen",
  stretch: "Stretch",
  zoom: "Zoom",
};

const DISPLAY_MODES: {
  value: CinemaDisplayMode;
  label: string;
  hint: string;
}[] = [
  {
    value: "fit",
    label: "Original / Fit",
    hint: "Full original frame. Keeps proportions; bars stay if the movie does not match the area.",
  },
  {
    value: "fill",
    label: "Fill Screen",
    hint: "Fills the video area. Keeps proportions and crops the outer edges.",
  },
  {
    value: "stretch",
    label: "Stretch",
    hint: "Fills the whole area without keeping proportions. May distort the image.",
  },
  {
    value: "zoom",
    label: "Zoom",
    hint: "Magnifies with proportions kept. Pan, adjust or reset below.",
  },
];

const CROP_EDGES = [
  { key: "cropTopPercent", label: "Crop top" },
  { key: "cropBottomPercent", label: "Crop bottom" },
  { key: "cropLeftPercent", label: "Crop left" },
  { key: "cropRightPercent", label: "Crop right" },
] as const;

const DETECTION_MESSAGES: Record<DetectionStatus, string | null> = {
  idle: null,
  running: "Checking scenes across the movie…",
  found: "Black bars found and cropped. Reset crop brings them back.",
  none: "This movie has no encoded black bars.",
  uncertain:
    "No reliable result: scenes may be too dark or the format changes. Adjust the edges yourself.",
  failed: "The movie could not be checked. Adjust the edges yourself.",
};

interface CinemaSettingsPanelProps {
  videoDisplay: ReturnType<typeof useVideoDisplay>;
  tab: CinemaSettingsTab;
  onTabChange: (tab: CinemaSettingsTab) => void;
  onClose: () => void;
  onSelectSubtitle: (trackId: number | null) => void;
  onEnableSubtitles: () => void;
  onOpenFind: () => void;
  onImportSubtitle: () => void;
  externalFiles: SubtitleFileSummary[];
  onUseExternalFile: (file: SubtitleFileSummary) => void;
  externalFileBusyId: number | null;
}

const FONT_FAMILIES = [
  "Segoe UI",
  "Arial",
  "Calibri",
  "Georgia",
  "Times New Roman",
  "Verdana",
  "Tahoma",
  "Trebuchet MS",
];

const TEXT_COLORS = [
  { label: "Warm white", value: "#f4f1ea" },
  { label: "White", value: "#ffffff" },
  { label: "Soft grey", value: "#d8dde5" },
  { label: "Pale yellow", value: "#ffe9a6" },
];

const APPEARANCE_DEFAULTS = {
  cinemaSubtitleFontSize: 42,
  cinemaSubtitleFontFamily: "Segoe UI",
  cinemaSubtitleTextColor: "#f4f1ea",
  cinemaSubtitleBackgroundOpacity: 0.45,
  cinemaSubtitleVerticalPosition: 8,
  cinemaSubtitleMaxWidth: 80,
};

function TabButton({
  active,
  icon,
  label,
  onClick,
}: {
  active: boolean;
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-medium transition-colors",
        active
          ? "bg-white/15 text-white"
          : "text-white/55 hover:bg-white/[0.07] hover:text-white/85",
      )}
    >
      {icon}
      {label}
    </button>
  );
}

function SettingSlider({
  label,
  value,
  min,
  max,
  step = 1,
  suffix,
  onPreview,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  /** Called while dragging, before the value is committed. */
  onPreview?: (value: number) => void;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    setDraft(value);
  }, [value]);
  const previewed = useRef(false);
  const commit = () => {
    if (draft === value && !previewed.current) return;
    previewed.current = false;
    onCommit(draft);
  };
  const percent = ((draft - min) / Math.max(1, max - min)) * 100;
  return (
    <label className="block">
      <div className="mb-1.5 flex items-center justify-between text-[11px]">
        <span className="text-white/65">{label}</span>
        <span className="tabular-nums text-white/85">
          {max <= 1 ? Math.round(draft * 100) : Math.round(draft * 10) / 10}
          {suffix}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={draft}
        aria-label={label}
        onChange={(event) => {
          const next = Number(event.target.value);
          setDraft(next);
          if (onPreview) {
            previewed.current = true;
            onPreview(next);
          }
        }}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
        onTouchEnd={commit}
        className="cinema-slider w-full"
        style={{ ["--range-progress" as string]: `${percent}%` }}
      />
    </label>
  );
}

export function CinemaSettingsPanel({
  videoDisplay,
  tab,
  onTabChange,
  onClose,
  onSelectSubtitle,
  onEnableSubtitles,
  onOpenFind,
  onImportSubtitle,
  externalFiles,
  onUseExternalFile,
  externalFileBusyId,
}: CinemaSettingsPanelProps) {
  const player = usePlayer();
  const { settings, updateSettings } = useSettings();
  const { subtitleTracks, audioTracks, subtitleError, live } = player.state;
  if (!settings) return null;
  const { controller: display, transform, detection } = videoDisplay;
  const detectionMessage = DETECTION_MESSAGES[detection];
  const activeTrack = subtitleTracks.find((track) => track.selected) ?? null;
  const liveOn = isLiveOn(live);
  const subtitlesOn = activeTrack != null || liveOn;
  const sources = [
    {
      label: "Off",
      active: !subtitlesOn,
      disabled: false,
      hint: "No subtitles",
      choose: () => onSelectSubtitle(null),
    },
    {
      label: "Track or file",
      active: activeTrack != null,
      disabled: subtitleTracks.length === 0 && !externalFiles.some((file) => file.fileExists),
      hint: activeTrack ? trackDisplayName(activeTrack) : "Subtitles in the movie or from a file",
      choose: onEnableSubtitles,
    },
    {
      label: "Live (AI)",
      active: liveOn,
      disabled: false,
      hint: "Made from the movie's own sound while it plays",
      choose: () => {
        if (!liveOn) void player.setLiveSubtitles(true);
      },
    },
  ];
  const fontOptions = FONT_FAMILIES.includes(settings.cinemaSubtitleFontFamily)
    ? FONT_FAMILIES
    : [settings.cinemaSubtitleFontFamily, ...FONT_FAMILIES];

  return (
    <div
      role="dialog"
      aria-label="Cinema settings"
      data-video-cutout="bottom"
      className="flex h-full flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#0d0f13]"
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <div className="flex shrink-0 items-center gap-1.5 border-b border-white/[0.08] px-3.5 py-2">
        <div className="flex items-center gap-1" role="tablist" aria-label="Cinema settings sections">
          <TabButton
            active={tab === "subtitles"}
            icon={<Captions size={13} />}
            label="Subtitles"
            onClick={() => onTabChange("subtitles")}
          />
          <TabButton
            active={tab === "display"}
            icon={<Monitor size={13} />}
            label="Display"
            onClick={() => onTabChange("display")}
          />
          <TabButton
            active={tab === "audio"}
            icon={<Volume2 size={13} />}
            label="Audio"
            onClick={() => onTabChange("audio")}
          />
          <TabButton
            active={tab === "appearance"}
            icon={<Palette size={13} />}
            label="Appearance"
            onClick={() => onTabChange("appearance")}
          />
        </div>
        <div className="flex-1" />
        <button
          type="button"
          onClick={onClose}
          aria-label="Close cinema settings"
          title="Close (Esc)"
          className="rounded-full p-1.5 text-white/55 hover:bg-white/10 hover:text-white"
        >
          <X size={15} />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3.5 py-3">
        {tab === "subtitles" && (
          <div className="space-y-3">
            <div
              role="radiogroup"
              aria-label="Subtitle source"
              className="grid grid-cols-3 gap-1 rounded-xl border border-white/[0.07] bg-white/[0.03] p-1"
            >
              {sources.map((source) => (
                <button
                  key={source.label}
                  type="button"
                  role="radio"
                  aria-checked={source.active}
                  disabled={source.disabled}
                  title={source.hint}
                  onClick={source.choose}
                  className={cn(
                    "truncate rounded-lg px-2 py-2 text-xs font-medium transition-colors disabled:opacity-40",
                    source.active
                      ? "bg-white/15 text-white"
                      : "text-white/60 hover:bg-white/[0.06] hover:text-white",
                  )}
                >
                  {source.label}
                </button>
              ))}
            </div>

            {(liveOn || live.state === "error") && <LiveSubtitleOptions variant="cinema" />}

            {subtitleError && live.state !== "error" && (
              <p className="rounded-lg border border-red-400/25 bg-red-400/10 px-2.5 py-1.5 text-[11px] text-red-200/90">
                {subtitleError}
              </p>
            )}

            <div className="grid gap-3 md:grid-cols-2">
              <div>
                <p className="mb-1.5 px-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-white/35">
                  Tracks in this movie
                </p>
                <div className="space-y-1">
                  <button
                    type="button"
                    aria-pressed={!subtitlesOn}
                    onClick={() => onSelectSubtitle(null)}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition-colors",
                      !subtitlesOn
                        ? "border-white/15 bg-white/[0.08] text-white"
                        : "border-transparent text-white/65 hover:bg-white/[0.05] hover:text-white",
                    )}
                  >
                    <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                      {!subtitlesOn && <Check size={13} />}
                    </span>
                    <span className="min-w-0 flex-1 truncate">Off</span>
                  </button>
                  {subtitleTracks.map((track) => {
                    const selected = track.selected;
                    const langLabel = languageName(track.lang);
                    const primary = track.external
                      ? langLabel
                        ? `${langLabel} · ${track.fileName ?? "External subtitle"}`
                        : (track.fileName ?? "External subtitle")
                      : (langLabel ?? track.title ?? `Track ${track.id}`);
                    const secondary =
                      !track.external &&
                      track.title &&
                      track.title.toLowerCase() !== (langLabel ?? "").toLowerCase()
                        ? track.title
                        : null;
                    return (
                      <button
                        key={track.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => onSelectSubtitle(track.id)}
                        className={cn(
                          "flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition-colors",
                          selected
                            ? "border-white/15 bg-white/[0.08] text-white"
                            : "border-transparent text-white/65 hover:bg-white/[0.05] hover:text-white",
                        )}
                      >
                        <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                          {selected && <Check size={13} />}
                        </span>
                        <span className="min-w-0 flex-1 truncate">
                          {primary}
                          {secondary && (
                            <span className="ml-1.5 text-white/40">{secondary}</span>
                          )}
                        </span>
                        <span className="shrink-0 rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[9px] uppercase tracking-wide text-white/45">
                          {track.external ? "External" : "Embedded"}
                        </span>
                      </button>
                    );
                  })}
                  {subtitleTracks.length === 0 && (
                    <p className="px-2.5 py-2 text-[11px] text-white/40">
                      No subtitle tracks are loaded for this movie yet.
                    </p>
                  )}
                </div>
              </div>

              <div>
                <p className="mb-1.5 px-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-white/35">
                  Your subtitle files
                </p>
                <div className="space-y-1">
                  {externalFiles.map((file) => {
                    const busy = externalFileBusyId === file.id;
                    return (
                      <button
                        key={file.id}
                        type="button"
                        aria-pressed={file.selected}
                        disabled={busy || !file.fileExists}
                        onClick={() => onUseExternalFile(file)}
                        title={
                          !file.fileExists
                            ? "The subtitle file is missing from disk"
                            : "Load this subtitle without restarting the movie"
                        }
                        className={cn(
                          "flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition-colors disabled:opacity-45",
                          file.selected
                            ? "border-white/15 bg-white/[0.08] text-white"
                            : "border-transparent text-white/65 hover:bg-white/[0.05] hover:text-white",
                        )}
                      >
                        <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                          {file.selected && <Check size={13} />}
                        </span>
                        <span className="min-w-0 flex-1 truncate">
                          {file.language ? languageName(file.language) ?? file.language : "Subtitle"}
                          <span className="ml-1.5 text-white/40">
                            {file.releaseName ?? file.fileName}
                          </span>
                        </span>
                        <span className="shrink-0 rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[9px] uppercase tracking-wide text-white/45">
                          {file.source === "downloaded" ? "Downloaded" : "Imported"}
                        </span>
                      </button>
                    );
                  })}
                  {externalFiles.length === 0 && (
                    <p className="px-2.5 py-2 text-[11px] text-white/40">
                      No downloaded or imported files yet.
                    </p>
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <button
                type="button"
                onClick={onOpenFind}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#e8edf5] px-3 py-1.5 text-[11px] font-medium text-[#10131a] hover:bg-white"
              >
                <Search size={13} />
                Find subtitles…
              </button>
              <button
                type="button"
                onClick={onImportSubtitle}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/12 px-3 py-1.5 text-[11px] text-white/75 hover:bg-white/[0.06] hover:text-white"
              >
                <FolderOpen size={13} />
                Import subtitle file…
              </button>
              <span className="text-[10px] text-white/35">
                Changing subtitles keeps the movie playing at its current position.
              </span>
            </div>
          </div>
        )}

        {tab === "display" && (
          <div className="grid gap-x-6 gap-y-4 md:grid-cols-2">
            <div>
              <p className="mb-1.5 px-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-white/35">
                Video display
              </p>
              <div className="space-y-1.5">
                {DISPLAY_MODES.map((mode) => {
                  const active = settings.cinemaDisplayMode === mode.value;
                  return (
                    <button
                      key={mode.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => void updateSettings({ cinemaDisplayMode: mode.value })}
                      className={cn(
                        "flex w-full items-start gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors",
                        active
                          ? "border-white/15 bg-white/[0.08] text-white"
                          : "border-transparent text-white/65 hover:bg-white/[0.05] hover:text-white",
                      )}
                    >
                      <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                        {active && <Check size={13} />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-xs font-medium">{mode.label}</span>
                        <span className="mt-0.5 block text-[10px] leading-snug text-white/45">
                          {mode.hint}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
              {settings.cinemaDisplayMode === "stretch" && (
                <p className="mt-2 rounded-lg border border-amber-300/20 bg-amber-300/10 px-2.5 py-1.5 text-[10px] leading-snug text-amber-100/85">
                  Stretch changes the image proportions. Use Original / Fit or Fill Screen to
                  keep the real shape.
                </p>
              )}
              <p className="mt-2 px-1 text-[10px] leading-snug text-white/35">
                Changing the display mode keeps playback at the current position.
              </p>
            </div>

            <div className="space-y-3.5">
              {settings.cinemaDisplayMode === "zoom" && (
                <div className="space-y-3 rounded-xl border border-white/[0.07] bg-white/[0.03] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[11px] font-medium text-white/80">Zoom &amp; position</p>
                    <button
                      type="button"
                      onClick={() => display.resetVideoTransform()}
                      className="inline-flex items-center gap-1 rounded-md border border-white/12 px-2 py-0.5 text-[10px] text-white/65 hover:bg-white/[0.06] hover:text-white"
                    >
                      <RotateCcw size={11} />
                      Reset zoom
                    </button>
                  </div>
                  <SettingSlider
                    label="Zoom"
                    value={transform.zoomPercent}
                    min={100}
                    max={300}
                    step={5}
                    suffix="%"
                    onPreview={(value) => display.setZoomLevel(value, false)}
                    onCommit={(value) => display.setZoomLevel(value)}
                  />
                  <SettingSlider
                    label="Horizontal position"
                    value={transform.panXPercent}
                    min={-100}
                    max={100}
                    suffix="%"
                    onPreview={(value) => display.setVideoPosition({ panXPercent: value }, false)}
                    onCommit={(value) => display.setVideoPosition({ panXPercent: value })}
                  />
                  <SettingSlider
                    label="Vertical position"
                    value={transform.panYPercent}
                    min={-100}
                    max={100}
                    suffix="%"
                    onPreview={(value) => display.setVideoPosition({ panYPercent: value }, false)}
                    onCommit={(value) => display.setVideoPosition({ panYPercent: value })}
                  />
                </div>
              )}

              <div className="space-y-3 rounded-xl border border-white/[0.07] bg-white/[0.03] p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] font-medium text-white/80">
                    Crop encoded black bars
                  </p>
                  <button
                    type="button"
                    onClick={() => display.clearCrop()}
                    className="inline-flex items-center gap-1 rounded-md border border-white/12 px-2 py-0.5 text-[10px] text-white/65 hover:bg-white/[0.06] hover:text-white"
                  >
                    <RotateCcw size={11} />
                    Reset crop
                  </button>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span id="auto-crop-label" className="text-[11px] text-white/65">
                    Remove them automatically when a movie opens
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.cinemaAutoCrop}
                    aria-labelledby="auto-crop-label"
                    onClick={() => {
                      if (settings.cinemaAutoCrop) display.dropAutomaticCrop();
                      else display.startAutomaticCrop();
                      void updateSettings({ cinemaAutoCrop: !settings.cinemaAutoCrop });
                    }}
                    className={cn(
                      "relative h-5 w-9 shrink-0 rounded-full transition-colors",
                      settings.cinemaAutoCrop ? "bg-[#e8edf5]" : "bg-white/15",
                    )}
                  >
                    <span
                      className={cn(
                        "absolute left-0 top-0.5 h-4 w-4 rounded-full bg-[#0d0f13] shadow transition-transform",
                        settings.cinemaAutoCrop ? "translate-x-[18px]" : "translate-x-0.5",
                      )}
                    />
                  </button>
                </div>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    disabled={detection === "running"}
                    onClick={() => void display.detectBlackBars("manual")}
                    className="shrink-0 rounded-lg border border-white/12 px-2.5 py-1 text-[11px] text-white/75 hover:bg-white/[0.06] hover:text-white disabled:opacity-45"
                  >
                    <span className="block text-[11px]">Detect black bars</span>
                  </button>
                  <p className="text-[10px] leading-snug text-white/55" aria-live="polite">
                    {detectionMessage}
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-3">
                  {CROP_EDGES.map((edge) => (
                    <SettingSlider
                      key={edge.key}
                      label={edge.label}
                      value={transform[edge.key]}
                      min={0}
                      max={30}
                      step={0.5}
                      suffix="%"
                      onPreview={(value) => display.setCrop({ [edge.key]: value }, false)}
                      onCommit={(value) => display.setCrop({ [edge.key]: value })}
                    />
                  ))}
                </div>
                <p className="text-[10px] leading-snug text-white/35">
                  Only for black bars stored inside the video file, which is never changed.
                  Dark scenes can hide the real edge, so check the result.
                </p>
              </div>

              <div className="flex items-center justify-between gap-2 px-1">
                <span className="text-[10px] text-white/35">
                  The mode is saved for all movies; zoom and crop for this movie.
                </span>
                <button
                  type="button"
                  onClick={() => {
                    display.resetAll();
                    void updateSettings({ cinemaDisplayMode: "fit" });
                  }}
                  className="rounded-lg border border-white/12 px-2.5 py-1 text-[11px] text-white/65 hover:bg-white/[0.06] hover:text-white"
                >
                  Reset display
                </button>
              </div>
            </div>
          </div>
        )}

        {tab === "audio" && (
          <div className="space-y-2">
            <p className="mb-1.5 px-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-white/35">
              Audio tracks
            </p>
            {audioTracks.length === 0 && (
              <p className="rounded-xl border border-white/[0.07] bg-white/[0.03] px-3 py-4 text-center text-xs text-white/45">
                No audio tracks were reported by the player for this movie.
              </p>
            )}
            {audioTracks.map((track) => {
              const parts = [
                languageName(track.lang) ?? track.lang ?? null,
                track.codec ? track.codec.toUpperCase() : null,
                track.channels && track.channels > 0 ? `${track.channels} ch` : null,
              ].filter(Boolean) as string[];
              return (
                <button
                  key={track.id}
                  type="button"
                  aria-pressed={track.selected}
                  onClick={() => void player.selectAudioTrack(track.id)}
                  className={cn(
                    "flex w-full items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors",
                    track.selected
                      ? "border-white/15 bg-white/[0.08] text-white"
                      : "border-white/[0.05] bg-white/[0.02] text-white/70 hover:bg-white/[0.05] hover:text-white",
                  )}
                >
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                    {track.selected && <Check size={14} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-1.5 text-xs font-medium">
                      <span className="truncate">{parts[0] ?? "Audio"}</span>
                      {track.lang && parts[0] && (
                        <span className="text-[10px] font-normal uppercase text-white/35">
                          {track.lang}
                        </span>
                      )}
                      {track.default && (
                        <span className="rounded-full border border-white/15 px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wide text-white/55">
                          Default
                        </span>
                      )}
                    </span>
                    <span className="mt-0.5 block truncate text-[11px] text-white/45">
                      {track.title ? `${track.title} · ` : ""}
                      {parts.slice(1).join(" · ") || "Audio format not reported"}
                    </span>
                  </span>
                </button>
              );
            })}
            <p className="px-1 pt-1 text-[10px] text-white/35">
              Switching tracks continues playback without seeking.
            </p>
          </div>
        )}

        {tab === "appearance" && (
          <div className="grid gap-x-6 gap-y-4 md:grid-cols-2">
            <div className="space-y-3.5">
              <SettingSlider
                label="Font size"
                value={settings.cinemaSubtitleFontSize}
                min={24}
                max={90}
                suffix=" px"
                onCommit={(value) => void updateSettings({ cinemaSubtitleFontSize: value })}
              />
              <SettingSlider
                label="Background opacity"
                value={settings.cinemaSubtitleBackgroundOpacity}
                min={0}
                max={1}
                step={0.05}
                suffix="%"
                onCommit={(value) =>
                  void updateSettings({ cinemaSubtitleBackgroundOpacity: value })
                }
              />
              <SettingSlider
                label="Distance from bottom"
                value={settings.cinemaSubtitleVerticalPosition}
                min={0}
                max={40}
                suffix="%"
                onCommit={(value) =>
                  void updateSettings({ cinemaSubtitleVerticalPosition: value })
                }
              />
            </div>
            <div className="space-y-3.5">
              <label className="block">
                <span className="mb-1.5 block text-[11px] text-white/65">Font family</span>
                <select
                  value={settings.cinemaSubtitleFontFamily}
                  onChange={(event) =>
                    void updateSettings({ cinemaSubtitleFontFamily: event.target.value })
                  }
                  className="h-8 w-full rounded-lg border border-white/12 bg-white/[0.04] px-2.5 text-xs text-white outline-none focus:border-white/30"
                >
                  {fontOptions.map((family) => (
                    <option key={family} value={family} className="bg-[#14171d] text-white">
                      {family}
                    </option>
                  ))}
                </select>
              </label>
              <div>
                <span className="mb-1.5 block text-[11px] text-white/65">Text color</span>
                <div className="flex items-center gap-2">
                  {TEXT_COLORS.map((color) => {
                    const active =
                      settings.cinemaSubtitleTextColor.toLowerCase() === color.value.toLowerCase();
                    return (
                      <button
                        key={color.value}
                        type="button"
                        title={color.label}
                        aria-label={color.label}
                        aria-pressed={active}
                        onClick={() => void updateSettings({ cinemaSubtitleTextColor: color.value })}
                        className={cn(
                          "h-6 w-6 rounded-full border-2 transition-transform hover:scale-110",
                          active ? "border-white" : "border-white/20",
                        )}
                        style={{ backgroundColor: color.value }}
                      />
                    );
                  })}
                  <label className="ml-1 inline-flex items-center gap-1.5 text-[11px] text-white/50">
                    Custom
                    <input
                      type="color"
                      aria-label="Custom subtitle text color"
                      value={settings.cinemaSubtitleTextColor}
                      onChange={(event) =>
                        void updateSettings({ cinemaSubtitleTextColor: event.target.value })
                      }
                      className="h-6 w-8 cursor-pointer rounded border border-white/15 bg-transparent p-0"
                    />
                  </label>
                </div>
              </div>
              <SettingSlider
                label="Maximum width"
                value={settings.cinemaSubtitleMaxWidth}
                min={40}
                max={100}
                suffix="%"
                onCommit={(value) => void updateSettings({ cinemaSubtitleMaxWidth: value })}
              />
            </div>
            <div className="flex items-center justify-between gap-2 md:col-span-2">
              <span className="text-[10px] text-white/35">
                Subtitle appearance is saved automatically and applies immediately.
              </span>
              <button
                type="button"
                onClick={() => void updateSettings(APPEARANCE_DEFAULTS)}
                className="rounded-lg border border-white/12 px-2.5 py-1 text-[11px] text-white/65 hover:bg-white/[0.06] hover:text-white"
              >
                Reset to defaults
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
