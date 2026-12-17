import { describe, expect, it } from "vitest";
import { buildArxivSearchQuery, parseArxivFeed } from "../../src/sources/arxiv";

const feedXml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/" xmlns:arxiv="http://arxiv.org/schemas/atom">
  <opensearch:totalResults>2</opensearch:totalResults>
  <entry>
    <id>http://arxiv.org/abs/1706.03762v7</id>
    <updated>2023-08-02T00:41:18Z</updated>
    <published>2017-06-12T17:57:34Z</published>
    <title>Attention Is All You Need</title>
    <summary>The dominant sequence transduction models
    are based on complex networks.</summary>
    <link href="https://arxiv.org/abs/1706.03762v7" rel="alternate" type="text/html"/>
    <link href="https://arxiv.org/pdf/1706.03762v7" rel="related" type="application/pdf" title="pdf"/>
    <arxiv:primary_category term="cs.CL"/>
    <category term="cs.CL"/>
    <author><name>Ashish Vaswani</name></author>
    <author><name>Noam Shazeer</name></author>
  </entry>
  <entry>
    <id>http://arxiv.org/abs/2401.00001v2</id>
    <published>2024-01-01T00:00:00Z</published>
    <title>Deep Learning for 6G Networks</title>
    <summary>An abstract.</summary>
    <arxiv:primary_category term="cs.NI"/>
    <arxiv:doi>10.1109/TWC.2024.123456</arxiv:doi>
    <arxiv:journal_ref>IEEE Transactions on Wireless Communications</arxiv:journal_ref>
    <author><name>Jane Smith</name></author>
  </entry>
</feed>`;

describe("parseArxivFeed", () => {
  it("parses entries into canonical metadata", () => {
    const page = parseArxivFeed(feedXml);
    expect(page.total).toBe(2);
    expect(page.records).toHaveLength(2);
    const [first, second] = page.records;
    expect(first).toMatchObject({
      title: "Attention Is All You Need",
      arxivId: "1706.03762",
      year: 2017,
      entryType: "misc",
      isPreprint: true,
      source: "arxiv",
      primaryClass: "cs.CL",
      abstract: "The dominant sequence transduction models are based on complex networks.",
      url: "https://arxiv.org/abs/1706.03762",
      oaPdfUrl: "https://arxiv.org/pdf/1706.03762",
    });
    expect(first!.authors).toEqual([
      { given: "Ashish", family: "Vaswani" },
      { given: "Noam", family: "Shazeer" },
    ]);
    expect(second!.doi).toBe("10.1109/twc.2024.123456");
    expect(second!.primaryClass).toBe("cs.NI");
  });

  it("handles empty feeds", () => {
    const page = parseArxivFeed(`<feed xmlns="http://www.w3.org/2005/Atom"><opensearch:totalResults xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/">0</opensearch:totalResults></feed>`);
    expect(page.records).toEqual([]);
    expect(page.total).toBe(0);
  });
});

describe("buildArxivSearchQuery", () => {
  it("builds a compound query with category, author, and quoted free text", () => {
    const url = buildArxivSearchQuery(
      { query: "deep learning", author: "LeCun", arxivCategory: "cs.LG", sort: "relevance", offset: 5 },
      15,
    )!;
    expect(url.searchParams.get("search_query")).toBe('all:"deep learning" AND au:"LeCun" AND cat:cs.LG');
    expect(url.searchParams.get("start")).toBe("5");
    expect(url.searchParams.get("max_results")).toBe("15");
    expect(url.searchParams.get("sortBy")).toBe("relevance");
  });

  it("uses id_list for arXiv IDs and submittedDate for date sort", () => {
    const url = buildArxivSearchQuery({ id: "1706.03762", sort: "date", offset: 0 }, 10)!;
    expect(url.searchParams.get("id_list")).toBe("1706.03762");
    expect(url.searchParams.get("search_query")).toBeNull();
    expect(url.searchParams.get("sortBy")).toBe("submittedDate");
    expect(url.searchParams.get("sortOrder")).toBe("descending");
  });

  it("returns undefined when only a non-arXiv DOI is provided", () => {
    expect(buildArxivSearchQuery({ id: "10.1038/nature14539", sort: "relevance", offset: 0 }, 10)).toBeUndefined();
  });

  it("applies year ranges as an arXiv submittedDate filter", () => {
    const url = buildArxivSearchQuery(
      { query: "graph neural networks", yearFrom: 2020, yearTo: 2024, sort: "relevance", offset: 0 },
      10,
    )!;
    expect(url.searchParams.get("search_query")).toBe(
      'all:"graph neural networks" AND submittedDate:[202001010000 TO 202412312359]',
    );
  });
});
