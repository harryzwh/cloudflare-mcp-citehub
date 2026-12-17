PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS papers (
  canonical_key TEXT PRIMARY KEY,
  citation_key TEXT NOT NULL,
  title TEXT NOT NULL,
  authors_json TEXT NOT NULL,
  year INTEGER,
  venue TEXT,
  abstract TEXT NOT NULL DEFAULT '',
  bibtex TEXT NOT NULL,
  entry_type TEXT NOT NULL DEFAULT 'misc',
  doi TEXT,
  arxiv_id TEXT,
  pmid TEXT,
  openalex_id TEXT,
  semantic_scholar_id TEXT,
  fulltext_md TEXT NOT NULL DEFAULT '',
  fulltext_source TEXT NOT NULL DEFAULT 'none',
  fulltext_status TEXT NOT NULL DEFAULT 'none',
  fulltext_error TEXT,
  pdf_r2_key TEXT,
  pdf_source_url TEXT,
  pdf_url TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_papers_citation_key ON papers (citation_key);
CREATE INDEX IF NOT EXISTS idx_papers_updated_at ON papers (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_papers_doi ON papers (doi);
CREATE INDEX IF NOT EXISTS idx_papers_arxiv_id ON papers (arxiv_id);

CREATE TABLE IF NOT EXISTS paper_identifiers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  paper_key TEXT NOT NULL REFERENCES papers (canonical_key) ON DELETE CASCADE,
  type TEXT NOT NULL,
  value TEXT NOT NULL,
  normalized_value TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (type, normalized_value)
);

CREATE INDEX IF NOT EXISTS idx_paper_identifiers_paper_key ON paper_identifiers (paper_key);
CREATE INDEX IF NOT EXISTS idx_paper_identifiers_normalized_value ON paper_identifiers (normalized_value);
