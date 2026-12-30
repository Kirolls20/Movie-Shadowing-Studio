import { Brain, Check, PartyPopper, Volume2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../components/common/Button";
import { EmptyState } from "../components/common/EmptyState";
import { PageHeader } from "../components/common/PageHeader";
import { ProgressBar } from "../components/common/ProgressBar";
import { Spinner } from "../components/common/Spinner";
import { useNavigation } from "../hooks/useNavigation";
import { useScene } from "../hooks/useScene";
import { useVocabulary } from "../hooks/useVocabulary";
import type { ReviewGrade, VocabularyEntry } from "../types";
import { cn } from "../utils/cn";
import { formatTime } from "../utils/format";
import { daysLabel, findPhrase, maskPhrase, normalizeText, tokenize } from "../utils/vocabulary";
import { LineWithPhrase } from "./VocabularyPage";

/** The line with the saved words replaced by their first letters. */
function hiddenLine(entry: VocabularyEntry): string {
  const tokens = tokenize(entry.sentence);
  const range = findPhrase(tokens, entry.text);
  if (!range) return maskPhrase(entry.text);
  return tokens
    .map((token, index) =>
      index >= range.from && index <= range.to ? maskPhrase(token.text) : token.text,
    )
    .join("");
}

function Card({
  entry,
  busy,
  onGrade,
}: {
  entry: VocabularyEntry;
  busy: boolean;
  onGrade: (grade: ReviewGrade) => void;
}) {
  const scene = useScene(entry.id);
  const [answer, setAnswer] = useState("");
  const [revealed, setRevealed] = useState(false);
  const { play } = scene;
  const typed = normalizeText(answer);
  const correct = typed !== "" && typed === normalizeText(entry.text);

  const reveal = useCallback(() => {
    setRevealed(true);
    play();
  }, [play]);

  const suggested: ReviewGrade = typed !== "" && !correct ? "again" : "good";
  useEffect(() => {
    if (!revealed) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
      const onButton = (event.target as HTMLElement).tagName === "BUTTON";
      const grade = ({ "1": "again", "2": "good", "3": "easy" } as const)[event.key];
      if (grade) onGrade(grade);
      else if (event.key === "Enter" && !onButton) onGrade(suggested);
      else if (event.key === " " && !onButton) play();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [revealed, suggested, onGrade, play]);

  const grades: { grade: ReviewGrade; label: string; hint: string }[] = [
    { grade: "again", label: "Again", hint: "Later in this review" },
    { grade: "good", label: "Good", hint: daysLabel(entry.goodDays) },
    { grade: "easy", label: "Easy", hint: daysLabel(entry.easyDays) },
  ];

  return (
    <article className="overflow-hidden rounded-xl border border-border bg-panel">
      {scene.imageUrl && (
        <img src={scene.imageUrl} alt="" draggable={false} className="max-h-60 w-full bg-black object-contain" />
      )}
      <div className="px-6 py-5 text-center">
        <p className="text-xl font-medium leading-relaxed text-text">
          {revealed ? <LineWithPhrase entry={entry} /> : hiddenLine(entry)}
        </p>
        {(entry.note || (revealed && entry.translation)) && (
          <div className="mt-2 text-sm text-muted">
            {entry.note && <p dir="auto">{entry.note}</p>}
            {revealed && entry.translation && <p dir="auto">{entry.translation}</p>}
          </div>
        )}
        {!entry.note && !revealed && entry.translation && (
          <p dir="auto" className="mt-2 text-sm text-muted">
            {entry.translation}
          </p>
        )}
        <p className="mt-2 text-[11px] text-faint">
          {entry.movieTitle} · {formatTime(entry.startMs)}
        </p>

        {!revealed ? (
          <form
            className="mx-auto mt-5 flex max-w-md flex-col gap-2.5"
            onSubmit={(event) => {
              event.preventDefault();
              (document.activeElement as HTMLElement | null)?.blur();
              // The key that sent the form must not grade the card as well.
              setTimeout(reveal);
            }}
          >
            <input
              autoFocus
              value={answer}
              onChange={(event) => setAnswer(event.target.value)}
              aria-label="Missing words"
              placeholder="Type the missing words"
              autoComplete="off"
              spellCheck={false}
              className="h-11 rounded-lg border border-border bg-panel-2 px-3 text-center text-base text-text outline-none focus-visible:border-accent"
            />
            <div className="flex justify-center gap-2">
              <Button icon={<Volume2 size={15} />} disabled={!scene.hasAudio} onClick={play}>
                Hear the line
              </Button>
              <Button type="submit" variant="primary">
                {typed ? "Check" : "Show answer"}
              </Button>
            </div>
          </form>
        ) : (
          <>
            {typed !== "" && (
              <p
                role="status"
                className={cn(
                  "mt-4 inline-flex items-center gap-1.5 text-sm font-medium",
                  correct ? "text-success" : "text-danger",
                )}
              >
                {correct ? <Check size={16} /> : <X size={16} />}
                {correct ? "Correct" : `You wrote “${answer.trim()}”`}
              </p>
            )}
            <div className="mt-4 flex flex-wrap items-center justify-center gap-3 text-sm text-muted">
              <Button size="sm" icon={<Volume2 size={14} />} disabled={!scene.hasAudio} onClick={play}>
                Hear it again
              </Button>
              Now say the whole line aloud.
            </div>
            <div className="mx-auto mt-5 grid max-w-md grid-cols-3 gap-2" role="group" aria-label="How well did you know it?">
              {grades.map(({ grade, label, hint }, index) => (
                <button
                  key={grade}
                  type="button"
                  disabled={busy}
                  onClick={() => onGrade(grade)}
                  title={`Key ${index + 1}`}
                  className={cn(
                    "rounded-lg border px-3 py-2 transition-colors hover:bg-panel-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                    grade === suggested ? "border-accent" : "border-border",
                  )}
                >
                  <span className="block text-sm font-medium text-text">{label}</span>
                  <span className="block text-[11px] text-faint">{hint}</span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </article>
  );
}

/** Review of saved words: remember, check, say it aloud, and rate it. */
export function PracticePage() {
  const { navigate } = useNavigation();
  const { entries, loading, error, review } = useVocabulary();
  // Cards of this session; a word that was wrong comes back at the end.
  const [queue, setQueue] = useState<VocabularyEntry[] | null>(null);
  const [turn, setTurn] = useState(0);
  const [known, setKnown] = useState(0);
  const [total, setTotal] = useState(0);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const start = useCallback((list: VocabularyEntry[]) => {
    // Oldest first.
    const due = list.filter((entry) => entry.due).sort((a, b) => a.dueAt.localeCompare(b.dueAt));
    setQueue(due);
    setTotal(due.length);
    setKnown(0);
  }, []);

  useEffect(() => {
    if (!loading && queue == null) start(entries);
  }, [loading, queue, entries, start]);

  const current = queue?.[0] ?? null;
  const grade = useCallback(
    async (value: ReviewGrade) => {
      if (!current || busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      const updated = await review(current.id, value);
      busyRef.current = false;
      setBusy(false);
      if (!updated) return;
      setQueue((list) => {
        const rest = list?.slice(1) ?? [];
        return value === "again" ? [...rest, updated] : rest;
      });
      if (value !== "again") setKnown((count) => count + 1);
      setTurn((count) => count + 1);
    },
    [current, review],
  );

  const next = entries
    .filter((entry) => !entry.due)
    .reduce<string | null>((first, entry) => (!first || entry.dueAt < first ? entry.dueAt : first), null);

  return (
    <div className="h-full overflow-y-auto">
      <PageHeader title="Practice" description="Remember the words from your movies before you forget them." />
      <div className="mx-auto max-w-2xl px-8 pb-10">
        {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
        {loading || queue == null ? (
          <Spinner />
        ) : current ? (
          <>
            <div className="mb-4 flex items-center gap-3 text-xs tabular-nums text-muted">
              <ProgressBar value={(known / total) * 100} className="flex-1" />
              {known} of {total}
            </div>
            <Card key={`${current.id}:${turn}`} entry={current} busy={busy} onGrade={(value) => void grade(value)} />
          </>
        ) : total > 0 ? (
          <EmptyState
            icon={<PartyPopper size={22} />}
            title="Review finished"
            description={`You reviewed ${total} ${total === 1 ? "word or phrase" : "words and phrases"}. They come back when it is time to remember them again.`}
            action={
              <Button variant="primary" onClick={() => navigate("library")}>
                Watch a movie
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={<Brain size={22} />}
            title={entries.length > 0 ? "Nothing to review now" : "No words to review yet"}
            description={
              next
                ? `The next word is ready on ${new Date(next).toLocaleString(undefined, { weekday: "long", hour: "2-digit", minute: "2-digit" })}.`
                : "Open a movie in Learning Mode and click words in the current sentence to save them. You review them here."
            }
            action={
              <Button variant="primary" onClick={() => navigate(entries.length > 0 ? "vocabulary" : "library")}>
                {entries.length > 0 ? "See your words" : "Choose a movie"}
              </Button>
            }
          />
        )}
      </div>
    </div>
  );
}
