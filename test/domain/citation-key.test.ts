import { describe, expect, it } from "vitest";
import { generateCitationKey, nextAvailableCitationKey } from "../../src/domain/citation-key";

describe("generateCitationKey", () => {
  it("uses family name, year, and first two content words", () => {
    expect(
      generateCitationKey({
        authors: [{ family: "Vaswani", given: "Ashish" }],
        year: 2017,
        title: "Attention Is All You Need",
      }),
    ).toBe("vaswani2017attentionneed");
  });

  it("folds diacritics and removes LaTeX and punctuation", () => {
    expect(
      generateCitationKey({
        authors: [{ family: "Müller", given: "Jörg" }],
        year: 2024,
        title: "\\emph{Étude} des Réseaux Profonds!",
      }),
    ).toBe("muller2024etudedes");
  });

  it("uses available content words and falls back for non-Latin text", () => {
    expect(
      generateCitationKey({
        authors: [{ family: "LeCun", given: "Yann" }],
        year: 2015,
        title: "Deep Learning",
      }),
    ).toBe("lecun2015deeplearning");
    expect(
      generateCitationKey({
        authors: [{ family: "Иванов", given: "Иван" }],
        year: 2024,
        title: "Обзор глубокого обучения",
      }),
    ).toBe("anon2024paper");
    expect(
      generateCitationKey({
        authors: [{ family: "Smith", given: "Jane" }],
        title: "A Survey",
      }),
    ).toBe("smithndsurvey");
  });
});

describe("nextAvailableCitationKey", () => {
  it("returns the base key when free and appends a/b/c on collisions", () => {
    const taken = new Set(["smith2024deep"]);
    expect(nextAvailableCitationKey("smith2024deep", (key) => taken.has(key))).toBe("smith2024deepa");
    taken.add("smith2024deepa");
    taken.add("smith2024deepb");
    expect(nextAvailableCitationKey("smith2024deep", (key) => taken.has(key))).toBe("smith2024deepc");
    expect(nextAvailableCitationKey("jones2020graph", (key) => taken.has(key))).toBe("jones2020graph");
  });
});
