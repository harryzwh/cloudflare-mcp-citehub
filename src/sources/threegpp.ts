import {
  formatThreeGppVersion,
  normalizeThreeGppSpecNumber,
  parseThreeGppSpecReference,
  parseThreeGppVersion,
  parseThreeGppZipFilename,
  pickLatestThreeGppVersion,
  threeGppArchiveDirectoryUrl,
  threeGppArchiveZipUrl,
  threeGppDynaReportUrl,
  type ThreeGppType,
} from "../domain/threegpp";
import type { PaperMetadata } from "../domain/types";
import type { CiteHubEnv } from "../env";
import { extractCoverFromZipPrefix } from "./docx";
import { requestText } from "./http";
import type { ThreeGppLookupQuery } from "./types";

const METADATA_PREFIX_BYTES = 128 * 1024;
const METADATA_TIMEOUT_MS = 10_000;

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/<[^>]+>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (match, entity: string) => {
      const lower = entity.toLowerCase();
      if (lower === "amp") return "&";
      if (lower === "lt") return "<";
      if (lower === "gt") return ">";
      if (lower === "quot") return '"';
      if (lower === "apos") return "'";
      if (lower === "nbsp") return " ";
      if (lower.startsWith("#x")) {
        const code = Number.parseInt(lower.slice(2), 16);
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
      if (lower.startsWith("#")) {
        const code = Number.parseInt(lower.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
      return match;
    })
    .replace(/\s+/g, " ")
    .trim();
}

export interface ThreeGppArchiveVersion {
  number: string;
  version: string;
  filename: string;
  url: string;
  uploadDate?: string;
}

/** Parses an Apache-style 3GPP archive directory listing into available specification versions. */
export function parseThreeGppArchiveListing(html: string): ThreeGppArchiveVersion[] {
  const rows: ThreeGppArchiveVersion[] = [];
  const pattern =
    /<a[^>]+href="([^"]+\/([^"/]+\.zip))"[^>]*>[\s\S]*?<\/a>[\s\S]*?<td[^>]*>([^<]*)<\/td>\s*<td[^>]*>([^<]*)<\/td>/gi;
  for (const match of html.matchAll(pattern)) {
    const filename = match[2]!;
    const parsed = parseThreeGppZipFilename(filename);
    if (!parsed) continue;
    const rawUrl = match[1]!;
    const url = rawUrl.startsWith("http")
      ? rawUrl
      : rawUrl.startsWith("/")
        ? `https://www.3gpp.org${rawUrl}`
        : rawUrl;
    const dateMatch = /(\d{4})\/(\d{1,2})\/(\d{1,2})/.exec(match[3] ?? "");
    const uploadDate = dateMatch
      ? `${dateMatch[1]}-${dateMatch[2]!.padStart(2, "0")}-${dateMatch[3]!.padStart(2, "0")}`
      : undefined;
    rows.push({
      number: parsed.number,
      version: parsed.version,
      filename,
      url,
      ...(uploadDate ? { uploadDate } : {}),
    });
  }
  const byVersion = new Map<string, ThreeGppArchiveVersion>();
  for (const row of rows) {
    if (!byVersion.has(row.version)) byVersion.set(row.version, row);
  }
  return Array.from(byVersion.values());
}

export interface ThreeGppDynaReportSummary {
  title: string;
  type: ThreeGppType;
}

/** Extracts the short official title and TS/TR type from a 3GPP DynaReport HTML page. */
export function parseThreeGppDynaReport(html: string): ThreeGppDynaReportSummary | undefined {
  const titleMatch = /<span[^>]*id="titleVal"[^>]*>([\s\S]*?)<\/span>/i.exec(html);
  const typeMatch = /<span[^>]*id="typeVal"[^>]*>([\s\S]*?)<\/span>/i.exec(html);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1]!) : "";
  const typeText = typeMatch ? decodeHtmlEntities(typeMatch[1]!) : "";
  const type: ThreeGppType | undefined = /\(TR\)|\bTechnical report\b/i.test(typeText)
    ? "TR"
    : /\(TS\)|\bTechnical specification\b/i.test(typeText)
      ? "TS"
      : undefined;
  if (!title || !type) return undefined;
  return { title, type };
}

async function fetchPartialBytes(
  url: string,
  maxBytes: number,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<{ status: number; bytes?: Uint8Array }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      headers: {
        Range: `bytes=0-${maxBytes - 1}`,
        Accept: "*/*",
        "User-Agent": "CiteHub/0.1",
      },
      redirect: "follow",
      signal: controller.signal,
    });
    if (response.status === 404) {
      await response.body?.cancel().catch(() => undefined);
      return { status: 404 };
    }
    if (!response.ok && response.status !== 206) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`3GPP request failed with HTTP ${response.status}: ${url}`);
    }
    if (!response.body) {
      const bytes = new Uint8Array(await response.arrayBuffer());
      return { status: response.status, bytes: bytes.subarray(0, maxBytes) };
    }
    const reader = response.body.getReader();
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
    } catch (error) {
      if (controller.signal.aborted) throw new Error(`3GPP request timed out: ${url}`);
      throw error;
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { status: response.status, bytes };
  } catch (error) {
    if (controller.signal.aborted) throw new Error(`3GPP request timed out: ${url}`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function uploadYearMonth(date: string | undefined): { year: number; month: number } | undefined {
  if (!date) return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return undefined;
  return { year: Number(match[1]), month: Number(match[2]) };
}

function buildThreeGppMetadata(input: {
  type: ThreeGppType;
  number: string;
  version: string;
  title: string;
  year: number;
  month: number;
  release: number;
  url: string;
  alternativeTitles?: string[];
}): PaperMetadata {
  const { type, number, version, title, year, month, release, url } = input;
  return {
    title,
    authors: [{ family: "3GPP", corporate: true }],
    year,
    month,
    entryType: "techreport",
    institution: "3rd Generation Partnership Project",
    number: `${type} ${number} V${version}`,
    url,
    threeGpp: { type, number, version, release },
    source: "3gpp",
    isPreprint: false,
    ...(input.alternativeTitles && input.alternativeTitles.length > 0
      ? { alternativeTitles: input.alternativeTitles }
      : {}),
  };
}

export interface ThreeGppLookupOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** Resolves one exact 3GPP specification version, or the latest version when version is omitted. */
export async function lookupThreeGpp(
  query: ThreeGppLookupQuery,
  _env: CiteHubEnv,
  options: ThreeGppLookupOptions = {},
): Promise<PaperMetadata[]> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? METADATA_TIMEOUT_MS;
  const parsedNumber = parseThreeGppSpecReference(query.specNumber)?.number ?? query.specNumber;
  const number = normalizeThreeGppSpecNumber(parsedNumber);
  if (!/^\d{2}\.\d{3}(?:-\d{1,2}(?:-\d{1,2})?)?$/.test(number)) return [];

  const requested = query.version ? parseThreeGppVersion(query.version) : undefined;
  if (query.version && !requested) return [];

  const requestOptions = { timeoutMs, retries: 1, retryDelayMs: 500, fetchImpl };

  let listing: ThreeGppArchiveVersion[] | undefined;
  let version = requested ? formatThreeGppVersion(requested) : undefined;
  if (!version) {
    const html = await requestText(
      threeGppArchiveDirectoryUrl(number),
      { headers: { Accept: "text/html", "User-Agent": "CiteHub/0.1" } },
      requestOptions,
    );
    listing = parseThreeGppArchiveListing(html).filter((item) => item.number === number);
    version = pickLatestThreeGppVersion(listing);
    if (!version) return [];
  }

  const zipUrl = threeGppArchiveZipUrl(number, version);
  let partial: { status: number; bytes?: Uint8Array };
  try {
    partial = await fetchPartialBytes(zipUrl, METADATA_PREFIX_BYTES, fetchImpl, timeoutMs);
  } catch (error) {
    if (error instanceof Error && /timed out/i.test(error.message)) throw error;
    // A failed cover request still falls back to metadata from DynaReport/archive listing.
    partial = { status: 200 };
  }
  if (partial.status === 404) return [];
  const cover = partial.bytes ? await extractCoverFromZipPrefix(partial.bytes) : undefined;
  const coverMatches = cover && cover.number === number && cover.version === version;
  if (coverMatches) {
    return [
      buildThreeGppMetadata({
        type: cover.type,
        number: cover.number,
        version: cover.version,
        title: cover.title,
        year: cover.year,
        month: cover.month,
        release: cover.release,
        url: zipUrl,
      }),
    ];
  }

  // Cover parsing failed; fall back to the slower DynaReport page plus archive upload date.
  const dyna = await requestText(
    threeGppDynaReportUrl(number),
    { headers: { Accept: "text/html", "User-Agent": "CiteHub/0.1" } },
    requestOptions,
  )
    .then(parseThreeGppDynaReport)
    .catch(() => undefined);
  if (!dyna) return [];
  if (!listing) {
    try {
      const html = await requestText(
        threeGppArchiveDirectoryUrl(number),
        { headers: { Accept: "text/html", "User-Agent": "CiteHub/0.1" } },
        requestOptions,
      );
      listing = parseThreeGppArchiveListing(html).filter((item) => item.number === number);
    } catch {
      listing = [];
    }
  }
  const matching = listing.find((item) => item.version === version);
  const yearMonth = uploadYearMonth(matching?.uploadDate);
  if (!yearMonth) return [];
  const parsedVersion = parseThreeGppVersion(version);
  const release = parsedVersion?.major ?? 0;
  const type = dyna.type ?? query.type ?? "TS";
  const title = `${dyna.title}${release ? ` (Release ${release})` : ""}`;
  return [
    buildThreeGppMetadata({
      type,
      number,
      version: version!,
      title,
      year: yearMonth.year,
      month: yearMonth.month,
      release,
      url: zipUrl,
    }),
  ];
}
