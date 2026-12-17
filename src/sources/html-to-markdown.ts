import { parseHTML } from "linkedom";
import TurndownService from "turndown";

const REMOVE_SELECTORS = [
  "script",
  "style",
  "noscript",
  "nav",
  "header",
  "footer",
  "aside",
  "form",
  "iframe",
  "svg",
  "button",
  ".ltx_page_navbar",
  ".ltx_page_footer",
  ".ltx_page_header",
];

interface DomNode {
  textContent?: string | null;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  remove(): void;
}

interface DomRoot extends DomNode {
  querySelector(selector: string): DomNode | null;
  querySelectorAll(selector: string): Iterable<DomNode>;
}

function createTurndown(): TurndownService {
  const service = new TurndownService({
    headingStyle: "atx",
    hr: "---",
    bulletListMarker: "-",
    codeBlockStyle: "fenced",
    emDelimiter: "*",
    strongDelimiter: "**",
    linkStyle: "inlined",
  });

  service.addRule("math", {
    filter: (node) => node.nodeName === "MATH",
    replacement: (_content, node) => {
      const element = node as unknown as { getAttribute(name: string): string | null; textContent?: string | null };
      const alt = element.getAttribute("alttext")?.trim();
      if (!alt) return element.textContent ?? "";
      const display = element.getAttribute("display");
      return display === "block" ? `\n\n$$${alt}$$\n\n` : `$${alt}$`;
    },
  });

  return service;
}

/** Converts article HTML content into Markdown, stripping navigation and scripts. */
export function htmlToMarkdown(html: string, baseUrl?: string): string {
  const { document } = parseHTML(html);
  const doc = document as unknown as {
    querySelector(selector: string): DomRoot | null;
    body: DomRoot | null;
  };
  let root = doc.querySelector("article");
  if (!root || !root.textContent?.trim()) root = doc.querySelector("main");
  if (!root || !root.textContent?.trim()) root = doc.body;
  if (!root) return "";

  for (const selector of REMOVE_SELECTORS) {
    for (const node of Array.from(root.querySelectorAll(selector))) node.remove();
  }

  if (baseUrl) {
    for (const anchor of Array.from(root.querySelectorAll("a[href]"))) {
      const href = anchor.getAttribute("href");
      if (!href) continue;
      try {
        anchor.setAttribute("href", new URL(href, baseUrl).toString());
      } catch {
        // Keep unparseable links as-is.
      }
    }
    for (const image of Array.from(root.querySelectorAll("img[src]"))) {
      const src = image.getAttribute("src");
      if (!src) continue;
      try {
        image.setAttribute("src", new URL(src, baseUrl).toString());
      } catch {
        // Keep unparseable image sources as-is.
      }
    }
  }

  const service = createTurndown();
  const markdown = service.turndown(root as never);
  return markdown
    .replace(/^(\s*)[-*+]\s{2,}/gm, "$1- ")
    .replace(/^(\s*)\d+\.\s{2,}/gm, (match) => match.replace(/\s{2,}$/, " "))
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}
