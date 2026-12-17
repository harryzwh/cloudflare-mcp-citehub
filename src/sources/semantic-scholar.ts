import { splitDisplayName } from "../domain/authors";
import { normalizeArxivId, normalizeDoi } from "../domain/identifiers";
import type { Author, BibEntryType, PaperMetadata } from "../domain/types";
import type { CiteHubEnv } from "../env";
import { requestJson, SourceHttpError } from "./http";
import type { SemanticScholarBatchInfo, ValidationQuery } from "./types";
import { collapseWhitespace } from "./xml";

const S2_BASE = "https://api.semanticscholar.org/graph/v1";
const S2_FIELDS = "title,authors,year,venue,externalIds,abstract,publicationVenue,publicationTypes,journal,url,openAccessPdf,citationCount";

export interface SemanticScholarPaper {
  paperId?: string;
  title?: string;
  authors?: Array<{ name?: string }>;
  year?: number | null;
  venue?: string | null;
  externalIds?: { DOI?: string; ArXiv?: string; PubMed?: string; DBLP?: string; CorpusId?: number } | null;
  publicationVenue?: { name?: string; type?: string } | null;
  publicationTypes?: string[] | null;
  journal?: { name?: string; pages?: string; volume?: string } | null;
  abstract?: string | null;
  url?: string | null;
  openAccessPdf?: { url?: string | null } | null;
  citationCount?: number | null;
}

function mapEntryType(
  publicationVenueType: string | undefined,
  publicationTypes: string[],
  isPreprint: boolean,
): BibEntryType {
  if (isPreprint) return "misc";
  if (publicationVenueType === "conference" || publicationTypes.includes("Conference")) return "inproceedings";
  if (publicationVenueType === "book") return "incollection";
  if (publicationVenueType === "journal" || publicationTypes.includes("JournalArticle")) return "article";
  return "misc";
}

/** Maps a Semantic Scholar paper into canonical metadata. */
export function mapSemanticScholarPaper(paper: SemanticScholarPaper): PaperMetadata | undefined {
  const title = collapseWhitespace(paper.title ?? "");
  if (!title) return undefined;

  const externalIds = paper.externalIds ?? {};
  const arxivId = externalIds.ArXiv ? normalizeArxivId(externalIds.ArXiv) : undefined;
  const rawDoi = externalIds.DOI ? normalizeDoi(externalIds.DOI) : undefined;
  const doi = rawDoi && !rawDoi.startsWith("10.48550/arxiv.") ? rawDoi : undefined;
  const pmid = externalIds.PubMed?.trim() || undefined;

  const venueName = collapseWhitespace(paper.publicationVenue?.name ?? paper.venue ?? paper.journal?.name ?? "");
  const venueType = paper.publicationVenue?.type?.toLowerCase();
  const isRepositoryVenue = !venueName || venueType === "repository" || /arxiv/i.test(venueName);
  const isPreprint = isRepositoryVenue && !doi;
  const publicationTypes = paper.publicationTypes ?? [];
  const entryType = mapEntryType(venueType, publicationTypes, isPreprint);

  const authors: Author[] = (paper.authors ?? [])
    .map((author) => splitDisplayName(author.name ?? ""))
    .filter((author) => author.family.length > 0);

  const abstract = paper.abstract ? collapseWhitespace(paper.abstract) || undefined : undefined;
  const pdfUrl = paper.openAccessPdf?.url ?? undefined;
  const fallbackUrl = doi ? `https://doi.org/${doi}` : arxivId ? `https://arxiv.org/abs/${arxivId}` : undefined;
  const url = paper.url ?? fallbackUrl;

  return {
    title,
    authors,
    entryType,
    isPreprint,
    source: "semantic_scholar",
    ...(typeof paper.year === "number" ? { year: paper.year } : {}),
    ...(entryType === "article" && venueName ? { journal: venueName } : {}),
    ...((entryType === "inproceedings" || entryType === "incollection") && venueName ? { booktitle: venueName } : {}),
    ...(paper.journal?.volume ? { volume: paper.journal.volume } : {}),
    ...(paper.journal?.pages ? { pages: paper.journal.pages } : {}),
    ...(doi ? { doi } : {}),
    ...(arxivId ? { arxivId } : {}),
    ...(pmid ? { pmid } : {}),
    ...(paper.paperId ? { semanticScholarId: paper.paperId } : {}),
    ...(abstract ? { abstract } : {}),
    ...(url ? { url } : {}),
    ...(pdfUrl ? { oaPdfUrl: pdfUrl } : {}),
    ...(typeof paper.citationCount === "number" ? { citationCount: paper.citationCount } : {}),
  };
}

function s2Headers(env: CiteHubEnv): HeadersInit {
  return {
    Accept: "application/json",
    ...(env.SEMANTIC_SCHOLAR_API_KEY ? { "x-api-key": env.SEMANTIC_SCHOLAR_API_KEY } : {}),
  };
}

const S2_OPTIONS = { timeoutMs: 8_000, retries: 2, retryDelayMs: 700 };

async function getS2Paper(identifier: string, env: CiteHubEnv): Promise<SemanticScholarPaper | undefined> {
  try {
    return await requestJson<SemanticScholarPaper>(
      `${S2_BASE}/paper/${identifier}?fields=${encodeURIComponent(S2_FIELDS)}`,
      { headers: s2Headers(env) },
      S2_OPTIONS,
    );
  } catch (error) {
    if (error instanceof SourceHttpError && error.status === 404) return undefined;
    throw error;
  }
}

/** Finds Semantic Scholar candidates by identifier first, then by title/author search. */
export async function lookupSemanticScholar(query: ValidationQuery, env: CiteHubEnv): Promise<PaperMetadata[]> {
  let byId: SemanticScholarPaper | undefined;
  if (query.ids.arxiv) {
    byId = await getS2Paper(`ARXIV:${query.ids.arxiv}`, env);
  } else if (query.ids.doi) {
    byId = await getS2Paper(`DOI:${encodeURIComponent(query.ids.doi)}`, env);
  } else if (query.ids.pmid) {
    byId = await getS2Paper(`PMID:${query.ids.pmid}`, env);
  }
  if (byId) {
    const mapped = mapSemanticScholarPaper(byId);
    if (mapped) return [mapped];
  }

  const text = [query.title, query.author].filter(Boolean).join(" ").trim();
  if (!text) return [];
  const url = new URL(`${S2_BASE}/paper/search`);
  url.searchParams.set("query", text);
  url.searchParams.set("limit", "8");
  url.searchParams.set("fields", S2_FIELDS);
  const data = await requestJson<{ data?: SemanticScholarPaper[] }>(url, { headers: s2Headers(env) }, S2_OPTIONS);
  return (data.data ?? [])
    .map(mapSemanticScholarPaper)
    .filter((record): record is PaperMetadata => record !== undefined);
}

/** Batch-resolves publication info for arXiv IDs via Semantic Scholar. */
export async function batchSemanticScholarByArxivIds(
  arxivIds: string[],
  env: CiteHubEnv,
): Promise<Map<string, SemanticScholarBatchInfo>> {
  const map = new Map<string, SemanticScholarBatchInfo>();
  const unique = Array.from(new Set(arxivIds.map(normalizeArxivId).filter((id): id is string => Boolean(id))));
  if (unique.length === 0) return map;

  const fields = "title,year,venue,externalIds,publicationVenue,publicationTypes,url";
  const url = `${S2_BASE}/paper/batch?fields=${encodeURIComponent(fields)}`;
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);
    const response = await requestJson<Array<SemanticScholarPaper | null>>(
      url,
      {
        method: "POST",
        headers: { ...s2Headers(env), "content-type": "application/json" },
        body: JSON.stringify({ ids: chunk.map((id) => `ARXIV:${id}`) }),
      },
      S2_OPTIONS,
    );
    response.forEach((paper, index) => {
      if (!paper) return;
      const requestedId = chunk[index]!;
      const rawDoi = paper.externalIds?.DOI ? normalizeDoi(paper.externalIds.DOI) : undefined;
      const formalDoi = rawDoi && !rawDoi.startsWith("10.48550/arxiv.") ? rawDoi : undefined;
      const venueName = collapseWhitespace(paper.publicationVenue?.name ?? paper.venue ?? "");
      const venueType = paper.publicationVenue?.type?.toLowerCase();
      const types = paper.publicationTypes ?? [];
      const isFormalVenue =
        Boolean(venueName) &&
        venueType !== "repository" &&
        !/arxiv/i.test(venueName) &&
        (venueType === "conference" || venueType === "journal" || types.includes("Conference") || types.includes("JournalArticle"));
      const info: SemanticScholarBatchInfo = {
        isFormalVenue,
        ...(formalDoi ? { doi: formalDoi } : {}),
        ...(paper.externalIds?.ArXiv ? { arxivId: normalizeArxivId(paper.externalIds.ArXiv) } : {}),
        ...(paper.title ? { title: collapseWhitespace(paper.title) } : {}),
        ...(typeof paper.year === "number" ? { year: paper.year } : {}),
        ...(venueName ? { venue: venueName } : {}),
        ...(paper.url ? { url: paper.url } : {}),
      };
      map.set(requestedId, info);
    });
  }
  return map;
}
