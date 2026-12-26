import {
  AlertCircle,
  ArrowLeft,
  Clapperboard,
  Film,
  GraduationCap,
  Play,
  RotateCcw,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigation } from "../../hooks/useNavigation";
import { usePlayer } from "../../hooks/usePlayer";
import { usePlayerHotkeys } from "../../hooks/usePlayerHotkeys";
import { useSettings } from "../../hooks/useSettings";
import type { SubtitleStudyApi } from "../../hooks/useSubtitleStudy";
import { useVideoBounds } from "../../hooks/useVideoBounds";
import { subtitleService } from "../../services/subtitleService";
import { videoPlayerService } from "../../services/videoPlayerService";
import type { CinemaDisplay, CinemaSubtitleStyle, SubtitleFileSummary } from "../../types";
import { cn } from "../../utils/cn";
import { formatTime } from "../../utils/format";
import { CinemaControls } from "./CinemaControls";
import type { CinemaSettingsTab } from "./CinemaSettingsPanel";

const DOCK_HEIGHT = 80;
const DOCK_HEIGHT_EXPANDED = 376;
const CONTROLS_HIDE_DELAY_MS = 2600;

interface CinemaPlayerProps {
  movieId: number;
  study: SubtitleStudyApi;
  findOpen: boolean;
  onOpenFind: () => void;
}

/**
 * Immersive Cinema Mode. The movie is rendered by MPV directly into the
 * surface rectangle; subtitles are drawn by MPV over the picture with the
 * user's cinema style. The WebView only provides the slim top bar, the
 * reserved control dock below the picture and the opening/error/ended states.
 */
export function CinemaPlayer({
  movieId,
  study,
  findOpen,
  onOpenFind,
}: CinemaPlayerProps) {
  const { navigate } = useNavigation();
  const player = usePlayer();
  const { settings, updateSettings } = useSettings();
  const { state } = player;

  const surfaceRef = useVideoBounds<HTMLDivElement>(movieId != null);
  const isPlaying = state.status === "playing";
  const controllable = state.status !== "idle" && state.status !== "loading" && state.status !== "error";
  const canSeek = controllable && state.durationMs != null && state.durationMs > 0;

  const [controlsVisible, setControlsVisible] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<CinemaSettingsTab>("subtitles");
  const [feedback, setFeedback] = useState<string | null>(null);
  const [externalBusyId, setExternalBusyId] = useState<number | null>(null);

  const hideTimer = useRef<number | null>(null);
  const feedbackTimer = useRef<number | null>(null);
  // The reserved dock and windowed top bar collapse together with the control
  // fade so the native MPV surface can fill the whole window/display.
  const chromeCollapsed = !controlsVisible && !settingsOpen && !findOpen;
  const lastSubtitleId = useRef<number | null>(null);
  const wakeRef = useRef<() => void>(() => undefined);
  const doubleClickRef = useRef<() => void>(() => undefined);

  const showFeedback = useCallback((text: string) => {
    setFeedback(text);
    if (feedbackTimer.current != null) window.clearTimeout(feedbackTimer.current);
    feedbackTimer.current = window.setTimeout(() => setFeedback(null), 1100);
  }, []);

  const clearHideTimer = useCallback(() => {
    if (hideTimer.current != null) {
      window.clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
  }, []);

  const scheduleHide = useCallback(() => {
    clearHideTimer();
    const canHide =
      (isPlaying || state.status === "paused") && !settingsOpen && !findOpen;
    if (!canHide) return;
    hideTimer.current = window.setTimeout(() => {
      setControlsVisible(false);
      hideTimer.current = null;
    }, CONTROLS_HIDE_DELAY_MS);
  }, [clearHideTimer, findOpen, isPlaying, settingsOpen, state.status]);

  const wake = useCallback(() => {
    setControlsVisible(true);
    scheduleHide();
  }, [scheduleHide]);
  wakeRef.current = wake;

  // Auto-hide runs while playing and while paused so the picture can use the
  // whole display; loading, ended, error, an open menu or the Find Subtitles
  // dialog keep the controls and chrome visible.
  useEffect(() => {
    const canAutoHide =
      (isPlaying || state.status === "paused") && !settingsOpen && !findOpen;
    if (!canAutoHide) {
      clearHideTimer();
      setControlsVisible(true);
    } else {
      scheduleHide();
    }
    return clearHideTimer;
  }, [isPlaying, state.status, settingsOpen, findOpen, scheduleHide, clearHideTimer]);

  useEffect(
    () => () => {
      if (feedbackTimer.current != null) window.clearTimeout(feedbackTimer.current);
      clearHideTimer();
    },
    [clearHideTimer],
  );

  // Opening the menu reveals the chrome; closing it returns to the idle hide
  // behavior.
  useEffect(() => {
    if (settingsOpen) {
      clearHideTimer();
      setControlsVisible(true);
    } else {
      wake();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsOpen]);

  const activeSubtitle = useMemo(
    () => state.subtitleTracks.find((track) => track.selected) ?? null,
    [state.subtitleTracks],
  );
  useEffect(() => {
    if (activeSubtitle) lastSubtitleId.current = activeSubtitle.id;
  }, [activeSubtitle]);

  // Native cursor watcher: MPV owns the video rectangle, so mouse movement and
  // double-clicks over the picture come from the Rust watcher as events.
  const handleVideoDoubleClick = useCallback(() => {
    if (state.status === "idle" || findOpen) return;
    wakeRef.current();
    void player.setFullscreen(!state.fullscreen);
  }, [findOpen, player, state.fullscreen, state.status]);
  doubleClickRef.current = handleVideoDoubleClick;

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void videoPlayerService.setCinemaMouseWatch(true);
    videoPlayerService
      .onCinemaActivity((activity) => {
        if (cancelled) return;
        if (activity === "move") {
          wakeRef.current();
        } else if (activity === "doubleClick") {
          doubleClickRef.current();
        }
      })
      .then((stop) => {
        if (cancelled) stop();
        else unlisten = stop;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
      void videoPlayerService.setCinemaMouseWatch(false);
    };
  }, []);

  // Apply subtitle appearance to MPV. A short delay lets the video bounds
  // report settle after a resize or dock expansion so the max-width margin is
  // computed from the current picture rectangle.
  const layoutTick = useLayoutSettleTick(state.fullscreen, chromeCollapsed, settingsOpen);
  const style = useMemo<CinemaSubtitleStyle | null>(() => {
    if (!settings) return null;
    return {
      fontFamily: settings.cinemaSubtitleFontFamily,
      fontSize: settings.cinemaSubtitleFontSize,
      textColor: settings.cinemaSubtitleTextColor,
      backgroundOpacity: settings.cinemaSubtitleBackgroundOpacity,
      verticalPosition: settings.cinemaSubtitleVerticalPosition,
      maxWidth: settings.cinemaSubtitleMaxWidth,
    };
  }, [
    settings?.cinemaSubtitleFontFamily,
    settings?.cinemaSubtitleFontSize,
    settings?.cinemaSubtitleTextColor,
    settings?.cinemaSubtitleBackgroundOpacity,
    settings?.cinemaSubtitleVerticalPosition,
    settings?.cinemaSubtitleMaxWidth,
  ]);
  useEffect(() => {
    if (!style || state.status === "idle" || state.status === "error") return;
    const timer = window.setTimeout(() => {
      void videoPlayerService.applyCinemaSubtitleStyle(style).catch(() => undefined);
    }, 70);
    return () => window.clearTimeout(timer);
  }, [style, state.status, layoutTick]);

  // Apply the video display mode (Fit, Fill Screen, Stretch, Zoom), pan and
  // manual crop through MPV. It is re-applied when the movie becomes ready so
  // a crop can use the real source dimensions.
  const display = useMemo<CinemaDisplay | null>(() => {
    if (!settings) return null;
    return {
      mode: settings.cinemaDisplayMode,
      zoomPercent: settings.cinemaZoomPercent,
      panXPercent: settings.cinemaPanXPercent,
      panYPercent: settings.cinemaPanYPercent,
      cropTopPercent: settings.cinemaCropTopPercent,
      cropBottomPercent: settings.cinemaCropBottomPercent,
    };
  }, [
    settings?.cinemaDisplayMode,
    settings?.cinemaZoomPercent,
    settings?.cinemaPanXPercent,
    settings?.cinemaPanYPercent,
    settings?.cinemaCropTopPercent,
    settings?.cinemaCropBottomPercent,
  ]);
  useEffect(() => {
    if (!display || state.status === "idle" || state.status === "error") return;
    const timer = window.setTimeout(() => {
      void videoPlayerService.applyCinemaDisplay(display).catch(() => undefined);
    }, 70);
    return () => window.clearTimeout(timer);
  }, [display, state.status, state.videoReady, layoutTick]);

  // Subtitle selection helpers that keep the saved backend selection in sync.
  const selectSubtitle = useCallback(
    async (trackId: number | null) => {
      await player.selectSubtitleTrack(trackId);
      if (trackId === null) {
        void subtitleService.clearSelection(movieId).catch(() => undefined);
      } else {
        const track = state.subtitleTracks.find((item) => item.id === trackId);
        if (track && !track.external) {
          void subtitleService.clearSelection(movieId).catch(() => undefined);
        }
      }
      if (trackId != null) lastSubtitleId.current = trackId;
    },
    [movieId, player, state.subtitleTracks],
  );

  const useExternal = useCallback(
    async (file: SubtitleFileSummary) => {
      setExternalBusyId(file.id);
      try {
        await study.selectFile(file.id);
        showFeedback("Subtitle loaded");
      } catch {
        // study.error carries the message; the settings panel shows it.
        setSettingsTab("subtitles");
      } finally {
        setExternalBusyId(null);
      }
    },
    [showFeedback, study],
  );

  const enableSubtitles = useCallback(() => {
    if (activeSubtitle) {
      if (!state.subtitleVisible) void player.setSubtitleVisibility(true);
      return;
    }
    const remembered =
      state.subtitleTracks.find((track) => track.id === lastSubtitleId.current) ??
      state.subtitleTracks[0] ??
      null;
    if (remembered) {
      void selectSubtitle(remembered.id);
      return;
    }
    const fallback = study.files.find((file) => file.fileExists) ?? null;
    if (fallback) {
      void useExternal(fallback);
      return;
    }
    setSettingsTab("subtitles");
    setSettingsOpen(true);
  }, [
    activeSubtitle,
    player,
    selectSubtitle,
    state.subtitleTracks,
    state.subtitleVisible,
    study.files,
    useExternal,
  ]);

  const toggleSubtitles = useCallback(() => {
    if (!controllable) return;
    if (activeSubtitle) {
      void player.setSubtitleVisibility(!state.subtitleVisible);
    } else {
      enableSubtitles();
    }
    wake();
  }, [activeSubtitle, controllable, enableSubtitles, player, state.subtitleVisible, wake]);

  // Playback actions with temporary feedback.
  const replayFromStart = useCallback(async () => {
    await player.seek(0);
    await player.togglePause();
  }, [player]);

  const togglePlay = useCallback(() => {
    if (state.status === "ended") {
      void replayFromStart();
      showFeedback("Playing");
      wake();
      return;
    }
    if (!controllable) return;
    void player.togglePause();
    showFeedback(isPlaying ? "Paused" : "Playing");
    wake();
  }, [controllable, isPlaying, player, replayFromStart, showFeedback, state.status, wake]);

  const seekBy = useCallback(
    (deltaMs: number) => {
      if (!canSeek) return;
      void player.seekBy(deltaMs);
      const seconds = Math.abs(deltaMs) / 1000;
      showFeedback(`${deltaMs < 0 ? "−" : "+"}${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)}s`);
      wake();
    },
    [canSeek, player, showFeedback, wake],
  );

  const seekTo = useCallback(
    (positionMs: number) => {
      if (!canSeek) return;
      void player.seek(positionMs);
      showFeedback(formatTime(positionMs));
      wake();
    },
    [canSeek, player, showFeedback, wake],
  );

  const adjustVolume = useCallback(
    (delta: number) => {
      if (state.status === "idle" || state.status === "error") return;
      const next = Math.max(0, Math.min(100, Math.round(state.volume + delta)));
      void player.setVolume(next);
      showFeedback(next <= 0 ? "Muted" : `Volume ${next}%`);
      wake();
    },
    [player, showFeedback, state.status, state.volume, wake],
  );

  const toggleMute = useCallback(() => {
    if (state.status === "idle" || state.status === "error") return;
    const muting = state.volume > 0;
    void player.toggleMute();
    showFeedback(muting ? "Muted" : "Sound on");
    wake();
  }, [player, showFeedback, state.status, state.volume, wake]);

  usePlayerHotkeys({
    enabled: movieId != null && !findOpen,
    fullscreen: state.fullscreen,
    seekStepMs: (settings?.seekStepSeconds ?? 5) * 1000,
    togglePlay,
    seekBy,
    adjustVolume,
    toggleMute,
    toggleSubtitles,
    toggleFullscreen: () => {
      if (state.status !== "idle") {
        void player.setFullscreen(!state.fullscreen);
        wake();
      }
    },
    exitFullscreen: () => {
      setSettingsOpen(false);
      void player.setFullscreen(false);
      wake();
    },
  });

  // Escape closes the cinema settings menu before it exits fullscreen.
  useEffect(() => {
    if (!settingsOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        setSettingsOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [settingsOpen]);

  const switchToLearning = () => {
    setSettingsOpen(false);
    void updateSettings({ subtitleMode: "learning" });
  };

  const openFind = () => {
    setSettingsOpen(false);
    setControlsVisible(true);
    onOpenFind();
  };

  const openDisplayTab = () => {
    setControlsVisible(true);
    if (settingsOpen && settingsTab === "display") {
      setSettingsOpen(false);
    } else {
      setSettingsTab("display");
      setSettingsOpen(true);
    }
  };

  const showOpening = !state.videoReady && state.status !== "error" && state.status !== "ended";
  const dockHeight = settingsOpen ? DOCK_HEIGHT_EXPANDED : chromeCollapsed ? 0 : DOCK_HEIGHT;

  return (
    <div
      className={cn(
        "relative flex h-full min-h-0 select-none flex-col overflow-hidden bg-black text-white",
        state.fullscreen && "fixed inset-0 z-50",
        chromeCollapsed && "cursor-none",
      )}
      onMouseMove={wake}
      onMouseDown={wake}
    >
      {!state.fullscreen && (
        <header
          className={cn(
            "relative z-20 flex shrink-0 items-center gap-1.5 overflow-hidden border-b bg-[#08090b] px-2.5 transition-[height] duration-300 ease-out",
            chromeCollapsed ? "h-0 border-transparent" : "h-12 border-white/[0.06]",
          )}
          aria-hidden={chromeCollapsed}
        >
          <button
            type="button"
            onClick={() => navigate("library")}
            aria-label="Back to library"
            title="Back to library"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full text-white/70 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30"
          >
            <ArrowLeft size={17} />
          </button>
          <div className="min-w-0 flex-1 px-1">
            <h1 className="truncate text-[13px] font-medium tracking-tight text-white/90">
              {state.title ?? "Movie"}
            </h1>
          </div>
          <div
            className="flex items-center rounded-full border border-white/[0.07] bg-white/[0.04] p-0.5"
            role="group"
            aria-label="Player mode"
          >
            <button
              type="button"
              onClick={() => void updateSettings({ subtitleMode: "cinema" })}
              aria-pressed="true"
              title="Cinema Mode: pure movie watching"
              className="inline-flex items-center gap-1 rounded-full bg-white/15 px-2.5 py-1 text-[11px] font-medium text-white"
            >
              <Film size={12} />
              Cinema
            </button>
            <button
              type="button"
              onClick={switchToLearning}
              aria-pressed="false"
              title="Learning Mode: sentence study and shadowing"
              className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] text-white/50 transition-colors hover:text-white"
            >
              <GraduationCap size={12} />
              Learning
            </button>
          </div>
        </header>
      )}

      <div className="relative min-h-0 flex-1 bg-black">
        {/* The native MPV picture is placed exactly over this rectangle. */}
        <div
          ref={surfaceRef}
          className={cn("absolute inset-0 bg-black", chromeCollapsed && "cursor-none")}
          onDoubleClick={(event) => {
            if (event.target === event.currentTarget) handleVideoDoubleClick();
          }}
        >
          {showOpening && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black px-6 text-center">
              <span className="h-8 w-8 animate-spin rounded-full border-2 border-white/15 border-t-white/80" />
              <div>
                <p className="text-sm font-medium tracking-tight text-white/90">
                  Opening {state.title ?? "movie"}…
                </p>
                <p className="mt-1 text-xs text-white/40">Preparing the picture and sound.</p>
              </div>
            </div>
          )}

          {state.status === "error" && (
            <div className="absolute inset-0 flex items-center justify-center bg-black px-6">
              <div className="w-full max-w-md text-center">
                <div className="mx-auto mb-4 flex h-11 w-11 items-center justify-center rounded-full bg-white/[0.06] text-white/70">
                  <AlertCircle size={20} />
                </div>
                <h2 className="text-base font-medium tracking-tight text-white">Unable to play this movie</h2>
                <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-white/50">
                  {state.error ?? "The movie could not be played."}
                </p>
                <div className="mt-5 flex items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => void player.openMovie(movieId)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white px-4 text-xs font-medium text-[#0b0d11] transition-colors hover:bg-white/90"
                  >
                    <RotateCcw size={13} />
                    Try again
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate("library")}
                    className="inline-flex h-9 items-center rounded-full border border-white/15 px-4 text-xs text-white/75 transition-colors hover:bg-white/10 hover:text-white"
                  >
                    Back to library
                  </button>
                </div>
              </div>
            </div>
          )}

          {state.status === "ended" && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-5 bg-black px-6 text-center">
              <div>
                <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-white/[0.06] text-white/60">
                  <Clapperboard size={18} />
                </div>
                <p className="text-base font-medium tracking-tight text-white">{state.title ?? "The End"}</p>
                <p className="mt-1 text-xs text-white/40">Finished</p>
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void replayFromStart()}
                  className="inline-flex h-9 items-center gap-2 rounded-full bg-white px-4 text-xs font-medium text-[#0b0d11] transition-colors hover:bg-white/90"
                >
                  <Play size={14} fill="currentColor" />
                  Watch again
                </button>
                <button
                  type="button"
                  onClick={() => navigate("library")}
                  className="inline-flex h-9 items-center rounded-full border border-white/15 px-4 text-xs text-white/75 transition-colors hover:bg-white/10 hover:text-white"
                >
                  Back to library
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Reserved control dock below the picture; MPV cannot be covered by HTML. */}
      <div
        className="relative z-20 shrink-0 overflow-hidden bg-[#070809] transition-[height] duration-300 ease-out"
        style={{ height: dockHeight }}
      >
        <CinemaControls
          visible={controlsVisible}
          onOpenDisplay={openDisplayTab}
          onActivity={wake}
          feedback={
            feedback ? (
              <span className="rounded-full border border-white/10 bg-black/70 px-2.5 py-1 text-[11px] font-medium tabular-nums text-white/90 shadow-lg backdrop-blur-md">
                {feedback}
              </span>
            ) : null
          }
          settingsOpen={settingsOpen}
          settingsTab={settingsTab}
          onToggleSettings={() => {
            setSettingsTab("subtitles");
            setSettingsOpen(true);
          }}
          onOpenSettingsTab={setSettingsTab}
          onCloseSettings={() => setSettingsOpen(false)}
          onSelectSubtitle={(trackId) => void selectSubtitle(trackId)}
          onEnableSubtitles={enableSubtitles}
          onToggleSubtitles={toggleSubtitles}
          onOpenFind={openFind}
          onImportSubtitle={() => {
            setSettingsTab("subtitles");
            void study.importFile();
          }}
          externalFiles={study.files}
          onUseExternalFile={(file) => void useExternal(file)}
          externalFileBusyId={externalBusyId}
          onTogglePlay={togglePlay}
          onSeekBy={seekBy}
          onSeek={seekTo}
        />
      </div>

      {/* Find Subtitles is rendered by PlayerPage above this component. */}
      <span className="sr-only" aria-live="polite">
        {settingsOpen ? "Cinema settings open" : ""}
      </span>
    </div>
  );
}

/** Bumps once layout changes have settled (window resize, fullscreen or
 * chrome/menu transitions) so bounds-dependent subtitle margins and zoom
 * pan limits are recomputed from the final MPV rectangle. */
function useLayoutSettleTick(
  fullscreen: boolean,
  chromeCollapsed: boolean,
  settingsOpen: boolean,
): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let timer: number | undefined;
    const schedule = () => {
      if (timer != null) window.clearTimeout(timer);
      timer = window.setTimeout(() => setTick((value) => value + 1), 320);
    };
    window.addEventListener("resize", schedule);
    return () => {
      if (timer != null) window.clearTimeout(timer);
      window.removeEventListener("resize", schedule);
    };
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => setTick((value) => value + 1), 360);
    return () => window.clearTimeout(timer);
  }, [fullscreen, chromeCollapsed, settingsOpen]);
  return tick;
}
