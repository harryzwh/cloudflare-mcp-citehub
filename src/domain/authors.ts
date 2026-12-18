import type { Author } from "./types";

function stripNameBraces(input: string): string {
  return input.replace(/[{}]/g, "").replace(/\s+/g, " ").trim();
}

/** Splits "A and B" on top-level "and" separators, ignoring braces. */
function splitAuthorList(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  const text = input.trim();
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "{") depth++;
    else if (ch === "}") depth = Math.max(0, depth - 1);
    if (depth === 0 && /\s/.test(ch)) {
      const match = /^\s+and\s+/i.exec(text.slice(i));
      if (match) {
        parts.push(text.slice(start, i));
        i += match[0].length - 1;
        start = i + 1;
      }
    }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

function splitTopLevelCommas(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (ch === "{") depth++;
    else if (ch === "}") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      parts.push(input.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(input.slice(start));
  return parts.map((part) => part.trim());
}

function parseSingleAuthor(raw: string): Author | undefined {
  const name = raw.trim();
  if (!name || /^others$/i.test(name)) return undefined;

  // A fully braced name is a corporate/institutional author.
  if (name.startsWith("{") && name.endsWith("}")) {
    let depth = 0;
    let wrapsWhole = true;
    for (let i = 0; i < name.length; i++) {
      const ch = name[i]!;
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
      if (depth === 0 && i < name.length - 1) {
        wrapsWhole = false;
        break;
      }
    }
    if (wrapsWhole) return { family: stripNameBraces(name.slice(1, -1)), corporate: true };
  }

  const commaParts = splitTopLevelCommas(name);
  if (commaParts.length >= 2) {
    const family = stripNameBraces(commaParts[0]!);
    const given = stripNameBraces(commaParts.length >= 3 ? commaParts[2]! : commaParts[1]!);
    return { family, ...(given ? { given } : {}) };
  }

  const words = stripNameBraces(name).split(/\s+/).filter(Boolean);
  if (words.length === 0) return undefined;
  if (words.length === 1) return { family: words[0]! };
  const family = words[words.length - 1]!;
  const given = words.slice(0, -1).join(" ");
  return { family, ...(given ? { given } : {}) };
}

export function parseBibtexAuthors(input: string): Author[] {
  return splitAuthorList(input)
    .map(parseSingleAuthor)
    .filter((author): author is Author => author !== undefined);
}

/** Formats all authors as "Last, First and Last, First" (never "et al."). */
export function formatAuthors(authors: Author[]): string {
  return authors
    .filter((author) => author.family.trim().length > 0)
    .map((author) => {
      if (author.corporate) return `{${author.family.trim()}}`;
      return author.given?.trim() ? `${author.family.trim()}, ${author.given.trim()}` : author.family.trim();
    })
    .join(" and ");
}

/** Splits a display name such as "Ashish Vaswani" into given and family parts. */
export function splitDisplayName(raw: string): Author {
  const name = raw.replace(/\s+/g, " ").trim();
  if (!name) return { family: "" };
  const comma = name.indexOf(",");
  if (comma > 0) {
    const family = name.slice(0, comma).trim();
    const given = name.slice(comma + 1).trim();
    return { family, ...(given ? { given } : {}) };
  }
  const words = name.split(" ").filter(Boolean);
  if (words.length === 1) return { family: words[0]! };
  return { family: words[words.length - 1]!, given: words.slice(0, -1).join(" ") };
}
