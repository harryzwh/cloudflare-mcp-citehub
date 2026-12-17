import { describe, expect, it } from "vitest";
import {
  escapeLatexText,
  firstAuthorMatches,
  normalizeAuthorName,
  normalizeTitleForMatch,
  protectAcronyms,
  tokenSimilarity,
} from "../../src/domain/text";

describe("protectAcronyms", () => {
  it("braces irregular tokens and leaves plain capitalized words alone", () => {
    expect(protectAcronyms("MIMO 6G IoT mmWave GHz QEdgeChainDB")).toBe(
      "{MIMO} {6G} {IoT} {mmWave} {GHz} {QEdgeChainDB}",
    );
    expect(protectAcronyms("Attention Is All You Need")).toBe("Attention Is All You Need");
    expect(protectAcronyms("A Survey of Transformer Models")).toBe("A Survey of Transformer Models");
  });

  it("is idempotent and leaves already braced tokens untouched", () => {
    const once = protectAcronyms("Learning {MIMO} with {6G} and IoT");
    expect(once).toBe("Learning {MIMO} with {6G} and {IoT}");
    expect(protectAcronyms(once)).toBe(once);
  });
});

describe("escapeLatexText", () => {
  it("escapes LaTeX special characters without double escaping", () => {
    expect(escapeLatexText("A & B 50% #1 x_y")).toBe("A \\& B 50\\% \\#1 x\\_y");
    expect(escapeLatexText("Already \\& escaped and 100\\%")).toBe("Already \\& escaped and 100\\%");
  });

  it("escapes before acronym protection so generated braces survive", () => {
    const escaped = escapeLatexText("R&D at 6G");
    expect(protectAcronyms(escaped)).toBe("R\\&D at {6G}");
  });
});

describe("title normalization and similarity", () => {
  it("strips LaTeX, HTML, punctuation, case, and diacritics", () => {
    expect(normalizeTitleForMatch("<i>Deep</i> Learning: A \\emph{Survey} of Café Models!")).toBe(
      "deep learning a survey of cafe models",
    );
  });

  it("computes token-sequence similarity", () => {
    expect(tokenSimilarity("Attention Is All You Need", "attention is all you need")).toBe(1);
    expect(tokenSimilarity("one two three four five six seven eight nine ten", "one two three four five six seven eight nine eleven")).toBeCloseTo(0.9, 5);
    expect(tokenSimilarity("Deep Learning", "Mastering the Game of Go")).toBeLessThan(0.5);
    expect(tokenSimilarity("", "")).toBe(0);
  });
});

describe("author normalization", () => {
  it("normalizes family names and given initials", () => {
    expect(normalizeAuthorName({ family: "LeCun", given: "Yann" })).toEqual({
      family: "lecun",
      initial: "y",
    });
    expect(normalizeAuthorName({ family: "Müller", given: "Jörg" })).toEqual({
      family: "muller",
      initial: "j",
    });
    expect(normalizeAuthorName({ family: "van der Waals", given: undefined })).toEqual({
      family: "vanderwaals",
      initial: "",
    });
  });

  it("matches first authors when family names agree and initials are compatible", () => {
    expect(firstAuthorMatches([{ family: "Vaswani", given: "Ashish" }], [{ family: "Vaswani", given: "A." }])).toBe(true);
    expect(firstAuthorMatches([{ family: "Vaswani", given: "Ashish" }], [{ family: "Vaswani", given: "Noam" }])).toBe(false);
    expect(firstAuthorMatches([{ family: "Vaswani" }], [{ family: "Vaswani", given: "Ashish" }])).toBe(true);
    expect(firstAuthorMatches([], [{ family: "Vaswani", given: "Ashish" }])).toBe(false);
  });
});
