import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { cn } from "../../utils/cn";
import { formatTime } from "../../utils/format";

interface CinemaTimelineProps {
  positionMs: number;
  durationMs: number | null;
  disabled?: boolean;
  onSeek: (positionMs: number) => void;
}

/**
 * Cinematic seek bar: click to seek, drag to preview and seek on release,
 * hover to see the target timestamp. Commits seeks only on release so MPV is
 * not flooded while dragging.
 */
export function CinemaTimeline({ positionMs, durationMs, disabled, onSeek }: CinemaTimelineProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const [hoverMs, setHoverMs] = useState<number | null>(null);
  const [dragMs, setDragMs] = useState<number | null>(null);

  const max = durationMs && durationMs > 0 ? durationMs : 0;
  const value = dragMs ?? Math.min(positionMs, max || positionMs);
  const percent = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const interactive = !disabled && max > 0;

  const timeAt = (clientX: number): number => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || max <= 0) return 0;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return Math.round(ratio * max);
  };

  const commit = (ms: number) => {
    if (max <= 0) return;
    onSeek(Math.max(0, Math.min(ms, max)));
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!interactive || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    draggingRef.current = true;
    const next = timeAt(event.clientX);
    setDragMs(next);
    setHoverMs(next);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (max <= 0) return;
    const next = timeAt(event.clientX);
    setHoverMs(next);
    if (draggingRef.current) {
      setDragMs(next);
    }
  };

  const finishDrag = (event: PointerEvent<HTMLDivElement>, commitSeek: boolean) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Pointer capture may already be released outside the window.
    }
    if (commitSeek) {
      const next = timeAt(event.clientX);
      commit(next);
      setHoverMs(next);
    }
    setDragMs(null);
  };

  const previewMs = dragMs ?? hoverMs;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!interactive) return;
    const step = event.shiftKey ? 30000 : 5000;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      commit(value - step);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      commit(value + step);
    } else if (event.key === "Home") {
      event.preventDefault();
      commit(0);
    } else if (event.key === "End") {
      event.preventDefault();
      commit(max);
    }
  };

  return (
    <div
      ref={trackRef}
      role="slider"
      aria-label="Seek"
      aria-valuemin={0}
      aria-valuemax={Math.round(max)}
      aria-valuenow={Math.round(value)}
      aria-valuetext={formatTime(value)}
      aria-disabled={!interactive}
      tabIndex={interactive ? 0 : -1}
      className={cn(
        "group relative flex h-6 min-w-0 flex-1 touch-none select-none items-center outline-none",
        interactive ? "cursor-pointer" : "cursor-default opacity-50",
      )}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(event) => finishDrag(event, true)}
      onPointerCancel={(event) => finishDrag(event, false)}
      onPointerLeave={() => {
        if (!draggingRef.current) setHoverMs(null);
      }}
      onKeyDown={onKeyDown}
    >
      {previewMs != null && max > 0 && (
        <span
          className="pointer-events-none absolute bottom-[14px] z-10 -translate-x-1/2 rounded-md border border-white/10 bg-black/90 px-2 py-0.5 text-[11px] font-medium tabular-nums text-white shadow-lg"
          style={{ left: `${Math.min(96, Math.max(4, (previewMs / max) * 100))}%` }}
        >
          {formatTime(previewMs)}
        </span>
      )}
      <div className="pointer-events-none absolute inset-x-0 h-[3px] rounded-full bg-white/20 transition-[height] duration-150 group-hover:h-[5px]">
        <div
          className="absolute inset-y-0 left-0 rounded-full bg-white/90"
          style={{ width: `${percent}%`, boxShadow: "0 0 8px rgba(255,255,255,0.28)" }}
        />
      </div>
      <div
        className={cn(
          "pointer-events-none absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_1px_4px_rgba(0,0,0,0.6)] transition-transform duration-150",
          draggingRef.current || dragMs != null ? "scale-110" : "scale-0 group-hover:scale-100",
        )}
        style={{ left: `${percent}%` }}
      />
      {interactive && dragMs != null && previewMs != null && (
        <span className="sr-only">Seeking to {formatTime(previewMs)}</span>
      )}
    </div>
  );
}
