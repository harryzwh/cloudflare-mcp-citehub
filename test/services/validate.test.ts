import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { asD1, SqliteD1 } from "../helpers/sqlite-d1";
import { fakeSources } from "../helpers/fake-sources";
import { extractBibEntryQuery, isDirectIdentifierHit } from "../../src/domain/matching";
import { parseBibtexEntries } from "../../src/domain/bibtex";
import { resolvePaper } from "../../src/db/repository";
import { FIXED_WARNING, validateBibtex } from "../../src/services/validate";
import type { PaperMetadata } from "../../src/domain/types";
import type { DataSources } from "../../src/sources/types";

const vaswaniOpenAlex: PaperMetadata = {
  title: "Attention Is All You Need",
  authors: [
    { given: "Ashish", family: "Vaswani" },
    { given: "Noam", family: "Shazeer" },
    { given: "Niki", family: "Parmar" },
  ],
  year: 2017,
  entryType: "inproceedings",
  booktitle: "Neural Information Processing Systems",
  volume: "30",
  source: "openalex",
  isPreprint: false,
};

const inputAttention = `@inproceedings{Vaswani_Attention_2017,
  title = {Attention is all you need},
  author = {Vaswani, Ashish and Shazeer, Noam and Parmar, Niki},
  year = {2016},
  booktitle = {Wrong Venue}
}`;

describe("extractBibEntryQuery", () => {
  it("extracts identifiers, authors, year, and title from a parsed entry", () => {
    const [entry] = parseBibtexEntries(`@misc{myKey,
      title = {A Paper},
      author = {Vaswani, Ashish and Shazeer, Noam},
      year = {2017},
      doi = {https://doi.org/10.1038/NATURE14539},
      eprint = {1706.03762},
      archivePrefix = {arXiv}
    }`);
    const query = extractBibEntryQuery(entry!);
    expect(query.ids).toEqual({ doi: "10.1038/nature14539", arxiv: "1706.03762" });
    expect(query.year).toBe(2017);
    expect(query.title).toBe("A Paper");
    expect(query.authors).toHaveLength(2);
  });

  it("recognizes direct identifier hits", () => {
    const candidate: PaperMetadata = {
      title: "Deep learning",
      authors: [],
      entryType: "article",
      isPreprint: false,
      source: "openalex",
      doi: "10.1038/nature14539",
      arxivId: "1706.03762",
    };
    expect(isDirectIdentifierHit({ doi: "10.1038/nature14539" }, candidate)).toBe(true);
    expect(isDirectIdentifierHit({ arxiv: "1706.03762" }, candidate)).toBe(true);
    expect(isDirectIdentifierHit({ doi: "10.1038/other" }, candidate)).toBe(false);
  });
});

describe("validateBibtex", () => {
  let sqlite: SqliteD1;
  let db: D1Database;

  beforeEach(() => {
    sqlite = new SqliteD1();
    sqlite.applyMigrations();
    db = asD1(sqlite);
  });

  afterEach(() => sqlite.close());

  it("matches by title + first author + year ±1, rewrites fields, and preserves a custom citation key", async () => {
    const sources = fakeSources({
      lookupOpenAlex: async () => [vaswaniOpenAlex],
    });
    const output = await validateBibtex(inputAttention, { db, sources });
    expect(output.results).toHaveLength(1);
    const result = output.results[0]!;
    expect(result.valid).toBe(true);
    expect(result.inputKey).toBe("Vaswani_Attention_2017");
    expect(result.bibtex).toContain("@inproceedings{Vaswani_Attention_2017,");
    expect(result.bibtex).toContain("author = {Vaswani, Ashish and Shazeer, Noam and Parmar, Niki}");
    expect(result.bibtex).toContain("title = {Attention Is All You Need}");
    expect(result.bibtex).toContain("booktitle = {Neural Information Processing Systems}");
    expect(result.bibtex).toContain("year = {2017}");
    expect(result.bibtex).not.toContain("Wrong Venue");
    expect(result.bibtex).not.toMatch(/et al/i);

    const resolved = await resolvePaper(db, "Vaswani_Attention_2017");
    expect(resolved.paper?.title).toBe("Attention Is All You Need");
    expect(resolved.paper?.year).toBe(2017);
  });

  it("handles multiple entries and returns the fixed warning for unmatched entries", async () => {
    const sources = fakeSources({
      lookupOpenAlex: async (query) => (query.title?.includes("Attention") ? [vaswaniOpenAlex] : []),
    });
    const input = `${inputAttention}
      @article{Nobody_2024,
        title = {An Entirely Fictional Paper About Nothing},
        author = {Nobody, Ada},
        year = {2024},
        journal = {Journal of Nowhere}
      }`;
    const output = await validateBibtex(input, { db, sources });
    expect(output.results).toHaveLength(2);
    expect(output.results[0]).toMatchObject({ index: 0, valid: true });
    expect(output.results[1]).toEqual({
      index: 1,
      inputKey: "Nobody_2024",
      valid: false,
      warning: FIXED_WARNING,
    });
    expect("bibtex" in output.results[1]!).toBe(false);
    expect(sqlite.sqlite.prepare("SELECT COUNT(*) AS count FROM papers").get()).toEqual({ count: 1 });
  });

  it("accepts an array input and validates by direct identifier hit without title/author/year", async () => {
    const sources = fakeSources({
      lookupOpenAlex: async (query) =>
        query.ids.doi === "10.1038/nature14539"
          ? [{
              title: "Deep learning",
              authors: [{ given: "Yann", family: "LeCun" }, { given: "Yoshua", family: "Bengio" }],
              year: 2015,
              entryType: "article",
              journal: "Nature",
              volume: "521",
              number: "7553",
              pages: "436-444",
              doi: "10.1038/nature14539",
              source: "openalex",
              isPreprint: false,
            }]
          : [],
    });
    const output = await validateBibtex(
      [`@misc{deep2015, doi = {10.1038/nature14539}}`, `@misc{nope, title = {No Such Paper Anywhere}, author = {Doe, Jane}, year = {1999}}`],
      { db, sources },
    );
    expect(output.results[0]!.valid).toBe(true);
    expect(output.results[0]!.bibtex).toContain("@article{deep2015,");
    expect(output.results[0]!.bibtex).toContain("journal = {Nature}");
    expect(output.results[0]!.bibtex).toContain("pages = {436--444}");
    expect(output.results[1]).toMatchObject({ index: 1, valid: false, warning: FIXED_WARNING });
  });

  it("prefers published records over preprints and OpenAlex over Crossref while filling missing fields", async () => {
    const crossrefRecord: PaperMetadata = {
      title: "Deep Learning",
      authors: [{ given: "Yann", family: "LeCun" }, { given: "Yoshua", family: "Bengio" }],
      year: 2015,
      entryType: "article",
      journal: "Nature",
      number: "7553",
      pages: "436-444",
      publisher: "Springer Nature",
      issn: "0028-0836",
      source: "crossref",
      isPreprint: false,
    };
    const openAlexPreprint: PaperMetadata = {
      title: "Deep learning",
      authors: [{ given: "Yann", family: "LeCun" }],
      year: 2015,
      entryType: "misc",
      source: "openalex",
      isPreprint: true,
    };
    const sources: Partial<DataSources> = {
      lookupOpenAlex: async () => [openAlexPreprint],
      lookupCrossref: async () => [crossrefRecord],
      lookupPubMed: async () => [{
        title: "Deep learning",
        authors: [{ given: "Yann", family: "LeCun" }],
        year: 2015,
        entryType: "article",
        journal: "Nature",
        volume: "521",
        pages: "436-444",
        doi: "10.1038/nature14539",
        pmid: "26017442",
        source: "pubmed",
        isPreprint: false,
      }],
    };
    const output = await validateBibtex(
      `@article{lecun2015deep, title={Deep learning}, author={LeCun, Yann and Bengio, Yoshua}, year={2015}}`,
      { db, sources: fakeSources(sources) },
    );
    const bibtex = output.results[0]!.bibtex!;
    expect(bibtex).toContain("@article{lecun2015deep,");
    expect(bibtex).toContain("volume = {521}");
    expect(bibtex).toContain("number = {7553}");
    expect(bibtex).toContain("pages = {436--444}");
    expect(bibtex).toContain("publisher = {Springer Nature}");
    expect(bibtex).toContain("issn = {0028-0836}");
    expect(bibtex).toContain("doi = {10.1038/nature14539}");
    expect(bibtex).toMatch(/author = \{LeCun, Yann and Bengio, Yoshua\}/);
  });

  it("suffixes colliding custom keys across validated entries", async () => {
    const first: PaperMetadata = {
      title: "Deep Learning",
      authors: [{ given: "Yann", family: "LeCun" }],
      year: 2015,
      entryType: "article",
      journal: "Nature",
      source: "openalex",
      isPreprint: false,
      doi: "10.1038/nature14539",
    };
    const second: PaperMetadata = {
      title: "Deep Learning",
      authors: [{ given: "Jane", family: "LeCun" }],
      year: 2015,
      entryType: "article",
      journal: "Other Journal",
      source: "openalex",
      isPreprint: false,
      doi: "10.1000/other",
    };
    const sources = fakeSources({
      lookupOpenAlex: async (query) => (query.ids.doi === "10.1000/other" ? [second] : [first]),
    });
    const output = await validateBibtex(
      [
        `@article{deep2015, title={Deep Learning}, author={LeCun, Yann}, year={2015}, doi={10.1038/nature14539}}`,
        `@article{deep2015, title={Deep Learning}, author={LeCun, Jane}, year={2015}, doi={10.1000/other}}`,
      ],
      { db, sources },
    );
    expect(output.results[0]!.bibtex).toContain("@article{deep2015,");
    expect(output.results[1]!.bibtex).toContain("@article{deep2015a,");
  });

  it("fails entries lacking a year without a direct identifier hit", async () => {
    const sources = fakeSources({ lookupOpenAlex: async () => [vaswaniOpenAlex] });
    const output = await validateBibtex(
      `@misc{attention, title={Attention Is All You Need}, author={Vaswani, Ashish}}`,
      { db, sources },
    );
    expect(output.results[0]).toEqual({ index: 0, inputKey: "attention", valid: false, warning: FIXED_WARNING });
  });
});
