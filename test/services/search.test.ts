import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { asD1, SqliteD1 } from "../helpers/sqlite-d1";
import { fakeSources } from "../helpers/fake-sources";
import { searchPapers } from "../../src/services/search";
import { listPapers, savePaper, updateAbstract } from "../../src/db/repository";
import type { PaperMetadata } from "../../src/domain/types";

const openAlexA: PaperMetadata = {
  title: "Attention Is All You Need",
  authors: [{ given: "Ashish", family: "Vaswani" }, { given: "Noam", family: "Shazeer" }],
  year: 2017,
  entryType: "inproceedings",
  booktitle: "Neural Information Processing Systems",
  pages: "5998-6008",
  arxivId: "2401.00001",
  source: "openalex",
  isPreprint: false,
  oaPdfUrl: "https://arxiv.org/pdf/2401.00001",
};

const openAlexB: PaperMetadata = {
  title: "Graph Neural Networks: A Review",
  authors: [{ given: "Jane", family: "Doe" }],
  year: 2024,
  entryType: "article",
  journal: "Graph Journal",
  doi: "10.1000/b",
  source: "openalex",
  isPreprint: false,
  abstract: "A review of graph neural networks.",
};

const arxivA: PaperMetadata = {
  title: "Attention Is All You Need",
  authors: [{ given: "Ashish", family: "Vaswani" }, { given: "Noam", family: "Shazeer" }],
  year: 2017,
  entryType: "misc",
  arxivId: "2401.00001",
  primaryClass: "cs.CL",
  source: "arxiv",
  isPreprint: true,
  oaPdfUrl: "https://arxiv.org/pdf/2401.00001",
};

const arxivC: PaperMetadata = {
  title: "A New Conference Paper",
  authors: [{ given: "Alex", family: "Smith" }],
  year: 2024,
  entryType: "misc",
  arxivId: "2401.00002",
  primaryClass: "cs.LG",
  abstract: "Preprint abstract for C.",
  source: "arxiv",
  isPreprint: true,
};

const publishedC: PaperMetadata = {
  title: "A New Conference Paper",
  authors: [{ given: "Alex", family: "Smith" }],
  year: 2024,
  entryType: "inproceedings",
  booktitle: "Proceedings of NeurIPS",
  pages: "1-12",
  doi: "10.1000/c",
  arxivId: "2401.00002",
  source: "openalex",
  isPreprint: false,
};

const arxivD: PaperMetadata = {
  title: "Older Preprint",
  authors: [{ given: "Ola", family: "Old" }],
  year: 2020,
  entryType: "misc",
  arxivId: "2401.00003",
  source: "arxiv",
  isPreprint: true,
};

const threeGppRecord: PaperMetadata = {
  title: "Integrated Sensing and Communication; Stage 1 (Release 19)",
  authors: [{ family: "3GPP", corporate: true }],
  year: 2024,
  month: 3,
  entryType: "techreport",
  institution: "3rd Generation Partnership Project",
  number: "22.137",
  url: "https://www.3gpp.org/dynareport/22.137.htm",
  threeGpp: { type: "TS", number: "22.137", version: "19.1.0", release: 19 },
  source: "3gpp",
  isPreprint: false,
};

describe("searchPapers", () => {
  let sqlite: SqliteD1;
  let db: D1Database;

  beforeEach(() => {
    sqlite = new SqliteD1();
    sqlite.applyMigrations();
    db = asD1(sqlite);
  });

  afterEach(() => sqlite.close());

  it("merges both sources, checks arXiv results for published versions, and persists unique papers", async () => {
    const offeredDois: string[] = [];
    const sources = fakeSources({
      searchOpenAlex: async () => ({ records: [openAlexA, openAlexB], total: 2 }),
      searchArxiv: async () => ({ records: [arxivA, arxivC, arxivD], total: 3 }),
      batchSemanticScholarByArxivIds: async () =>
        new Map([
          ["2401.00002", { isFormalVenue: true, doi: "10.1000/c", arxivId: "2401.00002", venue: "Proceedings of NeurIPS", year: 2024 }],
        ]),
      batchOpenAlexByDois: async (dois) => {
        offeredDois.push(...dois);
        return new Map([["10.1000/c", publishedC]]);
      },
    });

    const output = await searchPapers({ query: "deep learning" }, { db, sources });
    expect(offeredDois).toEqual(["10.1000/c"]);
    expect(output.warnings ?? []).toEqual([]);
    expect(output.results).toHaveLength(4);

    const resultC = output.results.find((item) => item.id === "10.1000/c")!;
    expect(resultC).toBeDefined();
    expect(resultC.bibtex).toContain("@inproceedings{");
    expect(resultC.bibtex).toContain("booktitle = {Proceedings of NeurIPS}");
    expect(resultC.bibtex).toContain("pages = {1--12}");
    expect(resultC.bibtex).toContain("doi = {10.1000/c}");
    expect(resultC.bibtex).toContain("author = {Smith, Alex}");
    expect(resultC.identifiers.arxivId).toBe("2401.00002");
    expect(resultC.abstract).toBe("Preprint abstract for C.");
    expect(resultC.uris.abs).toBe("paper://10.1000/c/abs");
    expect(resultC.uris.fulltext).toBe("paper://10.1000/c/fulltext");
    expect(resultC.uris.bibtex).toBe("paper://10.1000/c/bibtex");
    expect(resultC.uris.pdf).toBe("paper://10.1000/c/pdf");

    const resultA = output.results.find((item) => item.id === "2401.00001") ?? output.results.find((item) => item.identifiers.arxivId === "2401.00001");
    expect(resultA).toBeDefined();
    expect(output.results.filter((item) => item.identifiers.arxivId === "2401.00001")).toHaveLength(1);
    expect(resultA!.bibtex).toContain("booktitle = {Neural Information Processing Systems}");

    const rows = await listPapers(db, 10, 0);
    expect(rows).toHaveLength(4);
    expect(Object.keys(rows[0]!).sort()).toEqual(["abstract", "bibtex"]);
  });

  it("returns partial results with a warning when one source fails", async () => {
    const sources = fakeSources({
      searchOpenAlex: async () => ({ records: [openAlexB], total: 1 }),
      searchArxiv: async () => {
        throw new Error("arXiv API unavailable");
      },
    });
    const output = await searchPapers({ query: "graphs" }, { db, sources });
    expect(output.results).toHaveLength(1);
    expect(output.results[0]!.id).toBe("10.1000/b");
    expect(output.warnings?.join(" ")).toMatch(/arXiv/i);
  });

  it("sorts by date newest first", async () => {
    const sources = fakeSources({
      searchOpenAlex: async () => ({ records: [openAlexB] }),
      searchArxiv: async () => ({ records: [arxivA, arxivC, arxivD] }),
      batchSemanticScholarByArxivIds: async () => new Map(),
    });
    const output = await searchPapers({ query: "anything", sort: "date", sources: ["openalex", "arxiv"] }, { db, sources });
    expect(output.results.map((item) => item.year)).toEqual([2024, 2024, 2020, 2017]);
  });

  it("supports pagination with limit and offset", async () => {
    const sources = fakeSources({
      searchOpenAlex: async () => ({ records: [openAlexB] }),
      searchArxiv: async () => ({ records: [arxivA, arxivC, arxivD] }),
      batchSemanticScholarByArxivIds: async () => new Map(),
    });
    const output = await searchPapers({ query: "anything", sort: "date", limit: 2, offset: 1 }, { db, sources });
    expect(output.results).toHaveLength(2);
    expect(output.results.map((item) => item.year)).toEqual([2024, 2020]);
  });

  it("rejects empty criteria and invalid IDs", async () => {
    const sources = fakeSources();
    await expect(searchPapers({}, { db, sources })).rejects.toThrow(/at least one/i);
    await expect(searchPapers({ id: "not-an-id" }, { db, sources })).rejects.toThrow(/DOI or arXiv/i);
  });

  it("looks up an exact 3GPP specification reference via the 3GPP source only", async () => {
    const queries: unknown[] = [];
    const sources = fakeSources({
      searchOpenAlex: async () => {
        throw new Error("OpenAlex should not be queried for a 3GPP reference");
      },
      searchArxiv: async () => {
        throw new Error("arXiv should not be queried for a 3GPP reference");
      },
      lookupThreeGpp: async (query) => {
        queries.push(query);
        return [threeGppRecord];
      },
    });
    const output = await searchPapers({ id: "TS 22.137 V19.1.0" }, { db, sources });
    expect(queries).toEqual([{ specNumber: "22.137", version: "19.1.0", type: "TS" }]);
    expect(output.warnings).toBeUndefined();
    expect(output.results).toHaveLength(1);
    const result = output.results[0]!;
    expect(result.id).toBe("3gpp:22.137@19.1.0");
    expect(result.citationKey).toBe("3gpp22137v19_1_0");
    expect(result.title).toBe("Integrated Sensing and Communication; Stage 1 (Release 19)");
    expect(result.authors).toEqual([{ family: "3GPP", corporate: true }]);
    expect(result.year).toBe(2024);
    expect(result.venue).toBe("3rd Generation Partnership Project");
    expect(result.abstract).toBe("");
    expect(result.bibtex).toContain("@techreport{3gpp22137v19_1_0,");
    expect(result.bibtex).toContain("month = mar");
    expect(result.bibtex).toContain("author = {{3GPP}}");
    expect(result.bibtex).toContain("type = {TS}");
    expect(result.bibtex).toContain("number = {22.137}");
    expect(result.bibtex).toContain("revision = {19.1.0}");
    expect(result.bibtex).toContain("url = {https://www.3gpp.org/dynareport/22.137.htm}");
    expect(result.identifiers.threeGpp).toEqual({ type: "TS", number: "22.137", revision: "19.1.0", release: 19 });
    expect(result.uris.abs).toBe("paper://3gpp:22.137@19.1.0/abs");
    expect(result.uris.pdf).toBe("paper://3gpp:22.137@19.1.0/pdf");
    const rows = await listPapers(db, 10, 0);
    expect(rows[0]!.abstract).toBe("");
  });

  it("keeps 3GPP search abstract empty even when a scope is already cached in D1", async () => {
    const saved = await savePaper(db, threeGppRecord);
    await updateAbstract(db, saved.canonicalKey, "Cached scope text.");
    const sources = fakeSources({ lookupThreeGpp: async () => [threeGppRecord] });
    const output = await searchPapers({ id: "TS 22.137 V19.1.0" }, { db, sources });
    expect(output.results[0]!.abstract).toBe("");
    const rows = await listPapers(db, 10, 0);
    expect(rows[0]!.abstract).toBe("Cached scope text.");
  });

  it("returns no 3GPP results and a warning for unsupported free-text 3GPP search", async () => {
    const sources = fakeSources();
    const output = await searchPapers({ query: "sensing", sources: ["3gpp"] }, { db, sources });
    expect(output.results).toEqual([]);
    expect(output.warnings?.join(" ")).toMatch(/exact specification/i);
  });

  it("returns a warning when the 3GPP lookup fails", async () => {
    const sources = fakeSources({
      lookupThreeGpp: async () => {
        throw new Error("3GPP archive unavailable");
      },
    });
    const output = await searchPapers({ id: "TR 22.837 V19.4.0" }, { db, sources });
    expect(output.results).toEqual([]);
    expect(output.warnings?.join(" ")).toMatch(/3GPP/i);
  });

  it("enforces the year range on final records, including enriched published versions", async () => {
    const arxivInRange: PaperMetadata = {
      title: "In Range Preprint",
      authors: [{ given: "Rita", family: "Range" }],
      year: 2023,
      entryType: "misc",
      arxivId: "2401.00004",
      source: "arxiv",
      isPreprint: true,
    };
    const sources = fakeSources({
      searchOpenAlex: async () => ({ records: [] }),
      searchArxiv: async () => ({ records: [arxivC, arxivD, arxivInRange] }),
      batchSemanticScholarByArxivIds: async () =>
        new Map([
          ["2401.00002", { isFormalVenue: true, doi: "10.1000/c", arxivId: "2401.00002", venue: "Proceedings of NeurIPS", year: 2025 }],
        ]),
      batchOpenAlexByDois: async () => new Map([["10.1000/c", { ...publishedC, year: 2025 }]]),
    });
    const output = await searchPapers({ query: "range", year_from: 2021, year_to: 2024 }, { db, sources });
    expect(output.results.map((item) => item.id)).toEqual(["2401.00004"]);
    const rows = await listPapers(db, 10, 0);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.bibtex).toContain("2401.00004");
  });
});
