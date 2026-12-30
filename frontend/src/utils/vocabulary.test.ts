import { describe, expect, it } from "vitest";
import { findPhrase, maskPhrase, nextRange, normalizeText, rangeText, tokenize } from "./vocabulary";

const LINE = "COBB: We’ll figure\nit out, won't we?";

describe("choosing words in a line", () => {
  const tokens = tokenize(LINE);
  const index = (word: string) => tokens.findIndex((token) => token.text === word);

  it("splits a line without losing text and keeps short forms whole", () => {
    expect(tokens.map((token) => token.text).join("")).toBe(LINE);
    expect(tokens.filter((token) => token.isWord).map((token) => token.text)).toEqual([
      "COBB", "We’ll", "figure", "it", "out", "won't", "we",
    ]);
    expect(tokenize("لا أعرف").filter((token) => token.isWord)).toHaveLength(2);
  });

  it("extends a word to a phrase in both directions and clears it", () => {
    const one = nextRange(null, index("it"));
    const right = nextRange(one, index("out"));
    const both = nextRange(right, index("figure"));
    expect(rangeText(tokens, both!)).toBe("figure it out");
    expect(nextRange(both, index("it"))).toEqual(one);
    expect(nextRange(one, index("it"))).toBeNull();
  });

  it("finds a saved phrase only as whole words", () => {
    expect(rangeText(tokens, findPhrase(tokens, "Figure it out")!)).toBe("figure it out");
    expect(findPhrase(tokens, "we'll")).not.toBeNull();
    expect(findPhrase(tokens, "fig")).toBeNull();
    expect(findPhrase(tokens, "?")).toBeNull();
  });

  it("hides the answer but accepts it in any style", () => {
    expect(maskPhrase("figure it out")).toBe("f_____ i_ o__");
    expect(maskPhrase("I")).toBe("I_");
    expect(normalizeText(" Won’t  WE! ")).toBe(normalizeText("won't we"));
  });
});
