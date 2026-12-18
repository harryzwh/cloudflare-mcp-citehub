import { parseBibtexAuthors } from "./authors";
import { canonicalArxivFromDoi, normalizeArxivId, normalizeDoi, normalizePmid } from "./identifiers";
import { firstAuthorMatches, normalizeTitleForMatch, tokenSimilarity } from "./text";
import {
  formatThreeGppVersion,
  normalizeThreeGppSpecNumber,
  parseThreeGppSpecReference,
  parseThreeGppVersion,
  stripThreeGppReleaseSuffix,
  type ParsedThreeGppRef,
} from "./threegpp";
import type { Author, PaperMetadata, ParsedBibEntry } from "./types";

export interface BibEntryIdentifiers {
  doi?: string;
  arxiv?: string;
  pmid?: string;
}

export interface BibEntryQuery {
  ids: BibEntryIdentifiers;
  threeGpp?: ParsedThreeGppRef;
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

  let threeGpp: ParsedThreeGppRef | undefined;
  for (const key of ["number", "note", "howpublished", "url"]) {
    const value = fields[key]?.trim();
    if (!value) continue;
    const parsed = parseThreeGppSpecReference(value);
    if (parsed) {
      threeGpp = parsed;
      break;
    }
  }
  if (threeGpp) {
    const rawType = fields.type?.trim().toUpperCase();
    const type = rawType === "TS" || rawType === "TR" ? rawType : threeGpp.type;
    let version = threeGpp.version;
    if (!version) {
      const revisionRaw = fields.revision?.trim() ?? fields.version?.trim();
      const parsedVersion = revisionRaw ? parseThreeGppVersion(revisionRaw) : undefined;
      if (parsedVersion) version = formatThreeGppVersion(parsedVersion);
    }
    threeGpp = {
      ...(type ? { type } : {}),
      number: threeGpp.number,
      ...(version ? { version } : {}),
      ...(threeGpp.release !== undefined ? { release: threeGpp.release } : {}),
    };
  }

  const title = fields.title?.trim() || undefined;
  const authors = parseBibtexAuthors(fields.author ?? "");
  const year = yearFromField(fields.year) ?? yearFromField(fields.date);
  return {
    ids,
    ...(threeGpp ? { threeGpp } : {}),
    ...(title ? { title } : {}),
    authors,
    ...(year ? { year } : {}),
  };
}

function threeGppTitleVariants(title: string): string[] {
  const base = stripThreeGppReleaseSuffix(title);
  const withoutParentheticals = base.replace(/\s*\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  return withoutParentheticals && withoutParentheticals !== base ? [base, withoutParentheticals] : [base];
}

function tokensContainSequence(longer: string[], shorter: string[]): boolean {
  if (shorter.length < 3 || shorter.length > longer.length) return false;
  for (let start = 0; start <= longer.length - shorter.length; start++) {
    let matched = true;
    for (let offset = 0; offset < shorter.length; offset++) {
      if (longer[start + offset] !== shorter[offset]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

function normalizedTokens(title: string): string[] {
  const normalized = normalizeTitleForMatch(title);
  return normalized ? normalized.split(" ") : [];
}

/** Compares normalized 3GPP titles, ignoring a trailing (Release N) suffix and parenthetical acronyms. */
export function threeGppTitleMatches(inputTitle: string, candidateTitles: string[]): boolean {
  const inputVariants = threeGppTitleVariants(inputTitle);
  if (inputVariants.every((variant) => normalizedTokens(variant).length === 0)) return false;
  return candidateTitles.some((candidate) => {
    const candidateVariants = threeGppTitleVariants(candidate);
    if (candidateVariants.every((variant) => normalizedTokens(variant).length === 0)) return false;
    return inputVariants.some((inputVariant) =>
      candidateVariants.some((candidateVariant) => {
        if (tokenSimilarity(inputVariant, candidateVariant) >= 0.9) return true;
        const inputTokens = normalizedTokens(inputVariant);
        const candidateTokens = normalizedTokens(candidateVariant);
        return (
          tokensContainSequence(candidateTokens, inputTokens) ||
          tokensContainSequence(inputTokens, candidateTokens)
        );
      }),
    );
  });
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

/** Applies the validate anchors, including the 3GPP spec-number + normalized-title rule. */
export function candidateMatchesEntry(query: BibEntryQuery, candidate: PaperMetadata): boolean {
  if (query.threeGpp) {
    if (!candidate.threeGpp) return false;
    if (normalizeThreeGppSpecNumber(query.threeGpp.number) !== candidate.threeGpp.number) return false;
    if (query.threeGpp.version && query.threeGpp.version !== candidate.threeGpp.version) return false;
    if (!query.title) return false;
    return threeGppTitleMatches(query.title, [candidate.title, ...(candidate.alternativeTitles ?? [])]);
  }
  if (isDirectIdentifierHit(query.ids, candidate)) return true;
  if (!query.title || query.authors.length === 0 || !query.year || !candidate.year) return false;
  if (Math.abs(query.year - candidate.year) > 1) return false;
  if (tokenSimilarity(query.title, candidate.title) < 0.9) return false;
  return firstAuthorMatches(query.authors, candidate.authors);
}
