import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { asD1, SqliteD1 } from "../helpers/sqlite-d1";
import {
  listPapers,
  resolvePaper,
  savePaper,
  updateFulltext,
} from "../../src/db/repository";
import type { PaperMetadata } from "../../src/domain/types";

const preprint: PaperMetadata = {
  title: "Deep Learning for 6G Networks",
  authors: [
    { given: "Jane", family: "Smith" },
    { given: "John", family: "Doe" },
  ],
  year: 2024,
  entryType: "misc",
  arxivId: "2401.00001",
  primaryClass: "cs.NI",
  abstract: "Preprint abstract.",
  source: "arxiv",
  isPreprint: true,
  oaPdfUrl: "https://arxiv.org/pdf/2401.00001",
};

const published: PaperMetadata = {
  ...preprint,
  year: 2025,
  entryType: "article",
  journal: "IEEE Transactions on Wireless Communications",
  volume: "24",
  number: "1",
  pages: "10-20",
  publisher: "IEEE",
  doi: "10.1109/TWC.2025.000001",
  source: "openalex",
  isPreprint: false,
  abstract: undefined,
};

describe("paper repository", () => {
  let sqlite: SqliteD1;
  let db: D1Database;

  beforeEach(() => {
    sqlite = new SqliteD1();
    sqlite.applyMigrations();
    db = asD1(sqlite);
  });

  afterEach(() => sqlite.close());

  it("merges an arXiv preprint with its published version while preserving alias resolution", async () => {
    const savedPreprint = await savePaper(db, preprint);
    expect(savedPreprint.canonicalKey).toBe("2401.00001");
    expect(savedPreprint.citationKey).toBe("smith2024deeplearning");

    await updateFulltext(db, "2401.00001", {
      fulltext_md: "# Full text",
      fulltext_source: "pdf",
      fulltext_status: "ready",
      pdf_r2_key: "pdfs/abc.pdf",
      pdf_source_url: "https://arxiv.org/pdf/2401.00001",
      pdf_url: "/file/2401.00001",
    });

    const savedPublished = await savePaper(db, published);
    expect(savedPublished.canonicalKey).toBe("10.1109/twc.2025.000001");
    expect(savedPublished.citationKey).toBe("smith2024deeplearning");
    expect(savedPublished.bibtex).toContain("@article{smith2024deeplearning,");
    expect(savedPublished.bibtex).toContain("journal = {IEEE Transactions on Wireless Communications}");
    expect(savedPublished.bibtex).not.toContain("eprint");

    // Existing alias and identifier route to the same merged paper.
    for (const identifier of [
      "10.1109/TWC.2025.000001",
      "https://doi.org/10.1109/TWC.2025.000001",
      "2401.00001",
      "arXiv:2401.00001",
      "smith2024deeplearning",
    ]) {
      const resolved = await resolvePaper(db, identifier);
      expect(resolved.paper?.canonical_key, identifier).toBe("10.1109/twc.2025.000001");
    }

    const paper = (await resolvePaper(db, "10.1109/twc.2025.000001")).paper!;
    expect(paper.fulltext_status).toBe("ready");
    expect(paper.fulltext_md).toBe("# Full text");
    expect(paper.pdf_r2_key).toBe("pdfs/abc.pdf");
    expect(paper.abstract).toBe("Preprint abstract.");
    expect(paper.arxiv_id).toBe("2401.00001");
    expect(paper.doi).toBe("10.1109/twc.2025.000001");
  });

  it("appends a/b/c suffixes when a preferred custom citation key collides", async () => {
    const first = await savePaper(db, { ...preprint, arxivId: "2401.00001" }, { preferredCitationKey: "smith2024deep" });
    expect(first.citationKey).toBe("smith2024deep");
    expect(first.bibtex).toContain("@misc{smith2024deep,");

    const second = await savePaper(
      db,
      { ...preprint, arxivId: "2401.00002", title: "Deep Learning for 6G Networks Part Two" },
      { preferredCitationKey: "smith2024deep" },
    );
    expect(second.citationKey).toBe("smith2024deepa");
    expect(second.bibtex).toContain("@misc{smith2024deepa,");

    const third = await savePaper(
      db,
      { ...preprint, arxivId: "2401.00003", title: "Deep Learning for 6G Networks Part Three" },
      { preferredCitationKey: "smith2024deep" },
    );
    expect(third.citationKey).toBe("smith2024deepb");
  });

  it("uses a stable bibtex hash key when neither DOI nor arXiv ID exists", async () => {
    const noIds: PaperMetadata = {
      title: "A Custom Report & Notes",
      authors: [{ given: "Ada", family: "Lovelace" }],
      year: 2023,
      entryType: "misc",
      source: "crossref",
      isPreprint: false,
    };
    const first = await savePaper(db, noIds);
    expect(first.canonicalKey).toMatch(/^bibtex:[0-9a-f]{16}$/);
    expect(first.citationKey).toBe("lovelace2023customreport");
    await updateFulltext(db, first.canonicalKey, {
      fulltext_md: "kept text",
      fulltext_status: "ready",
      fulltext_source: "pdf",
    });
    const second = await savePaper(db, noIds);
    expect(second.canonicalKey).toBe(first.canonicalKey);
    expect(second.citationKey).toBe(first.citationKey);
    const row = (await resolvePaper(db, first.canonicalKey)).paper!;
    expect(row.fulltext_md).toBe("kept text");
    expect(sqlite.sqlite.prepare("SELECT COUNT(*) AS count FROM papers").get()).toEqual({ count: 1 });
  });

  it("lists only bibtex and abstract in updated_at descending order with pagination", async () => {
    const a = await savePaper(db, preprint, { preferredCitationKey: "a2024one" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const b = await savePaper(db, { ...preprint, arxivId: "2402.00001", title: "Second Paper", abstract: "B abstract" }, { preferredCitationKey: "b2024two" });
    await updateFulltext(db, a.canonicalKey, { fulltext_status: "none" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await updateFulltext(db, a.canonicalKey, { fulltext_status: "failed" });

    const rows = await listPapers(db, 1, 0);
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]!).sort()).toEqual(["abstract", "bibtex"]);
    expect(rows[0]!.bibtex).toContain("a2024one");
    const secondPage = await listPapers(db, 10, 1);
    expect(secondPage).toHaveLength(1);
    expect(secondPage[0]!.bibtex).toContain(b.citationKey);
  });

  it("returns not-found for unknown identifiers and supports percent-encoded DOI lookup", async () => {
    await savePaper(db, published);
    expect(await resolvePaper(db, "missing")).toEqual({});
    expect((await resolvePaper(db, "10.1109%2FTWC.2025.000001")).paper?.canonical_key).toBe("10.1109/twc.2025.000001");
  });
});
