import { parseHTML } from "linkedom";

/** Extracts the PDF URL from the `<div class="pdf">` block on a sci-net page. */
export function extractScinetPdfUrl(html: string, baseUrl = "https://sci-net.xyz/"): string | undefined {
  const { document } = parseHTML(html);
  const node = document.querySelector(
    "div.pdf iframe[src], div.pdf embed[src], div.pdf a[href], div.pdf object[data]",
  );
  if (!node) return undefined;
  const raw = node.getAttribute("src") ?? node.getAttribute("href") ?? node.getAttribute("data");
  if (!raw?.trim()) return undefined;
  try {
    const url = new URL(raw.trim(), baseUrl);
    url.hash = "";
    return url.toString();
  } catch {
    return undefined;
  }
}

export const SCINET_BASE = "https://sci-net.xyz";
