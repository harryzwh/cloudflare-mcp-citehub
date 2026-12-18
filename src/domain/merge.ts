import type { PaperMetadata, SourceName } from "./types";

export const SOURCE_PRIORITY: Record<SourceName, number> = {
  "3gpp": -1,
  openalex: 0,
  crossref: 1,
  pubmed: 2,
  semantic_scholar: 3,
  arxiv: 4,
};

const FILLABLE_FIELDS: Array<keyof PaperMetadata> = [
  "year", "month", "journal", "booktitle", "volume", "number", "pages", "publisher", "address", "edition",
  "series", "school", "institution", "doi", "arxivId", "pmid", "openalexId", "semanticScholarId",
  "abstract", "url", "isbn", "issn", "primaryClass", "citationCount", "oaPdfUrl", "threeGpp",
  "alternativeTitles",
];

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);
}

/** Published records first, then by source priority: OpenAlex > Crossref > PubMed > Semantic Scholar > arXiv. */
export function compareAuthority(a: PaperMetadata, b: PaperMetadata): number {
  const preprintA = a.isPreprint ? 1 : 0;
  const preprintB = b.isPreprint ? 1 : 0;
  if (preprintA !== preprintB) return preprintA - preprintB;
  return (SOURCE_PRIORITY[a.source] ?? 99) - (SOURCE_PRIORITY[b.source] ?? 99);
}

/** Merges records for the same paper, keeping the highest-authority metadata and filling missing fields from lower sources. */
export function mergeAuthoritative(candidates: PaperMetadata[]): PaperMetadata {
  if (candidates.length === 0) throw new Error("mergeAuthoritative requires at least one candidate");
  const ordered = [...candidates].sort(compareAuthority);
  const top = ordered[0]!;
  const merged: PaperMetadata = { ...top, authors: [...top.authors] };

  for (const lower of ordered.slice(1)) {
    if (merged.authors.length === 0 && lower.authors.length > 0) merged.authors = [...lower.authors];
    for (const field of FILLABLE_FIELDS) {
      if (!isBlank((merged as unknown as Record<string, unknown>)[field])) continue;
      if (field === "doi" && lower.isPreprint) continue;
      const value = (lower as unknown as Record<string, unknown>)[field];
      if (!isBlank(value)) (merged as unknown as Record<string, unknown>)[field] = value;
    }
  }

  if (merged.entryType === "misc" && !merged.isPreprint) {
    const specific = ordered.find((record) => !record.isPreprint && record.entryType !== "misc");
    if (specific) merged.entryType = specific.entryType;
  }
  return merged;
}
