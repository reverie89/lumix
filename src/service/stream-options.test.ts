import { beforeAll, describe, expect, it } from "vitest";
import { uuidv7 } from "uuidv7";
import { initMigrations } from "../db/drizzle.js";
import {
  pruneExpiredRows,
  upsertProviderContent,
  upsertStream,
} from "../db/queries.js";
import { Provider } from "../utils/config.js";
import { getStreamOptions, recordObservedStreamLabels } from "./stream-options.js";

beforeAll(async () => {
  await initMigrations();
  await upsertProviderContent({
    id: "cinemaos:series-9001",
    contentId: null,
    provider: "cinemaos",
    externalId: "series-9001",
    title: "Option Seed Show",
    year: 2025,
  });
  await upsertStream([
    {
      id: uuidv7(),
      providerContentId: "cinemaos:series-9001",
      provider: "cinemaos",
      externalId: "series-9001",
      source: null,
      label: "Bengali · 720p",
      season: "1",
      episode: "1",
      url: "https://cdn.test/option-seed.mp4",
      ttl: -1000,
    },
  ]);
});

describe("CinemaOS stream option discovery", () => {
  it("seeds from persisted labels, records new values and survives pruning", async () => {
    const seeded = await getStreamOptions(Provider.CINEMAOS);
    expect(seeded.languages).toContain("Bengali");
    expect(seeded.qualities).toContain("720p");

    await recordObservedStreamLabels(Provider.CINEMAOS, [
      "Original · 1080p",
      "English · 1080p",
      "Hindi · 1080p",
      "English · 2160p",
    ]);
    const options = await getStreamOptions(Provider.CINEMAOS);
    expect(options.languages).toEqual([
      "Original",
      "English",
      "Bengali",
      "Hindi",
    ]);
    expect(options.qualities).toEqual(["2160p", "1080p", "720p"]);

    await pruneExpiredRows();
    const afterPrune = await getStreamOptions(Provider.CINEMAOS);
    expect(afterPrune).toEqual(options);
  });
});
