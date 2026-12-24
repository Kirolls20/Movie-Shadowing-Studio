import { useRef, useState, type CSSProperties } from "react";

interface SeekBarProps {
  positionMs: number;
  durationMs: number | null;
  disabled?: boolean;
  onSeek: (positionMs: number) => void;
}

export function SeekBar({ positionMs, durationMs, disabled, onSeek }: SeekBarProps) {
  const [dragValue, setDragValue] = useState<number | null>(null);
  const draggingRef = useRef(false);
  const max = durationMs && durationMs > 0 ? durationMs : 0;
  const value = dragValue ?? Math.min(positionMs, max || positionMs);
  const percent = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;

  const commit = (ms: number) => {
    if (max <= 0) return;
    onSeek(Math.max(0, Math.min(ms, max)));
  };

  return (
    <input
      type="range"
      aria-label="Seek"
      className="mss-slider min-w-0 flex-1"
      min={0}
      max={Math.max(max, 1)}
      step={100}
      value={max > 0 ? Math.min(value, max) : 0}
      disabled={disabled || max <= 0}
      style={
        {
          "--slider-track": `linear-gradient(to right, var(--accent) ${percent}%, var(--border-strong) ${percent}%)`,
        } as CSSProperties
      }
      onPointerDown={() => {
        draggingRef.current = true;
      }}
      onChange={(event) => {
        const next = Number(event.target.value);
        if (draggingRef.current) {
          setDragValue(next);
        } else {
          commit(next);
        }
      }}
      onPointerUp={(event) => {
        if (!draggingRef.current) return;
        draggingRef.current = false;
        const next = Number((event.target as HTMLInputElement).value);
        setDragValue(null);
        commit(next);
      }}
      onBlur={() => {
        draggingRef.current = false;
        setDragValue(null);
      }}
    />
  );
}
