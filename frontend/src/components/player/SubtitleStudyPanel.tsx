import {
  Captions,
  CaptionsOff,
  ChevronLeft,
  ChevronRight,
  FilePlus2,
  GitCompareArrows,
  List,
  Mic,
  MicOff,
  PanelRightClose,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  Search,
  Square,
  User,
} from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import type { ShadowPracticeApi } from "../../hooks/useShadowPractice";
import type { SubtitleStudyApi } from "../../hooks/useSubtitleStudy";
import { useSettings } from "../../hooks/useSettings";
import type { SubtitlePlaybackMode, SubtitleSegment } from "../../types";
import { cn } from "../../utils/cn";
import { hexToRgba } from "../../utils/color";
import { formatTime } from "../../utils/format";
import { plainSubtitleText } from "../../utils/subtitles";
import { IconButton } from "../common/IconButton";
import { SentenceWords, WordSaverBar, type WordSaverApi } from "./WordSaver";

const MODES: { value: SubtitlePlaybackMode; label: string }[] = [
  { value: "shadow", label: "Shadow: listen, then speak" },
  { value: "single", label: "Stop after the sentence" },
  { value: "repeat", label: "Repeat until stopped" },
  { value: "repeatCount", label: "Repeat a few times" },
  { value: "continuous", label: "Keep playing" },
];

const PAUSES = [
  { value: 100, label: "Short" },
  { value: 150, label: "Normal" },
  { value: 200, label: "Long" },
  { value: 300, label: "Very long" },
];

// The base styles give every button and select the page's font size, so sizes
// here need `!`.
const selectClass =
  "h-7 min-w-0 rounded-md border border-border bg-panel-2 px-1.5 text-xs! text-text outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent";
const smallButton =
  "inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs! whitespace-nowrap text-muted transition-colors hover:bg-panel-2 hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40";

const SentenceRow = memo(function SentenceRow({
  segment,
  current,
  hidden,
  highlight,
  onSelect,
}: {
  segment: SubtitleSegment;
  current: boolean;
  hidden: boolean;
  highlight: string;
  onSelect: (id: string) => void;
}) {
  return (
    <button
      type="button"
      data-focus={current}
      onClick={() => onSelect(segment.id)}
      className="flex w-full items-start gap-2 px-3 py-1.5 text-left hover:bg-panel-2/60"
      style={{ backgroundColor: current ? highlight : undefined }}
    >
      <span className="w-11 shrink-0 pt-0.5 text-[10px] tabular-nums text-faint">
        {formatTime(segment.startMs)}
      </span>
      <span className={cn("min-w-0 flex-1 break-words", hidden && "select-none blur-[5px]")}>
        {plainSubtitleText(segment.text).replace(/\n/g, " ")}
      </span>
    </button>
  );
});

/** All sentences. Memoized: a movie has more than a thousand of them. */
const SentenceList = memo(function SentenceList({
  segments,
  currentId,
  hidden,
  highlight,
  fontSize,
  autoScroll,
  onSelect,
}: {
  segments: SubtitleSegment[];
  currentId: string | null;
  hidden: boolean;
  highlight: string;
  fontSize: number;
  autoScroll: boolean;
  onSelect: (id: string) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!autoScroll) return;
    listRef.current?.querySelector("[data-focus='true']")?.scrollIntoView({ block: "center" });
  }, [currentId, autoScroll, segments]);
  return (
    <div
      ref={listRef}
      aria-label="All sentences"
      className="min-h-0 flex-1 overflow-y-auto border-t border-border py-1"
      style={{ fontSize: Math.max(11, fontSize - 1) }}
    >
      {segments.map((segment) => (
        <SentenceRow
          key={segment.id}
          segment={segment}
          current={segment.id === currentId}
          hidden={hidden}
          highlight={highlight}
          onSelect={onSelect}
        />
      ))}
    </div>
  );
});

/**
 * Learning Mode panel: the current sentence, shadowing with recording, and all
 * sentences of the movie. Playback always goes through the shared controller.
 */
export function SubtitleStudyPanel({
  study,
  practice,
  saver,
  onFindSubtitles,
}: {
  study: SubtitleStudyApi;
  practice: ShadowPracticeApi;
  saver: WordSaverApi;
  onFindSubtitles: () => void;
}) {
  const { settings, updateSettings } = useSettings();
  const onRight = (settings?.subtitlePanelPosition ?? "right") === "right";
  const [listOpen, setListOpen] = useState(onRight);
  const [revealedId, setRevealedId] = useState<string | null>(null);
  if (!settings) return null;

  const { playbackState: state, segments, currentSegment: current, currentIndex } = study;
  const fontSize = settings.subtitleFontSize;
  const highlight = settings.subtitleHighlightColor;
  const highlightSoft = hexToRgba(highlight, 0.2, "106, 164, 255");
  const panelRgb = settings.theme === "light" ? "255, 255, 255" : "16, 19, 24";
  const { recorder } = practice;

  const hasSentences = segments.length > 0;
  const shadowMode = state.playbackMode === "shadow";
  const counts = shadowMode || state.playbackMode === "repeatCount";
  const myTurn = state.turnMs != null;
  const playing = !state.isPlayerPaused || myTurn;
  const concealed = practice.textHidden && current?.id !== revealedId;
  const previous = segments[currentIndex - 1];
  const next = segments[currentIndex + 1];

  const round = `${Math.min(state.completedRepetitions + (myTurn ? 0 : 1), state.repeatCount)} of ${state.repeatCount}`;
  const status = myTurn
    ? `Your turn · ${round}`
    : state.isSessionActive
      ? shadowMode
        ? `Listen · ${round}`
        : counts
          ? `Play ${round}`
          : "Practising"
      : state.isPausedAtSegmentEnd
        ? "Waiting for you"
        : "Following the movie";

  const neighbour = (segment: SubtitleSegment | undefined, label: string) => (
    <button
      type="button"
      disabled={!segment}
      onClick={() => segment && study.selectSegment(segment.id)}
      aria-label={`${label} sentence`}
      className={cn(
        "line-clamp-2 min-w-0 rounded-md px-2 py-1 text-faint transition-colors hover:text-muted",
        onRight ? "w-full text-center" : "flex-1 text-left",
        concealed && "select-none blur-[5px]",
      )}
      style={{ fontSize: Math.max(11, fontSize - 2) }}
    >
      {segment ? plainSubtitleText(segment.text).replace(/\n/g, " ") : "\u00a0"}
    </button>
  );

  return (
    <section
      aria-label="Learning panel"
      className={cn(
        "flex shrink-0 flex-col border-border",
        onRight ? "h-full border-l" : "w-full border-t",
      )}
      style={{
        ...(onRight
          ? { width: `${Math.max(340, settings.subtitlePanelHeight)}px` }
          : { height: `${Math.max(250, settings.subtitlePanelHeight)}px` }),
        backgroundColor: `rgba(${panelRgb}, ${settings.subtitleBackgroundOpacity})`,
        fontFamily: settings.subtitleFontFamily,
      }}
    >
      <header className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1">
        {study.files.length > 0 ? (
          <select
            aria-label="Subtitle file"
            value={study.selectedFileId ?? ""}
            onChange={(event) =>
              void study.selectFile(Number(event.target.value)).catch(() => undefined)
            }
            className={cn(selectClass, "flex-1")}
            title={study.selectedFile?.releaseName ?? study.selectedFile?.fileName ?? "Subtitle file"}
          >
            {study.selectedFileId == null && <option value="">Choose a subtitle file</option>}
            {study.files.map((file) => (
              <option key={file.id} value={file.id}>
                {file.language ? `${file.language.toUpperCase()} · ` : ""}
                {file.fileName}
                {file.fileExists ? "" : " (missing)"}
              </option>
            ))}
          </select>
        ) : (
          <span className="flex-1 px-1 text-xs font-semibold text-text">Learning</span>
        )}
        <IconButton label="Find subtitles" onClick={onFindSubtitles}>
          <Search size={15} />
        </IconButton>
        <IconButton label="Import an SRT file" onClick={() => void study.importFile()}>
          <FilePlus2 size={15} />
        </IconButton>
        <IconButton
          label="Reload the subtitle file from disk"
          onClick={() => void study.reload()}
          disabled={study.selectedFileId == null}
        >
          <RefreshCw size={14} />
        </IconButton>
        <IconButton
          label="Hide the learning panel"
          onClick={() => void updateSettings({ subtitlePanelVisible: false })}
        >
          <PanelRightClose size={15} />
        </IconButton>
      </header>

      {study.error && (
        <div role="alert" className="flex items-center gap-2 border-b border-border px-3 py-1.5">
          <p className="min-w-0 flex-1 text-xs text-danger">{study.error}</p>
          <button type="button" onClick={study.clearError} className="text-[11px] text-muted hover:text-text">
            Dismiss
          </button>
        </div>
      )}

      {study.loading && (
        <p role="status" className="px-3 py-3 text-xs text-muted">
          {study.extracting
            ? "Reading the subtitles inside the movie. A large movie can take a minute or more…"
            : "Loading subtitles…"}
        </p>
      )}

      {!study.loading && !hasSentences && (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-5 text-center">
          <p className="max-w-sm text-xs leading-relaxed text-muted">
            {study.embeddedSelected
              ? "This movie has its own subtitles. Prepare them once to practise sentence by sentence."
              : "Choose subtitles in the language you are learning to practise sentence by sentence."}
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            {study.embeddedSelected && (
              <button
                type="button"
                onClick={() => void study.studyEmbedded()}
                className="h-8 rounded-md bg-accent px-3 text-xs! font-medium text-app hover:bg-accent-hover"
              >
                Practise with these subtitles
              </button>
            )}
            <button type="button" onClick={onFindSubtitles} className={smallButton}>
              Find subtitles
            </button>
            <button type="button" onClick={() => void study.importFile()} className={smallButton}>
              Import SRT
            </button>
          </div>
        </div>
      )}

      {hasSentences && (
        <>
          <div className="shrink-0 px-3 pt-2">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span
                role="status"
                className={cn(
                  "inline-flex items-center gap-1.5 font-medium",
                  myTurn ? "text-accent" : "text-muted",
                )}
              >
                {recorder.status === "recording" && (
                  <span className="h-2 w-2 rounded-full bg-danger" aria-label="Recording" />
                )}
                {status}
              </span>
              <span className="tabular-nums text-faint">
                {currentIndex + 1} / {segments.length}
              </span>
            </div>

            <div className={cn("mt-1 flex", onRight ? "flex-col" : "items-center gap-2")}>
              {neighbour(previous, "Previous")}
              <div
                className={cn(
                  "flex items-center justify-center rounded-xl border px-3 py-2 text-center font-medium leading-snug transition-colors",
                  onRight ? "min-h-[92px] w-full" : "min-h-[64px] flex-[2]",
                  myTurn ? "border-accent" : "border-border",
                )}
                style={{
                  fontSize: fontSize + 4,
                  color: settings.subtitleTextColor,
                  backgroundColor: highlightSoft,
                }}
              >
                {concealed ? (
                  <button
                    type="button"
                    onClick={() => current && setRevealedId(current.id)}
                    className="self-stretch text-xs! font-normal text-muted hover:text-text"
                  >
                    Listen first. Click to show the text.
                  </button>
                ) : (
                  current && <SentenceWords segment={current} saver={saver} />
                )}
              </div>
              {neighbour(next, "Next")}
            </div>

            <div className="mt-1.5 h-1 shrink-0 overflow-hidden rounded-full bg-panel-2" aria-hidden="true">
              {myTurn && (
                <div
                  key={`${state.playbackSessionId}:${state.completedRepetitions}`}
                  className="shadow-turn h-full rounded-full bg-accent"
                  style={{ animationDuration: `${state.turnMs}ms` }}
                />
              )}
            </div>
          </div>

          <WordSaverBar saver={saver} />

          <div className="flex shrink-0 items-center justify-center gap-1 px-3 py-1.5">
            <IconButton label="Previous sentence (←)" onClick={study.previous}>
              <ChevronLeft size={18} />
            </IconButton>
            <IconButton label={playing ? "Pause (Space)" : "Play (Space)"} onClick={study.togglePlayPause}>
              {playing ? <Pause size={17} /> : <Play size={17} />}
            </IconButton>
            <IconButton label="Next sentence (→)" onClick={study.next}>
              <ChevronRight size={18} />
            </IconButton>
            <IconButton label="Play the sentence again (Enter)" onClick={study.replay}>
              <Repeat size={15} />
            </IconButton>
            <button
              type="button"
              onClick={practice.toggleRunning}
              title={practice.running ? "Stop shadowing (S)" : "Listen, then repeat each sentence aloud (S)"}
              className={cn(
                "ml-2 inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs! font-semibold whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                practice.running
                  ? "border border-border text-text hover:bg-panel-2"
                  : "bg-accent text-app hover:bg-accent-hover",
              )}
            >
              {practice.running ? <Square size={12} fill="currentColor" /> : <User size={14} />}
              {practice.running ? "Stop shadowing" : "Start shadowing"}
            </button>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-3 pb-2">
            <select
              aria-label="After a sentence"
              title="What happens after a sentence"
              value={state.playbackMode}
              onChange={(event) => study.setMode(event.target.value as SubtitlePlaybackMode)}
              className={cn(selectClass, onRight && "min-w-44! flex-1")}
            >
              {MODES.map((mode) => (
                <option key={mode.value} value={mode.value}>
                  {mode.label}
                </option>
              ))}
            </select>
            {counts && (
              <select
                aria-label="Repetitions"
                title="Repetitions of each sentence"
                value={state.repeatCount}
                onChange={(event) => study.setRepeatCount(Number(event.target.value))}
                className={selectClass}
              >
                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((count) => (
                  <option key={count} value={count}>
                    {count}×
                  </option>
                ))}
              </select>
            )}
            {shadowMode && (
              <>
                <label className="inline-flex items-center gap-1 text-[11px] text-muted">
                  Time to speak
                  <select
                    value={settings.shadowPausePercent}
                    onChange={(event) =>
                      void updateSettings({ shadowPausePercent: Number(event.target.value) })
                    }
                    className={selectClass}
                  >
                    {PAUSES.map((pause) => (
                      <option key={pause.value} value={pause.value}>
                        {pause.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="inline-flex h-7 items-center gap-1.5 text-[11px] text-muted">
                  <input
                    type="checkbox"
                    checked={settings.shadowAutoNext}
                    onChange={(event) => void updateSettings({ shadowAutoNext: event.target.checked })}
                    className="h-3.5 w-3.5 accent-[var(--accent)]"
                  />
                  Go to next sentence
                </label>
              </>
            )}
            <button
              type="button"
              aria-pressed={settings.shadowRecord}
              onClick={practice.toggleRecording}
              title="Record yourself while shadowing. Recordings are not saved."
              className={cn(smallButton, settings.shadowRecord && "border-accent text-text")}
            >
              {settings.shadowRecord ? <Mic size={13} /> : <MicOff size={13} />}
              Record me
            </button>
            <button
              type="button"
              aria-pressed={practice.textHidden}
              onClick={practice.toggleText}
              title="Listen without reading (H)"
              className={cn(smallButton, practice.textHidden && "border-accent text-text")}
            >
              {practice.textHidden ? <CaptionsOff size={13} /> : <Captions size={13} />}
              Hide text
            </button>
            <button
              type="button"
              aria-pressed={listOpen}
              onClick={() => setListOpen((open) => !open)}
              className={cn(smallButton, listOpen && "text-text")}
            >
              <List size={13} />
              All sentences
            </button>
          </div>

          {(settings.shadowRecord || practice.hasTake || recorder.error) && (
            <div className="flex min-h-9 shrink-0 items-center gap-1.5 border-t border-border px-3 py-1">
              {recorder.error ? (
                <p role="alert" className="text-[11px] text-danger">
                  {recorder.error}
                </p>
              ) : recorder.status === "recording" ? (
                <>
                  <span className="text-[11px] text-muted">Microphone</span>
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-panel-2">
                    <div ref={practice.levelRef} className="h-full rounded-full bg-success" />
                  </div>
                </>
              ) : practice.hasTake ? (
                <>
                  <button type="button" onClick={practice.playTake} className={smallButton}>
                    <Play size={12} />
                    {recorder.status === "playing" ? "Playing you…" : "Hear yourself"}
                  </button>
                  <button
                    type="button"
                    onClick={practice.compare}
                    title="The movie first, then your recording (P)"
                    className={smallButton}
                  >
                    <GitCompareArrows size={13} />
                    Compare
                  </button>
                </>
              ) : (
                <p className="text-[11px] text-faint">
                  {recorder.silent
                    ? "Nothing was heard. Check that the right microphone is selected in Windows."
                    : "Start shadowing. Your voice is recorded on your turn and never saved."}
                </p>
              )}
            </div>
          )}

          {listOpen && (
            <SentenceList
              segments={segments}
              currentId={current?.id ?? null}
              hidden={practice.textHidden}
              highlight={highlightSoft}
              fontSize={fontSize}
              autoScroll={settings.subtitleAutoScroll}
              onSelect={study.selectSegment}
            />
          )}

          {study.detail && (
            <footer className="mt-auto flex shrink-0 items-center gap-1 border-t border-border px-3 py-1 text-[11px] text-muted">
              <span className="flex-1">Subtitle timing</span>
              <button
                type="button"
                onClick={() => void study.adjustOffset(-250)}
                className="rounded px-1.5 py-0.5 hover:bg-panel-2 hover:text-text"
                title="Subtitles 0.25 s earlier"
              >
                − Earlier
              </button>
              <button
                type="button"
                onClick={() => void study.adjustOffset(-(study.detail?.offsetMs ?? 0))}
                disabled={study.detail.offsetMs === 0}
                className="min-w-12 rounded px-1 py-0.5 text-center tabular-nums enabled:hover:bg-panel-2"
                title="Reset timing"
              >
                {(study.detail.offsetMs / 1000).toFixed(2)} s
              </button>
              <button
                type="button"
                onClick={() => void study.adjustOffset(250)}
                className="rounded px-1.5 py-0.5 hover:bg-panel-2 hover:text-text"
                title="Subtitles 0.25 s later"
              >
                Later +
              </button>
            </footer>
          )}
        </>
      )}
    </section>
  );
}
