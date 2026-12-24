import { AppShell } from "./components/layout/AppShell";
import { LibraryProvider } from "./stores/LibraryContext";
import { NavigationProvider } from "./stores/NavigationContext";
import { PlayerProvider } from "./stores/PlayerContext";
import { SettingsProvider } from "./stores/SettingsContext";

export default function App() {
  return (
    <SettingsProvider>
      <LibraryProvider>
        <PlayerProvider>
          <NavigationProvider>
            <AppShell />
          </NavigationProvider>
        </PlayerProvider>
      </LibraryProvider>
    </SettingsProvider>
  );
}
