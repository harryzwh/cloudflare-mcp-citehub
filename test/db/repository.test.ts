import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { asD1, SqliteD1 } from "../helpers/sqlite-d1";
import {
  listPapers,
  resolvePaper,
  savePaper,
  updateAbstract,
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

  it("stores each 3GPP specification version as its own Paper with 3GPP identity and BibTeX", async () => {
    const spec: PaperMetadata = {
      title: "NR; NR and NG-RAN Overall Description; Stage-2 (Release 19)",
      authors: [{ family: "3GPP", corporate: true }],
      year: 2026,
      month: 12,
      entryType: "techreport",
      institution: "3rd Generation Partnership Project",
      number: "38.300",
      url: "https://www.3gpp.org/dynareport/38300.htm",
      threeGpp: { type: "TS", number: "38.300", version: "19.5.0", release: 19 },
      source: "3gpp",
      isPreprint: false,
    };
    const saved = await savePaper(db, spec);
    expect(saved.canonicalKey).toBe("3gpp:38.300@19.5.0");
    expect(saved.citationKey).toBe("3gpp38300v19_5_0");
    expect(saved.bibtex).toContain("@techreport{3gpp38300v19_5_0,");
    expect(saved.bibtex).toContain("author = {{3GPP}}");
    expect(saved.bibtex).toContain("month = dec");
    expect(saved.bibtex).toContain("type = {TS}");
    expect(saved.bibtex).toContain("number = {38.300}");
    expect(saved.bibtex).toContain("revision = {19.5.0}");
    expect(saved.bibtex).toContain("url = {https://www.3gpp.org/dynareport/38300.htm}");

    for (const identifier of [
      "3gpp:38.300@19.5.0",
      "TS 38.300 V19.5.0",
      "38.300@19.5.0",
      "3gpp38300v19_5_0",
      "3gpp%3A38.300%4019.5.0",
    ]) {
      const resolved = await resolvePaper(db, identifier);
      expect(resolved.paper?.canonical_key, identifier).toBe("3gpp:38.300@19.5.0");
    }

    const otherVersion = await savePaper(db, {
      ...spec,
      title: "NR; NR and NG-RAN Overall Description; Stage-2 (Release 18)",
      year: 2026,
      month: 9,
      number: "38.300",
      url: "https://www.3gpp.org/dynareport/38300.htm",
      threeGpp: { type: "TS", number: "38.300", version: "18.12.0", release: 18 },
    });
    expect(otherVersion.canonicalKey).toBe("3gpp:38.300@18.12.0");
    expect(otherVersion.citationKey).toBe("3gpp38300v18_12_0");
    const rows = await listPapers(db, 10, 0);
    expect(rows).toHaveLength(2);
  });

  it("upgrades legacy 3GPP rows to dynareport URLs and split BibTeX fields", async () => {
    sqlite.close();
    sqlite = new SqliteD1();
    sqlite.applyMigrations(["0001_init.sql", "0002_3gpp.sql"]);
    db = asD1(sqlite);
    const legacyMetadata = {
      title: "Integrated Sensing and Communication; Stage 1 (Release 19)",
      authors: [{ family: "3GPP", corporate: true }],
      year: 2024,
      month: 3,
      entryType: "techreport",
      institution: "3rd Generation Partnership Project",
      number: "TS 22.137 V19.1.0",
      url: "https://www.3gpp.org/ftp/Specs/archive/22_series/22.137/22137-j10.zip",
      threeGpp: { type: "TS", number: "22.137", version: "19.1.0", release: 19 },
      source: "3gpp",
      isPreprint: false,
      abstract: "",
    };
    const legacyBibtex = [
      "@techreport{3gpp22137v19_1_0,",
      "  author = {{3GPP}},",
      "  title = {Integrated Sensing and Communication; Stage 1 (Release 19)},",
      "  year = {2024},",
      "  month = mar,",
      "  institution = {3rd Generation Partnership Project},",
      "  number = {TS 22.137 V19.1.0},",
      "  url = {https://www.3gpp.org/ftp/Specs/archive/22_series/22.137/22137-j10.zip}",
      "}",
    ].join("\n");
    sqlite.sqlite
      .prepare(
        `INSERT INTO papers (
          canonical_key, citation_key, title, authors_json, year, venue, abstract, bibtex, entry_type,
          doi, arxiv_id, pmid, openalex_id, semantic_scholar_id, fulltext_md, fulltext_r2_key,
          fulltext_source, fulltext_status, fulltext_error, pdf_r2_key, pdf_source_url, pdf_url,
          metadata_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "3gpp:22.137@19.1.0",
        "3gpp22137v19_1_0",
        legacyMetadata.title,
        JSON.stringify(legacyMetadata.authors),
        2024,
        "3rd Generation Partnership Project",
        "",
        legacyBibtex,
        "techreport",
        null,
        null,
        null,
        null,
        null,
        "",
        null,
        "none",
        "none",
        null,
        null,
        null,
        null,
        JSON.stringify(legacyMetadata),
        "2026-12-18T00:00:00.000Z",
        "2026-12-18T00:00:00.000Z",
      );
    sqlite.applyMigrations(["0003_3gpp_bibtex_fields.sql"]);
    const afterSplit = (await resolvePaper(db, "3gpp:22.137@19.1.0")).paper!;
    expect(afterSplit.bibtex).toContain("type = {TS},");
    expect(afterSplit.bibtex).toContain("number = {22.137},");
    expect(afterSplit.bibtex).toContain("revision = {19.1.0},");
    expect(afterSplit.bibtex).toContain("url = {https://www.3gpp.org/dynareport/22.137.htm}");
    expect(afterSplit.bibtex).not.toContain("22137-j10.zip");

    sqlite.applyMigrations(["0004_3gpp_dynareport_no_dot.sql"]);
    const row = (await resolvePaper(db, "3gpp:22.137@19.1.0")).paper!;
    expect(row.bibtex).toContain("url = {https://www.3gpp.org/dynareport/22137.htm}");
    expect(row.bibtex).not.toContain("dynareport/22.137.htm");
    const metadata = JSON.parse(row.metadata_json);
    expect(metadata.number).toBe("22.137");
    expect(metadata.url).toBe("https://www.3gpp.org/dynareport/22137.htm");
    expect(metadata.threeGpp).toEqual({ type: "TS", number: "22.137", version: "19.1.0", release: 19 });
  });

  it("updates cached scope/abstract and preserves it across later saves", async () => {
    const spec: PaperMetadata = {
      title: "Integrated Sensing and Communication; Stage 1 (Release 19)",
      authors: [{ family: "3GPP", corporate: true }],
      year: 2024,
      month: 3,
      entryType: "techreport",
      institution: "3rd Generation Partnership Project",
      number: "22.137",
      url: "https://www.3gpp.org/dynareport/22137.htm",
      threeGpp: { type: "TS", number: "22.137", version: "19.1.0", release: 19 },
      source: "3gpp",
      isPreprint: false,
    };
    const saved = await savePaper(db, spec);
    await updateAbstract(db, saved.canonicalKey, "Scope paragraph one.\nScope paragraph two.");
    const row = (await resolvePaper(db, saved.canonicalKey)).paper!;
    expect(row.abstract).toBe("Scope paragraph one.\nScope paragraph two.");
    expect(JSON.parse(row.metadata_json).abstract).toBe("Scope paragraph one.\nScope paragraph two.");

    const searchedAgain = await savePaper(db, { ...spec, abstract: undefined });
    expect(searchedAgain.metadata.abstract).toBe("Scope paragraph one.\nScope paragraph two.");
    const rows = await listPapers(db, 10, 0);
    expect(rows[0]!.abstract).toBe("Scope paragraph one.\nScope paragraph two.");
  });
});
