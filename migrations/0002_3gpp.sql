-- Full-text Markdown for large documents (notably 3GPP specs) is stored in R2;
-- this column holds the R2 object key while fulltext_md stays available for legacy rows.
ALTER TABLE papers ADD COLUMN fulltext_r2_key TEXT;
