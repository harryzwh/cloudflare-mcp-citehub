import { parseBibtexAuthors } from "./authors";
import { canonicalArxivFromDoi, normalizeArxivId, normalizeDoi, normalizePmid } from "./identifiers";
import { firstAuthorMatches, tokenSimilarity } from "./text";
import type { Author, PaperMetadata, ParsedBibEntry } from "./types";

export interface BibEntryIdentifiers {
  doi?: string;
  arxiv?: string;
  pmid?: string;
}

export interface BibEntryQuery {
  ids: BibEntryIdentifiers;
  title?: string;
  authors: Author[];
  year?: number;
}

function yearFromField(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const match = /(?:^|\D)(\d{4})(?:\D|$)/.exec(value);
  if (!match) return undefined;
  const year = Number(match[1]);
  return year >= 1000 && year <= 2999 ? year : undefined;
}

/** Extracts normalized lookup keys, title, authors, and year from a parsed BibTeX entry. */
export function extractBibEntryQuery(entry: ParsedBibEntry): BibEntryQuery {
  const fields = entry.fields;
  const ids: BibEntryIdentifiers = {};

  const addDoi = (raw: string | undefined) => {
    const doi = raw ? normalizeDoi(raw) : undefined;
    if (!doi) return;
    const arxiv = canonicalArxivFromDoi(doi);
    if (arxiv) ids.arxiv ??= arxiv;
    else ids.doi ??= doi;
  };
  const addArxiv = (raw: string | undefined) => {
    const arxiv = raw ? normalizeArxivId(raw) : undefined;
    if (arxiv) ids.arxiv ??= arxiv;
  };

  addDoi(fields.doi);
  if (fields.eprint) {
    if (!fields.archiveprefix || /arxiv/i.test(fields.archiveprefix)) addArxiv(fields.eprint);
  }
  if (fields.url) {
    addArxiv(fields.url);
    addDoi(fields.url);
  }
  if (fields.pmid) {
    const pmid = normalizePmid(fields.pmid);
    if (pmid) ids.pmid ??= pmid;
  }

  const title = fields.title?.trim() || undefined;
  const authors = parseBibtexAuthors(fields.author ?? "");
  const year = yearFromField(fields.year) ?? yearFromField(fields.date);
  return { ids, ...(title ? { title } : {}), authors, ...(year ? { year } : {}) };
}

/** True when an input DOI/arXiv ID/PMID directly identifies the candidate record. */
export function isDirectIdentifierHit(input: BibEntryIdentifiers, candidate: PaperMetadata): boolean {
  const candidateDoi = candidate.doi ? normalizeDoi(candidate.doi) : undefined;
  const candidateArxiv = candidate.arxivId
    ? normalizeArxivId(candidate.arxivId)
    : candidateDoi
      ? normalizeArxivId(candidateDoi)
      : undefined;
  const candidatePmid = candidate.pmid ? normalizePmid(candidate.pmid) : undefined;

  if (input.doi && candidateDoi && !candidateDoi.startsWith("10.48550/arxiv.") && input.doi === candidateDoi) return true;
  if (input.arxiv && candidateArxiv && input.arxiv === candidateArxiv) return true;
  if (input.pmid && candidatePmid && input.pmid === candidatePmid) return true;
  return false;
}

/** Applies the agreed validate anchors: direct ID hit, or title similarity + first author + year ±1. */
export function candidateMatchesEntry(query: BibEntryQuery, candidate: PaperMetadata): boolean {
  if (isDirectIdentifierHit(query.ids, candidate)) return true;
  if (!query.title || query.authors.length === 0 || !query.year || !candidate.year) return false;
  if (Math.abs(query.year - candidate.year) > 1) return false;
  if (tokenSimilarity(query.title, candidate.title) < 0.9) return false;
  return firstAuthorMatches(query.authors, candidate.authors);
}
