import { describe, expect, it, vi } from "vitest";
import { cache } from "../../utils/cache.js";

process.env.SUBTITLES_REQUEST_LIMIT = "2";

const { default: stremio } = await import("./stremio.js");
const { subtitleCacheHit } = await import("../../lib/addon.js");
const { defaultConfig } = await import("../../lib/manifest.js");

const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value), "utf-8").toString("base64");
const request = (url: string, ip: string) =>
  stremio.request(url, { headers: { "x-forwarded-for": ip } });
const subtitlePath = (id: string, config?: unknown) =>
  `${config === undefined ? "" : `/${encode(config)}`}/subtitles/series/${id}.json`;
const cachedListKey = (id: string) =>
  `subtitles:series:${id}:${JSON.stringify(defaultConfig.stream)}`;
const cachedList = {
  subtitles: [
    {
      id: "cached",
      lang: "en",
      url: "https://sub.example/cached.srt",
    },
  ],
  cacheMaxAge: 30 * 60,
};

describe("subtitle list rate-limit folding", () => {
  it("counts one slot for concurrent config links and keeps repeats free", async () => {
    const ip = "10.0.0.1";
    const id = "zzz:1:1";
    const batch = await Promise.all(
      [0, 1, 2, 3, 4].map((n) => request(subtitlePath(id, { n }), ip)),
    );
    for (const response of batch) {
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ subtitles: [] });
    }
    // The five links spent one slot; a second item uses the second slot
    expect(
      await (await request(subtitlePath("zzz:1:2"), ip)).json(),
    ).toEqual({ subtitles: [] });
    const limited = await request(subtitlePath("zzz:1:3"), ip);
    const limitedBody = await limited.json();
    expect(limitedBody.subtitles).toEqual([]);
    expect(limitedBody.retryAfter).toBeTruthy();
    // The first item stays free for the rest of the window
    expect(
      await (await request(subtitlePath(id, { n: 9 }), ip)).json(),
    ).toEqual({ subtitles: [] });
  });

  it("blocks every request in a concurrent batch past the budget", async () => {
    const ip = "10.0.0.2";
    expect(
      await (await request(subtitlePath("zzz:2:1"), ip)).json(),
    ).toEqual({ subtitles: [] });
    expect(
      await (await request(subtitlePath("zzz:2:2"), ip)).json(),
    ).toEqual({ subtitles: [] });
    const bodies = await Promise.all(
      [0, 1, 2, 3, 4].map(async (n) => {
        const response = await request(subtitlePath("zzz:2:3", { n }), ip);
        return await response.json();
      }),
    );
    for (const body of bodies) {
      expect(body.subtitles).toEqual([]);
      expect(body.retryAfter).toBeTruthy();
    }
  });

  it("serves cached subtitle lists without spending the budget", async () => {
    const ip = "10.0.0.3";
    const cachedIds = ["zzz:3:1", "zzz:3:2"];
    for (const id of cachedIds) {
      cache.set(cachedListKey(id), cachedList, 60 * 1000);
    }
    for (const id of cachedIds) {
      const response = await request(subtitlePath(id), ip);
      const body = await response.json();
      expect(body.subtitles[0].id).toBe("cached");
      expect(body.retryAfter).toBeUndefined();
    }
    // Cached lists consumed nothing: both uncached items still pass…
    expect(
      await (await request(subtitlePath("zzz:3:3"), ip)).json(),
    ).toEqual({ subtitles: [] });
    expect(
      await (await request(subtitlePath("zzz:3:4"), ip)).json(),
    ).toEqual({ subtitles: [] });
    // …and only the third uncached item is over the budget
    const limited = await request(subtitlePath("zzz:3:5"), ip);
    expect((await limited.json()).retryAfter).toBeTruthy();
  });

  it("counts an item again after the budget window resets", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      const ip = "10.0.0.4";
      expect(
        await (await request(subtitlePath("zzz:4:1"), ip)).json(),
      ).toEqual({ subtitles: [] });
      expect(
        await (await request(subtitlePath("zzz:4:2"), ip)).json(),
      ).toEqual({ subtitles: [] });
      expect(
        (await (await request(subtitlePath("zzz:4:3"), ip)).json()).retryAfter,
      ).toBeTruthy();

      vi.setSystemTime(new Date("2026-01-01T00:10:01Z"));
      const refreshed = await request(subtitlePath("zzz:4:1"), ip);
      expect((await refreshed.json()).retryAfter).toBeUndefined();
      expect(
        await (await request(subtitlePath("zzz:4:2"), ip)).json(),
      ).toEqual({ subtitles: [] });
      expect(
        (await (await request(subtitlePath("zzz:4:3"), ip)).json()).retryAfter,
      ).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("subtitleCacheHit", () => {
  it("matches default and config-scoped subtitle paths", () => {
    const id = "zzz:5:1";
    cache.set(cachedListKey(id), cachedList, 60 * 1000);
    expect(subtitleCacheHit(`/subtitles/series/${id}.json`)).toBe(true);
    expect(
      subtitleCacheHit(`/${encode({})}/subtitles/series/${id}.json`),
    ).toBe(true);
  });

  it("reads misses, other resources and malformed paths as no hit", () => {
    expect(subtitleCacheHit("/subtitles/series/zzz:5:missing.json")).toBe(
      false,
    );
    expect(subtitleCacheHit("/meta/series/zzz:5:1.json")).toBe(false);
    expect(subtitleCacheHit("/subtitles/series")).toBe(false);
    expect(subtitleCacheHit("/manifest.json")).toBe(false);
  });
});
