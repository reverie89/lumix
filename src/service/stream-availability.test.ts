import { beforeAll, describe, expect, it } from "vitest";
import { initMigrations } from "../db/drizzle.js";
import { pruneExpiredRows } from "../db/queries.js";
import { sqlite } from "../db/sqlite.js";
import { TTL_MS } from "../utils/cache.js";
import { Provider } from "../utils/config.js";
import {
  getTitleAvailability,
  getTitleAvailabilityBatch,
  recordObservedTitleLabels,
} from "./stream-availability.js";

beforeAll(async () => {
  await initMigrations();
});

const ageLabels = (externalId: string, ageMs: number) => {
  sqlite
    .prepare(
      "UPDATE stream_availability_label SET updated_at = updated_at - ? WHERE external_id = ?",
    )
    .run(ageMs, externalId);
};

const ageAttempt = (externalId: string, ageMs: number) => {
  sqlite
    .prepare(
      "UPDATE stream_availability SET updated_at = updated_at - ? WHERE external_id = ?",
    )
    .run(ageMs, externalId);
};

describe("per-title stream availability", () => {
  it("stores each observation as a snapshot and keeps stale snapshots visible", async () => {
    await recordObservedTitleLabels(Provider.CINEMAOS, "movie-1", [
      "English · 1080p",
    ]);
    expect(
      await getTitleAvailability(Provider.CINEMAOS, "movie-1"),
    ).toEqual({ labels: ["English · 1080p"], fresh: true });

    await recordObservedTitleLabels(Provider.CINEMAOS, "movie-1", [
      "Hindi · 720p",
      "English · 1080p",
    ]);
    expect(
      await getTitleAvailability(Provider.CINEMAOS, "movie-1"),
    ).toEqual({
      labels: ["English · 1080p", "Hindi · 720p"],
      fresh: true,
    });

    // A new successful observation replaces labels that stopped appearing.
    await recordObservedTitleLabels(Provider.CINEMAOS, "movie-1", [
      "Hindi · 720p",
    ]);
    expect(
      await getTitleAvailability(Provider.CINEMAOS, "movie-1"),
    ).toEqual({ labels: ["Hindi · 720p"], fresh: true });

    // A successful empty observation records a streamless title immediately.
    await recordObservedTitleLabels(Provider.CINEMAOS, "movie-1", []);
    expect(
      await getTitleAvailability(Provider.CINEMAOS, "movie-1"),
    ).toEqual({ labels: [], fresh: true });

    // Past the refresh TTL the snapshot is stale but still served.
    await recordObservedTitleLabels(Provider.CINEMAOS, "movie-stale", [
      "English · 1080p",
    ]);
    ageAttempt("movie-stale", TTL_MS.availabilityRefresh + 1000);
    ageLabels("movie-stale", TTL_MS.availabilityRefresh + 1000);
    expect(
      await getTitleAvailability(Provider.CINEMAOS, "movie-stale"),
    ).toEqual({ labels: ["English · 1080p"], fresh: false });

    await recordObservedTitleLabels(Provider.CINEMAOS, "movie-2", []);
    expect(
      await getTitleAvailability(Provider.CINEMAOS, "movie-2"),
    ).toEqual({ labels: [], fresh: true });
  });

  it("treats snapshots past retention as unknown", async () => {
    await recordObservedTitleLabels(Provider.CINEMAOS, "movie-3", [
      "English · 1080p",
    ]);
    await recordObservedTitleLabels(Provider.CINEMAOS, "movie-4", [
      "English · 1080p",
    ]);
    ageAttempt("movie-4", TTL_MS.availabilityRetention + 1000);
    ageLabels("movie-4", TTL_MS.availabilityRetention + 1000);

    expect(
      await getTitleAvailability(Provider.CINEMAOS, "movie-4"),
    ).toBeUndefined();
    const batch = await getTitleAvailabilityBatch(Provider.CINEMAOS, [
      "movie-3",
      "movie-4",
      "movie-unknown",
    ]);
    expect(batch.get("movie-3")).toEqual({
      labels: ["English · 1080p"],
      fresh: true,
    });
    expect(batch.has("movie-4")).toBe(false);
    expect(batch.has("movie-unknown")).toBe(false);
  });

  it("prunes snapshots past retention at startup but keeps stale ones", async () => {
    await recordObservedTitleLabels(Provider.CINEMAOS, "movie-prune", [
      "Tamil · 480p",
    ]);
    ageLabels("movie-prune", TTL_MS.availabilityRetention + 1000);
    ageAttempt("movie-prune", TTL_MS.availabilityRetention + 1000);

    await recordObservedTitleLabels(Provider.CINEMAOS, "movie-keep", [
      "English · 1080p",
    ]);
    ageLabels("movie-keep", TTL_MS.availabilityRefresh + 1000);
    ageAttempt("movie-keep", TTL_MS.availabilityRefresh + 1000);

    await pruneExpiredRows();
    expect(
      await getTitleAvailability(Provider.CINEMAOS, "movie-prune"),
    ).toBeUndefined();
    const labels = sqlite
      .prepare(
        "SELECT COUNT(*) AS count FROM stream_availability_label WHERE external_id = ?",
      )
      .get("movie-prune") as { count: number };
    expect(labels.count).toBe(0);

    expect(
      await getTitleAvailability(Provider.CINEMAOS, "movie-keep"),
    ).toEqual({ labels: ["English · 1080p"], fresh: false });
  });
});
