import { XMLParser } from "fast-xml-parser";

export type OrderedNode = Record<string, unknown>;

const orderedParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: true,
  processEntities: true,
  preserveOrder: true,
});

export function parseOrderedXml(xml: string): OrderedNode[] {
  return orderedParser.parse(xml) as OrderedNode[];
}

export function tagOf(node: OrderedNode): string | undefined {
  for (const key of Object.keys(node)) {
    if (key !== ":@") return key;
  }
  return undefined;
}

export function childrenOf(node: OrderedNode): OrderedNode[] {
  const tag = tagOf(node);
  if (!tag) return [];
  const value = node[tag];
  return Array.isArray(value) ? (value as OrderedNode[]) : [];
}

export function attributesOf(node: OrderedNode): Record<string, string> {
  const attrs = node[":@"];
  if (!attrs || typeof attrs !== "object") return {};
  return attrs as Record<string, string>;
}

export function childElements(nodes: OrderedNode[], tag: string): OrderedNode[] {
  return nodes.filter((node) => tagOf(node) === tag);
}

export function firstChild(nodes: OrderedNode[], tag: string): OrderedNode | undefined {
  return nodes.find((node) => tagOf(node) === tag);
}

/** Recursively collects all descendant elements with the given tag, in document order. */
export function descendants(nodes: OrderedNode[], tag: string): OrderedNode[] {
  const result: OrderedNode[] = [];
  const visit = (items: OrderedNode[]) => {
    for (const item of items) {
      if (tagOf(item) === tag) result.push(item);
      else if (tagOf(item) !== "#text") visit(childrenOf(item));
    }
  };
  visit(nodes);
  return result;
}

function joinTextParts(parts: string[]): string {
  let out = "";
  for (const raw of parts) {
    const part = raw.replace(/\s+/g, " ").trim();
    if (!part) continue;
    if (!out) out = part;
    else if (/^[.,;:!?)\]}%]/.test(part)) out += part;
    else out += ` ${part}`;
  }
  return out;
}

/** Extracts mixed text content in document order, preserving inline markup text. */
export function orderedText(node: OrderedNode | undefined): string {
  if (!node) return "";
  const tag = tagOf(node);
  if (!tag) return "";
  if (tag === "#text") {
    const value = node["#text"];
    return typeof value === "string" || typeof value === "number" ? String(value) : "";
  }
  const parts: string[] = [];
  for (const child of childrenOf(node)) {
    if (tagOf(child) === "#text") {
      const value = child["#text"];
      parts.push(typeof value === "string" || typeof value === "number" ? String(value) : "");
    } else {
      parts.push(orderedText(child));
    }
  }
  return joinTextParts(parts);
}
