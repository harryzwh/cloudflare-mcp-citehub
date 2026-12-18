import { buildBibtex } from "../domain/bibtex";
import { generateCitationKey } from "../domain/citation-key";
import { canonicalArxivFromDoi, normalizeArxivId, normalizeDoi, normalizePmid } from "../domain/identifiers";
import {
  canonicalThreeGppKey,
  formatThreeGppVersion,
  parseThreeGppSpecReference,
  parseThreeGppVersion,
  threeGppCitationKey,
  threeGppIdentifierNormalized,
  threeGppIdentifierValue,
} from "../domain/threegpp";
import type { Author, PaperMetadata } from "../domain/types";

export interface PaperRow {
  canonical_key: string;
  citation_key: string;
  title: string;
  authors_json: string;
  year: number | null;
  venue: string | null;
  abstract: string;
  bibtex: string;
  entry_type: string;
  doi: string | null;
  arxiv_id: string | null;
  pmid: string | null;
  openalex_id: string | null;
  semantic_scholar_id: string | null;
  fulltext_md: string;
  fulltext_r2_key: string | null;
  fulltext_source: string;
  fulltext_status: string;
  fulltext_error: string | null;
  pdf_r2_key: string | null;
  pdf_source_url: string | null;
  pdf_url: string | null;
  metadata_json: string;
  created_at: string;
  updated_at: string;
}

export interface FulltextPatch {
  fulltext_md?: string;
  fulltext_r2_key?: string | null;
  fulltext_source?: string;
  fulltext_status?: string;
  fulltext_error?: string | null;
  pdf_r2_key?: string | null;
  pdf_source_url?: string | null;
  pdf_url?: string | null;
}

export interface SavedPaper {
  canonicalKey: string;
  citationKey: string;
  bibtex: string;
  metadata: PaperMetadata;
}

export interface SavePaperOptions {
  preferredCitationKey?: string;
  /** When true (validate), source metadata replaces stale bibliographic fields instead of filling them from the old row. */
  replaceMetadata?: boolean;
  now?: Date;
}

interface IdentifierValue {
  type: string;
  value: string;
  normalized: string;
}

function decodeSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function metadataIdentifiers(metadata: PaperMetadata): IdentifierValue[] {
  const ids: IdentifierValue[] = [];
  const add = (type: string, raw: string | undefined, normalized: string | undefined) => {
    if (!raw || !normalized) return;
    if (ids.some((item) => item.type === type && item.normalized === normalized)) return;
    ids.push({ type, value: normalized, normalized });
  };
  const doi = metadata.doi ? normalizeDoi(metadata.doi) : undefined;
  if (doi && !doi.startsWith("10.48550/arxiv.")) add("doi", metadata.doi, doi);
  const arxiv = metadata.arxivId ? normalizeArxivId(metadata.arxivId) : doi ? normalizeArxivId(doi) : undefined;
  add("arxiv", metadata.arxivId ?? arxiv, arxiv);
  add("pmid", metadata.pmid, metadata.pmid ? normalizePmid(metadata.pmid) : undefined);
  if (metadata.openalexId) {
    const normalized = metadata.openalexId.replace(/^https?:\/\/openalex\.org\//i, "").trim();
    if (normalized) add("openalex", metadata.openalexId, normalized);
  }
  if (metadata.semanticScholarId) add("semantic_scholar", metadata.semanticScholarId, metadata.semanticScholarId.trim());
  if (metadata.threeGpp) {
    const { type, number, version } = metadata.threeGpp;
    add(
      "3gpp",
      threeGppIdentifierValue(type, number, version),
      threeGppIdentifierNormalized(number, version),
    );
  }
  return ids;
}

function normalizeLookupIdentifiers(input: string): IdentifierValue[] {
  const decoded = decodeSafe(input.trim());
  const candidates: IdentifierValue[] = [];
  const add = (type: string, normalized: string | undefined, value = decoded) => {
    if (!normalized) return;
    if (candidates.some((c) => c.type === type && c.normalized === normalized)) return;
    candidates.push({ type, value, normalized });
  };
  const doi = normalizeDoi(decoded);
  if (doi) add("doi", doi);
  const arxiv = normalizeArxivId(decoded);
  if (arxiv) add("arxiv", arxiv);
  const pmid = normalizePmid(decoded);
  if (pmid) add("pmid", pmid);
  const openAlex = /^W\d+$/i.exec(decoded)?.[0]?.toUpperCase();
  if (openAlex) add("openalex", openAlex);
  if (/^bibtex:[0-9a-f]+$/i.test(decoded)) add("bibtex", decoded.toLowerCase());
  const threeGpp = parseThreeGppSpecReference(decoded);
  if (threeGpp?.version) add("3gpp", threeGppIdentifierNormalized(threeGpp.number, threeGpp.version));
  return candidates;
}

async function allRows<T>(db: D1Database, sql: string, ...params: unknown[]): Promise<T[]> {
  const result = await db.prepare(sql).bind(...params).all<T>();
  return result.results ?? [];
}

async function firstRow<T>(db: D1Database, sql: string, ...params: unknown[]): Promise<T | null> {
  return await db.prepare(sql).bind(...params).first<T>();
}

function canonicalCandidateKeys(input: string): string[] {
  const decoded = decodeSafe(input.trim());
  const keys = new Set<string>([input.trim(), decoded]);
  const doi = normalizeDoi(decoded);
  if (doi) keys.add(doi);
  const arxiv = normalizeArxivId(decoded);
  if (arxiv) keys.add(arxiv);
  if (/^bibtex:/i.test(decoded)) keys.add(decoded.toLowerCase());
  return Array.from(keys).filter(Boolean);
}

export async function getPaperByKey(db: D1Database, canonicalKey: string): Promise<PaperRow | undefined> {
  const row = await firstRow<PaperRow>(db, "SELECT * FROM papers WHERE canonical_key = ?", canonicalKey);
  return row ?? undefined;
}

/** Resolves a DOI, arXiv ID, bibtex hash, or citation key to a single stored Paper. */
export async function resolvePaper(
  db: D1Database,
  identifier: string,
): Promise<{ paper?: PaperRow; ambiguous?: PaperRow[] }> {
  const raw = identifier.trim();
  if (!raw) return {};

  const keys = canonicalCandidateKeys(raw);
  if (keys.length > 0) {
    const placeholders = keys.map(() => "?").join(",");
    const rows = await allRows<PaperRow>(db, `SELECT * FROM papers WHERE canonical_key IN (${placeholders})`, ...keys);
    if (rows.length === 1) return { paper: rows[0]! };
    if (rows.length > 1) {
      const exact = rows.find((row) => row.canonical_key === raw || row.canonical_key === decodeSafe(raw));
      if (exact) return { paper: exact };
    }
  }

  const candidates = normalizeLookupIdentifiers(raw);
  if (candidates.length > 0) {
    const clauses = candidates.map(() => "(i.type = ? AND i.normalized_value = ?)").join(" OR ");
    const params = candidates.flatMap((c) => [c.type, c.normalized]);
    const rows = await allRows<PaperRow>(
      db,
      `SELECT DISTINCT p.* FROM paper_identifiers i JOIN papers p ON p.canonical_key = i.paper_key WHERE ${clauses}`,
      ...params,
    );
    if (rows.length === 1) return { paper: rows[0]! };
    if (rows.length > 1) {
      // Prefer a DOI row over an arXiv row when legacy data has duplicate identifiers.
      const preferred = rows.find((row) => row.canonical_key === candidates.find((c) => c.type === "doi")?.normalized)
        ?? rows.find((row) => row.canonical_key === candidates.find((c) => c.type === "arxiv")?.normalized)
        ?? rows[0];
      return { paper: preferred };
    }
  }

  const decoded = decodeSafe(raw);
  const byCitationKey = await allRows<PaperRow>(
    db,
    "SELECT * FROM papers WHERE citation_key = ? OR citation_key = ?",
    raw,
    decoded,
  );
  if (byCitationKey.length === 1) return { paper: byCitationKey[0]! };
  if (byCitationKey.length > 1) return { ambiguous: byCitationKey };

  return {};
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function fallbackCanonicalKey(metadata: PaperMetadata): Promise<string> {
  const placeholder = buildBibtex(metadata, "citehub");
  const hash = await sha256Hex(placeholder);
  return `bibtex:${hash.slice(0, 16)}`;
}

function suffixForIndex(index: number): string {
  let n = index;
  let suffix = "";
  do {
    suffix = String.fromCharCode(97 + (n % 26)) + suffix;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return suffix;
}

async function findAvailableCitationKey(base: string, isTaken: (key: string) => Promise<boolean>): Promise<string> {
  if (!(await isTaken(base))) return base;
  for (let i = 0; ; i++) {
    const candidate = `${base}${suffixForIndex(i)}`;
    if (!(await isTaken(candidate))) return candidate;
  }
}

function sanitizeCitationKey(key: string): string {
  return key.trim().replace(/[\s,{}()]/g, "_");
}

function fillMissingString(incoming: string | undefined, existing: string | undefined): string | undefined {
  return incoming?.trim() ? incoming : existing?.trim() ? existing : undefined;
}

/** Merges incoming metadata with an existing Paper, never downgrading a published record to a preprint. */
function mergeWithExisting(existing: PaperMetadata | undefined, incoming: PaperMetadata): PaperMetadata {
  if (!existing) return incoming;

  if (incoming.isPreprint && !existing.isPreprint) {
    return {
      ...existing,
      arxivId: fillMissingString(existing.arxivId, incoming.arxivId),
      abstract: fillMissingString(existing.abstract, incoming.abstract),
      oaPdfUrl: fillMissingString(existing.oaPdfUrl, incoming.oaPdfUrl),
      primaryClass: fillMissingString(existing.primaryClass, incoming.primaryClass),
      pmid: fillMissingString(existing.pmid, incoming.pmid),
      citationCount: existing.citationCount ?? incoming.citationCount,
    };
  }

  const merged: PaperMetadata = {
    ...existing,
    ...incoming,
    authors: incoming.authors.length > 0 ? incoming.authors : existing.authors,
    title: incoming.title.trim() ? incoming.title : existing.title,
    isPreprint: incoming.isPreprint,
    source: incoming.source,
  };
  const optionalKeys: Array<keyof PaperMetadata> = [
    "year", "month", "journal", "booktitle", "volume", "number", "pages", "publisher", "address", "edition",
    "series", "school", "institution", "doi", "arxivId", "pmid", "openalexId", "semanticScholarId",
    "abstract", "url", "isbn", "issn", "primaryClass", "citationCount", "oaPdfUrl", "threeGpp",
    "alternativeTitles",
  ];
  for (const key of optionalKeys) {
    if ((merged as unknown as Record<string, unknown>)[key] === undefined) {
      (merged as unknown as Record<string, unknown>)[key] = (existing as unknown as Record<string, unknown>)[key];
    }
  }
  return merged;
}

function normalizeMetadataIdentifiers(metadata: PaperMetadata): PaperMetadata {
  const next: PaperMetadata = { ...metadata };
  if (next.doi) {
    const normalizedDoi = normalizeDoi(next.doi);
    const arxivFromDoi = normalizedDoi ? canonicalArxivFromDoi(normalizedDoi) : undefined;
    if (arxivFromDoi) {
      next.arxivId = next.arxivId ?? arxivFromDoi;
      delete next.doi;
    } else if (normalizedDoi) {
      next.doi = normalizedDoi;
    } else {
      delete next.doi;
    }
  }
  if (next.arxivId) {
    const normalizedArxiv = normalizeArxivId(next.arxivId);
    if (normalizedArxiv) next.arxivId = normalizedArxiv;
    else delete next.arxivId;
  }
  if (next.pmid) {
    const normalizedPmid = normalizePmid(next.pmid);
    if (normalizedPmid) next.pmid = normalizedPmid;
    else delete next.pmid;
  }
  if (next.threeGpp) {
    const parsedVersion = parseThreeGppVersion(next.threeGpp.version);
    if (parsedVersion) {
      next.threeGpp = {
        ...next.threeGpp,
        version: formatThreeGppVersion(parsedVersion),
      };
    }
  }
  return next;
}

function parseExistingMetadata(row: PaperRow | undefined): PaperMetadata | undefined {
  if (!row) return undefined;
  try {
    const parsed = JSON.parse(row.metadata_json) as PaperMetadata;
    if (parsed && typeof parsed === "object" && typeof parsed.title === "string") {
      return {
        ...parsed,
        authors: Array.isArray(parsed.authors) ? (parsed.authors as Author[]) : JSON.parse(row.authors_json),
      };
    }
  } catch {
    // Fall back to columns below when metadata_json is missing or legacy.
  }
  return {
    title: row.title,
    authors: JSON.parse(row.authors_json) as Author[],
    entryType: row.entry_type as PaperMetadata["entryType"],
    source: "openalex",
    isPreprint: row.fulltext_status === "scanned" ? false : row.arxiv_id !== null && row.doi === null,
    ...(row.year !== null ? { year: row.year } : {}),
    ...(row.abstract ? { abstract: row.abstract } : {}),
    ...(row.doi ? { doi: row.doi } : {}),
    ...(row.arxiv_id ? { arxivId: row.arxiv_id } : {}),
    ...(row.pmid ? { pmid: row.pmid } : {}),
    ...(row.openalex_id ? { openalexId: row.openalex_id } : {}),
    ...(row.semantic_scholar_id ? { semanticScholarId: row.semantic_scholar_id } : {}),
  };
}

function rowQuality(row: PaperRow): number {
  if (row.fulltext_status === "ready" && row.fulltext_md) return 4;
  if (row.pdf_r2_key) return 3;
  if (row.fulltext_status !== "none") return 2;
  return 1;
}

function keyPriority(key: string): number {
  if (key.startsWith("10.")) return 3;
  if (!key.startsWith("bibtex:")) return 2;
  return 1;
}

function deriveVenue(metadata: PaperMetadata): string | undefined {
  return (
    metadata.journal ??
    metadata.booktitle ??
    metadata.school ??
    metadata.institution ??
    metadata.publisher ??
    undefined
  );
}

function metadataFromRowForPatch(row: PaperRow): PaperMetadata | undefined {
  return parseExistingMetadata(row);
}

/** Inserts or updates a Paper, merging identifiers, alias keys, and preserved full-text state. */
export async function savePaper(
  db: D1Database,
  rawIncomingMetadata: PaperMetadata,
  options: SavePaperOptions = {},
): Promise<SavedPaper> {
  const incomingMetadata = normalizeMetadataIdentifiers(rawIncomingMetadata);
  const now = (options.now ?? new Date()).toISOString();
  const incomingIds = metadataIdentifiers(incomingMetadata);
  const explicitKey = incomingMetadata.doi
    ? normalizeDoi(incomingMetadata.doi)
    : incomingMetadata.arxivId
      ? normalizeArxivId(incomingMetadata.arxivId)
      : incomingMetadata.threeGpp
        ? canonicalThreeGppKey(incomingMetadata.threeGpp.number, incomingMetadata.threeGpp.version)
        : undefined;
  const fallbackKey = explicitKey ? undefined : await fallbackCanonicalKey(incomingMetadata);

  const found = new Map<string, PaperRow>();
  const lookupKeys = [explicitKey, fallbackKey].filter((key): key is string => Boolean(key));
  for (const key of lookupKeys) {
    const row = await getPaperByKey(db, key);
    if (row) found.set(row.canonical_key, row);
  }
  if (incomingIds.length > 0) {
    const clauses = incomingIds.map(() => "(i.type = ? AND i.normalized_value = ?)").join(" OR ");
    const params = incomingIds.flatMap((id) => [id.type, id.normalized]);
    const rows = await allRows<PaperRow>(
      db,
      `SELECT DISTINCT p.* FROM paper_identifiers i JOIN papers p ON p.canonical_key = i.paper_key WHERE ${clauses}`,
      ...params,
    );
    for (const row of rows) found.set(row.canonical_key, row);
  }
  const existingRows = Array.from(found.values());

  let targetKey: string;
  if (explicitKey) {
    targetKey = explicitKey;
  } else if (existingRows.length > 0) {
    const bestExistingKey = [...existingRows].sort((a, b) => keyPriority(b.canonical_key) - keyPriority(a.canonical_key))[0]!.canonical_key;
    targetKey = bestExistingKey;
  } else {
    targetKey = fallbackKey!;
  }

  const existingTarget = existingRows.find((row) => row.canonical_key === targetKey);
  const orderedExisting = [...existingRows].sort((a, b) => rowQuality(b) - rowQuality(a));
  const existingWithFulltext =
    existingRows.find((row) => row.fulltext_status === "ready" && (row.fulltext_md || row.fulltext_r2_key)) ??
    existingTarget ??
    orderedExisting[0];
  const existingWithPdf = existingRows.find((row) => row.pdf_r2_key) ?? existingWithFulltext;
  const baseExisting = existingTarget ?? existingWithFulltext ?? orderedExisting[0];
  const existingMetadata = parseExistingMetadata(baseExisting);
  let mergedMetadata: PaperMetadata;
  if (options.replaceMetadata && existingMetadata) {
    mergedMetadata = normalizeMetadataIdentifiers({
      ...incomingMetadata,
      abstract: fillMissingString(incomingMetadata.abstract, existingMetadata.abstract),
      doi: fillMissingString(incomingMetadata.doi, existingMetadata.doi),
      arxivId: fillMissingString(incomingMetadata.arxivId, existingMetadata.arxivId),
      pmid: fillMissingString(incomingMetadata.pmid, existingMetadata.pmid),
      openalexId: fillMissingString(incomingMetadata.openalexId, existingMetadata.openalexId),
      semanticScholarId: fillMissingString(incomingMetadata.semanticScholarId, existingMetadata.semanticScholarId),
      oaPdfUrl: fillMissingString(incomingMetadata.oaPdfUrl, existingMetadata.oaPdfUrl),
      primaryClass: fillMissingString(incomingMetadata.primaryClass, existingMetadata.primaryClass),
    });
  } else {
    mergedMetadata = normalizeMetadataIdentifiers(mergeWithExisting(existingMetadata, incomingMetadata));
  }

  const excludedKeys = new Set(existingRows.map((row) => row.canonical_key));
  const isTaken = async (key: string): Promise<boolean> => {
    const row = await firstRow<{ canonical_key: string }>(db, "SELECT canonical_key FROM papers WHERE citation_key = ?", key);
    return row !== null && !excludedKeys.has(row.canonical_key);
  };

  let baseCitationKey: string;
  if (options.preferredCitationKey?.trim()) {
    baseCitationKey = sanitizeCitationKey(options.preferredCitationKey) || generateCitationKey(mergedMetadata);
  } else if (existingRows.length > 0) {
    const keySource = existingTarget ?? existingWithFulltext ?? existingRows[0]!;
    baseCitationKey = keySource.citation_key;
  } else if (mergedMetadata.threeGpp) {
    baseCitationKey = threeGppCitationKey(mergedMetadata.threeGpp.number, mergedMetadata.threeGpp.version);
  } else {
    baseCitationKey = generateCitationKey(mergedMetadata);
  }
  const citationKey = await findAvailableCitationKey(baseCitationKey, isTaken);
  const bibtex = buildBibtex(mergedMetadata, citationKey);

  const createdCandidates = existingRows.map((row) => row.created_at).filter(Boolean).sort();
  const createdAt = createdCandidates[0] ?? now;

  const venue = deriveVenue(mergedMetadata);
  const identifiers = metadataIdentifiers(mergedMetadata);
  const authorsJson = JSON.stringify(mergedMetadata.authors);
  const metadataJson = JSON.stringify(mergedMetadata);

  const oldRows = existingRows.filter((row) => row.canonical_key !== targetKey);
  const carriedIdentifiers: IdentifierValue[] = [];
  if (oldRows.length > 0) {
    const oldKeys = oldRows.map((row) => row.canonical_key);
    const placeholders = oldKeys.map(() => "?").join(",");
    const rows = await allRows<{ type: string; value: string; normalized_value: string }>(
      db,
      `SELECT type, value, normalized_value FROM paper_identifiers WHERE paper_key IN (${placeholders})`,
      ...oldKeys,
    );
    for (const row of rows) {
      carriedIdentifiers.push({ type: row.type, value: row.value, normalized: row.normalized_value });
    }
  }

  const statements: D1PreparedStatement[] = [];

  // Remove merged-away papers first: this frees their unique citation keys and cascades identifier rows.
  for (const oldRow of oldRows) {
    statements.push(db.prepare("DELETE FROM papers WHERE canonical_key = ?").bind(oldRow.canonical_key));
  }

  statements.push(
    db.prepare(
      `INSERT INTO papers (
        canonical_key, citation_key, title, authors_json, year, venue, abstract, bibtex, entry_type,
        doi, arxiv_id, pmid, openalex_id, semantic_scholar_id,
        fulltext_md, fulltext_r2_key, fulltext_source, fulltext_status, fulltext_error, pdf_r2_key, pdf_source_url, pdf_url,
        metadata_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(canonical_key) DO UPDATE SET
        citation_key = excluded.citation_key,
        title = excluded.title,
        authors_json = excluded.authors_json,
        year = excluded.year,
        venue = excluded.venue,
        abstract = excluded.abstract,
        bibtex = excluded.bibtex,
        entry_type = excluded.entry_type,
        doi = excluded.doi,
        arxiv_id = excluded.arxiv_id,
        pmid = excluded.pmid,
        openalex_id = excluded.openalex_id,
        semantic_scholar_id = excluded.semantic_scholar_id,
        fulltext_md = excluded.fulltext_md,
        fulltext_r2_key = excluded.fulltext_r2_key,
        fulltext_source = excluded.fulltext_source,
        fulltext_status = excluded.fulltext_status,
        fulltext_error = excluded.fulltext_error,
        pdf_r2_key = excluded.pdf_r2_key,
        pdf_source_url = excluded.pdf_source_url,
        pdf_url = excluded.pdf_url,
        metadata_json = excluded.metadata_json,
        updated_at = excluded.updated_at`,
    ).bind(
      targetKey,
      citationKey,
      mergedMetadata.title,
      authorsJson,
      mergedMetadata.year ?? null,
      venue ?? null,
      mergedMetadata.abstract ?? "",
      bibtex,
      mergedMetadata.entryType,
      mergedMetadata.doi ?? null,
      mergedMetadata.arxivId ?? null,
      mergedMetadata.pmid ?? null,
      mergedMetadata.openalexId ?? null,
      mergedMetadata.semanticScholarId ?? null,
      existingWithFulltext?.fulltext_md ?? "",
      existingWithFulltext?.fulltext_r2_key ?? null,
      existingWithFulltext?.fulltext_source ?? "none",
      existingWithFulltext?.fulltext_status ?? "none",
      existingWithFulltext?.fulltext_error ?? null,
      existingWithPdf?.pdf_r2_key ?? null,
      existingWithPdf?.pdf_source_url ?? null,
      existingWithPdf?.pdf_url ?? null,
      metadataJson,
      createdAt,
      now,
    ),
  );

  for (const oldRow of oldRows) {
    statements.push(
      db.prepare(
        "INSERT OR IGNORE INTO paper_identifiers (paper_key, type, value, normalized_value, created_at) VALUES (?, 'legacy', ?, ?, ?)",
      ).bind(targetKey, oldRow.canonical_key, oldRow.canonical_key, now),
    );
  }

  for (const id of [...carriedIdentifiers, ...identifiers]) {
    statements.push(
      db.prepare(
        `INSERT INTO paper_identifiers (paper_key, type, value, normalized_value, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(type, normalized_value) DO UPDATE SET paper_key = excluded.paper_key, value = excluded.value`,
      ).bind(targetKey, id.type, id.value, id.normalized, now),
    );
  }
  if (targetKey.startsWith("bibtex:")) {
    statements.push(
      db.prepare(
        `INSERT INTO paper_identifiers (paper_key, type, value, normalized_value, created_at)
         VALUES (?, 'bibtex', ?, ?, ?)
         ON CONFLICT(type, normalized_value) DO UPDATE SET paper_key = excluded.paper_key`,
      ).bind(targetKey, targetKey, targetKey, now),
    );
  }

  await db.batch(statements);
  return { canonicalKey: targetKey, citationKey, bibtex, metadata: mergedMetadata };
}

/** Lists cached papers newest-first; returns only the fields allowed by the list tool contract. */
export async function listPapers(
  db: D1Database,
  limit: number,
  offset: number,
): Promise<Array<{ bibtex: string; abstract: string }>> {
  const result = await db
    .prepare("SELECT bibtex, abstract FROM papers ORDER BY updated_at DESC, canonical_key ASC LIMIT ? OFFSET ?")
    .bind(limit, offset)
    .all<{ bibtex: string; abstract: string }>();
  return (result.results ?? []).map((row) => ({ bibtex: row.bibtex, abstract: row.abstract }));
}

const FULLTEXT_PATCH_COLUMNS = new Set([
  "fulltext_md",
  "fulltext_r2_key",
  "fulltext_source",
  "fulltext_status",
  "fulltext_error",
  "pdf_r2_key",
  "pdf_source_url",
  "pdf_url",
]);

/** Updates full-text/PDF state for a Paper. */
export async function updateFulltext(
  db: D1Database,
  canonicalKey: string,
  patch: FulltextPatch,
  now = new Date(),
): Promise<void> {
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [key, value] of Object.entries(patch)) {
    if (!FULLTEXT_PATCH_COLUMNS.has(key)) continue;
    sets.push(`${key} = ?`);
    params.push(value ?? null);
  }
  sets.push("updated_at = ?");
  params.push(now.toISOString());
  params.push(canonicalKey);
  await db.prepare(`UPDATE papers SET ${sets.join(", ")} WHERE canonical_key = ?`).bind(...params).run();
}

/** Stores the 3GPP scope/abstract on a Paper and keeps metadata_json in sync. */
export async function updateAbstract(
  db: D1Database,
  canonicalKey: string,
  abstract: string,
  now = new Date(),
): Promise<void> {
  const row = await getPaperByKey(db, canonicalKey);
  if (!row) return;
  let metadataJson = row.metadata_json;
  try {
    const parsed = JSON.parse(metadataJson) as Record<string, unknown>;
    if (parsed && typeof parsed === "object") {
      parsed.abstract = abstract;
      metadataJson = JSON.stringify(parsed);
    }
  } catch {
    // Keep the existing metadata JSON when it cannot be parsed.
  }
  await db
    .prepare("UPDATE papers SET abstract = ?, metadata_json = ?, updated_at = ? WHERE canonical_key = ?")
    .bind(abstract, metadataJson, now.toISOString(), canonicalKey)
    .run();
}

/** Parses a PaperRow's stored metadata (used by the full-text pipeline). */
export function parsePaperMetadata(row: PaperRow): PaperMetadata {
  try {
    const parsed = JSON.parse(row.metadata_json) as PaperMetadata;
    if (parsed && typeof parsed === "object" && typeof parsed.title === "string") {
      return {
        ...parsed,
        authors: Array.isArray(parsed.authors) ? parsed.authors : JSON.parse(row.authors_json),
      };
    }
  } catch {
    // Fall through to column-based reconstruction.
  }
  return metadataFromRowForPatch(row)!;
}
