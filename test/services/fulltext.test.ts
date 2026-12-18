import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { asD1, SqliteD1 } from "../helpers/sqlite-d1";
import { fakeSources } from "../helpers/fake-sources";
import { resolvePaper, savePaper } from "../../src/db/repository";
import type { PaperMetadata } from "../../src/domain/types";
import { FulltextPipeline, type PdfProcessor } from "../../src/services/fulltext";
import type { DataSources } from "../../src/sources/types";
import { makeThreeGppZip } from "../helpers/zip-fixture";

const arxivPaper: PaperMetadata = {
  title: "Attention Is All You Need",
  authors: [{ given: "Ashish", family: "Vaswani" }],
  year: 2017,
  entryType: "misc",
  arxivId: "1706.03762",
  primaryClass: "cs.CL",
  source: "arxiv",
  isPreprint: true,
};

const doiPaper: PaperMetadata = {
  title: "Deep learning",
  authors: [{ given: "Yann", family: "LeCun" }],
  year: 2015,
  entryType: "article",
  journal: "Nature",
  doi: "10.1038/nature14539",
  source: "openalex",
  isPreprint: false,
};

class FakeBucket {
  objects = new Map<string, Uint8Array>();
  putCalls = 0;

  async put(key: string, value: unknown): Promise<unknown> {
    this.putCalls++;
    this.objects.set(key, value as Uint8Array);
    return {};
  }

  async get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null> {
    const bytes = this.objects.get(key);
    if (!bytes) return null;
    return { arrayBuffer: async () => bytes.slice().buffer };
  }
}

function makeProcessor(): PdfProcessor & { classifyCalls: number; convertCalls: number } {
  const decoder = new TextDecoder();
  return {
    classifyCalls: 0,
    convertCalls: 0,
    classify(pdf) {
      this.classifyCalls++;
      const text = decoder.decode(pdf);
      if (text.includes("SCANNED")) return { pdfType: "Scanned", pagesNeedingOcr: [1] };
      return { pdfType: "TextBased", pagesNeedingOcr: [] };
    },
    convert(pdf) {
      this.convertCalls++;
      return `# Converted\n\n${pdf.byteLength} bytes`;
    },
  };
}

const textPdf = new TextEncoder().encode("%PDF-1.4\nhello world");
const scannedPdf = new TextEncoder().encode("%PDF-1.4\nSCANNED image payload");

function pdfResponse(bytes: Uint8Array = textPdf): Response {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return new Response(buffer, { status: 200, headers: { "content-type": "application/pdf" } });
}

function htmlResponse(html: string): Response {
  return new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
}

function routeFetch(routes: Record<string, () => Response | Promise<Response>>) {
  const calls: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    const route = routes[url];
    if (!route) return new Response("Not Found", { status: 404 });
    if (init?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    return await route();
  }) as typeof fetch;
  return { fetchImpl, calls };
}

describe("FulltextPipeline", () => {
  let sqlite: SqliteD1;
  let db: D1Database;

  beforeEach(() => {
    sqlite = new SqliteD1();
    sqlite.applyMigrations();
    db = asD1(sqlite);
  });

  afterEach(() => sqlite.close());

  function pipeline(
    bucket: FakeBucket,
    processor: PdfProcessor,
    fetchImpl: typeof fetch,
    options: { sources?: DataSources; scinetEnabled?: boolean; maxPdfBytes?: number; timeoutMs?: number } = {},
  ) {
    return new FulltextPipeline({
      db,
      bucket: bucket as unknown as R2Bucket,
      processor,
      sources: options.sources ?? fakeSources(),
      scinetEnabled: options.scinetEnabled ?? true,
      maxPdfBytes: options.maxPdfBytes,
      timeoutMs: options.timeoutMs,
      fetchImpl,
    });
  }

  it("prefers arXiv HTML for Markdown while storing the PDF in R2, then serves cached results", async () => {
    await savePaper(db, arxivPaper);
    const bucket = new FakeBucket();
    const processor = makeProcessor();
    const { fetchImpl, calls } = routeFetch({
      "https://arxiv.org/pdf/1706.03762": () => pdfResponse(),
      "https://arxiv.org/html/1706.03762": () => htmlResponse("<article><h1>Paper Title</h1><p>HTML body content for the paper.</p></article>"),
    });
    const service = pipeline(bucket, processor, fetchImpl);

    const result = await service.run("1706.03762");
    expect(result.status).toBe("ready");
    expect(result.markdown).toContain("# Paper Title");
    expect(result.markdown).toContain("HTML body content");
    expect(result.pdfUrl).toBe("/file/1706.03762");
    expect(processor.convertCalls).toBe(0);
    expect(bucket.putCalls).toBe(1);
    expect(Array.from(bucket.objects.keys())[0]).toMatch(/^pdfs\/[0-9a-f]{64}\.pdf$/);

    const row = (await resolvePaper(db, "1706.03762")).paper!;
    expect(row.fulltext_status).toBe("ready");
    expect(row.fulltext_source).toBe("arxiv_html");
    expect(row.fulltext_md).toContain("HTML body content");
    expect(row.pdf_r2_key).toMatch(/^pdfs\//);
    expect(row.pdf_source_url).toBe("https://arxiv.org/pdf/1706.03762");

    const callsBefore = calls.length;
    const cached = await service.run("1706.03762");
    expect(cached.status).toBe("ready");
    expect(cached.markdown).toBe(result.markdown);
    expect(calls.length).toBe(callsBefore);
    expect(bucket.putCalls).toBe(1);
  });

  it("falls back to pdf-inspector conversion when arXiv HTML is missing", async () => {
    await savePaper(db, arxivPaper);
    const bucket = new FakeBucket();
    const processor = makeProcessor();
    const { fetchImpl } = routeFetch({
      "https://arxiv.org/pdf/1706.03762": () => pdfResponse(),
    });
    const result = await pipeline(bucket, processor, fetchImpl).run("1706.03762");
    expect(result.status).toBe("ready");
    expect(result.markdown).toContain("# Converted");
    expect(processor.convertCalls).toBe(1);
    const row = (await resolvePaper(db, "1706.03762")).paper!;
    expect(row.fulltext_source).toBe("pdf");
    expect(row.pdf_source_url).toBe("https://arxiv.org/pdf/1706.03762");
  });

  it("falls back to PDF conversion when the arXiv HTML request fails", async () => {
    await savePaper(db, arxivPaper);
    const bucket = new FakeBucket();
    const processor = makeProcessor();
    const { fetchImpl } = routeFetch({
      "https://arxiv.org/pdf/1706.03762": () => pdfResponse(),
      "https://arxiv.org/html/1706.03762": () => {
        throw new Error("HTML endpoint unavailable");
      },
    });
    const result = await pipeline(bucket, processor, fetchImpl).run("1706.03762");
    expect(result.status).toBe("ready");
    expect(result.markdown).toContain("# Converted");
    expect(processor.convertCalls).toBe(1);
    expect((await resolvePaper(db, "1706.03762")).paper!.fulltext_source).toBe("pdf");
  });

  it("does not convert or store scanned PDFs and records a terminal scanned status", async () => {
    await savePaper(db, arxivPaper);
    const bucket = new FakeBucket();
    const processor = makeProcessor();
    const { fetchImpl, calls } = routeFetch({
      "https://arxiv.org/pdf/1706.03762": () => pdfResponse(scannedPdf),
    });
    const service = pipeline(bucket, processor, fetchImpl);
    const result = await service.run("1706.03762");
    expect(result.status).toBe("scanned");
    expect(result.message).toMatch(/scanned/i);
    expect(bucket.putCalls).toBe(0);
    expect(processor.convertCalls).toBe(0);
    const row = (await resolvePaper(db, "1706.03762")).paper!;
    expect(row.fulltext_status).toBe("scanned");
    expect(row.pdf_r2_key).toBeNull();
    expect(row.fulltext_md).toBe("");

    const callsBefore = calls.length;
    const second = await service.run("1706.03762");
    expect(second.status).toBe("scanned");
    expect(calls.length).toBe(callsBefore);
  });

  it("uses an OpenAlex open-access PDF when no arXiv preprint exists", async () => {
    const key = (await savePaper(db, doiPaper)).canonicalKey;
    const bucket = new FakeBucket();
    const processor = makeProcessor();
    const sources = fakeSources({
      lookupArxiv: async () => [],
      lookupOpenAlex: async () => [{ ...doiPaper, oaPdfUrl: "https://oa.example.com/paper.pdf" }],
    });
    const { fetchImpl, calls } = routeFetch({
      "https://oa.example.com/paper.pdf": () => pdfResponse(),
    });
    const result = await pipeline(bucket, processor, fetchImpl, { sources }).run(key);
    expect(result.status).toBe("ready");
    expect(result.markdown).toContain("# Converted");
    expect(calls).toEqual(["https://oa.example.com/paper.pdf"]);
    const row = (await resolvePaper(db, key)).paper!;
    expect(row.pdf_source_url).toBe("https://oa.example.com/paper.pdf");
    expect(row.fulltext_source).toBe("pdf");
  });

  it("falls back to sci-net when enabled and skips it when disabled", async () => {
    const key = (await savePaper(db, doiPaper)).canonicalKey;
    const sources = fakeSources({
      lookupArxiv: async () => [],
      lookupOpenAlex: async () => [{ ...doiPaper }],
    });
    const routes = {
      "https://sci-net.xyz/10.1038/nature14539": () =>
        htmlResponse(`<html><body><div class="pdf"><iframe src="https://sci.example.com/paper.pdf"></iframe></div></body></html>`),
      "https://sci.example.com/paper.pdf": () => pdfResponse(),
    };

    const bucketEnabled = new FakeBucket();
    const enabledRoute = routeFetch(routes);
    const enabled = await pipeline(bucketEnabled, makeProcessor(), enabledRoute.fetchImpl, { sources, scinetEnabled: true }).run(key);
    expect(enabled.status).toBe("ready");
    expect(enabled.pdfUrl).toBe("/file/10.1038/nature14539");
    const rowEnabled = (await resolvePaper(db, key)).paper!;
    expect(rowEnabled.pdf_source_url).toBe("https://sci.example.com/paper.pdf");
    expect(enabledRoute.calls).toContain("https://sci-net.xyz/10.1038/nature14539");

    // Reset the row via a fresh database for the disabled case.
    sqlite.close();
    sqlite = new SqliteD1();
    sqlite.applyMigrations();
    db = asD1(sqlite);
    const key2 = (await savePaper(db, doiPaper)).canonicalKey;
    const disabledRoute = routeFetch(routes);
    const bucketDisabled = new FakeBucket();
    const disabled = await pipeline(bucketDisabled, makeProcessor(), disabledRoute.fetchImpl, { sources, scinetEnabled: false }).run(key2);
    expect(disabled.status).toBe("unavailable");
    expect(disabledRoute.calls).not.toContain("https://sci-net.xyz/10.1038/nature14539");
    expect(bucketDisabled.putCalls).toBe(0);
    const rowDisabled = (await resolvePaper(db, key2)).paper!;
    expect(rowDisabled.fulltext_status).toBe("unavailable");
  });

  it("enforces the PDF size limit and timeout and records those statuses", async () => {
    const key = (await savePaper(db, arxivPaper)).canonicalKey;
    const bucket = new FakeBucket();
    const sources = fakeSources({ lookupArxiv: async () => [], lookupOpenAlex: async () => [] });
    const routes = { "https://arxiv.org/pdf/1706.03762": () => pdfResponse() };
    const tooLarge = await pipeline(bucket, makeProcessor(), routeFetch(routes).fetchImpl, {
      sources,
      maxPdfBytes: 8,
    }).run(key);
    expect(tooLarge.status).toBe("too_large");
    expect(bucket.putCalls).toBe(0);
    expect((await resolvePaper(db, key)).paper!.fulltext_status).toBe("too_large");

    sqlite.close();
    sqlite = new SqliteD1();
    sqlite.applyMigrations();
    db = asD1(sqlite);
    const key2 = (await savePaper(db, arxivPaper)).canonicalKey;
    const hangingFetch = (async (_input: RequestInfo | URL, init?: RequestInit) =>
      await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      })) as typeof fetch;
    const timedOut = await pipeline(new FakeBucket(), makeProcessor(), hangingFetch, { sources, timeoutMs: 25 }).run(key2);
    expect(timedOut.status).toBe("timeout");
    expect((await resolvePaper(db, key2)).paper!.fulltext_status).toBe("timeout");
  });

  it("downloads a 3GPP archive, stores Word and Markdown in R2, caches scope, and serves cached results", async () => {
    const threeGppPaper: PaperMetadata = {
      title: "NR; NR and NG-RAN Overall Description; Stage-2 (Release 19)",
      authors: [{ family: "3GPP", corporate: true }],
      year: 2026,
      month: 12,
      entryType: "techreport",
      institution: "3rd Generation Partnership Project",
      number: "38.300",
      url: "https://www.3gpp.org/dynareport/38.300.htm",
      threeGpp: { type: "TS", number: "38.300", version: "19.5.0", release: 19 },
      source: "3gpp",
      isPreprint: false,
    };
    const saved = await savePaper(db, threeGppPaper);
    expect(saved.canonicalKey).toBe("3gpp:38.300@19.5.0");
    const fixture = makeThreeGppZip();
    const bucket = new FakeBucket();
    const processor = makeProcessor();
    const zipUrl = "https://www.3gpp.org/ftp/Specs/archive/38_series/38.300/38300-j50.zip";
    const { fetchImpl, calls } = routeFetch({
      [zipUrl]: () =>
        new Response(fixture.zipBytes.slice().buffer, {
          status: 200,
          headers: { "content-type": "application/zip" },
        }),
    });
    const service = pipeline(bucket, processor, fetchImpl);
    const result = await service.run(saved.canonicalKey);
    expect(result.status).toBe("ready");
    expect(result.scope).toBe("Scope paragraph one.\nScope paragraph two.");
    expect(result.markdown).toContain("# 1 Scope");
    expect(result.markdown).toContain("Body paragraph one.");
    expect(result.markdown).not.toContain("Copyright Notification");
    expect(result.markdown).not.toContain("PAGEREF");
    expect(result.pdfSource).toBe("3gpp_docx");
    expect(result.pdfUrl).toBe("/file/3gpp%3A38.300%4019.5.0");
    expect(processor.classifyCalls).toBe(0);
    expect(processor.convertCalls).toBe(0);
    expect(calls).toEqual([zipUrl]);

    const keys = Array.from(bucket.objects.keys()).sort();
    expect(keys).toHaveLength(2);
    expect(keys.some((key) => /^docs\/[0-9a-f]{64}\.docx$/.test(key))).toBe(true);
    expect(keys.some((key) => /^fulltext\/[0-9a-f]{64}\.md$/.test(key))).toBe(true);
    const wordKey = keys.find((key) => key.startsWith("docs/"))!;
    const mdKey = keys.find((key) => key.startsWith("fulltext/"))!;
    expect(Array.from(bucket.objects.get(wordKey)!)).toEqual(Array.from(fixture.docxBytes));
    expect(new TextDecoder().decode(bucket.objects.get(mdKey)!)).toBe(result.markdown);

    const row = (await resolvePaper(db, saved.canonicalKey)).paper!;
    expect(row.fulltext_status).toBe("ready");
    expect(row.fulltext_source).toBe("3gpp_docx");
    expect(row.fulltext_md).toBe("");
    expect(row.fulltext_r2_key).toBe(mdKey);
    expect(row.pdf_r2_key).toBe(wordKey);
    expect(row.pdf_source_url).toBe(zipUrl);
    expect(row.pdf_url).toBe("/file/3gpp%3A38.300%4019.5.0");
    expect(row.abstract).toBe("Scope paragraph one.\nScope paragraph two.");
    expect(JSON.parse(row.metadata_json).abstract).toBe("Scope paragraph one.\nScope paragraph two.");

    const callsBefore = calls.length;
    const cached = await service.run(saved.canonicalKey);
    expect(cached.status).toBe("ready");
    expect(cached.markdown).toBe(result.markdown);
    expect(cached.scope).toBe(result.scope);
    expect(cached.pdfUrl).toBe(result.pdfUrl);
    expect(calls.length).toBe(callsBefore);
    expect(bucket.putCalls).toBe(2);
  });

  it("records too_large for an oversized 3GPP archive without storing Word or Markdown", async () => {
    const saved = await savePaper(db, {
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
    });
    const fixture = makeThreeGppZip({ number: "22.137", version: "19.1.0", date: "2024-03" });
    const bucket = new FakeBucket();
    const { fetchImpl } = routeFetch({
      "https://www.3gpp.org/ftp/Specs/archive/22_series/22.137/22137-j10.zip": () =>
        new Response(fixture.zipBytes.slice().buffer, { status: 200 }),
    });
    const result = await pipeline(bucket, makeProcessor(), fetchImpl, { maxPdfBytes: 10 }).run(saved.canonicalKey);
    expect(result.status).toBe("too_large");
    expect(bucket.putCalls).toBe(0);
    const row = (await resolvePaper(db, saved.canonicalKey)).paper!;
    expect(row.fulltext_status).toBe("too_large");
    expect(row.pdf_r2_key).toBeNull();
    expect(row.fulltext_r2_key).toBeNull();
    expect(row.abstract).toBe("");
  });

  it("locates an arXiv preprint for a published DOI paper and aliases it", async () => {
    const key = (await savePaper(db, doiPaper)).canonicalKey;
    const bucket = new FakeBucket();
    const sources = fakeSources({
      lookupArxiv: async (query) =>
        query.title?.includes("Deep learning")
          ? [{ ...arxivPaper, title: "Deep learning", authors: [{ given: "Yann", family: "LeCun" }], arxivId: "1505.00001" }]
          : [],
      lookupOpenAlex: async () => [],
    });
    const { fetchImpl } = routeFetch({
      "https://arxiv.org/pdf/1505.00001": () => pdfResponse(),
    });
    const result = await pipeline(bucket, makeProcessor(), fetchImpl, { sources }).run(key);
    expect(result.status).toBe("ready");
    const byArxiv = await resolvePaper(db, "1505.00001");
    expect(byArxiv.paper?.canonical_key).toBe(key);
    expect((await resolvePaper(db, key)).paper?.fulltext_status).toBe("ready");
  });
});
