import { hasSpokenText } from "./subtitles";
import { describe, expect, it } from "vitest";
import type { SubtitleTrack } from "../types";
import { languageCode, languageName, trackDisplayName } from "./subtitles";

function track(patch: Partial<SubtitleTrack>): SubtitleTrack {
  return {
    id: 1,
    title: null,
    lang: null,
    external: false,
    forced: false,
    default: false,
    selected: false,
    fileName: null,
    externalFilename: null,
    codec: null,
    ...patch,
  };
}

describe("subtitle language helpers", () => {
  it("normalizes ISO 639-1 and ISO 639-2 tags", () => {
    expect(languageCode("en")).toBe("en");
    expect(languageCode("ENG")).toBe("en");
    expect(languageCode("en-US")).toBe("en");
    expect(languageCode("por")).toBe("pt");
    expect(languageCode("und")).toBeNull();
    expect(languageCode("")).toBeNull();
    expect(languageCode(null)).toBeNull();
  });

  it("returns readable language names", () => {
    expect(languageName("eng")).toBe("English");
    expect(languageName("ara")).toBe("Arabic");
    expect(languageName("es-MX")).toBe("Spanish");
    expect(languageName("xyz")).toBe("XYZ");
    expect(languageName(null)).toBeNull();
  });
});

describe("trackDisplayName", () => {
  it("labels embedded tracks", () => {
    expect(trackDisplayName(track({ lang: "eng" }))).toBe("English · Embedded");
    expect(trackDisplayName(track({ lang: "eng", title: "English [SDH]" }))).toBe(
      "English · English [SDH] · Embedded",
    );
    expect(trackDisplayName(track({ lang: "eng", title: "English" }))).toBe("English · Embedded");
    expect(trackDisplayName(track({ lang: "ara", forced: true }))).toBe("Arabic (forced) · Embedded");
  });

  it("falls back to the title or track id when the language is unknown", () => {
    expect(trackDisplayName(track({ id: 4, title: "Commentary" }))).toBe("Commentary · Embedded");
    expect(trackDisplayName(track({ id: 7 }))).toBe("Track 7 · Embedded");
  });

  it("labels external subtitle files", () => {
    expect(
      trackDisplayName(track({ external: true, lang: "en", fileName: "Dune.2021.en.srt" })),
    ).toBe("English · Dune.2021.en.srt");
    expect(trackDisplayName(track({ external: true, fileName: "My Subs.ass" }))).toBe(
      "My Subs.ass",
    );
  });
});

describe("hasSpokenText", () => {
  it("leaves out sound descriptions but keeps speech in any language", () => {
    for (const text of ["[DOOR CREAKS]", "(sighs)", "♪ ♪", "♪ La la ♪", "...", "ATTENDANT [IN JAPANESE]:"]) {
      expect(hasSpokenText(text), text).toBe(false);
    }
    for (const text of ["COBB: Go.", "[SIGHS] Fine.", "<i>Yes</i>", "مرحبا", "1999", "NO!", "He said:"]) {
      expect(hasSpokenText(text), text).toBe(true);
    }
  });
});
