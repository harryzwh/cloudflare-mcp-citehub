import { stripHtmlAndLatex } from "./text";
import type { Author } from "./types";

const STOP_WORDS = new Set([
  "a", "an", "the", "and", "or", "but", "if", "then", "else", "of", "in", "on", "at", "to", "for",
  "from", "by", "with", "without", "via", "as", "is", "are", "was", "were", "be", "been", "being",
  "am", "do", "does", "did", "this", "that", "these", "those", "it", "its", "their", "his", "her",
  "our", "your", "my", "we", "you", "they", "he", "she", "i", "not", "no", "nor", "so", "than", "too",
  "very", "can", "will", "just", "into", "over", "under", "about", "after", "before", "between",
  "during", "through", "up", "down", "out", "off", "again", "further", "once", "here", "there",
  "when", "where", "why", "how", "all", "any", "both", "each", "few", "more", "most", "other", "some",
  "such", "only", "own", "same", "should", "now",
]);

function asciiToken(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

export interface CitationKeyInput {
  authors: Author[];
  year?: number;
  title: string;
}

/** Generates a citation key: family name + year + first two title content words. */
export function generateCitationKey(input: CitationKeyInput): string {
  const family = asciiToken(input.authors[0]?.family ?? "") || "anon";
  const year = input.year && input.year >= 1000 && input.year <= 9999 ? String(input.year) : "nd";
  const titleText = input.title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();
  const stripped = stripHtmlAndLatex(titleText).toLowerCase();
  const words = (stripped.match(/[a-z0-9]+/g) ?? []).filter((word) => !STOP_WORDS.has(word));
  const selected = words.slice(0, 2);
  const suffix = selected.length > 0 ? selected.join("") : "paper";
  return `${family}${year}${suffix}`;
}

function suffixForIndex(index: number): string {
  let n = index;
  let suffix = "";
  do {
    suffix = String.fromCharCode(97 + (n % 26)) + suffix;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return suffix;
}

/** Returns base when free, otherwise base+"a", base+"b", ... until free. */
export function nextAvailableCitationKey(base: string, isTaken: (key: string) => boolean): string {
  if (!isTaken(base)) return base;
  for (let i = 0; ; i++) {
    const candidate = `${base}${suffixForIndex(i)}`;
    if (!isTaken(candidate)) return candidate;
  }
}
