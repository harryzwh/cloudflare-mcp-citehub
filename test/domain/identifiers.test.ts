import { describe, expect, it } from "vitest";
import {
  buildFileUrl,
  buildPaperUri,
  canonicalArxivFromDoi,
  normalizeArxivId,
  normalizeDoi,
  parsePaperUri,
} from "../../src/domain/identifiers";

describe("identifier normalization", () => {
  it("normalizes DOI inputs", () => {
    expect(normalizeDoi("https://doi.org/10.1038/NATURE14539")).toBe("10.1038/nature14539");
    expect(normalizeDoi("doi:10.1038/nature14539")).toBe("10.1038/nature14539");
    expect(normalizeDoi("http://dx.doi.org/10.1038/nature14539")).toBe("10.1038/nature14539");
    expect(normalizeDoi("10.1038/nature14539.")).toBe("10.1038/nature14539");
    expect(normalizeDoi("not a doi")).toBeUndefined();
  });

  it("normalizes arXiv IDs from URLs, prefixes, versions, and arXiv DOIs", () => {
    expect(normalizeArxivId("https://arxiv.org/abs/2401.12345v2")).toBe("2401.12345");
    expect(normalizeArxivId("arXiv:2401.12345")).toBe("2401.12345");
    expect(normalizeArxivId("https://arxiv.org/pdf/hep-th/9901001v1.pdf")).toBe("hep-th/9901001");
    expect(normalizeArxivId("10.48550/arXiv.1706.03762")).toBe("1706.03762");
    expect(normalizeArxivId("not-an-id")).toBeUndefined();
  });

  it("extracts the arXiv ID from an arXiv DOI", () => {
    expect(canonicalArxivFromDoi("10.48550/arXiv.1706.03762")).toBe("1706.03762");
    expect(canonicalArxivFromDoi("10.1038/nature14539")).toBeUndefined();
  });
});

describe("paper URIs", () => {
  it("builds raw-slash paper URIs", () => {
    expect(buildPaperUri("10.1038/nature14539", "abs")).toBe("paper://10.1038/nature14539/abs");
    expect(buildPaperUri("hep-th/9901001", "bibtex")).toBe("paper://hep-th/9901001/bibtex");
  });

  it("parses raw DOI slashes, old arXiv IDs, citation keys, and percent-encoding", () => {
    expect(parsePaperUri("paper://10.1038/nature14539/abs")).toEqual({
      identifier: "10.1038/nature14539",
      level: "abs",
    });
    expect(parsePaperUri("paper://hep-th/9901001/fulltext")).toEqual({
      identifier: "hep-th/9901001",
      level: "fulltext",
    });
    expect(parsePaperUri("paper://smith2024attention/pdf")).toEqual({
      identifier: "smith2024attention",
      level: "pdf",
    });
    expect(parsePaperUri("paper://10.1038%2Fnature14539/abs")).toEqual({
      identifier: "10.1038/nature14539",
      level: "abs",
    });
  });

  it("rejects invalid reading levels and malformed URIs", () => {
    expect(() => parsePaperUri("paper://10.1038/nature14539/html")).toThrow(/level/i);
    expect(() => parsePaperUri("https://example.com/paper")).toThrow(/paper:\/\//i);
    expect(() => parsePaperUri("paper://10.1038/nature14539")).toThrow(/level/i);
  });

  it("builds a public file URL", () => {
    expect(buildFileUrl("https://citehub.example.com", "10.1038/nature14539")).toBe(
      "https://citehub.example.com/file/10.1038/nature14539",
    );
    expect(buildFileUrl("http://localhost:8787", "smith2024attention")).toBe(
      "http://localhost:8787/file/smith2024attention",
    );
  });
});
