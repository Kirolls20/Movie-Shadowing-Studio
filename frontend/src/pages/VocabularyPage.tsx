import { BookOpen, Brain, Clapperboard, Pencil, Search, Trash2, Volume2 } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { Button } from "../components/common/Button";
import { EmptyState } from "../components/common/EmptyState";
import { IconButton } from "../components/common/IconButton";
import { PageHeader } from "../components/common/PageHeader";
import { Spinner } from "../components/common/Spinner";
import { useNavigation } from "../hooks/useNavigation";
import { useScene } from "../hooks/useScene";
import { useVocabulary } from "../hooks/useVocabulary";
import type { VocabularyEntry } from "../types";
import { cn } from "../utils/cn";
import { formatTime } from "../utils/format";
import { findPhrase, LEARNED_LEVEL, tokenize, vocabularyStats } from "../utils/vocabulary";

type Filter = "all" | "due" | "learning" | "learned";

const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "due", label: "To review" },
  { value: "learning", label: "Learning" },
  { value: "learned", label: "Learned" },
];

function matches(entry: VocabularyEntry, filter: Filter): boolean {
  if (filter === "due") return entry.due;
  if (filter === "learned") return entry.level >= LEARNED_LEVEL;
  if (filter === "learning") return entry.level < LEARNED_LEVEL;
  return true;
}

function dueLabel(entry: VocabularyEntry): string {
  if (entry.due) return entry.reviews === 0 ? "New" : "Review now";
  const hours = (Date.parse(entry.dueAt) - Date.now()) / 3_600_000;
  if (hours < 1) return "In a few minutes";
  if (hours < 24) return `In ${Math.round(hours)} h`;
  const days = Math.round(hours / 24);
  return days === 1 ? "Tomorrow" : `In ${days} days`;
}

/** The line with the saved words in bold. */
export function LineWithPhrase({ entry }: { entry: VocabularyEntry }) {
  const tokens = tokenize(entry.sentence);
  const range = findPhrase(tokens, entry.text);
  const join = (from: number, to?: number) =>
    tokens
      .slice(from, to)
      .map((token) => token.text)
      .join("");
  if (!range) return <>{entry.sentence}</>;
  return (
    <>
      {join(0, range.from)}
      <strong className="font-semibold text-accent">{join(range.from, range.to + 1)}</strong>
      {join(range.to + 1)}
    </>
  );
}

function EntryRow({
  entry,
  playing,
  onPlay,
  onNote,
  onRemove,
  onWatch,
}: {
  entry: VocabularyEntry;
  playing: boolean;
  onPlay: () => void;
  onNote: (note: string) => Promise<void>;
  onRemove: () => void;
  onWatch: (() => void) | null;
}) {
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState(entry.note);
  const [removing, setRemoving] = useState(false);

  return (
    <li className="flex gap-4 border-t border-border px-4 py-3 first:border-t-0">
      <div className="min-w-0 flex-1">
        <h2 className="break-words text-[15px] font-semibold text-text">{entry.text}</h2>
        {editing ? (
          <form
            className="mt-1 flex max-w-lg gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              void onNote(note).then(() => setEditing(false));
            }}
          >
            <input
              autoFocus
              aria-label={`Meaning of ${entry.text}`}
              placeholder="Meaning"
              value={note}
              maxLength={500}
              onChange={(event) => setNote(event.target.value)}
              onKeyDown={(event) => event.key === "Escape" && setEditing(false)}
              className="h-8 min-w-0 flex-1 rounded-md border border-border bg-panel-2 px-2 text-sm text-text outline-none focus-visible:border-accent"
            />
            <Button type="submit" size="sm" variant="primary">
              Save
            </Button>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => {
              setNote(entry.note);
              setEditing(true);
            }}
            title="Edit the meaning"
            className="group mt-0.5 inline-flex max-w-full items-center gap-1.5 text-left text-sm! text-text"
          >
            <span className={cn("break-words", !entry.note && "text-faint")}>
              {entry.note || "Add a meaning"}
            </span>
            <Pencil size={12} className="shrink-0 text-faint group-hover:text-text" />
          </button>
        )}
        <p className="mt-1.5 break-words text-[13px] leading-relaxed text-muted">
          <LineWithPhrase entry={entry} />
        </p>
        {entry.translation && (
          <p dir="auto" className="w-fit max-w-full break-words text-[13px] leading-relaxed text-faint">
            {entry.translation}
          </p>
        )}
        <p className="mt-1 text-[11px] text-faint">
          {entry.movieTitle} · {formatTime(entry.startMs)}
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1.5">
        <span className={cn("text-xs", entry.due ? "font-medium text-accent" : "text-faint")}>
          {dueLabel(entry)}
        </span>
        <div className="flex">
          <IconButton label="Hear the line" active={playing} onClick={onPlay}>
            <Volume2 size={16} />
          </IconButton>
          <IconButton
            label={onWatch ? "Watch this scene" : "The movie is no longer in your library"}
            disabled={!onWatch}
            onClick={onWatch ?? undefined}
          >
            <Clapperboard size={16} />
          </IconButton>
          <IconButton label="Remove" onClick={() => setRemoving(true)}>
            <Trash2 size={15} />
          </IconButton>
        </div>
        {removing && (
          <div role="alert" className="flex items-center gap-1.5 text-xs text-muted">
            Remove it?
            <Button size="sm" variant="danger" onClick={onRemove}>
              Remove
            </Button>
            <Button size="sm" onClick={() => setRemoving(false)}>
              Keep
            </Button>
          </div>
        )}
      </div>
    </li>
  );
}

export function VocabularyPage() {
  const { navigate, openPlayer } = useNavigation();
  const { entries, loading, error, setNote, remove } = useVocabulary();
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search.trim().toLowerCase());
  // A new object for each click, so the same line can be heard again.
  const [heard, setHeard] = useState<{ id: number } | null>(null);
  const [silentId, setSilentId] = useState<number | null>(null);
  const scene = useScene(heard?.id ?? null);

  const { play, hasAudio } = scene;
  useEffect(() => {
    if (heard && hasAudio) play();
  }, [heard, hasAudio, play]);
  // The sound is loaded in a moment; when nothing came, say so.
  useEffect(() => {
    setSilentId(null);
    if (!heard || hasAudio) return;
    const timer = setTimeout(() => setSilentId(heard.id), 1000);
    return () => clearTimeout(timer);
  }, [heard, hasAudio]);

  const stats = vocabularyStats(entries);
  const shown = useMemo(
    () =>
      entries.filter(
        (entry) =>
          matches(entry, filter) &&
          (!query ||
            [entry.text, entry.note, entry.sentence, entry.movieTitle].some((text) =>
              text.toLowerCase().includes(query),
            )),
      ),
    [entries, filter, query],
  );

  return (
    <div className="h-full overflow-y-auto">
      <PageHeader
        title="Vocabulary"
        description="Words and phrases you saved from your movies."
        actions={
          stats.due > 0 ? (
            <Button variant="primary" icon={<Brain size={16} />} onClick={() => navigate("practice")}>
              Review {stats.due}
            </Button>
          ) : undefined
        }
      />
      <div className="px-8 pb-10">
        {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
        {silentId != null && (
          <p role="status" className="mb-3 text-sm text-muted">
            There is no saved sound for this line. Open the scene to hear it.
          </p>
        )}
        {loading ? (
          <Spinner />
        ) : entries.length === 0 ? (
          <EmptyState
            icon={<BookOpen size={22} />}
            title="No words saved yet"
            description="Open a movie in Learning Mode and click a word in the current sentence. For a phrase, click its first and last word."
            action={
              <Button variant="primary" onClick={() => navigate("library")}>
                Choose a movie
              </Button>
            }
          />
        ) : (
          <>
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <label className="flex h-9 min-w-52 flex-1 items-center gap-2 rounded-lg border border-border bg-panel px-3 text-muted">
                <Search size={15} />
                <input
                  type="search"
                  aria-label="Search your words"
                  placeholder="Search words, meanings, movies"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  className="min-w-0 flex-1 bg-transparent text-sm text-text outline-none"
                />
              </label>
              <div role="group" aria-label="Show" className="flex gap-1">
                {FILTERS.map(({ value, label }) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={filter === value}
                    onClick={() => setFilter(value)}
                    className={cn(
                      "h-9 rounded-lg px-3 text-[13px]!",
                      filter === value ? "bg-accent-soft text-accent" : "text-muted hover:bg-surface hover:text-text",
                    )}
                  >
                    {label} {entries.filter((entry) => matches(entry, value)).length}
                  </button>
                ))}
              </div>
            </div>
            {shown.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted">No saved words match.</p>
            ) : (
              <ul className="overflow-hidden rounded-xl border border-border bg-panel">
                {shown.map((entry) => (
                  <EntryRow
                    key={entry.id}
                    entry={entry}
                    playing={scene.playing && heard?.id === entry.id}
                    onPlay={() => setHeard({ id: entry.id })}
                    onNote={(note) => setNote(entry.id, note)}
                    onRemove={() => void remove(entry.id)}
                    onWatch={
                      entry.movieId == null
                        ? null
                        : () => openPlayer(entry.movieId!, Math.max(0, entry.startMs - 1500))
                    }
                  />
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );
}
