import { AxiosRequestConfig } from "axios";
import { decryptSubtitle, srtToVtt } from "../../source/kisskh-subtitle.js";
import { axiosGet } from "../../utils/axios.js";
import { cache } from "../../utils/cache.js";
import { Logger } from "../../utils/logger.js";
import { getProxyUrl } from "../../utils/proxy/proxy.js";

const logger = new Logger("SUB");

// Subtitle text is immutable per URL — a long TTL is safe
const VTT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

const vttInFlight = new Map<string, Promise<string | null>>();

// One authority for the cached-VTT key, shared by the fetch and by the
// rate-limit cache-hit check.
export const subtitleVttCacheKey = (subtitleUrl: string): string =>
  `subtitle_vtt:${subtitleUrl}`;

export function subtitleVttCacheHit(subtitleUrl: string): boolean {
  return cache.get(subtitleVttCacheKey(subtitleUrl)) !== null;
}

/**
 * Fetch a subtitle from its source URL and return it as WebVTT, decrypting
 * kisskh-encrypted lines when present. Results are cached and concurrent
 * callers share one upstream fetch.
 */
export async function getSubtitleVtt(
  subtitleUrl: string,
): Promise<string | null> {
  const vttKey = subtitleVttCacheKey(subtitleUrl);

  const cached = cache.get(vttKey);
  if (cached !== null) {
    return cached;
  }
  const pending = vttInFlight.get(subtitleUrl);
  if (pending) return pending;

  const request = (async (): Promise<string | null> => {
    try {
      const config: AxiosRequestConfig = {
        responseType: "text",
        timeout: 20000,
      };
      let subtitleData = await axiosGet<string>(subtitleUrl, config);
      if (!subtitleData) {
        subtitleData = await axiosGet<string>(
          getProxyUrl(subtitleUrl),
          config,
        );
      }
      if (!subtitleData) return null;
      const text = decryptSubtitle(subtitleData);
      logger.log(`Subtitle → VTT | ${subtitleUrl}`);
      const vtt = srtToVtt(text);
      cache.set(vttKey, vtt, VTT_CACHE_TTL_MS, vtt.length * 2);
      return vtt;
    } catch (error: any) {
      logger.error(`Failed to prepare subtitle | ${error.message}`);
      return null;
    }
  })().finally(() => {
    vttInFlight.delete(subtitleUrl);
  });

  vttInFlight.set(subtitleUrl, request);
  return request;
}
