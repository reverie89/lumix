import { createSeenOriginRegistry } from "./seen-origin.js";

// Providers serve subtitle lists from origins that need not be statically
// allowlisted. The /subtitle proxy admits origins actually seen serving a
// returned track.
const seenSubtitleOrigins = createSeenOriginRegistry();

export function rememberSubtitleOrigin(origin: string): void {
  seenSubtitleOrigins.remember(origin);
}

export function isSeenSubtitleOrigin(origin: string): boolean {
  return seenSubtitleOrigins.isSeen(origin);
}
