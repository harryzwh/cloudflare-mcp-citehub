# CiteHub

CiteHub is an MCP literature service for Cloudflare Workers. It searches arXiv and OpenAlex, resolves exact 3GPP TS/TR specification versions, validates and corrects BibTeX entries against scholarly sources and the 3GPP archive, caches full text on demand, and serves paper reading resources.

## Features

- **Tools** (all on `/mcp`): `search`, `validate`, and `list`.
- **Resource**: `paper://{identifier}/{level}` with `abs`, `fulltext`, `bibtex`, and `pdf` levels served through `resources/read`.
- **Public file endpoint**: `GET /file/{identifier}` serves cached PDFs (or 3GPP Word `.docx` files) from R2 without authentication.
- **Storage**: D1 for papers and identifier aliases, R2 for PDFs, 3GPP Word files, and large 3GPP Markdown, and one SQLite-backed Durable Object per Paper for full-text processing.
- **Full-text pipeline**: arXiv HTML first, arXiv PDF fallback, then OpenAlex open-access PDF, then sci-net (enabled by default). Scanned PDFs are never converted or stored in R2. 3GPP TS/TR versions are converted directly from the archive DOCX with scope extraction; their `pdf` reading level serves the Word file.
- **3GPP**: exact version lookup via `search.id` (for example `TS 38.300 V19.5.0`), 3GPP BibTeX validation by specification number + normalized title, and version-specific canonical keys. 3GPP BibTeX entries use split `type`/`number`/`revision` fields and DynaReport URLs (`https://www.3gpp.org/dynareport/<spec number without dot>.htm`). 3GPP requests never download the full document during `search`.
- **MCP transport**: stateless Streamable HTTP with JSON responses, compatible with both 2025-era and 2026-era MCP clients.

Read `AGENTS.md` for the full behavioural contract and `GLOSSARY.md` for domain terminology.

## Local Development

Prerequisites: Node.js 24+, pnpm, and the secrets in `.cloudflare-env` (`MCP_AUTH_TOKEN`, `OPENALEX_API_KEY`, `UNPAYWALL_EMAIL`, and optionally `SEMANTIC_SCHOLAR_API_KEY` or `CLOUDFLARE_API_TOKEN` for deployment).

```bash
pnpm install
pnpm db:migrate:local
pnpm dev          # wrangler dev --env-file .cloudflare-env on http://127.0.0.1:8787
```

Useful checks:

```bash
pnpm typecheck
pnpm test
pnpm smoke                         # requires a running local worker
node scripts/smoke.mjs --live      # also validates a real paper against live sources
```

Manual MCP calls need `Authorization: Bearer <MCP_AUTH_TOKEN>`. `GET /health` is unauthenticated.

## Project Layout

- `src/index.ts` — Worker entry, auth, routing (`/mcp`, `/file/*`, `/health`), MCP transport wiring.
- `src/mcp/server.ts` — tool schemas/registrations and the custom `resources/read` handler.
- `src/domain/` — identifiers, 3GPP specification references/version codes, BibTeX parsing/assembly, citation keys, author/title normalization, matching, authority merging.
- `src/sources/` — arXiv, OpenAlex, Crossref, PubMed, Semantic Scholar, 3GPP archive, streaming DOCX-to-Markdown, sci-net, and HTML-to-Markdown helpers.
- `src/services/` — search, validate, read, and full-text pipeline orchestration.
- `src/db/repository.ts` — D1 persistence with identifier alias merging and citation-key collision handling.
- `src/durable-objects/paper-processor.ts` — per-Paper Durable Object running `@firecrawl/pdf-inspector-wasm`.
- `migrations/0001_init.sql`, `migrations/0002_3gpp.sql`, `migrations/0003_3gpp_bibtex_fields.sql`, `migrations/0004_3gpp_dynareport_no_dot.sql` — D1 schema, 3GPP R2 Markdown pointer column, and legacy 3GPP BibTeX/URL upgrades.
- `test/` — unit and service tests using Vitest, including a Node SQLite adapter for repository tests.
- `scripts/smoke.mjs` — live MCP smoke test against a running local worker.

## Production Deployment

The Worker is deployed at <https://citehub.harryzwh.workers.dev> with:

- D1 database `citehub-db` (ID configured in `wrangler.jsonc`, migration `0001_init.sql` applied).
- R2 bucket `citehub-pdfs`.
- SQLite-backed Durable Object `PaperProcessor`.
- Worker secrets `MCP_AUTH_TOKEN`, `OPENALEX_API_KEY`, and `UNPAYWALL_EMAIL`; runtime variable `SCINET_ENABLED=true`.
- Workers Logs observability enabled at 100% sampling (`observability.enabled = true` in `wrangler.jsonc`).

To ship a new version:

```bash
set -a && . ./.cloudflare-env && set +a
pnpm db:migrate:remote   # only when new D1 migrations are added
pnpm deploy
node scripts/smoke.mjs --live --url https://citehub.harryzwh.workers.dev
```

`CLOUDFLARE_API_TOKEN` is only needed by Wrangler for deployment; it is not a Worker runtime secret.
