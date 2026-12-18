import { savePaper, type SavedPaper } from "../db/repository";
import { buildPaperUri, normalizeArxivId, normalizeDoi, normalizePmid } from "../domain/identifiers";
import { mergeAuthoritative } from "../domain/merge";
import { normalizeNameToken, normalizeTitleForMatch } from "../domain/text";
import { parseThreeGppSpecReference, type ParsedThreeGppRef } from "../domain/threegpp";
import type { Author, PaperMetadata } from "../domain/types";
import { errorMessage } from "../sources/http";
import type { DataSources } from "../sources/types";

export type SearchSource = "arxiv" | "openalex" | "3gpp";

export interface SearchInput {
  id?: string;
  query?: string;
  title?: string;
  author?: string;
  arxiv_category?: string;
  openalex_field?: string;
  year_from?: number;
  year_to?: number;
  sources?: SearchSource[];
  sort?: "relevance" | "date";
  limit?: number;
  offset?: number;
}

export interface PaperSummary {
  id: string;
  citationKey: string;
  title: string;
  authors: Author[];
  year?: number;
  venue?: string;
  abstract: string;
  bibtex: string;
  identifiers: {
    doi?: string;
    arxivId?: string;
    pmid?: string;
    openalexId?: string;
    semanticScholarId?: string;
    threeGpp?: {
      type: "TS" | "TR";
      number: string;
      revision: string;
      release: number;
    };
  };
  uris: {
    abs: string;
    fulltext: string;
    bibtex: string;
    pdf: string;
  };
}

export interface SearchOutput {
  results: PaperSummary[];
  warnings?: string[];
}

export interface SearchDeps {
  db: D1Database;
  sources: DataSources;
}

function venueOf(metadata: PaperMetadata): string | undefined {
  return metadata.journal ?? metadata.booktitle ?? metadata.school ?? metadata.institution ?? metadata.publisher ?? undefined;
}

export function buildPaperSummary(saved: SavedPaper): PaperSummary {
  const metadata = saved.metadata;
  const identifiers: PaperSummary["identifiers"] = {};
  if (metadata.doi) {
    const doi = normalizeDoi(metadata.doi);
    if (doi && !doi.startsWith("10.48550/arxiv.")) identifiers.doi = doi;
  }
  if (metadata.arxivId) {
    const arxivId = normalizeArxivId(metadata.arxivId);
    if (arxivId) identifiers.arxivId = arxivId;
  }
  if (metadata.pmid) identifiers.pmid = normalizePmid(metadata.pmid) ?? metadata.pmid;
  if (metadata.openalexId) identifiers.openalexId = metadata.openalexId.replace(/^https?:\/\/openalex\.org\//i, "");
  if (metadata.semanticScholarId) identifiers.semanticScholarId = metadata.semanticScholarId;
  if (metadata.threeGpp) {
    identifiers.threeGpp = {
      type: metadata.threeGpp.type,
      number: metadata.threeGpp.number,
      revision: metadata.threeGpp.version,
      release: metadata.threeGpp.release,
    };
  }

  const venue = venueOf(metadata);
  return {
    id: saved.canonicalKey,
    citationKey: saved.citationKey,
    title: metadata.title,
    authors: metadata.authors,
    ...(metadata.year ? { year: metadata.year } : {}),
    ...(venue ? { venue } : {}),
    // 3GPP search never downloads full text; scope is only exposed after an explicit read/list cache.
    abstract: metadata.threeGpp ? "" : metadata.abstract ?? "",
    bibtex: saved.bibtex,
    identifiers,
    uris: {
      abs: buildPaperUri(saved.canonicalKey, "abs"),
      fulltext: buildPaperUri(saved.canonicalKey, "fulltext"),
      bibtex: buildPaperUri(saved.canonicalKey, "bibtex"),
      pdf: buildPaperUri(saved.canonicalKey, "pdf"),
    },
  };
}

interface RankedCandidate {
  record: PaperMetadata;
  rank: number;
  order: number;
}

async function enrichArxivRecords(
  arxivRecords: PaperMetadata[],
  sources: DataSources,
  warnings: string[],
): Promise<PaperMetadata[]> {
  if (arxivRecords.length === 0) return arxivRecords;
  const arxivIds = arxivRecords
    .map((record) => (record.arxivId ? normalizeArxivId(record.arxivId) : undefined))
    .filter((id): id is string => Boolean(id));

  let s2Map = new Map<string, { doi?: string; isFormalVenue: boolean; arxivId?: string; venue?: string; year?: number }>();
  try {
    s2Map = await sources.batchSemanticScholarByArxivIds(arxivIds);
  } catch (error) {
    warnings.push(`Published-record check failed (Semantic Scholar): ${errorMessage(error)}`);
  }

  const doisToFetch = new Set<string>();
  for (const record of arxivRecords) {
    if (record.doi) {
      const doi = normalizeDoi(record.doi);
      if (doi && !doi.startsWith("10.48550/arxiv.")) doisToFetch.add(doi);
    }
    const arxivId = record.arxivId ? normalizeArxivId(record.arxivId) : undefined;
    const info = arxivId ? s2Map.get(arxivId) : undefined;
    if (info?.isFormalVenue && info.doi) doisToFetch.add(info.doi);
  }

  let openAlexByDoi = new Map<string, PaperMetadata>();
  if (doisToFetch.size > 0) {
    try {
      openAlexByDoi = await sources.batchOpenAlexByDois(Array.from(doisToFetch));
    } catch (error) {
      warnings.push(`Published-record check failed (OpenAlex batch): ${errorMessage(error)}`);
    }
  }

  // Formal venues without a DOI, or DOIs missing from the OpenAlex batch, fall back to an arXiv-ID OpenAlex lookup.
  const lookupByArxiv = new Set<string>();
  for (const record of arxivRecords) {
    const arxivId = record.arxivId ? normalizeArxivId(record.arxivId) : undefined;
    if (!arxivId) continue;
    const info = s2Map.get(arxivId);
    const doiFromRecord = record.doi ? normalizeDoi(record.doi) : undefined;
    const hasDoiRecord = Boolean(
      (doiFromRecord && openAlexByDoi.has(doiFromRecord)) || (info?.doi && openAlexByDoi.has(info.doi)),
    );
    if ((info?.isFormalVenue && !info.doi) || (info?.isFormalVenue && info.doi && !hasDoiRecord)) {
      lookupByArxiv.add(arxivId);
    }
  }
  const openAlexByArxiv = new Map<string, PaperMetadata>();
  if (lookupByArxiv.size > 0) {
    try {
      const results = await Promise.all(
        Array.from(lookupByArxiv).map(async (arxivId) => [arxivId, await sources.getOpenAlexByArxivId(arxivId)] as const),
      );
      for (const [arxivId, record] of results) {
        if (record) openAlexByArxiv.set(arxivId, record);
      }
    } catch (error) {
      warnings.push(`Published-record check failed (OpenAlex arXiv lookup): ${errorMessage(error)}`);
    }
  }

  return arxivRecords.map((record) => {
    const arxivId = record.arxivId ? normalizeArxivId(record.arxivId) : undefined;
    const info = arxivId ? s2Map.get(arxivId) : undefined;
    const doiFromRecord = record.doi ? normalizeDoi(record.doi) : undefined;
    const publishedCandidates: Array<PaperMetadata | undefined> = [
      doiFromRecord ? openAlexByDoi.get(doiFromRecord) : undefined,
      info?.doi ? openAlexByDoi.get(info.doi) : undefined,
      arxivId ? openAlexByArxiv.get(arxivId) : undefined,
    ];
    const published = publishedCandidates.find((candidate) => candidate && !candidate.isPreprint);
    if (!published) return record;

    const formalDoi = published.doi ?? (info?.isFormalVenue ? info.doi : undefined) ?? (doiFromRecord && !doiFromRecord.startsWith("10.48550/arxiv.") ? doiFromRecord : undefined);
    return {
      ...published,
      ...(formalDoi ? { doi: formalDoi } : {}),
      arxivId: published.arxivId ?? record.arxivId,
      abstract: published.abstract ?? record.abstract,
      oaPdfUrl: published.oaPdfUrl ?? record.oaPdfUrl,
      primaryClass: published.primaryClass ?? record.primaryClass,
    };
  });
}

function identityKeys(record: PaperMetadata): string[] {
  const keys: string[] = [];
  if (record.threeGpp) keys.push(`3gpp:${record.threeGpp.number}@${record.threeGpp.version}`);
  const doi = record.doi ? normalizeDoi(record.doi) : undefined;
  if (doi && !doi.startsWith("10.48550/arxiv.")) keys.push(`doi:${doi}`);
  const arxivId = record.arxivId ? normalizeArxivId(record.arxivId) : undefined;
  if (arxivId) keys.push(`arxiv:${arxivId}`);
  if (record.pmid) keys.push(`pmid:${normalizePmid(record.pmid) ?? record.pmid}`);
  const normalizedTitle = normalizeTitleForMatch(record.title);
  const firstFamily = normalizeNameToken(record.authors[0]?.family ?? "");
  if (normalizedTitle && firstFamily) {
    keys.push(`identity:${normalizedTitle}|${firstFamily}|${record.year ?? ""}`);
  }
  return keys;
}

function deduplicate(candidates: RankedCandidate[]): Array<{ record: PaperMetadata; rank: number; order: number }> {
  const parent = candidates.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) {
      root = parent[root]!;
    }
    let node = index;
    while (parent[node] !== root) {
      const next = parent[node]!;
      parent[node] = root;
      node = next;
    }
    return root;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const keyOwner = new Map<string, number>();
  candidates.forEach((candidate, index) => {
    for (const key of identityKeys(candidate.record)) {
      const owner = keyOwner.get(key);
      if (owner === undefined) keyOwner.set(key, index);
      else union(index, owner);
    }
  });

  const groups = new Map<number, RankedCandidate[]>();
  candidates.forEach((candidate, index) => {
    const root = find(index);
    const group = groups.get(root);
    if (group) group.push(candidate);
    else groups.set(root, [candidate]);
  });

  return Array.from(groups.values()).map((group) => ({
    record: mergeAuthoritative(group.map((item) => item.record)),
    rank: Math.min(...group.map((item) => item.rank)),
    order: Math.min(...group.map((item) => item.order)),
  }));
}

/** Searches arXiv and OpenAlex, enriches arXiv results with published records, deduplicates, and stores results. */
export async function searchPapers(input: SearchInput, deps: SearchDeps): Promise<SearchOutput> {
  const hasCriteria = Boolean(input.id?.trim() || input.query?.trim() || input.title?.trim() || input.author?.trim());
  if (!hasCriteria) throw new Error("At least one of id, query, title, or author is required");

  let normalizedId: string | undefined;
  let threeGppRef: ParsedThreeGppRef | undefined;
  if (input.id?.trim()) {
    const arxivId = normalizeArxivId(input.id);
    const doi = arxivId ? undefined : normalizeDoi(input.id);
    if (!arxivId && !doi) {
      threeGppRef = parseThreeGppSpecReference(input.id);
      if (!threeGppRef) {
        throw new Error("id must be a valid DOI or arXiv ID, or a 3GPP specification reference");
      }
    } else {
      normalizedId = arxivId ?? doi;
    }
  }

  const selectedSources: SearchSource[] = threeGppRef
    ? ["3gpp"]
    : input.sources && input.sources.length > 0
      ? input.sources
      : ["arxiv", "openalex"];
  const limit = input.limit ?? 10;
  const offset = input.offset ?? 0;
  const sort = input.sort ?? "relevance";
  if (limit < 1 || limit > 50) throw new Error("limit must be between 1 and 50");
  if (offset < 0) throw new Error("offset must be non-negative");
  // Overfetch slightly so duplicate results merged across sources do not leave a page short.
  const fetchLimit = limit + Math.min(limit, 10);

  const sourceQuery = {
    ...(normalizedId ? { id: normalizedId } : {}),
    ...(input.query?.trim() ? { query: input.query.trim() } : {}),
    ...(input.title?.trim() ? { title: input.title.trim() } : {}),
    ...(input.author?.trim() ? { author: input.author.trim() } : {}),
    ...(input.arxiv_category?.trim() ? { arxivCategory: input.arxiv_category.trim() } : {}),
    ...(input.openalex_field?.trim() ? { openalexField: input.openalex_field.trim() } : {}),
    ...(input.year_from ? { yearFrom: input.year_from } : {}),
    ...(input.year_to ? { yearTo: input.year_to } : {}),
    sort,
    limit: fetchLimit,
    offset,
  };

  const warnings: string[] = [];
  let openAlexRecords: PaperMetadata[] = [];
  let arxivRecords: PaperMetadata[] = [];
  let threeGppRecords: PaperMetadata[] = [];

  const tasks: Array<Promise<void>> = [];
  if (threeGppRef) {
    tasks.push(
      deps.sources
        .lookupThreeGpp({
          specNumber: threeGppRef.number,
          ...(threeGppRef.version ? { version: threeGppRef.version } : {}),
          ...(threeGppRef.type ? { type: threeGppRef.type } : {}),
        })
        .then(
          (records) => {
            threeGppRecords = records;
          },
          (error) => {
            warnings.push(`3GPP search failed: ${errorMessage(error)}`);
          },
        ),
    );
  } else if (selectedSources.length === 1 && selectedSources[0] === "3gpp") {
    warnings.push("3GPP search supports exact specification number/version lookup via the id parameter only.");
  }
  if (selectedSources.includes("openalex")) {
    tasks.push(
      deps.sources.searchOpenAlex(sourceQuery).then(
        (page) => {
          openAlexRecords = page.records;
        },
        (error) => {
          warnings.push(`OpenAlex search failed: ${errorMessage(error)}`);
        },
      ),
    );
  }
  if (selectedSources.includes("arxiv")) {
    tasks.push(
      deps.sources.searchArxiv(sourceQuery).then(
        (page) => {
          arxivRecords = page.records;
        },
        (error) => {
          warnings.push(`arXiv search failed: ${errorMessage(error)}`);
        },
      ),
    );
  }
  await Promise.all(tasks);

  const resolvedArxiv = await enrichArxivRecords(arxivRecords, deps.sources, warnings);

  const ranked: RankedCandidate[] = [];
  openAlexRecords.forEach((record, index) => ranked.push({ record, rank: index, order: 0 }));
  resolvedArxiv.forEach((record, index) => ranked.push({ record, rank: index, order: 1 }));
  threeGppRecords.forEach((record, index) => ranked.push({ record, rank: index, order: 2 }));

  const deduplicated = deduplicate(ranked);
  const merged = deduplicated.filter((entry) => {
    const year = entry.record.year;
    if (input.year_from && (year === undefined || year < input.year_from)) return false;
    if (input.year_to && (year === undefined || year > input.year_to)) return false;
    return true;
  });
  merged.sort((a, b) => {
    if (sort === "date") {
      const yearDiff = (b.record.year ?? 0) - (a.record.year ?? 0);
      if (yearDiff !== 0) return yearDiff;
    }
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (a.order !== b.order) return a.order - b.order;
    return a.record.title.localeCompare(b.record.title);
  });

  const page = merged.slice(offset, offset + limit);
  const results: PaperSummary[] = [];
  for (const entry of page) {
    const saved = await savePaper(deps.db, entry.record);
    results.push(buildPaperSummary(saved));
  }

  return { results, ...(warnings.length > 0 ? { warnings: Array.from(new Set(warnings)) } : {}) };
}
