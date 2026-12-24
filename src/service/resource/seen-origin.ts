import { TTL_MS } from "../../utils/cache.js";

export interface SeenOriginRegistry {
  remember(origin: string): void;
  isSeen(origin: string): boolean;
}

/**
 * Bounded allowlist of upstream origins observed in returned resource URLs.
 * Entries expire with the stream TTL so the registry cannot grow unbounded.
 * Each caller keeps its own instance: origins admitted for one proxy resource
 * must not widen another resource's allowlist.
 */
export function createSeenOriginRegistry(
  ttlMs: number = TTL_MS.stream,
): SeenOriginRegistry {
  const seenOrigins = new Map<string, number>();

  return {
    remember(origin: string) {
      const now = Date.now();
      for (const [seenOrigin, seenAt] of seenOrigins) {
        if (now - seenAt > ttlMs) {
          seenOrigins.delete(seenOrigin);
        }
      }
      seenOrigins.set(origin, now);
    },
    isSeen(origin: string) {
      const seenAt = seenOrigins.get(origin);
      if (!seenAt) return false;
      if (Date.now() - seenAt > ttlMs) {
        seenOrigins.delete(origin);
        return false;
      }
      return true;
    },
  };
}
