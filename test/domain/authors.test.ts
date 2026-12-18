import { describe, expect, it } from "vitest";
import { formatAuthors, parseBibtexAuthors, splitDisplayName } from "../../src/domain/authors";

describe("BibTeX author parsing", () => {
  it("parses comma-separated and natural-order names", () => {
    expect(parseBibtexAuthors("Vaswani, Ashish and Shazeer, Noam")).toEqual([
      { family: "Vaswani", given: "Ashish" },
      { family: "Shazeer", given: "Noam" },
    ]);
    expect(parseBibtexAuthors("Ashish Vaswani and Noam Shazeer")).toEqual([
      { family: "Vaswani", given: "Ashish" },
      { family: "Shazeer", given: "Noam" },
    ]);
  });

  it("keeps braced names intact and expands others", () => {
    expect(parseBibtexAuthors("{World Health Organization} and LeCun, Yann")).toEqual([
      { family: "World Health Organization", corporate: true },
      { family: "LeCun", given: "Yann" },
    ]);
    expect(parseBibtexAuthors("others")).toEqual([]);
  });
});

describe("author formatting", () => {
  it("formats Last, First and Last, First with all authors", () => {
    expect(
      formatAuthors([
        { family: "Vaswani", given: "Ashish" },
        { family: "Shazeer", given: "Noam" },
        { family: "LeCun", given: "Yann" },
      ]),
    ).toBe("Vaswani, Ashish and Shazeer, Noam and LeCun, Yann");
    expect(formatAuthors([{ family: "World Health Organization" }])).toBe("World Health Organization");
    expect(formatAuthors([{ family: "3GPP", corporate: true }])).toBe("{3GPP}");
  });

  it("never emits et al.", () => {
    const text = formatAuthors([
      { family: "A", given: "One" },
      { family: "B", given: "Two" },
      { family: "C", given: "Three" },
    ]);
    expect(text).not.toMatch(/et al/i);
    expect(text.split(" and ")).toHaveLength(3);
  });

  it("splits display names into given and family", () => {
    expect(splitDisplayName("Ashish Vaswani")).toEqual({ given: "Ashish", family: "Vaswani" });
    expect(splitDisplayName("Yann LeCun")).toEqual({ given: "Yann", family: "LeCun" });
    expect(splitDisplayName("Plato")).toEqual({ family: "Plato" });
  });
});
