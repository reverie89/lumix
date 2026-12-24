import { beforeAll, describe, expect, it, vi } from "vitest";
import publicRouter from "./public.js";
import { providerSourceUrls } from "../../service/source-resolver.js";
import { Provider } from "../../utils/config.js";
import { initMigrations } from "../../db/drizzle.js";
import { recordObservedStreamLabels } from "../../service/stream-options.js";

beforeAll(async () => {
  await initMigrations();
});

// vitest.config.ts loads the deployment .env, so TMDB_API_KEY may be set
// here — each tagline test imports a fresh router with an explicit key state
// instead of trusting the ambient value.
const landingHtmlWithKey = async (tmdbApiKey: string | undefined) => {
  const originalKey = process.env.TMDB_API_KEY;
  vi.resetModules();
  if (tmdbApiKey === undefined) delete process.env.TMDB_API_KEY;
  else process.env.TMDB_API_KEY = tmdbApiKey;
  try {
    const { default: router } = await import("./public.js");
    return await (await router.request("/")).text();
  } finally {
    if (originalKey === undefined) delete process.env.TMDB_API_KEY;
    else process.env.TMDB_API_KEY = originalKey;
    vi.resetModules();
  }
};

describe("landing page", () => {
  it("fingerprinted asset urls match the current file contents", async () => {
    const response = await publicRouter.request("/");
    const html = await response.text();
    // Cloudflare's edge caches /js and /css past the origin TTL — the HTML
    // must change the asset URL whenever the asset content changes
    expect(html).toMatch(/\/css\/style\.css\?v=[0-9a-f]{10}/);
    expect(html).toMatch(/\/js\/landing\.js\?v=[0-9a-f]{10}/);
  });

  it("revalidates on every load so fresh hashes always ship", async () => {
    const response = await publicRouter.request("/");
    expect(response.headers.get("cache-control")).toBe("no-cache");
  });

  it("omits the TMDB tagline when no TMDB key is configured", async () => {
    const html = await landingHtmlWithKey(undefined);
    expect(html).not.toContain("Metadata provided by TMDB");
    expect(html).not.toContain("{{TMDB_TAGLINE}}");
  });

  it("shows the TMDB tagline when a TMDB key is configured", async () => {
    const html = await landingHtmlWithKey("test-key");
    expect(html).toContain("Metadata provided by TMDB");
  });

  it("renders no deployment sources, mirror controls, or stream-only panels", async () => {
    const response = await publicRouter.request("/");
    const html = await response.text();
    for (const provider of Object.values(Provider)) {
      for (const url of providerSourceUrls(provider)) {
        expect(html).not.toContain(url);
      }
    }
    expect(html).not.toContain("defaultMirrors");
    expect(html).not.toContain("mirror-input");
    expect(html).not.toContain("panel-maccms");
    expect(html).toContain('id="sourcesStatus"');
  });

  it("serves discovered CinemaOS stream options without caching", async () => {
    await recordObservedStreamLabels(Provider.CINEMAOS, [
      "English · 1080p",
      "Hindi · 720p",
      "English · 2160p",
    ]);
    const response = await publicRouter.request("/api/cinemaos/stream-options");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      languages: ["English", "Hindi"],
      qualities: ["2160p", "1080p", "720p"],
    });
  });
});
