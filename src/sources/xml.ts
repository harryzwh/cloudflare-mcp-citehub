import { XMLParser } from "fast-xml-parser";

export const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: true,
  processEntities: true,
});

export function toArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/** Extracts concatenated text from a fast-xml-parser node, including mixed content. */
export function xmlText(node: unknown): string {
  if (node === undefined || node === null) return "";
  if (typeof node === "string") return node;
  if (typeof node === "number" || typeof node === "boolean") return String(node);
  if (Array.isArray(node)) return node.map(xmlText).join(" ");
  if (typeof node === "object") {
    const record = node as Record<string, unknown>;
    const parts: string[] = [];
    for (const [key, value] of Object.entries(record)) {
      if (key.startsWith("@_")) continue;
      if (key === "#text") parts.push(xmlText(value));
      else parts.push(xmlText(value));
    }
    return parts.join(" ");
  }
  return "";
}

export function collapseWhitespace(input: string): string {
  return input.replace(/\s+/g, " ").trim();
}
