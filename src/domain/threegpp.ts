export type ThreeGppType = "TS" | "TR";

export interface ThreeGppVersion {
  major: number;
  technical: number;
  editorial: number;
}

export interface ThreeGppSpecInfo {
  type: ThreeGppType;
  number: string;
  version: string;
  release: number;
}

export interface ParsedThreeGppRef {
  type?: ThreeGppType;
  number: string;
  version?: string;
  release?: number;
}

export interface ThreeGppCoverMetadata {
  type: ThreeGppType;
  number: string;
  version: string;
  year: number;
  month: number;
  title: string;
  release: number;
}

const SPEC_NUMBER_PATTERN = "\\d{2}\\.\\d{3}(?:-\\d{1,2}(?:-\\d{1,2})?)?";
const VERSION_PATTERN = "\\d{1,2}\\.\\d{1,2}\\.\\d{1,2}";
const BASE36_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

function normalizePart(part: string): string {
  return part.trim();
}

export function normalizeThreeGppSpecNumber(input: string): string {
  return input.replace(/\s+/g, "").trim();
}

export function parseThreeGppVersion(input: string): ThreeGppVersion | undefined {
  const match = /^[Vv]?\s*(\d{1,2})\.(\d{1,2})\.(\d{1,2})$/.exec(input.trim());
  if (!match) return undefined;
  return {
    major: Number(match[1]),
    technical: Number(match[2]),
    editorial: Number(match[3]),
  };
}

export function formatThreeGppVersion(version: ThreeGppVersion | string): string {
  if (typeof version === "string") {
    const parsed = parseThreeGppVersion(version);
    if (!parsed) throw new Error(`Invalid 3GPP version: ${version}`);
    return formatThreeGppVersion(parsed);
  }
  return `${version.major}.${version.technical}.${version.editorial}`;
}

export function compareThreeGppVersions(a: ThreeGppVersion | string, b: ThreeGppVersion | string): number {
  const left = typeof a === "string" ? parseThreeGppVersion(a) : a;
  const right = typeof b === "string" ? parseThreeGppVersion(b) : b;
  if (!left || !right) return 0;
  if (left.major !== right.major) return left.major - right.major;
  if (left.technical !== right.technical) return left.technical - right.technical;
  return left.editorial - right.editorial;
}

function base36Digit(value: number): string | undefined {
  return value >= 0 && value < BASE36_ALPHABET.length ? BASE36_ALPHABET[value] : undefined;
}

export function encodeThreeGppVersionCode(version: ThreeGppVersion | string): string {
  const parsed = typeof version === "string" ? parseThreeGppVersion(version) : version;
  if (!parsed) throw new Error(`Invalid 3GPP version: ${String(version)}`);
  const { major, technical, editorial } = parsed;
  if (major <= 35 && technical <= 35 && editorial <= 35) {
    return `${base36Digit(major)}${base36Digit(technical)}${base36Digit(editorial)}`;
  }
  if (major <= 99 && technical <= 99 && editorial <= 99) {
    return [major, technical, editorial].map((part) => String(part).padStart(2, "0")).join("");
  }
  throw new Error(`3GPP version fields must be at most 99: ${formatThreeGppVersion(parsed)}`);
}

export function decodeThreeGppVersionCode(code: string): ThreeGppVersion | undefined {
  const value = code.trim().toLowerCase();
  if (/^[0-9a-z]{3}$/.test(value)) {
    const parts = [...value].map((ch) => BASE36_ALPHABET.indexOf(ch));
    if (parts.some((part) => part < 0)) return undefined;
    return { major: parts[0]!, technical: parts[1]!, editorial: parts[2]! };
  }
  if (/^\d{6}$/.test(value)) {
    return {
      major: Number(value.slice(0, 2)),
      technical: Number(value.slice(2, 4)),
      editorial: Number(value.slice(4, 6)),
    };
  }
  return undefined;
}

export function threeGppSpecFileStem(number: string): string {
  return normalizeThreeGppSpecNumber(number).replace(".", "");
}

export function threeGppZipFilename(number: string, version: ThreeGppVersion | string): string {
  return `${threeGppSpecFileStem(number)}-${encodeThreeGppVersionCode(version)}.zip`;
}

export function parseThreeGppZipFilename(filename: string): { number: string; version: string } | undefined {
  const base = filename.trim().replace(/\.zip$/i, "");
  const match = /^(\d{5}(?:-\d{1,2}(?:-\d{1,2})?)?)-([0-9a-z]{3}|\d{6})$/i.exec(base);
  if (!match) return undefined;
  const decoded = decodeThreeGppVersionCode(match[2]!);
  if (!decoded) return undefined;
  const rawNumber = match[1]!;
  const number = `${rawNumber.slice(0, 2)}.${rawNumber.slice(2, 5)}${rawNumber.slice(5)}`;
  return { number, version: formatThreeGppVersion(decoded) };
}

export function threeGppSeries(number: string): string {
  return normalizeThreeGppSpecNumber(number).slice(0, 2);
}

export function threeGppArchiveDirectoryUrl(number: string): string {
  const normalized = normalizeThreeGppSpecNumber(number);
  return `https://www.3gpp.org/ftp/Specs/archive/${threeGppSeries(normalized)}_series/${normalized}/`;
}

export function threeGppArchiveZipUrl(number: string, version: ThreeGppVersion | string): string {
  const normalized = normalizeThreeGppSpecNumber(number);
  return `${threeGppArchiveDirectoryUrl(normalized)}${threeGppZipFilename(normalized, version)}`;
}

export function threeGppDynaReportUrl(number: string): string {
  return `https://www.3gpp.org/dynareport/${threeGppSpecFileStem(number)}.htm`;
}

/**
 * Parses a 3GPP specification reference from an id, BibTeX number/note/url, or archive URL.
 * Accepts forms such as "TS 38.300 V19.5.0", "TR 22.837 v19.4.0", "38.101-1",
 * "3gpp:38.300@19.5.0", and archive zip URLs.
 */
export function parseThreeGppSpecReference(input: string): ParsedThreeGppRef | undefined {
  const raw = input.trim();
  if (!raw) return undefined;

  const archiveUrl = /3gpp\.org\/ftp\/Specs\/archive\/(\d{2})_series\/([^/]+)\/([^/]+\.zip)/i.exec(raw);
  if (archiveUrl) {
    const parsedFile = parseThreeGppZipFilename(archiveUrl[3]!);
    if (parsedFile && parsedFile.number === normalizeThreeGppSpecNumber(archiveUrl[2]!)) {
      return { number: parsedFile.number, version: parsedFile.version };
    }
    return undefined;
  }

  const dynaReportUrl = /3gpp\.org\/(?:dynareport|DynaReport)\/((?:\d{2}\.\d{3}|\d{5})(?:-\d{1,2}(?:-\d{1,2})?)?)\.htm/i.exec(raw);
  if (dynaReportUrl) {
    const rawNumber = dynaReportUrl[1]!;
    const number = rawNumber.includes(".") ? rawNumber : `${rawNumber.slice(0, 2)}.${rawNumber.slice(2)}`;
    return { number: normalizeThreeGppSpecNumber(number) };
  }

  const canonical = /^(?:3gpp:\s*)?(\d{2}\.\d{3}(?:-\d{1,2}(?:-\d{1,2})?)?)@\s*[Vv]?(\d{1,2}\.\d{1,2}\.\d{1,2})$/i.exec(raw);
  if (canonical) {
    const version = parseThreeGppVersion(canonical[2]!);
    if (!version) return undefined;
    return {
      number: normalizeThreeGppSpecNumber(canonical[1]!),
      version: formatThreeGppVersion(version),
    };
  }

  const pattern = new RegExp(
    `^(?:(?:3GPP|3rd\\s+Generation\\s+Partnership\\s+Project)\\s+)?(?:(TS|TR)\\s+)?(${SPEC_NUMBER_PATTERN})(?:\\s+[Vv]?(${VERSION_PATTERN}))?(?:\\s*\\(\\s*Release\\s+(\\d+)\\s*\\))?$`,
    "i",
  );
  const match = pattern.exec(raw);
  if (!match) return undefined;
  const type = match[1]?.toUpperCase() as ThreeGppType | undefined;
  const number = normalizeThreeGppSpecNumber(match[2]!);
  const version = match[3] ? parseThreeGppVersion(match[3]) : undefined;
  if (match[3] && !version) return undefined;
  const release = match[4] ? Number(match[4]) : undefined;
  return {
    ...(type ? { type } : {}),
    number: normalizeThreeGppSpecNumber(normalizePart(number)),
    ...(version ? { version: formatThreeGppVersion(version) } : {}),
    ...(release !== undefined ? { release } : {}),
  };
}

export function canonicalThreeGppKey(number: string, version: ThreeGppVersion | string): string {
  return `3gpp:${normalizeThreeGppSpecNumber(number)}@${formatThreeGppVersion(version)}`;
}

export function threeGppIdentifierNormalized(number: string, version: ThreeGppVersion | string): string {
  return `${normalizeThreeGppSpecNumber(number)}@${formatThreeGppVersion(version)}`;
}

export function threeGppIdentifierValue(type: ThreeGppType, number: string, version: ThreeGppVersion | string): string {
  return `${type} ${normalizeThreeGppSpecNumber(number)} V${formatThreeGppVersion(version)}`;
}

export function threeGppCitationKey(number: string, version: ThreeGppVersion | string): string {
  const parsed = typeof version === "string" ? parseThreeGppVersion(version) : version;
  if (!parsed) throw new Error(`Invalid 3GPP version: ${String(version)}`);
  return `3gpp${threeGppSpecFileStem(number)}v${parsed.major}_${parsed.technical}_${parsed.editorial}`;
}

export function threeGppReleaseFromTitle(title: string, fallbackVersion?: ThreeGppVersion | string): number | undefined {
  const match = /\(\s*Release\s+(\d+)\s*\)/i.exec(title);
  if (match) return Number(match[1]);
  const parsed = fallbackVersion
    ? typeof fallbackVersion === "string"
      ? parseThreeGppVersion(fallbackVersion)
      : fallbackVersion
    : undefined;
  return parsed?.major;
}

export function stripThreeGppReleaseSuffix(title: string): string {
  return title.replace(/\s*\(\s*Release\s+\d+\s*\)\s*$/i, "").trim();
}

export function pickLatestThreeGppVersion(
  versions: Array<{ version: string }>,
): string | undefined {
  const parsed = versions
    .map((item) => ({ version: item.version, parsed: parseThreeGppVersion(item.version) }))
    .filter((item): item is { version: string; parsed: ThreeGppVersion } => item.parsed !== undefined);
  if (parsed.length === 0) return undefined;
  const official = parsed.filter((item) => item.parsed.major >= 3);
  const pool = official.length > 0 ? official : parsed;
  pool.sort((a, b) => compareThreeGppVersions(b.parsed, a.parsed));
  return formatThreeGppVersion(pool[0]!.parsed);
}
