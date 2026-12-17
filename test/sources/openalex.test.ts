import { describe, expect, it } from "vitest";
import {
  buildOpenAlexLookupParams,
  buildOpenAlexSearchParams,
  mapOpenAlexWork,
  reconstructAbstract,
} from "../../src/sources/openalex";

const baseWork = {
  id: "https://openalex.org/W2626778328",
  doi: "https://doi.org/10.48550/arxiv.1706.03762",
  title: "Attention Is All You Need",
  display_name: "Attention Is All You Need",
  publication_year: 2017,
  publication_date: "2017-06-12",
  type: "conference-paper",
  ids: {
    openalex: "https://openalex.org/W2626778328",
    doi: "https://doi.org/10.48550/arxiv.1706.03762",
    arxiv: "https://arxiv.org/abs/1706.03762",
  },
  authorships: [
    { author: { display_name: "Ashish Vaswani" }, raw_author_name: "Ashish Vaswani" },
    { author: { display_name: "Noam Shazeer" }, raw_author_name: "Noam Shazeer" },
  ],
  primary_location: {
    source: { display_name: "Neural Information Processing Systems", issn_l: "1049-5258", host_organization_name: "NeurIPS Foundation" },
    landing_page_url: "https://proceedings.neurips.cc/paper/2017/hash/attention",
  },
  best_oa_location: { is_oa: true, pdf_url: null, landing_page_url: "https://proceedings.neurips.cc/paper/2017/hash/attention" },
  locations: [
    { is_oa: true, pdf_url: "https://arxiv.org/pdf/1706.03762" },
  ],
  biblio: { volume: "30", issue: null, first_page: "5998", last_page: "6008" },
  abstract_inverted_index: { Attention: [0], is: [1], all: [2], you: [3], need: [4] },
  cited_by_count: 100,
};

describe("reconstructAbstract", () => {
  it("rebuilds word order from an inverted index", () => {
    expect(reconstructAbstract({ world: [2], hello: [0], "big": [1] })).toBe("hello big world");
    expect(reconstructAbstract(null)).toBeUndefined();
    expect(reconstructAbstract({})).toBeUndefined();
  });
});

describe("mapOpenAlexWork", () => {
  it("maps a published conference paper whose OpenAlex DOI is an arXiv DOI", () => {
    const record = mapOpenAlexWork(baseWork)!;
    expect(record.entryType).toBe("inproceedings");
    expect(record.isPreprint).toBe(false);
    expect(record.arxivId).toBe("1706.03762");
    expect(record.doi).toBeUndefined();
    expect(record.booktitle).toBe("Neural Information Processing Systems");
    expect(record.volume).toBe("30");
    expect(record.pages).toBe("5998-6008");
    expect(record.authors).toEqual([
      { given: "Ashish", family: "Vaswani" },
      { given: "Noam", family: "Shazeer" },
    ]);
    expect(record.oaPdfUrl).toBe("https://arxiv.org/pdf/1706.03762");
    expect(record.openalexId).toBe("W2626778328");
    expect(record.abstract).toBe("Attention is all you need");
    expect(record.citationCount).toBe(100);
    expect(record.source).toBe("openalex");
    expect(record.openalexId).toBeTruthy();
  });

  it("maps a journal article with a formal DOI", () => {
    const record = mapOpenAlexWork({
      ...baseWork,
      id: "https://openalex.org/W123",
      doi: "https://doi.org/10.1038/NATURE14539",
      title: "Deep learning",
      type: "review",
      ids: { openalex: "https://openalex.org/W123", doi: "https://doi.org/10.1038/NATURE14539" },
      primary_location: { source: { display_name: "Nature", issn: ["0028-0836"], host_organization_name: "Springer Nature" } },
      biblio: { volume: "521", issue: "7553", first_page: "436", last_page: "444" },
      authorships: [{ author: { display_name: "Yann LeCun" } }],
      abstract_inverted_index: undefined,
    })!;
    expect(record.entryType).toBe("article");
    expect(record.doi).toBe("10.1038/nature14539");
    expect(record.journal).toBe("Nature");
    expect(record.volume).toBe("521");
    expect(record.number).toBe("7553");
    expect(record.pages).toBe("436-444");
    expect(record.issn).toBe("0028-0836");
    expect(record.abstract).toBeUndefined();
    expect(record.url).toBe("https://doi.org/10.1038/nature14539");
  });

  it("marks preprints and drops non-bibliographic works", () => {
    const preprint = mapOpenAlexWork({
      ...baseWork,
      id: "https://openalex.org/W999",
      type: "preprint",
      doi: "https://doi.org/10.48550/arxiv.2401.00001",
      ids: { arxiv: "https://arxiv.org/abs/2401.00001" },
      primary_location: null,
      locations: [],
      best_oa_location: null,
    })!;
    expect(preprint.entryType).toBe("misc");
    expect(preprint.isPreprint).toBe(true);
    expect(preprint.arxivId).toBe("2401.00001");
    expect(preprint.doi).toBeUndefined();
    expect(preprint.url).toBe("https://arxiv.org/abs/2401.00001");
    expect(mapOpenAlexWork({ ...baseWork, type: "paratext" })).toBeUndefined();
  });
});

describe("OpenAlex query params", () => {
  it("combines filters with commas and maps sort", () => {
    const params = buildOpenAlexSearchParams(
      {
        query: "deep learning",
        author: "LeCun",
        openalexField: "17",
        yearFrom: 2020,
        yearTo: 2024,
        sort: "date",
        limit: 10,
        offset: 20,
      },
      10,
    );
    expect(params.get("search")).toBe("deep learning");
    expect(params.get("filter")).toBe(
      "raw_author_name.search:LeCun,primary_topic.field.id:17,from_publication_date:2020-01-01,to_publication_date:2024-12-31",
    );
    expect(params.get("sort")).toBe("publication_date:desc");
    expect(params.get("per-page")).toBe("10");
    expect(params.get("page")).toBe("1");
  });

  it("builds exact identifier filters for DOI and arXiv IDs", () => {
    expect(buildOpenAlexLookupParams({ arxivId: "1706.03762" }).get("filter")).toBe("ids.arxiv:1706.03762");
    expect(buildOpenAlexLookupParams({ doi: "10.1038/nature14539" }).get("filter")).toBe("doi:10.1038/nature14539");
    expect(buildOpenAlexLookupParams({ pmid: "26017442" }).get("filter")).toBe("pmid:26017442");
  });
});
