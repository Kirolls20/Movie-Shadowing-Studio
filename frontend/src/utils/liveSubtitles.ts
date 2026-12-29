import type { LiveSubtitleStatus } from "../types";
import { LANGUAGE_NAMES, languageName } from "./subtitles";

/** Languages the speech model understands, by name. It has one Norwegian. */
export const LIVE_LANGUAGES = Object.entries(LANGUAGE_NAMES)
  .filter(([code]) => code !== "nb")
  .map(([code, name]) => ({ code, name }))
  .sort((a, b) => a.name.localeCompare(b.name));

export function isLiveOn(live: LiveSubtitleStatus): boolean {
  return live.state === "starting" || live.state === "active";
}

export function liveStatusText(
  live: LiveSubtitleStatus,
  wantedQuality: "accurate" | "fast",
): string {
  if (live.state === "error") return live.message ?? "Live subtitles stopped.";
  if (live.state === "off") return "Text is made from the movie's own sound on this PC.";
  if (live.state === "starting") return "Listening to the movie…";
  if (live.behind) {
    return "This PC cannot keep up, so some lines may be missing. Try Fast quality or a lower speed.";
  }
  const parts = ["Live subtitles are on"];
  const language = languageName(live.language);
  if (language) parts.push(`${language} detected`);
  if (live.quality === "fast" && wantedQuality === "accurate") {
    parts.push("using Fast because memory is low");
  }
  return `${parts.join(" · ")}.`;
}
