import { describe, expect, it } from "vitest";
import { cache } from "../../utils/cache.js";

// Tiny budget so the placeholder path is reachable without a request storm
process.env.CATALOG_REQUEST_LIMIT = "1";

const { default: stremio } = await import("./stremio.js");
const { catalogCacheHit } = await import("../../lib/addon.js");

const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value), "utf-8").toString("base64");

const BOARD_ID = "kisskh.series.Korean";
const CACHED_METAS = {
  metas: [{ id: "tt123", type: "series", name: "Cached Row" }],
  cacheMaxAge: 2 * 60 * 60,
};
const seed = (key: string) => cache.set(key, CACHED_METAS, 60 * 1000);
const request = (url: string, ip: string, warm = false) =>
  stremio.request(url, {
    headers: {
      "x-forwarded-for": ip,
      ...(warm ? { "x-lumix-warm": "1" } : {}),
    },
  });

// "zzz" matches no provider: the handler answers empty without touching
// the network, but the limiter still counts the request
const uncached = (ip: string, id = "zzz.series.Board", warm = false) =>
  request(`/catalog/series/${id}.json`, ip, warm);

describe("catalog rate-limit bypass", () => {
  it("counts uncached catalogs and serves the placeholder over budget", async () => {
    const ip = "9.9.0.1";
    expect(await (await uncached(ip)).json()).toEqual({ metas: [] });
    const limited = await uncached(ip, "zzz.series.Other");
    expect(limited.status).toBe(200);
    expect(limited.headers.get("cache-control")).toBe("no-cache");
    const body = await limited.json();
    expect(body.metas[0].id).toBe("catalog.ratelimit");
    expect(body.metas[0].name).toContain("Rate Limit");
  });

  it("serves cached pages without counting against the budget", async () => {
    const ip = "9.9.0.2";
    seed(`catalog:series:${BOARD_ID}:undefined:undefined`);
    seed(`catalog:series:${BOARD_ID}:100:undefined`);
    // Burn the single-request budget first
    expect(await (await uncached(ip)).json()).toEqual({ metas: [] });
    // Cached pages stay served — repeat hits included
    for (const url of [
      `/catalog/series/${BOARD_ID}.json`,
      `/catalog/series/${BOARD_ID}.json`,
      `/catalog/series/${BOARD_ID}/skip=100.json`,
    ]) {
      const response = await request(url, ip);
      expect(response.headers.get("cache-control")).toBe("no-cache");
      const body = await response.json();
      expect(body.metas[0].name).toBe("Cached Row");
    }
    // A cache miss is still counted: over budget it gets the placeholder
    const limited = await uncached(ip, "zzz.series.Other");
    expect((await limited.json()).metas[0].id).toBe("catalog.ratelimit");
  });

  it("serves config-scoped catalogs from the same cached pages", async () => {
    const ip = "9.9.0.3";
    seed(`catalog:series:${BOARD_ID}:undefined:undefined`);
    const response = await request(
      `/${encode({})}/catalog/series/${BOARD_ID}.json`,
      ip,
    );
    expect((await response.json()).metas[0].name).toBe("Cached Row");
  });

  it("keeps the boot's warm traffic out of the budget", async () => {
    const ip = "9.9.0.4";
    expect(await (await uncached(ip, "zzz.series.Board", true)).json()).toEqual({
      metas: [],
    });
    // The warm request consumed nothing: the next uncached one still passes…
    expect(await (await uncached(ip, "zzz.series.Other")).json()).toEqual({
      metas: [],
    });
    // …and only now is the budget spent
    const limited = await uncached(ip, "zzz.series.Again");
    expect((await limited.json()).metas[0].id).toBe("catalog.ratelimit");
  });
});

describe("catalogCacheHit", () => {
  it("matches every URL shape the addon routes accept", () => {
    seed(`catalog:series:${BOARD_ID}:undefined:undefined`);
    seed(`catalog:series:${BOARD_ID}:100:undefined`);
    seed("catalog:series:kisskh.series.Search:undefined:my hero");
    seed("catalog:series:kisskh.series.Search:100:my hero");
    expect(catalogCacheHit(`/catalog/series/${BOARD_ID}.json`)).toBe(true);
    expect(catalogCacheHit(`/catalog/series/${BOARD_ID}/skip=100.json`)).toBe(
      true,
    );
    expect(
      catalogCacheHit(`/${encode({})}/catalog/series/${BOARD_ID}.json`),
    ).toBe(true);
    expect(
      catalogCacheHit(
        "/catalog/series/kisskh.series.Search/search=my%20hero.json",
      ),
    ).toBe(true);
    expect(
      catalogCacheHit(
        "/catalog/series/kisskh.series.Search/search=my%20hero&skip=100.json",
      ),
    ).toBe(true);
  });

  it("reads misses, other resources and malformed paths as no hit", () => {
    expect(catalogCacheHit(`/catalog/series/${BOARD_ID}/skip=200.json`)).toBe(
      false,
    );
    expect(catalogCacheHit(`/catalog/movie/${BOARD_ID}.json`)).toBe(false);
    expect(catalogCacheHit(`/meta/series/${BOARD_ID}.json`)).toBe(false);
    expect(catalogCacheHit("/manifest.json")).toBe(false);
    expect(catalogCacheHit("/catalog/series")).toBe(false);
  });
});
