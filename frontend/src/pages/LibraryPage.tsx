import { Film, Upload } from "lucide-react";
import { useEffect } from "react";
import { Button } from "../components/common/Button";
import { EmptyState } from "../components/common/EmptyState";
import { ErrorNote } from "../components/common/ErrorNote";
import { MovieCard } from "../components/common/MovieCard";
import { PageHeader } from "../components/common/PageHeader";
import { Spinner } from "../components/common/Spinner";
import { useLibrary } from "../hooks/useLibrary";
import { useNavigation } from "../hooks/useNavigation";

export function LibraryPage() {
  const { openPlayer } = useNavigation();
  const { movies, loading, importing, error, importWithDialog, removeMovie, refresh, clearError } =
    useLibrary();

  // Playback updates progress in SQLite; reload it when this page is shown.
  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <div className="h-full overflow-y-auto">
      <PageHeader
        title="My Library"
        description="Movies stay on your computer. Nothing is copied, moved or uploaded."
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

      <div className="px-8 pb-10">
        {error && <ErrorNote className="mb-4" message={error} onDismiss={clearError} />}

        {loading ? (
          <div className="flex items-center gap-2.5 py-10 text-sm text-muted">
            <Spinner />
            Loading your library…
          </div>
        ) : movies.length === 0 ? (
          <EmptyState
            icon={<Film size={22} />}
            title="Your library is empty"
            description="Import an MP4, MKV, AVI or MOV movie from your computer to start watching and shadowing."
            action={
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
        ) : (
          <>
            <p className="mb-3 text-xs text-muted">
              {movies.length} {movies.length === 1 ? "movie" : "movies"} · Supported formats: MP4,
              MKV, AVI, MOV
            </p>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {movies.map((movie) => (
                <MovieCard
                  key={movie.id}
                  movie={movie}
                  onPlay={() => openPlayer(movie.id)}
                  onRemove={() => removeMovie(movie.id)}
                />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
