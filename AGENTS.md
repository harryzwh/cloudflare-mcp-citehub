# CiteHub

CiteHub is an MCP-based literature management service. It searches arXiv and OpenAlex, resolves exact 3GPP TS/TR specification versions, validates and corrects BibTeX entries, caches full text on demand, and serves papers through MCP resources.

## Stack and Constraints

- TypeScript + pnpm. Deployment target: Cloudflare Workers (Workers Free plan). Local development uses Wrangler to emulate the runtime.
- Production storage and compute: Cloudflare D1, R2, and SQLite-backed Durable Objects.
- Current phase: implement and test locally only. **Do not deploy to Cloudflare until the user explicitly gives the deployment instruction.**
- `.cloudflare-env` contains local development secrets (`CLOUDFLARE_API_TOKEN`, `MCP_AUTH_TOKEN`, `OPENALEX_API_KEY`, `UNPAYWALL_EMAIL`). Never commit, print, or leak them. Inject them locally through `.dev.vars` or a Wrangler env file; store them as Worker secrets / runtime vars in production.
- Workers Free hard limits: 10 ms CPU per regular Worker request, 50 subrequests per request, 128 MB memory, and 100,000 requests per day. SQLite-backed Durable Objects are available on the Free plan and get 30 s of CPU per request by default. Heavy full-text processing must therefore run inside a Durable Object; do not replace `@firecrawl/pdf-inspector-wasm` with Workers AI.
- **All repository documentation, code comments, identifiers, log messages, and user-facing messages must be written in English.**

## Grilling sessions

When running a grilling session (`grilling`, `grill-me`, `grill-with-docs`, or any skill built on them), ask each round's frontier questions using the `question` tool instead of a plain-text block:

- Give each question a short header and the question itself.
- Offer 2-4 concrete options. Put the recommended answer first and mark it `(Recommended)`.
- Keep option descriptions to a sentence.
- Don't add a manual "other" option, the tool already provides a freeform slot.
- Batch the whole frontier into as few `question` calls as the tool's per-call question limit allows.

## Agreed Contracts

### 1. Access, Authentication, and Data Scope

- MCP endpoint: `/mcp`, **stateless Streamable HTTP** with JSON responses. No SSE sessions and no Durable Object for protocol sessions.
- Every `/mcp` request requires `Authorization: Bearer <MCP_AUTH_TOKEN>`; otherwise return 401.
- Single global shared library: all authenticated calls share the same D1 data and R2 files. No per-user or per-token isolation.
- File download endpoint `/file/{identifier}` is **public and read-only**, because MCP clients and browsers usually cannot attach an Authorization header when opening a download URL. `/file` only reads already-cached files from R2 (PDF for regular papers, Word `.docx` for 3GPP papers); it never triggers downloads or conversions.
- An unauthenticated `GET /health` may be provided. It only reports service health and must not expose configuration.

### 2. Domain Model and Identity

- A paper's preprint and formally published version are stored as a **single Paper**. DOI, arXiv ID, PMID, OpenAlex ID, Semantic Scholar ID, and other identifiers live in an identifier alias table and all resolve to the same Paper.
- Each 3GPP TS/TR specification **version** is a separate Paper: `(number, version)` is unique, with canonical key `3gpp:<number>@<version>` (for example `3gpp:38.300@19.5.0`). The alias identifier type is `3gpp`, normalized as `<number>@<version>` and valued as `TS|TR <number> V<version>`. Different versions have independent metadata, BibTeX, full-text, and file caches.
- **Canonical Paper Key** priority: `DOI` > `arXiv ID` > `3gpp:<number>@<version>` > `bibtex:<hash>`. When none of DOI, arXiv ID, or a 3GPP version exists, use a stable hash of the normalized BibTeX content.
- Canonical DOI form omits the `https://doi.org/` prefix and is lowercase. arXiv IDs keep their original form (for example `2401.12345` or `hep-th/9901001`).
- In `paper://` URIs the identifier keeps its raw slashes, and the last `/` separates the reading level. Percent-encoded identifiers are also accepted. Examples:
  - `paper://10.1038/nature14539/abs`
  - `paper://2401.12345/fulltext`
  - `paper://hep-th/9901001/bibtex`
  - `paper://smith2024attention/pdf`
  - `paper://3gpp:38.300@19.5.0/fulltext` or `paper://TS%2038.300%20V19.5.0/abs`
- Citation Keys must resolve uniquely within the library:
  - Generation rule: first author's family name (ASCII-folded, lowercase, diacritics and whitespace removed) + four-digit year + the first two lowercase title words after removing LaTeX/punctuation and filtering English stop words. If the title has fewer than two content words, use the available words. If non-Latin text yields no ASCII token, fall back to `anon` for the author part and `paper` for the title part.
  - 3GPP generation rule: `3gpp<spec digits>v<major>_<technical>_<editorial>` (for example `3gpp38300v19_5_0`; multi-part numbers keep their hyphen, for example `3gpp38101-1v19_7_0`).
  - On a generated-key collision, append `a`, `b`, `c`, ... to the new entry until the key is unique.
  - A custom Citation Key present in `validate` input is preserved as-is. If it collides with another Paper in the library, append `a`/`b`/`c`/... to the **new** entry and return the updated BibTeX and key to the caller.
- `search`, `validate`, and `list` are MCP **tools**. Only `read` is an MCP **resource**.

### 3. MCP Tools

Every tool returns MCP `content` (JSON text) and, when supported by the SDK version, `structuredContent`. Declare strict input and output schemas.

#### `search`

Search arXiv and OpenAlex, resolve exact 3GPP specification references, merge/deduplicate results, and insert or update papers in the library. **Never downloads full text.**

```ts
{
  id?: string;               // DOI or arXiv ID, or 3GPP reference such as TS 38.300 V19.5.0
  query?: string;            // Free-text keywords
  title?: string;            // Title words
  author?: string;           // Author name
  arxiv_category?: string;   // Example: cs.CL; applies to arXiv only
  openalex_field?: string;   // OpenAlex field ID or name; applies to OpenAlex only
  year_from?: number;        // Inclusive
  year_to?: number;          // Inclusive
  sources?: ("arxiv" | "openalex" | "3gpp")[]; // Defaults to arXiv and OpenAlex
  sort?: "relevance" | "date";        // Default relevance; date is newest first
  limit?: number;            // Default 10, maximum 50
  offset?: number;           // Default 0
}
```

- At least one of `id`, `query`, `title`, or `author` must be provided.
- **`sort=citations` is not supported** because arXiv has no citation counts and cross-source citation ranking is not comparable. The schema accepts only `relevance | date`.
- By default, query both arXiv and OpenAlex. Merge the same paper by identifiers (DOI / arXiv ID / PMID). When no shared identifier exists, fall back to normalized title + first author + year.
- 3GPP search is **exact specification number/version lookup only**; there is no 3GPP title or full-text search. `id` accepts forms such as `TS 38.300 V19.5.0`, `TR 22.837 V19.4.0`, `TS 38.300`, or archive URLs; a reference without a version resolves the latest official version (major ≥ 3). An `id` recognized as 3GPP automatically queries the 3GPP source and does not query arXiv/OpenAlex. `sources: ["3gpp"]` without a 3GPP `id` returns no results and a warning.
- For 3GPP results, `abstract` is always the empty string in `search` (full text is never downloaded; cached scope is not read into search results), `authors` is the corporate author `{{3GPP}}`, `venue` is `3rd Generation Partnership Project`, and `identifiers.threeGpp` carries `{ type, number, revision, release }`. BibTeX is built from official DOCX cover metadata (only the cover prefix of the archive zip is streamed; the full document is never downloaded or stored during search).
- Each result includes at least: canonical paper key, citation key, title, authors, year, venue, abstract, BibTeX, identifiers, and the four `paper://` URIs. `search` returns BibTeX and abstract.
- arXiv results must be checked for a formally published record: use the **Semantic Scholar batch endpoint** to obtain the DOI/formal venue for all arXiv results, then use **OpenAlex batch lookup by DOI** to fetch authoritative metadata. When a published record exists, use the published BibTeX and merge it into the same Paper; otherwise keep the arXiv BibTeX. Do not run the full five-source `validate` flow for every result.
- If one source fails, return partial results from the other source along with a warning instead of failing the whole call.

#### `validate`

Validate one or more BibTeX entries, correct/complete them, and persist matched entries.

```ts
// Input
{ bibtex: string | string[] } // A single string may contain multiple entries; each array item may contain one or more.

// Output
{
  results: Array<{
    index: number;
    inputKey?: string;      // Citation key from the input
    valid: boolean;
    bibtex?: string;        // On success: corrected and completed BibTeX including the final key
    warning?: string;       // On failure: fixed English warning
  }>
}
```

- A single unmatched entry is marked `valid: false` with the warning and does not fail the whole tool call. If the BibTeX syntax cannot be parsed at all, return a tool error.
- **Fixed warning text** when no matching source is found:

  `WARNING: No matching publication found; this BibTeX entry could not be verified.`

- Match anchors (any one is sufficient):
  1. **Direct identifier hit**: the input DOI or arXiv ID matches any trusted source. `10.48550/arXiv.*` is treated as an arXiv ID. This path does not require title, author, or year to match first.
  2. **Normalized title + first author + year within ±1**:
     - Title: strip LaTeX/HTML markup, punctuation, case, and diacritics, then tokenize. Token-sequence similarity must satisfy `1 - tokenEditDistance / max(tokenCountA, tokenCountB) >= 0.9`, allowing minor spelling differences.
     - First author: normalized family names must be equal. When both names include a given name, their first initials must match; when only one includes a given name, compare family names only.
     - Year: the input year and source year may differ by at most 1. Without an input year, only a direct identifier hit can validate.
   3. **3GPP specification number + normalized title**:
     - An entry is recognized as 3GPP when a 3GPP specification reference is found in `number`, `note`, `howpublished`, or `url` (for example `TR 22.837 V19.4.0`, an archive zip URL, or a DynaReport URL), or via the split `type`/`number`/`revision` BibTeX fields (for example `type = {TS}`, `number = {23.137}`, `revision = {20.0.0}`).
     - The specification number must match and the normalized title must match the official cover title (or the fallback DynaReport title when the cover is unavailable), including when one title is a contained token sequence of the other. Title matching strips LaTeX/HTML, punctuation, case, diacritics, a trailing `(Release N)` suffix, and optional parenthetical acronyms such as `(ISAC)`; token similarity must be ≥ 0.9 or one normalized title sequence must contain the other.
     - Input author and year are **not required to match** for 3GPP entries. If a version is present, that exact version is used; otherwise the latest official version (major ≥ 3) is used. After a match, all fields (including author `{{3GPP}}`, year, month) are rewritten from the official version metadata.
     - Recognized 3GPP entries query only the 3GPP source and skip the other five validation sources.
- Validation sources: OpenAlex, Crossref, PubMed, Semantic Scholar, arXiv, and the 3GPP archive. All five general sources participate for non-3GPP entries; the 3GPP source participates for 3GPP entries.
- **Authority order**: formally published versions beat preprints. Among published records, trust **OpenAlex > Crossref > PubMed > Semantic Scholar > arXiv**; 3GPP archive records are authoritative for 3GPP standards. Missing fields in a higher-priority source are filled from lower-priority sources. An arXiv record with a DOI-bearing published version must always use the published record.
- On a match, **rewrite all bibliographic fields from the source** (title, authors, year, month, venue, volume/issue/pages, DOI, URL, entry type, etc.). Only the custom citation key is preserved per the collision rule above. Never write unmatched entries to the database.
- Validated entries share the same Paper and identifier tables as `search`: deduplicate, merge identifiers, and update the existing record with the canonical validated information.
- Never embed the abstract in the BibTeX string. Store it separately in the database and return it in tool results.

#### `list`

- Input: `{ limit?: number; offset?: number }`. `limit` defaults to 20 and is capped at 50; `offset` defaults to 0.
- Each item in `items` contains **only `{ bibtex, abstract }`**. It must not return full text, PDF links, resource URIs, or other fields.
- `list` never triggers downloads. For 3GPP entries, `abstract` is the cached `1 Scope` text when a full-text acquisition has already happened, and the empty string otherwise.
- Returns all cached papers in the library, ordered by `updated_at` descending, with pagination metadata (`limit`, `offset`).

### 4. MCP Resources and Reading

- **Only `read` is exposed as an MCP resource capability.** Implement `resources/read` for `paper://{identifier}/{level}`, where `level` is one of `abs`, `fulltext`, `bibtex`, or `pdf`. Do not expose `resources/list` or `resources/templates/list`; listing is handled by the `list` tool. Search results provide ready-to-use `paper://` URIs, and clients can also construct URIs directly from a citation key in BibTeX.
- The read handler must accept raw DOI slashes (for example `paper://10.1038/nature14539/abs`) as well as percent-encoded identifiers.
- `resources/read` returns `contents` in these forms:
  - `abs`: **plain text**, the paper abstract (`text/plain`). For 3GPP papers this is the TS/TR `1 Scope` text.
  - `bibtex`: **plain text**, the complete BibTeX entry (`text/plain`).
  - `fulltext`: **plain-text Markdown** (`text/markdown`).
  - `pdf`: **JSON string** (`application/json`), for example `{"status":"ready","url":"https://<host>/file/<identifier>"}`. When unavailable, return `{"status":"scanned|unavailable|failed|too_large|timeout","message":"..."}`. For 3GPP papers `pdf` returns the Word `.docx` download URL instead of a PDF.
- For non-3GPP papers, `abs` and `bibtex` read strictly from the database and never trigger downloads. For 3GPP papers, an explicit `abs` read returns the cached scope from D1 when present; otherwise it triggers the 3GPP full-text pipeline (download/convert/cache Word, Markdown, and scope) and returns the scope. `bibtex` always reads strictly from the database. If the identifier is not in the library, return a not-found error. Identifiers may be a DOI, arXiv ID, 3GPP specification reference, `bibtex:<hash>`, or citation key.
- If a citation key resolves to multiple Papers (only possible from legacy or inconsistent data), return an ambiguity error listing candidate identifiers.
- `fulltext` and `pdf` (and explicit 3GPP `abs`) trigger the same full-text acquisition and conversion pipeline and share its cache:
  - **3GPP papers** use the archived `.docx` zip as their source. The DO downloads the zip (50 MB limit), extracts the `.docx` Word file, parses `word/document.xml` with a streaming XML tokenizer (no full-document string/DOM), converts headings/lists/tables to Markdown, extracts the plain-text `1 Scope` clause, stores the Word file in R2 as `docs/<sha256(canonical_key)>.docx`, stores Markdown in R2 as `fulltext/<sha256(canonical_key)>.md`, writes `fulltext_r2_key`, Word key (`pdf_r2_key`), status `ready`, and `fulltext_source = "3gpp_docx"` to D1, and stores the scope in `papers.abstract` (and `metadata_json`). 3GPP papers do not acquire or convert PDFs and do not use `scanned` status. `pdf` serves the cached Word `.docx` file via `/file/{identifier}`.
  - **Non-3GPP papers**: even when a DOI or published record exists, first try to find an arXiv preprint for the paper (via an existing alias or an arXiv lookup by DOI/title). Prefer the arXiv **HTML** version for Markdown conversion while also downloading the PDF. If arXiv HTML does not exist or fails, fall back to PDF-to-Markdown conversion.
  - Without an arXiv PDF, use the open-access PDF URL provided by OpenAlex.
  - Without an OA PDF, fetch the PDF from `https://sci-net.xyz/{doi}`: parse the PDF link inside `<div class="pdf">` (the site currently uses `iframe[src]`; also accept `a[href]`), resolve relative URLs, and verify the PDF magic bytes.
  - sci-net is the last-resort fallback and is **enabled by default**. Provide the `SCINET_ENABLED` runtime variable (default `"true"`; set to `"false"` to disable it).
  - PDF conversion uses `@firecrawl/pdf-inspector-wasm` inside a SQLite-backed Durable Object. Do not replace it with Workers AI.
  - Limit each PDF/archive to **50 MB** and a total processing budget of **25 seconds** for network plus conversion (the DO hard CPU limit is 30 seconds). On excess, record the status and return a clear message.
  - **Scanned PDF** (`pdfType` is `Scanned` or `ImageBased`, or `pagesNeedingOcr` is non-empty): do not convert to Markdown and do not store the PDF in R2. Record status `scanned` in D1 and return a hint message for `fulltext`/`pdf` requests (`fulltext` returns a text hint; `pdf` returns JSON with `status: "scanned"`).
  - Text-based PDF (non-3GPP): store the PDF in R2 (binding `PDF_BUCKET`) and write the R2 key, source URL, and status to D1. Store Markdown (from arXiv HTML when available, otherwise PDF conversion) in the D1 full-text column and mark status `ready`. `/file/{identifier}` serves this PDF.
  - For 3GPP papers, large Markdown is stored in R2 (`fulltext_r2_key`) instead of the D1 `fulltext_md` column because D1 limits a row to 2 MB. `/file/{identifier}` serves the cached Word `.docx` file.
  - Transient failures (network, timeout, conversion errors) may be retried on the next read. `scanned` is terminal and must not be downloaded or converted again.

### 5. Durable Object Architecture

- One DO instance per Paper: `env.PAPER_PROCESSOR.idFromName(canonicalKey)`, class `PaperProcessor`, migrated with `new_sqlite_classes` (the Free plan supports only the SQLite backend).
- The DO handles only the full-text pipeline: locating sources, downloading, size checks, scanned-PDF detection, WASM PDF conversion, HTML-to-Markdown conversion, 3GPP archive/DOCX streaming conversion and scope extraction, R2 writes, and D1 status/full-text updates. Concurrent `fulltext`/`pdf`/3GPP-`abs` requests for the same Paper are serialized by the DO to avoid duplicate downloads and conversions.
- The Worker handles authentication, the MCP protocol, `search` / `validate` / `list` / `bibtex`, cached 3GPP `abs`, and the `/file` and `/health` routes. If `search`/`validate` CPU usage approaches the Free 10 ms limit in practice, optimize parsing and batching first without changing the external contract.

### 6. BibTeX Assembly Rules

- Encoding is UTF-8. Preserve Unicode in author names and titles (for example `é`, CJK characters). Escape LaTeX special characters `& % # _` in text fields as `\&`, `\%`, `\#`, and `\_`. Output `doi`, `url`, and `eprint` verbatim without escaping.
- Preserve **all** authors and format the author field as `Last, First and Last, First` (family name first, comma, given name, joined by ` and `). **Never use `et al.`** When a source has no given name, output only the family name for that author. Corporate authors such as 3GPP use `{{3GPP}}` (an extra pair of braces so BibTeX keeps them intact).
- Normalize page ranges to `--` (double hyphen).
- Title capitalization protection: first escape LaTeX special characters, then apply the following function to the title. It matches the user-provided implementation and is idempotent; tokens already inside braces are left untouched:

```ts
/**
 * Braces title tokens whose casing is "irregular" — anything carrying an
 * uppercase letter that is not a plain Capitalized word (`Xxxx`): MIMO, 6G,
 * IoT, mmWave, GHz, QEdgeChainDB. BibTeX styles lowercase unbraced title
 * words, which would destroy these. Tokens already inside braces are left
 * untouched, so the function is idempotent.
 */
export function protectAcronyms(title: string): string {
  const chunks = title.match(/[A-Za-z0-9]+|[^A-Za-z0-9]+/g) ?? [];

  let depth = 0;
  let out = "";
  for (const chunk of chunks) {
    if (/^[A-Za-z0-9]+$/.test(chunk)) {
      if (depth === 0 && /[A-Z]/.test(chunk) && !/^[A-Z][a-z]*$/.test(chunk)) {
        out += `{${chunk}}`;
        continue;
      }
      out += chunk;
      continue;
    }
    for (const ch of chunk) {
      if (ch === "{") depth++;
      else if (ch === "}") depth = Math.max(0, depth - 1);
    }
    out += chunk;
  }
  return out;
}
```

- Map entry types by publication type:
  - Journal article → `@article`: author, title, journal, year, volume, number, pages, publisher, doi, url, issn.
  - Conference paper → `@inproceedings`: author, title, booktitle, year, pages, publisher, doi, url.
  - Book chapter → `@incollection`: author, title, booktitle, year, pages, publisher, doi, url, isbn.
  - Book → `@book`: author/editor, title, year, publisher, edition, series, doi, url, isbn.
  - Thesis → `@phdthesis` / `@mastersthesis`: author, title, school, year, url.
  - Report → `@techreport`: author, title, year, month (if present, emitted as a three-letter BibTeX month macro), institution, number, url. 3GPP reports split the report identity into `type = {TS|TR}`, `number = {<spec number>}` (for example `23.137`), and `revision = {<version>}` (for example `20.0.0`), in addition to the official DOCX cover title including `(Release NN)`, `author = {{3GPP}}`, `institution = {3rd Generation Partnership Project}`, the cover date's `year`/`month`, and `url = {https://www.3gpp.org/dynareport/<spec number without dot>.htm}`.
  - Preprint or unknown type without a formal venue → `@misc`: author, title, year, eprint, archivePrefix, primaryClass, doi (if any), url. arXiv entries must include at least `eprint`, `archivePrefix = {arXiv}`, `primaryClass`, and `url = {https://arxiv.org/abs/<id>}`.
- Emit only fields with values, in a stable field order. Do not apply title-case protection to journal or conference names. Use `https://doi.org/<doi>` or the source landing page URL for `url`.
- Never include the abstract or keywords in the BibTeX string; return them separately in the database and tool results.

### 7. Data Sources and External APIs

- `search` uses the arXiv API and OpenAlex API, plus exact 3GPP specification lookups from the 3GPP archive. `validate` uses OpenAlex, Crossref, PubMed E-utilities, Semantic Scholar Graph API, the arXiv API, and the 3GPP archive.
- 3GPP archive source: directory listings and zip files under `https://www.3gpp.org/ftp/Specs/archive/{series}_series/{spec}/` (filename version code is three base36 characters major/technical/editorial, e.g. `38300-j50.zip` = V19.5.0; rare legacy versions use six decimal digits), DynaReport metadata at `https://www.3gpp.org/dynareport/{spec number without dot}.htm` (also used as the BibTeX `url`), and authoritative cover fields parsed from the `.docx` cover page. Search/validate read at most a 128 KB range prefix of the archive zip to parse cover metadata and cancel the response; they never download or store full text. 3GPP itself does not provide PDFs for these papers; the archived DOCX is authoritative.
- Use `OPENALEX_API_KEY` for OpenAlex. Use `UNPAYWALL_EMAIL` as the polite-pool contact email for Crossref, PubMed, and Unpaywall. Semantic Scholar works without a key by default; if `SEMANTIC_SCHOLAR_API_KEY` is provided later, use it automatically.
- Reconstruct OpenAlex abstracts from `abstract_inverted_index`; parse PubMed abstracts from EFetch. Set timeouts on all external requests, handle 429/5xx responses, and degrade gracefully.
- Published-record check for arXiv search results: call the Semantic Scholar batch endpoint once for all arXiv results, extract DOIs/formal venues, then batch-fetch authoritative metadata from OpenAlex by DOI. Merge and persist the results.
- `openalex_field` accepts a field ID or display name. Resolve display names to IDs through the OpenAlex fields endpoint and filter by `primary_topic.field.id`. Map `arxiv_category` directly to an arXiv `cat:` condition.
- External API data is metadata input only. Before writing to the database, every record must pass through the unified Paper normalization, identifier merging, and BibTeX assembly pipeline.

### 8. Storage Model (D1 + R2)

- `papers`: at least `canonical_key` (PK), `citation_key` (indexed, preferably unique), `title`, `authors_json`, `year`, `venue`, `abstract`, `bibtex`, `fulltext_md`, `fulltext_r2_key`, `fulltext_source` (`arxiv_html|pdf|3gpp_docx|none`), `fulltext_status` (`none|processing|ready|scanned|unavailable|failed|too_large|timeout`), `fulltext_error`, `pdf_r2_key` (also holds the Word `.docx` key for 3GPP), `pdf_source_url`, `pdf_url` (public `/file/...` path or basis for generating it), `metadata_json` (source metadata, 3GPP identity, cover month, and citation counts if any), `created_at`, and `updated_at`.
- `paper_identifiers`: `paper_key` foreign key, `type` (`doi|arxiv|pmid|openalex|semantic_scholar|3gpp|...`), `value`, and `normalized_value`, unique on `(type, normalized_value)`. Identifier resolution checks this table first, then falls back to citation keys. 3GPP aliases use normalized `<number>@<version>`.
- When merging a DOI/published version with an arXiv preprint: use the higher-priority identifier (DOI) as the canonical key and point the old canonical key and all other identifiers at the new Paper. Existing alias `paper://` URIs must still resolve to the same record.
- R2 stores PDFs that passed scanned-PDF detection (keys such as `pdfs/<sha256(canonical_key)>.pdf`), 3GPP Word files (`docs/<sha256(canonical_key)>.docx`), and large 3GPP Markdown (`fulltext/<sha256(canonical_key)>.md`). Never use a raw DOI as an object key.

### 9. Suggested Code Structure

- `src/index.ts`: Worker entry point for authentication, routing (`/mcp`, `/file/*`, `/health`), the MCP handler, and DO forwarding.
- `src/mcp/`: register the `search`, `validate`, and `list` tools plus the `paper://` resource read handler.
- `src/domain/`: Paper normalization, identifiers and canonical keys (including `threegpp.ts` for specification references, version codes, 3GPP canonical/citation keys, and release/title helpers), BibTeX parsing/assembly, citation keys, title protection, author normalization, and match similarity.
- `src/sources/`: `arxiv.ts`, `openalex.ts`, `crossref.ts`, `pubmed.ts`, `semantic-scholar.ts`, `threegpp.ts`, `docx.ts`, and `scinet.ts`.
- `src/services/`: persistence/merging, the validate flow, search merging, and the arXiv published-record check.
- `src/durable-objects/paper-processor.ts`: full-text pipeline and `@firecrawl/pdf-inspector-wasm` initialization/conversion.
- `migrations/`: D1 SQL. `test/`: unit tests and Wrangler integration tests.
- Suggested Wrangler bindings: `DB` (D1), `PDF_BUCKET` (R2), and `PAPER_PROCESSOR` (Durable Object). Runtime variables: `MCP_AUTH_TOKEN`, `OPENALEX_API_KEY`, `UNPAYWALL_EMAIL`, `SCINET_ENABLED`, and optional `SEMANTIC_SCHOLAR_API_KEY`. Do not configure a Workers AI binding.

### 10. Local Testing and Deployment

- Local flow: `pnpm install` → local D1 migrations → `wrangler dev`. Verify with an MCP client (SDK Client + Streamable HTTP transport): `tools/list`, `tools/call` for `search` / `validate` / `list`, `resources/read`, plus `/file` and `/health`.
- Prefer mocked external APIs for deterministic tests. Also provide an optional live smoke test that reads secrets from `.cloudflare-env` to verify real data sources; never hardcode secrets. Cover identifier merging, citation-key collisions, title protection, BibTeX escaping, multi-entry validate and the fixed warning, scanned PDFs never reaching R2, arXiv HTML preference and PDF fallback, sci-net fallback, the 50 MB / 25 s limits, 3GPP version encoding/selection, DOCX cover and scope extraction, 3GPP validation/title matching, R2 Word+Markdown storage, and 3GPP `abs`/`pdf` behavior.
- Deployment (**only after an explicit user instruction**): create/confirm D1 and R2 (the Free plan requires R2's free tier to be enabled on the account), apply D1 migrations, store secrets with `wrangler secret put`, set runtime variables and the DO migration, confirm `compatibility_date` and flags, then run `wrangler deploy` and an online smoke test.
- Still to confirm at deployment time: Cloudflare account ID, D1 database ID, R2 bucket name, and public base URL (`workers.dev` or a custom domain). These do not block local development.

## Recorded Rationale

- **Why a DO instead of Workers AI**: on the Free plan, a regular Worker's 10 ms CPU limit cannot reliably run WASM PDF parsing (measured on a 15-page text PDF: about 135 ms to classify and 286 ms to convert). SQLite-backed DOs are available on the Free plan with 30 s CPU by default, preserving the original `@firecrawl/pdf-inspector-wasm` approach.
- **Why one Paper plus an alias table**: the arXiv preprint and formally published DOI of the same work must occupy one record; otherwise search/list/validate would produce duplicates and split the full-text cache.
- **Why `/file` is public and read-only**: MCP clients cannot reliably attach a Bearer header when opening a download link. It exposes only cached files (PDF or 3GPP Word) and no R2 or internal details.
- **Why validate prefers OpenAlex and published versions**: OpenAlex has broad coverage and an API key is configured; Crossref/PubMed fill gaps in published records, arXiv only supplements preprints, and published versions always take precedence per the user's requirement.
- **Why 3GPP uses DOCX streaming and R2**: the 3GPP archive distributes Word `.docx` files (no guaranteed PDFs); large specifications convert far faster from `word/document.xml` than from PDFs (TS 38.331: ~0.6 s DOCX streaming vs ~158 s PDF conversion), and their Markdown can exceed D1's 2 MB row limit, so Word and Markdown live in R2 while D1 keeps pointers and the extracted scope.
- **Why each 3GPP version is a separate Paper**: BibTeX citations pin an exact version, and cover dates, Markdown, and Word files differ across versions; keeping `3gpp:<number>@<version>` distinct prevents newer versions from overwriting older citations.
