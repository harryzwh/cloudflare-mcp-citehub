import { describe, expect, it } from "vitest";
import { mapCrossrefItem } from "../../src/sources/crossref";

describe("mapCrossrefItem", () => {
  it("maps a journal article with all metadata", () => {
    const record = mapCrossrefItem({
      DOI: "10.1038/NATURE14539",
      type: "journal-article",
      title: ["Deep <i>learning</i>"],
      author: [
        { given: "Yann", family: "LeCun" },
        { given: "Yoshua", family: "Bengio" },
        { given: "Geoffrey", family: "Hinton" },
      ],
      "container-title": ["Nature"],
      volume: "521",
      issue: "7553",
      page: "436-444",
      publisher: "Springer Science and Business Media LLC",
      ISSN: ["0028-0836", "1476-4687"],
      issued: { "date-parts": [[2015, 5, 27]] },
      published: { "date-parts": [[2015, 5, 27]] },
      abstract: "<jats:p>Deep learning allows computational models.</jats:p>",
      URL: "https://doi.org/10.1038/nature14539",
    })!;
    expect(record).toMatchObject({
      title: "Deep learning",
      entryType: "article",
      isPreprint: false,
      source: "crossref",
      journal: "Nature",
      year: 2015,
      volume: "521",
      number: "7553",
      pages: "436-444",
      publisher: "Springer Science and Business Media LLC",
      issn: "0028-0836",
      doi: "10.1038/nature14539",
      abstract: "Deep learning allows computational models.",
    });
    expect(record.authors).toHaveLength(3);
    expect(record.authors[0]).toEqual({ given: "Yann", family: "LeCun" });
  });

  it("maps proceedings papers and marks posted-content as preprint", () => {
    const proceedings = mapCrossrefItem({
      DOI: "10.1109/CVPR.2020.00001",
      type: "proceedings-article",
      title: ["A Conference Paper"],
      author: [{ given: "Jane", family: "Doe" }],
      "container-title": ["Proceedings of CVPR"],
      page: "1-10",
      published: { "date-parts": [[2020]] },
    })!;
    expect(proceedings.entryType).toBe("inproceedings");
    expect(proceedings.booktitle).toBe("Proceedings of CVPR");
    expect(proceedings.isPreprint).toBe(false);

    const posted = mapCrossrefItem({
      DOI: "10.65215/r5bs2d54",
      type: "posted-content",
      title: ["Attention Is All You Need"],
      author: [{ given: "Ashish", family: "Vaswani" }],
      issued: { "date-parts": [[2025]] },
    })!;
    expect(posted.entryType).toBe("misc");
    expect(posted.isPreprint).toBe(true);
  });

  it("ignores non-bibliographic record types and treats arXiv DOIs as arXiv IDs", () => {
    expect(mapCrossrefItem({ DOI: "10.1/x", type: "dataset", title: ["Data"] })).toBeUndefined();
    const arxivDoi = mapCrossrefItem({
      DOI: "10.48550/arXiv.1706.03762",
      type: "posted-content",
      title: ["Attention Is All You Need"],
      author: [{ given: "Ashish", family: "Vaswani" }],
      issued: { "date-parts": [[2017]] },
    })!;
    expect(arxivDoi.doi).toBeUndefined();
    expect(arxivDoi.arxivId).toBe("1706.03762");
  });
});
