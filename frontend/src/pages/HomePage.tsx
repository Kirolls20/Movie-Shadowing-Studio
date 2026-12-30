import { Clock, Film, Play, Upload } from "lucide-react";
import { useEffect } from "react";
import { Button } from "../components/common/Button";
import { EmptyState } from "../components/common/EmptyState";
import { ErrorNote } from "../components/common/ErrorNote";
import { PageHeader } from "../components/common/PageHeader";
import { ProgressBar } from "../components/common/ProgressBar";
import { Spinner } from "../components/common/Spinner";
import { useLibrary } from "../hooks/useLibrary";
import { useNavigation } from "../hooks/useNavigation";
import { useVocabulary } from "../hooks/useVocabulary";
import { formatDateTime, formatDuration, formatTime, progressPercent } from "../utils/format";
import { vocabularyStats } from "../utils/vocabulary";
import { continueWatching, recentlyWatched } from "../utils/library";

function StatTile({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="rounded-xl border border-border bg-panel px-4 py-3.5">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums text-text">{value}</div>
      <div className="mt-1 text-[11px] leading-relaxed text-faint">{hint}</div>
    </div>
  );
}

export function HomePage() {
  const { navigate, openPlayer } = useNavigation();
  const { movies, loading, importing, importWithDialog, refresh, error, clearError } = useLibrary();
  const inProgress = continueWatching(movies);
  const recent = recentlyWatched(movies);
  const words = vocabularyStats(useVocabulary().entries);

  // Playback updates progress in SQLite; reload it when this page is shown.
  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <div className="h-full overflow-y-auto">
      <PageHeader
        title="Welcome to Mimicut"
        description="Shadow real English dialogue from movies on your computer. Everything stays local on your PC."
        actions={
          <Button
            variant="primary"
            icon={<Upload size={16} />}
            onClick={() => void importWithDialog()}
            disabled={importing}
          >
            {importing ? "Reading file…" : "Import Movie"}
          </Button>
        }
      />

      <div className="space-y-8 px-8 pb-10">
        {error && <ErrorNote message={error} onDismiss={clearError} />}

        {loading ? (
          <div className="flex items-center gap-2.5 py-10 text-sm text-muted">
            <Spinner />
            Loading your library…
          </div>
        ) : (
          <>
            <section aria-labelledby="continue-heading">
              <div className="mb-3 flex items-center justify-between">
                <h2 id="continue-heading" className="text-sm font-semibold text-text">
                  Continue watching
                </h2>
                {movies.length > 0 && (
                  <button
                    type="button"
                    onClick={() => navigate("library")}
                    className="text-xs text-accent hover:underline"
                  >
                    Open library
                  </button>
                )}
              </div>
              {inProgress.length === 0 ? (
                <EmptyState
                  compact
                  icon={<Play size={16} />}
                  title="Nothing in progress"
                  description="Start a movie and it will appear here so you can pick up where you left off."
                />
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {inProgress.map((movie) => {
                    const percent = progressPercent(movie.progressMs, movie.durationMs);
                    const remaining = movie.durationMs
                      ? Math.max(0, movie.durationMs - movie.progressMs)
                      : null;
                    return (
                      <article
                        key={movie.id}
                        className="flex gap-3 rounded-xl border border-border bg-panel p-3"
                      >
                        <button
                          type="button"
                          onClick={() => openPlayer(movie.id)}
                          aria-label={`Resume ${movie.title}`}
                          className="relative block h-[68px] w-[120px] shrink-0 overflow-hidden rounded-lg bg-panel-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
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
                              <Film size={22} />
                            </span>
                          )}
                        </button>
                        <div className="flex min-w-0 flex-1 flex-col">
                          <h3 className="truncate text-[13px] font-medium text-text" title={movie.title}>
                            {movie.title}
                          </h3>
                          <p className="mt-0.5 text-[11px] text-muted">
                            {formatTime(movie.progressMs)} / {formatDuration(movie.durationMs)}
                          </p>
                          <ProgressBar value={percent} className="mt-2" />
                          <div className="mt-2 flex items-center justify-between gap-2">
                            <span className="text-[11px] text-faint">
                              {remaining != null ? `${formatTime(remaining)} left` : "In progress"}
                            </span>
                            <button
                              type="button"
                              onClick={() => openPlayer(movie.id)}
                              className="inline-flex h-7 items-center gap-1.5 rounded-md bg-accent px-2.5 text-xs font-medium text-app transition-colors hover:bg-accent-hover"
                            >
                              <Play size={12} fill="currentColor" />
                              Resume
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>

            <section aria-labelledby="recent-heading">
              <h2 id="recent-heading" className="mb-3 text-sm font-semibold text-text">
                Recently watched
              </h2>
              {recent.length === 0 ? (
                <EmptyState
                  compact
                  icon={<Clock size={16} />}
                  title="No watched movies yet"
                  description="Movies you play are listed here with the date you last watched them."
                />
              ) : (
                <ul className="overflow-hidden rounded-xl border border-border bg-panel">
                  {recent.map((movie, index) => {
                    const percent = progressPercent(movie.progressMs, movie.durationMs);
                    return (
                      <li key={movie.id} className={index > 0 ? "border-t border-border" : undefined}>
                        <button
                          type="button"
                          onClick={() => openPlayer(movie.id)}
                          className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-panel-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
                        >
                          <span className="relative block h-10 w-[72px] shrink-0 overflow-hidden rounded-md bg-panel-2">
                            {movie.thumbnailDataUrl ? (
                              <img
                                src={movie.thumbnailDataUrl}
                                alt=""
                                className="h-full w-full object-cover"
                                draggable={false}
                              />
                            ) : (
                              <span className="flex h-full w-full items-center justify-center text-faint">
                                <Film size={16} />
                              </span>
                            )}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[13px] font-medium text-text">
                              {movie.title}
                            </span>
                            <span className="block truncate text-[11px] text-muted">
                              Last watched {formatDateTime(movie.progressUpdatedAt)}
                            </span>
                          </span>
                          <span className="shrink-0 text-[11px] text-faint">
                            {percent >= 100 ? "Finished" : `${Math.round(percent)}%`}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section aria-labelledby="practice-stats-heading">
              <h2 id="practice-stats-heading" className="mb-3 text-sm font-semibold text-text">
                Practice statistics
              </h2>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <StatTile
                  label="Ready to review"
                  value={String(words.due)}
                  hint={words.due > 0 ? "Open Practice to review them." : "Nothing is waiting."}
                />
                <StatTile
                  label="Saved words and phrases"
                  value={String(words.saved)}
                  hint={words.saved > 0 ? "From lines in your movies." : "Click a word in Learning Mode to save it."}
                />
                <StatTile label="Learned" value={String(words.learned)} hint="Remembered for a month or longer." />
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
