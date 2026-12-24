import { providerSourceUrls } from "../service/source-resolver.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { KisskhScraper } from "./kisskh.js";
import { Provider } from "../utils/config.js";
import { KisskhDetailError, RateLimitError } from "../utils/error.js";
import { tmdb } from "./tmdb.js";
const KISSKH_DEFAULT_MIRRORS = providerSourceUrls(Provider.KISSKH);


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
    getSubtitlesJoinProvider: vi.fn(async () => []),
    upsertSubtitles: vi.fn(),
  };
});

// Route mocked upstreams by URL: one getStreams run fires the token script
// chain, the series detail and the episode endpoint through axiosGet
function routeAxios(routes: [string, unknown][]) {
  axiosGet.mockImplementation((...args: unknown[]) => {
    const url = args[0] as string;
    const hit = routes.find(([fragment]) => url.includes(fragment));
    return Promise.resolve(hit ? hit[1] : null);
  });
}

const { tmdbEnabled } = vi.hoisted(() => ({
  tmdbEnabled: vi.fn(() => false),
}));
vi.mock("./tmdb.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./tmdb.js")>();
  return { ...actual, isTmdbEnabled: () => tmdbEnabled() };
});
// dotenv loads the developer's .env, whose real key would send searchDetail
// to the network — pin the poster search off so these tests stay offline
const searchDetail = vi.spyOn(tmdb, "searchDetail");
// The type gate consults verifyType per title; the spy decides verdicts
// (null keeps the item) without touching isTmdbEnabled
const verifyType = vi.spyOn(tmdb, "verifyType");

// Raw List rows as upstream serves them: pre-premiere shows carry a
// "Coming <date>" label, live ones a blank/whitespace one (or none)
const catalogFixture = {
  data: [
    {
      id: 13795,
      title: "100 Days of Deception (2026)",
      episodesCount: 1,
      thumbnail: "https://img/a.jpg",
      label: " Coming Oct 10",
    },
    {
      id: 13907,
      title: "The Lament of Autumn (2026)",
      episodesCount: 4,
      thumbnail: "https://img/b.jpg",
      label: "Coming Oct 11",
    },
    {
      id: 13632,
      title: "Take Charge of My Heart (2026)",
      episodesCount: 10,
      thumbnail: "https://img/c.jpg",
      label: "",
    },
    {
      id: 13826,
      title: "Shadow Punisher (2026)",
      episodesCount: 20,
      thumbnail: "https://img/d.jpg",
      label: " ",
    },
    {
      id: 12178,
      title: "Beyond Time's Gaze",
      episodesCount: 43,
      thumbnail: "https://img/e.jpg",
    },
  ],
};

const searchFixture = [
  {
    id: 13907,
    title: "The Lament of Autumn (2026)",
    episodesCount: 4,
    thumbnail: "https://img/b.jpg",
    label: "Coming Oct 11",
  },
  {
    id: 13632,
    title: "Take Charge of My Heart (2026)",
    episodesCount: 10,
    thumbnail: "https://img/c.jpg",
    label: " ",
  },
];

const scraper = new KisskhScraper(Provider.KISSKH);

beforeEach(() => {
  axiosGet.mockReset();
  dbGetContentByProviderId.mockResolvedValue(undefined);
  dbGetProviderContent.mockResolvedValue(undefined);
  dbUpsertStream.mockReset();
  dbUpsertProviderContent.mockReset();
  tmdbEnabled.mockReturnValue(false);
  searchDetail.mockReset();
  searchDetail.mockResolvedValue(null);
  verifyType.mockReset();
  verifyType.mockResolvedValue(null);
});

describe("getCatalog", () => {
  it("drops Coming-labeled rows and keeps blank-labeled ones", async () => {
    axiosGet.mockResolvedValue(catalogFixture);
    const metas = await scraper.getCatalog(
      {
        id: "kisskh.series.TVSeries",
        type: "series",
        extra: { skip: 0 },
      } as any,
      { providers: {} } as any,
    );
    expect(metas.map((meta) => meta.id)).toEqual([
      "kisskh:13632",
      "kisskh:13826",
      "kisskh:12178",
    ]);
    const url = (axiosGet.mock.calls[0]?.[0] ?? "") as string;
    expect(url).toContain(
      `${KISSKH_DEFAULT_MIRRORS[0]}/api/DramaList/List?page=1`,
    );
  });
});

describe("getCatalog type gate", () => {
  it("drops items whose TMDB-verified type contradicts the row, keeps unsure ones", async () => {
    axiosGet.mockResolvedValue({
      data: [
        {
          id: 1,
          title: "Agreeing Drama",
          episodesCount: 16,
          thumbnail: "https://img/a.jpg",
          label: "",
        },
        {
          id: 2,
          title: "Secretly a Movie",
          episodesCount: 3,
          thumbnail: "https://img/b.jpg",
          label: "",
        },
        {
          id: 3,
          title: "Unknown to TMDB",
          episodesCount: 8,
          thumbnail: "https://img/c.jpg",
          label: "",
        },
      ],
    });
    verifyType.mockImplementation(async (title: string) =>
      title === "Secretly a Movie"
        ? "movie"
        : title === "Agreeing Drama"
          ? "series"
          : null,
    );
    const metas = await scraper.getCatalog(
      {
        id: "kisskh.series.TVSeries",
        type: "series",
        extra: { skip: 0 },
      } as any,
      { providers: {} } as any,
    );
    expect(metas.map((meta) => meta.id)).toEqual(["kisskh:1", "kisskh:3"]);
  });
});

describe("searchCatalog", () => {
  it("hides Coming-labeled titles from search too", async () => {
    axiosGet.mockResolvedValue(searchFixture);
    const metas = await scraper.searchCatalog(
      { type: "series", extra: { search: "heart" } } as any,
      { providers: {} } as any,
    );
    expect(metas.map((meta) => meta.id)).toEqual(["kisskh:13632"]);
  });

  it("lets a TMDB verdict override the episode-count guess", async () => {
    axiosGet.mockResolvedValue([
      {
        id: 5,
        title: "One Part Movie",
        episodesCount: 1,
        thumbnail: "https://img/e.jpg",
        label: "",
      },
      {
        id: 6,
        title: "Multi Part Movie",
        episodesCount: 3,
        thumbnail: "https://img/f.jpg",
        label: "",
      },
    ]);
    verifyType.mockImplementation(async (title: string) =>
      title === "Multi Part Movie" ? "movie" : null,
    );
    const metas = await scraper.searchCatalog(
      { type: "movie", extra: { search: "movie" } } as any,
      { providers: {} } as any,
    );
    // "Multi Part Movie" fails the ==1 guess but the verdict keeps it;
    // "One Part Movie" has no verdict and rides the guess
    expect(metas.map((meta) => meta.id)).toEqual(["kisskh:5", "kisskh:6"]);
  });

  it("drops a search hit whose verdict contradicts the tab", async () => {
    axiosGet.mockResolvedValue([
      {
        id: 7,
        title: "Series in the Movie Tab",
        episodesCount: 40,
        thumbnail: "https://img/g.jpg",
        label: "",
      },
    ]);
    verifyType.mockResolvedValue("series");
    const metas = await scraper.searchCatalog(
      { type: "movie", extra: { search: "series" } } as any,
      { providers: {} } as any,
    );
    expect(metas).toEqual([]);
  });
});

// Shaped like the live upstream: episodes carry id/number/sub, and kisskh
// also lists episodes before they air — episode 3 here is the unaired one
const seriesDetail = {
  id: "14166",
  thumbnail: "https://img/a.jpg",
  title: "River of No Return (2026)",
  country: "China",
  description: "",
  episodesCount: 3,
  releaseDate: "2026-11-20T09:11:33",
  episodes: [
    { id: 229837, number: 1, sub: 5 },
    { id: 229916, number: 2, sub: 5 },
    { id: 230007, number: 3, sub: 0 },
  ],
};

const movieDetail = {
  id: "12905",
  thumbnail: "https://img/b.jpg",
  title: "Colony (2026)",
  country: "China",
  description: "",
  episodesCount: 1,
  releaseDate: "2026-01-01T00:00:00",
  episodes: [{ id: 219935, number: 1, sub: 0 }],
};

// Episode endpoint answers (content-type image/png, body JSON): Type 1 is
// media, Type 2 marks the pre-air countdown widget served as the "Video"
const episodeStream = {
  Video: "//cdn.test/hls/ep.m3u8",
  Video_tmp: "",
  ThirdParty: null,
  Type: 1,
  id: null,
  dataSaver: null,
};

const countdownStream = {
  Video: "//www.tickcounter.com/widget/countdown/10855855",
  Video_tmp: "",
  ThirdParty: null,
  Type: 2,
  id: null,
  dataSaver: null,
};

const tokenRoutes: [string, unknown][] = [
  ["/index.html", `<html><head><script src="common.js?v=1"></script></head></html>`],
  ["common.js", `function _0x54b991() { return "test-token"; }`],
];

describe("getMeta", () => {
  it("resolves an imdb content id through title search before loading detail", async () => {
    routeAxios([
      [
        "/api/DramaList/Search",
        [
          {
            id: 14166,
            title: "River of No Return (2026)",
            episodesCount: 3,
            thumbnail: "https://img/a.jpg",
            label: "",
          },
        ],
      ],
      ["/api/DramaList/Drama/14166", seriesDetail],
    ]);
    const meta = await scraper.getMeta(
      {
        id: "tt99000001",
        title: "River of No Return (2026)",
        year: 2026,
        type: "series",
      } as any,
      "series",
      { providers: {} } as any,
    );
    expect(meta?.id).toBe("kisskh:14166");
    expect(meta?.videos?.map((video) => video.id)).toEqual([
      "kisskh:14166:1:1",
      "kisskh:14166:1:2",
      "kisskh:14166:1:3",
    ]);
    const urls = axiosGet.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes("/api/DramaList/Search"))).toBe(true);
    expect(
      urls.some((url) => url.includes("/api/DramaList/Drama/14166")),
    ).toBe(true);
  });

  it("returns null without fetching detail when the title has no match", async () => {
    routeAxios([["/api/DramaList/Search", []]]);
    const meta = await scraper.getMeta(
      {
        id: "tt99000002",
        title: "Missing Show",
        year: 2026,
        type: "series",
      } as any,
      "series",
      { providers: {} } as any,
    );
    expect(meta).toBeNull();
    const urls = axiosGet.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes("/api/DramaList/Drama"))).toBe(false);
  });
});

describe("getStreams", () => {
  it("returns the episode stream for a Type 1 answer", async () => {
    routeAxios([
      ...tokenRoutes,
      ["/api/DramaList/Drama/14166", seriesDetail],
      ["/api/DramaList/Episode/229837", episodeStream],
    ]);
    const streams = await scraper.getStreams(
      {
        id: "kisskh:14166:1:1",
        kisskhId: "14166",
        title: "River of No Return (2026)",
        type: "series",
        season: 1,
        episode: 1,
      } as any,
      { providers: {} } as any,
    );
    expect(streams).toHaveLength(1);
    // _fixUrl upgrades the protocol-relative url to https
    expect(streams[0]?.url).toBe("https://cdn.test/hls/ep.m3u8");
    expect(streams[0]?.name).toBe("L/kisskh");
    expect(streams[0]?.description).toBe("S01E01");
    expect(streams[0]?.behaviorHints?.bingeGroup).toBe("L/kisskh");
  });

  it("hides deployment labels behind the provider display name", async () => {
    routeAxios([
      ["/index.html", `<html><head><script src="common.js"></script></head></html>`],
      ["common.js", `function _0x54b991() { return "test-token"; }`],
      ["/api/DramaList/Drama/14166", seriesDetail],
      ["/api/DramaList/Episode/229916", episodeStream],
    ]);
    const streams = await scraper.getStreams(
      {
        id: "kisskh:14166:1:2:fallback",
        kisskhId: "14166",
        title: "River of No Return (2026)",
        type: "series",
        season: 1,
        episode: 2,
      } as any,
      { providers: {} } as any,
    );
    expect(streams[0]?.name).toBe("L/kisskh");
    expect(streams[0]?.behaviorHints?.bingeGroup).toBe("L/kisskh");
  });

  it("lists every deployment source and dedupes identical urls without labels", async () => {
    const mirrorA = "https://mirror-a.test";
    const mirrorB = "https://mirror-b.test";
    const makeStream = (host: string) => ({
      Video: `//${host}/hls/ep.m3u8`,
      Video_tmp: "",
      ThirdParty: null,
      Type: 1,
      id: null,
      dataSaver: null,
    });
    axiosGet.mockImplementation((...args: unknown[]) => {
      const url = String(args[0]);
      const host = url.startsWith(mirrorA) ? "cdn-a.test" : "cdn-b.test";
      if (url.includes("/index.html")) {
        return Promise.resolve(
          `<html><head><script src="common.js"></script></head></html>`,
        );
      }
      if (url.includes("common.js")) {
        return Promise.resolve(
          `function _0x54b991() { return "test-token"; }`,
        );
      }
      if (url.includes("/api/DramaList/Drama/14166")) {
        return Promise.resolve(seriesDetail);
      }
      if (url.includes("/api/DramaList/Episode/229837")) {
        return Promise.resolve(makeStream(host));
      }
      return Promise.resolve(null);
    });
    const config = { providers: {} } as any;
    const streams = await scraper.getStreams(
      {
        id: "kisskh:multi:14166",
        kisskhId: "14166",
        title: "River of No Return (2026)",
        type: "series",
        season: 1,
        episode: 1,
      } as any,
      config,
    );
    expect(streams.map((stream) => [stream.name, stream.url])).toEqual([
      ["L/kisskh", "https://cdn-a.test/hls/ep.m3u8"],
      ["L/kisskh", "https://cdn-b.test/hls/ep.m3u8"],
    ]);
  });

  it("returns a movie stream for a Type 1 answer too", async () => {
    routeAxios([
      ...tokenRoutes,
      ["/api/DramaList/Drama/12905", movieDetail],
      ["/api/DramaList/Episode/219935", episodeStream],
    ]);
    const streams = await scraper.getStreams(
      {
        id: "kisskh:12905:1:1",
        kisskhId: "12905",
        title: "Colony (2026)",
        type: "movie",
        episode: 1,
      } as any,
      { providers: {} } as any,
    );
    expect(streams).toHaveLength(1);
    expect(streams[0]?.url).toBe("https://cdn.test/hls/ep.m3u8");
  });

  it("falls back to the original title when the display title has no match", async () => {
    axiosGet.mockImplementation((...args: unknown[]) => {
      const url = String(args[0]);
      if (url.includes("/api/DramaList/Search")) {
        const decoded = decodeURIComponent(url);
        return Promise.resolve(
          decoded.includes("古乐风华录")
            ? [
                {
                  id: 14166,
                  title: "古乐风华录",
                  episodesCount: 3,
                  thumbnail: "https://img/a.jpg",
                  label: "",
                },
              ]
            : [],
        );
      }
      const routes: [string, unknown][] = [
        ...tokenRoutes,
        ["/api/DramaList/Drama/14166", seriesDetail],
        ["/api/DramaList/Episode/229837", episodeStream],
      ];
      const hit = routes.find(([fragment]) => url.includes(fragment));
      return Promise.resolve(hit ? hit[1] : null);
    });
    const streams = await scraper.getStreams(
      {
        id: "tt36596607:1:1",
        title: "The Melody of Love",
        originalTitle: "古乐风华录",
        type: "series",
        season: 1,
        episode: 1,
      } as any,
      { providers: {} } as any,
    );
    expect(streams).toHaveLength(1);
    expect(streams[0]?.url).toBe("https://cdn.test/hls/ep.m3u8");
  });

  it("returns no stream when the episode is the pre-air countdown", async () => {
    routeAxios([
      ...tokenRoutes,
      ["/api/DramaList/Drama/14166", seriesDetail],
      ["/api/DramaList/Episode/230007", countdownStream],
    ]);
    const streams = await scraper.getStreams(
      {
        id: "kisskh:14166:1:3",
        kisskhId: "14166",
        title: "River of No Return (2026)",
        type: "series",
        season: 1,
        episode: 3,
      } as any,
      { providers: {} } as any,
    );
    expect(streams).toEqual([]);
  });

  it("keeps streaming answers that carry no Type at all", async () => {
    routeAxios([
      ...tokenRoutes,
      ["/api/DramaList/Drama/14166", seriesDetail],
      [
        "/api/DramaList/Episode/229916",
        { Video: "//cdn.test/hls/ep2.m3u8", Video_tmp: "" },
      ],
    ]);
    const streams = await scraper.getStreams(
      {
        id: "kisskh:14166:1:2",
        kisskhId: "14166",
        title: "River of No Return (2026)",
        type: "series",
        season: 1,
        episode: 2,
      } as any,
      { providers: {} } as any,
    );
    expect(streams.map((stream) => stream.url)).toEqual([
      "https://cdn.test/hls/ep2.m3u8",
    ]);
  });
});

describe("read failover across mirrors", () => {
  const dead = KISSKH_DEFAULT_MIRRORS[0]!;
  const live = KISSKH_DEFAULT_MIRRORS[1]!;
  const config = { providers: {} } as any;

  it("serves catalog, search, meta and subtitles from the next mirror", async () => {
    axiosGet.mockImplementation((...args: unknown[]) => {
      const url = String(args[0]);
      if (url.startsWith(dead)) return Promise.resolve(null);
      if (url.includes("/api/DramaList/List")) return Promise.resolve(catalogFixture);
      if (url.includes("/api/DramaList/Search")) {
        return Promise.resolve([
          {
            id: 14166,
            title: "River of No Return (2026)",
            episodesCount: 3,
            thumbnail: "https://img/a.jpg",
            label: "",
          },
        ]);
      }
      if (url.includes("/api/DramaList/Drama/14166")) {
        return Promise.resolve(seriesDetail);
      }
      if (url.includes("/index.html")) {
        return Promise.resolve(
          `<html><head><script src="common.js"></script></head></html>`,
        );
      }
      if (url.includes("common.js")) {
        return Promise.resolve(
          `function _0x54b991() { return "test-token"; }`,
        );
      }
      if (url.includes("/api/Sub/229837")) {
        return Promise.resolve([
          {
            src: "https://cdn.test/sub.vtt",
            label: "English",
            land: "en",
            default: true,
          },
        ]);
      }
      if (url.includes("/api/DramaList/Episode/229837")) {
        return Promise.resolve(episodeStream);
      }
      return Promise.resolve(null);
    });

    const metas = await scraper.getCatalog(
      { id: "kisskh.series.TVSeries", type: "series", extra: { skip: 0 } } as any,
      config,
    );
    expect(metas.length).toBeGreaterThan(0);

    const search = await scraper.searchCatalog(
      { type: "series", extra: { search: "River" } } as any,
      config,
    );
    expect(search.map((meta) => meta.id)).toContain("kisskh:14166");

    const meta = await scraper.getMeta(
      {
        id: "tt99000010",
        title: "River of No Return (2026)",
        year: 2026,
        type: "series",
      } as any,
      "series",
      config,
    );
    expect(meta?.videos?.map((video) => video.id)).toEqual([
      "kisskh:14166:1:1",
      "kisskh:14166:1:2",
      "kisskh:14166:1:3",
    ]);

    const subtitles = await scraper.getSubtitles(
      {
        id: "kisskh:14166:1:1",
        kisskhId: "14166",
        title: "River of No Return (2026)",
        type: "series",
        season: 1,
        episode: 1,
      } as any,
      config,
    );
    expect(subtitles).toHaveLength(1);
    expect(subtitles[0]?.url).toBe("https://cdn.test/sub.vtt");

    const streams = await scraper.getStreams(
      {
        id: "kisskh:failover:14166",
        kisskhId: "14166",
        title: "River of No Return (2026)",
        type: "series",
        season: 1,
        episode: 1,
      } as any,
      config,
    );
    expect(streams.map((stream) => stream.url)).toEqual([
      "https://cdn.test/hls/ep.m3u8",
    ]);

    const urls = axiosGet.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.startsWith(dead))).toBe(true);
    expect(urls.some((url) => url.startsWith(live))).toBe(true);
  });

  it("keeps detail errors and empty results when every mirror fails", async () => {
    axiosGet.mockResolvedValue(null);
    await expect(scraper.getDetail("14166", config)).rejects.toBeInstanceOf(
      KisskhDetailError,
    );
    expect(
      await scraper.getCatalog(
        { id: "kisskh.series.TVSeries", type: "series", extra: { skip: 0 } } as any,
        config,
      ),
    ).toEqual([]);
    expect(await scraper.searchContent("River", "series", undefined, undefined, false, config)).toEqual([]);
  });

  it("continues past a rate-limited mirror and propagates when all are limited", async () => {
    axiosGet.mockImplementation((...args: unknown[]) => {
      const url = String(args[0]);
      if (url.startsWith(dead)) return Promise.reject(new RateLimitError(url));
      if (url.includes("/api/DramaList/Drama/14166")) {
        return Promise.resolve(seriesDetail);
      }
      return Promise.resolve(null);
    });
    const detail = await scraper.getDetail("14166", config);
    expect(detail.id).toBe("14166");

    axiosGet.mockRejectedValue(new RateLimitError("limited"));
    await expect(scraper.getDetail("14166", config)).rejects.toBeInstanceOf(
      RateLimitError,
    );
  });
});