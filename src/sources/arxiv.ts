import { splitDisplayName } from "../domain/authors";
import { normalizeArxivId, normalizeDoi } from "../domain/identifiers";
import type { Author, PaperMetadata } from "../domain/types";
import type { CiteHubEnv } from "../env";
import { requestText } from "./http";
import type { SourceSearchPage, SourceSearchQuery, ValidationQuery } from "./types";
import { collapseWhitespace, toArray, xmlParser, xmlText } from "./xml";

const ARXIV_API = "https://export.arxiv.org/api/query";

interface ArxivEntry {
  id?: unknown;
  title?: unknown;
  summary?: unknown;
  published?: unknown;
  updated?: unknown;
  author?: unknown;
  primary_category?: Record<string, string> | Array<Record<string, string>>;
  category?: Record<string, string> | Array<Record<string, string>>;
  doi?: unknown;
  link?: unknown;
}

function attribute(node: unknown, name: string): string | undefined {
  if (!node || typeof node !== "object") return undefined;
  if (Array.isArray(node)) {
    for (const item of node) {
      const value = attribute(item, name);
      if (value) return value;
    }
    return undefined;
  }
  const value = (node as Record<string, unknown>)[name];
  return typeof value === "string" ? value : undefined;
}

function yearFromDate(value: unknown): number | undefined {
  const match = /^(\d{4})/.exec(xmlText(value).trim());
  return match ? Number(match[1]) : undefined;
}

/** Parses an arXiv Atom feed into canonical metadata records. */
export function parseArxivFeed(xml: string): SourceSearchPage {
  const parsed = xmlParser.parse(xml) as { feed?: Record<string, unknown> };
  const feed = parsed.feed;
  if (!feed) return { records: [], total: 0 };
  const entries = toArray(feed.entry as ArxivEntry | ArxivEntry[] | undefined);
  const totalRaw = Number(xmlText(feed.totalResults).trim());
  const records: PaperMetadata[] = [];

  for (const entry of entries) {
    const arxivId = normalizeArxivId(xmlText(entry.id));
    if (!arxivId) continue;
    const title = collapseWhitespace(xmlText(entry.title));
    if (!title) continue;
    const abstract = collapseWhitespace(xmlText(entry.summary)) || undefined;
    const authors: Author[] = toArray(entry.author as unknown)
      .map((node) => {
        if (node && typeof node === "object" && "name" in (node as Record<string, unknown>)) {
          return splitDisplayName(xmlText((node as Record<string, unknown>).name));
        }
        return splitDisplayName(xmlText(node));
      })
      .filter((author) => author.family.length > 0);

    const primaryClass = attribute(entry.primary_category, "@_term") ?? attribute(entry.category, "@_term");
    const year = yearFromDate(entry.published) ?? yearFromDate(entry.updated);
    const rawDoi = normalizeDoi(xmlText(entry.doi));
    const doi = rawDoi && !rawDoi.startsWith("10.48550/arxiv.") ? rawDoi : undefined;

    records.push({
      title,
      authors,
      arxivId,
      entryType: "misc",
      isPreprint: true,
      source: "arxiv",
      url: `https://arxiv.org/abs/${arxivId}`,
      oaPdfUrl: `https://arxiv.org/pdf/${arxivId}`,
      ...(year ? { year } : {}),
      ...(abstract ? { abstract } : {}),
      ...(primaryClass ? { primaryClass } : {}),
      ...(doi ? { doi } : {}),
    });
  }

  return { records, total: Number.isFinite(totalRaw) ? totalRaw : records.length };
}

function escapeTerm(input: string): string {
  return collapseWhitespace(input.replace(/"/g, " "));
}

/** Builds an arXiv API query URL, or undefined when no arXiv-compatible query exists. */
export function buildArxivSearchQuery(
  query: Pick<SourceSearchQuery, "id" | "query" | "title" | "author" | "arxivCategory" | "yearFrom" | "yearTo" | "sort" | "offset">,
  maxResults: number,
): URL | undefined {
  const url = new URL(ARXIV_API);
  const arxivId = query.id ? normalizeArxivId(query.id) : undefined;
  if (arxivId) {
    url.searchParams.set("id_list", arxivId);
  } else {
    if (query.id && !query.query && !query.title && !query.author) return undefined;
    const terms: string[] = [];
    if (query.query?.trim()) terms.push(`all:"${escapeTerm(query.query)}"`);
    if (query.title?.trim()) terms.push(`ti:"${escapeTerm(query.title)}"`);
    if (query.author?.trim()) terms.push(`au:"${escapeTerm(query.author)}"`);
    if (query.arxivCategory?.trim()) terms.push(`cat:${query.arxivCategory.trim()}`);
    if (query.yearFrom || query.yearTo) {
      const from = `${query.yearFrom ?? 1991}01010000`;
      const to = `${query.yearTo ?? 2999}12312359`;
      terms.push(`submittedDate:[${from} TO ${to}]`);
    }
    if (terms.length === 0) return undefined;
    url.searchParams.set("search_query", terms.join(" AND "));
  }
  url.searchParams.set("start", String(query.offset));
  url.searchParams.set("max_results", String(maxResults));
  url.searchParams.set("sortBy", query.sort === "date" ? "submittedDate" : "relevance");
  url.searchParams.set("sortOrder", "descending");
  return url;
}

function arxivHeaders(env: CiteHubEnv): HeadersInit {
  return {
    "User-Agent": env.UNPAYWALL_EMAIL ? `CiteHub/0.1 (mailto:${env.UNPAYWALL_EMAIL})` : "CiteHub/0.1",
    Accept: "application/atom+xml, application/xml, text/xml",
  };
}

export async function searchArxiv(query: SourceSearchQuery, env: CiteHubEnv): Promise<SourceSearchPage> {
  // The search service merges sources first and slices pagination itself, so always fetch the prefix [0, offset+limit).
  const needed = query.offset + query.limit;
  const url = buildArxivSearchQuery({ ...query, offset: 0 }, Math.min(needed, 2000));
  if (!url) return { records: [], total: 0 };
  const xml = await requestText(url, { headers: arxivHeaders(env) }, { timeoutMs: 8_000, retries: 1, retryDelayMs: 1_500 });
  return parseArxivFeed(xml);
}

/** Finds arXiv candidate records by arXiv ID or by title/author query. */
export async function lookupArxiv(query: ValidationQuery, env: CiteHubEnv): Promise<PaperMetadata[]> {
  let url: URL | undefined;
  if (query.ids.arxiv) {
    url = buildArxivSearchQuery({ id: query.ids.arxiv, sort: "relevance", offset: 0 }, 1);
  } else if (query.title) {
    url = buildArxivSearchQuery(
      { title: query.title, author: query.author, sort: "relevance", offset: 0 },
      5,
    );
  } else if (query.author) {
    url = buildArxivSearchQuery({ author: query.author, sort: "relevance", offset: 0 }, 5);
  } else {
    return [];
  }
  if (!url) return [];
  const xml = await requestText(url, { headers: arxivHeaders(env) }, { timeoutMs: 8_000, retries: 1, retryDelayMs: 1_500 });
  return parseArxivFeed(xml).records;
}
