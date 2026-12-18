import type { PaperMetadata } from "../domain/types";

export interface SourceSearchQuery {
  /** Normalized DOI or arXiv ID. */
  id?: string;
  query?: string;
  title?: string;
  author?: string;
  arxivCategory?: string;
  openalexField?: string;
  yearFrom?: number;
  yearTo?: number;
  sort: "relevance" | "date";
  limit: number;
  offset: number;
}

export interface SourceSearchPage {
  records: PaperMetadata[];
  total?: number;
}

export interface ValidationQuery {
  ids: { doi?: string; arxiv?: string; pmid?: string };
  title?: string;
  author?: string;
  year?: number;
}

export interface ThreeGppLookupQuery {
  specNumber: string;
  version?: string;
  type?: "TS" | "TR";
}

/** Minimal publication info returned by the Semantic Scholar batch endpoint. */
export interface SemanticScholarBatchInfo {
  doi?: string;
  arxivId?: string;
  title?: string;
  year?: number;
  venue?: string;
  isFormalVenue: boolean;
  url?: string;
}

export interface DataSources {
  searchOpenAlex(query: SourceSearchQuery): Promise<SourceSearchPage>;
  searchArxiv(query: SourceSearchQuery): Promise<SourceSearchPage>;
  lookupOpenAlex(query: ValidationQuery): Promise<PaperMetadata[]>;
  lookupCrossref(query: ValidationQuery): Promise<PaperMetadata[]>;
  lookupPubMed(query: ValidationQuery): Promise<PaperMetadata[]>;
  lookupSemanticScholar(query: ValidationQuery): Promise<PaperMetadata[]>;
  lookupArxiv(query: ValidationQuery): Promise<PaperMetadata[]>;
  lookupThreeGpp(query: ThreeGppLookupQuery): Promise<PaperMetadata[]>;
  getOpenAlexByDoi(doi: string): Promise<PaperMetadata | undefined>;
  getOpenAlexByArxivId(arxivId: string): Promise<PaperMetadata | undefined>;
  batchSemanticScholarByArxivIds(arxivIds: string[]): Promise<Map<string, SemanticScholarBatchInfo>>;
  batchOpenAlexByDois(dois: string[]): Promise<Map<string, PaperMetadata>>;
}
