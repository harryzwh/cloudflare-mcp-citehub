import type { ReadingLevel } from "./types";

export const READING_LEVELS: ReadingLevel[] = ["abs", "fulltext", "bibtex", "pdf"];

function safeDecode(input: string): string {
  try {
    return decodeURIComponent(input);
  } catch {
    return input;
  }
}

/** Normalizes a DOI to bare lowercase form (no resolver URL or "doi:" prefix). */
export function normalizeDoi(input: string): string | undefined {
  let value = input.trim();
  value = safeDecode(value);
  value = value.replace(/^doi:\s*/i, "").replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "");
  value = value.replace(/[.,;]+$/, "").trim().toLowerCase();
  return /^10\.\d{4,9}\/\S+$/.test(value) ? value : undefined;
}

/** Extracts an arXiv ID from an arXiv DOI (10.48550/arXiv.<id>). */
export function canonicalArxivFromDoi(input: string): string | undefined {
  const normalized = normalizeDoi(input) ?? input.trim().toLowerCase().replace(/^doi:\s*/i, "");
  const match = /^10\.48550\/arxiv\.(.+)$/i.exec(normalized);
  if (!match) return undefined;
  return normalizeArxivId(match[1]!);
}

/** Normalizes arXiv IDs from URLs, "arXiv:" prefixes, and versioned forms. */
export function normalizeArxivId(input: string): string | undefined {
  const trimmed = input.trim();
  const fromDoi = /^10\.48550\/arxiv\./i.test(trimmed) || /^https?:\/\/(?:dx\.)?doi\.org\/10\.48550\/arxiv\./i.test(trimmed)
    ? canonicalArxivFromDoi(trimmed)
    : undefined;
  if (fromDoi) return fromDoi;

  let value = trimmed.replace(/^arxiv:\s*/i, "");
  value = value.replace(/^https?:\/\/arxiv\.org\/(?:abs|pdf|html)\//i, "");
  value = safeDecode(value).replace(/[?#].*$/, "").replace(/\.pdf$/i, "").replace(/v\d+$/i, "").trim();
  if (/^\d{4}\.\d{4,5}$/.test(value)) return value;
  if (/^[a-z-]+(?:\.[a-z]{2})?\/\d{7}$/i.test(value)) return value.toLowerCase();
  return undefined;
}

export function normalizePmid(input: string): string | undefined {
  const value = input.trim().replace(/^pmid:\s*/i, "");
  return /^\d{1,12}$/.test(value) ? value : undefined;
}

export function buildPaperUri(identifier: string, level: ReadingLevel): string {
  return `paper://${identifier}/${level}`;
}

/** Parses paper://<identifier>/<level>; raw slashes in the identifier are preserved. */
export function parsePaperUri(uri: string): { identifier: string; level: ReadingLevel } {
  const trimmed = uri.trim();
  if (!/^paper:\/\//i.test(trimmed)) {
    throw new Error("Resource URI must start with paper://");
  }
  const rest = trimmed.slice("paper://".length);
  const lastSlash = rest.lastIndexOf("/");
  if (lastSlash <= 0 || lastSlash === rest.length - 1) {
    throw new Error("Resource URI must include an identifier and a reading level");
  }
  const rawIdentifier = rest.slice(0, lastSlash);
  const rawLevel = rest.slice(lastSlash + 1).toLowerCase();
  if (!READING_LEVELS.includes(rawLevel as ReadingLevel)) {
    throw new Error(`Unsupported reading level: ${rawLevel}`);
  }
  const identifier = safeDecode(rawIdentifier).trim();
  if (!identifier) throw new Error("Resource URI identifier is empty");
  return { identifier, level: rawLevel as ReadingLevel };
}

/** Encodes an identifier for the /file path while keeping DOI slashes readable. */
export function encodeIdentifierPath(identifier: string): string {
  return identifier
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

export function buildFileUrl(origin: string, identifier: string): string {
  return `${origin.replace(/\/+$/, "")}/file/${encodeIdentifierPath(identifier)}`;
}
