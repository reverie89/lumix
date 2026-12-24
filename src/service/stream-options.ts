import {
  getStreamLabels,
  getStreamOptions as getStoredStreamOptions,
  upsertStreamOptions,
} from "../db/queries.js";
import {
  cinemaosQualityRank,
  compareCinemaosStreamLanguages,
  normalizeStreamFilterValues,
  parseCinemaosStreamLabel,
} from "../source/cinemaos-filters.js";
import { Provider } from "../utils/config.js";

export interface StreamOptions {
  languages: string[];
  qualities: string[];
}

const seeded = new Set<Provider>();

/** Record observed language/quality labels; values are sanitized + bounded. */
export async function recordObservedStreamLabels(
  provider: Provider,
  labels: string[],
): Promise<void> {
  const languages = new Set<string>();
  const qualities = new Set<string>();
  for (const label of labels) {
    const parsed = parseCinemaosStreamLabel(label);
    if (parsed.language) languages.add(parsed.language);
    if (parsed.quality) qualities.add(parsed.quality);
  }
  const [normalizedLanguages, normalizedQualities] = [
    normalizeStreamFilterValues([...languages]),
    normalizeStreamFilterValues([...qualities]),
  ];
  await Promise.all([
    upsertStreamOptions(provider, "language", normalizedLanguages),
    upsertStreamOptions(provider, "quality", normalizedQualities),
  ]);
}

/** Seed once from persisted labels so existing deployments show options. */
export async function seedStreamOptions(provider: Provider): Promise<void> {
  if (seeded.has(provider)) return;
  seeded.add(provider);
  try {
    const labels = await getStreamLabels(provider);
    await recordObservedStreamLabels(provider, labels);
  } catch {
    seeded.delete(provider);
  }
}

function compareQualities(a: string, b: string): number {
  const rankA = cinemaosQualityRank(a);
  const rankB = cinemaosQualityRank(b);
  if (rankA !== null && rankB !== null) return rankB - rankA;
  if (rankA !== null) return -1;
  if (rankB !== null) return 1;
  return a.localeCompare(b, "en", { sensitivity: "base" });
}

export async function getStreamOptions(
  provider: Provider,
): Promise<StreamOptions> {
  await seedStreamOptions(provider);
  const rows = await getStoredStreamOptions(provider);
  const languages = normalizeStreamFilterValues(
    rows.filter((row) => row.kind === "language").map((row) => row.value),
  ).sort(compareCinemaosStreamLanguages);
  const qualities = normalizeStreamFilterValues(
    rows.filter((row) => row.kind === "quality").map((row) => row.value),
  ).sort(compareQualities);
  return { languages, qualities };
}
