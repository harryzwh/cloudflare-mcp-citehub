import { describe, expect, it } from "vitest";
import {
  canonicalThreeGppKey,
  compareThreeGppVersions,
  decodeThreeGppVersionCode,
  encodeThreeGppVersionCode,
  formatThreeGppVersion,
  normalizeThreeGppSpecNumber,
  parseThreeGppSpecReference,
  parseThreeGppVersion,
  pickLatestThreeGppVersion,
  threeGppArchiveZipUrl,
  threeGppCitationKey,
  threeGppDynaReportUrl,
  threeGppZipFilename,
  stripThreeGppReleaseSuffix,
} from "../../src/domain/threegpp";

describe("3GPP specification references", () => {
  it("parses spec numbers, types, versions, labels, and archive URLs", () => {
    expect(parseThreeGppSpecReference("TS 38.300 V19.5.0")).toEqual({
      type: "TS",
      number: "38.300",
      version: "19.5.0",
    });
    expect(parseThreeGppSpecReference("TR 22.837 v19.4.0")).toEqual({
      type: "TR",
      number: "22.837",
      version: "19.4.0",
    });
    expect(parseThreeGppSpecReference("3GPP TS 29.198-08 V6.5.1")).toEqual({
      type: "TS",
      number: "29.198-08",
      version: "6.5.1",
    });
    expect(parseThreeGppSpecReference("38.101-1")).toEqual({ number: "38.101-1" });
    expect(parseThreeGppSpecReference("3gpp:38.300@19.5.0")).toEqual({
      number: "38.300",
      version: "19.5.0",
    });
    expect(
      parseThreeGppSpecReference("https://www.3gpp.org/ftp/Specs/archive/38_series/38.300/38300-j50.zip"),
    ).toEqual({ number: "38.300", version: "19.5.0" });
    expect(parseThreeGppSpecReference("https://www.3gpp.org/dynareport/23137.htm")).toEqual({
      number: "23.137",
    });
    expect(parseThreeGppSpecReference("https://www.3gpp.org/dynareport/38101-1.htm")).toEqual({
      number: "38.101-1",
    });
  });

  it("does not treat DOIs or arXiv IDs as 3GPP references", () => {
    expect(parseThreeGppSpecReference("10.1038/nature14539")).toBeUndefined();
    expect(parseThreeGppSpecReference("1706.03762")).toBeUndefined();
    expect(parseThreeGppSpecReference("not a reference")).toBeUndefined();
  });

  it("normalizes spec numbers and formats versions", () => {
    expect(normalizeThreeGppSpecNumber(" 38.101-1 ")).toBe("38.101-1");
    expect(parseThreeGppVersion("v19.5.0")).toEqual({ major: 19, technical: 5, editorial: 0 });
    expect(formatThreeGppVersion({ major: 19, technical: 5, editorial: 0 })).toBe("19.5.0");
    expect(parseThreeGppVersion("19.5")).toBeUndefined();
  });
});

describe("3GPP archive filenames", () => {
  it("encodes and decodes three-character base36 version codes", () => {
    expect(threeGppZipFilename("38.300", "19.5.0")).toBe("38300-j50.zip");
    expect(threeGppZipFilename("38.300", "16.23.0")).toBe("38300-gn0.zip");
    expect(threeGppZipFilename("38.101-1", "19.7.0")).toBe("38101-1-j70.zip");
    expect(threeGppZipFilename("29.198-08", "6.5.1")).toBe("29198-08-651.zip");
    expect(encodeThreeGppVersionCode("15.1.1")).toBe("f11");
    expect(decodeThreeGppVersionCode("j50")).toEqual({ major: 19, technical: 5, editorial: 0 });
    expect(decodeThreeGppVersionCode("083700")).toEqual({ major: 8, technical: 37, editorial: 0 });
    expect(encodeThreeGppVersionCode("8.37.0")).toBe("083700");
  });

  it("builds archive URLs", () => {
    expect(threeGppArchiveZipUrl("38.300", "19.5.0")).toBe(
      "https://www.3gpp.org/ftp/Specs/archive/38_series/38.300/38300-j50.zip",
    );
    expect(threeGppDynaReportUrl("23.137")).toBe("https://www.3gpp.org/dynareport/23137.htm");
    expect(threeGppDynaReportUrl("38.101-1")).toBe("https://www.3gpp.org/dynareport/38101-1.htm");
  });
});

describe("3GPP identity helpers", () => {
  it("orders versions, chooses latest official version, and builds keys", () => {
    const a = parseThreeGppVersion("19.5.0")!;
    const b = parseThreeGppVersion("19.10.0")!;
    expect(compareThreeGppVersions(b, a)).toBeGreaterThan(0);
    expect(
      pickLatestThreeGppVersion([
        { version: "2.0.0" },
        { version: "19.4.0" },
        { version: "19.10.0" },
        { version: "16.23.0" },
      ]),
    ).toBe("19.10.0");
    expect(pickLatestThreeGppVersion([{ version: "1.2.0" }, { version: "2.0.0" }])).toBe("2.0.0");
    expect(canonicalThreeGppKey("38.300", "19.5.0")).toBe("3gpp:38.300@19.5.0");
    expect(threeGppCitationKey("38.300", "19.5.0")).toBe("3gpp38300v19_5_0");
    expect(threeGppCitationKey("38.101-1", "19.7.0")).toBe("3gpp38101-1v19_7_0");
  });

  it("strips trailing release suffixes from titles", () => {
    expect(stripThreeGppReleaseSuffix("Integrated Sensing and Communication (Release 19)")).toBe(
      "Integrated Sensing and Communication",
    );
    expect(stripThreeGppReleaseSuffix("NR; NR and NG-RAN Overall Description; Stage-2 (Release 19)")).toBe(
      "NR; NR and NG-RAN Overall Description; Stage-2",
    );
  });
});
