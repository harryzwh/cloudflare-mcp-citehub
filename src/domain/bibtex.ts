import { formatAuthors } from "./authors";
import { escapeLatexText, protectAcronyms } from "./text";
import { threeGppDynaReportUrl } from "./threegpp";
import type { PaperMetadata, ParsedBibEntry } from "./types";

/** Normalizes page ranges to BibTeX's double hyphen. */
export function normalizePages(input: string): string {
  return input
    .trim()
    .replace(/\s*[–—−]\s*/g, "--")
    .replace(/\s*-\s*/g, "--")
    .replace(/-{3,}/g, "--");
}

type FieldPair = [name: string, value: string, braced?: boolean];

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function textField(name: string, value: string | undefined): FieldPair | undefined {
  const trimmed = value?.trim();
  return trimmed ? [name, escapeLatexText(trimmed)] : undefined;
}

function rawField(name: string, value: string | undefined): FieldPair | undefined {
  const trimmed = value?.trim();
  return trimmed ? [name, trimmed] : undefined;
}

/** Builds a single BibTeX string from canonical metadata and a final citation key. */
export function buildBibtex(record: PaperMetadata, citationKey: string): string {
  const entryType = record.entryType || "misc";
  const fields: Array<FieldPair | undefined> = [];

  const author = formatAuthors(record.authors);
  if (author) fields.push(["author", escapeLatexText(author)]);

  if (record.title.trim()) {
    fields.push(["title", protectAcronyms(escapeLatexText(record.title.trim()))]);
  }

  if (entryType === "article") {
    fields.push(textField("journal", record.journal ?? record.booktitle));
  } else if (entryType === "inproceedings" || entryType === "incollection") {
    fields.push(textField("booktitle", record.booktitle ?? record.journal));
  }

  if (record.year) fields.push(["year", String(record.year)]);
  if (record.month && record.month >= 1 && record.month <= 12) {
    fields.push(["month", MONTHS[record.month - 1]!, false]);
  }

  const isArticle = entryType === "article";
  const isProceedings = entryType === "inproceedings" || entryType === "incollection";
  const isBook = entryType === "book";
  const isThesis = entryType === "phdthesis" || entryType === "mastersthesis";
  const isReport = entryType === "techreport";
  const isMisc = entryType === "misc";

  if (isArticle) {
    fields.push(textField("volume", record.volume));
    fields.push(textField("number", record.number));
  }
  if (isArticle || isProceedings) {
    if (record.pages?.trim()) fields.push(["pages", normalizePages(record.pages)]);
  }
  if (isArticle || isProceedings || isBook) fields.push(textField("publisher", record.publisher));
  if (isArticle || isProceedings) fields.push(textField("address", record.address));
  if (isBook) {
    fields.push(textField("edition", record.edition));
    fields.push(textField("series", record.series));
  }
  if (isThesis) fields.push(textField("school", record.school ?? record.publisher));
  if (isReport) {
    fields.push(textField("institution", record.institution ?? record.publisher ?? record.school));
    if (record.threeGpp) {
      fields.push(rawField("type", record.threeGpp.type));
      fields.push(rawField("number", record.threeGpp.number));
      fields.push(rawField("revision", record.threeGpp.version));
    } else {
      fields.push(textField("number", record.number));
    }
  }

  if (isMisc) {
    fields.push(rawField("eprint", record.arxivId));
    if (record.arxivId) fields.push(["archivePrefix", "arXiv"]);
    fields.push(rawField("primaryClass", record.primaryClass));
  }
  fields.push(rawField("doi", record.doi));
  if (isBook || entryType === "incollection") fields.push(rawField("isbn", record.isbn));
  if (isArticle) fields.push(rawField("issn", record.issn));

  let url = record.url?.trim();
  if (!url && record.threeGpp) url = threeGppDynaReportUrl(record.threeGpp.number);
  if (!url && record.doi) url = `https://doi.org/${record.doi}`;
  if (!url && record.arxivId) url = `https://arxiv.org/abs/${record.arxivId}`;
  fields.push(rawField("url", url));

  const lines = fields
    .filter((field): field is FieldPair => field !== undefined)
    .map(([name, value, braced]) => `  ${name} = ${braced === false ? value : `{${value}}`}`);
  return `@${entryType}{${citationKey},\n${lines.join(",\n")}\n}`;
}

class BibtexSyntaxError extends Error {
  constructor(message: string) {
    super(`Invalid BibTeX: ${message}`);
    this.name = "BibtexSyntaxError";
  }
}

function parseBracedValue(text: string, start: number): { value: string; next: number } {
  // start points at the opening brace.
  let depth = 0;
  let out = "";
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\\") {
      out += ch;
      if (i + 1 < text.length) {
        i++;
        out += text[i];
      }
      continue;
    }
    if (ch === "{") {
      depth++;
      if (depth === 1) continue;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) return { value: out, next: i + 1 };
    }
    out += ch;
  }
  throw new BibtexSyntaxError("unclosed brace in value");
}

function parseQuotedValue(text: string, start: number): { value: string; next: number } {
  // start points at the opening quote.
  let depth = 0;
  let out = "";
  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\\") {
      out += ch;
      if (i + 1 < text.length) {
        i++;
        out += text[i];
      }
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") depth = Math.max(0, depth - 1);
    else if (ch === '"' && depth === 0) return { value: out, next: i + 1 };
    out += ch;
  }
  throw new BibtexSyntaxError("unclosed quote in value");
}

function skipBalancedEntry(text: string, openIndex: number, open: string, close: string): number {
  let depth = 0;
  for (let i = openIndex; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  throw new BibtexSyntaxError("unclosed entry block");
}

function parseValue(text: string, start: number, close: string): { value: string; next: number } {
  let i = start;
  while (i < text.length && /\s/.test(text[i]!)) i++;
  if (i >= text.length) throw new BibtexSyntaxError("missing field value");
  let value = "";

  for (;;) {
    const ch = text[i];
    if (ch === "{") {
      const parsed = parseBracedValue(text, i);
      value += parsed.value;
      i = parsed.next;
    } else if (ch === '"') {
      const parsed = parseQuotedValue(text, i);
      value += parsed.value;
      i = parsed.next;
    } else {
      let token = "";
      while (i < text.length) {
        const c = text[i]!;
        if (c === "," || c === close || c === "#" || /\s/.test(c)) break;
        token += c;
        i++;
      }
      if (!token) throw new BibtexSyntaxError("missing field value");
      value += token;
    }
    while (i < text.length && /\s/.test(text[i]!)) i++;
    if (text[i] === "#") {
      i++;
      while (i < text.length && /\s/.test(text[i]!)) i++;
      continue;
    }
    break;
  }
  return { value, next: i };
}

/** Parses one or more BibTeX entries; ignores @comment, @preamble, and @string blocks. */
export function parseBibtexEntries(input: string): ParsedBibEntry[] {
  const entries: ParsedBibEntry[] = [];
  let pos = 0;

  while (pos < input.length) {
    const at = input.indexOf("@", pos);
    if (at === -1) break;
    let i = at + 1;
    while (i < input.length && /\s/.test(input[i]!)) i++;
    const typeStart = i;
    while (i < input.length && /[a-zA-Z]/.test(input[i]!)) i++;
    const entryType = input.slice(typeStart, i).toLowerCase();
    if (!entryType) {
      pos = at + 1;
      continue;
    }
    while (i < input.length && /\s/.test(input[i]!)) i++;
    const open = input[i];
    if (open !== "{" && open !== "(") {
      throw new BibtexSyntaxError("expected '{' or '(' after entry type");
    }
    const close = open === "{" ? "}" : ")";
    if (entryType === "comment" || entryType === "preamble" || entryType === "string") {
      pos = skipBalancedEntry(input, i, open, close);
      continue;
    }

    i++;
    while (i < input.length && /\s/.test(input[i]!)) i++;
    const keyStart = i;
    while (i < input.length && input[i] !== "," && !/\s/.test(input[i]!)) i++;
    const citationKey = input.slice(keyStart, i).trim();
    if (!citationKey) throw new BibtexSyntaxError("entry is missing a citation key");
    while (i < input.length && /\s/.test(input[i]!)) i++;
    if (input[i] !== ",") throw new BibtexSyntaxError("expected ',' after citation key");
    i++;

    const fields: Record<string, string> = {};
    for (;;) {
      while (i < input.length && (/\s/.test(input[i]!) || input[i] === ",")) i++;
      if (i >= input.length) throw new BibtexSyntaxError("unclosed entry");
      if (input[i] === close) {
        i++;
        break;
      }
      const nameStart = i;
      while (i < input.length && /[a-zA-Z0-9_-]/.test(input[i]!)) i++;
      const fieldName = input.slice(nameStart, i).toLowerCase();
      if (!fieldName) throw new BibtexSyntaxError("expected a field name");
      while (i < input.length && /\s/.test(input[i]!)) i++;
      if (input[i] !== "=") throw new BibtexSyntaxError(`expected '=' after field ${fieldName}`);
      i++;
      const parsed = parseValue(input, i, close);
      fields[fieldName] = parsed.value.trim();
      i = parsed.next;
      while (i < input.length && /\s/.test(input[i]!)) i++;
      if (i < input.length && input[i] !== "," && input[i] !== close) {
        throw new BibtexSyntaxError(`unexpected character after field ${fieldName}`);
      }
    }

    entries.push({ entryType, citationKey, fields });
    pos = i;
  }

  if (entries.length === 0) throw new BibtexSyntaxError("no entries found");
  return entries;
}

export function parseBibtex(input: string): ParsedBibEntry[] {
  return parseBibtexEntries(input);
}
