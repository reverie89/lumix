import { createHlsProxyPath } from "../../utils/domain.js";
import { isDirectM3u8Url } from "../../utils/format.js";

export interface HlsPlaylistResult {
  text: string;
  /** True when at least one repeated segment block was removed. */
  filtered: boolean;
  /** Origins of additional playlist URLs referenced by a rewritten master. */
  origins: string[];
}

const DISCONTINUITY = "#EXT-X-DISCONTINUITY";
const URI_ATTRIBUTE = /\bURI="([^"]*)"/g;

function tryResolveHttpUrl(value: string, baseUrl: string): string | null {
  try {
    const resolved = new URL(value, baseUrl);
    return resolved.protocol === "http:" || resolved.protocol === "https:"
      ? resolved.toString()
      : null;
  } catch {
    return null;
  }
}

function resolveHttpUrl(value: string, baseUrl: string): string {
  return tryResolveHttpUrl(value, baseUrl) ?? value;
}

function isPlaylistAttributeTag(line: string): boolean {
  return (
    line.startsWith("#EXT-X-MEDIA:") ||
    line.startsWith("#EXT-X-I-FRAME-STREAM-INF:")
  );
}

function rewriteUriAttributes(
  line: string,
  baseUrl: string,
  wrapMasterPlaylists: boolean,
  origins: Set<string>,
): string {
  if (!line.includes('URI="')) return line;
  const wrap = wrapMasterPlaylists && isPlaylistAttributeTag(line);
  return line.replace(URI_ATTRIBUTE, (match, value: string) => {
    const resolved = tryResolveHttpUrl(value, baseUrl);
    if (!resolved) return match;
    if (wrap && isDirectM3u8Url(resolved)) {
      origins.add(new URL(resolved).origin);
      return `URI="${createHlsProxyPath(resolved)}"`;
    }
    return `URI="${resolved}"`;
  });
}

function isMasterPlaylist(lines: string[]): boolean {
  return (
    lines.some((line) => line.startsWith("#EXT-X-STREAM-INF")) ||
    (lines.some((line) => line.startsWith("#EXT-X-MEDIA")) &&
      !lines.some((line) => line.startsWith("#EXTINF")))
  );
}

function rewriteMasterPlaylist(
  lines: string[],
  upstreamUrl: string,
): HlsPlaylistResult {
  const output: string[] = [];
  const origins = new Set<string>();
  let expectVariantUri = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (expectVariantUri && trimmed && !trimmed.startsWith("#")) {
      const resolved = tryResolveHttpUrl(trimmed, upstreamUrl);
      if (resolved && isDirectM3u8Url(resolved)) {
        origins.add(new URL(resolved).origin);
        output.push(createHlsProxyPath(resolved));
      } else {
        output.push(resolved ?? line);
      }
      expectVariantUri = false;
      continue;
    }
    if (line.startsWith("#EXT-X-STREAM-INF")) expectVariantUri = true;
    output.push(rewriteUriAttributes(line, upstreamUrl, true, origins));
  }
  return {
    text: output.join("\n"),
    filtered: false,
    origins: [...origins],
  };
}

function collapseDiscontinuities(lines: string[]): string[] {
  const output: string[] = [];
  let lastNonEmpty = "";
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === DISCONTINUITY && lastNonEmpty === DISCONTINUITY) {
      continue;
    }
    output.push(line);
    if (trimmed) lastNonEmpty = trimmed;
  }
  return output;
}

function rewriteMediaPlaylist(
  lines: string[],
  upstreamUrl: string,
): HlsPlaylistResult {
  const noOrigins = new Set<string>();
  const prefix: string[] = [];
  const entries: Array<{ lines: string[]; uri: string }> = [];
  let gap: string[] = [];
  let pending: string[] | null = null;
  let started = false;

  for (const rawLine of lines) {
    const line = rewriteUriAttributes(rawLine, upstreamUrl, false, noOrigins);
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith("#")) {
      const resolved = tryResolveHttpUrl(trimmed, upstreamUrl);
      const uriLine = resolved ?? line;
      if (started && pending) {
        pending.push(uriLine);
        entries.push({ lines: pending, uri: resolved ?? trimmed });
        pending = null;
        gap = [];
      } else if (started) {
        entries.push({ lines: [...gap, uriLine], uri: resolved ?? trimmed });
        gap = [];
      } else {
        prefix.push(uriLine);
      }
      continue;
    }
    if (line.startsWith("#EXTINF")) {
      started = true;
      pending = [...gap, line];
      gap = [];
      continue;
    }
    if (!started) {
      prefix.push(line);
    } else if (pending) {
      pending.push(line);
    } else {
      gap.push(line);
    }
  }
  const suffix = pending ? [...pending, ...gap] : gap;

  const uris = entries.map((entry) => entry.uri);
  const remove = new Set<number>();
  for (let i = 0; i < uris.length - 1; i += 1) {
    for (let j = i + 1; j < uris.length - 1; j += 1) {
      if (uris[i] !== uris[j] || uris[i + 1] !== uris[j + 1]) continue;
      let length = 2;
      while (
        i + length < uris.length &&
        j + length < uris.length &&
        uris[i + length] === uris[j + length]
      ) {
        length += 1;
      }
      for (let k = 0; k < length; k += 1) {
        remove.add(i + k);
        remove.add(j + k);
      }
    }
  }

  const output = [...prefix];
  entries.forEach((entry, index) => {
    if (!remove.has(index)) output.push(...entry.lines);
  });
  output.push(...suffix);
  return {
    text: collapseDiscontinuities(output).join("\n"),
    filtered: remove.size > 0,
    origins: [],
  };
}

/**
 * Normalize an upstream HLS playlist for serving through the addon's /hls
 * proxy: media playlists drop repeated contiguous segment-URL blocks (the
 * duplicated ad pods) and absolutize relative URI references; master
 * playlists route their variant/rendition playlists back through the proxy.
 * Returns null when the input is not an HLS playlist.
 */
export function rewriteHlsPlaylist(
  input: string,
  upstreamUrl: string,
): HlsPlaylistResult | null {
  const normalized = input.replace(/^\uFEFF/, "");
  const lines = normalized.split(/\r?\n/);
  const first = lines.find((line) => line.trim());
  if (!first?.trim().startsWith("#EXTM3U")) return null;
  if (isMasterPlaylist(lines)) {
    return rewriteMasterPlaylist(lines, upstreamUrl);
  }
  return rewriteMediaPlaylist(lines, upstreamUrl);
}
