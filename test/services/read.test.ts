import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asD1, SqliteD1 } from "../helpers/sqlite-d1";
import { savePaper, updateAbstract } from "../../src/db/repository";
import type { PaperMetadata } from "../../src/domain/types";
import { readPaperResource, type FulltextProvider } from "../../src/services/read";
import type { FulltextResult } from "../../src/services/fulltext";

const paper: PaperMetadata = {
  title: "Deep learning",
  authors: [{ given: "Yann", family: "LeCun" }],
  year: 2015,
  entryType: "article",
  journal: "Nature",
  doi: "10.1038/nature14539",
  abstract: "Deep learning allows computational models.",
  source: "openalex",
  isPreprint: false,
};

describe("readPaperResource", () => {
  let sqlite: SqliteD1;
  let db: D1Database;

  beforeEach(() => {
    sqlite = new SqliteD1();
    sqlite.applyMigrations();
    db = asD1(sqlite);
  });

  afterEach(() => sqlite.close());

  function provider(result: FulltextResult): FulltextProvider & { ensureFulltext: ReturnType<typeof vi.fn> } {
    return { ensureFulltext: vi.fn(async () => result) };
  }

  it("returns abs and bibtex strictly from the database without triggering full-text processing", async () => {
    await savePaper(db, paper);
    const fulltext = provider({ status: "ready", canonicalKey: "10.1038/nature14539", markdown: "# md" });

    const abs = await readPaperResource(db, "10.1038%2Fnature14539", "abs", "https://citehub.example.com", fulltext);
    expect(abs.contents[0]).toEqual({
      uri: "paper://10.1038/nature14539/abs",
      mimeType: "text/plain",
      text: "Deep learning allows computational models.",
    });
    const bibtex = await readPaperResource(db, "10.1038/nature14539", "bibtex", "https://citehub.example.com", fulltext);
    expect(bibtex.contents[0]!.mimeType).toBe("text/plain");
    expect(bibtex.contents[0]!.text).toContain("@article{");
    expect(fulltext.ensureFulltext).not.toHaveBeenCalled();
  });

  it("throws a not-found error for unknown identifiers", async () => {
    const fulltext = provider({ status: "ready", canonicalKey: "x", markdown: "" });
    await expect(readPaperResource(db, "10.1038/missing", "abs", "https://citehub.example.com", fulltext)).rejects.toThrow(/not found/i);
  });

  it("returns Markdown for ready fulltext and JSON download links for ready pdf", async () => {
    const key = (await savePaper(db, paper)).canonicalKey;
    const fulltext = provider({
      status: "ready",
      canonicalKey: key,
      markdown: "# Deep Learning\n\nBody.",
      pdfUrl: `/file/${key}`,
    });
    const md = await readPaperResource(db, key, "fulltext", "https://citehub.example.com", fulltext);
    expect(md.contents[0]).toEqual({
      uri: `paper://${key}/fulltext`,
      mimeType: "text/markdown",
      text: "# Deep Learning\n\nBody.",
    });
    const pdf = await readPaperResource(db, key, "pdf", "https://citehub.example.com/", fulltext);
    expect(pdf.contents[0]!.mimeType).toBe("application/json");
    expect(JSON.parse(pdf.contents[0]!.text)).toEqual({
      status: "ready",
      url: `https://citehub.example.com/file/${key}`,
    });
    expect(fulltext.ensureFulltext).toHaveBeenCalledTimes(2);
  });

  it("returns hint text for scanned fulltext and scanned JSON for pdf", async () => {
    const key = (await savePaper(db, paper)).canonicalKey;
    const fulltext = provider({
      status: "scanned",
      canonicalKey: key,
      message: "This PDF appears to be scanned or image-based; it was not converted to Markdown or stored in R2.",
    });
    const md = await readPaperResource(db, key, "fulltext", "https://citehub.example.com", fulltext);
    expect(md.contents[0]!.mimeType).toBe("text/plain");
    expect(md.contents[0]!.text).toMatch(/scanned/i);
    const pdf = await readPaperResource(db, key, "pdf", "https://citehub.example.com", fulltext);
    expect(JSON.parse(pdf.contents[0]!.text)).toEqual({
      status: "scanned",
      message: "This PDF appears to be scanned or image-based; it was not converted to Markdown or stored in R2.",
    });
  });

  it("triggers the 3GPP pipeline on explicit abs read and returns the cached scope afterwards", async () => {
    const spec: PaperMetadata = {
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
    };
    const saved = await savePaper(db, spec);
    const fulltext = provider({
      status: "ready",
      canonicalKey: saved.canonicalKey,
      markdown: "# 1 Scope\n\nScope body.",
      scope: "Scope body.",
      pdfUrl: `/file/${encodeURIComponent(saved.canonicalKey)}`,
    });
    const abs = await readPaperResource(db, "TS 22.137 V19.1.0", "abs", "https://citehub.example.com", fulltext);
    expect(abs.contents[0]).toEqual({
      uri: `paper://${saved.canonicalKey}/abs`,
      mimeType: "text/plain",
      text: "Scope body.",
    });
    expect(fulltext.ensureFulltext).toHaveBeenCalledTimes(1);
    expect(fulltext.ensureFulltext).toHaveBeenCalledWith(saved.canonicalKey);

    await updateAbstract(db, saved.canonicalKey, "Scope body.");
    const cached = await readPaperResource(db, saved.canonicalKey, "abs", "https://citehub.example.com", fulltext);
    expect(cached.contents[0]!.text).toBe("Scope body.");
    expect(fulltext.ensureFulltext).toHaveBeenCalledTimes(1);

    const pdf = await readPaperResource(db, saved.canonicalKey, "pdf", "https://citehub.example.com", fulltext);
    expect(JSON.parse(pdf.contents[0]!.text)).toEqual({
      status: "ready",
      url: `https://citehub.example.com/file/${encodeURIComponent(saved.canonicalKey)}`,
    });
  });

  it("returns a hint when explicit 3GPP abs read fails to acquire full text", async () => {
    const saved = await savePaper(db, {
      title: "Study on 6G Use Cases and Service Requirements (Release 20)",
      authors: [{ family: "3GPP", corporate: true }],
      year: 2026,
      month: 3,
      entryType: "techreport",
      institution: "3rd Generation Partnership Project",
      number: "TR 22.870 V20.0.0",
      url: "https://www.3gpp.org/ftp/Specs/archive/22_series/22.870/22870-k00.zip",
      threeGpp: { type: "TR", number: "22.870", version: "20.0.0", release: 20 },
      source: "3gpp",
      isPreprint: false,
    });
    const fulltext = provider({
      status: "failed",
      canonicalKey: saved.canonicalKey,
      message: "Full-text processing failed; please try again later.",
    });
    const abs = await readPaperResource(db, saved.canonicalKey, "abs", "https://citehub.example.com", fulltext);
    expect(abs.contents[0]!.mimeType).toBe("text/plain");
    expect(abs.contents[0]!.text).toMatch(/failed/i);
  });

  it("resolves an arXiv alias to the canonical DOI URI", async () => {
    const preprint: PaperMetadata = {
      title: "Deep learning",
      authors: [{ given: "Yann", family: "LeCun" }],
      year: 2015,
      entryType: "misc",
      arxivId: "1505.00001",
      source: "arxiv",
      isPreprint: true,
    };
    await savePaper(db, preprint);
    const canonical = (await savePaper(db, { ...paper, arxivId: "1505.00001" })).canonicalKey;
    const fulltext = provider({ status: "ready", canonicalKey: canonical, markdown: "md", pdfUrl: `/file/${canonical}` });
    const result = await readPaperResource(db, "1505.00001", "fulltext", "https://citehub.example.com", fulltext);
    expect(result.contents[0]!.uri).toBe(`paper://${canonical}/fulltext`);
    expect(fulltext.ensureFulltext).toHaveBeenCalledWith(canonical);
  });
});
