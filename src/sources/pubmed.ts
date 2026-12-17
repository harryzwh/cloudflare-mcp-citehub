import { normalizeDoi } from "../domain/identifiers";
import type { Author, PaperMetadata } from "../domain/types";
import type { CiteHubEnv } from "../env";
import { requestJson, requestText } from "./http";
import {
  attributesOf,
  childElements,
  childrenOf,
  descendants,
  firstChild,
  orderedText,
  parseOrderedXml,
  type OrderedNode,
} from "./ordered-xml";
import type { ValidationQuery } from "./types";

const EUTILS_BASE = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils";

function childText(nodes: OrderedNode[], tag: string): string {
  const node = firstChild(nodes, tag);
  return node ? orderedText(node).trim() : "";
}

function yearFromPubDate(pubDate: OrderedNode | undefined): number | undefined {
  if (!pubDate) return undefined;
  const nodes = childrenOf(pubDate);
  const yearText = childText(nodes, "Year");
  if (/^\d{4}$/.test(yearText)) return Number(yearText);
  const medline = childText(nodes, "MedlineDate");
  const match = /(\d{4})/.exec(medline);
  return match ? Number(match[1]) : undefined;
}

function parseAuthor(author: OrderedNode): Author | undefined {
  const nodes = childrenOf(author);
  const collective = childText(nodes, "CollectiveName");
  if (collective) return { family: collective };
  const family = childText(nodes, "LastName");
  const given = childText(nodes, "ForeName") || childText(nodes, "Initials");
  if (!family) return undefined;
  return { family, ...(given ? { given } : {}) };
}

function parseArticle(article: OrderedNode): PaperMetadata | undefined {
  const citation = firstChild(childrenOf(article), "MedlineCitation");
  if (!citation) return undefined;
  const citationNodes = childrenOf(citation);
  const pmid = childText(citationNodes, "PMID") || undefined;
  const articleNode = firstChild(citationNodes, "Article");
  if (!articleNode) return undefined;
  const articleNodes = childrenOf(articleNode);

  const title = orderedText(firstChild(articleNodes, "ArticleTitle")).replace(/\s+/g, " ").trim();
  if (!title) return undefined;

  const journalNode = firstChild(articleNodes, "Journal");
  const journalNodes = journalNode ? childrenOf(journalNode) : [];
  const journal = childText(journalNodes, "Title") || childText(journalNodes, "ISOAbbreviation") || undefined;
  const journalIssue = firstChild(journalNodes, "JournalIssue");
  const issueNodes = journalIssue ? childrenOf(journalIssue) : [];
  const volume = childText(issueNodes, "Volume") || undefined;
  const issue = childText(issueNodes, "Issue") || undefined;
  const year = yearFromPubDate(firstChild(issueNodes, "PubDate"));

  const pagination = firstChild(articleNodes, "Pagination");
  const paginationNodes = pagination ? childrenOf(pagination) : [];
  const startPage = childText(paginationNodes, "StartPage");
  const endPage = childText(paginationNodes, "EndPage");
  const pages = startPage
    ? endPage && endPage !== startPage
      ? `${startPage}-${endPage}`
      : startPage
    : childText(paginationNodes, "MedlinePgn") || undefined;

  let doi: string | undefined;
  for (const elocation of childElements(articleNodes, "ELocationID")) {
    const attrs = attributesOf(elocation);
    if ((attrs["@_EIdType"] ?? "").toLowerCase() === "doi") {
      doi = normalizeDoi(orderedText(elocation));
      if (doi) break;
    }
  }
  if (!doi) {
    const articleIdList = firstChild(citationNodes, "PubmedData")
      ? descendants(childrenOf(firstChild(citationNodes, "PubmedData")!), "ArticleId")
      : [];
    for (const articleId of articleIdList) {
      const attrs = attributesOf(articleId);
      if ((attrs["@_IdType"] ?? "").toLowerCase() === "doi") {
        doi = normalizeDoi(orderedText(articleId));
        if (doi) break;
      }
    }
  }

  const abstractNode = firstChild(articleNodes, "Abstract");
  const abstractParts: string[] = [];
  if (abstractNode) {
    for (const part of childElements(childrenOf(abstractNode), "AbstractText")) {
      const label = attributesOf(part)["@_Label"];
      const text = orderedText(part).replace(/\s+/g, " ").trim();
      if (!text) continue;
      abstractParts.push(label ? `${label}: ${text}` : text);
    }
  }

  const authorList = firstChild(articleNodes, "AuthorList");
  const authors = (authorList ? childElements(childrenOf(authorList), "Author") : [])
    .map(parseAuthor)
    .filter((author): author is Author => author !== undefined);

  const issn = childText(journalNodes, "ISSN") || undefined;
  const issnLinking = childText(journalNodes, "ISSNLinking") || undefined;

  return {
    title,
    authors,
    entryType: "article",
    isPreprint: false,
    source: "pubmed",
    ...(year ? { year } : {}),
    ...(journal ? { journal } : {}),
    ...(volume ? { volume } : {}),
    ...(issue ? { number: issue } : {}),
    ...(pages ? { pages } : {}),
    ...(issn ?? issnLinking ? { issn: issn ?? issnLinking } : {}),
    ...(doi ? { doi } : {}),
    ...(pmid ? { pmid } : {}),
    ...(abstractParts.length > 0 ? { abstract: abstractParts.join(" ") } : {}),
    ...(pmid ? { url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/` } : {}),
  };
}

/** Parses PubMed EFetch XML into canonical metadata records. */
export function parsePubMedXml(xml: string): PaperMetadata[] {
  const tree = parseOrderedXml(xml);
  const articleNodes = descendants(tree, "PubmedArticle");
  return articleNodes.map(parseArticle).filter((record): record is PaperMetadata => record !== undefined);
}

function firstAuthorFamily(author: string): string {
  const trimmed = author.trim();
  if (!trimmed) return "";
  if (trimmed.includes(",")) return trimmed.slice(0, trimmed.indexOf(",")).trim();
  const words = trimmed.split(/\s+/).filter(Boolean);
  return words[words.length - 1] ?? "";
}

/** Builds a PubMed query from title and first-author family name. */
export function buildPubMedTerm(query: Pick<ValidationQuery, "title" | "author">): string {
  const terms: string[] = [];
  if (query.title?.trim()) terms.push(`${query.title.trim()}[Title]`);
  const family = query.author ? firstAuthorFamily(query.author) : "";
  if (family) terms.push(`${family}[Author]`);
  return terms.join(" AND ");
}

function eutilsParams(env: CiteHubEnv): URLSearchParams {
  const params = new URLSearchParams();
  params.set("tool", "citehub");
  if (env.UNPAYWALL_EMAIL) params.set("email", env.UNPAYWALL_EMAIL);
  return params;
}

async function efetchByIds(ids: string[], env: CiteHubEnv): Promise<PaperMetadata[]> {
  const url = new URL(`${EUTILS_BASE}/efetch.fcgi`);
  url.searchParams.set("db", "pubmed");
  url.searchParams.set("id", ids.join(","));
  url.searchParams.set("retmode", "xml");
  for (const [key, value] of eutilsParams(env)) url.searchParams.set(key, value);
  const xml = await requestText(url, { headers: { Accept: "application/xml, text/xml" } }, { timeoutMs: 15_000, retries: 1 });
  return parsePubMedXml(xml);
}

/** Finds PubMed candidates by PMID or by title/author search. */
export async function lookupPubMed(query: ValidationQuery, env: CiteHubEnv): Promise<PaperMetadata[]> {
  if (query.ids.pmid) {
    const byPmid = await efetchByIds([query.ids.pmid], env);
    if (byPmid.length > 0) return byPmid;
  }
  const term = buildPubMedTerm(query);
  if (!term) return [];

  const searchUrl = new URL(`${EUTILS_BASE}/esearch.fcgi`);
  searchUrl.searchParams.set("db", "pubmed");
  searchUrl.searchParams.set("term", term);
  searchUrl.searchParams.set("retmode", "json");
  searchUrl.searchParams.set("retmax", "8");
  searchUrl.searchParams.set("sort", "relevance");
  for (const [key, value] of eutilsParams(env)) searchUrl.searchParams.set(key, value);
  const data = await requestJson<{ esearchresult?: { idlist?: string[] } }>(searchUrl, { headers: { Accept: "application/json" } }, { timeoutMs: 15_000, retries: 1 });
  const ids = data.esearchresult?.idlist ?? [];
  if (ids.length === 0) return [];
  return await efetchByIds(ids, env);
}
