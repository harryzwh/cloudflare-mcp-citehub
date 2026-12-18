import { deflateRawSync } from "node:zlib";

export interface ZipEntryInput {
  name: string;
  data: Uint8Array | string;
  method?: 0 | 8;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

/** Builds a ZIP archive with local headers, central directory, and EOCD record. */
export function buildZip(entries: ZipEntryInput[], defaultMethod: 0 | 8 = 8): Uint8Array {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const centralRecords: Array<{ name: Uint8Array; method: number; csize: number; usize: number; localOffset: number }> = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const raw = typeof entry.data === "string" ? encoder.encode(entry.data) : entry.data;
    const method = entry.method ?? defaultMethod;
    const compressed = method === 8 ? new Uint8Array(deflateRawSync(raw)) : raw;
    const header = new Uint8Array(30);
    const view = new DataView(header.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 0, true);
    view.setUint16(8, method, true);
    view.setUint16(10, 0, true);
    view.setUint16(12, 0, true);
    view.setUint32(14, 0, true);
    view.setUint32(18, compressed.byteLength, true);
    view.setUint32(22, raw.byteLength, true);
    view.setUint16(26, name.byteLength, true);
    view.setUint16(28, 0, true);
    parts.push(header, name, compressed);
    centralRecords.push({ name, method, csize: compressed.byteLength, usize: raw.byteLength, localOffset: offset });
    offset += header.byteLength + name.byteLength + compressed.byteLength;
  }
  const centralOffset = offset;
  let centralSize = 0;
  for (const record of centralRecords) {
    const header = new Uint8Array(46);
    const view = new DataView(header.buffer);
    view.setUint32(0, 0x02014b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 20, true);
    view.setUint16(8, 0, true);
    view.setUint16(10, record.method, true);
    view.setUint16(12, 0, true);
    view.setUint16(14, 0, true);
    view.setUint32(16, 0, true);
    view.setUint32(20, record.csize, true);
    view.setUint32(24, record.usize, true);
    view.setUint16(28, record.name.byteLength, true);
    view.setUint16(30, 0, true);
    view.setUint16(32, 0, true);
    view.setUint16(34, 0, true);
    view.setUint16(36, 0, true);
    view.setUint32(38, 0, true);
    view.setUint32(42, record.localOffset, true);
    parts.push(header, record.name);
    centralSize += header.byteLength + record.name.byteLength;
  }
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(4, 0, true);
  eocdView.setUint16(6, 0, true);
  eocdView.setUint16(8, centralRecords.length, true);
  eocdView.setUint16(10, centralRecords.length, true);
  eocdView.setUint32(12, centralSize, true);
  eocdView.setUint32(16, centralOffset, true);
  eocdView.setUint16(20, 0, true);
  parts.push(eocd);
  return concatBytes(parts);
}

export interface ThreeGppFixtureOptions {
  type?: "TS" | "TR";
  number?: string;
  version?: string;
  date?: string;
  release?: number;
  titleLines?: string[];
  scopeParagraphs?: string[];
  bodyParagraphs?: string[];
  paddingParagraphs?: number;
  extraBodyXml?: string;
  method?: 0 | 8;
}

function xmlEscape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function paragraph(style: string | undefined, text: string): string {
  const pPr = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : "";
  return `<w:p>${pPr}<w:r><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r></w:p>`;
}

function splitParagraph(style: string | undefined, runs: string[]): string {
  const pPr = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : "";
  return `<w:p>${pPr}${runs.map((run) => `<w:r><w:t xml:space="preserve">${xmlEscape(run)}</w:t></w:r>`).join("")}</w:p>`;
}

export const DEFAULT_STYLES_XML = `<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:outlineLvl w:val="0"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Heading1"/><w:outlineLvl w:val="1"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Heading2"/><w:outlineLvl w:val="2"/></w:style>
  <w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/></w:style>
  <w:style w:type="paragraph" w:styleId="TOC2"><w:name w:val="toc 2"/><w:basedOn w:val="TOC1"/></w:style>
  <w:style w:type="paragraph" w:styleId="B1"><w:name w:val="List"/></w:style>
  <w:style w:type="paragraph" w:styleId="B2"><w:name w:val="List2"/><w:basedOn w:val="B1"/></w:style>
</w:styles>`;

export function makeThreeGppDocumentXml(options: ThreeGppFixtureOptions = {}): string {
  const type = options.type ?? "TS";
  const number = options.number ?? "38.300";
  const version = options.version ?? "19.5.0";
  const date = options.date ?? "2026-12";
  const release = options.release ?? Number(version.split(".")[0]);
  const titleLines = options.titleLines ?? ["NR; NR and NG-RAN Overall Description;", "Stage-2"];
  const scopeParagraphs = options.scopeParagraphs ?? ["Scope paragraph one.", "Scope paragraph two."];
  const bodyParagraphs = options.bodyParagraphs ?? ["Body paragraph one."];
  const typeLine = type === "TR" ? "Technical Report" : "Technical Specification";

  const paragraphs: string[] = [
    paragraph("ZA", `3GPP ${type} ${number} V${version} (${date})`),
    paragraph("ZB", typeLine),
    paragraph("ZT", "3rd Generation Partnership Project;"),
    paragraph("ZT", "Technical Specification Group Radio Access Network;"),
    ...titleLines.map((line) => paragraph("ZT", line)),
    paragraph("ZT", `(Release ${release})`),
    paragraph(undefined, "The present document has been developed within the 3rd Generation Partnership Project (3GPP TM)."),
    paragraph("FP", "Copyright Notification"),
    `<w:p><w:pPr><w:pStyle w:val="TOC1"/></w:pPr><w:r><w:t>1 Scope</w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGEREF _Toc1 \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>4</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`,
    paragraph("Heading1", "Foreword"),
    paragraph(undefined, "Foreword text that should appear in Markdown."),
    splitParagraph("Heading1", ["1", "Scope"]),
    ...scopeParagraphs.map((line) => paragraph(undefined, line)),
    splitParagraph("Heading1", ["2", "References"]),
    ...bodyParagraphs.map((line) => paragraph(undefined, line)),
  ];
  if (options.extraBodyXml) paragraphs.push(options.extraBodyXml);
  for (let i = 0; i < (options.paddingParagraphs ?? 0); i++) {
    paragraphs.push(paragraph(undefined, `Padding paragraph ${i} ${"lorem ipsum ".repeat(8)}`));
  }
  return `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs.join("")}</w:body></w:document>`;
}

export interface ThreeGppZipFixture {
  zipBytes: Uint8Array;
  docxBytes: Uint8Array;
  documentXml: string;
  stylesXml: string;
}

export function makeThreeGppZip(options: ThreeGppFixtureOptions = {}): ThreeGppZipFixture {
  const documentXml = options.extraBodyXml !== undefined || options.paddingParagraphs !== undefined || options.scopeParagraphs !== undefined || options.bodyParagraphs !== undefined || options.titleLines !== undefined || options.type || options.number || options.version || options.date
    ? makeThreeGppDocumentXml(options)
    : undefined;
  const xml = documentXml ?? makeThreeGppDocumentXml(options);
  const stylesXml = DEFAULT_STYLES_XML;
  const docxBytes = buildZip(
    [
      { name: "[Content_Types].xml", data: "<?xml version=\"1.0\"?><Types/>" },
      { name: "_rels/.rels", data: "<Relationships/>" },
      { name: "word/document.xml", data: xml },
      { name: "word/styles.xml", data: stylesXml },
    ],
    options.method ?? 8,
  );
  const type = options.type ?? "TS";
  const number = options.number ?? "38.300";
  const version = options.version ?? "19.5.0";
  const stem = `${number.replace(".", "")}-${encodeFixtureVersion(version)}`;
  const zipBytes = buildZip([{ name: `${stem}.docx`, data: docxBytes }], options.method ?? 8);
  return { zipBytes, docxBytes, documentXml: xml, stylesXml };
}

function encodeFixtureVersion(version: string): string {
  const alphabet = "0123456789abcdefghijklmnopqrstuvwxyz";
  return version
    .split(".")
    .map((part) => alphabet[Number(part)] ?? part)
    .join("");
}
