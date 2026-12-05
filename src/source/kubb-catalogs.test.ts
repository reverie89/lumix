import { describe, expect, it } from "vitest";
import {
  expandKubbCatalogs,
  getKubbQuery,
  normalizeKubbTiers,
} from "./kubb-catalogs.js";

describe("expandKubbCatalogs", () => {
  it("expands each type pick to its own row (Movies is the movie side)", () => {
    const ids = expandKubbCatalogs({
      type: ["Movies", "Anime"],
      region: [],
      year: [],
      quality: [],
      sort: [],
    });
    expect(ids.sort()).toEqual(["kubb.movie.Movies", "kubb.series.Anime"]);
  });

  it("adds a series and a movies row per region, year, quality and sort pick", () => {
    for (const [tier, pick] of [
      ["region", "Chinese"],
      ["year", "ThisYear"],
      ["quality", "4K"],
      ["sort", "Popular"],
    ] as const) {
      const ids = expandKubbCatalogs({
        type: [],
        region: [],
        year: [],
        quality: [],
        sort: [],
        [tier]: [pick],
      });
      expect(ids.sort()).toEqual([
        `kubb.movie.${pick}`,
        `kubb.series.${pick}`,
      ]);
    }
  });

  it("expands tiers in the configured order", () => {
    const ids = expandKubbCatalogs({
      order: ["sort", "type", "region"],
      type: ["TVSeries"],
      region: ["Korean"],
      year: [],
      quality: [],
      sort: ["Popular"],
    });
    expect(ids).toEqual([
      "kubb.series.Popular",
      "kubb.movie.Popular",
      "kubb.series.TVSeries",
      "kubb.series.Korean",
      "kubb.movie.Korean",
    ]);
  });

  it("drops unknown options", () => {
    const ids = expandKubbCatalogs({
      type: ["午夜版"],
      region: ["亚特兰蒂斯"],
      year: ["虚空"],
      quality: ["8K"],
      sort: ["Random"],
    });
    expect(ids).toEqual([]);
  });

  it("expands __all__ to every option of the tier", () => {
    const ids = expandKubbCatalogs({
      type: ["__all__"],
      region: ["__all__"],
      year: ["__all__"],
      quality: ["__all__"],
      sort: ["__all__"],
    });
    expect(ids).toContain("kubb.movie.Movies");
    expect(ids).toContain("kubb.series.TVSeries");
    expect(ids).toContain("kubb.series.Variety");
    expect(ids).toContain("kubb.series.Anime");
    expect(ids).toContain("kubb.series.ShortDrama");
    expect(ids).toContain("kubb.series.Western");
    expect(ids).toContain("kubb.movie.Others");
    expect(ids).toContain("kubb.series.ThisYear");
    expect(ids).toContain("kubb.movie.1080P");
    expect(ids).toContain("kubb.series.Latest");
  });
});

describe("getKubbQuery", () => {
  it("defaults the cid from the Stremio type and sorts by add time", () => {
    expect(getKubbQuery("Korean", "series")).toEqual({
      cid: "0,1,4",
      region: "韩国",
      year: "",
      quality: "",
      orderby: "0",
    });
    expect(getKubbQuery("Korean", "movie")).toMatchObject({ cid: "0,1,3" });
  });

  it("resolves type categories regardless of the Stremio type", () => {
    expect(getKubbQuery("Movies", "series")?.cid).toBe("0,1,3");
    expect(getKubbQuery("ShortDrama", "movie")?.cid).toBe("0,1,8");
    expect(getKubbQuery("Variety", "series")?.cid).toBe("0,1,5");
    expect(getKubbQuery("Anime", "series")?.cid).toBe("0,1,6");
  });

  it("resolves sort picks", () => {
    expect(getKubbQuery("Popular", "series")).toMatchObject({ orderby: "1" });
    expect(getKubbQuery("Score", "movie")).toMatchObject({ orderby: "2" });
    expect(getKubbQuery("Latest", "series")).toMatchObject({ orderby: "0" });
  });

  it("resolves region, year and quality picks", () => {
    expect(getKubbQuery("Chinese", "series")).toMatchObject({ region: "大陆" });
    expect(getKubbQuery("ThisYear", "movie")).toMatchObject({ year: "今年" });
    expect(getKubbQuery("1080P", "series")).toMatchObject({
      quality: "1080P",
    });
  });

  it("returns null for unknown names", () => {
    expect(getKubbQuery("Search", "series")).toBeNull();
    expect(getKubbQuery("US", "series")).toBeNull();
    expect(getKubbQuery("午夜版", "series")).toBeNull();
  });
});

describe("normalizeKubbTiers", () => {
  it("keeps known options in order and dedupes", () => {
    const tiers = normalizeKubbTiers({
      type: ["Movies", "Movies", "Bogus"],
      region: ["Chinese", "Western"],
      year: [],
      quality: ["4K"],
      sort: ["Popular"],
    });
    expect(tiers).toEqual({
      // No order given: the canonical tier order
      order: ["type", "region", "year", "quality", "sort"],
      type: ["Movies"],
      region: ["Chinese", "Western"],
      year: [],
      quality: ["4K"],
      sort: ["Popular"],
    });
  });

  it("normalizes the tier order: unknown dropped, missing appended", () => {
    const tiers = normalizeKubbTiers({
      order: ["quality", "bogus", "quality"],
      type: [],
      region: [],
      year: [],
      quality: [],
      sort: [],
    });
    expect(tiers.order).toEqual([
      "quality",
      "type",
      "region",
      "year",
      "sort",
    ]);
  });

  it("expands __all__ to every known option", () => {
    const tiers = normalizeKubbTiers({
      type: ["__all__"],
      region: ["__all__"],
      year: ["__all__"],
      quality: ["__all__"],
      sort: ["__all__"],
    });
    expect(tiers.type).toEqual([
      "TVSeries",
      "Movies",
      "Variety",
      "Anime",
      "ShortDrama",
    ]);
    expect(tiers.region).toEqual([
      "Chinese",
      "Hongkong",
      "Taiwanese",
      "Japanese",
      "Korean",
      "Western",
      "UK",
      "Thai",
      "Others",
    ]);
    expect(tiers.year).toEqual([
      "ThisYear",
      "LastYear",
      "Earlier",
      "Nineties",
      "Eighties",
      "Nostalgia",
    ]);
    expect(tiers.quality).toEqual(["4K", "1080P", "900P", "720P"]);
    expect(tiers.sort).toEqual(["Popular", "Score", "Latest"]);
  });
});
