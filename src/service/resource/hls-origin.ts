import { createSeenOriginRegistry } from "./seen-origin.js";

// MacCMS HLS playlists are proxied through /hls. Only origins observed in
// returned stream URLs or rewritten master playlists are admitted there.
const seenHlsOrigins = createSeenOriginRegistry();

export function rememberHlsOrigin(origin: string): void {
  seenHlsOrigins.remember(origin);
}

export function isSeenHlsOrigin(origin: string): boolean {
  return seenHlsOrigins.isSeen(origin);
}
