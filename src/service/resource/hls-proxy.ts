import { axiosGet } from "../../utils/axios.js";
import { TTL_MS } from "../../utils/cache.js";
import { BROWSER_HEADERS } from "../../utils/constant.js";
import { rewriteHlsPlaylist, type HlsPlaylistResult } from "./hls-playlist.js";

/**
 * Fetch an upstream HLS playlist and rewrite it for the /hls proxy. Reuses
 * the shared axios cache/retry/in-flight layer; null means fetch failed or
 * the response is not a valid playlist, so the route can fail open.
 */
export async function resolveHlsPlaylist(
  upstreamUrl: string,
): Promise<HlsPlaylistResult | null> {
  const playlist = await axiosGet<string>(
    upstreamUrl,
    {
      headers: {
        ...BROWSER_HEADERS,
        Accept:
          "application/vnd.apple.mpegurl, application/x-mpegURL, */*",
      },
      responseType: "text",
    },
    TTL_MS.stream,
  );
  if (typeof playlist !== "string") return null;
  return rewriteHlsPlaylist(playlist, upstreamUrl);
}
