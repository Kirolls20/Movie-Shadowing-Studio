import {
  ArrowLeft,
  Clapperboard,
  Film,
  GraduationCap,
  PanelRightOpen,
  Play,
  RotateCcw,
  Search,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../components/common/Button";
import { IconButton } from "../components/common/IconButton";
import { Spinner } from "../components/common/Spinner";
import { CinemaPlayer } from "../components/player/CinemaPlayer";
import { FindSubtitlesDialog } from "../components/player/FindSubtitlesDialog";
import { PlayerControls } from "../components/player/PlayerControls";
import { SubtitleStudyPanel } from "../components/player/SubtitleStudyPanel";
import { useWordSaver } from "../components/player/WordSaver";
import { useNavigation } from "../hooks/useNavigation";
import { usePlayer } from "../hooks/usePlayer";
import { usePlayerHotkeys } from "../hooks/usePlayerHotkeys";
import { useSettings } from "../hooks/useSettings";
import { useShadowPractice } from "../hooks/useShadowPractice";
import { useSubtitleStudy, type SubtitleStudyApi } from "../hooks/useSubtitleStudy";
import { useVideoBounds } from "../hooks/useVideoBounds";
import { useVocabulary } from "../hooks/useVocabulary";
import { cn } from "../utils/cn";
import { formatTime } from "../utils/format";

function statusLabel(status: string): string {
  switch (status) {
    case "playing":
      return "Playing";
    case "paused":
      return "Paused";
    case "loading":
      return "Opening…";
    case "ended":
      return "Finished";
    case "error":
      return "Playback error";
    default:
      return "No movie";
  }
}

function NoMovieSelected() {
  const { navigate } = useNavigation();
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-panel-2 text-muted">
        <Clapperboard size={22} />
      </div>
      <h1 className="text-base font-medium text-text">No movie selected</h1>
      <p className="max-w-sm text-sm text-muted">
        Open a movie from your library to start watching it here.
      </p>
      <Button variant="primary" size="sm" className="mt-1" onClick={() => navigate("library")}>
        Go to My Library
      </Button>
    </div>
  );
}

/**
 * Shared player entry: opens the requested movie, closes it safely on leave,
 * keeps the subtitle study model in sync with MPV and renders either the
 * immersive Cinema experience or the Learning workspace.
 */
export function PlayerPage({ movieId }: { movieId: number | null }) {
  const { settings } = useSettings();
  const { openMovie, closePlayer } = usePlayer();
  const { startAtMs } = useNavigation();
  const study = useSubtitleStudy(movieId);
  const [findOpen, setFindOpen] = useState(false);

  const subtitleMode = settings?.subtitleMode ?? "cinema";

  useEffect(() => {
    if (movieId == null) {
      return;
    }
    setFindOpen(false);
    void openMovie(movieId, startAtMs);
    return () => {
      void closePlayer();
    };
  }, [movieId, startAtMs, openMovie, closePlayer]);

  if (movieId == null) {
    return <NoMovieSelected />;
  }

  return (
    <>
      {subtitleMode === "cinema" ? (
        <CinemaPlayer
          movieId={movieId}
          study={study}
          findOpen={findOpen}
          onOpenFind={() => setFindOpen(true)}
        />
      ) : (
        <LearningPlayer
          movieId={movieId}
          study={study}
          findOpen={findOpen}
          onOpenFind={() => setFindOpen(true)}
        />
      )}
      <FindSubtitlesDialog
        open={findOpen}
        movieId={movieId}
        study={study}
        onClose={() => setFindOpen(false)}
      />
    </>
  );
}

/**
 * Learning Mode workspace: sentence panel, repetition controls and study
 * shortcuts. The video surface, PlayerControls and SubtitleStudyPanel are
 * kept unchanged from the previous milestone.
 */
function LearningPlayer({
  movieId,
  study,
  findOpen,
  onOpenFind,
}: {
  movieId: number;
  study: SubtitleStudyApi;
  findOpen: boolean;
  onOpenFind: () => void;
}) {
  const { navigate } = useNavigation();
  const { settings, updateSettings } = useSettings();
  const {
    state,
    openMovie,
    togglePause,
    toggleSubtitleVisibility,
    setFullscreen,
    seekBy,
    adjustVolume,
    toggleMute,
  } = usePlayer();

  const subtitleMode = settings?.subtitleMode ?? "cinema";
  const panelVisible = settings?.subtitlePanelVisible ?? true;
  const practice = useShadowPractice(study, movieId);
  const vocabulary = useVocabulary();
  const saver = useWordSaver(vocabulary, movieId, () => {
    // Time to think: the line stays while the learner chooses words.
    if (!study.playbackState.isPlayerPaused || study.playbackState.turnMs != null) {
      study.togglePlayPause();
    }
  });
  const saverRef = useRef(saver);
  saverRef.current = saver;

  // Practice belongs to this mode: Cinema Mode must not stop at sentences.
  useEffect(() => () => study.exit(), [study.exit]);

  const surfaceRef = useVideoBounds<HTMLDivElement>(movieId != null);

  const controllable =
    state.status !== "idle" && state.status !== "loading" && state.status !== "error";
  const canSeek = controllable && state.durationMs != null && state.durationMs > 0;

  usePlayerHotkeys({
    enabled: movieId != null && !findOpen,
    fullscreen: state.fullscreen,
    seekStepMs: (settings?.seekStepSeconds ?? 5) * 1000,
    togglePlay: () => {
      if (controllable) void togglePause();
    },
    seekBy: (delta) => {
      if (canSeek) void seekBy(delta);
    },
    adjustVolume: (delta) => {
      if (state.status !== "idle" && state.status !== "error") void adjustVolume(delta);
    },
    toggleMute: () => {
      if (state.status !== "idle" && state.status !== "error") void toggleMute();
    },
    toggleSubtitles: () => {
      if (controllable) void toggleSubtitleVisibility();
    },
    toggleFullscreen: () => {
      if (state.status !== "idle") void setFullscreen(!state.fullscreen);
    },
    exitFullscreen: () => {
      void setFullscreen(false);
    },
  });

  // Sentence shortcuts (Learning Mode only).
  const studyShortcutsEnabled = study.segments.length > 0 && !findOpen;
  useEffect(() => {
    if (!studyShortcutsEnabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase() ?? "";
      if (
        tag === "input" ||
        tag === "select" ||
        tag === "textarea" ||
        target?.isContentEditable ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey
      ) {
        return;
      }
      switch (event.key) {
        case "ArrowLeft":
          event.preventDefault();
          event.stopImmediatePropagation();
          study.previous();
          break;
        case "ArrowRight":
          event.preventDefault();
          event.stopImmediatePropagation();
          study.next();
          break;
        case " ":
          if (tag === "button") return;
          event.preventDefault();
          event.stopImmediatePropagation();
          if (event.repeat) return;
          study.togglePlayPause();
          break;
        case "Enter":
          if (tag === "button" || tag === "a") return;
          event.preventDefault();
          event.stopImmediatePropagation();
          study.replay();
          break;
        case "r":
        case "R":
          event.preventDefault();
          event.stopImmediatePropagation();
          study.toggleRepeat();
          break;
        case "s":
        case "S":
          event.preventDefault();
          practice.toggleRunning();
          break;
        case "h":
        case "H":
          event.preventDefault();
          practice.toggleText();
          break;
        case "p":
        case "P":
          event.preventDefault();
          practice.compare();
          break;
        case "v":
        case "V":
          event.preventDefault();
          if (study.currentSegment && panelVisible) saverRef.current.pickLine(study.currentSegment);
          break;
        case "Escape":
          if (
            study.playbackState.isSessionActive ||
            study.playbackState.isPausedAtSegmentEnd ||
            study.playbackState.selectedSegmentId
          ) {
            event.preventDefault();
            event.stopImmediatePropagation();
            study.exit();
          }
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    studyShortcutsEnabled,
    study.previous,
    study.next,
    study.replay,
    study.togglePlayPause,
    study.toggleRepeat,
    study.exit,
    study.currentSegment,
    panelVisible,
    practice.toggleRunning,
    practice.toggleText,
    practice.compare,
    study.playbackState.isSessionActive,
    study.playbackState.isPausedAtSegmentEnd,
    study.playbackState.selectedSegmentId,
  ]);

  const isFullscreen = state.fullscreen;
  const showOpening = !state.videoReady && state.status !== "error" && state.status !== "ended";
  const learningPanelShown = subtitleMode === "learning" && panelVisible;
  const sideBySide = learningPanelShown && settings?.subtitlePanelPosition === "right";

  return (
    <div
      className={cn(
        "flex h-full min-h-0 flex-col bg-app",
        isFullscreen && "fixed inset-0 z-50 bg-app",
      )}
      onClick={(event) => {
        // After a mouse click, Space must control the sentence and not press
        // the same button again. Keyboard clicks (detail 0) keep the focus.
        if (event.detail > 0) (event.target as HTMLElement).closest("button")?.blur();
      }}
      onChange={(event) => {
        const target = event.target as HTMLElement;
        if (target.tagName === "SELECT") target.blur();
      }}
    >
      {!isFullscreen && (
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border bg-panel px-3.5">
          <IconButton label="Back to library" onClick={() => navigate("library")}>
            <ArrowLeft size={18} />
          </IconButton>
          <div className="min-w-0 flex-1 px-1">
            <h1 className="truncate text-sm font-semibold text-text">{state.title ?? "Player"}</h1>
            <p className="truncate text-xs text-muted">
              {statusLabel(state.status)}
              {state.movieId != null &&
                ` · ${formatTime(state.positionMs)} / ${state.durationMs ? formatTime(state.durationMs) : "--:--"}`}
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            icon={<Search size={14} />}
            onClick={onOpenFind}
            title="Search, download and manage subtitles"
          >
            Find Subtitles
          </Button>
          <div
            className="flex items-center rounded-lg border border-border bg-panel-2 p-0.5"
            role="group"
            aria-label="Player mode"
          >
            <button
              type="button"
              onClick={() => void updateSettings({ subtitleMode: "cinema" })}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted transition-colors hover:text-text"
              title="Cinema Mode: pure movie watching"
            >
              <Film size={13} />
              Cinema
            </button>
            <button
              type="button"
              onClick={() => void updateSettings({ subtitleMode: "learning" })}
              className="inline-flex items-center gap-1 rounded-md bg-accent px-2 py-1 text-xs text-app"
              title="Learning Mode: sentence study and shadowing"
            >
              <GraduationCap size={13} />
              Learning
            </button>
          </div>
          <IconButton
            label={panelVisible ? "Hide learning panel" : "Show learning panel"}
            active={panelVisible}
            onClick={() => void updateSettings({ subtitlePanelVisible: !panelVisible })}
          >
            <PanelRightOpen size={17} />
          </IconButton>
          {state.mpvVersion && (
            <span className="hidden rounded-md border border-border bg-panel-2 px-2 py-1 text-[11px] text-muted xl:inline">
              MPV {state.mpvVersion}
            </span>
          )}
        </header>
      )}

      <div className={cn("flex min-h-0 flex-1", sideBySide ? "flex-row" : "flex-col")}>
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="relative min-h-0 flex-1">
            {/* Video area. The native MPV surface is placed exactly over this
                rectangle while a picture is ready. HTML overlays below are visible
                while the surface is hidden (opening, error, finished). */}
            <div ref={surfaceRef} className="absolute inset-0">
              {showOpening && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black px-6 text-center text-white">
                  <Spinner className="h-8 w-8 border-white/20 border-t-accent" />
                  <div>
                    <p className="text-sm font-medium text-white/90">
                      Opening {state.title ?? "movie"}…
                    </p>
                    <p className="mt-1 text-xs text-white/50">MPV is preparing the video stream.</p>
                  </div>
                </div>
              )}

              {state.status === "error" && (
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-black px-6 text-center">
                  <div className="w-full max-w-md rounded-xl border border-border bg-panel p-5 text-text shadow-2xl">
                    <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-danger/15 text-danger">
                      <Clapperboard size={18} />
                    </div>
                    <h2 className="text-sm font-semibold">Playback error</h2>
                    <p className="mt-1.5 text-[13px] leading-relaxed text-muted">
                      {state.error ?? "The movie could not be played."}
                    </p>
                    <div className="mt-4 flex justify-center gap-2">
                      <Button variant="primary" size="sm" onClick={() => void openMovie(movieId)}>
                        <RotateCcw size={14} />
                        Try again
                      </Button>
                      <Button variant="secondary" size="sm" onClick={() => navigate("library")}>
                        Back to library
                      </Button>
                    </div>
                  </div>
                </div>
              )}

              {state.status === "ended" && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black px-6 text-center">
                  <p className="text-sm font-medium text-white">Finished</p>
                  <button
                    type="button"
                    onClick={() => void togglePause()}
                    className="inline-flex h-9 items-center gap-2 rounded-lg bg-accent px-4 text-sm font-medium text-app transition-colors hover:bg-accent-hover"
                  >
                    <Play size={15} fill="currentColor" />
                    Watch again
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {learningPanelShown && (
          <SubtitleStudyPanel study={study} practice={practice} saver={saver} onFindSubtitles={onOpenFind} />
        )}
      </div>

      <PlayerControls
        className={cn("shrink-0 border-t border-border bg-panel px-4 py-2.5", isFullscreen && "pb-5")}
      />
    </div>
  );
}
