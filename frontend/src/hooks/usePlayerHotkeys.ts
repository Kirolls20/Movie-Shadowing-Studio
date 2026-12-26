import { useEffect, useRef } from "react";

export interface PlayerHotkeys {
  enabled: boolean;
  fullscreen: boolean;
  /** Arrow-key seek step in milliseconds (default 5000). */
  seekStepMs?: number;
  togglePlay: () => void;
  seekBy: (deltaMs: number) => void;
  adjustVolume: (delta: number) => void;
  toggleMute: () => void;
  toggleSubtitles: () => void;
  toggleFullscreen: () => void;
  exitFullscreen: () => void;
}

/** Keyboard shortcuts for the player: Space/K, arrows, M, C, F, Escape. */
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
          if (tag === "button" || event.repeat) return;
          event.preventDefault();
          current.togglePlay();
          break;
        case "ArrowLeft": {
          event.preventDefault();
          const step = current.seekStepMs && current.seekStepMs > 0 ? current.seekStepMs : 5000;
          current.seekBy(-step);
          break;
        }
        case "ArrowRight": {
          event.preventDefault();
          const step = current.seekStepMs && current.seekStepMs > 0 ? current.seekStepMs : 5000;
          current.seekBy(step);
          break;
        }
        case "ArrowUp":
          event.preventDefault();
          current.adjustVolume(5);
          break;
        case "ArrowDown":
          event.preventDefault();
          current.adjustVolume(-5);
          break;
        case "m":
        case "M":
          if (event.repeat) return;
          event.preventDefault();
          current.toggleMute();
          break;
        case "c":
        case "C":
          if (event.repeat) return;
          current.toggleSubtitles();
          break;
        case "f":
        case "F":
          if (event.repeat) return;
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
