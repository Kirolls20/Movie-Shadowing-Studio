import { BookmarkPlus, Check, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { VocabularyApi } from "../../hooks/useVocabulary";
import type { SubtitleSegment } from "../../types";
import { cn } from "../../utils/cn";
import { plainSubtitleText } from "../../utils/subtitles";
import {
  findPhrase,
  nextRange,
  normalizeText,
  rangeText,
  tokenize,
  type TokenRange,
} from "../../utils/vocabulary";

export interface WordSaverApi {
  /** Words chosen in a line. The line is kept even when the movie goes on. */
  draft: { segment: SubtitleSegment; range: TokenRange; text: string } | null;
  message: string | null;
  error: string | null;
  vocabulary: VocabularyApi;
  pick: (segment: SubtitleSegment, index: number) => void;
  pickLine: (segment: SubtitleSegment) => void;
  cancel: () => void;
  save: (note: string) => Promise<void>;
}

/** Choosing and saving words of a line. `onStart` pauses the movie. */
export function useWordSaver(
  vocabulary: VocabularyApi,
  movieId: number,
  onStart: () => void,
): WordSaverApi {
  const [chosen, setChosen] = useState<{ segment: SubtitleSegment; range: TokenRange } | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => setChosen(null), [movieId]);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(null), 4000);
    return () => clearTimeout(timer);
  }, [message]);

  const choose = (segment: SubtitleSegment, range: TokenRange | null) => {
    if (!chosen) onStart();
    setMessage(null);
    setChosen(range && { segment, range });
  };

  const draft = useMemo(
    () =>
      chosen && {
        ...chosen,
        text: rangeText(tokenize(plainSubtitleText(chosen.segment.text)), chosen.range),
      },
    [chosen],
  );

  const { add } = vocabulary;
  const save = useCallback(
    async (note: string) => {
      if (!draft) return;
      const saved = await add({
        text: draft.text,
        note,
        sentence: plainSubtitleText(draft.segment.text),
        movieId,
        startMs: draft.segment.startMs,
        endMs: draft.segment.endMs,
      });
      if (!saved) return;
      setChosen(null);
      setMessage(saved.created ? `Saved “${saved.entry.text}”` : `“${saved.entry.text}” is already saved`);
    },
    [add, draft, movieId],
  );

  return {
    draft,
    message,
    error: vocabulary.error,
    vocabulary,
    pick: (segment, index) =>
      choose(segment, nextRange(chosen?.segment.id === segment.id ? chosen.range : null, index)),
    pickLine: (segment) => {
      const tokens = tokenize(plainSubtitleText(segment.text));
      const from = tokens.findIndex((token) => token.isWord);
      const to = tokens.map((token) => token.isWord).lastIndexOf(true);
      if (from >= 0) choose(segment, { from, to });
    },
    cancel: () => setChosen(null),
    save,
  };
}

/** The current line with clickable words. Saved words are underlined. */
export function SentenceWords({ segment, saver }: { segment: SubtitleSegment; saver: WordSaverApi }) {
  const tokens = useMemo(() => tokenize(plainSubtitleText(segment.text)), [segment.text]);
  const { entries } = saver.vocabulary;
  const saved = useMemo(() => {
    const indexes = new Set<number>();
    const line = normalizeText(segment.text);
    for (const entry of entries) {
      if (!line.includes(normalizeText(entry.text))) continue;
      const range = findPhrase(tokens, entry.text);
      for (let i = range?.from ?? 0; range && i <= range.to; i += 1) indexes.add(i);
    }
    return indexes;
  }, [entries, segment.text, tokens]);
  const range = saver.draft?.segment.id === segment.id ? saver.draft.range : null;

  return (
    <p className="whitespace-pre-line break-words">
      {tokens.map((token, index) => {
        const chosen = range != null && index >= range.from && index <= range.to;
        const look = cn(
          chosen && "bg-accent text-app",
          saved.has(index) && "underline decoration-accent decoration-2 underline-offset-4",
        );
        return token.isWord ? (
          <button
            key={index}
            type="button"
            aria-pressed={chosen}
            onClick={() => saver.pick(segment, index)}
            className={cn("inline cursor-pointer rounded-sm hover:bg-accent-soft", look, chosen && "hover:bg-accent")}
          >
            {token.text}
          </button>
        ) : (
          <span key={index} className={look}>
            {token.text}
          </span>
        );
      })}
    </p>
  );
}

/** Meaning and Save for the chosen words. */
export function WordSaverBar({ saver }: { saver: WordSaverApi }) {
  const { draft } = saver;
  const [note, setNote] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const existing = useMemo(() => {
    if (!draft) return null;
    const key = normalizeText(draft.text);
    return saver.vocabulary.entries.find((entry) => normalizeText(entry.text) === key) ?? null;
  }, [draft, saver.vocabulary.entries]);

  const open = draft != null;
  useEffect(() => {
    if (!open) setNote("");
  }, [open]);
  useEffect(() => {
    if (draft) inputRef.current?.focus({ preventScroll: true });
  }, [draft]);

  if (!draft) {
    const text =
      saver.message ??
      (saver.vocabulary.loading || saver.vocabulary.entries.length > 0
        ? null
        : "Click a word to save it. For a phrase, click its first and last word.");
    return text ? (
      <p role="status" className="flex items-center justify-center gap-1.5 px-3 pt-1.5 text-center text-[11px] text-muted">
        {saver.message && <Check size={12} className="text-success" />}
        {text}
      </p>
    ) : null;
  }

  return (
    <form
      aria-label="Save words"
      className="mx-3 mt-1.5 rounded-lg border border-accent p-2"
      onSubmit={(event) => {
        event.preventDefault();
        void saver.save(note);
      }}
    >
      <div className="flex items-start gap-2">
        <p className="line-clamp-2 min-w-0 flex-1 text-sm font-semibold text-text">{draft.text}</p>
        <button
          type="button"
          aria-label="Cancel"
          title="Cancel (Esc)"
          onClick={saver.cancel}
          className="rounded p-0.5 text-muted hover:bg-panel-2 hover:text-text"
        >
          <X size={14} />
        </button>
      </div>
      <div className="mt-1.5 flex gap-1.5">
        <input
          ref={inputRef}
          value={note}
          maxLength={500}
          onChange={(event) => setNote(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            saver.cancel();
          }}
          aria-label="Meaning"
          placeholder={existing?.note || "Meaning (optional)"}
          className="h-7 min-w-0 flex-1 rounded-md border border-border bg-panel-2 px-2 text-xs! text-text outline-none focus-visible:border-accent"
        />
        <button
          type="submit"
          className="inline-flex h-7 items-center gap-1.5 rounded-md bg-accent px-2.5 text-xs! font-medium text-app hover:bg-accent-hover"
        >
          <BookmarkPlus size={13} />
          {existing ? "Update" : "Save"}
        </button>
      </div>
      {saver.error && (
        <p role="alert" className="mt-1.5 text-[11px] text-danger">
          {saver.error}
        </p>
      )}
    </form>
  );
}
