import type { Author } from "./types";

/**
 * Braces title tokens whose casing is "irregular" — anything carrying an
 * uppercase letter that is not a plain Capitalized word (`Xxxx`): MIMO, 6G,
 * IoT, mmWave, GHz, QEdgeChainDB. BibTeX styles lowercase unbraced title
 * words, which would destroy these. Tokens already inside braces are left
 * untouched, so the function is idempotent.
 */
export function protectAcronyms(title: string): string {
  const chunks = title.match(/[A-Za-z0-9]+|[^A-Za-z0-9]+/g) ?? [];

  let depth = 0;
  let out = "";
  for (const chunk of chunks) {
    if (/^[A-Za-z0-9]+$/.test(chunk)) {
      if (depth === 0 && /[A-Z]/.test(chunk) && !/^[A-Z][a-z]*$/.test(chunk)) {
        out += `{${chunk}}`;
        continue;
      }
      out += chunk;
      continue;
    }
    for (const ch of chunk) {
      if (ch === "{") depth++;
      else if (ch === "}") depth = Math.max(0, depth - 1);
    }
    out += chunk;
  }
  return out;
}

/** Escapes LaTeX special characters in text fields without double-escaping. */
export function escapeLatexText(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (ch === "\\") {
      out += ch;
      if (i + 1 < input.length) {
        i++;
        out += input[i];
      }
      continue;
    }
    if (ch === "&" || ch === "%" || ch === "#" || ch === "_") {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  return out;
}

const HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** Converts HTML fragments with inline math to plain text without external dependencies. */
export function stripHtmlAndLatex(input: string): string {
  let text = input
    .replace(/<math[\s\S]*?<\/math>/gi, (block) => block.replace(/<[^>]+>/g, " "))
    .replace(/<[^>]*>/g, " ")
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity: string) => {
      if (entity.startsWith("#x") || entity.startsWith("#X")) {
        const code = Number.parseInt(entity.slice(2), 16);
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
      if (entity.startsWith("#")) {
        const code = Number.parseInt(entity.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
      return HTML_ENTITIES[entity.toLowerCase()] ?? match;
    });
  text = text
    .replace(/\\[a-zA-Z]+\*?(?:\[[^\]]*\])?/g, " ")
    .replace(/\\([&%#_$~{}])/g, "$1")
    .replace(/\\\\/g, " ");
  return text;
}

export function foldDiacritics(input: string): string {
  return input.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Normalizes a title for matching: drops markup, punctuation, case, and diacritics. */
export function normalizeTitleForMatch(input: string): string {
  return foldDiacritics(stripHtmlAndLatex(input))
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function tokenizeTitle(input: string): string[] {
  const normalized = normalizeTitleForMatch(input);
  return normalized ? normalized.split(" ") : [];
}

function tokenEditDistance(a: string[], b: string[]): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const prev = new Array<number>(cols);
  const curr = new Array<number>(cols);
  for (let j = 0; j < cols; j++) prev[j] = j;
  for (let i = 1; i < rows; i++) {
    curr[0] = i;
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
    }
    for (let j = 0; j < cols; j++) prev[j] = curr[j]!;
  }
  return prev[cols - 1]!;
}

/** Token-sequence similarity: 1 - tokenEditDistance / max(token counts). */
export function tokenSimilarity(aTitle: string, bTitle: string): number {
  const a = tokenizeTitle(aTitle);
  const b = tokenizeTitle(bTitle);
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0 || b.length === 0) return 0;
  const distance = tokenEditDistance(a, b);
  return 1 - distance / Math.max(a.length, b.length);
}

/** Folds an author name for matching while keeping non-Latin letters. */
export function normalizeNameToken(input: string): string {
  return foldDiacritics(input).replace(/[^\p{L}\p{N}]+/gu, "");
}

export interface NormalizedAuthorName {
  family: string;
  initial: string;
}

export function normalizeAuthorName(author: Pick<Author, "family" | "given">): NormalizedAuthorName {
  const family = normalizeNameToken(author.family ?? "");
  const given = normalizeNameToken(author.given ?? "");
  return { family, initial: given ? given[0]! : "" };
}

/** First authors match when normalized family names agree and given initials are compatible. */
export function firstAuthorMatches(inputAuthors: Author[], sourceAuthors: Author[]): boolean {
  const input = inputAuthors[0];
  const source = sourceAuthors[0];
  if (!input || !source) return false;
  const a = normalizeAuthorName(input);
  const b = normalizeAuthorName(source);
  if (!a.family || !b.family || a.family !== b.family) return false;
  if (a.initial && b.initial) return a.initial === b.initial;
  return true;
}
