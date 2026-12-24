import {
  CatalogHandlerArgs,
  ContentType,
  MetaDetail,
  MetaPreview,
  Stream,
  Subtitle,
} from "@stremio-addon/sdk";
import { MirrorFailover } from "../service/mirror-failover.js";
import { providerSourceUrls, SOURCES_PATH } from "../service/source-resolver.js";
import ProviderService from "../service/provider/provider-service.js";
import { axiosGet } from "../utils/axios.js";
import { Prefix, Provider, UserConfig } from "../utils/config.js";
import { MIRROR_FAIL_TTL_MS } from "../utils/constant.js";
import {
  MaccmsDetailError,
  RateLimitError,
} from "../utils/error.js";
import { sourceBaseKey } from "../utils/format.js";
import { matchTitles } from "../utils/fuse.js";
import { Logger } from "../utils/logger.js";
import { ContentDetail, titleAliases } from "./meta.js";
import { BaseProvider } from "./provider.js";

// MacCMS list rows share one shape across the public JSON APIs.
interface MaccmsVod {
  vod_id: number | string;
  vod_name: string;
  vod_year?: string;
  vod_play_from?: string;
  vod_play_url?: string;
  type_name?: string;
  vod_pic?: string;
}

interface MaccmsResponse {
  code?: number;
  msg?: string;
  list?: MaccmsVod[] | null;
}

export interface MaccmsEpisode {
  title: string;
  url: string;
  number: number;
}

export interface MaccmsSourceGroup {
  name: string;
  episodes: MaccmsEpisode[];
}

export interface MaccmsTarget {
  base: string;
  id: string;
  source: string;
  label?: string;
}

/**
 * Search rows carry the display title in `vod_name`; the shared matcher reads
 * `title`. Map rows once so both display and original-title searches match.
 */
function toSearchRows(rows: MaccmsVod[]): Array<{ id: string; title: string }> {
  return rows.flatMap((row) => {
    const id = String(row.vod_id ?? "").trim();
    const title = row.vod_name?.trim();
    return id && title ? [{ id, title }] : [];
  });
}

export function maccmsVariantLabel(
  title: string,
  aliases: string[],
): string | undefined {
  const trimmed = title.trim();
  const edgePunctuation =
    /^[\s\-_:：/|·()[\]（）【】]+|[\s\-_:：/|·()[\]（）【】]+$/g;
  for (const alias of [...aliases]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)) {
    if (trimmed === alias) return undefined;
    if (!trimmed.startsWith(alias)) continue;
    const label = trimmed.slice(alias.length).replace(edgePunctuation, "").trim();
    if (label) return label;
  }
  return undefined;
}

// A MacCMS API base is a full URL (e.g. .../api.php/provide/vod/); params
// preserve any existing query and path shape.
function apiUrl(base: string, params: Record<string, string>): string {
  const url = new URL(base);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

/** Encode every matched base/vod variant into one BaseProvider target. */
export function encodeMaccmsTargets(targets: MaccmsTarget[]): string {
  return Buffer.from(JSON.stringify(targets), "utf-8").toString("base64url");
}

/** Decode a multi-target; malformed input is null. */
export function decodeMaccmsTargets(value: string): MaccmsTarget[] | null {
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(value, "base64url").toString("utf-8"),
    );
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    const targets: MaccmsTarget[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") return null;
      const { base, id, source, label } = item as Record<string, unknown>;
      if (
        typeof base !== "string" ||
        typeof id !== "string" ||
        typeof source !== "string" ||
        !/^[A-Za-z0-9_-]+$/.test(id) ||
        source.trim().length === 0
      ) {
        return null;
      }
      if (label !== undefined && typeof label !== "string") return null;
      const url = new URL(base);
      if (url.protocol !== "http:" && url.protocol !== "https:") return null;
      targets.push({
        base,
        id,
        source,
        ...(label ? { label } : {}),
      });
    }
    return targets;
  } catch {
    return null;
  }
}

/** Episode label → 1-based number (`第01集`, `第1集完结`, `EP02`, `03`). */
export function parseMaccmsEpisodeNumber(label: string): number | null {
  const text = label.trim();
  const patterns = [
    /第\s*(\d+)\s*[集话期]/,
    /^(?:EP|E)\s*(\d+)\b/i,
    /^(\d+)\s*(?:[集话期])?$/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (!match) continue;
    const number = Number.parseInt(match[1] ?? "", 10);
    if (Number.isFinite(number) && number > 0) return number;
  }
  return null;
}

/**
 * MacCMS playlist fields: `vod_play_from` and `vod_play_url` are `$$$`-
 * separated groups (one per source), each episode row is `#`-separated and
 * shaped `title$url`. Groups line up by index; missing `from` names fall
 * back to the group index.
 */
export function parseMaccmsPlaylist(
  playFrom: string | undefined,
  playUrl: string | undefined,
): MaccmsSourceGroup[] {
  if (!playUrl) return [];
  const names = (playFrom ?? "").split("$$$");
  const groups = playUrl.split("$$$");
  const parsed: MaccmsSourceGroup[] = [];
  groups.forEach((groupText, index) => {
    const episodes: MaccmsEpisode[] = [];
    groupText
      .split("#")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .forEach((entry, episodeIndex) => {
        const dollar = entry.indexOf("$");
        const title = dollar >= 0 ? entry.slice(0, dollar).trim() : "";
        const url = (dollar >= 0 ? entry.slice(dollar + 1) : entry).trim();
        if (!url) return;
        const number =
          parseMaccmsEpisodeNumber(title) ?? episodes.length + 1;
        episodes.push({
          title: title || `第${episodeIndex + 1}集`,
          url,
          number,
        });
      });
    if (episodes.length > 0) {
      parsed.push({
        name: names[index]?.trim() || `group-${index + 1}`,
        episodes,
      });
    }
  });
  return parsed;
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/** True when the URL path itself is an HLS playlist (query ignored). */
export function isDirectM3u8Url(value: string): boolean {
  try {
    return /\.m3u8$/i.test(new URL(value).pathname);
  } catch {
    return false;
  }
}

/**
 * Extract the HLS playlist from a MacCMS share/play page. The pages embed
 * `var main = "/path/index.m3u8?sign=...";` (relative to the page origin);
 * fall back to any quoted `.m3u8` string when the shape changes.
 */
export function extractShareM3u8(
  html: string,
  pageUrl: string,
): string | null {
  const main = /\b(?:var|let|const)\s+main\s*=\s*["']([^"']+\.m3u8[^"']*)["']/i.exec(
    html,
  );
  const quoted = /["']([^"'\s]+\.m3u8(?:\?[^"']*)?)["']/i.exec(html);
  const candidate = main?.[1] ?? quoted?.[1];
  if (!candidate) return null;
  try {
    const resolved = new URL(candidate, pageUrl).toString();
    return isHttpUrl(resolved) ? resolved : null;
  } catch {
    return null;
  }
}

/**
 * Pick the episode for the requested number from every source group.
 * Groups whose url is a direct m3u8 come first; share links stay as
 * fallbacks for the caller to resolve. Missing episode numbers fall back to
 * the group's last episode (season packs / re-numbered shows), matching the
 * other providers' behavior.
 */
export function pickMaccmsEpisodeCandidates(
  groups: MaccmsSourceGroup[],
  episodeNumber: number,
): Array<{ group: MaccmsSourceGroup; episode: MaccmsEpisode }> {
  const candidates = groups.flatMap((group) => {
    const episode =
      group.episodes.find((candidate) => candidate.number === episodeNumber) ??
      group.episodes[group.episodes.length - 1];
    return episode ? [{ group, episode }] : [];
  });
  const direct = candidates.filter(({ episode }) =>
    isDirectM3u8Url(episode.url),
  );
  const share = candidates.filter(
    ({ episode }) => !isDirectM3u8Url(episode.url),
  );
  return [...direct, ...share];
}

const maccmsSources = providerSourceUrls(Provider.MACCMS);
if (maccmsSources.length === 0) {
  new Logger("MACCMS").warn(
    `No API bases configured | check ${SOURCES_PATH}`,
  );
}
const maccmsFailover = new MirrorFailover(
  MIRROR_FAIL_TTL_MS,
  maccmsSources[0] ?? "",
);

export class MaccmsScraper extends BaseProvider {
  readonly failover = maccmsFailover;
  // Stream-only: answers Cinemeta/Cinemeta-style imdb & tmdb ids, never
  // advertises its own catalog or meta ids.
  readonly supportedPrefix: Prefix[] = [Prefix.IMDB, Prefix.TMDB];

  // No provider-scoped id exists; db stream lookups key on the inbound id.
  protected providerIdField = "id" as const;

  // Share-resolved m3u8 urls carry a playback signature in the query.
  protected override dbStreamUrl(url: string): string {
    return url;
  }

  /** GET one MacCMS endpoint from a specific API base. */
  private async getApi(
    base: string,
    params: Record<string, string>,
  ): Promise<MaccmsVod[] | null> {
    const url = apiUrl(base, params);
    try {
      const payload = await maccmsFailover.get<MaccmsResponse>(url, {
        headers: this.headers,
      });
      if (!payload || !Array.isArray(payload.list)) {
        this.logger.warn(
          `API error | ${params.ac} ${payload?.msg ?? "no list"}`,
        );
        return null;
      }
      return payload.list;
    } catch (error) {
      this.logger.warn(`GET failed | ${params.ac}`);
      throw error;
    }
  }

  /**
   * Search every configured API base in order and collect every confident
   * match on each base (language/variant rows included). The display and
   * original title are both queried; no matching row on a base moves on to
   * the next base.
   */
  private async findOnBases(
    content: ContentDetail,
    config?: UserConfig,
  ): Promise<MaccmsTarget[]> {
    const aliases = titleAliases(content);
    let rateLimitError: unknown = null;
    const targets: MaccmsTarget[] = [];
    const seenTargets = new Set<string>();
    for (const base of providerSourceUrls(Provider.MACCMS)) {
      const matched = new Map<string, { id: string; title: string }>();
      for (const query of aliases) {
        this.logger.log(`GET search | ${query}`);
        try {
          const list = await this.getApi(base, {
            ac: "search",
            wd: query,
          });
          if (!list) continue;
          for (const row of matchTitles(
            toSearchRows(list),
            query,
            content.year,
          )) {
            matched.set(row.id, row);
          }
        } catch (error) {
          if (error instanceof RateLimitError) {
            rateLimitError = error;
          } else {
            this.logger.warn(`Search failed`);
          }
          // A failed base must not stop the next candidate
        }
      }
      if (matched.size === 0) continue;
      const source = this.displayName;
      for (const row of matched.values()) {
        const key = `${sourceBaseKey(base) ?? base}|${row.id}`;
        if (seenTargets.has(key)) continue;
        seenTargets.add(key);
        const label = maccmsVariantLabel(row.title, aliases);
        targets.push({
          base,
          id: row.id,
          source,
          ...(label ? { label } : {}),
        });
      }
    }
    if (targets.length === 0) {
      if (rateLimitError) throw rateLimitError;
      return [];
    }
    // Persist the provider row before BaseProvider.buildStream writes its
    // stream (streams FK-reference provider_content).
    await ProviderService.persistContentMapping(
      null,
      this.name,
      content.id,
      content.title,
      { year: content.year },
    );
    return targets;
  }

  public async getDetail(
    base: string,
    id: string,
  ): Promise<MaccmsVod> {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) {
      throw new MaccmsDetailError(`Invalid maccms id | ${id}`);
    }
    this.logger.log(`GET detail | ${this.name} | ${id}`);
    const list = await this.getApi(base, { ac: "detail", ids: id });
    const detail =
      list?.find((row) => String(row.vod_id) === id) ?? list?.[0];
    if (!detail) {
      throw new MaccmsDetailError(`Not found detail from id | ${id}`);
    }
    return detail;
  }

  async searchCatalog(
    _args: CatalogHandlerArgs,
    _config: UserConfig,
  ): Promise<MetaPreview[]> {
    return [];
  }

  async getCatalog(
    _args: CatalogHandlerArgs,
    _config: UserConfig,
  ): Promise<MetaPreview[]> {
    return [];
  }

  async getMeta(
    _content: ContentDetail,
    _type: ContentType,
    _config?: UserConfig,
  ): Promise<MetaDetail | null> {
    return null;
  }

  /**
   * MacCMS hardcodes its subtitles into the stream — no external tracks.
   */
  async getSubtitles(
    _content: ContentDetail,
    _config?: UserConfig,
  ): Promise<Subtitle[]> {
    return [];
  }

  protected async resolveStreamTarget(
    content: ContentDetail,
    config?: UserConfig,
  ): Promise<string | null> {
    const targets = await this.findOnBases(content, config);
    if (targets.length === 0) return null;
    return encodeMaccmsTargets(targets);
  }

  protected async generateStreams(
    extId: string,
    content: ContentDetail,
    config: UserConfig,
  ): Promise<Stream[]> {
    const targets = decodeMaccmsTargets(extId);
    if (!targets) {
      throw new MaccmsDetailError(`Invalid maccms target | ${extId}`);
    }
    const streams: Stream[] = [];
    const seenUrls = new Set<string>();
    for (const target of targets) {
      const detail = await this.getDetail(target.base, target.id);
      const groups = parseMaccmsPlaylist(
        detail.vod_play_from,
        detail.vod_play_url,
      );
      const candidates = pickMaccmsEpisodeCandidates(
        groups,
        content.episode ?? 1,
      );
      const resolved: Array<{ group: MaccmsSourceGroup; url: string }> = [];
      const rowUrls = new Set<string>();
      for (const { group, episode } of candidates) {
        let url: string | null = null;
        if (isDirectM3u8Url(episode.url)) {
          url = episode.url;
        } else if (isHttpUrl(episode.url)) {
          const html = await axiosGet<string>(episode.url, {
            headers: {
              ...this.headers,
              Accept: "text/html,application/xhtml+xml",
            },
          });
          if (html) url = extractShareM3u8(html, episode.url);
        }
        if (!url || rowUrls.has(url)) continue;
        rowUrls.add(url);
        resolved.push({ group, url });
      }
      const multiGroup = resolved.length > 1;
      for (const { group, url } of resolved) {
        if (seenUrls.has(url)) continue;
        seenUrls.add(url);
        const source =
          multiGroup && group.name
            ? `${target.source} · ${group.name}`
            : target.source;
        streams.push(
          ...(await this.buildStream(content.id, url, content, config, {
            source,
            label: target.label,
          })),
        );
      }
    }
    return streams;
  }
}
