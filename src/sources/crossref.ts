import { normalizeArxivId, normalizeDoi } from "../domain/identifiers";
import { stripHtmlAndLatex } from "../domain/text";
import type { Author, BibEntryType, PaperMetadata } from "../domain/types";
import type { CiteHubEnv } from "../env";
import { requestJson, requestWithRetry, SourceHttpError } from "./http";
import type { ValidationQuery } from "./types";
import { collapseWhitespace } from "./xml";

const CROSSREF_API = "https://api.crossref.org/works";
const SKIPPED_TYPES = new Set(["dataset", "component", "peer-review", "journal-issue", "journal"]);

export interface CrossrefItem {
  DOI?: string;
  type?: string;
  title?: string[];
  author?: Array<{ given?: string; family?: string; name?: string }>;
  editor?: Array<{ given?: string; family?: string; name?: string }>;
  "container-title"?: string[];
  volume?: string;
  issue?: string;
  page?: string;
  publisher?: string;
  ISSN?: string[];
  ISBN?: string[];
  issued?: { "date-parts"?: number[][] };
  published?: { "date-parts"?: number[][] };
  "published-print"?: { "date-parts"?: number[][] };
  "published-online"?: { "date-parts"?: number[][] };
  abstract?: string;
  URL?: string;
  event?: { name?: string };
}

function mapType(type: string | undefined): { entryType: BibEntryType; isPreprint: boolean } | undefined {
  if (type && SKIPPED_TYPES.has(type)) return undefined;
  switch (type) {
    case "journal-article":
      return { entryType: "article", isPreprint: false };
    case "proceedings-article":
      return { entryType: "inproceedings", isPreprint: false };
    case "book-chapter":
    case "book-section":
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
    case "posted-content":
      return { entryType: "misc", isPreprint: true };
    default:
      return { entryType: "misc", isPreprint: false };
  }
}

function dateYear(item: CrossrefItem): number | undefined {
  for (const date of [item["published-print"], item["published-online"], item.published, item.issued]) {
    const year = date?.["date-parts"]?.[0]?.[0];
    if (typeof year === "number" && year >= 1000 && year <= 9999) return year;
  }
  return undefined;
}

function mapPerson(person: { given?: string; family?: string; name?: string }): Author | undefined {
  const family = (person.family ?? person.name ?? "").trim();
  const given = (person.given ?? "").trim();
  if (!family && !given) return undefined;
  if (!family) return { family: given };
  return { family, ...(given ? { given } : {}) };
}

/** Maps a Crossref work item into canonical metadata; returns undefined for non-bibliographic items. */
export function mapCrossrefItem(item: CrossrefItem): PaperMetadata | undefined {
  const typeInfo = mapType(item.type);
  if (!typeInfo) return undefined;
  const title = collapseWhitespace(stripHtmlAndLatex(item.title?.[0] ?? ""));
  if (!title) return undefined;

  const rawDoi = item.DOI ? normalizeDoi(item.DOI) : undefined;
  const arxivFromDoi = rawDoi ? normalizeArxivId(rawDoi) : undefined;
  const doi = rawDoi && !arxivFromDoi ? rawDoi : undefined;
  const arxivId = arxivFromDoi ?? undefined;

  const people = (item.author && item.author.length > 0 ? item.author : item.editor) ?? [];
  const authors = people.map(mapPerson).filter((author): author is Author => author !== undefined);

  const venueRaw = item["container-title"]?.[0] ?? (typeInfo.entryType === "inproceedings" ? item.event?.name : undefined);
  const venue = venueRaw ? collapseWhitespace(stripHtmlAndLatex(venueRaw)) : undefined;
  const abstract = item.abstract ? collapseWhitespace(stripHtmlAndLatex(item.abstract)) || undefined : undefined;
  const entryType = typeInfo.entryType;
  const isPreprint = typeInfo.isPreprint;

  return {
    title,
    authors,
    entryType,
    isPreprint,
    source: "crossref",
    ...(dateYear(item) ? { year: dateYear(item) } : {}),
    ...(entryType === "article" && venue ? { journal: venue } : {}),
    ...((entryType === "inproceedings" || entryType === "incollection") && venue ? { booktitle: venue } : {}),
    ...(item.volume ? { volume: item.volume } : {}),
    ...(item.issue ? { number: item.issue } : {}),
    ...(item.page ? { pages: item.page } : {}),
    ...(item.publisher ? { publisher: item.publisher } : {}),
    ...(item.ISSN?.[0] ? { issn: item.ISSN[0] } : {}),
    ...(item.ISBN?.[0] ? { isbn: item.ISBN[0] } : {}),
    ...(doi ? { doi } : {}),
    ...(arxivId ? { arxivId } : {}),
    ...(abstract ? { abstract } : {}),
    ...(doi ? { url: `https://doi.org/${doi}` } : item.URL ? { url: item.URL } : {}),
  };
}

function crossrefHeaders(env: CiteHubEnv): HeadersInit {
  return {
    "User-Agent": env.UNPAYWALL_EMAIL ? `CiteHub/0.1 (mailto:${env.UNPAYWALL_EMAIL})` : "CiteHub/0.1",
    Accept: "application/json",
  };
}

/** Finds Crossref candidates by DOI first, falling back to bibliographic search. */
export async function lookupCrossref(query: ValidationQuery, env: CiteHubEnv): Promise<PaperMetadata[]> {
  if (query.ids.doi) {
    const url = `${CROSSREF_API}/${encodeURIComponent(query.ids.doi)}`;
    try {
      const data = await requestJson<{ message?: CrossrefItem }>(url, { headers: crossrefHeaders(env) }, { timeoutMs: 15_000, retries: 1 });
      const mapped = data.message ? mapCrossrefItem(data.message) : undefined;
      if (mapped) return [mapped];
    } catch (error) {
      if (!(error instanceof SourceHttpError) || error.status !== 404) throw error;
    }
  }

  const text = [query.title, query.author, query.year].filter(Boolean).join(" ").trim();
  if (!text) return [];
  const url = new URL(CROSSREF_API);
  url.searchParams.set("query.bibliographic", text);
  if (query.author) url.searchParams.set("query.author", query.author);
  url.searchParams.set("rows", "10");
  if (env.UNPAYWALL_EMAIL) url.searchParams.set("mailto", env.UNPAYWALL_EMAIL);
  const response = await requestWithRetry(url, { headers: crossrefHeaders(env) }, { timeoutMs: 15_000, retries: 1 });
  if (!response.ok) return [];
  const data = (await response.json()) as { message?: { items?: CrossrefItem[] } };
  return (data.message?.items ?? [])
    .map(mapCrossrefItem)
    .filter((record): record is PaperMetadata => record !== undefined);
}
