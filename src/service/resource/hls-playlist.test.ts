import { describe, expect, it } from "vitest";
import { createHlsProxyPath } from "../../utils/domain.js";
import { rewriteHlsPlaylist } from "./hls-playlist.js";

const repeatedMediaPlaylist = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:4
#EXT-X-PLAYLIST-TYPE:VOD
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:2,
https://media.test/content-1.ts
#EXTINF:2,
https://media.test/content-2.ts
#EXT-X-DISCONTINUITY
#EXTINF:2,
https://media.test/ad-1.ts
#EXTINF:2,
https://media.test/ad-2.ts
#EXT-X-DISCONTINUITY
#EXTINF:2,
https://media.test/content-3.ts
#EXT-X-DISCONTINUITY
#EXTINF:2,
https://media.test/ad-1.ts
#EXTINF:2,
https://media.test/ad-2.ts
#EXT-X-DISCONTINUITY
#EXTINF:2,
https://media.test/content-4.ts
#EXT-X-ENDLIST
`;

describe("rewriteHlsPlaylist media playlists", () => {
  it("removes every occurrence of a repeated contiguous segment block", () => {
    const result = rewriteHlsPlaylist(
      repeatedMediaPlaylist,
      "https://media.test/show/ep/index.m3u8",
    );
    expect(result?.filtered).toBe(true);
    const lines = result?.text.split("\n") ?? [];
    expect(lines).toContain("https://media.test/content-1.ts");
    expect(lines).toContain("https://media.test/content-2.ts");
    expect(lines).toContain("https://media.test/content-3.ts");
    expect(lines).toContain("https://media.test/content-4.ts");
    expect(lines.some((line) => line.includes("ad-1.ts"))).toBe(false);
    expect(lines.some((line) => line.includes("ad-2.ts"))).toBe(false);
    expect(lines.at(-1)).toBe("");
    expect(lines.at(-2)).toBe("#EXT-X-ENDLIST");
    expect(lines.filter((line) => line === "#EXT-X-DISCONTINUITY")).toHaveLength(2);
  });

  it("leaves a clean playlist unchanged", () => {
    const clean = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:4
#EXTINF:2,
https://media.test/only-1.ts
#EXTINF:2,
https://media.test/only-2.ts
#EXT-X-ENDLIST
`;
    const result = rewriteHlsPlaylist(
      clean,
      "https://media.test/show/ep/index.m3u8",
    );
    expect(result?.filtered).toBe(false);
    expect(result?.text).toBe(clean);
  });

  it("does not remove an isolated repeated segment URL without a repeated block", () => {
    const single = `#EXTM3U
#EXT-X-VERSION:3
#EXTINF:2,
https://media.test/a.ts
#EXTINF:2,
https://media.test/b.ts
#EXTINF:2,
https://media.test/a.ts
#EXTINF:2,
https://media.test/c.ts
#EXT-X-ENDLIST
`;
    const result = rewriteHlsPlaylist(
      single,
      "https://media.test/show/ep/index.m3u8",
    );
    expect(result?.filtered).toBe(false);
    expect(result?.text).toBe(single);
  });

  it("resolves relative segment and attribute URIs against the upstream URL", () => {
    const relative = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:4
#EXT-X-MAP:URI="init.mp4"
#EXTINF:2,
seg/1.ts
#EXTINF:2,
seg/2.ts
#EXT-X-ENDLIST
`;
    const result = rewriteHlsPlaylist(
      relative,
      "https://media.test/show/ep/index.m3u8?sign=1",
    );
    expect(result?.filtered).toBe(false);
    expect(result?.text).toContain(
      'URI="https://media.test/show/ep/init.mp4"',
    );
    expect(result?.text).toContain("https://media.test/show/ep/seg/1.ts");
    expect(result?.text).toContain("https://media.test/show/ep/seg/2.ts");
  });
});

describe("rewriteHlsPlaylist master playlists", () => {
  const master = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="English",URI="audio/index.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=960000,AUDIO="audio"
960kb/hls/index.m3u8
#EXT-X-SESSION-KEY:METHOD=AES-128,URI="keys/key.bin"
`;

  it("routes variants and renditions through the proxy and resolves other URIs", () => {
    const result = rewriteHlsPlaylist(
      master,
      "https://media.test/20250830/ID/master.m3u8",
    );
    const base = "https://media.test/20250830/ID";
    expect(result?.filtered).toBe(false);
    expect(result?.origins).toEqual(["https://media.test"]);
    expect(result?.text).toContain(
      createHlsProxyPath(`${base}/audio/index.m3u8`),
    );
    expect(result?.text).toContain(
      createHlsProxyPath(`${base}/960kb/hls/index.m3u8`),
    );
    expect(result?.text).toContain(`URI="${base}/keys/key.bin"`);
  });

  it("does not treat master variant lines as media segments", () => {
    const repeatedMaster = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=1
https://media.test/v.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2
https://media.test/v.m3u8
`;
    const result = rewriteHlsPlaylist(
      repeatedMaster,
      "https://media.test/master.m3u8",
    );
    expect(result?.filtered).toBe(false);
    expect(result?.text.split("\n").filter((line) => line.startsWith("/hls/"))).toHaveLength(2);
  });
});

describe("rewriteHlsPlaylist invalid input", () => {
  it("returns null for non-playlist bodies", () => {
    expect(
      rewriteHlsPlaylist("<html>not a playlist</html>", "https://media.test/"),
    ).toBeNull();
    expect(rewriteHlsPlaylist("", "https://media.test/")).toBeNull();
  });
});
