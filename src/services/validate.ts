import { parseBibtexEntries } from "../domain/bibtex";
import { candidateMatchesEntry, extractBibEntryQuery, type BibEntryQuery } from "../domain/matching";
import { mergeAuthoritative } from "../domain/merge";
import type { PaperMetadata, ParsedBibEntry } from "../domain/types";
import { savePaper } from "../db/repository";
import type { DataSources, ValidationQuery } from "../sources/types";

export const FIXED_WARNING =
  "WARNING: No matching publication found; this BibTeX entry could not be verified.";

export interface ValidateResultItem {
  index: number;
  inputKey?: string;
  valid: boolean;
  bibtex?: string;
  warning?: string;
}

export interface ValidateOutput {
  results: ValidateResultItem[];
}

export interface ValidateDeps {
  db: D1Database;
  sources: DataSources;
}

function firstAuthorLookupName(query: BibEntryQuery): string | undefined {
  const first = query.authors[0];
  return first?.family?.trim() || undefined;
}

function toValidationQuery(query: BibEntryQuery): ValidationQuery {
  const author = firstAuthorLookupName(query);
  return {
    ids: query.ids,
    ...(query.title ? { title: query.title } : {}),
    ...(author ? { author } : {}),
    ...(query.year ? { year: query.year } : {}),
  };
}

async function gatherCandidates(query: BibEntryQuery, sources: DataSources): Promise<PaperMetadata[]> {
  const lookupQuery = toValidationQuery(query);
  const lookups: Array<() => Promise<PaperMetadata[]>> = [
    () => sources.lookupOpenAlex(lookupQuery),
    () => sources.lookupCrossref(lookupQuery),
    () => sources.lookupPubMed(lookupQuery),
    () => sources.lookupSemanticScholar(lookupQuery),
    () => sources.lookupArxiv(lookupQuery),
  ];
  const settled = await Promise.allSettled(lookups.map((run) => run()));
  const candidates: PaperMetadata[] = [];
  for (const outcome of settled) {
    if (outcome.status === "fulfilled") {
      for (const record of outcome.value) candidates.push(record);
    }
  }
  return candidates;
}

async function validateOne(entry: ParsedBibEntry, deps: ValidateDeps): Promise<{ valid: true; bibtex: string } | { valid: false }> {
  const query = extractBibEntryQuery(entry);
  if (query.threeGpp) {
    if (!query.title) return { valid: false };
    let candidates: PaperMetadata[] = [];
    try {
      candidates = await deps.sources.lookupThreeGpp({
        specNumber: query.threeGpp.number,
        ...(query.threeGpp.version ? { version: query.threeGpp.version } : {}),
        ...(query.threeGpp.type ? { type: query.threeGpp.type } : {}),
      });
    } catch {
      candidates = [];
    }
    const matched = candidates.filter((candidate) => candidateMatchesEntry(query, candidate));
    if (matched.length === 0) return { valid: false };
    const authoritative = mergeAuthoritative(matched);
    const saved = await savePaper(deps.db, authoritative, {
      preferredCitationKey: entry.citationKey,
      replaceMetadata: true,
    });
    return { valid: true, bibtex: saved.bibtex };
  }

  const hasIdentifier = Boolean(query.ids.doi || query.ids.arxiv || query.ids.pmid);
  const canAnchorMatch = Boolean(query.title && query.authors.length > 0 && query.year);
  if (!hasIdentifier && !canAnchorMatch) return { valid: false };

  const candidates = await gatherCandidates(query, deps.sources);
  const matched = candidates.filter((candidate) => candidateMatchesEntry(query, candidate));
  if (matched.length === 0) return { valid: false };

  const authoritative = mergeAuthoritative(matched);
  const saved = await savePaper(deps.db, authoritative, {
    preferredCitationKey: entry.citationKey,
    replaceMetadata: true,
  });
  return { valid: true, bibtex: saved.bibtex };
}

/** Validates one or more BibTeX entries, corrects/merges matches, and persists validated records. */
export async function validateBibtex(input: string | string[], deps: ValidateDeps): Promise<ValidateOutput> {
  const chunks = Array.isArray(input) ? input : [input];
  const entries: ParsedBibEntry[] = [];
  for (const chunk of chunks) {
    if (typeof chunk !== "string") throw new Error("BibTeX input must be a string or an array of strings");
    entries.push(...parseBibtexEntries(chunk));
  }
  if (entries.length === 0) throw new Error("Invalid BibTeX: no entries found");

  const results: ValidateResultItem[] = [];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]!;
    const outcome = await validateOne(entry, deps);
    if (outcome.valid) {
      results.push({ index, inputKey: entry.citationKey, valid: true, bibtex: outcome.bibtex });
    } else {
      results.push({ index, inputKey: entry.citationKey, valid: false, warning: FIXED_WARNING });
    }
  }
  return { results };
}
