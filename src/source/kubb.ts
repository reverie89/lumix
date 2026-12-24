import {
  CatalogHandlerArgs,
  ContentType,
  MetaDetail,
  MetaPreview,
  MetaVideo,
  Stream,
  Subtitle,
} from "@stremio-addon/sdk";
import crypto from "node:crypto";
import { axiosGet } from "../utils/axios.js";
import { cache } from "../utils/cache.js";
import { Prefix, Provider, UserConfig } from "../utils/config.js";
import { MirrorFailover } from "../service/mirror-failover.js";
import { providerSourceUrls, SOURCES_PATH } from "../service/source-resolver.js";
import ProviderService from "../service/provider/provider-service.js";
import { MIRROR_FAIL_TTL_MS } from "../utils/constant.js";
import { KubbDetailError, RateLimitError, handleError } from "../utils/error.js";
import { safeYear } from "../utils/format.js";
import { findTitleMatch } from "../utils/fuse.js";
import { Logger } from "../utils/logger.js";
import { getKubbQuery } from "./kubb-catalogs.js";
import { ContentDetail, titleAliases } from "./meta.js";
import { BaseProvider } from "./provider.js";
import { tmdb, tmdbLanguage } from "./tmdb.js";

/**
 * The API host family behind one deployment source runs byte-identical APIs
 * on the m10./rankv21./static. subdomains of its domain. A source may name
 * the family root or any of its subdomains — the prefix is stripped so every
 * spelling derives one family.
 */
export interface KubbFamily {
  api: string;
  rank: string;
  image: string;
  site: string;
}

export function kubbFamily(mirror: string): KubbFamily | null {
  try {
    const url = new URL(mirror);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const host = url.hostname
      .toLowerCase()
      .replace(/^(m10|rankv21|static|www)\./, "");
    return {
      api: `https://m10.${host}`,
      rank: `https://rankv21.${host}`,
      image: `https://static.${host}`,
      site: `https://www.${host}/`,
    };
  } catch {
    return null;
  }
}

/**
 * The signing cert the site ships with its page (the flat `pConfig` object
 * inside the page's state JSON): vv = md5(publicKey + "&" +
 * lowercaseDecodedQuery + "&" + privateKey[0]), sent as &vv=<vv>&pub=
 * <publicKey>. The page can rotate the pair at any time, so it is fetched
 * per host family and cached — never hardcoded; a stale cert answers
 * 用户签名错误 on every signed call.
 */
export interface KubbCert {
  publicKey: string;
  privateKey: string;
}

/** The envelope msg a rotated cert produces on every signed call. */
const SIGNATURE_ERROR = "用户签名错误";

const md5 = (s: string) => crypto.createHash("md5").update(s).digest("hex");

/**
 * Pull the pConfig cert out of the page HTML: a flat
 * `{"publicKey":"...","privateKey":["..."]}` object, embedded either in the
 * page's state JSON (`"pConfig":{...}`) or as a `window.pConfig={...}`
 * assignment. Anything else — no blob, nested shapes, missing fields — is
 * null.
 */
export function extractPageCert(html: string): KubbCert | null {
  const match = /"?pConfig"?\s*[:=]\s*(\{[^{}]*\})/.exec(html);
  if (!match?.[1]) return null;
  try {
    const parsed = JSON.parse(match[1]) as {
      publicKey?: unknown;
      privateKey?: unknown;
    };
    const privateKey = Array.isArray(parsed.privateKey)
      ? parsed.privateKey[0]
      : parsed.privateKey;
    if (
      typeof parsed.publicKey !== "string" ||
      parsed.publicKey.length === 0 ||
      typeof privateKey !== "string" ||
      privateKey.length === 0
    ) {
      return null;
    }
    return { publicKey: parsed.publicKey, privateKey };
  } catch {
    return null;
  }
}

/**
 * The site signs the query with every value percent-DECODED (its get_query
 * decodeURIComponent's each value, folding "+" to space) and lowercased.
 * Signing the encoded form — or the raw form with uppercase passes — fails
 * with 用户签名错误 on any non-ASCII value (region/year names are Chinese).
 */
export function decodeQueryValues(query: string): string {
  return query
    .split("&")
    .map((pair) => {
      const eq = pair.indexOf("=");
      if (eq === -1) return pair;
      const key = pair.slice(0, eq);
      const value = pair.slice(eq + 1).replace(/\+/g, " ");
      let decoded = value;
      try {
        decoded = decodeURIComponent(value);
      } catch {
        // Keep the raw value; the upstream sees exactly what we signed
      }
      return `${key}=${decoded}`;
    })
    .join("&");
}

/** The `vv`/`pub` pair for a query under a page cert — pinned by a
 * live-accepted signature in kubb.test.ts. */
export function kubbSignature(query: string, cert: KubbCert): string {
  const vv = md5(
    `${cert.publicKey}&${decodeQueryValues(query).toLowerCase()}&${cert.privateKey}`,
  );
  return `vv=${vv}&pub=${cert.publicKey}`;
}

// kubb API rows: catalog list, briefsearch hits and the detail info share the
// shape; the alphanumeric `key` is the stable external id (rows carry no
// numeric id, and detail/episodes/play all accept the key).
interface KubbItem {
  key?: string;
  title: string;
  image?: string;
  imgPath?: string;
  contxt?: string;
  year?: number;
  score?: string;
  lastName?: string;
  regional?: string;
  language?: string;
  atypeName?: string;
  cid?: string;
  post_Year?: string;
  directors?: string[];
  stars?: string[];
}
interface ListData {
  recordcount?: number;
  result: KubbItem[] | null;
}
interface KubbEpisode {
  id: number;
  key: string;
  name: string;
  isVip: boolean;
}
interface PlaylistGroup {
  playList: KubbEpisode[] | null;
}
interface FlvPath {
  isHls: boolean;
  result?: string | null;
}
interface PlayInfo {
  uniqueKey?: string;
  needLogin?: number;
  flvPathList: FlvPath[] | null;
}
interface ApiResponse<T> {
  data: { code: number; msg?: string; info: T } | null;
}

// Rows that must never surface: the adult trees live outside the section
// cids, but briefsearch spans them — its shelf names gate what passes.
const MOVIE_SHELVES = new Set(["电影"]);
const SERIES_SHELVES = new Set(["电视剧", "综艺", "动漫", "短剧", "纪录片"]);

function isPlayable(item: KubbItem, type: ContentType): boolean {
  const shelf = item.atypeName ?? "";
  return type === "movie" ? MOVIE_SHELVES.has(shelf) : SERIES_SHELVES.has(shelf);
}

// Shared source health: every kubb request feeds the same origin metrics.
// The last-resort fallback degrades to "" when no family is deployed —
// request building fails and the warning says why.
const kubbSources = providerSourceUrls(Provider.KUBB);
if (kubbSources.length === 0) {
  new Logger("KUBB").warn(
    `No host families configured | check ${SOURCES_PATH}`,
  );
}
const kubbFailover = new MirrorFailover(
  MIRROR_FAIL_TTL_MS,
  kubbSources[0] ?? "",
);

export class KubbScraper extends BaseProvider {
  readonly failover = kubbFailover;
  readonly supportedPrefix: Prefix[] = [
    Prefix.IMDB,
    Prefix.TMDB,
    Prefix.KUBB,
  ];
  private readonly pageSize = 16;

  protected providerIdField = "kubbId" as const;

  /**
   * kubb's signed m3u8 carries its playback credential in the query
   * (vendtime/vhash) — the db replay row must keep the full url.
   */
  protected override dbStreamUrl(url: string): string {
    return url;
  }

  getFamily(_config?: UserConfig, source?: string): KubbFamily | null {
    return kubbFamily(
      source ?? kubbFailover.select(providerSourceUrls(Provider.KUBB)),
    );
  }

  private imageUrlForFamily(
    path: string | undefined,
    family: KubbFamily | null,
  ): string {
    if (!path) return "";
    if (path.startsWith("http")) return path;
    const image = family?.image;
    return image ? `${image}/${path.replace(/^\//, "")}` : path;
  }

  imageUrl(path: string | undefined, config?: UserConfig): string {
    return this.imageUrlForFamily(path, this.getFamily(config));
  }

  // The page cert per host family, fetched from the family's page on first
  // use. The in-flight map folds concurrent callers (warmCache fires ~170
  // signed calls at boot) into one page fetch per family.
  private certsByHost = new Map<string, KubbCert>();
  private certFetches = new Map<string, Promise<KubbCert | null>>();

  /** Forget a family's cert and its url-cached page HTML — the next signed
   * call fetches the page again and picks up a rotated cert. */
  private dropCert(family: KubbFamily): void {
    const host = new URL(family.site).hostname;
    this.certsByHost.delete(host);
    cache.delete(`url:${family.site}`);
  }

  private async getPageCert(family: KubbFamily): Promise<KubbCert | null> {
    const host = new URL(family.site).hostname;
    const cached = this.certsByHost.get(host);
    if (cached) return cached;
    const pending = this.certFetches.get(host);
    if (pending) return pending;
    const fetch = (async () => {
      const html = await axiosGet<string>(family.site);
      const cert = html ? extractPageCert(html) : null;
      if (!cert) {
        this.logger.warn(`No page cert for ${host} | signed calls disabled`);
        return null;
      }
      this.certsByHost.set(host, cert);
      return cert;
    })().finally(() => this.certFetches.delete(host));
    this.certFetches.set(host, fetch);
    return fetch;
  }

  /**
   * GET a signed API path on one family's m10 host. Non-zero envelopes
   * resolve to null so source failover sees the failure. A 用户签名错误
   * envelope means the page rotated its cert: drop the cached cert (and the
   * poisoned url cache entry — the error arrived as a 200 and is cached as a
   * success) and re-sign exactly once.
   */
  private async getApiForFamily<T>(
    path: string,
    query: string,
    family: KubbFamily,
    retried = false,
  ): Promise<T | null> {
    const cert = await this.getPageCert(family);
    if (!cert) return null;
    const url = `${family.api}${path}?${query}&${kubbSignature(query, cert)}`;
    const payload = await kubbFailover.get<ApiResponse<T>>(url, {
      headers: {
        ...this.headers,
        Referer: family.site,
        Origin: family.site,
      },
    });
    if (!payload?.data || payload.data.code !== 0) {
      if (!retried && payload?.data?.msg?.includes(SIGNATURE_ERROR)) {
        this.logger.warn(`Signature rejected | ${path} | refreshing page cert`);
        this.dropCert(family);
        cache.delete(`url:${url}`);
        return this.getApiForFamily<T>(path, query, family, true);
      }
      this.logger.warn(
        `API error | ${path} ${payload?.data?.msg ?? "no data"}`,
      );
      return null;
    }
    return payload.data.info ?? null;
  }

  private async getApiWithFamily<T>(
    path: string,
    query: string,
    config?: UserConfig,
    source?: string,
  ): Promise<{ data: T; family: KubbFamily } | null> {
    return this.trySources<{ data: T; family: KubbFamily }>(
      async (candidate) => {
        const family = this.getFamily(config, candidate);
        if (!family) {
          this.logger.warn(`No host family for request | ${path}`);
          return null;
        }
        const data = await this.getApiForFamily<T>(path, query, family);
        return data === null ? null : { data, family };
      },
      source ? [source] : undefined,
    );
  }

  private async getApi<T>(
    path: string,
    query: string,
    config?: UserConfig,
    source?: string,
  ): Promise<T | null> {
    return (
      await this.getApiWithFamily<T>(path, query, config, source)
    )?.data ?? null;
  }

  async searchCatalog(
    args: CatalogHandlerArgs,
    config: UserConfig,
  ): Promise<MetaPreview[]> {
    const { type, extra } = args;
    const search = extra.search;
    this.logger.log(`Search | ${search}`);
    if (!search) return [];
    const result = await this.searchContentWithFamily(search, type, config);
    const results = result?.rows ?? [];
    const family = result?.family ?? null;
    return Promise.all(
      results.slice(0, this.pageSize).map((item) =>
        this.toPreview(
          { id: item.key },
          item.title,
          type,
          this.imageUrlForFamily(item.image ?? item.imgPath, family),
        ),
      ),
    ).then((previews) => previews.map(({ meta }) => meta));
  }

  /**
   * Fetch an Explore category (type, region, year, quality or sort). The
   * catalog name resolves to a single upstream query, see kubb-catalogs.
   */
  async getCatalog(
    args: CatalogHandlerArgs,
    config: UserConfig,
  ): Promise<MetaPreview[]> {
    const { id, type, extra } = args;
    const [, , name] = id.split(".");
    const query = getKubbQuery(name ?? "", type === "movie" ? "movie" : "series");
    if (!query) {
      // Search catalogs resolve through searchCatalog, not here
      return [];
    }
    const page = this.getPage(this.pageSize, extra.skip);
    // api/list/Search — the same endpoint powers the site's browse shelves;
    // the trailing -1 flags leave every optional filter at "all"
    const qs =
      `cinema=1&page=${page}&size=${this.pageSize}&orderby=${query.orderby}&desc=1&cid=${query.cid}` +
      (query.region ? `&region=${encodeURIComponent(query.region)}` : "") +
      (query.year ? `&year=${encodeURIComponent(query.year)}` : "") +
      (query.quality ? `&vipResource=${encodeURIComponent(query.quality)}` : "") +
      `&isserial=-1&isIndex=-1&isfree=-1&isVertical=-1&v=1`;
    this.logger.log(`GET catalog | ${qs}`);
    const result = await this.getApiWithFamily<ListData[]>(
      "/api/list/Search",
      qs,
      config,
    );
    const items = (result?.data ?? []).flatMap((group) => group.result ?? []);
    const family = result?.family ?? null;
    return Promise.all(
      items
        .filter((item): item is KubbItem & { key: string } => !!item.key)
        .map((item) =>
          this.toPreview(
            { id: item.key },
            item.title,
            type,
            this.imageUrlForFamily(item.image, family),
          ),
        ),
    ).then((previews) => previews.map(({ meta }) => meta));
  }

  async getMeta(
    content: ContentDetail,
    type: ContentType,
    config?: UserConfig,
  ): Promise<MetaDetail | null> {
    const key = await this.resolveDetailId(content, config);
    if (!key) return null;
    const result = await this.getDetailWithFamily(key, config);
    if (!result) {
      throw new KubbDetailError(`Not found detail from key | ${key}`);
    }
    const { detail, family } = result;
    const poster = this.imageUrlForFamily(detail.imgPath, family);
    let year = safeYear(detail.post_Year);
    let date = new Date().toISOString();
    // TMDB text localizes to the config language (matching stays English,
    // see searchContent)
    const tmdbDetail = await tmdb.searchDetail(
      detail.title,
      type,
      undefined,
      tmdbLanguage(config),
    );
    const background = tmdbDetail?.background || poster;
    const metaId = `${Prefix.KUBB}:${detail.key}`;
    const description = tmdbDetail?.overview || detail.contxt || "";
    ({ year, date } = this.tmdbReleaseDate(year, date, tmdbDetail));
    const episodes = await this.episodesOf(detail, config);
    const season = 1;
    const videos: MetaVideo[] = episodes.map((episode, index) => ({
      id: `kubb:${detail.key}:${season}:${index + 1}`,
      released: date,
      title: detail.title,
      type: type,
      description: description,
      thumbnail: poster,
      background: background,
      season: season,
      episode: index + 1,
    }));
    // Persist the mapping (linked when TMDB matched, unlinked otherwise) so
    // the next catalog/meta pass resolves from the DB
    await ProviderService.persistContentMapping(
      tmdbDetail,
      this.name,
      detail.key,
      detail.title,
      { year: year },
    );
    const meta: MetaDetail = {
      id: metaId,
      name: detail.title,
      logo: tmdbDetail?.logo ?? "",
      poster: poster,
      background: background,
      type: type,
      description: description,
      released: date,
      videos: videos,
    };
    if (detail.regional) meta.country = detail.regional;
    return meta;
  }

  /**
   * The stream target: the content's kubb video key when present, else the
   * row that confidently matches the requested title (FuseError/MatchingError
   * when none does — a lookalike row must never stream). Both the display
   * and the original title are searched; upstream rows that merely share
   * keywords with the query are rejected by the shared matcher.
   */
  protected async resolveStreamTarget(
    content: ContentDetail,
    config?: UserConfig,
  ): Promise<string | null> {
    const { type, year, kubbId } = content;
    if (kubbId) return kubbId;
    const match = await findTitleMatch(
      titleAliases(content),
      (query) => this.searchContent(query, type, config),
      year,
    );
    return match ? match.key : null;
  }

  /**
   * Free-tier episodes, in upstream order (isVip entries need a paid
   * account — ignored, mirroring ole's vip-row policy).
   */
  private async episodesOf(
    detail: KubbItem,
    config?: UserConfig,
    source?: string,
  ) {
    const qs = `cinema=1&vid=${detail.key}&lsk=1&taxis=0&cid=${encodeURIComponent(detail.cid ?? "")}&v=1`;
    const groups = await this.getApi<PlaylistGroup[]>(
      "/v3/video/languagesplaylist",
      qs,
      config,
      source,
    );
    return (groups ?? [])
      .flatMap((group) => group.playList ?? [])
      .filter((episode) => !episode.isVip && !!episode.key);
  }

  /**
   * The playable HLS url for one episode: v3/video/play takes the EPISODE
   * key and answers with signed CDN paths — one front-ad mp4 plus the real
   * chunklist, told apart by isHls.
   */
  private async playUrl(
    episodeKey: string,
    config?: UserConfig,
    source?: string,
  ) {
    const qs = `cinema=1&id=${episodeKey}&a=0&lang=none&usersign=1&device=1&isMasterSupport=1&v=1`;
    const info = await this.getApi<PlayInfo[]>(
      "/v3/video/play",
      qs,
      config,
      source,
    );
    const hls = (info?.[0]?.flvPathList ?? []).find(
      (path) => path.isHls && /\.m3u8/i.test(path.result ?? ""),
    );
    return hls?.result ?? null;
  }

  protected async generateStreams(
    extId: string,
    content: ContentDetail,
    config: UserConfig,
  ): Promise<Stream[]> {
    const { episode } = content;
    const streams: Stream[] = [];
    const seenUrls = new Set<string>();
    let rateLimitError: unknown = null;
    for (const source of providerSourceUrls(Provider.KUBB)) {
      try {
        const detail = await this.getDetail(extId, config, source);
        const episodes = await this.episodesOf(detail, config, source);
        // Episodes are the playlist order, 1-based; when the number is out of
        // range (season packs, re-numbered shows) fall back to the last episode
        const target =
          episodes.find((_, index) => index === (episode ?? 1) - 1) ??
          episodes[episodes.length - 1];
        if (!target) continue;
        const url = await this.playUrl(target.key, config, source);
        if (!url || seenUrls.has(url)) continue;
        seenUrls.add(url);
        streams.push(
          ...(await this.buildStream(extId, url, content, config)),
        );
      } catch (error) {
        if (error instanceof RateLimitError) {
          rateLimitError = error;
          continue;
        }
        handleError(error, this.logger, `Source failed | ${this.name}`);
      }
    }
    if (streams.length === 0 && rateLimitError) throw rateLimitError;
    return streams;
  }

  /**
   * kubb hardcodes its subtitles into the video stream — there are no
   * external tracks to serve.
   */
  async getSubtitles(
    content: ContentDetail,
    config?: UserConfig,
  ): Promise<Subtitle[]> {
    return [];
  }

  private async searchContentWithFamily(
    title: string,
    type: ContentType,
    config?: UserConfig,
  ): Promise<{
    rows: (KubbItem & { key: string })[];
    family: KubbFamily;
  } | null> {
    // rankv21's briefsearch carries no signature
    const qs = `cinema=1&tags=${encodeURIComponent(title)}&orderby=4&page=1&size=${this.pageSize}&desc=1&isserial=-1&v=1`;
    return this.trySources<{
      rows: (KubbItem & { key: string })[];
      family: KubbFamily;
    }>(async (source) => {
      const family = this.getFamily(config, source);
      if (!family) {
        this.logger.warn(`No host family for search`);
        return null;
      }
      this.logger.log(`GET search | ${qs}`);
      const payload = await kubbFailover.get<ApiResponse<ListData[]>>(
        `${family.rank}/v3/list/briefsearch?${qs}`,
        {
          headers: {
            ...this.headers,
            Referer: family.site,
            Origin: family.site,
          },
        },
      );
      if (!payload?.data || payload.data.code !== 0) return null;
      const items = (payload.data.info ?? []).flatMap(
        (group) => group.result ?? [],
      );
      // 电影 is the only movie-side shelf; series takes the drama/anime/…
      // shelves and everything else (site uploads, news) is dropped.
      // briefsearch rows carry no key field — the video key rides in
      // `contxt` (a description field elsewhere), so it is lifted before use.
      const rows = items
        .filter((item) => isPlayable(item, type))
        .flatMap((item) => {
          const key =
            item.key ??
            (/^[A-Za-z0-9]+$/.test(item.contxt ?? "")
              ? item.contxt
              : undefined);
          return key ? [{ ...item, key }] : [];
        });
      return { rows, family };
    });
  }

  async searchContent(
    title: string,
    type: ContentType,
    config?: UserConfig,
  ): Promise<(KubbItem & { key: string })[]> {
    const result = await this.searchContentWithFamily(title, type, config);
    return result?.rows ?? [];
  }

  private async getDetailWithFamily(
    key: string,
    config?: UserConfig,
    source?: string,
  ): Promise<{
    detail: KubbItem & { key: string };
    family: KubbFamily;
  } | null> {
    // key lands inside the query: only the site's alphanumeric id alphabet
    // may pass
    if (!/^[A-Za-z0-9]+$/.test(key)) {
      throw new KubbDetailError(`Invalid kubb key | ${key}`);
    }
    const qs = `cinema=1&device=1&player=CkPlayer&tech=HLS&country=US&lang=cns&v=1&id=${key}`;
    this.logger.log(`GET detail | ${qs}`);
    const result = await this.getApiWithFamily<KubbItem[]>(
      "/v3/video/detail",
      qs,
      config,
      source,
    );
    const detail = result?.data?.[0];
    if (!result || !detail?.key) return null;
    return {
      detail: detail as KubbItem & { key: string },
      family: result.family,
    };
  }

  public async getDetail(
    key: string,
    config?: UserConfig,
    source?: string,
  ): Promise<KubbItem & { key: string }> {
    const result = await this.getDetailWithFamily(key, config, source);
    if (result) return result.detail;
    throw new KubbDetailError(`Not found detail from key | ${key}`);
  }
}
