import { getPaperByKey, parsePaperMetadata, savePaper, updateAbstract, updateFulltext } from "../db/repository";
import { encodeIdentifierPath, normalizeArxivId } from "../domain/identifiers";
import { firstAuthorMatches, tokenSimilarity } from "../domain/text";
import { threeGppArchiveZipUrl } from "../domain/threegpp";
import type { PaperMetadata } from "../domain/types";
import { parseThreeGppDocxZip } from "../sources/docx";
import { htmlToMarkdown } from "../sources/html-to-markdown";
import { errorMessage } from "../sources/http";
import { extractScinetPdfUrl } from "../sources/scinet";
import type { DataSources } from "../sources/types";

export type FulltextStatus = "ready" | "scanned" | "unavailable" | "failed" | "too_large" | "timeout";

export interface FulltextResult {
  status: FulltextStatus;
  canonicalKey: string;
  message?: string;
  markdown?: string;
  scope?: string;
  pdfUrl?: string;
  pdfSource?: "arxiv_html" | "pdf" | "3gpp_docx";
}

export interface PdfClassification {
  pdfType: string;
  pagesNeedingOcr: number[];
}

export interface PdfProcessor {
  classify(pdf: Uint8Array): PdfClassification;
  convert(pdf: Uint8Array): string;
}

export interface FulltextPipelineOptions {
  db: D1Database;
  bucket: R2Bucket;
  processor: PdfProcessor;
  sources: Pick<DataSources, "lookupArxiv" | "lookupOpenAlex">;
  scinetEnabled: boolean;
  maxPdfBytes?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export const FULLTEXT_STATUS_MESSAGES: Record<Exclude<FulltextStatus, "ready">, string> = {
  scanned: "This PDF appears to be scanned or image-based; it was not converted to Markdown or stored in R2.",
  unavailable: "No full-text PDF could be found for this paper.",
  failed: "Full-text processing failed; please try again later.",
  too_large: "The file exceeds the 50 MB processing limit.",
  timeout: "Full-text processing exceeded the 25 second time limit.",
};

const DEFAULT_MAX_PDF_BYTES = 50 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 25_000;
const MAX_HTML_BYTES = 20 * 1024 * 1024;

class AttemptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AttemptError";
  }
}

class PipelineError extends Error {
  constructor(
    readonly status: Extract<FulltextStatus, "timeout" | "too_large" | "failed">,
    message: string,
  ) {
    super(message);
    this.name = "PipelineError";
  }
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function isPdfMagic(bytes: Uint8Array): boolean {
  return bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
}

function concatChunks(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** Orchestrates downloading, scanning/classifying, converting, and caching a Paper's full text. */
export class FulltextPipeline {
  private readonly db: D1Database;
  private readonly bucket: R2Bucket;
  private readonly processor: PdfProcessor;
  private readonly sources: Pick<DataSources, "lookupArxiv" | "lookupOpenAlex">;
  private readonly scinetEnabled: boolean;
  private readonly maxPdfBytes: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private deadline = 0;

  constructor(options: FulltextPipelineOptions) {
    this.db = options.db;
    this.bucket = options.bucket;
    this.processor = options.processor;
    this.sources = options.sources;
    this.scinetEnabled = options.scinetEnabled;
    this.maxPdfBytes = options.maxPdfBytes ?? DEFAULT_MAX_PDF_BYTES;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.fetchImpl = fetchImpl.bind(globalThis);
  }

  private remainingMs(): number {
    return this.deadline - Date.now();
  }

  private async fetchWithDeadline(url: string, init: RequestInit = {}): Promise<Response> {
    const remaining = this.remainingMs();
    if (remaining <= 0) throw new PipelineError("timeout", "Processing deadline exceeded before request");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    try {
      return await this.fetchImpl(url, { ...init, redirect: "follow", signal: controller.signal });
    } catch (error) {
      if (this.remainingMs() <= 0 || (error instanceof Error && error.name === "AbortError")) {
        throw new PipelineError("timeout", `Request timed out: ${url}`);
      }
      throw new AttemptError(`Request failed for ${url}: ${errorMessage(error)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  private async readBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new PipelineError("too_large", `Response is ${contentLength} bytes, above ${maxBytes}`);
    }
    if (!response.body) {
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength > maxBytes) throw new PipelineError("too_large", `Response is ${bytes.byteLength} bytes, above ${maxBytes}`);
      return bytes;
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    const readAll = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new PipelineError("too_large", `Response is above ${maxBytes} bytes`);
        }
        chunks.push(value);
      }
      return concatChunks(chunks, total);
    })();

    const remaining = this.remainingMs();
    if (remaining <= 0) {
      await reader.cancel().catch(() => undefined);
      throw new PipelineError("timeout", "Processing deadline exceeded while reading response");
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        void reader.cancel().catch(() => undefined);
        reject(new PipelineError("timeout", "Timed out while reading response"));
      }, remaining);
    });
    try {
      return await Promise.race([readAll, timeout]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private async downloadPdf(url: string): Promise<Uint8Array> {
    const response = await this.fetchWithDeadline(url, {
      headers: { Accept: "application/pdf,*/*;q=0.8", "User-Agent": "CiteHub/0.1" },
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new AttemptError(`HTTP ${response.status} while downloading ${url}`);
    }
    const bytes = await this.readBytes(response, this.maxPdfBytes);
    if (!isPdfMagic(bytes)) throw new AttemptError(`Response from ${url} is not a PDF`);
    return bytes;
  }

  private async fetchHtml(url: string): Promise<string | undefined> {
    const response = await this.fetchWithDeadline(url, { headers: { Accept: "text/html,application/xhtml+xml" } });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return undefined;
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("html")) {
      await response.body?.cancel().catch(() => undefined);
      return undefined;
    }
    let bytes: Uint8Array;
    try {
      bytes = await this.readBytes(response, MAX_HTML_BYTES);
    } catch (error) {
      if (error instanceof PipelineError && error.status === "too_large") return undefined;
      throw error;
    }
    return new TextDecoder().decode(bytes);
  }

  private async checkScanned(pdf: Uint8Array, canonicalKey: string): Promise<FulltextResult | undefined> {
    let classification: PdfClassification;
    try {
      classification = this.processor.classify(pdf);
    } catch (error) {
      throw new AttemptError(`PDF classification failed: ${errorMessage(error)}`);
    }
    const scanned =
      classification.pdfType === "Scanned" ||
      classification.pdfType === "ImageBased" ||
      classification.pagesNeedingOcr.length > 0;
    if (!scanned) return undefined;
    return await this.recordStatus(canonicalKey, "scanned", FULLTEXT_STATUS_MESSAGES.scanned, "No conversion performed for scanned PDF.");
  }

  private async convertPdf(pdf: Uint8Array): Promise<string> {
    let markdown: string;
    try {
      markdown = this.processor.convert(pdf);
    } catch (error) {
      throw new AttemptError(`PDF conversion failed: ${errorMessage(error)}`);
    }
    const trimmed = markdown.trim();
    if (!trimmed) throw new AttemptError("PDF conversion produced no Markdown");
    return trimmed;
  }

  private async fetchArxivHtmlMarkdown(arxivId: string): Promise<string | undefined> {
    const url = `https://arxiv.org/html/${arxivId}`;
    try {
      const html = await this.fetchHtml(url);
      if (!html) return undefined;
      const markdown = htmlToMarkdown(html, url).trim();
      return markdown.length >= 20 ? markdown : undefined;
    } catch {
      // HTML is an optimization; any HTML failure falls back to converting the already-downloaded PDF.
      return undefined;
    }
  }

  private async storeReady(
    canonicalKey: string,
    pdfBytes: Uint8Array,
    pdfSourceUrl: string,
    markdown: string,
    source: "arxiv_html" | "pdf",
  ): Promise<FulltextResult> {
    const hash = await sha256Hex(canonicalKey);
    const r2Key = `pdfs/${hash}.pdf`;
    try {
      await this.bucket.put(r2Key, pdfBytes, { httpMetadata: { contentType: "application/pdf" } });
    } catch (error) {
      throw new PipelineError("failed", `R2 upload failed: ${errorMessage(error)}`);
    }
    const pdfUrl = `/file/${encodeIdentifierPath(canonicalKey)}`;
    await updateFulltext(this.db, canonicalKey, {
      fulltext_md: markdown,
      fulltext_source: source,
      fulltext_status: "ready",
      fulltext_error: null,
      pdf_r2_key: r2Key,
      pdf_source_url: pdfSourceUrl,
      pdf_url: pdfUrl,
    });
    return { status: "ready", canonicalKey, markdown, pdfUrl, pdfSource: source };
  }

  private async recordStatus(
    canonicalKey: string,
    status: Exclude<FulltextStatus, "ready">,
    message: string,
    detail: string,
  ): Promise<FulltextResult> {
    await updateFulltext(this.db, canonicalKey, {
      fulltext_md: "",
      fulltext_r2_key: null,
      fulltext_source: "none",
      fulltext_status: status,
      fulltext_error: detail.slice(0, 500),
      pdf_r2_key: null,
      pdf_source_url: null,
      pdf_url: null,
    });
    return { status, canonicalKey, message };
  }

  private async tryAttempt(run: () => Promise<FulltextResult>): Promise<{ result?: FulltextResult; error?: string }> {
    try {
      return { result: await run() };
    } catch (error) {
      if (error instanceof AttemptError) return { error: error.message };
      throw error;
    }
  }

  private async findArxivPreprint(metadata: PaperMetadata): Promise<PaperMetadata | undefined> {
    if (metadata.arxivId) return undefined;
    try {
      const candidates = await this.sources.lookupArxiv({
        ids: {},
        title: metadata.title,
        ...(metadata.authors[0]?.family ? { author: metadata.authors[0].family } : {}),
        ...(metadata.year ? { year: metadata.year } : {}),
      });
      return candidates.find(
        (candidate) =>
          Boolean(candidate.arxivId) &&
          tokenSimilarity(metadata.title, candidate.title) >= 0.9 &&
          firstAuthorMatches(metadata.authors, candidate.authors),
      );
    } catch {
      return undefined;
    }
  }

  private async fetchScinetPage(pageUrl: string): Promise<string> {
    const response = await this.fetchWithDeadline(pageUrl, {
      headers: { Accept: "text/html,application/xhtml+xml", "User-Agent": "CiteHub/0.1" },
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new AttemptError(`HTTP ${response.status} while reading sci-net page`);
    }
    const bytes = await this.readBytes(response, 2 * 1024 * 1024);
    return new TextDecoder().decode(bytes);
  }

  private async cachedThreeGppResult(row: {
    canonical_key: string;
    fulltext_r2_key: string | null;
    pdf_r2_key: string | null;
    pdf_url: string | null;
    abstract: string;
  }): Promise<FulltextResult | undefined> {
    if (!row.fulltext_r2_key || !row.pdf_r2_key) return undefined;
    const object = await this.bucket.get(row.fulltext_r2_key);
    if (!object) return undefined;
    const markdown = new TextDecoder().decode(new Uint8Array(await object.arrayBuffer()));
    return {
      status: "ready",
      canonicalKey: row.canonical_key,
      markdown,
      scope: row.abstract ?? "",
      pdfUrl: row.pdf_url ?? `/file/${encodeIdentifierPath(row.canonical_key)}`,
      pdfSource: "3gpp_docx",
    };
  }

  private async acquireThreeGppFulltext(canonicalKey: string, metadata: PaperMetadata): Promise<FulltextResult> {
    const info = metadata.threeGpp!;
    const archiveUrl =
      metadata.url && /\.zip$/i.test(metadata.url)
        ? metadata.url
        : threeGppArchiveZipUrl(info.number, info.version);
    const response = await this.fetchWithDeadline(archiveUrl, {
      headers: { Accept: "application/zip,application/octet-stream,*/*;q=0.8", "User-Agent": "CiteHub/0.1" },
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new AttemptError(`HTTP ${response.status} while downloading ${archiveUrl}`);
    }
    const zipBytes = await this.readBytes(response, this.maxPdfBytes);
    if (zipBytes.byteLength < 4 || zipBytes[0] !== 0x50 || zipBytes[1] !== 0x4b) {
      throw new AttemptError(`Response from ${archiveUrl} is not a ZIP archive`);
    }
    let parsed: Awaited<ReturnType<typeof parseThreeGppDocxZip>>;
    try {
      parsed = await parseThreeGppDocxZip(zipBytes);
    } catch (error) {
      throw new AttemptError(`3GPP DOCX conversion failed: ${errorMessage(error)}`);
    }
    if (this.remainingMs() <= 0) {
      throw new PipelineError("timeout", "Processing deadline exceeded during 3GPP DOCX conversion");
    }
    const hash = await sha256Hex(canonicalKey);
    const wordKey = `docs/${hash}.docx`;
    const markdownKey = `fulltext/${hash}.md`;
    try {
      await this.bucket.put(wordKey, parsed.docxBytes, {
        httpMetadata: { contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
      });
      await this.bucket.put(markdownKey, new TextEncoder().encode(parsed.markdown), {
        httpMetadata: { contentType: "text/markdown; charset=utf-8" },
      });
    } catch (error) {
      throw new PipelineError("failed", `R2 upload failed: ${errorMessage(error)}`);
    }
    await updateAbstract(this.db, canonicalKey, parsed.scope);
    const pdfUrl = `/file/${encodeIdentifierPath(canonicalKey)}`;
    await updateFulltext(this.db, canonicalKey, {
      fulltext_md: "",
      fulltext_r2_key: markdownKey,
      fulltext_source: "3gpp_docx",
      fulltext_status: "ready",
      fulltext_error: null,
      pdf_r2_key: wordKey,
      pdf_source_url: archiveUrl,
      pdf_url: pdfUrl,
    });
    return {
      status: "ready",
      canonicalKey,
      markdown: parsed.markdown,
      scope: parsed.scope,
      pdfUrl,
      pdfSource: "3gpp_docx",
    };
  }

  /** Ensures the Paper's full text is downloaded, converted, and cached; returns cached results when available. */
  async run(canonicalKey: string): Promise<FulltextResult> {
    let currentKey = canonicalKey;
    try {
      const row = await getPaperByKey(this.db, canonicalKey);
      if (!row) {
        return { status: "unavailable", canonicalKey, message: "Paper not found in the library." };
      }
      if (row.fulltext_status === "scanned") {
        return { status: "scanned", canonicalKey, message: FULLTEXT_STATUS_MESSAGES.scanned };
      }
      let metadata = parsePaperMetadata(row);
      if (metadata.threeGpp) {
        if (row.fulltext_status === "ready") {
          const cached = await this.cachedThreeGppResult(row);
          if (cached) return cached;
        }
        this.deadline = Date.now() + this.timeoutMs;
        await updateFulltext(this.db, currentKey, { fulltext_status: "processing", fulltext_error: null });
        const attempt = await this.tryAttempt(() => this.acquireThreeGppFulltext(currentKey, metadata));
        if (attempt.result) return attempt.result;
        return await this.recordStatus(
          currentKey,
          "failed",
          FULLTEXT_STATUS_MESSAGES.failed,
          attempt.error ?? "3GPP full-text processing failed",
        );
      }
      if (row.fulltext_status === "ready" && row.fulltext_md && row.pdf_r2_key) {
        return {
          status: "ready",
          canonicalKey,
          markdown: row.fulltext_md,
          pdfUrl: row.pdf_url ?? `/file/${encodeIdentifierPath(row.canonical_key)}`,
          pdfSource: row.fulltext_source === "arxiv_html" ? "arxiv_html" : "pdf",
        };
      }

      this.deadline = Date.now() + this.timeoutMs;

      if (!metadata.arxivId) {
        const preprint = await this.findArxivPreprint(metadata);
        const arxivId = preprint?.arxivId ? normalizeArxivId(preprint.arxivId) : undefined;
        if (preprint && arxivId) {
          metadata = {
            ...metadata,
            arxivId,
            primaryClass: metadata.primaryClass ?? preprint.primaryClass,
            abstract: metadata.abstract ?? preprint.abstract,
            oaPdfUrl: metadata.oaPdfUrl ?? preprint.oaPdfUrl,
          };
          const saved = await savePaper(this.db, metadata);
          metadata = saved.metadata;
          currentKey = saved.canonicalKey;
        }
      }

      await updateFulltext(this.db, currentKey, { fulltext_status: "processing", fulltext_error: null });

      let lastError: string | undefined;

      if (metadata.arxivId) {
        const arxivId = normalizeArxivId(metadata.arxivId);
        if (arxivId) {
          const attempt = await this.tryAttempt(async () => {
            const pdfUrl = `https://arxiv.org/pdf/${arxivId}`;
            const pdf = await this.downloadPdf(pdfUrl);
            const scanned = await this.checkScanned(pdf, currentKey);
            if (scanned) return scanned;
            const htmlMarkdown = await this.fetchArxivHtmlMarkdown(arxivId);
            const markdown = htmlMarkdown ?? (await this.convertPdf(pdf));
            return await this.storeReady(currentKey, pdf, pdfUrl, markdown, htmlMarkdown ? "arxiv_html" : "pdf");
          });
          if (attempt.result) return attempt.result;
          lastError = attempt.error ?? lastError;
        }
      }

      let oaPdfUrl = metadata.oaPdfUrl;
      if (!oaPdfUrl && metadata.doi) {
        try {
          const candidates = await this.sources.lookupOpenAlex({
            ids: { doi: metadata.doi },
            title: metadata.title,
            ...(metadata.authors[0]?.family ? { author: metadata.authors[0].family } : {}),
            ...(metadata.year ? { year: metadata.year } : {}),
          });
          oaPdfUrl = candidates.find((candidate) => candidate.oaPdfUrl)?.oaPdfUrl;
        } catch {
          // OpenAlex lookup is best-effort; continue to the next source.
        }
      }
      if (oaPdfUrl) {
        const pdfUrl = oaPdfUrl;
        const attempt = await this.tryAttempt(async () => {
          const pdf = await this.downloadPdf(pdfUrl);
          const scanned = await this.checkScanned(pdf, currentKey);
          if (scanned) return scanned;
          const markdown = await this.convertPdf(pdf);
          return await this.storeReady(currentKey, pdf, pdfUrl, markdown, "pdf");
        });
        if (attempt.result) return attempt.result;
        lastError = attempt.error ?? lastError;
      }

      if (this.scinetEnabled && metadata.doi) {
        const doi = metadata.doi;
        const attempt = await this.tryAttempt(async () => {
          const pageUrl = `https://sci-net.xyz/${doi}`;
          const html = await this.fetchScinetPage(pageUrl);
          const pdfUrl = extractScinetPdfUrl(html, pageUrl);
          if (!pdfUrl) throw new AttemptError("No PDF link found on sci-net page");
          const pdf = await this.downloadPdf(pdfUrl);
          const scanned = await this.checkScanned(pdf, currentKey);
          if (scanned) return scanned;
          const markdown = await this.convertPdf(pdf);
          return await this.storeReady(currentKey, pdf, pdfUrl, markdown, "pdf");
        });
        if (attempt.result) return attempt.result;
        lastError = attempt.error ?? lastError;
      }

      if (lastError) {
        return await this.recordStatus(currentKey, "failed", FULLTEXT_STATUS_MESSAGES.failed, lastError);
      }
      return await this.recordStatus(currentKey, "unavailable", FULLTEXT_STATUS_MESSAGES.unavailable, "No PDF source was available.");
    } catch (error) {
      if (error instanceof PipelineError) {
        return await this.recordStatus(currentKey, error.status, FULLTEXT_STATUS_MESSAGES[error.status], error.message);
      }
      return await this.recordStatus(currentKey, "failed", FULLTEXT_STATUS_MESSAGES.failed, errorMessage(error));
    }
  }
}
