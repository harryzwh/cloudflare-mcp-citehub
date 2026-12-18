import {
  createMcpHandler,
  isLegacyRequest,
  WebStandardStreamableHTTPServerTransport,
  type McpServer,
} from "@modelcontextprotocol/server";
import { resolvePaper } from "./db/repository";
import type { CiteHubEnv } from "./env";
import { createCiteHubServer } from "./mcp/server";

export { PaperProcessor } from "./durable-objects/paper-processor";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id",
  "Access-Control-Expose-Headers": "Mcp-Session-Id",
};

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(CORS_HEADERS)) headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function isAuthorized(request: Request, env: CiteHubEnv): boolean {
  const expected = env.MCP_AUTH_TOKEN;
  if (!expected) return false;
  const header = request.headers.get("Authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match !== null && safeEqual(match[1]!, expected);
}

/** Serves 2025-era Streamable HTTP as stateless JSON responses (no SSE). */
async function handleLegacyMcp(factory: () => McpServer, request: Request): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") {
    return Response.json(
      { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null },
      { status: 405, headers: { Allow: "POST" } },
    );
  }
  const server = factory();
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await transport.close().catch(() => undefined);
    await server.close().catch(() => undefined);
  }
}

async function handleMcp(request: Request, env: CiteHubEnv): Promise<Response> {
  const origin = new URL(request.url).origin;
  const factory = () => createCiteHubServer(env, origin);
  try {
    if (await isLegacyRequest(request)) {
      return await handleLegacyMcp(factory, request);
    }
    const modernHandler = createMcpHandler(factory, { legacy: "reject", maxRequestBodySize: 1024 * 1024 });
    return await modernHandler.fetch(request);
  } catch (error) {
    console.error("MCP request failed", error);
    return Response.json(
      { jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null },
      { status: 500 },
    );
  }
}

async function handleFile(request: Request, env: CiteHubEnv, url: URL): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD, OPTIONS" } });
  }
  let identifier: string;
  try {
    identifier = decodeURIComponent(url.pathname.slice("/file/".length)).trim();
  } catch {
    return new Response("Invalid identifier", { status: 400 });
  }
  if (!identifier) return new Response("Not Found", { status: 404 });

  const resolved = await resolvePaper(env.DB, identifier);
  const paper = resolved.paper;
  if (!paper || !paper.pdf_r2_key) {
    return new Response("File not available", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
  const object = await env.PDF_BUCKET.get(paper.pdf_r2_key);
  if (!object) {
    return new Response("File not available", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
  const isWordDocument = paper.pdf_r2_key.toLowerCase().endsWith(".docx");
  const extension = isWordDocument ? "docx" : "pdf";
  const contentType = isWordDocument
    ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    : "application/pdf";
  const filename = `${paper.citation_key.replace(/[^A-Za-z0-9_.-]/g, "_")}.${extension}`;
  const headers = new Headers({
    "Content-Type": contentType,
    "Content-Length": String(object.size),
    "Content-Disposition": `inline; filename="${filename}"`,
    "Cache-Control": "public, max-age=3600",
    "Access-Control-Allow-Origin": "*",
  });
  return new Response(request.method === "HEAD" ? null : object.body, { status: 200, headers });
}

export default {
  async fetch(request: Request, env: CiteHubEnv): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
      }
      const headers = { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json" };
      if (request.method === "HEAD") return new Response(null, { status: 200, headers });
      return new Response(JSON.stringify({ status: "ok", service: "citehub" }), { status: 200, headers });
    }

    if (url.pathname === "/mcp" || url.pathname === "/mcp/") {
      if (request.method === "OPTIONS") {
        return withCors(new Response(null, { status: 204 }));
      }
      if (!isAuthorized(request, env)) {
        return withCors(
          Response.json(
            { error: "Unauthorized" },
            { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="citehub"' } },
          ),
        );
      }
      return withCors(await handleMcp(request, env));
    }

    if (url.pathname.startsWith("/file/")) {
      return await handleFile(request, env, url);
    }

    return new Response("Not Found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  },
} satisfies ExportedHandler<CiteHubEnv>;
