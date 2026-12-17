import { describe, expect, it } from "vitest";
import { mapSemanticScholarPaper } from "../../src/sources/semantic-scholar";

describe("mapSemanticScholarPaper", () => {
  it("maps a conference paper with external IDs and all authors", () => {
    const record = mapSemanticScholarPaper({
      paperId: "204e3073",
      title: "Attention is All you Need",
      authors: [{ name: "Ashish Vaswani" }, { name: "Noam Shazeer" }],
      year: 2017,
      venue: "Neural Information Processing Systems",
      externalIds: { ArXiv: "1706.03762", DOI: "10.48550/arXiv.1706.03762", DBLP: "conf/nips/Vaswani17" },
      publicationVenue: { name: "Neural Information Processing Systems", type: "conference" },
      publicationTypes: ["JournalArticle", "Conference"],
      journal: { pages: "5998-6008", volume: "30" },
      abstract: "An abstract.",
      url: "https://www.semanticscholar.org/paper/204e3073",
      openAccessPdf: { url: "https://arxiv.org/pdf/1706.03762" },
      citationCount: 42,
    })!;
    expect(record).toMatchObject({
      entryType: "inproceedings",
      isPreprint: false,
      source: "semantic_scholar",
      booktitle: "Neural Information Processing Systems",
      arxivId: "1706.03762",
      year: 2017,
      pages: "5998-6008",
      volume: "30",
      semanticScholarId: "204e3073",
      oaPdfUrl: "https://arxiv.org/pdf/1706.03762",
      citationCount: 42,
      abstract: "An abstract.",
    });
    expect(record.doi).toBeUndefined();
    expect(record.authors).toEqual([
      { given: "Ashish", family: "Vaswani" },
      { given: "Noam", family: "Shazeer" },
    ]);
  });

  it("maps journal papers and untreated venue-less papers as preprints", () => {
    const journal = mapSemanticScholarPaper({
      paperId: "j1",
      title: "Deep learning",
      authors: [{ name: "Yann LeCun" }],
      year: 2015,
      venue: "Nature",
      externalIds: { DOI: "10.1038/nature14539", PubMed: "26017442" },
      publicationVenue: { name: "Nature", type: "journal" },
      publicationTypes: ["JournalArticle"],
      journal: { name: "Nature", pages: "436-444", volume: "521" },
    })!;
    expect(journal.entryType).toBe("article");
    expect(journal.doi).toBe("10.1038/nature14539");
    expect(journal.pmid).toBe("26017442");
    expect(journal.journal).toBe("Nature");

    const preprint = mapSemanticScholarPaper({
      paperId: "p1",
      title: "A preprint",
      authors: [{ name: "Jane Doe" }],
      year: 2024,
      venue: "",
      externalIds: { ArXiv: "2401.00001" },
      publicationTypes: ["JournalArticle"],
    })!;
    expect(preprint.entryType).toBe("misc");
    expect(preprint.isPreprint).toBe(true);
    expect(preprint.arxivId).toBe("2401.00001");
  });
});
