import {
  Captions,
  CaptionsOff,
  FilePlus2,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
} from "lucide-react";
import { usePlayer } from "../../hooks/usePlayer";
import { cn } from "../../utils/cn";
import { formatSpeed, formatTime, nearestSpeed } from "../../utils/format";
import { isLiveOn } from "../../utils/liveSubtitles";
import { trackDisplayName } from "../../utils/subtitles";
import { IconButton } from "../common/IconButton";
import { LiveSubtitleOptions } from "./LiveSubtitleOptions";
import { SeekBar } from "./SeekBar";
import { VolumeControl } from "./VolumeControl";

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

export function PlayerControls({ className }: { className?: string }) {
  const {
    state,
    togglePause,
    seek,
    seekBy,
    setSpeed,
    setVolume,
    setSubtitleVisibility,
    selectSubtitleTrack,
    setLiveSubtitles,
    addSubtitleFile,
    setFullscreen,
  } = usePlayer();

  const busy = state.status === "idle" || state.status === "loading" || state.status === "error";
  const isPlaying = state.status === "playing";
  const canSeek = !busy && state.durationMs != null && state.durationMs > 0;
  const subtitleTracks = state.subtitleTracks;
  const selectedSubtitle = subtitleTracks.find((track) => track.selected) ?? null;
  const liveOn = isLiveOn(state.live);
  const hasSubtitle = liveOn || selectedSubtitle != null;

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      {(liveOn || state.live.state === "error") && <LiveSubtitleOptions variant="app" />}
      {state.subtitleError && state.live.state !== "error" && (
        <p role="alert" className="truncate text-xs text-danger" title={state.subtitleError}>
          {state.subtitleError}
        </p>
      )}
      <div className="flex items-center gap-2.5">
        <span className="w-12 shrink-0 text-right text-xs tabular-nums text-muted">
          {formatTime(state.positionMs)}
        </span>
        <SeekBar
          positionMs={state.positionMs}
          durationMs={state.durationMs}
          disabled={!canSeek}
          onSeek={(positionMs) => void seek(positionMs)}
        />
        <span className="w-12 shrink-0 text-xs tabular-nums text-muted">
          {state.durationMs ? formatTime(state.durationMs) : "--:--"}
        </span>
      </div>

      <div className="flex items-center gap-1">
        <IconButton label="Back 5 seconds" onClick={() => void seekBy(-5000)} disabled={!canSeek}>
          <RotateCcw size={17} />
        </IconButton>

        <button
          type="button"
          onClick={() => void togglePause()}
          disabled={busy}
          aria-label={isPlaying ? "Pause" : "Play"}
          title={isPlaying ? "Pause (Space)" : "Play (Space)"}
          className="mx-0.5 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent text-app transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-panel disabled:cursor-not-allowed disabled:opacity-40"
        >
          {isPlaying ? (
            <Pause size={18} fill="currentColor" />
          ) : (
            <Play size={18} fill="currentColor" className="ml-0.5" />
          )}
        </button>

        <IconButton label="Forward 5 seconds" onClick={() => void seekBy(5000)} disabled={!canSeek}>
          <RotateCw size={17} />
        </IconButton>

        <div className="mx-2 h-5 w-px bg-border" />

        <VolumeControl
          volume={state.volume}
          disabled={state.status === "idle" || state.status === "error"}
          onVolume={(volume) => void setVolume(volume)}
        />

        <div className="flex-1" />

        <label className="flex items-center gap-1.5 text-xs text-muted">
          <span className="hidden sm:inline">Speed</span>
          <select
            aria-label="Playback speed"
            value={nearestSpeed(state.speed, SPEED_OPTIONS)}
            onChange={(event) => void setSpeed(Number(event.target.value))}
            disabled={busy}
            className="h-8 rounded-md border border-border bg-panel-2 px-2 text-xs text-text outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40"
          >
            {SPEED_OPTIONS.map((speed) => (
              <option key={speed} value={speed}>
                {formatSpeed(speed)}
              </option>
            ))}
          </select>
        </label>

        <label className="flex items-center gap-1.5 text-xs text-muted">
          <span className="hidden xl:inline">Subtitles</span>
          <select
            aria-label="Subtitle track"
            value={liveOn ? "live" : selectedSubtitle ? String(selectedSubtitle.id) : "off"}
            onChange={(event) => {
              const value = event.target.value;
              if (value === "live") void setLiveSubtitles(true);
              else void selectSubtitleTrack(value === "off" ? null : Number(value));
            }}
            disabled={busy}
            title={
              selectedSubtitle
                ? `Subtitle track: ${trackDisplayName(selectedSubtitle)}`
                : "Subtitle track"
            }
            className="h-8 max-w-[150px] rounded-md border border-border bg-panel-2 px-2 text-xs text-text outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40 xl:max-w-[240px]"
          >
            <option value="off">Off</option>
            <option value="live">Live subtitles (AI)</option>
            {subtitleTracks.map((track) => (
              <option key={track.id} value={String(track.id)}>
                {trackDisplayName(track)}
              </option>
            ))}
          </select>
        </label>

        <IconButton
          label="Load subtitle file…"
          onClick={() => void addSubtitleFile()}
          disabled={busy}
        >
          <FilePlus2 size={17} />
        </IconButton>

        <IconButton
          label={state.subtitleVisible ? "Hide subtitles (C)" : "Show subtitles (C)"}
          active={state.subtitleVisible && hasSubtitle}
          onClick={() => void setSubtitleVisibility(!state.subtitleVisible)}
          disabled={busy || !hasSubtitle}
        >
          {state.subtitleVisible && hasSubtitle ? (
            <Captions size={18} />
          ) : (
            <CaptionsOff size={18} />
          )}
        </IconButton>

        <IconButton
          label={state.fullscreen ? "Exit fullscreen (F)" : "Enter fullscreen (F)"}
          onClick={() => void setFullscreen(!state.fullscreen)}
          disabled={state.status === "idle"}
        >
          {state.fullscreen ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
        </IconButton>
      </div>
    </div>
  );
}
