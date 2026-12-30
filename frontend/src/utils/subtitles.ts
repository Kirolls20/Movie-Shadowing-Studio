import type { SubtitleTrack } from "../types";

/** ISO 639-1 language names shown in the subtitle track picker. */
export const LANGUAGE_NAMES: Record<string, string> = {
  af: "Afrikaans",
  ar: "Arabic",
  bg: "Bulgarian",
  bn: "Bengali",
  ca: "Catalan",
  cs: "Czech",
  da: "Danish",
  de: "German",
  el: "Greek",
  en: "English",
  es: "Spanish",
  et: "Estonian",
  fa: "Persian",
  fi: "Finnish",
  fr: "French",
  he: "Hebrew",
  hi: "Hindi",
  hr: "Croatian",
  hu: "Hungarian",
  id: "Indonesian",
  is: "Icelandic",
  it: "Italian",
  ja: "Japanese",
  ko: "Korean",
  lt: "Lithuanian",
  lv: "Latvian",
  ms: "Malay",
  nb: "Norwegian Bokmål",
  nl: "Dutch",
  no: "Norwegian",
  pl: "Polish",
  pt: "Portuguese",
  ro: "Romanian",
  ru: "Russian",
  sk: "Slovak",
  sl: "Slovenian",
  sq: "Albanian",
  sr: "Serbian",
  sv: "Swedish",
  sw: "Swahili",
  ta: "Tamil",
  te: "Telugu",
  th: "Thai",
  tl: "Tagalog",
  tr: "Turkish",
  uk: "Ukrainian",
  ur: "Urdu",
  vi: "Vietnamese",
  zh: "Chinese",
};

/** ISO 639-2 codes found in movie metadata mapped to ISO 639-1. */
const LANGUAGE_ALIASES: Record<string, string> = {
  alb: "sq", ara: "ar", arm: "hy", baq: "eu", bul: "bg", cat: "ca", chi: "zh", cze: "cs",
  dan: "da", deu: "de", dut: "nl", ell: "el", eng: "en", est: "et", fas: "fa", fil: "tl",
  fin: "fi", fra: "fr", fre: "fr", geo: "ka", ger: "de", gre: "el", heb: "he", hin: "hi",
  hrv: "hr", hun: "hu", ice: "is", ind: "id", isl: "is", ita: "it", iw: "he", jpn: "ja",
  kat: "ka", kor: "ko", lav: "lv", lit: "lt", mac: "mk", may: "ms", mkd: "mk", msa: "ms",
  nld: "nl", nob: "nb", nor: "no", per: "fa", pol: "pl", por: "pt", ron: "ro", rum: "ro",
  rus: "ru", slk: "sk", slo: "sk", slv: "sl", spa: "es", sqi: "sq", srp: "sr", swe: "sv",
  tam: "ta", tel: "te", tgl: "tl", tha: "th", tur: "tr", ukr: "uk", urd: "ur", vie: "vi",
  wel: "cy", zho: "zh",
};

/**
 * Normalizes a language tag (`eng`, `en-US`, `EN`) to a lower-case primary
 * code such as `en`. Returns null for empty or undetermined tags.
 */
export function languageCode(tag: string | null | undefined): string | null {
  if (!tag) {
    return null;
  }
  const primary = tag.trim().toLowerCase().replace(/_/g, "-").split("-")[0];
  if (!primary || primary === "und" || primary === "unknown") {
    return null;
  }
  return LANGUAGE_ALIASES[primary] ?? primary;
}

/** Human-readable language name for a track tag, or the upper-case code. */
export function languageName(tag: string | null | undefined): string | null {
  const code = languageCode(tag);
  if (!code) {
    return null;
  }
  return LANGUAGE_NAMES[code] ?? code.toUpperCase();
}

/** True when the path has an .srt extension. */
export function isSrtFile(path: string): boolean {
  return path.trim().toLowerCase().endsWith(".srt");
}

/** File name from a full path. */
export function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/** Removes SRT/ASS formatting tags and override blocks for panel display. */
export function plainSubtitleText(text: string): string {
  return text
    .replace(/<[^>]+>/g, "")
    .replace(/\{\\[^}]*\}/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

/** False for sound descriptions such as "[DOOR CREAKS]", "♪ ♪" or a name alone ("COBB:"). */
export function hasSpokenText(text: string): boolean {
  const spoken = plainSubtitleText(text).replace(/\[[^\]]*\]|\([^)]*\)|♪[^♪]*♪/g, "")
    .replace(/^[\p{Lu}\d .'-]+:\s*$/gmu, "");
  return /[\p{L}\p{N}]/u.test(spoken);
}

/** Start time shown in the subtitle panel: m:ss.d (tenths of a second). */
export function formatSegmentTime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) {
    return "0:00.0";
  }
  const totalTenths = Math.floor(ms / 100);
  const tenths = totalTenths % 10;
  const totalSeconds = Math.floor(totalTenths / 10);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);
  const base =
    hours > 0
      ? `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
      : `${minutes}:${String(seconds).padStart(2, "0")}`;
  return `${base}.${tenths}`;
}

/** Offset text in seconds: "+0.25 s", "-0.50 s", "0.00 s". */
export function formatOffsetSeconds(offsetMs: number): string {
  if (!Number.isFinite(offsetMs) || offsetMs === 0) {
    return "0.00 s";
  }
  const seconds = offsetMs / 1000;
  return `${seconds > 0 ? "+" : "-"}${Math.abs(seconds).toFixed(2)} s`;
}

/** Converts "#rgb" / "#rrggbb" to rgba(). Falls back to the accent color. */
export function withAlpha(hex: string, alpha: number): string {
  const raw = hex.trim().replace(/^#/, "");
  let r = 0x6a;
  let g = 0xa4;
  let b = 0xff;
  if (/^[0-9a-fA-F]{6}$/.test(raw)) {
    r = parseInt(raw.slice(0, 2), 16);
    g = parseInt(raw.slice(2, 4), 16);
    b = parseInt(raw.slice(4, 6), 16);
  } else if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    r = parseInt(raw[0] + raw[0], 16);
    g = parseInt(raw[1] + raw[1], 16);
    b = parseInt(raw[2] + raw[2], 16);
  }
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** Label for a subtitle track in the player's track picker. */
export function trackDisplayName(track: SubtitleTrack): string {
  const language = languageName(track.lang);
  const forced = track.forced ? " (forced)" : "";
  if (track.external) {
    const file = track.fileName ?? "External file";
    return language ? `${language}${forced} · ${file}` : file;
  }
  const name = language ?? track.title ?? `Track ${track.id}`;
  const titleExtra =
    language && track.title && track.title.toLowerCase() !== language.toLowerCase()
      ? ` · ${track.title}`
      : "";
  return `${name}${forced}${titleExtra} · Embedded`;
}
