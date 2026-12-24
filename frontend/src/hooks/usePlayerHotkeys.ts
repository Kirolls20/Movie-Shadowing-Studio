import { useEffect, useRef } from "react";

export interface PlayerHotkeys {
  enabled: boolean;
  fullscreen: boolean;
  togglePlay: () => void;
  seekBy: (deltaMs: number) => void;
  adjustVolume: (delta: number) => void;
  toggleSubtitles: () => void;
  toggleFullscreen: () => void;
  exitFullscreen: () => void;
}

/** Keyboard shortcuts for the player page: Space/K, arrows, C, F, Escape. */
export function usePlayerHotkeys(actions: PlayerHotkeys) {
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  useEffect(() => {
    if (!actions.enabled) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase() ?? "";
      if (
        tag === "input" ||
        tag === "select" ||
        tag === "textarea" ||
        target?.isContentEditable ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey
      ) {
        return;
      }
      const current = actionsRef.current;
      switch (event.key) {
        case " ":
        case "k":
        case "K":
          if (tag === "button") return;
          event.preventDefault();
          current.togglePlay();
          break;
        case "ArrowLeft":
          event.preventDefault();
          current.seekBy(-5000);
          break;
        case "ArrowRight":
          event.preventDefault();
          current.seekBy(5000);
          break;
        case "ArrowUp":
          event.preventDefault();
          current.adjustVolume(5);
          break;
        case "ArrowDown":
          event.preventDefault();
          current.adjustVolume(-5);
          break;
        case "c":
        case "C":
          current.toggleSubtitles();
          break;
        case "f":
        case "F":
          current.toggleFullscreen();
          break;
        case "Escape":
          if (current.fullscreen) {
            event.preventDefault();
            current.exitFullscreen();
          }
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [actions.enabled]);
}
