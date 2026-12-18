import type { ThreeGppSpecInfo } from "./threegpp";

export type SourceName = "openalex" | "crossref" | "pubmed" | "semantic_scholar" | "arxiv" | "3gpp";

export type BibEntryType =
  | "article"
  | "inproceedings"
  | "incollection"
  | "book"
  | "phdthesis"
  | "mastersthesis"
  | "techreport"
  | "misc";

export interface Author {
  given?: string;
  family: string;
  /** True for corporate/institutional authors such as 3GPP that stay braces-protected in BibTeX. */
  corporate?: boolean;
}

/** Canonical bibliographic metadata shared by all sources and by BibTeX assembly. */
export interface PaperMetadata {
  title: string;
  authors: Author[];
  year?: number;
  month?: number;
  entryType: BibEntryType;
  journal?: string;
  booktitle?: string;
  volume?: string;
  number?: string;
  pages?: string;
  publisher?: string;
  address?: string;
  edition?: string;
  series?: string;
  school?: string;
  institution?: string;
  doi?: string;
  arxivId?: string;
  pmid?: string;
  openalexId?: string;
  semanticScholarId?: string;
  abstract?: string;
  url?: string;
  isbn?: string;
  issn?: string;
  primaryClass?: string;
  source: SourceName;
  isPreprint: boolean;
  citationCount?: number;
  /** Source URL that actually serves the PDF, when known. */
  oaPdfUrl?: string;
  /** Structured 3GPP specification identity for versioned TS/TR records. */
  threeGpp?: ThreeGppSpecInfo;
  /** Alternate official titles used for matching, e.g. the short DynaReport title. */
  alternativeTitles?: string[];
}

export interface ParsedBibEntry {
  entryType: string;
  citationKey: string;
  fields: Record<string, string>;
}

export type ReadingLevel = "abs" | "fulltext" | "bibtex" | "pdf";
