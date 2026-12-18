import { describe, expect, it } from "vitest";
import { makeThreeGppZip } from "../helpers/zip-fixture";
import {
  extractCoverFromZipPrefix,
  extractDocxFromZip,
  parseThreeGppDocxZip,
} from "../../src/sources/docx";

describe("3GPP DOCX ZIP extraction", () => {
  it("extracts the DOCX bytes from deflated and stored archives", async () => {
    for (const method of [8, 0] as const) {
      const fixture = makeThreeGppZip({ method });
      const extracted = await extractDocxFromZip(fixture.zipBytes);
      expect(extracted.filename).toBe("38300-j50.docx");
      expect(Array.from(extracted.docxBytes)).toEqual(Array.from(fixture.docxBytes));
    }
  });

  it("extracts cover metadata from the full archive and from a truncated prefix", async () => {
    const fixture = makeThreeGppZip({
      type: "TR",
      number: "22.837",
      version: "19.4.0",
      date: "2024-06",
      release: 19,
      titleLines: ["Feasibility Study on", "Integrated Sensing and Communication"],
      paddingParagraphs: 200,
    });
    const full = await extractCoverFromZipPrefix(fixture.zipBytes);
    expect(full).toEqual({
      type: "TR",
      number: "22.837",
      version: "19.4.0",
      year: 2024,
      month: 6,
      title: "Feasibility Study on Integrated Sensing and Communication (Release 19)",
      release: 19,
    });
    const truncated = fixture.zipBytes.subarray(0, Math.min(fixture.zipBytes.length, 4096));
    expect(await extractCoverFromZipPrefix(truncated)).toEqual(full);
  });

  it("returns undefined when the prefix does not contain the cover page", async () => {
    const fixture = makeThreeGppZip({ paddingParagraphs: 10 });
    expect(await extractCoverFromZipPrefix(fixture.zipBytes.subarray(0, 30))).toBeUndefined();
  });
});

describe("3GPP DOCX to Markdown conversion", () => {
  it("converts headings, body, lists, and tables while skipping TOC and cover boilerplate", async () => {
    const fixture = makeThreeGppZip({
      scopeParagraphs: ["Scope paragraph one.", "Scope paragraph two."],
      bodyParagraphs: ["Body paragraph one."],
      extraBodyXml: [
        `<w:p><w:pPr><w:pStyle w:val="B1"/></w:pPr><w:r><w:t>First list item</w:t></w:r></w:p>`,
        `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Name</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Value</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>A|B</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>2</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
      ].join(""),
    });
    const parsed = await parseThreeGppDocxZip(fixture.zipBytes);
    expect(parsed.scope).toBe("Scope paragraph one.\nScope paragraph two.");
    expect(parsed.markdown).toContain("# Foreword");
    expect(parsed.markdown).toContain("Foreword text that should appear in Markdown.");
    expect(parsed.markdown).toContain("# 1 Scope");
    expect(parsed.markdown).toContain("Scope paragraph one.");
    expect(parsed.markdown).toContain("# 2 References");
    expect(parsed.markdown).toContain("- First list item");
    expect(parsed.markdown).toContain("| Name | Value |");
    expect(parsed.markdown).toContain("| --- | --- |");
    expect(parsed.markdown).toContain("| A\\|B | 2 |");
    expect(parsed.markdown).not.toContain("Copyright Notification");
    expect(parsed.markdown).not.toContain("present document has been developed");
    expect(parsed.markdown).not.toContain("PAGEREF");
    expect(parsed.markdown.startsWith("# Foreword")).toBe(true);
    expect(parsed.markdown).not.toContain("3GPP TS 38.300 V19.5.0");
  });

  it("supports TR covers and missing scope clauses", async () => {
    const fixture = makeThreeGppZip({
      type: "TR",
      number: "22.870",
      version: "20.0.0",
      date: "2026-03",
      release: 20,
      titleLines: ["Study on 6G Use Cases and Service Requirements"],
      scopeParagraphs: [],
      bodyParagraphs: ["No explicit scope paragraph."],
    });
    const parsed = await parseThreeGppDocxZip(fixture.zipBytes);
    expect(parsed.scope).toBe("");
    expect(parsed.markdown).toContain("# 1 Scope");
    expect(parsed.markdown).toContain("No explicit scope paragraph.");
  });
});
