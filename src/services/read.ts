import { parsePaperMetadata, resolvePaper, type PaperRow } from "../db/repository";
import { buildPaperUri, encodeIdentifierPath } from "../domain/identifiers";
import type { ReadingLevel } from "../domain/types";
import type { FulltextResult } from "./fulltext";

export interface FulltextProvider {
  ensureFulltext(canonicalKey: string): Promise<FulltextResult>;
}

export interface ResourceContent {
  [key: string]: unknown;
  uri: string;
  mimeType: string;
  text: string;
}

export interface ReadResourceResult {
  [key: string]: unknown;
  contents: ResourceContent[];
}

function absoluteFileUrl(origin: string, pathOrUrl: string | undefined, fallbackKey: string): string {
  const raw = pathOrUrl?.trim() || `/file/${encodeIdentifierPath(fallbackKey)}`;
  if (/^https?:\/\//i.test(raw)) return raw;
  const base = origin.replace(/\/+$/, "");
  return `${base}${raw.startsWith("/") ? raw : `/${raw}`}`;
}

function ambiguousMessage(rows: PaperRow[]): string {
  const candidates = rows.map((row) => row.doi ?? row.arxiv_id ?? row.canonical_key).join(", ");
  return `Ambiguous citation key: resolves to multiple papers (${candidates}). Use a DOI, arXiv ID, or 3GPP reference instead.`;
}

/** Reads abs/bibtex strictly from D1; fulltext/pdf go through the injected full-text provider. */
export async function readPaperResource(
  db: D1Database,
  identifier: string,
  level: ReadingLevel,
  origin: string,
  fulltextProvider: FulltextProvider,
): Promise<ReadResourceResult> {
  const resolved = await resolvePaper(db, identifier);
  if (resolved.ambiguous && resolved.ambiguous.length > 1) {
    throw new Error(ambiguousMessage(resolved.ambiguous));
  }
  const paper = resolved.paper;
  if (!paper) throw new Error(`Paper not found: ${identifier}`);

  const uriFor = (readingLevel: ReadingLevel) => buildPaperUri(paper.canonical_key, readingLevel);
  const metadata = parsePaperMetadata(paper);

  if (level === "abs") {
    if (metadata.threeGpp) {
      if ((paper.abstract ?? "").trim() || paper.fulltext_status === "ready") {
        return {
          contents: [{ uri: uriFor("abs"), mimeType: "text/plain", text: paper.abstract ?? "" }],
        };
      }
      const result = await fulltextProvider.ensureFulltext(paper.canonical_key);
      if (result.status === "ready") {
        return {
          contents: [{ uri: uriFor("abs"), mimeType: "text/plain", text: result.scope ?? "" }],
        };
      }
      return {
        contents: [{ uri: uriFor("abs"), mimeType: "text/plain", text: result.message ?? "Full text is not available." }],
      };
    }
    return {
      contents: [{ uri: uriFor("abs"), mimeType: "text/plain", text: paper.abstract ?? "" }],
    };
  }
  if (level === "bibtex") {
    return {
      contents: [{ uri: uriFor("bibtex"), mimeType: "text/plain", text: paper.bibtex }],
    };
  }

  const result = await fulltextProvider.ensureFulltext(paper.canonical_key);

  if (level === "fulltext") {
    if (result.status === "ready") {
      return {
        contents: [{ uri: uriFor("fulltext"), mimeType: "text/markdown", text: result.markdown ?? "" }],
      };
    }
    return {
      contents: [{ uri: uriFor("fulltext"), mimeType: "text/plain", text: result.message ?? "Full text is not available." }],
    };
  }

  const payload =
    result.status === "ready"
      ? { status: "ready", url: absoluteFileUrl(origin, result.pdfUrl, paper.canonical_key) }
      : { status: result.status, message: result.message ?? "PDF is not available." };
  return {
    contents: [{ uri: uriFor("pdf"), mimeType: "application/json", text: JSON.stringify(payload) }],
  };
}
