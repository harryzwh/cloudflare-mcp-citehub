import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/durable-objects/paper-processor", () => ({ PaperProcessor: class {} }));

import worker from "../src/index";
import { savePaper, updateFulltext } from "../src/db/repository";
import type { CiteHubEnv } from "../src/env";
import type { PaperMetadata } from "../src/domain/types";
import { asD1, SqliteD1 } from "./helpers/sqlite-d1";

class FakeBucket {
  objects = new Map<string, Uint8Array>();

  async get(key: string): Promise<{ size: number; body: ReadableStream<Uint8Array> } | null> {
    const bytes = this.objects.get(key);
    if (!bytes) return null;
    return {
      size: bytes.byteLength,
      body: new Response(bytes.slice().buffer).body!,
    };
  }
}

function makeEnv(db: D1Database, bucket: FakeBucket): CiteHubEnv {
  return {
    DB: db,
    PDF_BUCKET: bucket as unknown as R2Bucket,
    MCP_AUTH_TOKEN: "test",
  } as unknown as CiteHubEnv;
}

describe("GET /file", () => {
  let sqlite: SqliteD1;
  let db: D1Database;

  beforeEach(() => {
    sqlite = new SqliteD1();
    sqlite.applyMigrations();
    db = asD1(sqlite);
  });

  afterEach(() => sqlite.close());

  it("serves a stored 3GPP Word file with DOCX content type and filename", async () => {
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
    const bucket = new FakeBucket();
    const docx = new TextEncoder().encode("PK\x03\x04fake-docx");
    bucket.objects.set("docs/abc.docx", docx);
    await updateFulltext(db, saved.canonicalKey, {
      fulltext_status: "ready",
      fulltext_source: "3gpp_docx",
      fulltext_r2_key: "fulltext/abc.md",
      pdf_r2_key: "docs/abc.docx",
      pdf_url: `/file/${encodeURIComponent(saved.canonicalKey)}`,
      pdf_source_url: spec.url!,
    });
    const response = await worker.fetch(
      new Request(`https://citehub.example.com/file/${encodeURIComponent(saved.canonicalKey)}`),
      makeEnv(db, bucket),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    expect(response.headers.get("content-disposition")).toContain(".docx");
    expect(Array.from(new Uint8Array(await response.arrayBuffer()))).toEqual(Array.from(docx));
  });

  it("continues to serve PDF files with application/pdf", async () => {
    const saved = await savePaper(db, {
      title: "Deep learning",
      authors: [{ given: "Yann", family: "LeCun" }],
      year: 2015,
      entryType: "article",
      journal: "Nature",
      doi: "10.1038/nature14539",
      source: "openalex",
      isPreprint: false,
    });
    const bucket = new FakeBucket();
    const pdf = new TextEncoder().encode("%PDF-1.4 body");
    bucket.objects.set("pdfs/abc.pdf", pdf);
    await updateFulltext(db, saved.canonicalKey, { pdf_r2_key: "pdfs/abc.pdf" });
    const response = await worker.fetch(
      new Request("https://citehub.example.com/file/10.1038/nature14539"),
      makeEnv(db, bucket),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(response.headers.get("content-disposition")).toContain(".pdf");
  });
});
