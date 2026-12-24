import { providerSourceUrls } from "../service/source-resolver.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MetaDetail } from "@stremio-addon/sdk";
import {
  extractPageCert,
  KubbScraper,
  kubbFamily,
  kubbSignature,
  type KubbCert,
} from "./kubb.js";
import { Provider } from "../utils/config.js";
const KUBB_DEFAULT_MIRRORS = providerSourceUrls(Provider.KUBB);


const axiosGet = vi.hoisted(() =>
  vi.fn((..._args: unknown[]) => null as unknown),
);
vi.mock("../utils/axios.js", () => ({
  axiosGet: (...args: unknown[]) => axiosGet(...args),
}));

// Route mocked upstreams by URL: a single getCatalog/getMeta run fires the
// kubb api AND the TMDB search (resolveProviderPoster) through axiosGet
function routeAxios(routes: [string, unknown][]) {
  axiosGet.mockImplementation((...args: unknown[]) => {
    const url = args[0] as string;
    const hit = routes.find(([fragment]) => url.includes(fragment));
    return Promise.resolve(hit ? hit[1] : null);
  });
}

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
  data: {
    code: 0,
    msg: "",
    info: [
      {
        recordcount: 2,
        result: [
          {
            key: "nn9OH0QmRgC",
            title: "魅影神捕",
            image: "https://static.mirror-a.test/upload/video/a.jpg",
            atypeName: "电视剧",
            regional: "大陆",
            year: 2026,
          },
          {
            // VIP-only shelf rows exist upstream; the shelf name gates them
            key: "VIPROW00001",
            title: "付费大片",
            image: "https://static.mirror-a.test/upload/video/v.jpg",
            atypeName: "午夜版",
            year: 2026,
          },
        ],
      },
    ],
  },
};

const searchFixture = {
  data: {
    code: 0,
    msg: "",
    info: [
      {
        recordcount: 3,
        result: [
          {
            // briefsearch rows carry no key — it rides in contxt, and the
            // poster field is imgPath (the list rows use key/image)
            contxt: "SERIESKEY1",
            title: "某剧集",
            imgPath: "https://static.mirror-a.test/upload/video/s.jpg",
            atypeName: "电视剧",
          },
          {
            contxt: "MOVIEKEY01",
            title: "某电影",
            imgPath: "https://static.mirror-a.test/upload/video/m.jpg",
            atypeName: "电影",
          },
          {
            // Site uploads/news share the search index — dropped
            contxt: "NOISEKEY01",
            title: "某新闻",
            atypeName: "新闻",
          },
        ],
      },
    ],
  },
};

const detailFixture = {
  data: {
    code: 0,
    msg: "",
    info: [
      {
        id: 50376,
        key: "thAxXxmZ8A7",
        title: "恋爱充电中",
        cid: "0,1,4,133",
        imgPath: "https://static.mirror-a.test/upload/video/d.jpg",
        regional: "韩国",
        post_Year: "2026",
        contxt: "简介内容",
      },
    ],
  },
};

const playlistFixture = {
  data: {
    code: 0,
    msg: "",
    info: [
      {
        playList: [
          { id: 1611853, key: "gxs5GuW6p12", name: "01", isVip: false },
          { id: 1611855, key: "i6QlMvMW794", name: "02", isVip: false },
          { id: 1611856, key: "VIP00000001", name: "03", isVip: true },
        ],
      },
    ],
  },
};

const playFixture = {
  data: {
    code: 0,
    msg: "",
    info: [
      {
        uniqueKey: "50376_1611853",
        needLogin: 0,
        flvPathList: [
          {
            // The front-ad mp4 rides every play response — not the content
            isHls: false,
            result: "https://cdn.test/ad.mp4",
          },
          {
            isHls: true,
            result: "https://cdn.test/ep1/chunklist.m3u8?vhash=x",
          },
        ],
      },
    ],
  },
};

// The cert the live page shipped when the signature vector below was
// captured — the scraper fetches it from the page at runtime, tests inject
// it through the page fixture
const pageCert: KubbCert = {
  publicKey:
    "CJSvDZGuEJSuCYurC3TVKqTVCJOmBZ8nCounCp0kCZ0rNpPYD6LXDp0sCZSoE3GpC6LYDMKsDc8nOJOmCJOtPMKvNsCnOZWtOparD35aPcOvDZbaCJStE34vD64vCJ0nOMKp",
  privateKey: "SvDZJSvDZGuEJSuCYurC",
};
const pageHtml = `<html><script>window.siteState={"config":[{"inviteSwitch":false,"pConfig":{"publicKey":"${pageCert.publicKey}","privateKey":["${pageCert.privateKey}"]}}]}</script></html>`;
const rotatedHtml = `<html><script>{"pConfig":{"publicKey":"Bcertpublickey","privateKey":["Bcertprivatekey"]}}</script></html>`;

// A fresh scraper per test: the page-cert cache is per instance, so every
// test starts without one and its page fetch lands at the same call index
let scraper: KubbScraper;

beforeEach(() => {
  scraper = new KubbScraper(Provider.KUBB);
  axiosGet.mockReset();
  dbUpsertStream.mockReset();
  dbGetProviderContent.mockReset();
  dbUpsertProviderContent.mockReset();
  dbGetContentByProviderId.mockReset();
  dbGetContentByProviderId.mockResolvedValue(undefined);
  tmdbEnabled.mockReturnValue(false);
});

describe("kubbSignature", () => {
  it("matches the live API for a known query", () => {
    // The page cert captured below was accepted by a live kubb host (a wrong
    // signature answers 用户签名错误)
    expect(
      kubbSignature(
        "cinema=1&device=1&player=CkPlayer&tech=HLS&country=US&lang=cns&v=1&id=aEbPiRo7rz4",
        pageCert,
      ),
    ).toBe(
      "vv=39e7488d7d0ee55ecf92874758f9c139&pub=CJSvDZGuEJSuCYurC3TVKqTVCJOmBZ8nCounCp0kCZ0rNpPYD6LXDp0sCZSoE3GpC6LYDMKsDc8nOJOmCJOtPMKvNsCnOZWtOparD35aPcOvDZbaCJStE34vD64vCJ0nOMKp",
    );
  });

  it("signs the decoded values, so encoded and raw forms agree", () => {
    // The upstream decodes each value before checking the hash — signing the
    // percent-encoded form fails on every non-ASCII (Chinese) value
    const encoded = kubbSignature(
      "cinema=1&v=1&region=%E5%A4%A7%E9%99%86",
      pageCert,
    );
    const raw = kubbSignature("cinema=1&v=1&region=大陆", pageCert);
    expect(encoded).toBe(raw);
  });

  it("is hex-only under the page cert's pub", () => {
    const signature = kubbSignature("cinema=1&v=1", pageCert);
    expect(signature).toMatch(/^vv=[0-9a-f]{32}&pub=[A-Za-z0-9]+$/);
  });
});

describe("extractPageCert", () => {
  it("parses the pConfig object out of the page's state JSON", () => {
    expect(extractPageCert(pageHtml)).toEqual(pageCert);
  });

  it("accepts the window.pConfig assignment form", () => {
    const html = `<script>window.pConfig={"publicKey":"pub123","privateKey":["pri456"]}</script>`;
    expect(extractPageCert(html)).toEqual({
      publicKey: "pub123",
      privateKey: "pri456",
    });
  });

  it("rejects pages without a usable pConfig", () => {
    expect(extractPageCert("<html>no cert here</html>")).toBeNull();
    expect(
      extractPageCert(`<script>{"pConfig":{"publicKey":"only-one-field"}}</script>`),
    ).toBeNull();
    expect(
      extractPageCert(`<script>{"pConfig":broken{</script>`),
    ).toBeNull();
  });
});

describe("page cert lifecycle", () => {
  const emptyList = {
    data: { code: 0, msg: "", info: [{ recordcount: 0, result: [] }] },
  };

  it("fetches the page cert once for consecutive signed calls", async () => {
    const fresh = new KubbScraper(Provider.KUBB);
    routeAxios([
      ["www.mirror-a.test", pageHtml],
      ["api/list/Search", emptyList],
    ]);
    const args = [
      { id: "kubb.series.TVSeries", type: "series", extra: {} } as any,
      { providers: {} } as any,
    ];
    await fresh.getCatalog(args[0], args[1]);
    await fresh.getCatalog(args[0], args[1]);
    const pageCalls = axiosGet.mock.calls.filter(([url]) =>
      String(url).includes("www.mirror-a.test"),
    );
    expect(pageCalls).toHaveLength(1);
  });

  it("re-signs once with a refreshed cert when the page rotated it", async () => {
    const fresh = new KubbScraper(Provider.KUBB);
    let pageFetches = 0;
    let apiCalls = 0;
    const apiUrls: string[] = [];
    axiosGet.mockImplementation((...args: unknown[]) => {
      const url = String(args[0]);
      if (url.includes("www.mirror-a.test")) {
        pageFetches += 1;
        return Promise.resolve(pageFetches === 1 ? pageHtml : rotatedHtml);
      }
      apiCalls += 1;
      apiUrls.push(url);
      return Promise.resolve(
        apiCalls === 1
          ? { data: { code: 1, msg: "用户签名错误", info: [] } }
          : emptyList,
      );
    });
    const metas = await fresh.getCatalog(
      { id: "kubb.series.TVSeries", type: "series", extra: {} } as any,
      { providers: {} } as any,
    );
    expect(metas).toEqual([]);
    // page → stale signed call → refreshed page → re-signed call
    expect(pageFetches).toBe(2);
    expect(apiCalls).toBe(2);
    expect(apiUrls[1]).toContain("pub=Bcertpublickey");
    expect(apiUrls[1]).not.toBe(apiUrls[0]);
  });
});

describe("kubbFamily", () => {
  it("derives the API hosts from a family root", () => {
    expect(kubbFamily("https://mirror-a.test")).toEqual({
      api: "https://m10.mirror-a.test",
      rank: "https://rankv21.mirror-a.test",
      image: "https://static.mirror-a.test",
      site: "https://www.mirror-a.test/",
    });
    expect(kubbFamily("https://mirror-c.test/")?.api).toBe("https://m10.mirror-c.test");
  });

  it("accepts a subdomain pick and strips the prefix", () => {
    expect(kubbFamily("https://m10.mirror-a.test")?.api).toBe("https://m10.mirror-a.test");
    expect(kubbFamily("https://rankv21.mirror-c.test")?.api).toBe(
      "https://m10.mirror-c.test",
    );
  });

  it("rejects non-URLs and non-http(s) schemes", () => {
    expect(kubbFamily("not a url")).toBeNull();
    expect(kubbFamily("ftp://mirror-a.test")).toBeNull();
  });
});

describe("getCatalog", () => {
  it("maps list rows to previews against the selected family", async () => {
    routeAxios([
      ["www.mirror-a.test", pageHtml],
      ["api/list/Search", listFixture],
    ]);
    const metas = await scraper.getCatalog(
      {
        id: "kubb.series.TVSeries",
        type: "series",
        extra: { skip: 0 },
      } as any,
      { providers: {} } as any,
    );
    // The section cid scopes the rows; shelf-name gating is a search-time
    // concern (the list corpus is already scoped, search's is not)
    expect(metas).toHaveLength(2);
    expect(metas[0]).toMatchObject({
      id: "kubb:nn9OH0QmRgC",
      name: "魅影神捕",
      type: "series",
      poster: "https://static.mirror-a.test/upload/video/a.jpg",
    });
    const url = (axiosGet.mock.calls[1]?.[0] ?? "") as string;
    // The catalog walks the synthetic deployment source fixture.
    expect(url).toContain(
      "https://m10.mirror-a.test/api/list/Search?cinema=1&page=1&size=16&orderby=0&desc=1&cid=0,1,4",
    );
    expect(url).toMatch(/&vv=[0-9a-f]{32}&pub=[A-Za-z0-9]+$/);
  });

  it("sends region, year and quality shelves as query filters", async () => {
    const config = { providers: {} } as any;
    for (const [id, fragment] of [
      ["kubb.series.Chinese", "&region=%E5%A4%A7%E9%99%86"],
      ["kubb.series.ThisYear", "&year=%E4%BB%8A%E5%B9%B4"],
      ["kubb.series.4K", "&vipResource=4K"],
      ["kubb.series.Popular", "&orderby=1"],
    ] as const) {
      routeAxios([
        ["www.mirror-a.test", pageHtml],
        ["api/list/Search", listFixture],
      ]);
      axiosGet.mockClear();
      await scraper.getCatalog({ id, type: "series", extra: {} } as any, config);
      // The catalog call (the page-cert fetch precedes it on a cold cache;
      // later loop iterations reuse the cached cert)
      const url =
        axiosGet.mock.calls
          .map((call) => String(call[0]))
          .find((url) => url.includes("api/list/Search")) ?? "";
      expect(url, id).toContain(fragment);
    }
  });

  it("returns empty on a plain api error envelope without retrying", async () => {
    routeAxios([
      ["www.mirror-a.test", pageHtml],
      [
        "api/list/Search",
        { data: { code: 1, msg: "参数错误", info: [] } },
      ],
    ]);
    const metas = await scraper.getCatalog(
      { id: "kubb.series.TVSeries", type: "series", extra: {} } as any,
      { providers: {} } as any,
    );
    expect(metas).toEqual([]);
    // One page + api call on the first family, then the next family's page
    // lacks a cert: non-signature errors don't re-sign or retry the call
    expect(axiosGet).toHaveBeenCalledTimes(3);
    expect(
      axiosGet.mock.calls.filter(([url]) =>
        String(url).includes("api/list/Search"),
      ),
    ).toHaveLength(1);
  });
});

describe("searchCatalog", () => {
  it("queries the rank host unsigned and filters by shelf", async () => {
    axiosGet.mockResolvedValue(searchFixture);
    const series = await scraper.searchCatalog(
      { type: "series", extra: { search: "某" } } as any,
      { providers: {} } as any,
    );
    expect(series.map((meta) => meta.id)).toEqual(["kubb:SERIESKEY1"]);
    const movies = await scraper.searchCatalog(
      { type: "movie", extra: { search: "某" } } as any,
      { providers: {} } as any,
    );
    expect(movies.map((meta) => meta.id)).toEqual(["kubb:MOVIEKEY01"]);
    const url = (axiosGet.mock.calls[0]?.[0] ?? "") as string;
    expect(url).toContain("https://rankv21.mirror-a.test/v3/list/briefsearch?");
    expect(url).toContain("tags=%E6%9F%90");
    expect(url).not.toContain("vv=");
  });
});

describe("getMeta", () => {
  it("builds videos from the free episodes of the playlist", async () => {
    routeAxios([
      ["www.mirror-a.test", pageHtml],
      ["/v3/video/detail", detailFixture],
      ["languagesplaylist", playlistFixture],
    ]);
    dbGetProviderContent.mockResolvedValue(undefined);
    const meta = await scraper.getMeta(
      {
        id: "thAxXxmZ8A7",
        kubbId: "thAxXxmZ8A7",
        title: "恋爱充电中",
        year: 2026,
        type: "series",
      } as any,
      "series",
      { providers: {} } as any,
    );
    expect(meta).toMatchObject({
      id: "kubb:thAxXxmZ8A7",
      name: "恋爱充电中",
      country: "韩国",
      poster: "https://static.mirror-a.test/upload/video/d.jpg",
    });
    // The vip entry is not an episode
    expect(meta?.videos?.map((video) => video.episode)).toEqual([1, 2]);
    expect(meta?.videos?.[0]?.id).toBe("kubb:thAxXxmZ8A7:1:1");
    expect(dbUpsertProviderContent).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "kubb:thAxXxmZ8A7",
        provider: "kubb",
        externalId: "thAxXxmZ8A7",
      }),
    );
  });
});

describe("getMeta title resolution", () => {
  it("resolves an imdb content id through title search when kubbId is absent", async () => {
    routeAxios([
      ["www.mirror-a.test", pageHtml],
      ["briefsearch", searchFixture],
      ["/v3/video/detail", detailFixture],
      ["languagesplaylist", playlistFixture],
    ]);
    const meta = await scraper.getMeta(
      {
        id: "tt99000005",
        title: "某剧集",
        year: 2026,
        type: "series",
      } as any,
      "series",
      { providers: {} } as any,
    );
    expect(meta?.id).toBe("kubb:thAxXxmZ8A7");
    expect(meta?.videos?.map((video) => video.id)).toEqual([
      "kubb:thAxXxmZ8A7:1:1",
      "kubb:thAxXxmZ8A7:1:2",
    ]);
    const urls = axiosGet.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes("briefsearch"))).toBe(true);
    expect(urls.some((url) => url.includes("/v3/video/detail"))).toBe(true);
  });

  it("returns null without fetching detail when the title has no match", async () => {
    routeAxios([
      ["briefsearch", { data: { code: 0, msg: "", info: [] } }],
    ]);
    const meta = await scraper.getMeta(
      {
        id: "tt99000006",
        title: "Missing Show",
        year: 2026,
        type: "series",
      } as any,
      "series",
      { providers: {} } as any,
    );
    expect(meta).toBeNull();
    const urls = axiosGet.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes("/v3/video/detail"))).toBe(false);
  });
});

describe("getStreams", () => {
  it("resolves the episode key and returns the hls path", async () => {
    routeAxios([
      ["www.mirror-a.test", pageHtml],
      ["/v3/video/detail", detailFixture],
      ["languagesplaylist", playlistFixture],
      ["/v3/video/play", playFixture],
    ]);
    const streams = await scraper.getStreams(
      {
        id: "thAxXxmZ8A7:1:2",
        kubbId: "thAxXxmZ8A7",
        title: "恋爱充电中",
        year: 2026,
        type: "series",
        season: 1,
        episode: 2,
      } as any,
      { providers: {} } as any,
    );
    expect(streams).toHaveLength(1);
    // The stream row keeps the signed url; the db row persists it clean
    // (cleanUrl strips the query, one row per upstream asset)
    expect(streams[0]?.url).toBe("https://cdn.test/ep1/chunklist.m3u8?vhash=x");
    expect(streams[0]?.name).toBe("L/酷播");
    expect(streams[0]?.description).toBe("S01E02");
    const playUrl = (axiosGet.mock.calls[3]?.[0] ?? "") as string;
    // The play call takes the requested episode's key
    expect(playUrl).toContain("/v3/video/play?cinema=1&id=i6QlMvMW794&");
    expect(dbUpsertStream).toHaveBeenCalledWith([
      expect.objectContaining({
        providerContentId: "kubb:thAxXxmZ8A7",
        season: "1",
        episode: "2",
        // The db replay row keeps the signed query — stripping it would
        // persist an unplayable url
        url: "https://cdn.test/ep1/chunklist.m3u8?vhash=x",
      }),
    ]);
  });

  it("lists every configured host family and dedupes identical urls", async () => {
    const familyA = "https://www.mirror-a.test";
    const familyB = "https://www.mirror-b.test";
    const playWith = (url: string) => ({
      data: {
        code: 0,
        msg: "",
        info: [
          {
            flvPathList: [{ isHls: true, result: url }],
          },
        ],
      },
    });
    axiosGet.mockImplementation((...args: unknown[]) => {
      const url = String(args[0]);
      if (url.includes(familyA) || url.includes(familyB)) {
        return Promise.resolve(pageHtml);
      }
      if (url.includes("briefsearch")) {
        return Promise.resolve(searchFixture);
      }
      if (url.includes("/v3/video/detail")) {
        return Promise.resolve(detailFixture);
      }
      if (url.includes("languagesplaylist")) {
        return Promise.resolve(playlistFixture);
      }
      if (url.includes("/v3/video/play")) {
        return Promise.resolve(
          playWith(
            url.includes("m10.mirror-a.test")
              ? "https://cdn-a.test/ep2/chunklist.m3u8"
              : "https://cdn-b.test/ep2/chunklist.m3u8",
          ),
        );
      }
      return Promise.resolve(null);
    });
    const streams = await scraper.getStreams(
      {
        id: "thAxXxmZ8A7:1:2:multi",
        kubbId: "thAxXxmZ8A7",
        title: "恋爱充电中",
        year: 2026,
        type: "series",
        season: 1,
        episode: 2,
      } as any,
      { providers: {} } as any,
    );
    expect(streams.map((stream) => [stream.name, stream.url])).toEqual([
      ["L/酷播", "https://cdn-a.test/ep2/chunklist.m3u8"],
      ["L/酷播", "https://cdn-b.test/ep2/chunklist.m3u8"],
    ]);
  });

  it("falls back to the last free episode when the number is out of range", async () => {
    routeAxios([
      ["www.mirror-a.test", pageHtml],
      ["/v3/video/detail", detailFixture],
      ["languagesplaylist", playlistFixture],
      ["/v3/video/play", playFixture],
    ]);
    const streams = await scraper.getStreams(
      {
        id: "thAxXxmZ8A7:1:9",
        kubbId: "thAxXxmZ8A7",
        title: "恋爱充电中",
        year: 2026,
        type: "series",
        season: 1,
        episode: 9,
      } as any,
      { providers: {} } as any,
    );
    // Two free episodes exist; episode 9 clamps to the last one (ep 2's key)
    expect(streams[0]?.url).toBe("https://cdn.test/ep1/chunklist.m3u8?vhash=x");
    const playUrl = (axiosGet.mock.calls[3]?.[0] ?? "") as string;
    expect(playUrl).toContain("id=i6QlMvMW794");
  });

  it("returns no stream when the play response carries only ads", async () => {
    routeAxios([
      ["www.mirror-a.test", pageHtml],
      ["/v3/video/detail", detailFixture],
      ["languagesplaylist", playlistFixture],
      [
        "/v3/video/play",
        {
          data: {
            code: 0,
            msg: "",
            info: [
              { flvPathList: [{ isHls: false, result: "https://cdn.test/ad.mp4" }] },
            ],
          },
        },
      ],
    ]);
    const streams = await scraper.getStreams(
      {
        id: "thAxXxmZ8A7:1:1",
        kubbId: "thAxXxmZ8A7",
        title: "恋爱充电中",
        year: 2026,
        type: "series",
        season: 1,
        episode: 1,
      } as any,
      { providers: {} } as any,
    );
    expect(streams).toEqual([]);
  });

  it("searches the title and streams only the row that matches it", async () => {
    routeAxios([
      ["www.mirror-a.test", pageHtml],
      ["briefsearch", searchFixture],
      ["/v3/video/detail", detailFixture],
      ["languagesplaylist", playlistFixture],
      ["/v3/video/play", playFixture],
    ]);
    const streams = await scraper.getStreams(
      {
        // No kubbId: the target comes from the title search
        id: "tt123:1:2",
        title: "某剧集",
        year: 2026,
        type: "series",
        season: 1,
        episode: 2,
      } as any,
      { providers: {} } as any,
    );
    expect(streams).toHaveLength(1);
    // page cert → briefsearch → detail: the matched row's key drove the
    // detail lookup (play itself takes the episode's key)
    const detailUrl = (axiosGet.mock.calls[2]?.[0] ?? "") as string;
    expect(detailUrl).toContain("/v3/video/detail?cinema=1&device=1&player=CkPlayer&tech=HLS&country=US&lang=cns&v=1&id=SERIESKEY1&");
  });

  it("matches a localized original title against its own search rows", async () => {
    const brief = (title: string, key: string) => ({
      data: {
        code: 0,
        msg: "",
        info: [
          {
            recordcount: 1,
            result: [
              {
                contxt: key,
                title,
                imgPath: "https://static.mirror-a.test/upload/video/s.jpg",
                atypeName: "电视剧",
              },
            ],
          },
        ],
      },
    });
    axiosGet.mockImplementation((...args: unknown[]) => {
      const url = String(args[0]);
      if (url.includes("www.mirror-a.test")) return Promise.resolve(pageHtml);
      if (url.includes("briefsearch")) {
        const decoded = decodeURIComponent(url);
        return Promise.resolve(
          decoded.includes("古乐风华录")
            ? brief("古乐风华录", "SERIESTEST1")
            : brief("Love Songs Love Series 亲密朋友", "WRONGKEY01"),
        );
      }
      if (url.includes("/v3/video/detail")) return Promise.resolve(detailFixture);
      if (url.includes("languagesplaylist"))
        return Promise.resolve(playlistFixture);
      if (url.includes("/v3/video/play")) return Promise.resolve(playFixture);
      return Promise.resolve(null);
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
      String(url).includes("/v3/video/detail"),
    );
    expect(String(detailCall?.[0])).toContain("id=SERIESTEST1");
  });

  it("streams nothing when no search row matches the requested title", async () => {
    routeAxios([["briefsearch", searchFixture]]);
    const streams = await scraper.getStreams(
      {
        // The live failure shape: the provider search returns lookalike
        // keyword rows only — taking row [0] streamed a different show
        id: "tt33057229:1:1",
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
    expect(String(axiosGet.mock.calls[0]?.[0])).toContain("briefsearch");
    expect(String(axiosGet.mock.calls[1]?.[0])).toContain("briefsearch");
  });
});

describe("getDetail", () => {
  it("throws the detail error for keys outside the site's alphabet", async () => {
    await expect(scraper.getDetail("../etc")).rejects.toMatchObject({
      name: "[KUBB] Detail Error",
    });
  });
});

describe("read failover across host families", () => {
  const dead = KUBB_DEFAULT_MIRRORS[0]!;
  const live = KUBB_DEFAULT_MIRRORS[1]!;
  const config = { providers: {} } as any;

  it("serves catalog, search and meta from the next family", async () => {
    const detailWithRelativeImage = {
      ...detailFixture,
      data: {
        ...detailFixture.data,
        info: [
          {
            ...detailFixture.data.info[0],
            imgPath: "upload/video/d.jpg",
          },
        ],
      },
    };
    axiosGet.mockImplementation((...args: unknown[]) => {
      const url = String(args[0]);
      if (url.includes("mirror-a.test")) return Promise.resolve(null);
      if (url.includes("www.mirror-b.test")) return Promise.resolve(pageHtml);
      if (url.includes("api/list/Search")) return Promise.resolve(listFixture);
      if (url.includes("briefsearch")) return Promise.resolve(searchFixture);
      if (url.includes("/v3/video/detail")) {
        return Promise.resolve(detailWithRelativeImage);
      }
      if (url.includes("languagesplaylist")) {
        return Promise.resolve(playlistFixture);
      }
      return Promise.resolve(null);
    });

    const catalog = await scraper.getCatalog(
      { id: "kubb.series.TVSeries", type: "series", extra: { skip: 0 } } as any,
      config,
    );
    expect(catalog.map((meta) => meta.id)).toEqual([
      "kubb:nn9OH0QmRgC",
      "kubb:VIPROW00001",
    ]);

    const search = await scraper.searchCatalog(
      { type: "series", extra: { search: "某" } } as any,
      config,
    );
    expect(search.map((meta) => meta.id)).toEqual(["kubb:SERIESKEY1"]);

    const meta = await scraper.getMeta(
      {
        id: "tt99000030",
        kubbId: "thAxXxmZ8A7",
        title: "恋爱充电中",
        year: 2026,
        type: "series",
      } as any,
      "series",
      config,
    );
    expect(meta?.id).toBe("kubb:thAxXxmZ8A7");
    expect(meta?.poster).toBe(
      "https://static.mirror-b.test/upload/video/d.jpg",
    );
    expect(meta?.videos?.map((video) => video.id)).toEqual([
      "kubb:thAxXxmZ8A7:1:1",
      "kubb:thAxXxmZ8A7:1:2",
    ]);

    const urls = axiosGet.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes("mirror-a.test"))).toBe(true);
    expect(urls.some((url) => url.includes("mirror-b.test"))).toBe(true);
  });

  it("refreshes each family's cert once before moving to the next family", async () => {
    const familyA = "https://mirror-a.test";
    const familyB = "https://mirror-b.test";
    let aPages = 0;
    let aApis = 0;
    let bPages = 0;
    let bApis = 0;
    axiosGet.mockImplementation((...args: unknown[]) => {
      const url = String(args[0]);
      if (url.includes("www.mirror-a.test")) {
        aPages++;
        return Promise.resolve(pageHtml);
      }
      if (url.includes("m10.mirror-a.test")) {
        aApis++;
        return Promise.resolve({
          data: { code: 1, msg: "用户签名错误", info: [] },
        });
      }
      if (url.includes("www.mirror-b.test")) {
        bPages++;
        return Promise.resolve(pageHtml);
      }
      if (url.includes("m10.mirror-b.test")) {
        bApis++;
        return Promise.resolve(listFixture);
      }
      return Promise.resolve(null);
    });

    const metas = await scraper.getCatalog(
      { id: "kubb.series.TVSeries", type: "series", extra: { skip: 0 } } as any,
      { providers: {} } as any,
    );
    expect(metas).toHaveLength(2);
    expect({ aPages, aApis, bPages, bApis }).toEqual({
      aPages: 2,
      aApis: 2,
      bPages: 1,
      bApis: 1,
    });
  });

  it("keeps detail errors and empty results when every family fails", async () => {
    axiosGet.mockResolvedValue(null);
    await expect(scraper.getDetail("thAxXxmZ8A7", config)).rejects.toMatchObject({
      name: "[KUBB] Detail Error",
    });
    expect(
      await scraper.getCatalog(
        { id: "kubb.series.TVSeries", type: "series", extra: { skip: 0 } } as any,
        config,
      ),
    ).toEqual([]);
  });
});