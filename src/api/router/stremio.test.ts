import { describe, expect, it } from "vitest";
import { Provider } from "../../utils/config.js";
import { buildManifest, defaultConfig } from "../../lib/manifest.js";
import { KUBB_HIDDEN_CATALOGS } from "../../source/kubb-catalogs.js";
import {
  CINEMAOS_NETWORK_OPTIONS,
  CINEMAOS_SERVICE_OPTIONS,
} from "../../source/cinemaos-catalogs.js";
import { decodeConfig, getResourceLimitResponse } from "./stremio.js";

const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value), "utf-8").toString("base64");

const tierConfig = {
  providers: {
    kisskh: {
      mirrors: [
        "https://mirror-a.test",
        "http://mirror-a.test",
        "https://mirror-a.example.evil.com",
      ],
      type: ["TVSeries", "Bogus"],
      region: ["Korean", "Atlantis"],
      status: ["Completed"],
      update: ["Last Update"],
    },
  },
};

describe("decodeConfig", () => {
  it("normalizes tier picks and discards any user-supplied mirrors", () => {
    const config = decodeConfig(encode(tierConfig));
    expect(config.providers.kisskh).toEqual({
      // No order given: the canonical tier order
      order: ["type", "region", "status", "update"],
      type: ["TVSeries"],
      region: ["Korean"],
      status: ["Completed"],
      update: ["Last Update"],
    });
    expect(config.providers.kisskh).not.toHaveProperty("mirrors");
    expect(config.catalog).toEqual([Provider.KISSKH]);
    expect(config.stream).toEqual([Provider.KISSKH]);
    expect(config.catalogs).toContain("kisskh.series.TVSeries");
    expect(config.catalogs).toContain("kisskh.series.Korean");
    expect(config.catalogs).toContain("kisskh.series.Search");
  });

  it("never echoes old user-supplied mirrors into the manifest or embedded config", () => {
    const sentinel = "https://mirror-a.test";
    const config = decodeConfig(
      encode({
        providers: {
          kisskh: {
            mirrors: [sentinel],
            type: ["TVSeries"],
            region: ["Korean"],
            status: [],
            update: [],
          },
        },
      }),
    );
    const manifest = buildManifest(config);
    expect(JSON.stringify(manifest)).not.toContain(sentinel);
    const embedded = JSON.parse(
      Buffer.from(manifest.config![0]!.default ?? "", "base64url").toString("utf-8"),
    );
    expect(embedded.providers.kisskh).not.toHaveProperty("mirrors");
  });

  it("keeps a picked zh language and reads absent, invalid or legacy values as en", () => {
    expect(decodeConfig(encode({ language: "zh", ...tierConfig })).language).toBe(
      "zh",
    );
    expect(decodeConfig(encode(tierConfig)).language).toBe("en");
    expect(
      decodeConfig(encode({ language: "fr", ...tierConfig })).language,
    ).toBe("en");
    const legacy = {
      catalogs: ["kisskh.series.Korean"],
      catalog: ["kisskh"],
      stream: ["kisskh"],
    };
    expect(decodeConfig(encode(legacy)).language).toBe("en");
  });

  it("normalizes ole tiers and keeps both providers when both are picked", () => {
    const config = decodeConfig(
      encode({
        providers: {
          kisskh: { mirrors: ["https://ignored.test"], type: ["TVSeries"], region: [], status: [], update: [] },
          ole: {
            type: ["Movies", "TVSeries"],
            region: ["Korean", "午夜影院"],
            update: ["Popular"],
          },
        },
      }),
    );
    expect(config.providers.ole).toEqual({
      order: ["type", "region", "update"],
      type: ["Movies", "TVSeries"],
      region: ["Korean"],
      update: ["Popular"],
    });
    expect(config.catalog).toEqual([Provider.KISSKH, Provider.OLE]);
    expect(config.stream).toEqual([Provider.KISSKH, Provider.OLE]);
    expect(config.catalogs).toContain("ole.movie.Movies");
    expect(config.catalogs).toContain("ole.series.TVSeries");
    expect(config.catalogs).toContain("ole.movie.Korean");
    expect(config.catalogs).toContain("ole.series.Search");
    expect(config.catalogs).toContain("kisskh.series.TVSeries");
  });

  it("orders providers and tiers by the config's order fields", () => {
    const config = decodeConfig(
      encode({
        order: ["ole", "bogus", "kisskh"],
        providers: {
          kisskh: {
            order: ["region", "type", "status", "update"],
            type: ["TVSeries"],
            region: ["Korean"],
            status: [],
            update: [],
          },
          ole: {
            type: ["Movies"],
            region: [],
            update: [],
          },
        },
      }),
    );
    expect(config.catalog).toEqual([Provider.OLE, Provider.KISSKH]);
    expect(config.catalogs).toEqual([
      "ole.movie.Movies",
      "ole.series.Search",
      "ole.movie.Search",
      "kisskh.series.Korean",
      "kisskh.movie.Korean",
      "kisskh.series.TVSeries",
      "kisskh.series.Search",
      "kisskh.movie.Search",
    ]);
  });

  it("appends providers missing from the order after the named ones", () => {
    const config = decodeConfig(
      encode({
        order: ["OLE"],
        providers: {
          kisskh: { type: ["TVSeries"], region: [], status: [], update: [] },
          ole: { type: ["TVSeries"], region: [], update: [] },
        },
      }),
    );
    expect(config.catalog).toEqual([Provider.OLE, Provider.KISSKH]);
  });

  it("expands ole __all__ tiers", () => {
    const config = decodeConfig(
      encode({
        providers: {
          ole: {
            type: ["__all__"],
            region: ["__all__"],
            update: ["__all__"],
          },
        },
      }),
    );
    expect(config.catalog).toEqual([Provider.OLE]);
    expect(config.catalogs).toContain("ole.series.ShortDrama");
    expect(config.catalogs).toContain("ole.movie.Australian");
    expect(config.catalogs).toContain("ole.movie.Score");
  });

  it("decodes base64url configs (the config page emits url-safe base64)", () => {
    const config64 = Buffer.from(
      JSON.stringify({
        providers: {
          ole: { type: ["TVSeries"], region: ["Korean"], update: [] },
        },
      }),
      "utf-8",
    ).toString("base64url");
    expect(config64).not.toMatch(/[+/=]/);
    const config = decodeConfig(config64);
    expect(config.providers.ole).toMatchObject({
      type: ["TVSeries"],
      region: ["Korean"],
    });
    expect(config.catalog).toEqual([Provider.OLE]);
  });

  it("falls back to the default config on malformed input", () => {
    const fallback = decodeConfig("not-json-at-all");
    expect(fallback.catalog).toEqual([
      Provider.KISSKH,
      Provider.OLE,
      Provider.KUBB,
      Provider.CINEMAOS,
    ]);
    expect(fallback.catalogs.length).toBeGreaterThan(0);
    const wrongShape = decodeConfig(encode("just a string"));
    expect(wrongShape.providers.kisskh).toBeDefined();
    expect(wrongShape.providers.ole).toBeDefined();
    expect(wrongShape.providers.kubb).toBeDefined();
    expect(wrongShape.catalog).toEqual([
      Provider.KISSKH,
      Provider.OLE,
      Provider.KUBB,
      Provider.CINEMAOS,
    ]);
    let deep: Record<string, unknown> = { value: 1 };
    for (let i = 0; i < 100000; i++) deep = { nested: deep };
    const crashed = decodeConfig(encode(deep));
    expect(crashed.catalogs.length).toBeGreaterThan(0);
  });

  it("normalizes CinemaOS stream filters with defaults and explicit all", () => {
    const config = decodeConfig(
      encode({
        providers: {
          cinemaos: {
            service: ["Netflix"],
            network: [],
            streamLanguages: [" English ", "English", "हिन्दी", ""],
            streamQualities: ["1080p", "2160p", "1080p", ""],
          },
        },
      }),
    );
    expect(config.providers.cinemaos).toMatchObject({
      streamLanguages: ["English", "हिन्दी"],
      streamQualities: ["1080p", "2160p"],
    });

    const oldLink = decodeConfig(
      encode({
        providers: {
          cinemaos: { service: ["Netflix"], network: [] },
        },
      }),
    );
    expect(oldLink.providers.cinemaos).toMatchObject({
      streamLanguages: ["Original", "English"],
    });
    expect(oldLink.providers.cinemaos).not.toHaveProperty("streamQualities");

    const explicitAll = decodeConfig(
      encode({
        providers: {
          cinemaos: {
            service: ["Netflix"],
            network: [],
            streamLanguages: [],
            streamQualities: [],
          },
        },
      }),
    );
    expect(explicitAll.providers.cinemaos).toMatchObject({
      streamLanguages: [],
      streamQualities: [],
    });
  });

  it("decodes the saved default-config link into the built-in defaultConfig", () => {
    const savedLink = {
      language: "en",
      order: ["kisskh", "ole", "kubb", "cinemaos", "maccms"],
      providers: {
        kisskh: {
          order: ["update", "type", "region", "status"],
          type: ["TVSeries", "Movies"],
          region: ["Korean", "Chinese", "US"],
          status: [],
          update: ["Last Update"],
        },
        ole: {
          order: ["type", "region", "update"],
          type: ["TVSeries", "Movies", "Variety", "ShortDrama"],
          region: ["Chinese", "Hongkong", "US"],
          update: [],
        },
        kubb: {
          order: ["type", "region", "year", "quality", "sort"],
          type: ["TVSeries", "Movies"],
          region: ["Chinese", "Hongkong"],
          year: [],
          quality: [],
          sort: [],
        },
        cinemaos: {
          order: ["service", "network"],
          service: [...CINEMAOS_SERVICE_OPTIONS],
          network: [...CINEMAOS_NETWORK_OPTIONS],
          streamLanguages: ["Original", "English"],
        },
        maccms: {},
      },
    };
    const config = decodeConfig(
      Buffer.from(JSON.stringify(savedLink), "utf-8").toString("base64url"),
    );
    expect(config.catalogs).toEqual(defaultConfig.catalogs);
    expect(config.catalog).toEqual(defaultConfig.catalog);
    expect(config.stream).toEqual(defaultConfig.stream);
    expect(config.providers.kisskh).toEqual(defaultConfig.providers.kisskh);
    expect(config.providers.ole).toEqual(defaultConfig.providers.ole);
    expect(config.providers.kubb).toEqual(defaultConfig.providers.kubb);
    expect(config.providers.cinemaos).toEqual(defaultConfig.providers.cinemaos);
    expect(config.providers.maccms).toEqual({});
  });

  it("keeps MacCMS stream-only with empty settings", () => {
    const config = decodeConfig(
      encode({
        order: ["kisskh", "maccms"],
        providers: {
          kisskh: {
            mirrors: ["https://ignored.test"],
            type: ["TVSeries"],
            region: [],
            status: [],
            update: [],
          },
          maccms: {
            mirrors: ["https://ignored.test/api.php/provide/vod/"],
          },
        },
      }),
    );
    expect(config.providers.maccms).toEqual({});
    expect(config.stream).toEqual([
      Provider.KISSKH,
      Provider.MACCMS,
    ]);
    expect(config.catalog).toEqual([Provider.KISSKH]);
    expect(
      config.catalogs.some((id) => id.startsWith("maccms.")),
    ).toBe(false);
  });

  it("accepts a stream-only config instead of falling back to defaults", () => {
    const config = decodeConfig(
      encode({
        order: ["maccms"],
        providers: { maccms: { mirrors: ["https://ignored.test"] } },
      }),
    );
    expect(config.catalog).toEqual([]);
    expect(config.catalogs).toEqual([]);
    expect(config.stream).toEqual([Provider.MACCMS]);
    expect(config.providers.maccms).toEqual({});
  });

  it("keeps only known kisskh catalogs from legacy flat configs", () => {
    const config = decodeConfig(
      encode({
        catalogs: [
          "kisskh.series.Korean",
          "kisskh.series.Bogus",
          "onetouchtv.series.X",
          "kisskh.movie.Search",
        ],
        catalog: ["kisskh", "onetouchtv"],
        stream: ["kisskh"],
      }),
    );
    expect(config.catalogs).toEqual([
      "kisskh.series.Korean",
      "kisskh.movie.Search",
    ]);
    expect(config.catalog).toEqual([Provider.KISSKH]);
    expect(config.stream).toEqual([Provider.KISSKH]);
  });

  it("normalizes kubb tiers and appends the hidden search rows", () => {
    const config = decodeConfig(
      encode({
        order: ["kubb"],
        providers: {
          kubb: {
            type: ["TVSeries", "Bogus"],
            region: ["Chinese", "Atlantis"],
            year: ["ThisYear"],
            quality: ["8K"],
            sort: ["Popular"],
          },
        },
      }),
    );
    expect(config.providers.kubb).toEqual({
      order: ["type", "region", "year", "quality", "sort"],
      type: ["TVSeries"],
      region: ["Chinese"],
      year: ["ThisYear"],
      quality: [],
      sort: ["Popular"],
    });
    expect(config.catalog).toEqual([Provider.KUBB]);
    expect(config.catalogs).toEqual([
      "kubb.series.TVSeries",
      "kubb.series.Chinese",
      "kubb.movie.Chinese",
      "kubb.series.ThisYear",
      "kubb.movie.ThisYear",
      "kubb.series.Popular",
      "kubb.movie.Popular",
      ...KUBB_HIDDEN_CATALOGS,
    ]);
  });
});

describe("getResourceLimitResponse", () => {
  it("returns an empty subtitle list instead of a placeholder track", () => {
    const response = getResourceLimitResponse(
      "subtitles",
      "Too Many Requests\nRetry after 30 seconds",
      "https://addon.example.com",
    );
    expect(response).toEqual({ subtitles: [] });
  });

  it("keeps the placeholder entry for stream responses, linked to the requesting origin", () => {
    const response = getResourceLimitResponse(
      "stream",
      "wait",
      "https://addon.example.com",
    ) as { streams: { externalUrl?: string }[] };
    expect(response.streams.length).toBe(1);
    expect(response.streams[0]?.externalUrl).toBe("https://addon.example.com");
  });
});
