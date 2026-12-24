import { describe, expect, it, vi } from "vitest";
import { cache } from "../../utils/cache.js";
import { rememberSubtitleOrigin } from "../../service/resource/subtitle-origin.js";

vi.mock("../../service/resource/subtitle-vtt.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../service/resource/subtitle-vtt.js")>();
  return {
    ...actual,
    getSubtitleVtt: vi.fn(async (url: string) =>
      url.includes("ok")
        ? "WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.000\nhello"
        : null,
    ),
  };
});

// Small limit so the 429 path is reachable without 60 requests
process.env.SUBTITLES_PROXY_REQUEST_LIMIT = "2";

const { default: stremio } = await import("./stremio.js");
const { subtitleVttCacheKey } = await import(
  "../../service/resource/subtitle-vtt.js"
);

const encoded = (url: string) => `/subtitle/${encodeURIComponent(url)}`;
const request = (url: string, ip: string) =>
  stremio.request(encoded(url), { headers: { "x-forwarded-for": ip } });

describe("/subtitle proxy", () => {
  it("serves allowlisted http urls as vtt", async () => {
    const response = await request("http://kisskh.test/ok.en.srt", "1.1.1.1");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "text/vtt; charset=utf-8",
    );
    expect((await response.text()).startsWith("WEBVTT")).toBe(true);
  });

  it("rejects non-http(s) schemes and non-allowlisted hosts", async () => {
    expect((await request("file:///etc/passwd", "2.2.2.2")).status).toBe(400);
    expect((await request("https://evil.com/ok.srt", "2.2.2.2")).status).toBe(
      400,
    );
  });

  it("admits origins remembered from returned subtitle tracks", async () => {
    const url = "https://sub-runtime.test/ok.en.srt";
    expect((await request(url, "4.4.4.4")).status).toBe(400);
    rememberSubtitleOrigin("https://sub-runtime.test");
    expect((await request(url, "4.4.4.4")).status).toBe(200);
  });

  it("keeps repeats of one track free and rate limits distinct tracks", async () => {
    const ip = "3.3.3.3";
    const first = "https://sub.cdnvideo11.shop/ok.en.srt";
    const second = "https://sub.cdnvideo11.shop/ok.fr.srt";
    await request(first, ip);
    await request(second, ip);
    // Same track repeated right after the budget is spent stays free
    expect((await request(first, ip)).status).toBe(200);
    const limited = await request(
      "https://sub.cdnvideo11.shop/ok.de.srt",
      ip,
    );
    expect(limited.status).toBe(429);
    expect(limited.headers.get("cache-control")).toBe("no-cache");
    expect(limited.headers.get("retry-after")).toBeTruthy();
    // Players would try to parse the placeholder JSON as VTT and fail
    const body = await limited.text();
    expect(body).toContain("Retry after");
    expect(body).not.toContain("subtitles");
  });

  it("serves cached VTT responses without spending the proxy budget", async () => {
    const ip = "5.5.5.5";
    const cachedUrl = "http://kisskh.test/ok.cached.srt";
    cache.set(subtitleVttCacheKey(cachedUrl), "WEBVTT\n\ncached", 60 * 1000);
    for (let i = 0; i < 3; i += 1) {
      expect((await request(cachedUrl, ip)).status).toBe(200);
    }
    // The cached track consumed nothing: both uncached URLs still pass…
    expect((await request("http://kisskh.test/ok.one.srt", ip)).status).toBe(
      200,
    );
    expect((await request("http://kisskh.test/ok.two.srt", ip)).status).toBe(
      200,
    );
    // …and only the third distinct track is over the budget
    expect((await request("http://kisskh.test/ok.three.srt", ip)).status).toBe(
      429,
    );
  });
});
