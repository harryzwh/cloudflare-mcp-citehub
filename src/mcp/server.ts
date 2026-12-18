import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { listPapers } from "../db/repository";
import { parsePaperUri } from "../domain/identifiers";
import type { CiteHubEnv } from "../env";
import type { FulltextResult } from "../services/fulltext";
import { readPaperResource, type FulltextProvider } from "../services/read";
import { searchPapers } from "../services/search";
import { validateBibtex } from "../services/validate";
import { errorMessage } from "../sources/http";
import { createDataSources } from "../sources";

const authorSchema = z.object({
  given: z.string().optional(),
  family: z.string(),
  corporate: z.boolean().optional(),
});

const paperSummarySchema = z.object({
  id: z.string(),
  citationKey: z.string(),
  title: z.string(),
  authors: z.array(authorSchema),
  year: z.number().optional(),
  venue: z.string().optional(),
  abstract: z.string(),
  bibtex: z.string(),
  identifiers: z.object({
    doi: z.string().optional(),
    arxivId: z.string().optional(),
    pmid: z.string().optional(),
    openalexId: z.string().optional(),
    semanticScholarId: z.string().optional(),
    threeGpp: z
      .object({
        type: z.enum(["TS", "TR"]),
        number: z.string(),
        revision: z.string(),
        release: z.number(),
      })
      .optional(),
  }),
  uris: z.object({
    abs: z.string(),
    fulltext: z.string(),
    bibtex: z.string(),
    pdf: z.string(),
  }),
});

const searchInputSchema = z.object({
  id: z
    .string()
    .optional()
    .describe("Exact DOI or arXiv ID, or a 3GPP specification reference such as TS 38.300 V19.5.0"),
  query: z.string().optional().describe("Free-text keywords"),
  title: z.string().optional().describe("Title words"),
  author: z.string().optional().describe("Author name"),
  arxiv_category: z.string().optional().describe("arXiv category such as cs.CL"),
  openalex_field: z.string().optional().describe("OpenAlex field ID or display name"),
  year_from: z.number().int().min(1000).max(2999).optional().describe("Inclusive lower publication year"),
  year_to: z.number().int().min(1000).max(2999).optional().describe("Inclusive upper publication year"),
  sources: z.array(z.enum(["arxiv", "openalex", "3gpp"])).optional().describe("Sources to query; defaults to arXiv and OpenAlex"),
  sort: z.enum(["relevance", "date"]).optional().describe("Sort order; date is newest first"),
  limit: z.number().int().min(1).max(50).optional().describe("Maximum results to return (default 10)"),
  offset: z.number().int().min(0).optional().describe("Result offset for pagination (default 0)"),
});

const searchOutputSchema = z.object({
  results: z.array(paperSummarySchema),
  warnings: z.array(z.string()).optional(),
});

const validateInputSchema = z.object({
  bibtex: z.union([z.string(), z.array(z.string())]).describe("One or more BibTeX entries, as a string or array of strings"),
});

const validateOutputSchema = z.object({
  results: z.array(
    z.object({
      index: z.number(),
      inputKey: z.string().optional(),
      valid: z.boolean(),
      bibtex: z.string().optional(),
      warning: z.string().optional(),
    }),
  ),
});

const listInputSchema = z.object({
  limit: z.number().int().min(1).max(50).optional().describe("Maximum items to return (default 20)"),
  offset: z.number().int().min(0).optional().describe("Item offset for pagination (default 0)"),
});

const listOutputSchema = z.object({
  items: z.array(z.object({ bibtex: z.string(), abstract: z.string() })),
  limit: z.number(),
  offset: z.number(),
});

function jsonToolResult(output: unknown, isError = false) {
  return {
    ...(isError ? { isError: true } : {}),
    content: [{ type: "text" as const, text: JSON.stringify(output) }],
    ...(!isError && output && typeof output === "object" ? { structuredContent: output as Record<string, unknown> } : {}),
  };
}

function errorToolResult(error: unknown) {
  const message = errorMessage(error);
  return {
    isError: true,
    content: [{ type: "text" as const, text: JSON.stringify({ error: message }) }],
  };
}

function fulltextProvider(env: CiteHubEnv): FulltextProvider {
  return {
    async ensureFulltext(canonicalKey: string) {
      const id = env.PAPER_PROCESSOR.idFromName(canonicalKey);
      const stub = env.PAPER_PROCESSOR.get(id) as unknown as {
        ensureFulltext(key: string): Promise<FulltextResult>;
      };
      return await stub.ensureFulltext(canonicalKey);
    },
  };
}

/** Creates a fresh stateless MCP server instance for one request. */
export function createCiteHubServer(env: CiteHubEnv, origin: string): McpServer {
  const server = new McpServer({ name: "citehub", version: "0.1.0" });

  server.registerTool(
    "search",
    {
      title: "Search papers",
      description:
        "Search arXiv and OpenAlex for papers, merge duplicates, check arXiv results for formally published versions, and store results in the shared library. Exact 3GPP TS/TR specification references (optionally with a version) are resolved through the 3GPP archive source. Returns BibTeX and abstracts; never downloads full text.",
      inputSchema: searchInputSchema,
      outputSchema: searchOutputSchema,
    },
    async (args) => {
      try {
        const output = await searchPapers(args, { db: env.DB, sources: createDataSources(env) });
        return jsonToolResult(output);
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );

  server.registerTool(
    "validate",
    {
      title: "Validate BibTeX",
      description:
        "Validate one or more BibTeX entries against OpenAlex, Crossref, PubMed, Semantic Scholar, arXiv, and the 3GPP archive. Matched entries are corrected from authoritative sources and stored; unmatched entries receive a fixed warning.",
      inputSchema: validateInputSchema,
      outputSchema: validateOutputSchema,
    },
    async (args) => {
      try {
        const output = await validateBibtex(args.bibtex, { db: env.DB, sources: createDataSources(env) });
        return jsonToolResult(output);
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );

  server.registerTool(
    "list",
    {
      title: "List cached papers",
      description:
        "List papers stored in the shared library, newest first, with pagination. Each item contains only BibTeX and abstract.",
      inputSchema: listInputSchema,
      outputSchema: listOutputSchema,
    },
    async (args) => {
      try {
        const limit = args.limit ?? 20;
        const offset = args.offset ?? 0;
        const items = await listPapers(env.DB, limit, offset);
        return jsonToolResult({ items, limit, offset });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );

  server.server.registerCapabilities({ resources: {} });
  server.server.setRequestHandler("resources/read", async (request) => {
    const { identifier, level } = parsePaperUri(request.params.uri);
    return await readPaperResource(env.DB, identifier, level, origin, fulltextProvider(env));
  });

  return server;
}
