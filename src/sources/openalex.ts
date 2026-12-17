import { splitDisplayName } from "../domain/authors";
import { normalizeArxivId, normalizeDoi } from "../domain/identifiers";
import type { BibEntryType, PaperMetadata } from "../domain/types";
import type { CiteHubEnv } from "../env";
import { requestJson } from "./http";
import type { SourceSearchPage, SourceSearchQuery, ValidationQuery } from "./types";

const OPENALEX_BASE = "https://api.openalex.org";
const SKIPPED_TYPES = new Set(["paratext", "peer-review", "supplementary-materials", "dataset", "libguides"]);

export interface OpenAlexWork {
  id?: string;
  doi?: string | null;
  title?: string;
  display_name?: string;
  publication_year?: number;
  publication_date?: string;
  type?: string;
  ids?: { openalex?: string; doi?: string; arxiv?: string; pmid?: string };
  authorships?: Array<{
    author?: { display_name?: string };
    raw_author_name?: string;
  }>;
  primary_location?: {
    landing_page_url?: string;
    pdf_url?: string | null;
    source?: {
      display_name?: string;
      issn_l?: string | null;
      issn?: string[] | null;
      host_organization_name?: string | null;
    };
  } | null;
  best_oa_location?: { is_oa?: boolean; pdf_url?: string | null; landing_page_url?: string } | null;
  locations?: Array<{ is_oa?: boolean; pdf_url?: string | null }>;
  biblio?: { volume?: string | null; issue?: string | null; first_page?: string | null; last_page?: string | null };
  abstract_inverted_index?: Record<string, number[]> | null;
  cited_by_count?: number;
}

interface OpenAlexWorksResponse {
  meta?: { count?: number };
  results?: OpenAlexWork[];
}

/** Rebuilds plain abstract text from OpenAlex's inverted index. */
export function reconstructAbstract(index: Record<string, number[]> | null | undefined): string | undefined {
  if (!index) return undefined;
  const entries = Object.entries(index);
  if (entries.length === 0) return undefined;
  let maxPosition = -1;
  for (const positions of Object.values(index)) {
    for (const position of positions) {
      if (position > maxPosition) maxPosition = position;
    }
  }
  const words = new Array<string>(maxPosition + 1).fill("");
  for (const [word, positions] of entries) {
    for (const position of positions) {
      if (position >= 0) words[position] = word;
    }
  }
  const text = words.join(" ").replace(/\s+/g, " ").trim();
  return text || undefined;
}

function mapOpenAlexType(type: string | undefined): { entryType: BibEntryType; isPreprint: boolean } | undefined {
  if (type && SKIPPED_TYPES.has(type)) return undefined;
  switch (type) {
    case "article":
    case "review":
    case "letter":
    case "editorial":
      return { entryType: "article", isPreprint: false };
    case "conference-paper":
      return { entryType: "inproceedings", isPreprint: false };
    case "book-chapter":
      return { entryType: "incollection", isPreprint: false };
    case "book":
    case "monograph":
    case "edited-book":
    case "reference-book":
      return { entryType: "book", isPreprint: false };
    case "dissertation":
      return { entryType: "phdthesis", isPreprint: false };
    case "report":
      return { entryType: "techreport", isPreprint: false };
    case "preprint":
    case "posted-content":
      return { entryType: "misc", isPreprint: true };
    default:
      return { entryType: "misc", isPreprint: false };
  }
}

function openAlexArxivId(work: OpenAlexWork): string | undefined {
  const fromIds = work.ids?.arxiv ? normalizeArxivId(work.ids.arxiv) : undefined;
  if (fromIds) return fromIds;
  return work.doi ? normalizeArxivId(work.doi) : undefined;
}

/** Maps an OpenAlex work into CiteHub's canonical metadata. */
export function mapOpenAlexWork(work: OpenAlexWork): PaperMetadata | undefined {
  const typeInfo = mapOpenAlexType(work.type);
  if (!typeInfo) return undefined;
  const title = (work.title ?? work.display_name ?? "").replace(/\s+/g, " ").trim();
  if (!title) return undefined;

  const arxivId = openAlexArxivId(work);
  const rawDoi = work.doi ?? work.ids?.doi;
  const formalDoi = rawDoi ? normalizeDoi(rawDoi) : undefined;
  const doi = formalDoi && !formalDoi.startsWith("10.48550/arxiv.") ? formalDoi : undefined;

  const source = work.primary_location?.source;
  const venue = source?.display_name?.replace(/\s+/g, " ").trim() || undefined;
  const entryType = typeInfo.entryType;
  const isPreprint = typeInfo.isPreprint || (entryType === "misc" && !venue);

  const authors = (work.authorships ?? [])
    .map((authorship) => authorship.author?.display_name ?? authorship.raw_author_name ?? "")
    .map(splitDisplayName)
    .filter((author) => author.family.length > 0);

  const biblio = work.biblio;
  const pages = biblio?.first_page
    ? biblio.last_page && biblio.last_page !== biblio.first_page
      ? `${biblio.first_page}-${biblio.last_page}`
      : biblio.first_page
    : undefined;

  const oaPdfUrl =
    work.best_oa_location?.pdf_url ??
    (work.locations ?? []).find((location) => location.is_oa !== false && location.pdf_url)?.pdf_url ??
    undefined;

  const landingPageUrl = work.primary_location?.landing_page_url ?? undefined;
  const url = doi
    ? `https://doi.org/${doi}`
    : landingPageUrl ?? (arxivId ? `https://arxiv.org/abs/${arxivId}` : work.id);

  const abstract = reconstructAbstract(work.abstract_inverted_index);
  const record: PaperMetadata = {
    title,
    authors,
    entryType,
    isPreprint,
    source: "openalex",
    ...(work.publication_year ? { year: work.publication_year } : {}),
    ...(entryType === "article" && venue ? { journal: venue } : {}),
    ...((entryType === "inproceedings" || entryType === "incollection") && venue ? { booktitle: venue } : {}),
    ...(biblio?.volume ? { volume: biblio.volume } : {}),
    ...(biblio?.issue ? { number: biblio.issue } : {}),
    ...(pages ? { pages } : {}),
    ...(source?.host_organization_name ? { publisher: source.host_organization_name } : {}),
    ...(source?.issn_l ? { issn: source.issn_l } : source?.issn?.[0] ? { issn: source.issn[0] } : {}),
    ...(doi ? { doi } : {}),
    ...(arxivId ? { arxivId } : {}),
    ...(work.ids?.openalex || work.id ? { openalexId: (work.id ?? work.ids?.openalex)!.split("/").pop() } : {}),
    ...(abstract ? { abstract } : {}),
    ...(url ? { url } : {}),
    ...(oaPdfUrl ? { oaPdfUrl } : {}),
    ...(typeof work.cited_by_count === "number" ? { citationCount: work.cited_by_count } : {}),
  };
  return record;
}

export interface OpenAlexSearchParamsInput extends Omit<SourceSearchQuery, "arxivCategory"> {
  resolvedFieldId?: string;
}

/** Builds OpenAlex /works query params for a combined search request. */
export function buildOpenAlexSearchParams(query: OpenAlexSearchParamsInput, perPage: number, page = 1): URLSearchParams {
  const params = new URLSearchParams();
  const filters: string[] = [];

  if (query.query?.trim()) params.set("search", query.query.trim());
  if (query.title?.trim()) filters.push(`title.search:${query.title.trim()}`);
  if (query.author?.trim()) filters.push(`raw_author_name.search:${query.author.trim()}`);
  if (query.openalexField) {
    const fieldId = query.resolvedFieldId ?? query.openalexField.replace(/^https?:\/\/openalex\.org\/fields\//, "");
    filters.push(`primary_topic.field.id:${fieldId}`);
  }
  if (query.yearFrom) filters.push(`from_publication_date:${query.yearFrom}-01-01`);
  if (query.yearTo) filters.push(`to_publication_date:${query.yearTo}-12-31`);
  if (filters.length > 0) params.set("filter", filters.join(","));

  params.set("sort", query.sort === "date" ? "publication_date:desc" : "relevance_score:desc");
  params.set("per-page", String(perPage));
  params.set("page", String(page));
  return params;
}

export function buildOpenAlexLookupParams(query: { doi?: string; arxivId?: string; pmid?: string }): URLSearchParams {
  const params = new URLSearchParams();
  if (query.doi) params.set("filter", `doi:${query.doi}`);
  else if (query.arxivId) params.set("filter", `ids.arxiv:${query.arxivId}`);
  else if (query.pmid) params.set("filter", `pmid:${query.pmid}`);
  params.set("per-page", "1");
  return params;
}

function withApiKey(url: URL, env: CiteHubEnv): URL {
  if (env.OPENALEX_API_KEY) url.searchParams.set("api_key", env.OPENALEX_API_KEY);
  return url;
}

async function fetchOpenAlexWorks(params: URLSearchParams, env: CiteHubEnv): Promise<OpenAlexWorksResponse> {
  const url = withApiKey(new URL(`${OPENALEX_BASE}/works`), env);
  for (const [key, value] of params) url.searchParams.set(key, value);
  return requestJson<OpenAlexWorksResponse>(url, { headers: { Accept: "application/json" } });
}

export async function resolveOpenAlexFieldId(field: string, env: CiteHubEnv): Promise<string> {
  const trimmed = field.trim();
  if (/^\d+$/.test(trimmed)) return trimmed;
  const fromUrl = /^https?:\/\/openalex\.org\/fields\/(\d+)$/.exec(trimmed);
  if (fromUrl) return fromUrl[1]!;

  const url = withApiKey(new URL(`${OPENALEX_BASE}/fields`), env);
  url.searchParams.set("search", trimmed);
  url.searchParams.set("per-page", "10");
  const data = await requestJson<{ results?: Array<{ id?: string; display_name?: string }> }>(url);
  const results = data.results ?? [];
  const exact = results.find((item) => item.display_name?.toLowerCase() === trimmed.toLowerCase()) ?? results[0];
  const id = exact?.id?.split("/").pop();
  if (!id) throw new Error(`OpenAlex field not found: ${field}`);
  return id;
}

export async function searchOpenAlex(query: SourceSearchQuery, env: CiteHubEnv): Promise<SourceSearchPage> {
  const needed = query.offset + query.limit;
  if (query.id) {
    const arxivId = normalizeArxivId(query.id);
    const doi = arxivId ? undefined : normalizeDoi(query.id);
    const params = buildOpenAlexLookupParams(arxivId ? { arxivId } : doi ? { doi } : {});
    if (!params.has("filter")) return { records: [], total: 0 };
    params.set("per-page", "1");
    const data = await fetchOpenAlexWorks(params, env);
    return {
      records: (data.results ?? []).map(mapOpenAlexWork).filter((r): r is PaperMetadata => r !== undefined),
      total: data.meta?.count ?? 0,
    };
  }

  let resolvedFieldId: string | undefined;
  if (query.openalexField) resolvedFieldId = await resolveOpenAlexFieldId(query.openalexField, env);

  let page = 1;
  const perPage = Math.min(200, Math.max(1, needed));
  const collected: PaperMetadata[] = [];
  let total: number | undefined;
  while (collected.length < needed) {
    const params = buildOpenAlexSearchParams({ ...query, resolvedFieldId }, perPage, page);
    const data = await fetchOpenAlexWorks(params, env);
    total = data.meta?.count;
    const results = data.results ?? [];
    for (const work of results) {
      const mapped = mapOpenAlexWork(work);
      if (mapped) collected.push(mapped);
    }
    if (results.length < perPage) break;
    page++;
    if (page > 20) break;
  }
  return { records: collected.slice(0, needed), total };
}

export async function getOpenAlexByDoi(doi: string, env: CiteHubEnv): Promise<PaperMetadata | undefined> {
  const normalized = normalizeDoi(doi);
  if (!normalized) return undefined;
  const data = await fetchOpenAlexWorks(buildOpenAlexLookupParams({ doi: normalized }), env);
  for (const work of data.results ?? []) {
    const mapped = mapOpenAlexWork(work);
    if (mapped) return mapped;
  }
  return undefined;
}

export async function getOpenAlexByArxivId(arxivId: string, env: CiteHubEnv): Promise<PaperMetadata | undefined> {
  const normalized = normalizeArxivId(arxivId);
  if (!normalized) return undefined;
  const data = await fetchOpenAlexWorks(buildOpenAlexLookupParams({ arxivId: normalized }), env);
  for (const work of data.results ?? []) {
    const mapped = mapOpenAlexWork(work);
    if (mapped) return mapped;
  }
  return undefined;
}

export async function batchOpenAlexByDois(dois: string[], env: CiteHubEnv): Promise<Map<string, PaperMetadata>> {
  const unique = Array.from(new Set(dois.map(normalizeDoi).filter((doi): doi is string => Boolean(doi))));
  const map = new Map<string, PaperMetadata>();
  for (let i = 0; i < unique.length; i += 50) {
    const chunk = unique.slice(i, i + 50);
    const params = new URLSearchParams();
    params.set("filter", `doi:${chunk.join("|")}`);
    params.set("per-page", String(chunk.length));
    const data = await fetchOpenAlexWorks(params, env);
    for (const work of data.results ?? []) {
      const mapped = mapOpenAlexWork(work);
      if (mapped?.doi) map.set(mapped.doi, mapped);
    }
  }
  return map;
}

function buildLookupSearchParams(query: ValidationQuery): URLSearchParams {
  const params = new URLSearchParams();
  const filters: string[] = [];
  if (query.title) {
    params.set("search", query.title);
    filters.push(`title.search:${query.title}`);
  } else if (query.author) {
    params.set("search", query.author);
  }
  if (query.author) filters.push(`raw_author_name.search:${query.author}`);
  if (filters.length > 0) params.set("filter", filters.join(","));
  params.set("sort", "relevance_score:desc");
  params.set("per-page", "8");
  return params;
}

/** Finds candidate OpenAlex works by identifier first, then falls back to title/author search. */
export async function lookupOpenAlex(query: ValidationQuery, env: CiteHubEnv): Promise<PaperMetadata[]> {
  const byId: URLSearchParams | undefined = query.ids.doi
    ? buildOpenAlexLookupParams({ doi: query.ids.doi })
    : query.ids.arxiv
      ? buildOpenAlexLookupParams({ arxivId: query.ids.arxiv })
      : query.ids.pmid
        ? buildOpenAlexLookupParams({ pmid: query.ids.pmid })
        : undefined;
  if (byId) {
    byId.set("per-page", "3");
    const data = await fetchOpenAlexWorks(byId, env);
    const records = (data.results ?? []).map(mapOpenAlexWork).filter((r): r is PaperMetadata => r !== undefined);
    if (records.length > 0) return records;
  }
  if (!query.title && !query.author) return [];
  const data = await fetchOpenAlexWorks(buildLookupSearchParams(query), env);
  return (data.results ?? []).map(mapOpenAlexWork).filter((r): r is PaperMetadata => r !== undefined);
}
