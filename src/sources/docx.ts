import { normalizeThreeGppSpecNumber, parseThreeGppVersion, type ThreeGppCoverMetadata, type ThreeGppType } from "../domain/threegpp";

const LOCAL_FILE_SIGNATURE = 0x04034b50;
const DEFAULT_MAX_DOCX_BYTES = 50 * 1024 * 1024;
const COVER_DOCX_PREFIX_BYTES = 512 * 1024;
const COVER_XML_PREFIX_BYTES = 256 * 1024;

interface ZipLocalEntry {
  name: string;
  flags: number;
  method: number;
  csize: number;
  usize: number;
  dataStart: number;
}

interface ZipCentralEntry {
  name: string;
  flags: number;
  method: number;
  csize: number;
  usize: number;
  localHeaderOffset: number;
}

function readCentralDirectoryEntries(bytes: Uint8Array): ZipCentralEntry[] | undefined {
  if (bytes.byteLength < 22) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minOffset = Math.max(0, bytes.byteLength - 65557);
  let eocd = -1;
  for (let offset = bytes.byteLength - 22; offset >= minOffset; offset--) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) return undefined;
  const totalEntries = view.getUint16(eocd + 10, true);
  const directorySize = view.getUint32(eocd + 12, true);
  const directoryOffset = view.getUint32(eocd + 16, true);
  if (directoryOffset + directorySize > bytes.byteLength) return undefined;
  const entries: ZipCentralEntry[] = [];
  let offset = directoryOffset;
  for (let index = 0; index < totalEntries; index++) {
    if (offset + 46 > bytes.byteLength || view.getUint32(offset, true) !== 0x02014b50) return undefined;
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const csize = view.getUint32(offset + 20, true);
    const usize = view.getUint32(offset + 24, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localHeaderOffset = view.getUint32(offset + 42, true);
    if (offset + 46 + nameLen > bytes.byteLength) return undefined;
    const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
    entries.push({ name, flags, method, csize, usize, localHeaderOffset });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function readLocalEntry(bytes: Uint8Array, offset: number): ZipLocalEntry | undefined {
  if (offset < 0 || offset + 30 > bytes.byteLength) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(offset, true) !== LOCAL_FILE_SIGNATURE) return undefined;
  const flags = view.getUint16(offset + 6, true);
  const method = view.getUint16(offset + 8, true);
  const csize = view.getUint32(offset + 18, true);
  const usize = view.getUint32(offset + 22, true);
  const nameLen = view.getUint16(offset + 26, true);
  const extraLen = view.getUint16(offset + 28, true);
  const dataStart = offset + 30 + nameLen + extraLen;
  if (offset + 30 + nameLen > bytes.byteLength) return undefined;
  const name = new TextDecoder().decode(bytes.subarray(offset + 30, offset + 30 + nameLen));
  return { name, flags, method, csize, usize, dataStart };
}

function findLocalEntry(
  bytes: Uint8Array,
  targetName: string,
  options: { allowTruncatedTarget?: boolean } = {},
): ZipLocalEntry | undefined {
  let offset = 0;
  for (let guard = 0; guard < 1000; guard++) {
    const entry = readLocalEntry(bytes, offset);
    if (!entry) return undefined;
    if (entry.name === targetName) return entry;
    if (entry.csize === 0 || entry.dataStart + entry.csize > bytes.byteLength) {
      return undefined;
    }
    offset = entry.dataStart + entry.csize;
  }
  return undefined;
}

async function inflateAll(input: Uint8Array, maxBytes = DEFAULT_MAX_DOCX_BYTES): Promise<Uint8Array> {
  const stream = new Response(toArrayBuffer(input)).body!.pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`Decompressed content exceeds ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } catch (error) {
    // A complete deflate stream followed by ZIP metadata produces "Trailing junk" after
    // all output has been emitted; the collected bytes are still complete.
    if (chunks.length === 0) throw error;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function inflatePrefix(input: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  const stream = new Response(toArrayBuffer(input)).body!.pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const remaining = maxBytes - total;
      if (remaining <= 0) {
        await reader.cancel().catch(() => undefined);
        break;
      }
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      chunks.push(slice);
      total += slice.byteLength;
      if (total >= maxBytes) {
        await reader.cancel().catch(() => undefined);
        break;
      }
    }
  } catch {
    // Truncated deflate streams yield their decoded prefix before reporting an error.
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export interface ExtractedDocx {
  filename: string;
  docxBytes: Uint8Array;
}

async function extractDocxEntry(
  zipBytes: Uint8Array,
  name: string,
  method: number,
  csize: number,
  dataStart: number,
): Promise<ExtractedDocx> {
  if (method !== 0 && method !== 8) {
    throw new Error(`Unsupported ZIP compression method for ${name}: ${method}`);
  }
  const end =
    csize > 0 && dataStart + csize <= zipBytes.byteLength
      ? dataStart + csize
      : zipBytes.byteLength;
  const compressed = zipBytes.subarray(dataStart, end);
  const docxBytes = method === 0 ? compressed.slice() : await inflateAll(compressed);
  if (docxBytes.byteLength < 4 || docxBytes[0] !== 0x50 || docxBytes[1] !== 0x4b) {
    throw new Error(`${name} is not a valid DOCX archive`);
  }
  return { filename: name, docxBytes };
}

/** Extracts the Word .docx file contained in a 3GPP specification archive zip. */
export async function extractDocxFromZip(zipBytes: Uint8Array): Promise<ExtractedDocx> {
  const central = readCentralDirectoryEntries(zipBytes);
  if (central) {
    const docEntry = central.find((entry) => entry.name.toLowerCase().endsWith(".docx"));
    if (docEntry) {
      const local = readLocalEntry(zipBytes, docEntry.localHeaderOffset);
      if (!local) throw new Error(`Invalid local header for ${docEntry.name}`);
      return await extractDocxEntry(
        zipBytes,
        docEntry.name,
        docEntry.method,
        docEntry.csize || local.csize,
        local.dataStart,
      );
    }
  }

  let offset = 0;
  for (let guard = 0; guard < 20; guard++) {
    const entry = readLocalEntry(zipBytes, offset);
    if (!entry) break;
    if (entry.name.toLowerCase().endsWith(".docx")) {
      return await extractDocxEntry(zipBytes, entry.name, entry.method, entry.csize, entry.dataStart);
    }
    if (entry.csize === 0 || entry.dataStart + entry.csize > zipBytes.byteLength) break;
    offset = entry.dataStart + entry.csize;
  }
  throw new Error("3GPP archive does not contain a .docx file");
}

function decodeXmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "amp") return "&";
    if (lower === "quot") return '"';
    if (lower === "apos") return "'";
    if (lower.startsWith("#x")) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (lower.startsWith("#")) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return match;
  });
}

function paragraphParts(paragraphXml: string): { style?: string; text: string } {
  const styleMatch = /<w:pStyle\b[^>]*w:val="([^"]+)"/.exec(paragraphXml);
  const runs = Array.from(paragraphXml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g));
  const text = runs
    .map((match) => decodeXmlEntities(match[1]!))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  return { ...(styleMatch ? { style: styleMatch[1] } : {}), text };
}

/** Extracts the 3GPP cover-page metadata (type, number, version, date, title) from document.xml. */
export function parseCoverMetadataFromXml(xml: string): ThreeGppCoverMetadata | undefined {
  const paragraphs = Array.from(xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g))
    .slice(0, 250)
    .map((match) => paragraphParts(match[1]!))
    .filter((part) => part.text.length > 0);

  let header: { type: ThreeGppType; number: string; version: string; year: number; month: number } | undefined;
  for (const part of paragraphs) {
    const match = /^3GPP\s+(TS|TR)\s+(\d{2}\.\d{3}(?:-\d{1,2}(?:-\d{1,2})?)?)\s+V(\d{1,2}\.\d{1,2}\.\d{1,2})\s+\((\d{4})-(\d{2})\)/i.exec(
      part.text,
    );
    if (!match) continue;
    const version = parseThreeGppVersion(match[3]!);
    const month = Number(match[5]);
    if (!version || month < 1 || month > 12) continue;
    header = {
      type: match[1]!.toUpperCase() as ThreeGppType,
      number: normalizeThreeGppSpecNumber(match[2]!),
      version: `${version.major}.${version.technical}.${version.editorial}`,
      year: Number(match[4]),
      month,
    };
    break;
  }
  if (!header) return undefined;

  let titleLines = paragraphs
    .filter((part) => part.style?.toUpperCase() === "ZT")
    .map((part) => part.text)
    .filter(
      (text) =>
        !/^3rd\s+Generation\s+Partnership\s+Project/i.test(text) &&
        !/^Technical\s+Specification\s+Group/i.test(text),
    );
  if (titleLines.length === 0) {
    const releaseIndex = paragraphs.findIndex((part) => /\(\s*Release\s+\d+\s*\)/i.test(part.text));
    if (releaseIndex > 0) {
      const trailing: string[] = [];
      for (let i = releaseIndex; i >= 0 && trailing.length < 8; i--) {
        const text = paragraphs[i]!.text;
        if (/^\(?\s*Release\s+\d+\s*\)?$/i.test(text) || /\(\s*Release\s+\d+\s*\)/i.test(text)) {
          trailing.unshift(text);
          break;
        }
        if (
          /^Technical\s+(Specification|Report)$/i.test(text) ||
          /Copyright Notification/i.test(text) ||
          /^3rd\s+Generation\s+Partnership\s+Project/i.test(text) ||
          /^Technical\s+Specification\s+Group/i.test(text)
        ) {
          continue;
        }
        trailing.unshift(text);
      }
      titleLines = trailing;
    }
  }
  const title = titleLines.join(" ").replace(/\s+/g, " ").trim();
  if (!title) return undefined;
  const releaseMatch = /\(\s*Release\s+(\d+)\s*\)/i.exec(title);
  const release = releaseMatch ? Number(releaseMatch[1]) : Number(header.version.split(".")[0]);
  return { ...header, title, release };
}

/** Extracts cover metadata from the beginning of a possibly truncated 3GPP archive zip. */
export async function extractCoverFromZipPrefix(zipBytes: Uint8Array): Promise<ThreeGppCoverMetadata | undefined> {
  const outer = readLocalEntry(zipBytes, 0);
  if (!outer || !outer.name.toLowerCase().endsWith(".docx")) return undefined;
  if (outer.method !== 0 && outer.method !== 8) return undefined;
  const outerEnd =
    outer.csize > 0 && outer.dataStart + outer.csize <= zipBytes.byteLength
      ? outer.dataStart + outer.csize
      : zipBytes.byteLength;
  const outerData = zipBytes.subarray(outer.dataStart, outerEnd);
  const docxPrefix =
    outer.method === 0 ? outerData.subarray(0, COVER_DOCX_PREFIX_BYTES) : await inflatePrefix(outerData, COVER_DOCX_PREFIX_BYTES);
  if (docxPrefix.byteLength === 0) return undefined;

  const docEntry = findLocalEntry(docxPrefix, "word/document.xml", { allowTruncatedTarget: true });
  if (!docEntry) return undefined;
  const docEnd =
    docEntry.csize > 0 && docEntry.dataStart + docEntry.csize <= docxPrefix.byteLength
      ? docEntry.dataStart + docEntry.csize
      : docxPrefix.byteLength;
  const docData = docxPrefix.subarray(docEntry.dataStart, docEnd);
  const xmlBytes =
    docEntry.method === 0 ? docData.subarray(0, COVER_XML_PREFIX_BYTES) : await inflatePrefix(docData, COVER_XML_PREFIX_BYTES);
  if (xmlBytes.byteLength === 0) return undefined;
  return parseCoverMetadataFromXml(new TextDecoder().decode(xmlBytes));
}

function styleAttribute(attrs: string, name: string): string | undefined {
  const match = new RegExp(`${name}\\s*=\\s*"([^"]*)"`, "i").exec(attrs);
  return match?.[1];
}

interface StyleInfo {
  name?: string;
  basedOn?: string;
  outlineLevel?: number;
}

interface ResolvedStyles {
  levels: Map<string, number>;
  listDepths: Map<string, number>;
}

function parseStyles(stylesXml: string | undefined): ResolvedStyles {
  const raw = new Map<string, StyleInfo>();
  if (stylesXml) {
    for (const match of stylesXml.matchAll(/<w:style\b[^>]*w:styleId="([^"]+)"[^>]*>([\s\S]*?)<\/w:style>/g)) {
      const id = match[1]!;
      const body = match[2]!;
      const name = /<w:name\b[^>]*w:val="([^"]*)"/.exec(body)?.[1];
      const basedOn = /<w:basedOn\b[^>]*w:val="([^"]*)"/.exec(body)?.[1];
      const outlineRaw = /<w:outlineLvl\b[^>]*w:val="(\d+)"/.exec(body)?.[1];
      raw.set(id, {
        ...(name ? { name } : {}),
        ...(basedOn ? { basedOn } : {}),
        ...(outlineRaw !== undefined ? { outlineLevel: Number(outlineRaw) } : {}),
      });
    }
  }

  function resolveOutline(id: string, seen = new Set<string>()): number | undefined {
    if (seen.has(id)) return undefined;
    seen.add(id);
    const info = raw.get(id);
    if (!info) return undefined;
    if (info.outlineLevel !== undefined) return info.outlineLevel;
    return info.basedOn ? resolveOutline(info.basedOn, seen) : undefined;
  }

  function resolveName(id: string, seen = new Set<string>()): string | undefined {
    if (seen.has(id)) return undefined;
    seen.add(id);
    const info = raw.get(id);
    if (!info) return undefined;
    return info.name ?? (info.basedOn ? resolveName(info.basedOn, seen) : undefined);
  }

  function resolveListDepth(id: string, seen = new Set<string>()): number | undefined {
    if (seen.has(id)) return undefined;
    seen.add(id);
    const info = raw.get(id);
    if (!info) return undefined;
    const fromId = /^B(\d+)$/i.exec(id)?.[1];
    if (fromId) return Number(fromId);
    const nameMatch = /^list\s*(\d*)/i.exec(info.name ?? "");
    if (nameMatch) return nameMatch[1] ? Number(nameMatch[1]) : 1;
    return info.basedOn ? resolveListDepth(info.basedOn, seen) : undefined;
  }

  const levels = new Map<string, number>();
  const listDepths = new Map<string, number>();
  for (const id of raw.keys()) {
    const outline = resolveOutline(id);
    const name = resolveName(id);
    const headingName = name ? /^heading\s*(\d)$/i.exec(name) : undefined;
    if (outline !== undefined && outline <= 8) levels.set(id, outline + 1);
    else if (headingName) levels.set(id, Number(headingName[1]));
    const listDepth = resolveListDepth(id);
    if (listDepth) listDepths.set(id, Math.min(listDepth, 6));
  }
  for (let i = 1; i <= 9; i++) {
    if (!levels.has(`Heading${i}`)) levels.set(`Heading${i}`, i);
  }
  return { levels, listDepths };
}

function normalizeHeadingText(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(\d+(?:\.\d+)*)(?=[A-Za-z])/, "$1 ")
    .replace(/^(Annex\s+[A-Z])(?=[A-Za-z])/, "$1 ");
}

interface TableState {
  rows: string[][];
  currentRow: string[] | null;
  currentCell: string[] | null;
}

export interface ParsedDocumentXml {
  markdown: string;
  scope: string;
}

class DocxMarkdownParser {
  private readonly styles: ResolvedStyles;
  private readonly markdownParts: string[] = [];
  private readonly scopeParts: string[] = [];
  private bodyStarted = false;
  private scopeActive = false;
  private scopeDone = false;
  private scopeLevel = 1;
  private inParagraph = false;
  private paragraphStyle = "";
  private paragraphRuns: string[] = [];
  private capture: "t" | "instr" | "mt" | null = null;
  private captureBuf = "";
  private inTag = false;
  private tagBuf = "";
  private readonly fieldStack: Array<"unknown" | "toc"> = [];
  private readonly tableStack: TableState[] = [];

  constructor(stylesXml?: string) {
    this.styles = parseStyles(stylesXml);
  }

  write(chunk: string): void {
    let i = 0;
    const n = chunk.length;
    while (i < n) {
      if (!this.inTag) {
        const lt = chunk.indexOf("<", i);
        if (lt === -1) {
          this.handleText(chunk.slice(i));
          break;
        }
        if (lt > i) this.handleText(chunk.slice(i, lt));
        this.inTag = true;
        i = lt + 1;
      } else {
        const gt = chunk.indexOf(">", i);
        if (gt === -1) {
          this.tagBuf += chunk.slice(i);
          break;
        }
        const tag = this.tagBuf + chunk.slice(i, gt);
        this.tagBuf = "";
        this.inTag = false;
        i = gt + 1;
        this.handleTag(tag);
      }
    }
  }

  private handleText(text: string): void {
    if (text && this.capture) this.captureBuf += text;
  }

  private currentTable(): TableState | undefined {
    return this.tableStack[this.tableStack.length - 1];
  }

  private appendTableMarkdown(table: TableState): void {
    const rows = table.rows.filter((row) => row.some((cell) => cell.trim().length > 0));
    if (rows.length === 0) return;
    const columns = Math.max(...rows.map((row) => row.length));
    if (columns === 0) return;
    const normalized = rows.map((row) => {
      const cells = Array.from({ length: columns }, (_, index) => (row[index] ?? "").replace(/\|/g, "\\|"));
      return `| ${cells.join(" | ")} |`;
    });
    const separator = `| ${Array.from({ length: columns }, () => "---").join(" | ")} |`;
    const markdown = [normalized[0]!, separator, ...normalized.slice(1)].join("\n");
    const parent = this.currentTable();
    if (parent?.currentCell) parent.currentCell.push(markdown);
    else this.markdownParts.push(markdown);
  }

  private flushParagraph(): void {
    if (!this.inParagraph) return;
    this.inParagraph = false;
    const text = this.paragraphRuns.join("").replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, " ").trim();
    const style = this.paragraphStyle;
    this.paragraphStyle = "";
    this.paragraphRuns = [];
    if (!text) return;

    const inTocField = this.fieldStack.includes("toc");
    if (inTocField || /^(TOC\d+|ZA|ZB|ZT|ZU|FP)$/i.test(style)) return;
    if (/^Contents$/i.test(text)) return;

    const table = this.currentTable();
    const headingLevel = table?.currentCell ? undefined : this.styles.levels.get(style);
    if (!this.bodyStarted) {
      if (!headingLevel) return;
      this.bodyStarted = true;
    }
    if (table?.currentCell) {
      table.currentCell.push(text);
      return;
    }

    if (headingLevel) {
      const headingText = normalizeHeadingText(text);
      if (this.scopeActive && headingLevel <= this.scopeLevel) {
        this.scopeActive = false;
        this.scopeDone = true;
      }
      if (!this.scopeActive && !this.scopeDone && headingLevel === 1 && /^1\s+Scope$/i.test(headingText)) {
        this.scopeActive = true;
        this.scopeLevel = headingLevel;
        this.scopeParts.length = 0;
      }
      this.markdownParts.push(`${"#".repeat(Math.min(headingLevel, 6))} ${headingText}`);
      return;
    }

    if (this.scopeActive) this.scopeParts.push(text);
    const listDepth = this.styles.listDepths.get(style);
    if (listDepth) {
      this.markdownParts.push(`${"  ".repeat(Math.max(0, listDepth - 1))}- ${text}`);
    } else {
      this.markdownParts.push(text);
    }
  }

  private handleTag(rawTag: string): void {
    const closing = rawTag.startsWith("/");
    const selfClosing = rawTag.endsWith("/");
    const body = closing ? rawTag.slice(1).trim() : selfClosing ? rawTag.slice(0, -1).trim() : rawTag.trim();
    if (!body) return;
    const spaceIndex = body.search(/\s/);
    const name = spaceIndex === -1 ? body : body.slice(0, spaceIndex);
    const attrs = spaceIndex === -1 ? "" : body.slice(spaceIndex + 1);

    if (closing) {
      if (name === "w:p") {
        this.flushParagraph();
      } else if (name === "w:t" && this.capture === "t") {
        this.paragraphRuns.push(decodeXmlEntities(this.captureBuf));
        this.captureBuf = "";
        this.capture = null;
      } else if (name === "m:t" && this.capture === "mt") {
        this.paragraphRuns.push(decodeXmlEntities(this.captureBuf));
        this.captureBuf = "";
        this.capture = null;
      } else if (name === "w:instrText" && this.capture === "instr") {
        if (/\bTOC\b/i.test(this.captureBuf)) {
          for (let index = this.fieldStack.length - 1; index >= 0; index--) {
            if (this.fieldStack[index] === "unknown") {
              this.fieldStack[index] = "toc";
              break;
            }
          }
        }
        this.captureBuf = "";
        this.capture = null;
      } else if (name === "w:tc") {
        const table = this.currentTable();
        if (table?.currentCell) {
          table.currentRow?.push(table.currentCell.join("<br>"));
          table.currentCell = null;
        }
      } else if (name === "w:tr") {
        const table = this.currentTable();
        if (table?.currentRow) {
          if (table.currentRow.length > 0) table.rows.push(table.currentRow);
          table.currentRow = null;
        }
      } else if (name === "w:tbl") {
        const table = this.tableStack.pop();
        if (table) this.appendTableMarkdown(table);
      }
      return;
    }

    if (name === "w:p") {
      if (!selfClosing) {
        if (this.inParagraph) this.flushParagraph();
        this.inParagraph = true;
        this.paragraphStyle = "";
        this.paragraphRuns = [];
      }
    } else if (name === "w:pStyle") {
      const value = styleAttribute(attrs, "w:val");
      if (value) this.paragraphStyle = value;
    } else if (name === "w:t" && !selfClosing) {
      this.capture = "t";
      this.captureBuf = "";
    } else if (name === "m:t" && !selfClosing) {
      this.capture = "mt";
      this.captureBuf = "";
    } else if (name === "w:instrText" && !selfClosing) {
      this.capture = "instr";
      this.captureBuf = "";
    } else if (name === "w:tab" && this.inParagraph) {
      this.paragraphRuns.push("\t");
    } else if ((name === "w:br" || name === "w:cr") && this.inParagraph) {
      this.paragraphRuns.push("\n");
    } else if (name === "w:fldChar") {
      const type = styleAttribute(attrs, "w:fldCharType");
      if (type === "begin") this.fieldStack.push("unknown");
      else if (type === "end") this.fieldStack.pop();
    } else if (name === "w:tbl") {
      this.tableStack.push({ rows: [], currentRow: null, currentCell: null });
    } else if (name === "w:tr") {
      const table = this.currentTable();
      if (table) {
        table.currentRow = [];
        table.currentCell = null;
      }
    } else if (name === "w:tc") {
      const table = this.currentTable();
      if (table) {
        if (!table.currentRow) table.currentRow = [];
        table.currentCell = [];
      }
    }
  }

  end(): ParsedDocumentXml {
    if (this.inParagraph) this.flushParagraph();
    while (this.tableStack.length > 0) {
      const table = this.tableStack.pop();
      if (table) this.appendTableMarkdown(table);
    }
    return {
      markdown: this.markdownParts.join("\n\n").trim(),
      scope: this.scopeParts.join("\n").trim(),
    };
  }
}

export function parseDocumentXml(xml: string, stylesXml?: string): ParsedDocumentXml {
  const parser = new DocxMarkdownParser(stylesXml);
  parser.write(xml);
  return parser.end();
}

async function inflateEntry(docxBytes: Uint8Array, entry: ZipLocalEntry): Promise<Uint8Array> {
  const end =
    entry.csize > 0 && entry.dataStart + entry.csize <= docxBytes.byteLength
      ? entry.dataStart + entry.csize
      : docxBytes.byteLength;
  const data = docxBytes.subarray(entry.dataStart, end);
  return entry.method === 0 ? data.slice() : await inflateAll(data);
}

async function inflateTextStream(input: Uint8Array, onText: (text: string) => void): Promise<void> {
  const stream = new Response(toArrayBuffer(input)).body!.pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8");
  let received = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      received = true;
      onText(decoder.decode(value, { stream: true }));
    }
    onText(decoder.decode());
  } catch (error) {
    if (!received) throw error;
  }
}

export interface ParsedThreeGppDocx extends ParsedDocumentXml {
  filename: string;
  docxBytes: Uint8Array;
}

/** Extracts the Word file and converts its document.xml into Markdown plus the 1 Scope text. */
export async function parseThreeGppDocxZip(zipBytes: Uint8Array): Promise<ParsedThreeGppDocx> {
  const { filename, docxBytes } = await extractDocxFromZip(zipBytes);
  const stylesEntry = findLocalEntry(docxBytes, "word/styles.xml");
  let stylesXml: string | undefined;
  if (stylesEntry && (stylesEntry.method === 0 || stylesEntry.method === 8)) {
    stylesXml = new TextDecoder().decode(await inflateEntry(docxBytes, stylesEntry));
  }
  const documentEntry = findLocalEntry(docxBytes, "word/document.xml");
  if (!documentEntry) throw new Error("DOCX does not contain word/document.xml");
  if (documentEntry.method !== 0 && documentEntry.method !== 8) {
    throw new Error(`Unsupported DOCX compression method: ${documentEntry.method}`);
  }
  const end =
    documentEntry.csize > 0 && documentEntry.dataStart + documentEntry.csize <= docxBytes.byteLength
      ? documentEntry.dataStart + documentEntry.csize
      : docxBytes.byteLength;
  const compressed = docxBytes.subarray(documentEntry.dataStart, end);
  const parser = new DocxMarkdownParser(stylesXml);
  if (documentEntry.method === 0) {
    parser.write(new TextDecoder().decode(compressed));
  } else {
    await inflateTextStream(compressed, (text) => parser.write(text));
  }
  const parsed = parser.end();
  if (!parsed.markdown) throw new Error("DOCX conversion produced no Markdown");
  return { filename, docxBytes, ...parsed };
}
