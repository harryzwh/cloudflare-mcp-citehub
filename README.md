# CiteHub

CiteHub is an MCP literature service for Cloudflare Workers. It searches arXiv and OpenAlex, validates and corrects BibTeX entries against five scholarly sources, caches full text on demand, and serves paper reading resources.

## Features

- **Tools** (all on `/mcp`): `search`, `validate`, and `list`.
- **Resource**: `paper://{identifier}/{level}` with `abs`, `fulltext`, `bibtex`, and `pdf` levels served through `resources/read`.
- **Public file endpoint**: `GET /file/{identifier}` serves cached PDFs from R2 without authentication.
- **Storage**: D1 for papers and identifier aliases, R2 for PDFs, and one SQLite-backed Durable Object per Paper for full-text processing.
- **Full-text pipeline**: arXiv HTML first, arXiv PDF fallback, then OpenAlex open-access PDF, then sci-net (enabled by default). Scanned PDFs are never converted or stored in R2.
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
- `src/domain/` — identifiers, BibTeX parsing/assembly, citation keys, author/title normalization, matching, authority merging.
- `src/sources/` — arXiv, OpenAlex, Crossref, PubMed, Semantic Scholar, sci-net, and HTML-to-Markdown helpers.
- `src/services/` — search, validate, read, and full-text pipeline orchestration.
- `src/db/repository.ts` — D1 persistence with identifier alias merging and citation-key collision handling.
- `src/durable-objects/paper-processor.ts` — per-Paper Durable Object running `@firecrawl/pdf-inspector-wasm`.
- `migrations/0001_init.sql` — D1 schema.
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
