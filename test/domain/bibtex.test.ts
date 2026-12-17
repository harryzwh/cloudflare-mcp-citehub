import { describe, expect, it } from "vitest";
import { buildBibtex, normalizePages, parseBibtex, parseBibtexEntries } from "../../src/domain/bibtex";
import type { PaperMetadata } from "../../src/domain/types";

const base: PaperMetadata = {
  title: "Learning 6G MIMO Systems & Beyond",
  authors: [
    { family: "Vaswani", given: "Ashish" },
    { family: "LeCun", given: "Yann" },
  ],
  year: 2024,
  entryType: "article",
  journal: "IEEE Transactions on Wireless Communications",
  volume: "23",
  number: "4",
  pages: "100-110",
  publisher: "IEEE",
  doi: "10.1109/TWC.2024.000001",
  issn: "1536-1276",
  abstract: "Should never appear in BibTeX.",
  source: "openalex",
  isPreprint: false,
};

describe("buildBibtex", () => {
  it("builds an @article with escaped title, protected acronyms, Last, First authors, and no abstract", () => {
    const entry = buildBibtex(base, "vaswani2024learning6g");
    expect(entry).toBe(
      [
        "@article{vaswani2024learning6g,",
        "  author = {Vaswani, Ashish and LeCun, Yann},",
        "  title = {Learning {6G} {MIMO} Systems \\& Beyond},",
        "  journal = {IEEE Transactions on Wireless Communications},",
        "  year = {2024},",
        "  volume = {23},",
        "  number = {4},",
        "  pages = {100--110},",
        "  publisher = {IEEE},",
        "  doi = {10.1109/TWC.2024.000001},",
        "  issn = {1536-1276},",
        "  url = {https://doi.org/10.1109/TWC.2024.000001}",
        "}",
      ].join("\n"),
    );
    expect(entry).not.toContain("abstract");
    expect(entry).not.toMatch(/et al/i);
  });

  it("uses @inproceedings with booktitle for conference papers", () => {
    const entry = buildBibtex(
      {
        ...base,
        entryType: "inproceedings",
        journal: undefined,
        booktitle: "Proceedings of NeurIPS",
        issn: "1049-5258",
        pages: "5998–6008",
      },
      "vaswani2017attentionneed",
    );
    expect(entry).toContain("@inproceedings{vaswani2017attentionneed,");
    expect(entry).toContain("  booktitle = {Proceedings of NeurIPS},");
    expect(entry).toContain("  pages = {5998--6008},");
    expect(entry).not.toContain("journal =");
    expect(entry).not.toContain("issn =");
    expect(entry).not.toContain("volume =");
    expect(entry).not.toContain("number =");
  });

  it("builds an arXiv @misc entry with eprint fields and no formal DOI", () => {
    const entry = buildBibtex(
      {
        title: "Attention Is All You Need",
        authors: [{ family: "Vaswani", given: "Ashish" }],
        year: 2017,
        entryType: "misc",
        arxivId: "1706.03762",
        primaryClass: "cs.CL",
        source: "arxiv",
        isPreprint: true,
      },
      "vaswani2017attentionneed",
    );
    expect(entry).toBe(
      [
        "@misc{vaswani2017attentionneed,",
        "  author = {Vaswani, Ashish},",
        "  title = {Attention Is All You Need},",
        "  year = {2017},",
        "  eprint = {1706.03762},",
        "  archivePrefix = {arXiv},",
        "  primaryClass = {cs.CL},",
        "  url = {https://arxiv.org/abs/1706.03762}",
        "}",
      ].join("\n"),
    );
  });

  it("keeps unicode text and does not escape url/doi/eprint", () => {
    const entry = buildBibtex(
      {
        ...base,
        title: "Café_50% & $x$",
        authors: [{ family: "Müller", given: "Jörg" }],
        doi: "10.1000/a_b",
        url: "https://example.com/a_b?x=1&y=2",
        journal: "Journal #1",
      },
      "muller2024cafe",
    );
    expect(entry).toContain("author = {Müller, Jörg}");
    expect(entry).toContain("title = {Café\\_50\\% \\& $x$}");
    expect(entry).toContain("journal = {Journal \\#1}");
    expect(entry).toContain("doi = {10.1000/a_b}");
    expect(entry).toContain("url = {https://example.com/a_b?x=1&y=2}");
  });
});

describe("normalizePages", () => {
  it("normalizes hyphens and en dashes to double hyphen", () => {
    expect(normalizePages("100-110")).toBe("100--110");
    expect(normalizePages("100–110")).toBe("100--110");
    expect(normalizePages("100 - 110")).toBe("100--110");
    expect(normalizePages("e12345")).toBe("e12345");
    expect(normalizePages("100--110")).toBe("100--110");
  });
});

describe("parseBibtex", () => {
  it("parses a single entry with braces, quotes, nested braces, and commas", () => {
    const [entry] = parseBibtex(`@article{smith2024deep,
      title = {Deep {Learning}: A "Survey", Part 1},
      author = "Smith, Jane and Doe, John",
      year = 2024,
      note = {nested {braces} work}
    }`);
    expect(entry.entryType).toBe("article");
    expect(entry.citationKey).toBe("smith2024deep");
    expect(entry.fields.title).toBe(`Deep {Learning}: A "Survey", Part 1`);
    expect(entry.fields.author).toBe("Smith, Jane and Doe, John");
    expect(entry.fields.year).toBe("2024");
    expect(entry.fields.note).toBe("nested {braces} work");
  });

  it("parses multiple entries and skips comments", () => {
    const entries = parseBibtexEntries(`
      @comment{ignore me}
      @article{a, title={One}, year={2020}}
      @inproceedings(b, title="Two", year={2021})
    `);
    expect(entries.map((e) => [e.entryType, e.citationKey])).toEqual([
      ["article", "a"],
      ["inproceedings", "b"],
    ]);
  });

  it("throws on malformed input", () => {
    expect(() => parseBibtex("@article{broken, title = {unclosed")).toThrow(/BibTeX/i);
    expect(() => parseBibtex("not bibtex at all")).toThrow(/BibTeX/i);
  });
});
