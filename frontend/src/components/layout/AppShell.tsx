import { useNavigation } from "../../hooks/useNavigation";
import { usePlayer } from "../../hooks/usePlayer";
import { useSettings } from "../../hooks/useSettings";
import { HomePage } from "../../pages/HomePage";
import { LibraryPage } from "../../pages/LibraryPage";
import { PlayerPage } from "../../pages/PlayerPage";
import { PracticePage } from "../../pages/PracticePage";
import { SettingsPage } from "../../pages/SettingsPage";
import { VocabularyPage } from "../../pages/VocabularyPage";
import { Sidebar } from "./Sidebar";

export function AppShell() {
  const { page, activeMovieId } = useNavigation();
  const { state } = usePlayer();
  const { settings } = useSettings();

  const fullscreenPlayer = page === "player" && state.fullscreen;
  // Cinema Mode is pure watching: no library sidebar, no app navigation.
  const cinemaPlayer =
    page === "player" &&
    activeMovieId != null &&
    (settings?.subtitleMode ?? "cinema") === "cinema";
  // When MPV has painted into the video hole, remove the opaque backdrop so
  // the native video surface behind the transparent WebView shows through.
  const videoRevealed = page === "player" && state.videoReady && state.status !== "idle";

  return (
    <div className="relative flex h-screen w-screen overflow-hidden text-text">
      {!videoRevealed && (
        <div className="pointer-events-none absolute inset-0 -z-10 bg-app" aria-hidden="true" />
      )}
      {!fullscreenPlayer && !cinemaPlayer && <Sidebar />}
      <main className="relative z-10 flex min-w-0 flex-1 flex-col overflow-hidden">
        {page === "home" && <HomePage />}
        {page === "library" && <LibraryPage />}
        {page === "player" && <PlayerPage movieId={activeMovieId} />}
        {page === "practice" && <PracticePage />}
        {page === "vocabulary" && <VocabularyPage />}
        {page === "settings" && <SettingsPage />}
      </main>
    </div>
  );
}
