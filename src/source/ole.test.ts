import { providerSourceUrls } from "../service/source-resolver.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MetaDetail } from "@stremio-addon/sdk";
import { OleScraper, vvParam } from "./ole.js";
import { Provider } from "../utils/config.js";
const OLE_DEFAULT_MIRRORS = providerSourceUrls(Provider.OLE);


const axiosGet = vi.hoisted(() =>
  vi.fn((..._args: unknown[]) => null as unknown),
);
vi.mock("../utils/axios.js", () => ({
  axiosGet: (...args: unknown[]) => axiosGet(...args),
}));

const dbUpsertStream = vi.fn();
const dbGetProviderContent = vi.fn();
const dbUpsertProviderContent = vi.fn();
const dbGetContentByProviderId = vi.fn(async () => undefined);
vi.mock("../db/queries.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../db/queries.js")>();
  return {
    ...actual,
    getStreamsJoinProvider: vi.fn(async () => []),
    getContentByProviderId: () => dbGetContentByProviderId(),
    getProviderContentById: (id: string) => dbGetProviderContent(id),
    upsertProviderContent: (row: unknown) => dbUpsertProviderContent(row),
    upsertStream: (rows: unknown) => dbUpsertStream(rows),
  };
});

const { tmdbEnabled } = vi.hoisted(() => ({
  tmdbEnabled: vi.fn(() => false),
}));
vi.mock("./tmdb.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./tmdb.js")>();
  return { ...actual, isTmdbEnabled: () => tmdbEnabled() };
});

const listFixture = {
  code: 0,
  msg: "ok",
  data: {
    total: 6834,
    list: [
      {
        id: 84191,
        typeId1: 2,
        name: "美国人质",
        pic: "upload/vod/a.jpg",
        picThumb: "upload/vod/a.jpg_384x560.jpg",
        vip: false,
      },
      {
        // VIP蓝光影院 shelf row: vip flag set, no free stream url upstream
        id: 7579,
        typeId1: 6,
        name: "复仇者联盟3：无限战争",
        pic: "upload/vod/b.jpg",
        vip: true,
      },
    ],
  },
};

const detailFixture = {
  code: 0,
  msg: "ok",
  data: {
    id: 85005,
    typeId1: 2,
    name: "再次奔向你",
    pic: "upload/vod/20260926-1/c.jpg",
    picThumb: "upload/vod/20260926-1/c.jpg_384x560.jpg",
    area: "韩国",
    lang: "韩语",
    year: "2026",
    vip: false,
    content: "简介内容",
    urls: [
      { index: 1, title: "第01集", url: "https://cdn.test/ep1/master.m3u8", vip: false },
      { index: 2, title: "第02集", url: "https://cdn.test/ep2/master.m3u8", vip: false },
      { index: 3, title: "第03集", url: "", vip: true },
    ],
  },
};

const searchFixture = {
  code: 0,
  msg: "ok",
  data: {
    total: 3,
    data: [
      { type: "vod", total: 1, list: [{ id: 9, typeId1: 1, name: "某电影", pic: "p.jpg", vip: false }] },
      { type: "vod", total: 2, list: null },
      {
        type: "vod",
        total: 2,
        list: [
          { id: 10, typeId1: 2, name: "某剧集", pic: "s.jpg", vip: false },
          { id: 11, typeId1: 6, name: "某VIP电影", pic: "v.jpg", vip: true },
        ],
      },
    ],
  },
};

const scraper = new OleScraper(Provider.OLE);

beforeEach(() => {
  axiosGet.mockReset();
  dbUpsertStream.mockReset();
  dbGetProviderContent.mockReset();
  dbUpsertProviderContent.mockReset();
  dbGetContentByProviderId.mockReset();
  dbGetContentByProviderId.mockResolvedValue(undefined);
  tmdbEnabled.mockReturnValue(false);
});

describe("vvParam", () => {
  it("matches the site's signature for known timestamps", () => {
    // Vectors captured against the live API (a wrong signature returns 401)
    expect(vvParam("1700000000")).toBe("249000ecf8310060b801007a28e300c1");
    expect(vvParam("999999999")).toBe("c8c1ff999f300052d7b0002cf3f1ff5b");
    expect(vvParam("1000000001")).toBe("40400043a060006054a0009b42b2017f");
  });

  it("is deterministic and hex-only", () => {
    const a = vvParam("1700000000");
    expect(a).toBe(vvParam("1700000000"));
    expect(a).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe("getCatalog", () => {
  it("maps list rows to previews and drops vip rows", async () => {
    axiosGet.mockResolvedValue(listFixture);
    const metas = await scraper.getCatalog(
      {
        id: "ole.series.TVSeries",
        type: "series",
        extra: { skip: 0 },
      } as any,
      { providers: {} } as any,
    );
    expect(metas).toHaveLength(1);
    expect(metas[0]).toMatchObject({
      id: "ole:84191",
      name: "美国人质",
      type: "series",
      poster: "https://static.olelive.com/upload/vod/a.jpg_384x560.jpg",
    });
    const url = (axiosGet.mock.calls[0]?.[0] ?? "") as string;
    // The catalog walks the synthetic deployment source fixture.
    expect(url).toContain(
      `${OLE_DEFAULT_MIRRORS[0]}/v1/pub/vod/list/true/3/0/0/2/0/0/update/1/16?_vv=`,
    );
    expect(url).toMatch(/_vv=[0-9a-f]{32}$/);
  });

  it("gives movies a default video id", async () => {
    axiosGet.mockResolvedValue(listFixture);
    const metas = await scraper.getCatalog(
      { id: "ole.movie.Movies", type: "movie", extra: {} } as any,
      { providers: {} } as any,
    );
    // The fixture's single free row is a series (typeId1 2), but the movie
    // catalog still renders it — the API's typeId1 filters, not the client's
    expect((metas[0] as MetaDetail)?.behaviorHints?.defaultVideoId).toBe(
      "ole:84191:1:1",
    );
  });

  it("returns empty on an api error envelope", async () => {
    axiosGet.mockResolvedValue({ code: 401, msg: "用户签名错误" });
    const metas = await scraper.getCatalog(
      { id: "ole.series.TVSeries", type: "series", extra: {} } as any,
      { providers: {} } as any,
    );
    expect(metas).toEqual([]);
  });
});

describe("searchCatalog", () => {
  it("flattens groups, filters by side, and skips unplayable rows", async () => {
    axiosGet.mockResolvedValue(searchFixture);
    const series = await scraper.searchCatalog(
      { type: "series", extra: { search: "某" } } as any,
      { providers: {} } as any,
    );
    expect(series.map((meta) => meta.id)).toEqual(["ole:10"]);
    const movies = await scraper.searchCatalog(
      { type: "movie", extra: { search: "某" } } as any,
      { providers: {} } as any,
    );
    expect(movies.map((meta) => meta.id)).toEqual(["ole:9"]);
  });
});

describe("getMeta", () => {
  it("builds videos from the free episode urls", async () => {
    axiosGet.mockResolvedValue(detailFixture);
    dbGetProviderContent.mockResolvedValue(undefined);
    const meta = await scraper.getMeta(
      {
        id: "85005",
        oleId: "85005",
        title: "再次奔向你",
        year: 2026,
        type: "series",
      } as any,
      "series",
      { providers: {} } as any,
    );
    expect(meta).toMatchObject({
      id: "ole:85005",
      name: "再次奔向你",
      country: "韩国",
      poster: "https://static.olelive.com/upload/vod/20260926-1/c.jpg_384x560.jpg",
    });
    // The vip row (empty url) is not an episode
    expect(meta?.videos?.map((video) => video.episode)).toEqual([1, 2]);
    expect(dbUpsertProviderContent).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "ole:85005",
        provider: "ole",
        externalId: "85005",
      }),
    );
  });
});

describe("getMeta title resolution", () => {
  it("resolves an imdb content id through title search when oleId is absent", async () => {
    axiosGet.mockImplementation((...args: unknown[]) => {
      const url = String(args[0]);
      if (url.includes("/v1/pub/index/search/")) return Promise.resolve(searchFixture);
      if (url.includes("/v1/pub/vod/detail/10/true")) return Promise.resolve(detailFixture);
      return Promise.resolve(null);
    });
    const meta = await scraper.getMeta(
      {
        id: "tt99000003",
        title: "某剧集",
        year: 2026,
        type: "series",
      } as any,
      "series",
      { providers: {} } as any,
    );
    expect(meta?.id).toBe("ole:85005");
    expect(meta?.videos?.map((video) => video.episode)).toEqual([1, 2]);
    const urls = axiosGet.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes("/v1/pub/index/search/"))).toBe(true);
    expect(urls.some((url) => url.includes("/v1/pub/vod/detail/10/true"))).toBe(true);
  });

  it("returns null without fetching detail when the title has no match", async () => {
    axiosGet.mockResolvedValue({
      code: 0,
      msg: "ok",
      data: { total: 0, data: [] },
    });
    const meta = await scraper.getMeta(
      {
        id: "tt99000004",
        title: "Missing Show",
        year: 2026,
        type: "series",
      } as any,
      "series",
      { providers: {} } as any,
    );
    expect(meta).toBeNull();
    const urls = axiosGet.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes("/v1/pub/vod/detail/"))).toBe(false);
  });
});

describe("getStreams", () => {
  it("returns the requested episode's stream url", async () => {
    axiosGet.mockResolvedValue(detailFixture);
    const streams = await scraper.getStreams(
      {
        id: "85005:1:2",
        oleId: "85005",
        title: "再次奔向你",
        year: 2026,
        type: "series",
        season: 1,
        episode: 2,
      } as any,
      { providers: {} } as any,
    );
    expect(streams).toHaveLength(1);
    expect(streams[0]?.url).toBe("https://cdn.test/ep2/master.m3u8");
    expect(streams[0]?.name).toBe("L/欧乐");
    expect(streams[0]?.description).toBe("S01E02");
    expect(dbUpsertStream).toHaveBeenCalledWith([
      expect.objectContaining({
        providerContentId: "ole:85005",
        season: "1",
        episode: "2",
        url: "https://cdn.test/ep2/master.m3u8",
      }),
    ]);
  });

  it("lists every deployment host and dedupes identical urls without labels", async () => {
    const hostA = "https://mirror-a.test";
    const hostB = "https://mirror-b.test";
    const detailWith = (url: string) => ({
      ...detailFixture,
      data: {
        ...detailFixture.data,
        urls: [
          { index: 1, title: "第01集", url, vip: false },
          { index: 2, title: "第02集", url, vip: false },
        ],
      },
    });
    axiosGet.mockImplementation((...args: unknown[]) => {
      const url = String(args[0]);
      if (url.startsWith(hostA)) {
        return Promise.resolve(detailWith("https://cdn-a.test/ep2.m3u8"));
      }
      if (url.startsWith(hostB)) {
        return Promise.resolve(detailWith("https://cdn-b.test/ep2.m3u8"));
      }
      return Promise.resolve(null);
    });
    const streams = await scraper.getStreams(
      {
        id: "85006:1:2",
        oleId: "85006",
        title: "Multi Host",
        year: 2026,
        type: "series",
        season: 1,
        episode: 2,
      } as any,
      { providers: {} } as any,
    );
    expect(streams.map((stream) => [stream.name, stream.url])).toEqual([
      ["L/欧乐", "https://cdn-a.test/ep2.m3u8"],
      ["L/欧乐", "https://cdn-b.test/ep2.m3u8"],
    ]);
  });

  it("collapses duplicate resolved urls across hosts", async () => {
    const hostA = "https://mirror-a.test";
    const hostB = "https://mirror-b.test";
    axiosGet.mockResolvedValue(detailFixture);
    const streams = await scraper.getStreams(
      {
        id: "85007:1:2",
        oleId: "85007",
        title: "Dup Host",
        year: 2026,
        type: "series",
        season: 1,
        episode: 2,
      } as any,
      { providers: {} } as any,
    );
    expect(streams.map((stream) => stream.name)).toEqual(["L/欧乐"]);
  });

  it("falls back to the last free episode when the number is out of range", async () => {
    axiosGet.mockResolvedValue(detailFixture);
    const streams = await scraper.getStreams(
      {
        id: "85005:1:99",
        oleId: "85005",
        title: "再次奔向你",
        year: 2026,
        type: "series",
        season: 1,
        episode: 99,
      } as any,
      { providers: {} } as any,
    );
    expect(streams[0]?.url).toBe("https://cdn.test/ep2/master.m3u8");
  });

  it("serves nothing without an id and no search hit", async () => {
    axiosGet.mockResolvedValue(searchFixture);
    const streams = await scraper.getStreams(
      {
        id: "tt123",
        title: "不存在的东西",
        year: 2001,
        type: "series",
        season: 1,
        episode: 1,
      } as any,
      { providers: {} } as any,
    );
    expect(streams).toEqual([]);
  });

  it("searches the title and streams only the row that matches it", async () => {
    // Route by endpoint: search rows feed the target pick, the detail
    // fixture feeds the stream generation
    axiosGet.mockImplementation((...args: unknown[]) => {
      const url = args[0] as string;
      return Promise.resolve(
        url.includes("/index/search/") ? searchFixture : detailFixture,
      );
    });
    const streams = await scraper.getStreams(
      {
        // No oleId: the target comes from the title search
        id: "tt456:1:2",
        title: "某剧集",
        year: 2026,
        type: "series",
        season: 1,
        episode: 2,
      } as any,
      { providers: {} } as any,
    );
    expect(streams).toHaveLength(1);
    // search → detail: the matched row's vod id drove the detail lookup
    const detailUrl = (axiosGet.mock.calls[1]?.[0] ?? "") as string;
    expect(detailUrl).toContain("/v1/pub/vod/detail/10/true?");
  });

  it("matches a localized original title against its own search rows", async () => {
    axiosGet.mockImplementation((...args: unknown[]) => {
      const url = String(args[0]);
      if (url.includes("/index/search/")) {
        const decoded = decodeURIComponent(url);
        return Promise.resolve(
          decoded.includes("古乐风华录")
            ? {
                code: 0,
                msg: "ok",
                data: {
                  total: 1,
                  data: [
                    {
                      type: "vod",
                      total: 1,
                      list: [
                        {
                          id: 87910,
                          typeId1: 2,
                          name: "古乐风华录",
                          pic: "p.jpg",
                          vip: false,
                        },
                      ],
                    },
                  ],
                },
              }
            : { code: 0, msg: "ok", data: { total: 0, data: [] } },
        );
      }
      return Promise.resolve(detailFixture);
    });
    const streams = await scraper.getStreams(
      {
        id: "tt36596607:1:1",
        title: "The Melody of Love",
        originalTitle: "古乐风华录",
        year: 2026,
        type: "series",
        season: 1,
        episode: 1,
      } as any,
      { providers: {} } as any,
    );
    expect(streams).toHaveLength(1);
    const detailCall = axiosGet.mock.calls.find(([url]) =>
      String(url).includes("/v1/pub/vod/detail/"),
    );
    expect(String(detailCall?.[0])).toContain("/v1/pub/vod/detail/87910/true");
  });

  it("streams nothing when no search row matches the requested title", async () => {
    axiosGet.mockResolvedValue(searchFixture);
    const streams = await scraper.getStreams(
      {
        // The live failure shape: the provider search returns lookalike
        // keyword rows only — taking row [0] streamed a different show
        id: "tt33057229",
        title: "雪落长河",
        originalTitle: "A River snowed Under",
        year: 2025,
        type: "series",
        season: 1,
        episode: 1,
      } as any,
      { providers: {} } as any,
    );
    expect(streams).toEqual([]);
    // Only the two searches ran — no detail/play chain off a wrong row
    expect(axiosGet).toHaveBeenCalledTimes(2);
    expect(String(axiosGet.mock.calls[0]?.[0])).toContain("/v1/pub/index/search/");
    expect(String(axiosGet.mock.calls[1]?.[0])).toContain("/v1/pub/index/search/");
  });
});

describe("getDetail", () => {
  it("rejects non-numeric ids before they reach the api path", async () => {
    await expect(
      scraper.getDetail("../evil", { providers: {} } as any),
    ).rejects.toThrow("Invalid ole id");
    expect(axiosGet).not.toHaveBeenCalled();
  });
});

describe("getSubtitles", () => {
  it("returns no tracks (subtitles are hardcoded upstream)", async () => {
    expect(await scraper.getSubtitles({} as any)).toEqual([]);
  });
});

describe("read failover across hosts", () => {
  const dead = OLE_DEFAULT_MIRRORS[0]!;
  const live = OLE_DEFAULT_MIRRORS[1]!;
  const config = { providers: {} } as any;

  it("serves catalog, search and meta from the next host", async () => {
    axiosGet.mockImplementation((...args: unknown[]) => {
      const url = String(args[0]);
      if (url.startsWith(dead)) return Promise.resolve(null);
      if (url.includes("/v1/pub/vod/list/")) {
        return Promise.resolve(listFixture);
      }
      if (url.includes("/v1/pub/index/search/")) {
        return Promise.resolve(searchFixture);
      }
      if (url.includes("/v1/pub/vod/detail/")) {
        return Promise.resolve(detailFixture);
      }
      return Promise.resolve(null);
    });

    const catalog = await scraper.getCatalog(
      { id: "ole.series.TVSeries", type: "series", extra: { skip: 0 } } as any,
      config,
    );
    expect(catalog.map((meta) => meta.id)).toEqual(["ole:84191"]);

    const search = await scraper.searchCatalog(
      { type: "series", extra: { search: "某" } } as any,
      config,
    );
    expect(search.map((meta) => meta.id)).toEqual(["ole:10"]);

    const meta = await scraper.getMeta(
      {
        id: "tt99000020",
        title: "某剧集",
        year: 2026,
        type: "series",
      } as any,
      "series",
      config,
    );
    expect(meta?.id).toBe("ole:85005");
    expect(meta?.videos?.map((video) => video.episode)).toEqual([1, 2]);

    const urls = axiosGet.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.startsWith(dead))).toBe(true);
    expect(urls.some((url) => url.startsWith(live))).toBe(true);
  });

  it("keeps detail errors and empty results when every host fails", async () => {
    axiosGet.mockResolvedValue(null);
    await expect(scraper.getDetail("85005", config)).rejects.toMatchObject({
      name: "[OLE] Detail Error",
    });
    expect(
      await scraper.getCatalog(
        { id: "ole.series.TVSeries", type: "series", extra: { skip: 0 } } as any,
        config,
      ),
    ).toEqual([]);
  });
});