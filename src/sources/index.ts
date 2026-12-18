import type { CiteHubEnv } from "../env";
import { lookupArxiv, searchArxiv } from "./arxiv";
import { lookupCrossref } from "./crossref";
import { batchOpenAlexByDois, getOpenAlexByArxivId, getOpenAlexByDoi, lookupOpenAlex, searchOpenAlex } from "./openalex";
import { lookupPubMed } from "./pubmed";
import { batchSemanticScholarByArxivIds, lookupSemanticScholar } from "./semantic-scholar";
import { lookupThreeGpp } from "./threegpp";
import type { DataSources } from "./types";

/** Binds all source clients to the current request's environment. */
export function createDataSources(env: CiteHubEnv): DataSources {
  return {
    searchOpenAlex: (query) => searchOpenAlex(query, env),
    searchArxiv: (query) => searchArxiv(query, env),
    lookupOpenAlex: (query) => lookupOpenAlex(query, env),
    lookupCrossref: (query) => lookupCrossref(query, env),
    lookupPubMed: (query) => lookupPubMed(query, env),
    lookupSemanticScholar: (query) => lookupSemanticScholar(query, env),
    lookupArxiv: (query) => lookupArxiv(query, env),
    lookupThreeGpp: (query) => lookupThreeGpp(query, env),
    getOpenAlexByDoi: (doi) => getOpenAlexByDoi(doi, env),
    getOpenAlexByArxivId: (arxivId) => getOpenAlexByArxivId(arxivId, env),
    batchSemanticScholarByArxivIds: (arxivIds) => batchSemanticScholarByArxivIds(arxivIds, env),
    batchOpenAlexByDois: (dois) => batchOpenAlexByDois(dois, env),
  };
}
