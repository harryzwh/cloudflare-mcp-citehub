/** Runtime bindings and secrets used by CiteHub. */
export type CiteHubEnv = Omit<Env, "SCINET_ENABLED"> & {
  MCP_AUTH_TOKEN: string;
  OPENALEX_API_KEY?: string;
  UNPAYWALL_EMAIL?: string;
  SCINET_ENABLED?: string;
  SEMANTIC_SCHOLAR_API_KEY?: string;
};

export function isScinetEnabled(env: Pick<CiteHubEnv, "SCINET_ENABLED">): boolean {
  return (env.SCINET_ENABLED ?? "true").toLowerCase() !== "false";
}
