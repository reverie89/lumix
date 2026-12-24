import {
  getStreamAvailabilityAttempts,
  getStreamAvailabilityLabelRows,
  recordStreamAvailability,
} from "../db/queries.js";
import { normalizeObservedStreamLabels } from "../source/cinemaos-filters.js";
import { isExpired, TTL_MS } from "../utils/cache.js";
import { Provider } from "../utils/config.js";

export interface TitleAvailability {
  labels: string[];
  fresh: boolean;
}

/** Fresh labels per provider title. Missing entries mean unknown or older
 * than the retention window (needs probing); a known entry with `fresh: false`
 * is stale but still visible while a refresh is queued. */
export async function getTitleAvailability(
  provider: Provider,
  externalId: string,
): Promise<TitleAvailability | undefined> {
  const batch = await getTitleAvailabilityBatch(provider, [externalId]);
  return batch.get(externalId);
}

export async function getTitleAvailabilityBatch(
  provider: Provider,
  externalIds: string[],
): Promise<Map<string, TitleAvailability>> {
  const ids = [...new Set(externalIds)];
  if (ids.length === 0) return new Map();
  const [attempts, labelRows] = await Promise.all([
    getStreamAvailabilityAttempts(provider, ids),
    getStreamAvailabilityLabelRows(provider, ids),
  ]);
  const known = new Map<string, TitleAvailability>();
  for (const attempt of attempts) {
    if (isExpired(attempt.updatedAt, TTL_MS.availabilityRetention)) continue;
    known.set(attempt.externalId, {
      labels: [],
      fresh: !isExpired(attempt.updatedAt, TTL_MS.availabilityRefresh),
    });
  }
  for (const row of labelRows) {
    const entry = known.get(row.externalId);
    if (!entry) continue;
    if (isExpired(row.updatedAt, TTL_MS.availabilityRetention)) continue;
    entry.labels.push(row.label);
  }
  for (const entry of known.values()) {
    entry.labels = normalizeObservedStreamLabels(entry.labels).sort((a, b) =>
      a.localeCompare(b, "en", { sensitivity: "base" }),
    );
  }
  return known;
}

/** Record a successful scrape snapshot and refresh the title attempt timestamp.
 * Observed labels replace the previous snapshot so labels that stopped
 * appearing disappear on the next successful observation; failed probes leave
 * the last-known snapshot intact. */
export async function recordObservedTitleLabels(
  provider: Provider,
  externalId: string,
  labels: string[],
): Promise<void> {
  await recordStreamAvailability(
    provider,
    externalId,
    normalizeObservedStreamLabels(labels),
    new Date(),
  );
}
