import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildMetaHandler,
  buildStreamHandler,
  providers,
  withProxyUrls,
  withStreamProxyUrls,
} from "./addon.js";
import { defaultConfig } from "./manifest.js";
import { isSeenHlsOrigin } from "../service/resource/hls-origin.js";
import { initMigrations } from "../db/drizzle.js";
import { getContentByTmdb, upsertContent, upsertProviderContent } from "../db/queries.js";
import { tmdb } from "../source/tmdb.js";
import { cache } from "../utils/cache.js";

vi.mock("../source/tmdb.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../source/tmdb.js")>();
  return { ...actual, isTmdbEnabled: () => true };
});

beforeAll(async () => {
  await initMigrations();
});

beforeEach(() => {
  cache.clearAll();
});

describe("withProxyUrls", () => {
  it("renders the /subtitle/ proxy url against the requesting origin", () => {
    const result = withProxyUrls("https://addon.example.com", {
      subtitles: [
        {
          id: "kisskh:10903:eng",
          lang: "eng",
          url: "https://cdn.test/sub.en.srt?v=abc",
          label: "English",
        },
      ],
      cacheMaxAge: 1800,
    });
    expect(result.subtitles[0]?.url).toBe(
      "https://addon.example.com/subtitle/https%3A%2F%2Fcdn.test%2Fsub.en.srt%3Fv%3Dabc",
    );
    expect(result.cacheMaxAge).toBe(1800);
  });

  it("does not mutate the cached list it renders from", () => {
    const cached = {
      subtitles: [
        {
          id: "kisskh:10903:eng",
          lang: "eng",
          url: "https://cdn.test/sub.en.srt",
          label: "English",
        },
      ],
      cacheMaxAge: 1800,
    };
    withProxyUrls("https://addon.example.com", cached);
    expect(cached.subtitles[0]?.url).toBe("https://cdn.test/sub.en.srt");
  });
});

describe("withStreamProxyUrls", () => {
  it("renders /hls/ paths against the requesting origin and admits the playlist origin", () => {
    const proxyPath = `/hls/${encodeURIComponent("https://hls-addon.test/ep.m3u8?sign=abc")}`;
    expect(
      isSeenHlsOrigin("https://hls-addon.test"),
    ).toBe(false);
    const result = withStreamProxyUrls("https://addon.example.com", {
      streams: [{ name: "MacCMS", url: proxyPath }],
      cacheMaxAge: 1800,
    });
    expect(result.streams[0]?.url).toBe(
      `https://addon.example.com${proxyPath}`,
    );
    expect(isSeenHlsOrigin("https://hls-addon.test")).toBe(true);
    expect(result.cacheMaxAge).toBe(1800);
  });

  it("leaves direct urls and placeholders untouched and does not mutate the cached list", () => {
    const proxyPath = `/hls/${encodeURIComponent("https://hls-cache.test/ep.m3u8")}`;
    const cached = {
      streams: [
        { name: "direct", url: "https://cdn.test/direct.m3u8" },
        { name: "proxied", url: proxyPath },
        { name: "placeholder" },
      ],
      cacheMaxAge: 1800,
    };
    const result = withStreamProxyUrls("https://addon.example.com", cached);
    expect(result.streams[0]?.url).toBe("https://cdn.test/direct.m3u8");
    expect(result.streams[1]?.url).toBe(
      `https://addon.example.com${proxyPath}`,
    );
    expect(result.streams[2]?.url).toBeUndefined();
    expect(cached.streams[1]?.url).toBe(proxyPath);
  });
});

describe("legacy content heal", () => {
  it("refreshes missing originalTitle from TMDB once and persists it", async () => {
    await upsertContent("content-heal", {
      id: "tt36596607",
      title: "The Melody of Love",
      year: 2026,
      type: "series",
      imdbId: "tt36596607",
      tmdbId: 274660,
      thumbnail: "https://img/test.jpg",
    });
    await upsertProviderContent({
      id: "maccms:tt36596607",
      contentId: "content-heal",
      provider: "maccms",
      externalId: "tt36596607",
      title: "The Melody of Love",
      year: 2026,
    });
    const refreshed = {
      id: "tt36596607",
      imdbId: "tt36596607",
      tmdbId: 274660,
      title: "The Melody of Love",
      originalTitle: "古乐风华录",
      year: 2026,
      type: "series" as const,
      thumbnail: "https://img/test.jpg",
    };
    const spy = vi
      .spyOn(tmdb, "findDetailImdb")
      .mockResolvedValue(refreshed);
    const config = { ...defaultConfig, stream: [] };

    await buildStreamHandler(
      { id: "tt36596607:1:2", type: "series" } as any,
      config as any,
      "https://addon.example.com",
    );
    expect(spy).toHaveBeenCalledTimes(1);
    expect((await getContentByTmdb("274660", "series"))?.originalTitle).toBe(
      "古乐风华录",
    );

    // The healed row is cached, so the next episode does not re-search TMDB.
    await buildStreamHandler(
      { id: "tt36596607:1:3", type: "series" } as any,
      config as any,
      "https://addon.example.com",
    );
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});

describe("buildMetaHandler provider fallthrough", () => {
  it("falls through null and failing providers, keeps the requested id", async () => {
    const content = {
      id: "tt91000001",
      imdbId: "tt91000001",
      tmdbId: 91000001,
      title: "Fallback Show",
      originalTitle: "Fallback Show",
      year: 2026,
      type: "series" as const,
    };
    const findSpy = vi
      .spyOn(tmdb, "findDetailImdb")
      .mockResolvedValue(content);
    const kisskh = providers.find((provider) => provider.name === "kisskh")!;
    const ole = providers.find((provider) => provider.name === "ole")!;
    const kubb = providers.find((provider) => provider.name === "kubb")!;
    const kisskhMeta = vi.spyOn(kisskh, "getMeta").mockResolvedValue(null);
    const oleMeta = vi
      .spyOn(ole, "getMeta")
      .mockRejectedValue(new Error("upstream down"));
    const kubbMeta = vi.spyOn(kubb, "getMeta").mockResolvedValue({
      id: "kubb:KUBBKEY1",
      type: "series",
      name: "Fallback Show",
      videos: [
        {
          id: "kubb:KUBBKEY1:1:1",
          title: "Fallback Show",
          type: "series",
          released: "",
          season: 1,
          episode: 1,
        },
      ],
    } as any);

    const result = await buildMetaHandler(
      { id: "tt91000001", type: "series" } as any,
      { ...defaultConfig },
    );
    expect(result.meta.id).toBe("tt91000001");
    expect(result.meta.name).toBe("Fallback Show");
    expect(result.meta.videos?.[0]?.id).toBe("kubb:KUBBKEY1:1:1");
    expect(kisskhMeta).toHaveBeenCalledTimes(1);
    expect(oleMeta).toHaveBeenCalledTimes(1);
    expect(kubbMeta).toHaveBeenCalledTimes(1);

    // Successful metadata is cached; a repeat request calls no provider again.
    const again = await buildMetaHandler(
      { id: "tt91000001", type: "series" } as any,
      { ...defaultConfig },
    );
    expect(again.meta.id).toBe("tt91000001");
    expect(kubbMeta).toHaveBeenCalledTimes(1);
    expect(findSpy).toHaveBeenCalledTimes(1);

    kisskhMeta.mockRestore();
    oleMeta.mockRestore();
    kubbMeta.mockRestore();
    findSpy.mockRestore();
  });

  it("returns the error meta and briefly caches total misses", async () => {
    const content = {
      id: "tt91000002",
      imdbId: "tt91000002",
      tmdbId: 91000002,
      title: "Nowhere Show",
      originalTitle: "Nowhere Show",
      year: 2026,
      type: "series" as const,
    };
    const findSpy = vi
      .spyOn(tmdb, "findDetailImdb")
      .mockResolvedValue(content);
    const spies = ["kisskh", "ole", "kubb"].map((name) => {
      const provider = providers.find((candidate) => candidate.name === name)!;
      return vi.spyOn(provider, "getMeta").mockResolvedValue(null);
    });

    const result = await buildMetaHandler(
      { id: "tt91000002", type: "series" } as any,
      { ...defaultConfig },
    );
    expect(result.meta.name).toBe(
      "Error getting meta. Please try again later.",
    );
    expect(spies.every((spy) => spy.mock.calls.length === 1)).toBe(true);

    await buildMetaHandler(
      { id: "tt91000002", type: "series" } as any,
      { ...defaultConfig },
    );
    expect(spies.every((spy) => spy.mock.calls.length === 1)).toBe(true);

    spies.forEach((spy) => spy.mockRestore());
    findSpy.mockRestore();
  });
});
