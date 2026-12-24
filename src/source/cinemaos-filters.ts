import type { CinemaosSettings } from "../utils/config.js";

// Pure CinemaOS stream-filter rules shared by the scraper, persisted-stream
// replay, option discovery, config normalization and cache keys.

export const DEFAULT_CINEMAOS_STREAM_LANGUAGES = ["Original", "English"] as const;
export const DEFAULT_CINEMAOS_MIN_QUALITY = 1080;

const MAX_FILTER_OPTIONS = 64;
const MAX_FILTER_VALUE_LENGTH = 64;

export interface CinemaosStreamLabel {
  language: string;
  quality: string;
}

export function formatCinemaosStreamLabel(
  language: string,
  quality: string,
): string {
  return [language, quality].filter(Boolean).join(" · ");
}

/** Numeric resolution for known quality labels, or null when unparseable. */
export function cinemaosQualityRank(value: string): number | null {
  const text = value.trim().toLowerCase();
  if (!text) return null;
  if (text === "4k" || text === "uhd") return 2160;
  if (text === "8k") return 4320;
  if (text === "fhd") return 1080;
  if (text === "hd") return 720;
  if (text === "sd") return 480;
  const match = /^(\d{3,4})(?:[pi])?$/.exec(text);
  return match ? Number(match[1]) : null;
}

/** Split the stored `Language · Quality` label into its two parts. */
export function parseCinemaosStreamLabel(
  label: string | null | undefined,
): CinemaosStreamLabel {
  const parts = (label ?? "")
    .split(" · ")
    .map((part) => part.trim())
    .filter(Boolean);
  let language = "";
  let quality = "";
  for (const part of parts) {
    if (!quality && cinemaosQualityRank(part) !== null) {
      quality = part;
    } else if (!language) {
      language = part;
    } else if (!quality) {
      quality = part;
    }
  }
  return { language, quality };
}

export function normalizeStreamFilterValues(
  values: readonly string[] | undefined,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values ?? []) {
    if (typeof raw !== "string") continue;
    const value = raw.trim().replace(/\s+/g, " ");
    if (!value || value.length > MAX_FILTER_VALUE_LENGTH) continue;
    if (/[\u0000-\u001f]/.test(value)) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
    if (out.length >= MAX_FILTER_OPTIONS) break;
  }
  return out;
}

const MAX_OBSERVED_LABELS = 128;
const MAX_OBSERVED_LABEL_LENGTH = 160;

/** Sanitize raw per-title labels; empty strings are meaningful under an
 * explicit all-languages/all-qualities selection. */
export function normalizeObservedStreamLabels(
  labels: readonly string[],
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of labels) {
    if (typeof raw !== "string") continue;
    const value = raw.trim();
    if (value.length > MAX_OBSERVED_LABEL_LENGTH) continue;
    if (/[\u0000-\u001f]/.test(value)) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
    if (out.length >= MAX_OBSERVED_LABELS) break;
  }
  return out;
}

export interface CinemaosQualitySelection {
  mode: "all" | "default" | "explicit";
  values: string[];
}

/** Sort language options with defaults pinned first, then alphabetically. */
export function compareCinemaosStreamLanguages(a: string, b: string): number {
  const rank = (value: string) => {
    const index = DEFAULT_CINEMAOS_STREAM_LANGUAGES.findIndex(
      (defaultValue) => defaultValue.toLowerCase() === value.toLowerCase(),
    );
    return index === -1 ? Number.POSITIVE_INFINITY : index;
  };
  const rankA = rank(a);
  const rankB = rank(b);
  if (rankA !== rankB) return rankA - rankB;
  return a.localeCompare(b, "en", { sensitivity: "base" });
}

export function cinemaosLanguageFilter(
  settings: CinemaosSettings | undefined,
): string[] | null {
  if (settings?.streamLanguages === undefined) {
    return [...DEFAULT_CINEMAOS_STREAM_LANGUAGES];
  }
  const values = normalizeStreamFilterValues(settings.streamLanguages);
  return values.length > 0 ? values : null;
}

export function cinemaosQualityFilter(
  settings: CinemaosSettings | undefined,
): CinemaosQualitySelection {
  if (settings?.streamQualities === undefined) {
    return { mode: "default", values: [] };
  }
  const values = normalizeStreamFilterValues(settings.streamQualities);
  return values.length > 0
    ? { mode: "explicit", values }
    : { mode: "all", values: [] };
}

export function cinemaosLabelAllowed(
  settings: CinemaosSettings | undefined,
  label: string | null | undefined,
): boolean {
  const { language, quality } = parseCinemaosStreamLabel(label);
  const languages = cinemaosLanguageFilter(settings);
  if (
    languages &&
    (!language ||
      !languages.some((value) => value.toLowerCase() === language.toLowerCase()))
  ) {
    return false;
  }

  const qualities = cinemaosQualityFilter(settings);
  if (qualities.mode === "all") return true;
  if (qualities.mode === "explicit") {
    return (
      !!quality &&
      qualities.values.some(
        (value) => value.toLowerCase() === quality.toLowerCase(),
      )
    );
  }
  // Default rule: 1080p and above; unrecognized quality labels stay visible.
  if (!quality) return true;
  const rank = cinemaosQualityRank(quality);
  return rank === null || rank >= DEFAULT_CINEMAOS_MIN_QUALITY;
}

export function cinemaosAnyLabelAllowed(
  settings: CinemaosSettings | undefined,
  labels: readonly string[],
): boolean {
  return labels.some((label) => cinemaosLabelAllowed(settings, label));
}

export function cinemaosStreamFilterSignature(
  settings: CinemaosSettings | undefined,
): string {
  const languages = cinemaosLanguageFilter(settings);
  const qualities = cinemaosQualityFilter(settings);
  const normalize = (values: string[] | null) =>
    values === null
      ? "*"
      : values
          .map((value) => value.toLowerCase())
          .sort()
          .join(",");
  const qualitySignature =
    qualities.mode === "default"
      ? "default"
      : qualities.mode === "all"
        ? "*"
        : normalize(qualities.values);
  return `lang=${normalize(languages)};quality=${qualitySignature}`;
}
