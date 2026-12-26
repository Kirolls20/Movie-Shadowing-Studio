import { ChevronDown, ChevronLeft, ChevronRight, PanelRightClose, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { SubtitleStudyApi } from "../../hooks/useSubtitleStudy";
import { useSettings } from "../../hooks/useSettings";
import { cn } from "../../utils/cn";
import { hexToRgba } from "../../utils/color";
import { formatTime } from "../../utils/format";

const MODES = ["single", "repeat", "repeatCount", "continuous"] as const;

function modeLabel(mode: string): string {
  switch (mode) {
    case "repeat":
      return "Repeat ∞";
    case "repeatCount":
      return "Repeat N";
    case "continuous":
      return "Continuous";
    default:
      return "Single";
  }
}

function sentenceTimes(index: number, total: number): { start: number; end: number } | null {
  if (index < 0 || index >= total) return null;
  return { start: index, end: index + 1 };
}

/**
 * Learning Mode panel: compact previous / current / next sentences with
 * repetition controls, file management and an optional full transcript.
 * Clicking any sentence uses the shared sentence playback controller.
 */
export function SubtitleStudyPanel({
  study,
  onFindSubtitles,
}: {
  study: SubtitleStudyApi;
  onFindSubtitles: () => void;
}) {
  const { settings, updateSettings } = useSettings();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [showAll, setShowAll] = useState(false);

  const fontSize = settings?.subtitleFontSize ?? 14;
  const fontFamily = settings?.subtitleFontFamily ?? "Segoe UI";
  const textColor = settings?.subtitleTextColor ?? "inherit";
  const highlight = settings?.subtitleHighlightColor ?? "#6aa4ff";
  const autoScroll = settings?.subtitleAutoScroll ?? true;
  const panelHeight = settings?.subtitlePanelHeight ?? 224;
  const panelPosition = settings?.subtitlePanelPosition ?? "bottom";
  const backgroundOpacity = Math.min(1, Math.max(0, settings?.subtitleBackgroundOpacity ?? 0.85));
  const panelRgb = settings?.theme === "light" ? "255, 255, 255" : "16, 19, 24";

  const state = study.playbackState;
  const focusId = state.selectedSegmentId ?? state.activeSegmentId;
  const focusIndex = useMemo(
    () => (focusId == null ? -1 : study.segments.findIndex((s) => s.id === focusId)),
    [focusId, study.segments],
  );
  const previousSegment = focusIndex > 0 ? study.segments[focusIndex - 1] : null;
  const currentSegment = focusIndex >= 0 ? study.segments[focusIndex] : null;
  const nextSegment =
    focusIndex >= 0 && focusIndex < study.segments.length - 1 ? study.segments[focusIndex + 1] : null;

  useEffect(() => {
    if (!autoScroll || !showAll) return;
    const container = scrollRef.current;
    if (!container) return;
    const active = container.querySelector("[data-focus='true']");
    if (active) {
      (active as HTMLElement).scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [state.activeSegmentId, state.selectedSegmentId, autoScroll, showAll]);

  const highlightSoft = hexToRgba(highlight, 0.22, "106, 164, 255");
  const highlightBorder = hexToRgba(highlight, 0.85, "106, 164, 255");

  const playing = state.isSessionActive && !state.isPausedAtSegmentEnd;
  const repeatSummary =
    state.isRepeating || state.isSessionActive
      ? state.playbackMode === "repeatCount"
        ? `Repeat ${Math.min(state.completedRepetitions + 1, state.repeatCount)} of ${state.repeatCount}`
        : modeLabel(state.playbackMode)
      : modeLabel(state.playbackMode);

  const renderSentence = (
    segment: (typeof study.segments)[number] | null,
    role: "previous" | "current" | "next",
  ) => {
    if (!segment) {
      return (
        <div
          className={cn(
            "flex min-w-0 flex-1 items-center justify-center rounded-lg border border-dashed border-border px-3 py-2 text-center text-xs text-faint",
            role === "current" && "min-h-[72px]",
          )}
        >
          {role === "previous" ? "Start of subtitles" : role === "next" ? "End of subtitles" : "No sentence"}
        </div>
      );
    }
    const isSelected = segment.id === state.selectedSegmentId;
    const isActive = segment.id === state.activeSegmentId;
    const isFocus = isSelected || isActive;
    const baseClass =
      "min-w-0 flex-1 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent";
    return (
      <button
        type="button"
        data-segment-id={segment.id}
        data-focus={isFocus ? "true" : "false"}
        onClick={() => study.selectSegment(segment.id)}
        className={cn(
          baseClass,
          role === "current" ? "min-h-[76px]" : "min-h-[52px]",
          isFocus ? "shadow-sm" : "border-border bg-panel-2/40 hover:bg-panel-2/80",
          role !== "current" && "opacity-80 hover:opacity-100",
        )}
        style={{
          fontFamily,
          fontSize: role === "current" ? fontSize : Math.max(11, fontSize - 2),
          color: textColor,
          borderColor: isFocus ? highlightBorder : undefined,
          backgroundColor: isFocus ? highlightSoft : undefined,
        }}
      >
        <span className="mb-0.5 flex items-center justify-between gap-2 text-[10px] font-medium uppercase tracking-wide text-muted">
          <span>
            {role === "previous" ? "Previous" : role === "current" ? "Current" : "Next"}
            {isSelected ? " · Selected" : ""}
            {isActive && !isSelected ? " · Playing" : ""}
          </span>
          <span className="shrink-0 font-normal normal-case tabular-nums text-faint">
            {formatTime(segment.startMs)}–{formatTime(segment.endMs)}
          </span>
        </span>
        <span className="block whitespace-pre-line break-words leading-snug">{segment.text}</span>
      </button>
    );
  };

  return (
    <div
      className={cn(
        "flex shrink-0 flex-col border-border bg-panel",
        panelPosition === "right" ? "h-full border-l" : "w-full border-t",
      )}
      style={{
        ...(panelPosition === "right"
          ? { width: `${Math.max(300, panelHeight)}px` }
          : { height: `${panelHeight}px` }),
        backgroundColor: `rgba(${panelRgb}, ${backgroundOpacity})`,
        fontFamily,
      }}
    >
      {/* Header: file, language, offset, manage */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-border px-3 py-1.5">
        <span className="text-xs font-semibold text-text">Learning Mode</span>
        <span className="rounded border border-border bg-panel-2 px-1.5 py-0.5 text-[10px] text-muted">
          {repeatSummary}
        </span>
        {study.files.length > 0 && (
          <select
            aria-label="Subtitle file"
            value={study.selectedFileId ?? ""}
            onChange={(e) => void study.selectFile(Number(e.target.value)).catch(() => undefined)}
            className="h-7 max-w-[170px] rounded border border-border bg-panel-2 px-2 text-xs text-text"
            title={study.selectedFile?.releaseName ?? study.selectedFile?.fileName ?? "Subtitle file"}
          >
            {study.files.map((f) => (
              <option key={f.id} value={f.id}>
                {f.language ? `${f.language.toUpperCase()} · ` : ""}
                {f.fileName}
                {f.fileExists ? "" : " (missing)"}
              </option>
            ))}
          </select>
        )}
        <div className="flex-1" />
        {study.detail && (
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => void study.adjustOffset(-250)}
              className="rounded px-1.5 py-1 text-[11px] text-muted hover:bg-panel-2 hover:text-text"
              title="Subtitles appear 0.25 s earlier"
            >
              −0.25s
            </button>
            <span className="min-w-[42px] text-center text-[11px] tabular-nums text-muted" title="Subtitle offset">
              {(study.detail.offsetMs / 1000).toFixed(2)}s
            </span>
            <button
              type="button"
              onClick={() => void study.adjustOffset(250)}
              className="rounded px-1.5 py-1 text-[11px] text-muted hover:bg-panel-2 hover:text-text"
              title="Subtitles appear 0.25 s later"
            >
              +0.25s
            </button>
            {study.detail.offsetMs !== 0 && (
              <button
                type="button"
                onClick={() => void study.adjustOffset(-(study.detail?.offsetMs ?? 0))}
                className="rounded px-1.5 py-1 text-[11px] text-muted hover:bg-panel-2 hover:text-text"
                title="Reset offset"
              >
                Reset
              </button>
            )}
          </div>
        )}
        <button
          type="button"
          onClick={onFindSubtitles}
          className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-muted hover:bg-panel-2 hover:text-text"
          title="Find and manage subtitles"
        >
          <Search size={12} />
          Find
        </button>
        <button
          type="button"
          onClick={() => void study.importFile()}
          className="rounded px-2 py-1 text-xs text-muted hover:bg-panel-2 hover:text-text"
          title="Import an SRT file from your computer"
        >
          Import
        </button>
        <button
          type="button"
          onClick={() => void study.reload()}
          disabled={study.selectedFileId == null}
          className="rounded px-2 py-1 text-xs text-muted hover:bg-panel-2 hover:text-text disabled:opacity-40"
          title="Reload the subtitle file from disk"
        >
          Reload
        </button>
        <button
          type="button"
          onClick={() => void updateSettings({ subtitlePanelVisible: false })}
          className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-muted hover:bg-panel-2 hover:text-text"
          title="Hide the learning panel"
        >
          <PanelRightClose size={13} />
          Hide
        </button>
      </div>

      {/* Repetition toolbar */}
      <div className="flex flex-wrap items-center gap-1 border-b border-border px-3 py-1.5">
        <button
          type="button"
          onClick={() => study.previous()}
          disabled={study.segments.length === 0}
          className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-muted hover:bg-panel-2 hover:text-text disabled:opacity-40"
          title="Previous sentence (Left arrow)"
        >
          <ChevronLeft size={13} />
          Prev
        </button>
        <button
          type="button"
          onClick={() => {
            if (playing) study.pause();
            else study.playSelected();
          }}
          disabled={study.segments.length === 0}
          className="rounded bg-accent px-2.5 py-1 text-xs font-medium text-app hover:bg-accent-hover disabled:opacity-40"
          title="Play or pause sentence (Space)"
        >
          {playing ? "Pause" : "Play"}
        </button>
        <button
          type="button"
          onClick={() => study.next()}
          disabled={study.segments.length === 0}
          className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-muted hover:bg-panel-2 hover:text-text disabled:opacity-40"
          title="Next sentence (Right arrow)"
        >
          Next
          <ChevronRight size={13} />
        </button>
        <button
          type="button"
          onClick={() => study.replay()}
          disabled={!state.selectedSegmentId}
          className="rounded px-2 py-1 text-xs text-muted hover:bg-panel-2 hover:text-text disabled:opacity-40"
          title="Replay selected sentence (Enter)"
        >
          Replay
        </button>
        <div className="mx-1 h-4 w-px bg-border" />
        {MODES.map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => study.setMode(m)}
            className={cn(
              "rounded px-2 py-1 text-xs",
              state.playbackMode === m
                ? "bg-accent text-app"
                : "text-muted hover:bg-panel-2 hover:text-text",
            )}
          >
            {modeLabel(m)}
          </button>
        ))}
        {state.playbackMode === "repeatCount" && (
          <select
            aria-label="Repeat count"
            value={state.repeatCount}
            onChange={(e) => study.setRepeatCount(Number(e.target.value))}
            className="h-7 rounded border border-border bg-panel-2 px-1.5 text-xs text-text"
          >
            {[2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
              <option key={n} value={n}>
                {n}x
              </option>
            ))}
          </select>
        )}
        <div className="flex-1" />
        <button
          type="button"
          onClick={() => study.exit()}
          disabled={!state.isSessionActive && !state.selectedSegmentId}
          className="rounded px-2 py-1 text-xs text-muted hover:bg-panel-2 hover:text-text disabled:opacity-40"
          title="Return to normal playback (Esc)"
        >
          Exit practice
        </button>
      </div>

      {study.error && (
        <div className="flex items-center gap-2 border-b border-border px-3 py-1.5">
          <p className="min-w-0 flex-1 text-xs text-danger">{study.error}</p>
          <button
            type="button"
            onClick={study.clearError}
            className="text-[11px] text-muted hover:text-text"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Focus area: previous / current / next */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-2">
        {study.loading && <p className="px-1 py-2 text-xs text-muted">Loading subtitles…</p>}
        {!study.loading && study.segments.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
            <p className="max-w-md text-xs leading-relaxed text-muted">
              {study.embeddedSelected
                ? "The selected subtitle track is embedded in the movie and cannot be parsed into study sentences. Use Find Subtitles or Import to load an external subtitle file."
                : "No study subtitles loaded. Use Find Subtitles to search and download one, or Import an SRT file."}
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={onFindSubtitles}
                className="rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-app hover:bg-accent-hover"
              >
                Find Subtitles
              </button>
              <button
                type="button"
                onClick={() => void study.importFile()}
                className="rounded-md border border-border px-2.5 py-1 text-xs text-muted hover:bg-panel-2 hover:text-text"
              >
                Import SRT
              </button>
            </div>
          </div>
        )}
        {study.segments.length > 0 && (
          <>
            <div className="mb-2 flex items-stretch gap-1.5">
              {renderSentence(previousSegment, "previous")}
              {renderSentence(currentSegment, "current")}
              {renderSentence(nextSegment, "next")}
            </div>
            <div className="mb-1 flex items-center justify-between px-1">
              <button
                type="button"
                onClick={() => setShowAll((value) => !value)}
                className="inline-flex items-center gap-1 text-[11px] text-muted hover:text-text"
              >
                <ChevronDown
                  size={12}
                  className={cn("transition-transform", showAll && "rotate-180")}
                />
                {showAll ? "Hide all sentences" : `All sentences (${study.segments.length})`}
              </button>
              {sentenceTimes(focusIndex, study.segments.length) && (
                <span className="text-[10px] text-faint">
                  Sentence {focusIndex + 1} of {study.segments.length}
                </span>
              )}
            </div>
            {showAll && (
              <div ref={scrollRef} className="max-h-[220px] overflow-y-auto rounded-md border border-border/70">
                {study.segments.map((seg) => {
                  const isSelected = seg.id === state.selectedSegmentId;
                  const isActive = seg.id === state.activeSegmentId;
                  return (
                    <button
                      key={seg.id}
                      type="button"
                      data-focus={isSelected || isActive ? "true" : "false"}
                      data-active={isActive ? "true" : "false"}
                      onClick={() => study.selectSegment(seg.id)}
                      className={cn(
                        "flex w-full items-start gap-2 border-b border-border/40 px-2 py-1.5 text-left text-xs last:border-b-0",
                        isSelected ? "bg-panel-2" : "hover:bg-panel-2/60",
                      )}
                      style={{ fontSize: Math.max(11, fontSize - 1) }}
                    >
                      <span className="shrink-0 pt-0.5 text-[10px] tabular-nums text-muted">
                        {formatTime(seg.startMs)}
                      </span>
                      <span
                        className="flex-1 whitespace-pre-line break-words"
                        style={{
                          color: textColor,
                          backgroundColor: isActive ? highlightSoft : "transparent",
                          padding: isActive ? "0 2px" : 0,
                          borderRadius: 3,
                        }}
                      >
                        {seg.text}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
