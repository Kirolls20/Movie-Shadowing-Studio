import { ArrowLeft, Clapperboard, Play, RotateCcw } from "lucide-react";
import { useEffect, useRef, type MouseEvent } from "react";
import { Button } from "../components/common/Button";
import { IconButton } from "../components/common/IconButton";
import { Spinner } from "../components/common/Spinner";
import { PlayerControls } from "../components/player/PlayerControls";
import { useNavigation } from "../hooks/useNavigation";
import { usePlayer } from "../hooks/usePlayer";
import { usePlayerHotkeys } from "../hooks/usePlayerHotkeys";
import { useVideoBounds } from "../hooks/useVideoBounds";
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

export function PlayerPage({ movieId }: { movieId: number | null }) {
  const { navigate } = useNavigation();
  const {
    state,
    openMovie,
    closePlayer,
    togglePause,
    toggleSubtitleVisibility,
    setFullscreen,
    seekBy,
    adjustVolume,
  } = usePlayer();

  // Open the requested movie and close the player safely when leaving the page.
  useEffect(() => {
    if (movieId == null) {
      return;
    }
    void openMovie(movieId);
    return () => {
      void closePlayer();
    };
  }, [movieId, openMovie, closePlayer]);

  const surfaceRef = useVideoBounds<HTMLDivElement>(movieId != null);
  const clickTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (clickTimer.current != null) {
        window.clearTimeout(clickTimer.current);
      }
    },
    [],
  );

  const controllable = state.status !== "idle" && state.status !== "loading" && state.status !== "error";
  const canSeek = controllable && state.durationMs != null && state.durationMs > 0;

  usePlayerHotkeys({
    enabled: movieId != null,
    fullscreen: state.fullscreen,
    togglePlay: () => {
      if (controllable) void togglePause();
    },
    seekBy: (delta) => {
      if (canSeek) void seekBy(delta);
    },
    adjustVolume: (delta) => {
      if (state.status !== "idle" && state.status !== "error") void adjustVolume(delta);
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

  if (movieId == null) {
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

  const isFullscreen = state.fullscreen;
  const overlayOpaque = !state.videoReady || state.status === "error";
  const showLoading = state.status === "loading";

  const handleSurfaceClick = (event: MouseEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("button")) {
      return;
    }
    if (!state.videoReady || state.status === "idle" || state.status === "error" || state.status === "loading") {
      return;
    }
    if (clickTimer.current != null) {
      return;
    }
    // Delay single click so a double click (fullscreen) does not also toggle pause.
    clickTimer.current = window.setTimeout(() => {
      clickTimer.current = null;
      void togglePause();
    }, 200);
  };

  const handleSurfaceDoubleClick = (event: MouseEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("button")) {
      return;
    }
    if (clickTimer.current != null) {
      window.clearTimeout(clickTimer.current);
      clickTimer.current = null;
    }
    if (state.status !== "idle") {
      void setFullscreen(!state.fullscreen);
    }
  };

  return (
    <div className={cn("flex h-full min-h-0 flex-col", isFullscreen && "fixed inset-0 z-50")}>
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
          {state.mpvVersion && (
            <span className="hidden rounded-md border border-border bg-panel-2 px-2 py-1 text-[11px] text-muted lg:inline">
              MPV {state.mpvVersion}
            </span>
          )}
          <span className="hidden rounded-md border border-border bg-panel-2 px-2 py-1 text-[11px] text-muted md:inline">
            Space · ← → · F
          </span>
        </header>
      )}

      <div className="relative min-h-0 flex-1">
        {/* Transparent "hole": MPV renders behind the WebView exactly here. */}
        <div
          ref={surfaceRef}
          className={cn("absolute inset-0", !overlayOpaque && "cursor-pointer")}
          onClick={handleSurfaceClick}
          onDoubleClick={handleSurfaceDoubleClick}
        >
          {overlayOpaque && state.status !== "error" && (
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

          {!overlayOpaque && showLoading && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="flex items-center gap-2.5 rounded-full bg-black/70 px-4 py-2 text-xs text-white">
                <Spinner className="h-4 w-4 border-white/25 border-t-white" />
                Opening…
              </div>
            </div>
          )}

          {state.status === "ended" && state.videoReady && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="pointer-events-auto flex flex-col items-center gap-3 rounded-xl bg-black/70 px-6 py-5 text-center">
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
            </div>
          )}
        </div>

        {isFullscreen && (
          <div
            data-theme="dark"
            className="absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/95 via-black/60 to-transparent px-5 pb-5 pt-20"
          >
            <PlayerControls />
          </div>
        )}
      </div>

      {!isFullscreen && (
        <PlayerControls className="shrink-0 border-t border-border bg-panel px-4 py-2.5" />
      )}
    </div>
  );
}
