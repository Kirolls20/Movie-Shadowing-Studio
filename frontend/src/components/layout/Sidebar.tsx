import { BookOpen, Clapperboard, Home, Library, Mic, Settings } from "lucide-react";
import { useNavigation } from "../../hooks/useNavigation";
import type { Page } from "../../types";
import { cn } from "../../utils/cn";

const NAV_ITEMS: Array<{ page: Page; label: string; icon: typeof Home }> = [
  { page: "home", label: "Home", icon: Home },
  { page: "library", label: "My Library", icon: Library },
  { page: "practice", label: "Practice", icon: Mic },
  { page: "vocabulary", label: "Vocabulary", icon: BookOpen },
  { page: "settings", label: "Settings", icon: Settings },
];

export function Sidebar() {
  const { page, navigate } = useNavigation();
  // The player belongs to the library flow, so keep Library highlighted.
  const activePage: Page = page === "player" ? "library" : page;

  return (
    <aside className="relative z-10 flex w-[212px] shrink-0 flex-col border-r border-border bg-panel">
      <div className="flex items-center gap-2.5 px-4 pb-5 pt-5">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-app">
          <Clapperboard size={17} />
        </div>
        <div className="leading-tight">
          <div className="text-[13px] font-semibold tracking-tight text-text">Mimicut</div>
          <div className="text-[11px] text-faint">Mimic every line</div>
        </div>
      </div>

      <nav className="flex flex-1 flex-col gap-0.5 px-2.5" aria-label="Main navigation">
        {NAV_ITEMS.map(({ page: target, label, icon: Icon }) => {
          const isActive = activePage === target;
          return (
            <button
              key={target}
              type="button"
              onClick={() => navigate(target)}
              aria-current={isActive ? "page" : undefined}
              className={cn(
                "flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                isActive ? "bg-accent-soft text-accent" : "text-muted hover:bg-surface hover:text-text",
              )}
            >
              <Icon size={17} strokeWidth={isActive ? 2.2 : 1.9} />
              {label}
            </button>
          );
        })}
      </nav>

      <div className="px-4 py-4 text-[11px] leading-relaxed text-faint">
        Local playback with MPV
        <br />
        Milestone 2 · v0.2.0
      </div>
    </aside>
  );
}
