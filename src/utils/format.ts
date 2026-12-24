import { ENV } from "./env.js";

// Joins a title and its year qualifier in movie stream descriptions
const TITLE_SEPARATOR = " // ";

function episodeTag(season: number, episode?: number) {
  return `S${season.toString().padStart(2, "0")}E${episode?.toString().padStart(2, "0")}`;
}

// Stream description: series show only the episode tag, movies show
// `Title // Year` (plain title when the year is embedded or unknown)
export function formatStreamTitle(
  title: string,
  year?: number,
  season?: number,
  episode?: number,
) {
  if (season) return episodeTag(season, episode);
  if (year && !title.includes(year.toString())) {
    return `${title}${TITLE_SEPARATOR}${year}`;
  }
  return title;
}

// Download/cast filename: unlike the description, it keeps the title
export function formatStreamFilename(
  title: string,
  year?: number,
  season?: number,
  episode?: number,
) {
  if (season) return `${title} ${episodeTag(season, episode)}`;
  if (year && !title.includes(year.toString())) return `${title} ${year}`;
  return title;
}

export interface StreamPresentation {
  name: string;
  description: string;
  filename: string;
  bingeGroup: string;
}

/**
 * Live responses and DB replays both render through here: optional source
 * and variant labels are appended without changing unlabelled rows.
 */
export function formatStreamPresentation(opts: {
  provider: string;
  displayName: string;
  title: string;
  year?: number | undefined;
  season?: number | undefined;
  episode?: number | undefined;
  source?: string | undefined;
  label?: string | undefined;
}): StreamPresentation {
  const source = opts.source?.trim() || undefined;
  const label = opts.label?.trim() || undefined;
  const episodeTitle = formatStreamTitle(
    opts.title,
    opts.year,
    opts.season,
    opts.episode,
  );
  const description = label ? `${episodeTitle} · ${label}` : episodeTitle;
  const filenameParts = [
    formatStreamFilename(opts.title, opts.year, opts.season, opts.episode),
    opts.provider,
    source,
    label,
  ].filter((part): part is string => !!part);
  const groupParts = [opts.displayName];
  if (source) groupParts.push(source);
  if (label) groupParts.push(label);
  return {
    name: source ?? opts.displayName,
    description,
    filename: filenameParts.join("-"),
    bingeGroup: groupParts.join(":"),
  };
}

const YEAR_SYNTAX_REGEX = /\s*\((\d{4})\)\s*/g;
export function extractTitle(rawTitle: string) {
  let year: number | undefined;
  const cleanTitle = rawTitle
    .replace(YEAR_SYNTAX_REGEX, (match, yearGroup) => {
      year = parseInt(yearGroup);
      return ""; // Remove the syntax from the title
    })
    .trim();
  const { title, season } = extractSeason(cleanTitle);
  return { title: title, year: year, season: season };
}

export function extractSeason(rawTitle: string) {
  // title: Heart Signal Season 5
  let season: number | undefined;
  const cleanTitle = rawTitle
    .replace(/Season\s+(\d+)/, (match, seasonGroup) => {
      season = parseInt(seasonGroup);
      return "";
    })
    .trim();
  return { title: cleanTitle, season: season };
}

export function normalize(str: string) {
  for (const matchIgnore of ENV.MATCH_IGNORES) {
    str = str.toLowerCase().replace(matchIgnore, "");
  }
  return str
    .toLowerCase()
    .replace(/(\d+)(st|nd|rd|th)/g, "$1") // fix 2nd season -> 2 season
    .replace(/[\u2018\u2019\u00b4\u201a]/g, "'") // fix quotes
    // Latin, CJK (Han/kana/hangul), space and quote — titles the providers
    // list in Chinese must survive normalization or every match is blind
    .replace(/[^a-z0-9\s'\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/g, " ")
    .replace(/\s+/g, " ") // no extra spaces
    .trim();
}

export function cleanUrl(url: string) {
  // remove query string
  url = url.replace(/[\x00-\x1F\x7F]/g, "").trim();
  url = url.replace(/\?.*$/, "");
  return url;
}

export function parseOrigin(url: string) {
  const hostname = new URL(url).origin;
  return hostname;
}

/** Normalized source hostname: lowercase, no leading www. */
export function sourceHostKey(url: string): string | null {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    return host || null;
  } catch {
    return null;
  }
}

/** Kubb deployment sources share one host family across m10./rankv21./static. */
export function kubbHostKey(url: string): string | null {
  const host = sourceHostKey(url);
  return host?.replace(/^(m10|rankv21|static)\./, "") ?? null;
}

/** Normalized MacCMS API base: host without www, path without trailing /. */
export function sourceBaseKey(url: string): string | null {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    const port = parsed.port ? `:${parsed.port}` : "";
    const path = parsed.pathname.replace(/\/+$/, "");
    return `${host}${port}${path}${parsed.search}`;
  } catch {
    return null;
  }
}

/**
 * Upstream year fields degrade to the current year: kisskh carries a
 * release date (pass `new Date(date).getFullYear()`), ole a bare year
 * string, TMDB an ISO `first_air_date`/`release_date` that is empty or
 * null for unreleased titles — all may be missing or unparseable.
 */
export function safeYear(
  value: string | number | null | undefined,
): number {
  const parsed = typeof value === "number" ? value : parseInt(value ?? "");
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : new Date().getFullYear();
}

/**
 * A kisskh host has `kisskh` as its second-level label: `kisskh.test`,
 * `mirror.kisskh.test` — but not `kisskh.example.evil.com`. Classifies hosts
 * for the axios client selection (utils/axios.ts) and the subtitle proxy
 * allowlist (kisskh-catalogs.ts); never validates deployment sources (a
 * source is any http(s) URL, see isSourceUrl).
 */
export function isKisskhHost(hostname: string): boolean {
  const labels = hostname.toLowerCase().split(".");
  return labels.length >= 2 && labels[labels.length - 2] === "kisskh";
}

/**
 * A deployment source is any http(s) URL — the upstream API is what defines
 * compatibility, not the hostname.
 */
export function isSourceUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/** True when the URL path itself is an HLS playlist (query ignored). */
export function isDirectM3u8Url(value: string): boolean {
  try {
    return /\.m3u8$/i.test(new URL(value).pathname);
  } catch {
    return false;
  }
}
