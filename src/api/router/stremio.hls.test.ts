import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.HLS_PROXY_REQUEST_LIMIT = "2";

const resolveHlsPlaylist = vi.hoisted(() => vi.fn());
const adBlockEnabled = vi.hoisted(() => vi.fn(() => true));
vi.mock("../../service/resource/hls-proxy.js", () => ({
  resolveHlsPlaylist: (...args: unknown[]) => resolveHlsPlaylist(...args),
}));
vi.mock("../../service/source-resolver.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../service/source-resolver.js")>();
  return {
    ...actual,
    maccmsAdBlockEnabled: () => adBlockEnabled(),
  };
});

const { default: stremio } = await import("./stremio.js");
const { isSeenHlsOrigin, rememberHlsOrigin } = await import(
  "../../service/resource/hls-origin.js"
);
const { createHlsProxyPath } = await import("../../utils/domain.js");

const hlsPath = createHlsProxyPath;
const request = (url: string, ip: string) =>
  stremio.request(hlsPath(url), { headers: { "x-forwarded-for": ip } });

beforeEach(() => {
  resolveHlsPlaylist.mockReset();
  adBlockEnabled.mockReset();
  adBlockEnabled.mockReturnValue(true);
});

describe("/hls playlist proxy", () => {
  it("serves rewritten playlists for remembered origins and admits new playlist origins", async () => {
    const ip = "7.0.0.1";
    const url = "https://master-hls.test/show/index.m3u8";
    const variant = "https://variant-hls.test/show/best.m3u8";
    rememberHlsOrigin("https://master-hls.test");
    resolveHlsPlaylist.mockResolvedValue({
      text: `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n/hls/${encodeURIComponent(variant)}`,
      filtered: false,
      origins: ["https://variant-hls.test"],
    });
    const response = await request(url, ip);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "application/vnd.apple.mpegurl; charset=utf-8",
    );
    expect(await response.text()).toContain("#EXTM3U");
    expect(resolveHlsPlaylist).toHaveBeenCalledWith(url);
    expect(isSeenHlsOrigin("https://variant-hls.test")).toBe(true);
  });

  it("rejects unseen origins, non-m3u8 paths and non-http(s) urls", async () => {
    expect((await request("https://unseen-hls.test/a.m3u8", "7.0.0.2")).status).toBe(
      400,
    );
    rememberHlsOrigin("https://bad-path-hls.test");
    expect(
      (await request("https://bad-path-hls.test/a.mp4", "7.0.0.20")).status,
    ).toBe(400);
    expect(
      (
        await stremio.request(hlsPath("ftp://bad-path-hls.test/a.m3u8"), {
          headers: { "x-forwarded-for": "7.0.0.21" },
        })
      ).status,
    ).toBe(400);
    expect(resolveHlsPlaylist).not.toHaveBeenCalled();
  });

  it("redirects to the upstream playlist when the fetch or playlist body fails", async () => {
    rememberHlsOrigin("https://fallback-hls.test");
    resolveHlsPlaylist.mockResolvedValue(null);
    const url = "https://fallback-hls.test/show/index.m3u8";
    const response = await request(url, "7.0.0.3");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(url);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("folds repeats of one playlist URL and budgets distinct playlist URLs", async () => {
    const ip = "7.0.0.4";
    rememberHlsOrigin("https://limit-hls.test");
    resolveHlsPlaylist.mockResolvedValue({
      text: "#EXTM3U\n",
      filtered: false,
      origins: [],
    });
    const first = "https://limit-hls.test/ep1/index.m3u8";
    const second = "https://limit-hls.test/ep2/index.m3u8";
    const third = "https://limit-hls.test/ep3/index.m3u8";
    expect((await request(first, ip)).status).toBe(200);
    expect((await request(second, ip)).status).toBe(200);
    const limited = await request(third, ip);
    expect(limited.status).toBe(429);
    expect(await limited.text()).toContain("Too Many Requests");
    expect(limited.headers.get("cache-control")).toBe("no-cache");
    // A repeat of an already-admitted playlist URL stays free.
    expect((await request(first, ip)).status).toBe(200);
  });

  it("falls back with a redirect without fetching when ad_block is disabled", async () => {
    adBlockEnabled.mockReturnValue(false);
    const url = "https://disabled-hls.test/unseen/index.m3u8";
    const response = await request(url, "7.0.0.5");
    expect(adBlockEnabled).toHaveBeenCalled();
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(url);
    expect(resolveHlsPlaylist).not.toHaveBeenCalled();
  });
});
