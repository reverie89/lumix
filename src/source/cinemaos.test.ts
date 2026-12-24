import { describe, expect, it, vi } from "vitest";
import { Provider } from "../utils/config.js";
import { initMigrations } from "../db/drizzle.js";
import { recordObservedTitleLabels } from "../service/stream-availability.js";
import { streamProbeQueue } from "../service/probe-queue.js";
import { sqlite } from "../db/sqlite.js";
import { TTL_MS } from "../utils/cache.js";
import {
  CinemaosScraper,
  decryptScrapePayload,
  extractScrapeToken,
  filterCinemaosPreviewsByAvailability,
  formatCinemaosExternalId,
  generateScrapeSecret,
  mapCinemaosMeta,
  mapCinemaosPreview,
  mapScrapeCaptions,
  mapScrapeSources,
  mediaFilenameFromHeaders,
  mediaFilenameMatchesTitles,
  parseCinemaosExternalId,
} from "./cinemaos.js";
import { isSeenSubtitleOrigin } from "../service/resource/subtitle-origin.js";

describe("CinemaOS external ids", () => {
  it("round-trips typed TMDB ids", () => {
    expect(formatCinemaosExternalId("movie", 27205)).toBe("movie-27205");
    expect(formatCinemaosExternalId("series", 1396)).toBe("series-1396");
    expect(parseCinemaosExternalId("series-1396")).toEqual({
      type: "series",
      tmdbId: 1396,
    });
    expect(parseCinemaosExternalId("series-abc")).toBeNull();
    expect(parseCinemaosExternalId("1396")).toBeNull();
  });
});

describe("CinemaOS scrape signing and payloads", () => {
  it("signs the advertised scrape params", () => {
    expect(
      generateScrapeSecret({
        tmdbId: 1396,
        seasonId: "1",
        episodeId: "1",
      }),
    ).toBe("c7b4a6bb004a93854b30a8114a461ddc408c049d77fa0a80bdd567461a31fa5e");
  });

  it("decrypts a valid payload and rejects tampered data", () => {
    const payload = {
      salt: "00112233445566778899aabbccddeeff",
      cin: "0102030405060708090a0b0c0d0e0f10",
      encrypted:
        "c15e3c7988aa686ec5840a761f4a044c3b3d9ab592bac16552b75e5bd3f1d12d1ba750cda21f4e3ca62eeb3533ccefb7746acadf34a6f32ac9db0586f881a362e930799e6777db8a8ac90cb4917f966922880ea9ccdcfba2b57ef16593ca0588f33fc098bdfae21c5c32e72ac98b6ea93859dd2c6dd174d3b3174aeb590fd2fe4eeec76e8a41f791a083a005554ce024d285a91ba6bc62e93538d03971dfbea834eb",
      mao: "c9233e99136d7426872f96b69a91017d",
      version: 1,
    };
    const decoded = decryptScrapePayload(payload);
    expect(decoded?.name).toBe("MovieBoxMP4");
    expect(mapScrapeSources(decoded!)).toEqual([
      {
        url: "https://cdn.example/ep1.mp4?sign=x",
        label: "English · 1080p",
      },
    ]);
    expect(
      decryptScrapePayload({ ...payload, mao: "0".repeat(32) }),
    ).toBeNull();
  });

  it("extracts the scrape token from RSC-escaped and plain HTML", () => {
    const token = "1798099275.e084f6f0fb43a991ed08d3a699865616bb54aaa1d8df7eb78001b37888263538";
    expect(
      extractScrapeToken(`<script>"scrapeToken\\":\\"${token}\\",\\"initialSeason`),
    ).toBe(token);
    expect(
      extractScrapeToken(`<script>{"scrapeToken":"${token}","initialSeason":1}`),
    ).toBe(token);
    expect(extractScrapeToken("<html></html>")).toBeNull();
  });

  it("maps caption tracks with normalized languages and drops invalid entries", () => {
    expect(
      mapScrapeCaptions({
        captions: [
          {
            url: "https://sub-a.test/en.srt?token=1",
            language: "English",
            label: "English",
          },
          {
            url: "https://sub-a.test/en.srt?token=1",
            language: "English",
            label: "Duplicate",
          },
          {
            url: "https://sub-b.test/fil.srt",
            language: "Filipino",
          },
          {
            url: "https://sub-b.test/ha.srt",
            language: "HA",
            label: "HA",
          },
          {
            url: "https://sub-b.test/unknown.srt",
            language: "Klingon",
            label: "Klingon",
          },
          { url: "ftp://sub-c.test/x.srt", language: "English" },
          { url: "http://[", language: "English" },
          { url: "https://sub-c.test/no-lang.srt" },
        ],
      }),
    ).toEqual([
      {
        url: "https://sub-a.test/en.srt?token=1",
        lang: "eng",
        label: "English",
      },
      { url: "https://sub-b.test/fil.srt", lang: "tgl", label: "Filipino" },
      { url: "https://sub-b.test/ha.srt", lang: "hau", label: "HA" },
      {
        url: "https://sub-b.test/unknown.srt",
        lang: "klingon",
        label: "Klingon",
      },
    ]);
  });

  it("serves verified scrape captions as subtitle tracks and registers their origins", async () => {
    const scraper = new CinemaosScraper(Provider.CINEMAOS);
    const resolveSpy = vi
      .spyOn(scraper as any, "resolveStreamTarget")
      .mockResolvedValue("movie-1");
    const scrapeSpy = vi
      .spyOn(scraper as any, "scrapeSource")
      .mockResolvedValue({
        sources: [
          { url: "https://video.test/movie.mp4", label: "English · 1080p" },
        ],
        captions: mapScrapeCaptions({
          captions: [
            {
              url: "https://sub-track.test/en.srt?token=1",
              language: "English",
              label: "English",
            },
          ],
        }),
      });
    const trySpy = vi
      .spyOn(scraper as any, "trySources")
      .mockImplementation(async (run: any) => run("https://source-a.test"));
    expect(
      await scraper.getSubtitles(
        {
          id: "cinemaos:movie-1",
          cinemaosId: "movie-1",
          type: "movie",
          title: "Test Movie",
          year: 2020,
        } as any,
        undefined,
      ),
    ).toEqual([
      {
        id: "cinemaos-0",
        lang: "eng",
        label: "English",
        url: "https://sub-track.test/en.srt?token=1",
      },
    ]);
    expect(isSeenSubtitleOrigin("https://sub-track.test")).toBe(true);
    resolveSpy.mockRestore();
    scrapeSpy.mockRestore();
    trySpy.mockRestore();
  });

  it("drops captions when no scrape source passed the title guard", async () => {
    const scraper = new CinemaosScraper(Provider.CINEMAOS);
    const resolveSpy = vi
      .spyOn(scraper as any, "resolveStreamTarget")
      .mockResolvedValue("movie-2");
    const scrapeSpy = vi
      .spyOn(scraper as any, "scrapeSource")
      .mockResolvedValue({
        sources: [],
        captions: mapScrapeCaptions({
          captions: [
            {
              url: "https://sub-denied.test/en.srt",
              language: "English",
              label: "English",
            },
          ],
        }),
      });
    const trySpy = vi
      .spyOn(scraper as any, "trySources")
      .mockImplementation(async (run: any) => run("https://source-a.test"));
    expect(
      await scraper.getSubtitles(
        {
          id: "cinemaos:movie-2",
          cinemaosId: "movie-2",
          type: "movie",
          title: "Test Movie",
          year: 2020,
        } as any,
        undefined,
      ),
    ).toEqual([]);
    expect(isSeenSubtitleOrigin("https://sub-denied.test")).toBe(false);
    resolveSpy.mockRestore();
    scrapeSpy.mockRestore();
    trySpy.mockRestore();
  });
});

describe("CinemaOS catalog/meta mapping", () => {
  it("maps catalog rows to provider-scoped previews", () => {
    const preview = mapCinemaosPreview(
      {
        id: 1396,
        name: "Breaking Bad",
        poster_path: "/poster.jpg",
        backdrop_path: "/backdrop.jpg",
      },
      "series",
    );
    expect(preview).toEqual({
      id: "cinemaos:series-1396",
      type: "series",
      name: "Breaking Bad",
      poster: "https://image.tmdb.org/t/p/w500/poster.jpg",
      background: "https://image.tmdb.org/t/p/w500/backdrop.jpg",
    });
    expect(
      mapCinemaosPreview({ id: 27205, title: "Inception" }, "movie"),
    ).toMatchObject({
      id: "cinemaos:movie-27205",
      behaviorHints: { defaultVideoId: "cinemaos:movie-27205:1:1" },
    });
    expect(mapCinemaosPreview({}, "movie")).toBeNull();
  });

  it("builds series metas with real seasons and skips specials", () => {
    const meta = mapCinemaosMeta(
      {
        id: 1396,
        name: "Breaking Bad",
        overview: "Chemistry.",
        first_air_date: "2008-01-20",
        poster_path: "/poster.jpg",
        backdrop_path: "/backdrop.jpg",
        seasons: [
          { season_number: 0, episode_count: 9, name: "Specials" },
          { season_number: 1, episode_count: 2, name: "Season 1" },
          { season_number: 2, episode_count: 1, name: "Season 2" },
        ],
        images: {
          logos: [{ file_path: "/logo.png", iso_639_1: "en" }],
        },
      },
      "series",
      "series-1396",
      { language: "en", providers: {}, catalogs: [], catalog: [], stream: [] },
    );
    expect(meta?.id).toBe("cinemaos:series-1396");
    expect(meta?.logo).toBe("https://image.tmdb.org/t/p/w500/logo.png");
    expect(meta?.videos?.map((video) => video.id)).toEqual([
      "cinemaos:series-1396:1:1",
      "cinemaos:series-1396:1:2",
      "cinemaos:series-1396:2:1",
    ]);
    expect(meta?.videos?.[2]).toMatchObject({ season: 2, episode: 1 });
  });
});

describe("CinemaOS source title guard", () => {
  it("extracts plain and UTF-8 Content-Disposition filenames", () => {
    expect(
      mediaFilenameFromHeaders({
        "content-disposition":
          'attachment; filename="Return of the Queen-S1E1-720P.mp4"',
      }),
    ).toBe("Return of the Queen-S1E1-720P.mp4");
    expect(
      mediaFilenameFromHeaders({
        "content-disposition":
          "attachment; filename*=UTF-8''%E5%B7%A8%E5%A1%94%E4%B9%8B%E5%90%8E.S01E01.1080p.mp4",
      }),
    ).toBe("巨塔之后.S01E01.1080p.mp4");
    expect(mediaFilenameFromHeaders(null)).toBeNull();
  });

  it("rejects a clearly different show but accepts aliases and fail-open names", () => {
    expect(
      mediaFilenameMatchesTitles("Return of the Queen-S1E1-720P.mp4", [
        "The Queen of  Castle",
        "巨塔之后",
      ]),
    ).toBe(false);
    expect(
      mediaFilenameMatchesTitles("The Queen of Castle-S01E02-1080p.mp4", [
        "The Queen of  Castle",
        "巨塔之后",
      ]),
    ).toBe(true);
    expect(
      mediaFilenameMatchesTitles("巨塔之后.第1集.720p.mp4", [
        "The Queen of Castle",
        "巨塔之后",
      ]),
    ).toBe(true);
    expect(mediaFilenameMatchesTitles("video.mp4", ["Any Title"])).toBeNull();
    expect(
      mediaFilenameMatchesTitles("a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4.mp4", [
        "Any Title",
      ]),
    ).toBeNull();
  });
});

describe("CinemaOS stream filter cache keys", () => {
  it("separates configs with different language or quality selections", () => {
    const scraper = new CinemaosScraper(Provider.CINEMAOS);
    const configWith = (cinemaos: Record<string, unknown>) =>
      ({
        language: "en",
        providers: { cinemaos },
        catalogs: [],
        catalog: [],
        stream: [Provider.CINEMAOS],
      }) as any;
    const defaults = scraper.streamCacheKey(
      configWith({ service: [], network: [] }),
    );
    const explicitQuality = scraper.streamCacheKey(
      configWith({
        service: [],
        network: [],
        streamQualities: ["1080p", "2160p"],
      }),
    );
    const hindi = scraper.streamCacheKey(
      configWith({
        service: [],
        network: [],
        streamLanguages: ["Hindi"],
      }),
    );
    expect(defaults).not.toBe(explicitQuality);
    expect(defaults).not.toBe(hindi);
    // Raw catalog metadata ignores stream filters; it is localized by language.
    expect(scraper.catalogCacheKey(configWith({ service: [], network: [] }))).toBe(
      scraper.catalogCacheKey(
        configWith({
          service: [],
          network: [],
          streamLanguages: ["Hindi"],
        }),
      ),
    );
    expect(
      scraper.catalogCacheKey({
        ...configWith({ service: [], network: [] }),
        language: "zh",
      }),
    ).not.toBe(scraper.catalogCacheKey(configWith({ service: [], network: [] })));
  });
});

describe("CinemaOS catalog availability filtering", () => {
  const preview = (id: string): any => ({
    id: `cinemaos:${id}`,
    type: "movie",
    name: id,
    poster: "",
    background: "",
  });

  it("hides unknown, empty and mismatched titles and keeps fresh matches", () => {
    const previews = [
      preview("movie-1"),
      preview("movie-2"),
      preview("movie-3"),
    ];
    const availability = new Map<string, string[]>([
      ["movie-1", ["Hindi · 720p"]],
      ["movie-2", []],
    ]);
    expect(
      filterCinemaosPreviewsByAvailability(
        previews,
        undefined,
        availability,
      ).map((item) => item.id),
    ).toEqual([]);
    expect(
      filterCinemaosPreviewsByAvailability(
        previews,
        {
          order: ["service", "network"],
          service: [],
          network: [],
          streamLanguages: ["Hindi"],
          streamQualities: ["720p"],
        },
        availability,
      ).map((item) => item.id),
    ).toEqual(["cinemaos:movie-1"]);
  });
});

describe("CinemaOS catalog filtering integration", () => {
  it("hides unknown and mismatched titles from the per-request filter", async () => {
    await initMigrations();
    await recordObservedTitleLabels(Provider.CINEMAOS, "series-1", [
      "Hindi · 720p",
    ]);
    const scraper = new CinemaosScraper(Provider.CINEMAOS);
    (scraper as any).apiGet = vi.fn().mockResolvedValue({
      results: [
        { id: 1, name: "Known Title" },
        { id: 2, name: "Unknown Title" },
      ],
    });
    const config = {
      language: "en",
      providers: {
        cinemaos: {
          order: ["service", "network"],
          service: ["Netflix"],
          network: [],
          streamLanguages: ["Hindi"],
          streamQualities: ["720p"],
        },
      },
      catalogs: [],
      catalog: [Provider.CINEMAOS],
      stream: [Provider.CINEMAOS],
    } as any;
    const raw = await scraper.getCatalog(
      {
        id: "cinemaos.series.Netflix",
        type: "series",
        extra: {},
      } as any,
      config,
    );
    expect(raw.map((meta) => meta.id)).toEqual([
      "cinemaos:series-1",
      "cinemaos:series-2",
    ]);
    const probeSpy = vi
      .spyOn(scraper, "probeExternalId")
      .mockResolvedValue(undefined);
    // Unknown series-2 is hidden and queued; fresh series-1 matches.
    const metas = await scraper.filterCatalogMetas(raw, config);
    expect(metas.map((meta) => meta.id)).toEqual(["cinemaos:series-1"]);
    probeSpy.mockRestore();
  });

  it("keeps stale matching titles visible and queues stale and unknown probes", async () => {
    await initMigrations();
    await recordObservedTitleLabels(Provider.CINEMAOS, "series-10", [
      "English · 1080p",
    ]);
    const age = TTL_MS.availabilityRefresh + 1000;
    sqlite
      .prepare(
        "UPDATE stream_availability SET updated_at = updated_at - ? WHERE provider = ? AND external_id = ?",
      )
      .run(age, Provider.CINEMAOS, "series-10");
    sqlite
      .prepare(
        "UPDATE stream_availability_label SET updated_at = updated_at - ? WHERE provider = ? AND external_id = ?",
      )
      .run(age, Provider.CINEMAOS, "series-10");
    const scraper = new CinemaosScraper(Provider.CINEMAOS);
    const probeSpy = vi
      .spyOn(scraper, "probeExternalId")
      .mockResolvedValue(undefined);
    const config = {
      language: "en",
      providers: {
        cinemaos: {
          order: ["service", "network"],
          service: ["Netflix"],
          network: [],
          streamLanguages: ["English"],
          streamQualities: ["1080p"],
        },
      },
      catalogs: [],
      catalog: [Provider.CINEMAOS],
      stream: [Provider.CINEMAOS],
    } as any;
    const raw = [
      {
        id: "cinemaos:series-10",
        type: "series",
        name: "Stale Title",
        poster: "",
        background: "",
      },
      {
        id: "cinemaos:series-11",
        type: "series",
        name: "Unknown Title",
        poster: "",
        background: "",
      },
    ] as any;
    const metas = await scraper.filterCatalogMetas(raw, config);
    expect(metas.map((meta) => meta.id)).toEqual(["cinemaos:series-10"]);
    await streamProbeQueue.idle();
    expect(probeSpy).toHaveBeenCalledWith("series-10");
    expect(probeSpy).toHaveBeenCalledWith("series-11");
    probeSpy.mockRestore();
  });
});
