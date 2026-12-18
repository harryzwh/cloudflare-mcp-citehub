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

  it("extracts a 3GPP specification reference from number or archive URL fields", () => {
    const [entry] = parseBibtexEntries(`@techreport{3gpp22837,
      author = {{3GPP}},
      title = {Feasibility Study on Integrated Sensing and Communication (Release 19)},
      number = {TR 22.837 V19.4.0},
      year = {2024}
    }`);
    expect(extractBibEntryQuery(entry!).threeGpp).toEqual({
      type: "TR",
      number: "22.837",
      version: "19.4.0",
    });

    const [fromUrl] = parseBibtexEntries(`@techreport{3gpp38300,
      title = {NR; NR and NG-RAN Overall Description; Stage-2},
      url = {https://www.3gpp.org/ftp/Specs/archive/38_series/38.300/38300-j50.zip}
    }`);
    expect(extractBibEntryQuery(fromUrl!).threeGpp).toEqual({ number: "38.300", version: "19.5.0" });

    const [splitFields] = parseBibtexEntries(`@techreport{ts23137,
      title = {Integrated Sensing and Communication; Stage 2},
      type = {TS},
      number = {23.137},
      revision = {20.0.0},
      url = {https://www.3gpp.org/dynareport/23.137.htm}
    }`);
    expect(extractBibEntryQuery(splitFields!).threeGpp).toEqual({
      type: "TS",
      number: "23.137",
      version: "20.0.0",
    });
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

  it("validates a 3GPP entry by spec number and normalized title, rewriting all fields", async () => {
    const record: PaperMetadata = {
      title: "Feasibility Study on Integrated Sensing and Communication (Release 19)",
      authors: [{ family: "3GPP", corporate: true }],
      year: 2024,
      month: 6,
      entryType: "techreport",
      institution: "3rd Generation Partnership Project",
      number: "22.837",
      url: "https://www.3gpp.org/dynareport/22.837.htm",
      threeGpp: { type: "TR", number: "22.837", version: "19.4.0", release: 19 },
      source: "3gpp",
      isPreprint: false,
    };
    const queries: unknown[] = [];
    const sources = fakeSources({
      lookupThreeGpp: async (query) => {
        queries.push(query);
        return [record];
      },
      lookupOpenAlex: async () => {
        throw new Error("OpenAlex must not be queried for 3GPP entries");
      },
      lookupCrossref: async () => {
        throw new Error("Crossref must not be queried for 3GPP entries");
      },
    });
    const output = await validateBibtex(
      `@techreport{3gpp22837,
        author = {Wrong Author},
        title = {Feasibility Study on Integrated Sensing and Communication (Release 19)},
        institution = {Wrong Institution},
        number = {TR 22.837 V19.4.0},
        year = {1999}
      }`,
      { db, sources },
    );
    expect(queries).toEqual([{ specNumber: "22.837", version: "19.4.0", type: "TR" }]);
    expect(output.results[0]!.valid).toBe(true);
    const bibtex = output.results[0]!.bibtex!;
    expect(bibtex).toContain("@techreport{3gpp22837,");
    expect(bibtex).toContain("author = {{3GPP}}");
    expect(bibtex).toContain("title = {Feasibility Study on Integrated Sensing and Communication (Release 19)}");
    expect(bibtex).toContain("institution = {3rd Generation Partnership Project}");
    expect(bibtex).toContain("type = {TR}");
    expect(bibtex).toContain("number = {22.837}");
    expect(bibtex).toContain("revision = {19.4.0}");
    expect(bibtex).toContain("month = jun");
    expect(bibtex).toContain("year = {2024}");
    expect(bibtex).toContain("url = {https://www.3gpp.org/dynareport/22.837.htm}");
    expect(bibtex).not.toContain("Wrong");
    expect(bibtex).not.toContain("1999");
    const resolved = await resolvePaper(db, "TR 22.837 V19.4.0");
    expect(resolved.paper?.canonical_key).toBe("3gpp:22.837@19.4.0");
    expect(resolved.paper?.abstract).toBe("");
  });

  it("matches a 3GPP short title and accepts any input author/year", async () => {
    const record: PaperMetadata = {
      title: "Service requirements for Integrated Sensing and Communication; Stage 1 (Release 19)",
      authors: [{ family: "3GPP", corporate: true }],
      year: 2024,
      month: 3,
      entryType: "techreport",
      institution: "3rd Generation Partnership Project",
      number: "22.137",
      url: "https://www.3gpp.org/dynareport/22.137.htm",
      threeGpp: { type: "TS", number: "22.137", version: "19.1.0", release: 19 },
      source: "3gpp",
      isPreprint: false,
    };
    const sources = fakeSources({ lookupThreeGpp: async () => [record] });
    const output = await validateBibtex(
      `@techreport{3gpp22137,
        author = {Someone Else},
        title = {Integrated Sensing and Communication (Release 19)},
        number = {TS 22.137 V19.1.0},
        year = {2020}
      }`,
      { db, sources },
    );
    expect(output.results[0]!.valid).toBe(true);
    const bibtex = output.results[0]!.bibtex!;
    expect(bibtex).toContain("title = {Service requirements for Integrated Sensing and Communication; Stage 1 (Release 19)}");
    expect(bibtex).toContain("month = mar");
    expect(bibtex).toContain("year = {2024}");
  });

  it("matches 3GPP titles when one side includes a parenthetical acronym such as (ISAC)", async () => {
    const record: PaperMetadata = {
      title: "Study on Integrated Sensing and Communication (ISAC) for NR (Release 20)",
      alternativeTitles: ["Study on Integrated Sensing and Communication for NR"],
      authors: [{ family: "3GPP", corporate: true }],
      year: 2026,
      month: 6,
      entryType: "techreport",
      institution: "3rd Generation Partnership Project",
      number: "TR 38.765 V20.0.0",
      source: "3gpp",
      isPreprint: false,
      threeGpp: { type: "TR", number: "38.765", version: "20.0.0", release: 20 },
    };
    const sources = fakeSources({ lookupThreeGpp: async () => [record] });
    const output = await validateBibtex(
      `@techreport{tr38765, title={Study on Integrated Sensing and Communication for NR (Release 20)}, number={TR 38.765 V20.0.0}}`,
      { db, sources },
    );
    expect(output.results[0]!.valid).toBe(true);
  });

  it("resolves the latest 3GPP version when the input has no version", async () => {
    const queries: unknown[] = [];
    const record: PaperMetadata = {
      title: "Integrated Sensing and Communication; Stage 1 (Release 21)",
      alternativeTitles: ["Integrated Sensing and Communication"],
      authors: [{ family: "3GPP", corporate: true }],
      year: 2026,
      month: 10,
      entryType: "techreport",
      institution: "3rd Generation Partnership Project",
      number: "22.137",
      url: "https://www.3gpp.org/dynareport/22.137.htm",
      threeGpp: { type: "TS", number: "22.137", version: "21.0.0", release: 21 },
      source: "3gpp",
      isPreprint: false,
    };
    const sources = fakeSources({
      lookupThreeGpp: async (query) => {
        queries.push(query);
        return [record];
      },
    });
    const output = await validateBibtex(
      `@techreport{modernIC,
        title = {Integrated Sensing and Communication},
        number = {TS 22.137}
      }`,
      { db, sources },
    );
    expect(queries).toEqual([{ specNumber: "22.137", type: "TS" }]);
    expect(output.results[0]!.valid).toBe(true);
    expect(output.results[0]!.bibtex).toContain("type = {TS}");
    expect(output.results[0]!.bibtex).toContain("number = {22.137}");
    expect(output.results[0]!.bibtex).toContain("revision = {21.0.0}");
    expect(output.results[0]!.bibtex).toContain("year = {2026}");
    expect(output.results[0]!.bibtex).toContain("url = {https://www.3gpp.org/dynareport/22.137.htm}");
  });

  it("validates entries using the split type/number/revision fields and dynareport URL", async () => {
    const record: PaperMetadata = {
      title: "Integrated Sensing and Communication; Stage 2 (Release 20)",
      authors: [{ family: "3GPP", corporate: true }],
      year: 2026,
      month: 9,
      entryType: "techreport",
      institution: "3rd Generation Partnership Project",
      number: "23.137",
      url: "https://www.3gpp.org/dynareport/23.137.htm",
      threeGpp: { type: "TS", number: "23.137", version: "20.0.0", release: 20 },
      source: "3gpp",
      isPreprint: false,
    };
    const queries: unknown[] = [];
    const sources = fakeSources({
      lookupThreeGpp: async (query) => {
        queries.push(query);
        return [record];
      },
    });
    const output = await validateBibtex(
      `@techreport{ts23137,
        title = {Integrated Sensing and Communication; Stage 2},
        type = {TS},
        number = {23.137},
        revision = {20.0.0},
        year = {1999}
      }`,
      { db, sources },
    );
    expect(queries).toEqual([{ specNumber: "23.137", version: "20.0.0", type: "TS" }]);
    expect(output.results[0]!.valid).toBe(true);
    const bibtex = output.results[0]!.bibtex!;
    expect(bibtex).toContain("type = {TS}");
    expect(bibtex).toContain("number = {23.137}");
    expect(bibtex).toContain("revision = {20.0.0}");
    expect(bibtex).toContain("url = {https://www.3gpp.org/dynareport/23.137.htm}");
    expect(bibtex).toContain("year = {2026}");
  });

  it("rejects a 3GPP entry when the normalized title does not match or the version is missing", async () => {
    const record: PaperMetadata = {
      title: "Feasibility Study on Integrated Sensing and Communication (Release 19)",
      authors: [{ family: "3GPP", corporate: true }],
      year: 2024,
      month: 6,
      entryType: "techreport",
      institution: "3rd Generation Partnership Project",
      number: "TR 22.837 V19.4.0",
      source: "3gpp",
      isPreprint: false,
      threeGpp: { type: "TR", number: "22.837", version: "19.4.0", release: 19 },
    };
    const sources = fakeSources({
      lookupThreeGpp: async (query) => (query.version === "19.4.0" ? [record] : []),
    });
    const wrongTitle = await validateBibtex(
      `@techreport{badTitle, title={An Unrelated Study on Radar}, number={TR 22.837 V19.4.0}}`,
      { db, sources },
    );
    expect(wrongTitle.results[0]).toEqual({
      index: 0,
      inputKey: "badTitle",
      valid: false,
      warning: FIXED_WARNING,
    });
    const missingVersion = await validateBibtex(
      `@techreport{missingVersion, title={Feasibility Study on Integrated Sensing and Communication (Release 19)}, number={TR 22.837 V19.9.0}}`,
      { db, sources },
    );
    expect(missingVersion.results[0]).toMatchObject({ valid: false, warning: FIXED_WARNING });
    expect(sqlite.sqlite.prepare("SELECT COUNT(*) AS count FROM papers").get()).toEqual({ count: 0 });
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
