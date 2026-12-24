import { beforeEach, describe, expect, it, vi } from "vitest";
import StreamService from "./stream-service.js";

const getStreamsJoinProvider = vi.fn();
vi.mock("../../db/queries.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../db/queries.js")>();
  return {
    ...actual,
    getStreamsJoinProvider: (...args: unknown[]) =>
      getStreamsJoinProvider(...args),
  };
});

const row = (overrides: {
  source?: string | null;
  label?: string | null;
  provider?: string;
  url?: string;
  season?: string;
} = {}) => ({
  stream: {
    url: overrides.url ?? "https://cdn.test/ep1.m3u8",
    source: overrides.source ?? null,
    label: overrides.label ?? null,
    season: overrides.season ?? "1",
    updatedAt: new Date(),
    ttl: 60 * 1000,
  },
  provider_content: {
    provider: overrides.provider ?? "kisskh",
    title: "Lovely Runner",
    year: 2024,
  },
});

beforeEach(() => {
  getStreamsJoinProvider.mockReset();
});

describe("StreamService.getDbStreams", () => {
  it("preserves unlabelled rows exactly as before", async () => {
    getStreamsJoinProvider.mockResolvedValue([row()]);
    const streams = await StreamService.getDbStreams(
      "kisskh:1",
      1,
      5,
      "L/kisskh",
    );
    expect(streams[0]).toMatchObject({
      name: "L/kisskh",
      description: "S01E05",
      behaviorHints: {
        bingeGroup: "L/kisskh",
        filename: "Lovely Runner S01E05-kisskh",
      },
    });
  });

  it("renders source and variant labels from the stored stream row", async () => {
    getStreamsJoinProvider.mockResolvedValue([
      row({ source: "A", label: "国语", provider: "maccms" }),
    ]);
    const streams = await StreamService.getDbStreams(
      "maccms:tt33057229",
      1,
      1,
      "L/MacCMS",
    );
    expect(streams[0]).toMatchObject({
      name: "A",
      description: "S01E01 · 国语",
      behaviorHints: {
        bingeGroup: "L/MacCMS:A:国语",
        filename: "Lovely Runner S01E01-maccms-A-国语",
      },
    });
  });

  it("filters stored rows through the provider label predicate", async () => {
    getStreamsJoinProvider.mockResolvedValue([
      row({ label: "English · 1080p", url: "https://cdn.test/en.mp4" }),
      row({ label: "Hindi · 720p", url: "https://cdn.test/hi.mp4" }),
    ]);
    const streams = await StreamService.getDbStreams(
      "cinemaos:series-1396",
      1,
      1,
      "L/CinemaOS",
      (label) => label?.startsWith("English") ?? false,
    );
    expect(streams).toHaveLength(1);
    expect(streams[0]?.url).toBe("https://cdn.test/en.mp4");
  });

  it("queries and renders the requested season from the stored stream", async () => {
    getStreamsJoinProvider.mockResolvedValue([row({ season: "2" })]);
    const streams = await StreamService.getDbStreams(
      "cinemaos:series-1396",
      2,
      1,
      "L/CinemaOS",
    );
    expect(getStreamsJoinProvider).toHaveBeenCalledWith(
      "cinemaos:series-1396",
      2,
      1,
    );
    expect(streams[0]?.description).toBe("S02E01");
  });
});
