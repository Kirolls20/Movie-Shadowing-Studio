import { RotateCcw } from "lucide-react";
import type { SubtitleStudyApi } from "../../hooks/useSubtitleStudy";
import { useSettings } from "../../hooks/useSettings";
import { cn } from "../../utils/cn";

/**
 * Cinema Mode subtitle strip. It sits directly above or below the video
 * picture (never over the MPV surface), shows only the current subtitle and
 * stays visually quiet until hovered. Clicking replays the exact segment via
 * the shared sentence controller.
 */
export function CinemaSubtitleBar({
  study,
  position,
}: {
  study: SubtitleStudyApi;
  position: "top" | "bottom";
}) {
  const { settings } = useSettings();
  const active =
    study.segments.find((segment) => segment.id === study.playbackState.activeSegmentId) ?? null;
  const fontFamily = settings?.subtitleFontFamily ?? "Segoe UI";
  const textColor = settings?.subtitleTextColor ?? "#e9ecf1";
  const opacity = Math.min(1, Math.max(0, settings?.subtitleBackgroundOpacity ?? 0.85));
  const maxWidth = Math.min(100, Math.max(40, settings?.subtitleMaxWidth ?? 80));
  const fontSize = Math.round((settings?.subtitleFontSize ?? 15) * 1.35);

  const replayHint =
    study.playbackState.isRepeating && study.playbackState.playbackMode !== "single"
      ? `Repeat ${study.playbackState.playbackMode === "repeatCount" ? `${study.playbackState.completedRepetitions}/${study.playbackState.repeatCount}` : "on"} · click to replay`
      : "Click to replay this sentence";

  return (
    <div
      className={cn(
        "flex w-full shrink-0 items-center justify-center px-6",
        position === "bottom" ? "border-t border-white/5" : "border-b border-white/5",
      )}
      style={{
        backgroundColor: `rgba(0, 0, 0, ${Math.max(0.35, opacity * 0.85)})`,
        minHeight: 76,
        paddingTop: 10,
        paddingBottom: 10,
      }}
    >
      {active ? (
        <button
          type="button"
          data-segment-id={active.id}
          onClick={() => study.selectSegment(active.id)}
          title={replayHint}
          className="group relative flex max-h-[132px] w-full items-center justify-center overflow-y-auto rounded-lg px-4 py-1 text-center leading-snug transition-colors duration-150 hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30"
          style={{
            maxWidth: `${maxWidth}%`,
            fontFamily,
            fontSize,
            color: textColor,
            whiteSpace: "pre-line",
            textShadow: "0 1px 3px rgba(0,0,0,0.85)",
          }}
        >
          <span className="min-w-0 whitespace-pre-line">{active.text}</span>
          <span className="pointer-events-none ml-2 inline-flex shrink-0 items-center gap-1 rounded bg-black/45 px-1.5 py-0.5 text-[11px] text-white/85 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
            <RotateCcw size={11} />
            Replay
          </span>
        </button>
      ) : (
        <div aria-hidden="true" className="h-10" />
      )}
    </div>
  );
}
