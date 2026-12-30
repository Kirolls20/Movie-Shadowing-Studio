import type { VocabularyEntry } from "../types";

export interface Token {
  text: string;
  isWord: boolean;
}

const WORD = /[\p{L}\p{M}\p{N}]+(?:['’-][\p{L}\p{M}\p{N}]+)*/gu;

/** Splits a line into words and everything between them. */
export function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let end = 0;
  for (const match of text.matchAll(WORD)) {
    if (match.index > end) tokens.push({ text: text.slice(end, match.index), isWord: false });
    tokens.push({ text: match[0], isWord: true });
    end = match.index + match[0].length;
  }
  if (end < text.length) tokens.push({ text: text.slice(end), isWord: false });
  return tokens;
}

/** Comparable form: capitals, punctuation and quote style do not matter. */
export function normalizeText(text: string): string {
  return (text.toLowerCase().match(WORD) ?? []).join(" ").replace(/’/g, "'");
}

export interface TokenRange {
  from: number;
  to: number;
}

export function rangeText(tokens: Token[], range: TokenRange): string {
  return tokens
    .slice(range.from, range.to + 1)
    .map((token) => token.text)
    .join("")
    .replace(/\s+/g, " ");
}

/**
 * Clicking a word selects it; another word extends the selection to a phrase;
 * a word that is already selected starts again from that word, and clicking a
 * single selected word clears the selection.
 */
export function nextRange(range: TokenRange | null, index: number): TokenRange | null {
  if (!range) return { from: index, to: index };
  if (index < range.from) return { from: index, to: range.to };
  if (index > range.to) return { from: range.from, to: index };
  return range.from === range.to ? null : { from: index, to: index };
}

/** Where `phrase` occurs in a line, as a token range. */
export function findPhrase(tokens: Token[], phrase: string): TokenRange | null {
  const wanted = normalizeText(phrase).split(" ");
  if (!wanted[0]) return null;
  const words = tokens.flatMap((token, index) =>
    token.isWord ? [{ index, key: normalizeText(token.text) }] : [],
  );
  for (let start = 0; start + wanted.length <= words.length; start += 1) {
    if (wanted.every((key, offset) => words[start + offset].key === key)) {
      return { from: words[start].index, to: words[start + wanted.length - 1].index };
    }
  }
  return null;
}

/** Hides a phrase but keeps the first letter of each word as a hint. */
export function maskPhrase(phrase: string): string {
  return phrase.replace(WORD, (word) => {
    const [first, ...rest] = [...word];
    return first + "_".repeat(Math.max(1, rest.length));
  });
}

/** Level from which a word counts as learned (reviewed at least a month apart). */
export const LEARNED_LEVEL = 5;

export function vocabularyStats(entries: VocabularyEntry[]) {
  return {
    due: entries.filter((entry) => entry.due).length,
    saved: entries.length,
    learned: entries.filter((entry) => entry.level >= LEARNED_LEVEL).length,
  };
}

export function daysLabel(days: number): string {
  if (days < 30) return days === 1 ? "1 day" : `${days} days`;
  const months = Math.round(days / 30);
  return months === 1 ? "1 month" : `${months} months`;
}
