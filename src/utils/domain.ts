// Resource proxies encode their upstream URL in the path so its ?query/
// #fragment can't split the route. Callers pass the requesting client's own
// origin (src/utils/request.ts getRequestOrigin) — the one address guaranteed
// reachable from that client; no single deployment setting can be right for
// tunnel, LAN and localhost at once.
const encodeProxyUrl = (origin: string, resource: string, url: string) =>
  `${origin}/${resource}/${encodeURIComponent(url)}`;

// Subtitle tracks are served through the addon's /subtitle/ proxy (see
// src/api/router/stremio.ts).
export function createSubtitleProxyUrl(
  origin: string,
  subtitleUrl: string,
): string {
  return encodeProxyUrl(origin, "subtitle", subtitleUrl);
}

export const HLS_PROXY_PREFIX = "/hls/";

// MacCMS HLS playlists are served through the addon's /hls/ proxy. The
// relative path stays origin-independent in cached stream lists; the response
// renderer resolves it against the requesting origin.
export function createHlsProxyPath(upstreamUrl: string): string {
  return `${HLS_PROXY_PREFIX}${encodeURIComponent(upstreamUrl)}`;
}

export function createHlsProxyUrl(
  origin: string,
  upstreamUrl: string,
): string {
  return `${origin}${createHlsProxyPath(upstreamUrl)}`;
}

export function decodeProxyTarget(encoded: string): string {
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
}
