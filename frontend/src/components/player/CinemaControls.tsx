import {
  AudioLines,
  Captions,
  CaptionsOff,
  Maximize2,
  Minimize2,
  Monitor,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Volume1,
  Volume2,
  VolumeX,
} from "lucide-react";
import type { ReactNode } from "react";
import { usePlayer } from "../../hooks/usePlayer";
import { useSettings } from "../../hooks/useSettings";
import type { useVideoDisplay } from "../../hooks/useVideoDisplay";
import type { SubtitleFileSummary } from "../../types";
import { cn } from "../../utils/cn";
import { isLiveOn } from "../../utils/liveSubtitles";
import { formatSpeed, formatTime, nearestSpeed } from "../../utils/format";
import {
  CinemaSettingsPanel,
  DISPLAY_MODE_LABELS,
  type CinemaSettingsTab,
} from "./CinemaSettingsPanel";
import { CinemaTimeline } from "./CinemaTimeline";

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

function CtrlButton({
  label,
  hint,
  onClick,
  active,
  disabled,
  children,
}: {
  label: string;
  hint?: string;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  const title = hint ? `${label} (${hint})` : label;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={active}
      title={title}
      className={cn(
        "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 disabled:cursor-not-allowed disabled:opacity-35",
        active
          ? "bg-white/15 text-white"
          : "text-white/75 hover:bg-white/10 hover:text-white",
      )}
    >
      {children}
    </button>
  );
}

interface CinemaControlsProps {
  visible: boolean;
  videoDisplay: ReturnType<typeof useVideoDisplay>;
  onActivity: () => void;
  feedback: ReactNode;
  settingsOpen: boolean;
  settingsTab: CinemaSettingsTab;
  onToggleSettings: () => void;
  onOpenDisplay: () => void;
  onOpenSettingsTab: (tab: CinemaSettingsTab) => void;
  onCloseSettings: () => void;
  onSelectSubtitle: (trackId: number | null) => void;
  onEnableSubtitles: () => void;
  onToggleSubtitles: () => void;
  onOpenFind: () => void;
  onImportSubtitle: () => void;
  externalFiles: SubtitleFileSummary[];
  onUseExternalFile: (file: SubtitleFileSummary) => void;
  externalFileBusyId: number | null;
  onTogglePlay: () => void;
  onSeekBy: (deltaMs: number) => void;
  onSeek: (positionMs: number) => void;
}

export function CinemaControls({
  visible,
  videoDisplay,
  onActivity,
  feedback,
  settingsOpen,
  settingsTab,
  onToggleSettings,
  onOpenDisplay,
  onOpenSettingsTab,
  onCloseSettings,
  onSelectSubtitle,
  onEnableSubtitles,
  onToggleSubtitles,
  onOpenFind,
  onImportSubtitle,
  externalFiles,
  onUseExternalFile,
  externalFileBusyId,
  onTogglePlay,
  onSeekBy,
  onSeek,
}: CinemaControlsProps) {
  const player = usePlayer();
  const { settings } = useSettings();
  const { state } = player;
  const busy = state.status === "idle" || state.status === "loading";
  const showLoading = state.status === "loading";
  const canSeek = state.status !== "idle" && state.status !== "error" && state.durationMs != null && state.durationMs > 0;
  const isPlaying = state.status === "playing";
  const seekStepSeconds = settings?.seekStepSeconds ?? 5;
  const seekStepMs = seekStepSeconds * 1000;
  const activeSubtitle = state.subtitleTracks.find((track) => track.selected) ?? null;
  const subtitlesActive = (activeSubtitle != null || isLiveOn(state.live)) && state.subtitleVisible;
  const volume = state.volume;
  const displayModeLabel = DISPLAY_MODE_LABELS[settings?.cinemaDisplayMode ?? "fit"];
  const VolumeIcon = volume <= 0 ? VolumeX : volume < 50 ? Volume1 : Volume2;

  return (
    <div
      className={cn(
        "absolute inset-x-0 bottom-0 z-30 transition-opacity duration-200 ease-out",
        visible || settingsOpen ? "opacity-100" : "pointer-events-none opacity-0",
      )}
      onMouseMove={onActivity}
      onMouseDown={onActivity}
    >
      <div className="mx-auto w-full max-w-[1680px] px-2.5 pb-2.5 sm:px-4">
        {settingsOpen && (
          <div className="mb-2 ml-auto h-[300px] w-full max-w-[860px]">
            <CinemaSettingsPanel
              videoDisplay={videoDisplay}
              tab={settingsTab}
              onTabChange={onOpenSettingsTab}
              onClose={onCloseSettings}
              onSelectSubtitle={onSelectSubtitle}
              onEnableSubtitles={onEnableSubtitles}
              onOpenFind={onOpenFind}
              onImportSubtitle={onImportSubtitle}
              externalFiles={externalFiles}
              onUseExternalFile={onUseExternalFile}
              externalFileBusyId={externalFileBusyId}
            />
          </div>
        )}

        <div
          data-video-cutout="bottom"
          className="relative rounded-2xl border border-white/[0.07] bg-[#0b0c0f] px-3.5 pb-2 pt-3.5"
        >
          {feedback && (
            <div className="pointer-events-none absolute bottom-[15px] left-1/2 z-10 -translate-x-1/2">
              {feedback}
            </div>
          )}
          <CinemaTimeline
            positionMs={state.positionMs}
            durationMs={state.durationMs}
            disabled={!canSeek}
            onSeek={onSeek}
          />
          <div className="mt-0.5 flex items-center gap-1 sm:gap-1.5">
            <CtrlButton
              label={`Back ${seekStepSeconds} seconds`}
              hint="Left arrow"
              onClick={() => onSeekBy(-seekStepMs)}
              disabled={!canSeek}
            >
              <RotateCcw size={17} />
            </CtrlButton>

            <button
              type="button"
              onClick={onTogglePlay}
              disabled={busy && !showLoading}
              aria-label={isPlaying ? "Pause" : "Play"}
              title={isPlaying ? "Pause (Space)" : "Play (Space)"}
              className="mx-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white text-[#0b0d11] shadow-[0_2px_12px_rgba(255,255,255,0.18)] transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {showLoading ? (
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-black/20 border-t-black/80" />
              ) : isPlaying ? (
                <Pause size={18} fill="currentColor" />
              ) : (
                <Play size={18} fill="currentColor" className="ml-0.5" />
              )}
            </button>

            <CtrlButton
              label={`Forward ${seekStepSeconds} seconds`}
              hint="Right arrow"
              onClick={() => onSeekBy(seekStepMs)}
              disabled={!canSeek}
            >
              <RotateCw size={17} />
            </CtrlButton>

            <div className="mx-1 h-5 w-px bg-white/10" />

            <CtrlButton
              label={volume <= 0 ? "Unmute" : "Mute"}
              hint="M"
              onClick={() => void player.toggleMute()}
              disabled={state.status === "idle" || state.status === "error"}
            >
              <VolumeIcon size={18} />
            </CtrlButton>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={volume}
              aria-label="Volume"
              onChange={(event) => void player.setVolume(Number(event.target.value))}
              onMouseDown={onActivity}
              disabled={state.status === "idle" || state.status === "error"}
              className="cinema-slider hidden w-[74px] sm:block"
              style={{ ["--range-progress" as string]: `${volume}%` }}
            />

            <span className="ml-1.5 hidden shrink-0 items-center gap-1 text-[11px] tabular-nums text-white/85 md:inline-flex">
              {formatTime(state.positionMs)}
              <span className="text-white/35">/</span>
              <span className="text-white/45">
                {state.durationMs ? formatTime(state.durationMs) : "--:--"}
              </span>
            </span>

            <div className="flex-1" />

            <select
              aria-label="Playback speed"
              title="Playback speed"
              value={nearestSpeed(state.speed, SPEED_OPTIONS)}
              onChange={(event) => void player.setSpeed(Number(event.target.value))}
              disabled={busy}
              className="mr-0.5 h-8 cursor-pointer appearance-none rounded-full bg-transparent px-2 text-[11px] tabular-nums text-white/50 outline-none transition-colors hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/40 disabled:opacity-40"
            >
              {SPEED_OPTIONS.map((speed) => (
                <option key={speed} value={speed} className="bg-[#14171d] text-white">
                  {formatSpeed(speed)}
                </option>
              ))}
            </select>

            <CtrlButton
              label="Subtitles"
              hint="C"
              onClick={onToggleSubtitles}
              active={subtitlesActive}
              disabled={state.status === "idle" || state.status === "error"}
            >
              {subtitlesActive ? <Captions size={18} /> : <CaptionsOff size={18} />}
            </CtrlButton>

            <button
              type="button"
              onClick={onOpenDisplay}
              disabled={state.status === "idle" || state.status === "error"}
              aria-label={`Display mode: ${displayModeLabel}`}
              aria-pressed={settingsOpen && settingsTab === "display"}
              title={`Display mode (${displayModeLabel})`}
              className={cn(
                "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 disabled:cursor-not-allowed disabled:opacity-35",
                settingsOpen && settingsTab === "display"
                  ? "bg-white/15 text-white"
                  : "text-white/75 hover:bg-white/10 hover:text-white",
              )}
            >
              <Monitor size={17} />
              <span className="hidden text-[11px] md:inline">{displayModeLabel}</span>
            </button>

            <CtrlButton
              label="Audio and subtitle settings"
              onClick={() => (settingsOpen ? onCloseSettings() : onToggleSettings())}
              active={settingsOpen}
              disabled={state.status === "idle" || state.status === "error"}
            >
              {settingsOpen ? <SlidersHorizontal size={17} /> : <AudioLines size={17} />}
            </CtrlButton>

            <CtrlButton
              label={state.fullscreen ? "Exit fullscreen" : "Enter fullscreen"}
              hint="F"
              onClick={() => void player.setFullscreen(!state.fullscreen)}
              disabled={state.status === "idle"}
            >
              {state.fullscreen ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
            </CtrlButton>
          </div>
        </div>
      </div>
    </div>
  );
}
