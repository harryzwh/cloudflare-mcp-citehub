import type { DataSources } from "../../src/sources/types";

/** Creates a DataSources stub; tests override only the methods they exercise. */
export function fakeSources(overrides: Partial<DataSources> = {}): DataSources {
  const empty = async () => [];
  return {
    searchOpenAlex: async () => ({ records: [] }),
    searchArxiv: async () => ({ records: [] }),
    lookupOpenAlex: empty,
    lookupCrossref: empty,
    lookupPubMed: empty,
    lookupSemanticScholar: empty,
    lookupArxiv: empty,
    lookupThreeGpp: empty,
    getOpenAlexByDoi: async () => undefined,
    getOpenAlexByArxivId: async () => undefined,
    batchSemanticScholarByArxivIds: async () => new Map(),
    batchOpenAlexByDois: async () => new Map(),
    ...overrides,
  };
}
