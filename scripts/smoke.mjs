#!/usr/bin/env node
// Live smoke test for a locally running CiteHub worker.
// Usage: node scripts/smoke.mjs [--live] [--env-file .cloudflare-env] [--url http://127.0.0.1:8787]

import { readFileSync } from "node:fs";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

function parseArgs(argv) {
  const options = { live: false, envFile: ".cloudflare-env", baseUrl: process.env.CITEHUB_URL ?? "http://127.0.0.1:8787" };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--live") options.live = true;
    else if (argv[i] === "--env-file") options.envFile = argv[++i];
    else if (argv[i] === "--url") options.baseUrl = argv[++i];
  }
  return options;
}

function readEnvFile(path) {
  const env = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const index = line.indexOf("=");
    if (index <= 0) continue;
    env[line.slice(0, index).trim()] = line.slice(index + 1).trim();
  }
  return env;
}

function assert(condition, message) {
  if (!condition) throw new Error(`Smoke assertion failed: ${message}`);
}

const options = parseArgs(process.argv.slice(2));
const env = readEnvFile(options.envFile);
assert(env.MCP_AUTH_TOKEN, "MCP_AUTH_TOKEN is present in the env file");

const healthResponse = await fetch(new URL("/health", options.baseUrl));
assert(healthResponse.ok, `/health returned ${healthResponse.status}`);
const health = await healthResponse.json();
assert(health.status === "ok", "health response has status ok");

const transport = new StreamableHTTPClientTransport(new URL("/mcp", options.baseUrl), {
  authProvider: { token: async () => env.MCP_AUTH_TOKEN },
});
const client = new Client({ name: "citehub-smoke", version: "1.0.0" });
await client.connect(transport);

try {
  const tools = await client.listTools();
  const names = tools.tools.map((tool) => tool.name).sort();
  assert(JSON.stringify(names) === JSON.stringify(["list", "search", "validate"]), `unexpected tools: ${names.join(", ")}`);

  const listResult = await client.callTool({ name: "list", arguments: { limit: 5, offset: 0 } });
  const listPayload = listResult.structuredContent ?? JSON.parse(listResult.content[0].text);
  assert(Array.isArray(listPayload.items), "list returns an items array");
  for (const item of listPayload.items) {
    assert(JSON.stringify(Object.keys(item).sort()) === JSON.stringify(["abstract", "bibtex"]), "list items contain only bibtex and abstract");
  }
  console.log(JSON.stringify({ tools: names, listCount: listPayload.items.length, listSample: listPayload.items[0]?.bibtex?.split("\n")[0] ?? null }));

  let resourcesListFailedAsExpected = false;
  try {
    await client.listResources();
  } catch {
    resourcesListFailedAsExpected = true;
  }
  assert(resourcesListFailedAsExpected, "resources/list is not exposed");

  if (listPayload.items.length > 0) {
    const match = /^@\w+\{([^,]+),/.exec(listPayload.items[0].bibtex);
    assert(match, "first list item has a parseable citation key");
    const resource = await client.readResource({ uri: `paper://${match[1]}/abs` });
    assert(resource.contents.length === 1 && resource.contents[0].mimeType === "text/plain", "abs resource returns plain text");
  }

  if (options.live) {
    const validation = await client.callTool({
      name: "validate",
      arguments: {
        bibtex: "@article{lecun2015deep, title={Deep learning}, author={LeCun, Yann and Bengio, Yoshua and Hinton, Geoffrey}, year={2015}, journal={Nature}}",
      },
    });
    const payload = validation.structuredContent ?? JSON.parse(validation.content[0].text);
    assert(payload.results?.[0]?.valid === true, "live validate accepts the famous Deep Learning paper");
    assert(payload.results[0].bibtex.includes("doi = {10.1038/nature14539}"), "live validate fills the DOI");
  }

  console.log("CiteHub smoke test passed.");
} finally {
  await client.close();
}
