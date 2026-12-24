import { describe, expect, it } from "vitest";
import type {
  CinemaosSettings,
  KubbSettings,
  KisskhSettings,
  OleSettings,
  UserConfig,
} from "../utils/config.js";
import { buildManifest, defaultConfig } from "./manifest.js";
import { Provider } from "../utils/config.js";
import { KISSKH_HIDDEN_CATALOGS, normalizeKisskhTiers } from "../source/kisskh-catalogs.js";
import { OLE_HIDDEN_CATALOGS, normalizeOleTiers } from "../source/ole-catalogs.js";
import { KUBB_HIDDEN_CATALOGS, normalizeKubbTiers } from "../source/kubb-catalogs.js";
import {
  CINEMAOS_NETWORK_OPTIONS,
  CINEMAOS_SERVICE_OPTIONS,
  expandCinemaosCatalogs,
} from "../source/cinemaos-catalogs.js";
import {
  MANIFEST_DESCRIPTION_ZH,
  PROVIDER_LABELS,
  TIER_LABELS_ZH,
} from "../utils/constant.js";

describe("buildManifest logo", () => {
  it("stamps the logo with the requesting origin without poisoning the memo", () => {
    const first = buildManifest(undefined, "https://a.example.com");
    expect(first.logo).toBe("https://a.example.com/img/lumix.ico");
    // The default-manifest memo must not pin the first origin it served
    const second = buildManifest(undefined, "https://b.example.com");
    expect(second.logo).toBe("https://b.example.com/img/lumix.ico");
  });
});

describe("buildManifest name", () => {
  const only = (...keys: string[]): UserConfig => ({
    ...defaultConfig,
    providers: Object.fromEntries(
      keys.map((key) => [key, defaultConfig.providers[key]!]),
    ),
  });

  it("lists the selected providers after the app name", () => {
    expect(buildManifest(only("kisskh")).name).toBe("lumix / kisskh");
    expect(buildManifest(only("kisskh", "kubb")).name).toBe(
      "lumix / kisskh | 酷播",
    );
  });

  it("lists every provider in the default manifest", () => {
    expect(buildManifest().name).toBe(
      "lumix / kisskh | 欧乐 | 酷播 | CinemaOS | MacCMS",
    );
  });

  it("omits a disabled stream-only provider from name and embedded config", () => {
    const { maccms: _removed, ...providers } = defaultConfig.providers;
    const manifest = buildManifest({
      ...defaultConfig,
      providers,
      stream: defaultConfig.stream.filter(
        (provider) => provider !== Provider.MACCMS,
      ),
    });
    expect(manifest.name).not.toContain("MacCMS");
    const embedded = JSON.parse(
      Buffer.from(manifest.config![0]!.default ?? "", "base64url").toString("utf-8"),
    );
    expect(embedded.providers).not.toHaveProperty("maccms");
  });
});

describe("defaultConfig", () => {
  it("pins the default kisskh tiers and order", () => {
    const kisskh = defaultConfig.providers.kisskh as KisskhSettings;
    expect(kisskh.order).toEqual(["update", "type", "region", "status"]);
    expect(kisskh.update).toEqual(["Last Update"]);
    expect(kisskh.type).toEqual(["TVSeries", "Movies"]);
    expect(kisskh.region).toEqual(["Korean", "Chinese", "US"]);
    // status defaults to none — no Ongoing/Completed rows anywhere
    expect(kisskh.status).toEqual([]);
  });

  it("pins the default ole tiers and order", () => {
    const ole = defaultConfig.providers.ole as OleSettings;
    expect(ole.order).toEqual(["type", "region", "update"]);
    expect(ole.type).toEqual(["TVSeries", "Movies", "Variety", "ShortDrama"]);
    expect(ole.region).toEqual(["Chinese", "Hongkong", "US"]);
    // update defaults to none — no Popular/Score rows anywhere
    expect(ole.update).toEqual([]);
  });

  it("pins the default kubb tiers — enabled alongside kisskh and ole", () => {
    const kubb = defaultConfig.providers.kubb as KubbSettings;
    expect(kubb.order).toEqual(["type", "region", "year", "quality", "sort"]);
    expect(kubb.type).toEqual(["TVSeries", "Movies"]);
    expect(kubb.region).toEqual(["Chinese", "Hongkong"]);
    // year/quality/sort default to none — no bucket or ranking rows
    expect(kubb.year).toEqual([]);
    expect(kubb.quality).toEqual([]);
    expect(kubb.sort).toEqual([]);
    // Third in line after kisskh and 欧乐: the unconfigured manifest and
    // default traffic scrape it too
    expect(defaultConfig.catalog).toEqual([
      Provider.KISSKH,
      Provider.OLE,
      Provider.KUBB,
      Provider.CINEMAOS,
    ]);
    expect(defaultConfig.stream).toEqual([
      Provider.KISSKH,
      Provider.OLE,
      Provider.KUBB,
      Provider.CINEMAOS,
      Provider.MACCMS,
    ]);
    expect(
      defaultConfig.catalogs.some((id) => id.startsWith("kubb.")),
    ).toBe(true);
    const cinemaos = defaultConfig.providers.cinemaos as CinemaosSettings;
    expect(cinemaos.order).toEqual(["service", "network"]);
    expect(cinemaos.service).toEqual([...CINEMAOS_SERVICE_OPTIONS]);
    expect(cinemaos.network).toEqual([...CINEMAOS_NETWORK_OPTIONS]);
    expect(cinemaos.streamLanguages).toEqual(["Original", "English"]);
    expect(cinemaos).not.toHaveProperty("streamQualities");
    // MacCMS is stream-only: it never adds catalog rows
    expect(defaultConfig.providers.maccms).toEqual({});
    expect(
      defaultConfig.catalogs.some((id) => id.startsWith("maccms.")),
    ).toBe(false);
  });

  it("builds a stream-only manifest when only MacCMS is configured", () => {
    const manifest = buildManifest({
      language: "en",
      providers: { maccms: {} },
      catalogs: [],
      catalog: [],
      stream: [Provider.MACCMS],
    });
    expect(manifest.resources).toContain("stream");
    expect(manifest.resources).not.toContain("catalog");
    expect(manifest.resources).not.toContain("meta");
    expect(manifest.catalogs).toEqual([]);
    expect(manifest.name).toBe("lumix / MacCMS");
  });

  it("expands the default tiers with no status or year rows, update rows first, kisskh then ole then kubb", () => {
    expect(defaultConfig.catalogs).toEqual([
      "kisskh.series.Last Update",
      "kisskh.movie.Last Update",
      "kisskh.series.TVSeries",
      "kisskh.movie.Movies",
      "kisskh.series.Korean",
      "kisskh.movie.Korean",
      "kisskh.series.Chinese",
      "kisskh.movie.Chinese",
      "kisskh.series.US",
      "kisskh.movie.US",
      ...KISSKH_HIDDEN_CATALOGS,
      "ole.series.TVSeries",
      "ole.movie.Movies",
      "ole.series.Variety",
      "ole.series.ShortDrama",
      "ole.series.Chinese",
      "ole.movie.Chinese",
      "ole.series.Hongkong",
      "ole.movie.Hongkong",
      "ole.series.US",
      "ole.movie.US",
      ...OLE_HIDDEN_CATALOGS,
      "kubb.series.TVSeries",
      "kubb.movie.Movies",
      "kubb.series.Chinese",
      "kubb.movie.Chinese",
      "kubb.series.Hongkong",
      "kubb.movie.Hongkong",
      ...KUBB_HIDDEN_CATALOGS,
      ...CINEMAOS_SERVICE_OPTIONS.flatMap((name) => [
        `cinemaos.movie.${name}`,
        `cinemaos.series.${name}`,
      ]),
      ...CINEMAOS_NETWORK_OPTIONS.map((name) => `cinemaos.series.${name}`),
      "cinemaos.series.Search",
      "cinemaos.movie.Search",
    ]);
  });

  it("serves the default catalogs in the unconfigured manifest", () => {
    const manifest = buildManifest(undefined);
    expect(manifest.catalogs.map((catalog) => catalog.id)).toEqual(
      defaultConfig.catalogs,
    );
  });
});

describe("buildManifest language", () => {
  const languageConfig = (language: "en" | "zh"): UserConfig => ({
    ...defaultConfig,
    language,
    catalogs: [
      "kisskh.series.Korean",
      "kisskh.movie.Search",
      "ole.movie.Chinese",
    ],
    catalog: [Provider.KISSKH, Provider.OLE],
    stream: [],
  });

  it("localizes catalog names and the description for a zh config", () => {
    const manifest = buildManifest(languageConfig("zh"));
    expect(manifest.description).toBe(MANIFEST_DESCRIPTION_ZH);
    expect(manifest.catalogs.map((catalog) => catalog.name)).toEqual([
      "[L/kisskh] 韩国",
      "[L/kisskh] 搜索",
      "[L/欧乐] 大陆",
    ]);
  });

  it("keeps the English catalog names and description otherwise", () => {
    const manifest = buildManifest(languageConfig("en"));
    expect(manifest.catalogs.map((catalog) => catalog.name)).toEqual([
      "[L/kisskh] Korean",
      "[L/kisskh] Search",
      "[L/欧乐] Chinese",
    ]);
    // Same description the unconfigured manifest serves
    expect(manifest.description).toBe(buildManifest(undefined).description);
  });

  it("labels every tier option of every provider in zh (no catalog name falls back to the raw token)", () => {
    const kisskh = normalizeKisskhTiers({
      type: ["__all__"],
      region: ["__all__"],
      status: ["__all__"],
      update: ["__all__"],
    });
    const ole = normalizeOleTiers({
      type: ["__all__"],
      region: ["__all__"],
      update: ["__all__"],
    });
    const kubb = normalizeKubbTiers({
      type: ["__all__"],
      region: ["__all__"],
      year: ["__all__"],
      quality: ["__all__"],
      sort: ["__all__"],
    });
    // Explicit tier keys: the normalized shapes also carry `order`, whose
    // entries (tier names) are not catalog options
    const options = new Set([
      ...kisskh.type,
      ...kisskh.region,
      ...kisskh.status,
      ...kisskh.update,
      ...ole.type,
      ...ole.region,
      ...ole.update,
      ...kubb.type,
      ...kubb.region,
      ...kubb.year,
      ...kubb.quality,
      ...kubb.sort,
      ...expandCinemaosCatalogs({
        order: ["service", "network"],
        service: ["__all__"],
        network: ["__all__"],
      }).map((id) => id.split(".")[2] ?? ""),
      // hidden search catalogs get manifest names too
      "Search",
    ]);
    expect(options.size).toBeGreaterThan(0);
    for (const option of options) {
      expect(TIER_LABELS_ZH[option], `missing zh label for ${option}`).toBeTruthy();
    }
    for (const provider of [
      Provider.KISSKH,
      Provider.OLE,
      Provider.KUBB,
      Provider.CINEMAOS,
      Provider.MACCMS,
    ]) {
      expect(PROVIDER_LABELS[provider], `missing label for ${provider}`).toBeTruthy();
    }
  });

});
