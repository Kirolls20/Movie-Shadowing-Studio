import { Film, Play, Trash2 } from "lucide-react";
import { useState } from "react";
import type { LibraryMovie } from "../../types";
import { cn } from "../../utils/cn";
import {
  fileExtension,
  formatDuration,
  formatFileSize,
  formatTime,
  progressPercent,
} from "../../utils/format";
import { ProgressBar } from "./ProgressBar";

interface MovieCardProps {
  movie: LibraryMovie;
  onPlay: () => void;
  onRemove: () => Promise<void>;
}

export function MovieCard({ movie, onPlay, onRemove }: MovieCardProps) {
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const percent = progressPercent(movie.progressMs, movie.durationMs);
  const extension = fileExtension(movie.filePath);

  const handleRemove = async () => {
    setRemoving(true);
    try {
      await onRemove();
    } finally {
      setRemoving(false);
      setConfirming(false);
    }
  };

  return (
    <article className="flex flex-col overflow-hidden rounded-xl border border-border bg-panel">
      <button
        type="button"
        onClick={onPlay}
        aria-label={`Play ${movie.title}`}
        className="group relative block aspect-video w-full overflow-hidden bg-panel-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
      >
        {movie.thumbnailDataUrl ? (
          <img
            src={movie.thumbnailDataUrl}
            alt=""
            className="h-full w-full object-cover"
            draggable={false}
          />
        ) : (
          <span className="flex h-full w-full items-center justify-center text-faint">
            <Film size={34} />
          </span>
        )}
        <span className="absolute inset-0 flex items-center justify-center bg-black/0 transition-colors group-hover:bg-black/45 group-focus-visible:bg-black/45">
          <span className="flex h-11 w-11 scale-95 items-center justify-center rounded-full bg-accent text-app opacity-0 shadow-lg transition-all group-hover:scale-100 group-hover:opacity-100 group-focus-visible:scale-100 group-focus-visible:opacity-100">
            <Play size={18} fill="currentColor" className="ml-0.5" />
          </span>
        </span>
        {percent > 0 && (
          <span className="absolute inset-x-0 bottom-0">
            <ProgressBar value={percent} className="h-1 rounded-none bg-black/50" />
          </span>
        )}
      </button>

      <div className="flex flex-1 flex-col gap-2.5 p-3.5">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-medium text-text" title={movie.title}>
            {movie.title}
          </h3>
          <p className="mt-0.5 truncate text-xs text-muted">
            {formatDuration(movie.durationMs)} · {formatFileSize(movie.fileSize)}
            {extension ? ` · ${extension}` : ""}
          </p>
          {movie.progressMs > 0 && (
            <p className="mt-1 text-[11px] text-faint">
              {percent >= 100
                ? "Finished"
                : `Last position ${formatTime(movie.progressMs)}${movie.durationMs ? ` of ${formatTime(movie.durationMs)}` : ""}`}
            </p>
          )}
        </div>

        {confirming ? (
          <div className="rounded-lg border border-border bg-panel-2 p-2.5">
            <p className="text-xs leading-relaxed text-muted">
              Remove from library? The original file stays on disk.
            </p>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                onClick={() => void handleRemove()}
                disabled={removing}
                className="h-7 flex-1 rounded-md border border-danger/40 bg-danger/15 px-2 text-xs font-medium text-danger hover:bg-danger/25 disabled:opacity-50"
              >
                {removing ? "Removing…" : "Remove"}
              </button>
              <button
                type="button"
                onClick={() => setConfirming(false)}
                disabled={removing}
                className="h-7 flex-1 rounded-md border border-border px-2 text-xs text-muted hover:bg-surface hover:text-text disabled:opacity-50"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-auto flex items-center gap-1.5">
            <button
              type="button"
              onClick={onPlay}
              className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg bg-accent px-3 text-[13px] font-medium text-app transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-panel"
            >
              <Play size={14} fill="currentColor" />
              {movie.progressMs > 0 && percent < 100 ? "Resume" : "Play"}
            </button>
            <button
              type="button"
              onClick={() => setConfirming(true)}
              aria-label={`Remove ${movie.title} from library`}
              title="Remove from library"
              className={cn(
                "inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-danger/10 hover:text-danger",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger",
              )}
            >
              <Trash2 size={15} />
            </button>
          </div>
        )}
      </div>
    </article>
  );
}
