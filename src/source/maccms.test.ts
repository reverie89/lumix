import { providerSourceUrls } from "../service/source-resolver.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  decodeMaccmsTargets,
  encodeMaccmsTargets,
  extractShareM3u8,
  MaccmsScraper,
  maccmsVariantLabel,
  parseMaccmsEpisodeNumber,
  parseMaccmsPlaylist,
  pickMaccmsEpisodeCandidates,
} from "./maccms.js";
import { Provider } from "../utils/config.js";
import { createHlsProxyPath } from "../utils/domain.js";
import { isDirectM3u8Url } from "../utils/format.js";
const MACCMS_DEFAULT_MIRRORS = providerSourceUrls(Provider.MACCMS);

const adBlockEnabled = vi.hoisted(() => vi.fn(() => true));
vi.mock("../service/source-resolver.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../service/source-resolver.js")>();
  return {
    ...actual,
    maccmsAdBlockEnabled: () => adBlockEnabled(),
  };
});

const proxyPath = createHlsProxyPath;


const axiosGet = vi.hoisted(() =>
  vi.fn((..._args: unknown[]) => null as unknown),
);
vi.mock("../utils/axios.js", () => ({
  axiosGet: (...args: unknown[]) => axiosGet(...args),
}));

const upsertProviderContent = vi.fn();
const upsertStream = vi.fn();
const getProviderContentById = vi.fn();
const getStreamsJoinProvider = vi.hoisted(() =>
  vi.fn(async (..._args: unknown[]): Promise<unknown[]> => []),
);
vi.mock("../db/queries.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../db/queries.js")>();
  return {
    ...actual,
    getStreamsJoinProvider: (...args: unknown[]) =>
      getStreamsJoinProvider(...args),
    getProviderContentById: (id: string) => getProviderContentById(id),
    upsertProviderContent: (row: unknown) => upsertProviderContent(row),
    upsertStream: (rows: unknown) => upsertStream(rows),
  };
});

const { tmdbEnabled } = vi.hoisted(() => ({
  tmdbEnabled: vi.fn(() => false),
}));
vi.mock("./tmdb.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./tmdb.js")>();
  return { ...actual, isTmdbEnabled: () => tmdbEnabled() };
});

const searchFixture = {
  code: 1,
  list: [
    { vod_id: 61807, vod_name: "巨塔之后国语" },
    { vod_id: 61808, vod_name: "巨塔之后粤语" },
  ],
};

const directUrl = "https://play.cdn.test/20250827/SBk7BEnE/index.m3u8";
const detailFixture = {
  code: 1,
  list: [
    {
      vod_id: 61807,
      vod_name: "巨塔之后国语",
      vod_play_from: "group-a$$$group-b",
      vod_play_url: `第01集$${directUrl}#第02集$https://play.cdn.test/ep2/index.m3u8$$$第01集$https://share.cdn.test/share/abc`,
    },
  ],
};

const shareDetailFixture = {
  code: 1,
  list: [
    {
      vod_id: 109289,
      vod_name: "巨塔之后国语",
      vod_play_from: "group-a",
      vod_play_url:
        "第01集$https://share.cdn.test/share/a5fdfa672284da6bf4f4326e2b3698bd",
    },
  ],
};

const shareHtml = `<script>
var main = "/20250827/5119_d2762cd7/index.m3u8?sign=261d10b36dba3132294b5ecb758b7f6a";
</script>`;

// Route mocked upstreams by URL fragment.
function routeAxios(routes: [string, unknown][]) {
  axiosGet.mockImplementation((...args: unknown[]) => {
    const url = String(args[0]);
    const hit = routes.find(([fragment]) => url.includes(fragment));
    return Promise.resolve(hit ? hit[1] : null);
  });
}

const scraper = new MaccmsScraper(Provider.MACCMS);

beforeEach(() => {
  axiosGet.mockReset();
  upsertProviderContent.mockReset();
  upsertStream.mockReset();
  getProviderContentById.mockReset();
  getProviderContentById.mockResolvedValue(undefined);
  getStreamsJoinProvider.mockReset();
  getStreamsJoinProvider.mockResolvedValue([]);
  tmdbEnabled.mockReturnValue(false);
  adBlockEnabled.mockReset();
  adBlockEnabled.mockReturnValue(true);
});

describe("parseMaccmsEpisodeNumber", () => {
  it("maps Chinese and numeric episode labels to numbers", () => {
    expect(parseMaccmsEpisodeNumber("第01集")).toBe(1);
    expect(parseMaccmsEpisodeNumber("第1集完结")).toBe(1);
    expect(parseMaccmsEpisodeNumber("第 25 集")).toBe(25);
    expect(parseMaccmsEpisodeNumber("EP02")).toBe(2);
    expect(parseMaccmsEpisodeNumber("03")).toBe(3);
    expect(parseMaccmsEpisodeNumber("正片")).toBeNull();
  });
});

describe("parseMaccmsPlaylist", () => {
  it("splits the source and episode groups", () => {
    const groups = parseMaccmsPlaylist(
      "m3u8$$$share",
      `第01集$https://cdn.test/1.m3u8#第02集$https://cdn.test/2.m3u8$$$正片$https://share.test/a`,
    );
    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({
      name: "m3u8",
      episodes: [
        { title: "第01集", url: "https://cdn.test/1.m3u8", number: 1 },
        { title: "第02集", url: "https://cdn.test/2.m3u8", number: 2 },
      ],
    });
    expect(groups[1]?.episodes[0]).toMatchObject({
      title: "正片",
      url: "https://share.test/a",
      number: 1,
    });
  });

  it("handles a bare URL entry and missing play_from", () => {
    const groups = parseMaccmsPlaylist(undefined, "https://cdn.test/1.m3u8");
    expect(groups).toEqual([
      {
        name: "group-1",
        episodes: [
          { title: "第1集", url: "https://cdn.test/1.m3u8", number: 1 },
        ],
      },
    ]);
  });
});

describe("extractShareM3u8", () => {
  it("resolves the relative main playlist against the page origin", () => {
    expect(
      extractShareM3u8(
        shareHtml,
        "https://share.cdn.test/share/a5fdfa672284da6bf4f4326e2b3698bd",
      ),
    ).toBe(
      "https://share.cdn.test/20250827/5119_d2762cd7/index.m3u8?sign=261d10b36dba3132294b5ecb758b7f6a",
    );
  });

  it("falls back to any quoted m3u8 and rejects pages without one", () => {
    expect(
      extractShareM3u8(
        `<script>const play = "https://cdn.test/play.m3u8?x=1";</script>`,
        "https://share.test/page",
      ),
    ).toBe("https://cdn.test/play.m3u8?x=1");
    expect(extractShareM3u8("<html>no player</html>", "https://share.test")).toBeNull();
  });
});

describe("isDirectM3u8Url / target encoding", () => {
  it("recognizes m3u8 paths and ignores queries", () => {
    expect(isDirectM3u8Url("https://cdn.test/a/index.m3u8?sign=x")).toBe(true);
    expect(isDirectM3u8Url("https://cdn.test/share/abc")).toBe(false);
  });

  it("round-trips base, vod id, source and variant label", () => {
    const target = {
      base: MACCMS_DEFAULT_MIRRORS[0]!,
      id: "61807",
      source: "A",
      label: "国语",
    };
    const encoded = encodeMaccmsTargets([target]);
    expect(decodeMaccmsTargets(encoded)).toEqual([target]);
    expect(decodeMaccmsTargets("not-a-target")).toBeNull();
    expect(
      decodeMaccmsTargets(
        encodeMaccmsTargets([
          { base: MACCMS_DEFAULT_MIRRORS[0]!, id: "bad id!", source: "x" },
        ]),
      ),
    ).toBeNull();
  });
});

describe("maccmsVariantLabel", () => {
  it("derives the language suffix from the matched row title", () => {
    expect(
      maccmsVariantLabel("巨塔之后国语", ["The Queen of Castle", "巨塔之后"]),
    ).toBe("国语");
    expect(
      maccmsVariantLabel("巨塔之后粤语", ["The Queen of Castle", "巨塔之后"]),
    ).toBe("粤语");
    expect(maccmsVariantLabel("巨塔之后 (粤语)", ["巨塔之后"])).toBe("粤语");
    expect(maccmsVariantLabel("巨塔之后", ["巨塔之后"])).toBeUndefined();
  });
});

describe("pickMaccmsEpisodeCandidates", () => {
  it("prefers direct m3u8 groups and falls back to the last episode", () => {
    const groups = parseMaccmsPlaylist(
      "share$$$m3u8",
      "第01集$https://share.test/a#第02集$https://share.test/b$$$第01集$https://cdn.test/1.m3u8#第02集$https://cdn.test/2.m3u8",
    );
    const candidates = pickMaccmsEpisodeCandidates(groups, 99);
    expect(candidates.map(({ episode }) => episode.url)).toEqual([
      "https://cdn.test/2.m3u8",
      "https://share.test/b",
    ]);
  });
});

describe("getStreams", () => {
  const base = MACCMS_DEFAULT_MIRRORS[0]!;

  it("returns the matched title's direct m3u8 stream", async () => {
    routeAxios([
      ["ac=search", searchFixture],
      ["ac=detail", detailFixture],
    ]);
    const streams = await scraper.getStreams(
      {
        id: "tt33057229",
        imdbId: "tt33057229",
        title: "巨塔之后",
        year: 2025,
        type: "series",
        season: 1,
        episode: 1,
      } as any,
      { providers: {} } as any,
    );
    expect(streams).toHaveLength(1);
    expect(streams[0]?.url).toBe(proxyPath(directUrl));
    // Provider row exists before the stream row (streams FK provider_content)
    expect(upsertProviderContent).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "maccms:tt33057229",
        provider: "maccms",
      }),
    );
    expect(upsertProviderContent.mock.invocationCallOrder[0]).toBeLessThan(
      upsertStream.mock.invocationCallOrder[0]!,
    );
    expect(upsertStream).toHaveBeenCalledWith([
      expect.objectContaining({
        providerContentId: "maccms:tt33057229",
        episode: "1",
        url: directUrl,
      }),
    ]);
  });

  it("returns direct upstream URLs when the sources.yaml ad block toggle is off", async () => {
    adBlockEnabled.mockReturnValue(false);
    routeAxios([
      ["ac=search", searchFixture],
      ["ac=detail", detailFixture],
    ]);
    const streams = await scraper.getStreams(
      {
        id: "tt33057243",
        imdbId: "tt33057243",
        title: "巨塔之后",
        year: 2025,
        type: "series",
        season: 1,
        episode: 1,
      } as any,
      { providers: {} } as any,
    );
    expect(streams[0]?.url).toBe(directUrl);
    expect(upsertStream).toHaveBeenCalledWith([
      expect.objectContaining({ url: directUrl }),
    ]);
  });

  it("wraps DB-replayed MacCMS stream URLs and respects the sources.yaml toggle", async () => {
    getStreamsJoinProvider.mockResolvedValue([
      {
        stream: {
          url: directUrl,
          source: null,
          label: null,
          season: "1",
          updatedAt: new Date(),
          ttl: 60 * 1000,
        },
        provider_content: {
          provider: "maccms",
          title: "巨塔之后",
          year: 2025,
        },
      },
    ]);
    const on = await scraper.getStreams(
      {
        id: "tt33057244",
        title: "巨塔之后",
        year: 2025,
        type: "series",
        season: 1,
        episode: 1,
      } as any,
      { providers: {} } as any,
    );
    expect(on[0]?.url).toBe(proxyPath(directUrl));
    expect(axiosGet).not.toHaveBeenCalled();

    adBlockEnabled.mockReturnValue(false);
    const off = await scraper.getStreams(
      {
        id: "tt33057245",
        title: "巨塔之后",
        year: 2025,
        type: "series",
        season: 1,
        episode: 1,
      } as any,
      { providers: {} } as any,
    );
    expect(off[0]?.url).toBe(directUrl);
  });

  it("searches the bases in order and uses the base that matched for detail", async () => {
    const first = MACCMS_DEFAULT_MIRRORS[0]!;
    const second = MACCMS_DEFAULT_MIRRORS[1]!;
    axiosGet.mockImplementation((...args: unknown[]) => {
      const url = String(args[0]);
      if (url.startsWith(first)) return Promise.resolve({ code: 1, list: [] });
      if (url.startsWith(second) && url.includes("ac=search")) {
        return Promise.resolve(searchFixture);
      }
      if (url.startsWith(second) && url.includes("ac=detail")) {
        return Promise.resolve(detailFixture);
      }
      return Promise.resolve(null);
    });
    const streams = await scraper.getStreams(
      {
        id: "tt33057230",
        title: "巨塔之后",
        year: 2025,
        type: "series",
        season: 1,
        episode: 2,
      } as any,
      { providers: {} } as any,
    );
    expect(streams[0]?.url).toBe(
      proxyPath("https://play.cdn.test/ep2/index.m3u8"),
    );
    const detailCall = axiosGet.mock.calls.find(([url]) =>
      String(url).includes("ac=detail"),
    );
    expect(String(detailCall?.[0])).toContain(second);
  });

  it("searches the original title when the display title has no match", async () => {
    axiosGet.mockImplementation((...args: unknown[]) => {
      const url = String(args[0]);
      if (url.includes("wd=Queen")) return Promise.resolve({ code: 1, list: [] });
      if (url.includes("wd=%E5%B7%A8")) return Promise.resolve(searchFixture);
      return Promise.resolve(detailFixture);
    });
    const streams = await scraper.getStreams(
      {
        id: "tt33057231",
        title: "Queen of Castles",
        originalTitle: "巨塔之后",
        year: 2025,
        type: "series",
        season: 1,
        episode: 1,
      } as any,
      { providers: {} } as any,
    );
    expect(streams[0]?.url).toBe(proxyPath(directUrl));
  });

  it("resolves a share page to its signed m3u8 and keeps the query in db", async () => {
    routeAxios([
      ["ac=search", searchFixture],
      ["ac=detail", shareDetailFixture],
      ["/share/", shareHtml],
    ]);
    const streams = await scraper.getStreams(
      {
        id: "tt33057232",
        title: "巨塔之后",
        year: 2025,
        type: "series",
        season: 1,
        episode: 1,
      } as any,
      { providers: {} } as any,
    );
    const expected =
      "https://share.cdn.test/20250827/5119_d2762cd7/index.m3u8?sign=261d10b36dba3132294b5ecb758b7f6a";
    expect(streams[0]?.url).toBe(proxyPath(expected));
    expect(upsertStream).toHaveBeenCalledWith([
      expect.objectContaining({ url: expected }),
    ]);
  });

  it("lists every base, language variant and playable group", async () => {
    const first = MACCMS_DEFAULT_MIRRORS[0]!;
    const second = MACCMS_DEFAULT_MIRRORS[1]!;
    axiosGet.mockImplementation((...args: unknown[]) => {
      const url = String(args[0]);
      if (url.includes("ac=search")) {
        if (url.startsWith(first)) {
          return Promise.resolve({
            code: 1,
            list: [{ vod_id: 1, vod_name: "巨塔之后国语" }],
          });
        }
        if (url.startsWith(second)) {
          return Promise.resolve({
            code: 1,
            list: [
              { vod_id: 2, vod_name: "巨塔之后粤语" },
              { vod_id: 3, vod_name: "巨塔之后国语" },
            ],
          });
        }
        return Promise.resolve({ code: 1, list: [] });
      }
      if (url.includes("ac=detail")) {
        const id = new URL(url).searchParams.get("ids");
        const urls: Record<string, string> = {
          "1": "https://cdn1.test/1.m3u8",
          "2": "https://cdn2.test/2.m3u8",
          "3": "https://cdn3.test/3.m3u8",
        };
        const playUrl = urls[id ?? ""];
        return Promise.resolve(
          playUrl
            ? {
                code: 1,
                list: [
                  {
                    vod_id: id,
                    vod_name: "巨塔之后",
                    vod_play_from: "group-a",
                    vod_play_url: `第01集$${playUrl}`,
                  },
                ],
              }
            : { code: 1, list: [] },
        );
      }
      return Promise.resolve(null);
    });
    const streams = await scraper.getStreams(
      {
        id: "tt33057240",
        title: "巨塔之后",
        year: 2025,
        type: "series",
        season: 1,
        episode: 1,
      } as any,
      { providers: {} } as any,
    );
    expect(streams.map((stream) => [stream.name, stream.description, stream.url])).toEqual([
      ["L/MacCMS", "S01E01 · 国语", proxyPath("https://cdn1.test/1.m3u8")],
      ["L/MacCMS", "S01E01 · 粤语", proxyPath("https://cdn2.test/2.m3u8")],
      ["L/MacCMS", "S01E01 · 国语", proxyPath("https://cdn3.test/3.m3u8")],
    ]);
    expect(upsertStream).toHaveBeenCalledWith([
      expect.objectContaining({ source: "L/MacCMS", label: "国语" }),
    ]);
    expect(upsertStream).toHaveBeenCalledWith([
      expect.objectContaining({ source: "L/MacCMS", label: "粤语" }),
    ]);
  });

  it("names multiple playable groups in one row and dedupes repeated urls", async () => {
    const base = MACCMS_DEFAULT_MIRRORS[0]!;
    axiosGet.mockImplementation((...args: unknown[]) => {
      const url = String(args[0]);
      if (url.includes("ac=search")) {
        return Promise.resolve({
          code: 1,
          list: [{ vod_id: 9, vod_name: "巨塔之后" }],
        });
      }
      return Promise.resolve({
        code: 1,
        list: [
          {
            vod_id: 9,
            vod_name: "巨塔之后",
            vod_play_from: "group-a$$$group-b$$$dup",
            vod_play_url:
              "第01集$https://cdn.test/a.m3u8$$$第01集$https://cdn.test/b.m3u8$$$第01集$https://cdn.test/a.m3u8",
          },
        ],
      });
    });
    const streams = await scraper.getStreams(
      {
        id: "tt33057241",
        title: "巨塔之后",
        year: 2025,
        type: "series",
        season: 1,
        episode: 1,
      } as any,
      { providers: {} } as any,
    );
    expect(streams.map((stream) => [stream.name, stream.description, stream.url])).toEqual([
      ["L/MacCMS · group-a", "S01E01", proxyPath("https://cdn.test/a.m3u8")],
      ["L/MacCMS · group-b", "S01E01", proxyPath("https://cdn.test/b.m3u8")],
    ]);
  });

  it("hides deployment labels behind the provider display name", async () => {
    routeAxios([
      ["ac=search", { code: 1, list: [{ vod_id: 1, vod_name: "巨塔之后" }] }],
      ["ac=detail", detailFixture],
    ]);
    const streams = await scraper.getStreams(
      {
        id: "tt33057242",
        title: "巨塔之后",
        year: 2025,
        type: "series",
        season: 1,
        episode: 1,
      } as any,
      { providers: {} } as any,
    );
    expect(streams[0]?.name).toBe("L/MacCMS");
  });

  it("streams nothing when no search row matches the requested title", async () => {
    axiosGet.mockResolvedValue({
      code: 1,
      list: [{ vod_id: 1, vod_name: "完全无关的剧" }],
    });
    const streams = await scraper.getStreams(
      {
        id: "tt33057233",
        title: "巨塔之后",
        year: 2025,
        type: "series",
        season: 1,
        episode: 1,
      } as any,
      { providers: {} } as any,
    );
    expect(streams).toEqual([]);
    expect(
      axiosGet.mock.calls.some(([url]) => String(url).includes("ac=detail")),
    ).toBe(false);
  });

  it("returns no tracks (subtitles are hardcoded upstream)", async () => {
    expect(await scraper.getSubtitles({} as any)).toEqual([]);
  });
});