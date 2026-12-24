import {
  CatalogHandlerArgs,
  ContentType,
  MetaDetail,
  MetaPreview,
  MetaVideo,
  Stream,
  Subtitle,
} from "@stremio-addon/sdk";
import * as cheerio from "cheerio";
import vm from "node:vm";
import { uuidv7 } from "uuidv7";
import {
  upsertSubtitles,
} from "../db/queries.js";
import { ESubtitleInsert } from "../db/schema/subtitle.js";
import { Prefix, Provider, UserConfig } from "../utils/config.js";
import { MirrorFailover } from "../service/mirror-failover.js";
import { providerSourceUrls, SOURCES_PATH } from "../service/source-resolver.js";
import ProviderService from "../service/provider/provider-service.js";
import SubtitleService from "../service/resource/subtitle-service.js";
import { axiosGet } from "../utils/axios.js";
import { cache, TTL_MS } from "../utils/cache.js";
import {
  MIRROR_FAIL_TTL_MS,
  RATE_LIMIT_DESCRIPTION,
} from "../utils/constant.js";
import { handleError, KisskhDetailError, KisskhEpisodeError, KisskhTokenError, RateLimitError } from "../utils/error.js";
import { cleanUrl, parseOrigin, safeYear } from "../utils/format.js";
import { findTitleMatch, matchTitle } from "../utils/fuse.js";
import { CountryCode, iso639FromCountryCode } from "../utils/language.js";
import { Logger } from "../utils/logger.js";
import { getKisskhQuery } from "./kisskh-catalogs.js";
import { getSubtitleVtt } from "./kisskh-subtitle.js";
import { ContentDetail, titleAliases } from "./meta.js";
import { BaseProvider } from "./provider.js";
import { tmdb, tmdbLanguage } from "./tmdb.js";

interface SearchResult {
  id: number;
  title: string;
  episodesCount: number;
  thumbnail: string;
  label?: string;
}

// Shared source health: every kisskh request feeds the same origin metrics.
// The last-resort fallback degrades to "" when no source is deployed —
// request building fails and the warning says why.
const kisskhSources = providerSourceUrls(Provider.KISSKH);
if (kisskhSources.length === 0) {
  new Logger("KISSKH").warn(`No sources configured | check ${SOURCES_PATH}`);
}
const kisskhFailover = new MirrorFailover(
  MIRROR_FAIL_TTL_MS,
  kisskhSources[0] ?? "",
);

// Compiled token bundles kept in memory, one per source origin
const MAX_TOKEN_SCRIPTS = 16;

interface KisskhCatalogData {
  data: KisskhCatalogItem[];
}
interface KisskhCatalogItem {
  episodesCount: number;
  thumbnail: string;
  id: number;
  title: string;
  label?: string;
}

// Pre-premiere rows carry a "Coming <date>" label upstream (blank or
// whitespace once airing); their episode rows exist but the stream files
// don't, so they stay hidden until kisskh clears the label.
function isReleased(item: { label?: string }): boolean {
  return !/^coming/i.test((item.label ?? "").trim());
}
interface KisskhDetail {
  id: string;
  thumbnail: string;
  title: string;
  country: string;
  description: string;
  episodesCount: number;
  releaseDate: string;
  episodes: Episode[];
}
interface Episode {
  id: number;
  number: number;
  sub: number;
}
interface StreamResponse {
  Video: string;
  Type?: number;
  [key: string]: any;
}

// kisskh lists unaired episodes; their stream endpoint answers 200 with a
// countdown widget instead of media, marked Type 2. Type 1 — series and
// movies alike — is the only observed shape carrying a playable stream.
function isPlayableStream(stream: StreamResponse): boolean {
  return typeof stream.Type !== "number" || stream.Type === 1;
}
interface SubResponse {
  src: string;
  label: string;
  land: string;
  default: boolean;
}

export class KisskhScraper extends BaseProvider {
  readonly failover = kisskhFailover;
  getBaseUrl(_config?: UserConfig, source?: string) {
    return source ?? kisskhFailover.select(providerSourceUrls(Provider.KISSKH));
  }
  readonly supportedPrefix: Prefix[] = [
    Prefix.IMDB,
    Prefix.TMDB,
    Prefix.KISSKH,
  ];
  private readonly pageSize = 10;
  private readonly subGuid: string = "VgV52sWhwvBSf8BsM3BRY9weWiiCbtGp";
  private readonly viGuid: string = "62f176f3bb1b5b8e70e39932ad34a0c7";
  private getSearchUrl(config?: UserConfig, source?: string) {
    return this.getBaseUrl(config, source) + "/api/DramaList/Search?q=";
  }
  private getExploreUrl(config?: UserConfig, source?: string) {
    return this.getBaseUrl(config, source) + "/api/DramaList/List";
  }
  private getDetailUrl(config?: UserConfig, source?: string) {
    return this.getBaseUrl(config, source) + "/api/DramaList/Drama";
  }
  private getEpisodeUrl(config?: UserConfig, source?: string) {
    return this.getBaseUrl(config, source) + "/api/DramaList/Episode/{id}.png?kkey=";
  }
  private getSubUrl(config?: UserConfig, source?: string) {
    return this.getBaseUrl(config, source) + "/api/Sub/{id}?kkey=";
  }
  // Token bundles compiled once per source origin — one compromised source
  // must not poison the script used for the others, and the ~100KB obfuscated
  // bundle must not recompile on every call
  private tokenScriptsByOrigin = new Map<
    string,
    { script: vm.Script; urls: string[] }
  >();
  private kisskhTmdb = new Map([
    [12422, "307602"],
    [7102, "219882"],
    [12479, "241860"],
  ]);

  async searchCatalog(
    args: CatalogHandlerArgs,
    config: UserConfig,
  ): Promise<MetaPreview[]> {
    const { id, type, extra } = args;
    const search = extra.search;
    this.logger.log(`Search | ${search}`);
    if (!search) {
      this.logger.error("Search term is required for search");
      return [];
    }
    const searchResults = await this.searchContent(
      search,
      type,
      undefined,
      undefined,
      false,
      config,
    );
    if (!searchResults[0]) return [];
    // Type gate per result, in order, until the page fills: a TMDB verdict
    // overrides kisskh's episode-count guess (multi-part movies would count
    // as series); an unverifiable title keeps the guess (the TMDB-off path —
    // verifyType is null without a key, so behavior is unchanged there)
    const dbType = type === "movie" ? "movie" : "series";
    const filterResults: SearchResult[] = [];
    for (const result of searchResults.filter(isReleased)) {
      if (filterResults.length >= this.pageSize) break;
      const verdict = await tmdb.verifyType(result.title);
      const matches =
        verdict !== null
          ? verdict === dbType
          : type == "series"
            ? result.episodesCount > 1
            : result.episodesCount == 1;
      if (matches) filterResults.push(result);
    }
    const metas = await Promise.all(
      filterResults.map((kissItem) =>
        this.toPreview(kissItem, kissItem.title, type, kissItem.thumbnail, {
          // kisskh keeps its own upstream thumbnail as the background (same
          // rule as getCatalog)
          background: kissItem.thumbnail,
        }).then(({ meta }) => meta),
      ),
    );
    return metas;
  }

  /**
   * Fetch an Explore category (type, region, status or update sort).
   * The catalog name resolves to a single upstream query, see kisskh-catalogs.
   */
  async getCatalog(
    args: CatalogHandlerArgs,
    config: UserConfig,
  ): Promise<MetaPreview[]> {
    const { id, type, extra } = args;
    const skip = extra.skip;
    const [, , name] = id.split(".");
    const dbContentType = type === "movie" ? "movie" : "series";
    const query = getKisskhQuery(name ?? "", dbContentType);
    if (!query) {
      // Search catalogs resolve through searchCatalog, not here
      return [];
    }
    const page = this.getPage(this.pageSize, skip);
    const catalogData = await this.trySources<KisskhCatalogData>(
      async (source) => {
        const url =
          this.getExploreUrl(config, source) +
          `?page=${page}&type=${query.type}&sub=0&country=${query.country}&status=${query.status}&order=${query.order}`;
        this.logger.log(`GET catalog | ${url}`);
        const data = await kisskhFailover.get<KisskhCatalogData>(url);
        return data && Array.isArray(data.data) ? data : null;
      },
    );
    const flatDatas = (catalogData?.data ?? []).filter(isReleased);

    const metas = await Promise.all(
      flatDatas.map((kissItem) =>
        this.toPreview(kissItem, kissItem.title, type, kissItem.thumbnail, {
          // kisskh keeps its own upstream thumbnail as the background; the
          // resolved poster (TMDB when mapped) fills the poster slot
          background: kissItem.thumbnail,
          lookupTmdbId: this.kisskhTmdb.get(kissItem.id),
        }),
      ),
    );
    // TMDB type gate: a confident cross-surface match that contradicts this
    // row's type is dropped (the Hollywood rows serve one mixed upstream
    // list to both rows); unverifiable titles stay
    return metas
      .filter(
        ({ verifiedType }) =>
          !verifiedType || verifiedType === dbContentType,
      )
      .map(({ meta }) => meta);
  }

  async getMeta(
    content: ContentDetail,
    type: ContentType,
    config?: UserConfig,
  ): Promise<MetaDetail | null> {
    const kisskhId = await this.resolveDetailId(content, config);
    if (!kisskhId) return null;
    const detail = await this.getDetail(kisskhId, config);
    const episodes = Array.isArray(detail.episodes) ? detail.episodes : [];
    // Upstream releaseDate may be missing or invalid: an invalid Date
    // throws RangeError on toISOString
    const releaseDate = new Date(detail.releaseDate);
    const validRelease = !Number.isNaN(releaseDate.getTime());
    let year = safeYear(validRelease ? releaseDate.getFullYear() : undefined);
    let date = (validRelease ? releaseDate : new Date()).toISOString();
    // TMDB text localizes to the config language (matching stays English,
    // see searchDetail). The verified type steers the search surface when
    // the row's claim was wrong; the meta's own type stays as requested —
    // clients key their stream requests off it
    const tmdbDetail = await tmdb.searchDetail(
      detail.title,
      (await tmdb.verifyType(detail.title)) ?? type,
      undefined,
      tmdbLanguage(config),
    );
    const background = tmdbDetail?.background || detail.thumbnail;
    const metaId = `${Prefix.KISSKH}:${detail.id}`;
    if (tmdbDetail) {
      detail.description = tmdbDetail.overview || detail.description;
    }
    ({ year, date } = this.tmdbReleaseDate(year, date, tmdbDetail));
    const season = 1;
    const videos: MetaVideo[] = episodes.map((ep) => {
      const episodeNum = ep.number;
      let id = `kisskh:${detail.id}:${season}:${episodeNum}`;
      // In Kisskh sometimes movie also has multiple episodes
      return {
        id: id,
        released: date,
        title: detail.title,
        type: type,
        description: detail.description,
        thumbnail: detail.thumbnail,
        background: background,
        season: season,
        episode: episodeNum,
      };
    });
    const meta: MetaDetail = {
      id: metaId,
      name: detail.title,
      logo: tmdbDetail?.logo ?? "",
      poster: detail.thumbnail,
      background: background,
      type: type,
      description: detail.description,
      country: detail.country,
      released: date,
      videos: videos,
    };

    // Persist the mapping (linked when TMDB matched, unlinked otherwise) so
    // the next catalog/meta pass resolves from the DB
    await ProviderService.persistContentMapping(
      tmdbDetail,
      this.name,
      detail.id,
      detail.title,
      { year: year },
    );
    return meta;
  }

  protected providerIdField = "kisskhId" as const;
  // kisskh mislabels types: its Hollywood rows serve one mixed upstream list
  // to the series and movie row, and search guesses from episode count
  protected override readonly verifyTypes = true;

  /**
   * The stream target: the content's kisskh id when present, else a title
   * search across the deployment sources.
   */
  protected async resolveStreamTarget(
    content: ContentDetail,
    config?: UserConfig,
  ): Promise<number | null> {
    const { type, year, season, kisskhId } = content;
    if (kisskhId) return parseInt(kisskhId);
    const match = await findTitleMatch(
      titleAliases(content),
      (query) => this.searchContent(query, type, year, season, true, config),
      year,
      season,
    );
    return match ? match.id : null;
  }

  async getSubtitles(
    content: ContentDetail,
    config?: UserConfig,
  ): Promise<Subtitle[]> {
    const subtitleKey = `subtitles:${content.type}:${this.name}:${content.id}:${content.season}:${content.episode}`;
    let kisskhId = content.kisskhId ? parseInt(content.kisskhId) : undefined;
    let cacheSubtitles = cache.get(subtitleKey);
    if (cacheSubtitles) return cacheSubtitles;
    const savedSubtitles = await SubtitleService.getSubtitlesFromDb(
      `${this.name}:${content.kisskhId}`,
      1,
      content.episode ?? 1,
    );
    if (savedSubtitles.length > 0) {
      // Rows can outlive a restart while the in-memory origin registry
      // cannot; re-register so the /subtitle proxy still admits them
      savedSubtitles.forEach((subtitle) =>
        rememberSubtitleOrigin(parseOrigin(subtitle.url)),
      );
      cache.set(subtitleKey, savedSubtitles, TTL_MS.stream);
      return savedSubtitles;
    }
    if (!kisskhId) {
      const search = await findTitleMatch(
        titleAliases(content),
        (query) =>
          this.searchContent(
            query,
            content.type,
            content.year,
            content.season,
            true,
            config,
          ),
        content.year,
        content.season,
      );
      if (!search) return [];
      kisskhId = search.id;
    }
    const targetId = kisskhId;
    const subtitles = await this.trySources<Subtitle[]>(async (source) => {
      const episodeData = await this._getEpisode(
        targetId,
        content.episode,
        config,
        source,
      );
      return await this._getSubtitles(
        episodeData.episodeId,
        targetId,
        content.episode,
        config,
        source,
      );
    });
    return subtitles ?? [];
  }

  async searchContent(
    title: string,
    type: ContentType,
    year?: number,
    season?: number,
    filter: boolean = true,
    config?: UserConfig,
  ): Promise<SearchResult[]> {
    switch (type) {
      case "series":
      case "movie":
        const shows = await this._getShows(
          title,
          year,
          season,
          filter,
          config,
        );
        return shows;
      default:
        return [];
    }
  }

  protected async generateStreams(
    kisskhId: number,
    content: ContentDetail,
    config: UserConfig,
  ): Promise<Stream[]> {
    const { episode } = content;
    const streams: Stream[] = [];
    const seenUrls = new Set<string>();
    let rateLimitError: unknown = null;
    for (const source of providerSourceUrls(Provider.KISSKH)) {
      try {
        const { episodeId } = await this._getEpisode(
          kisskhId,
          episode,
          config,
          source,
        );
        const token = await this._getToken(
          episodeId,
          this.viGuid,
          config,
          source,
        );
        const stream = await this._getStream(episodeId, token, config, source);
        if (!stream?.Video) continue;
        // Handle rate limit
        if (stream.Video.includes(RATE_LIMIT_DESCRIPTION)) {
          rateLimitError = new RateLimitError(content.title);
          continue;
        }
        if (!isPlayableStream(stream)) continue;
        const url = this._fixUrl(stream.Video);
        if (seenUrls.has(url)) continue;
        seenUrls.add(url);
        streams.push(
          ...(await this.buildStream(kisskhId, url, content, config)),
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

  private async _getToken(
    episodeId: string,
    uid: string,
    config?: UserConfig,
    source?: string,
  ): Promise<string> {
    // episodeId lands inside evaluated JS source: only plain numbers may pass
    if (!/^\d+$/.test(episodeId)) {
      throw new KisskhTokenError(`Invalid episode id for token generation`);
    }
    const baseUrl = this.getBaseUrl(config, source);
    const origin = parseOrigin(baseUrl);
    let entry = this.tokenScriptsByOrigin.get(origin);
    if (!entry) {
      const indexUrl = baseUrl + "/index.html";
      const html = await axiosGet<string>(indexUrl);
      if (!html)
        throw new KisskhTokenError(
          `Failed to fetch index.html for token generation`,
        );
      const $ = cheerio.load(html);
      const scriptSrc = $('script[src*="common"]').attr("src");
      if (!scriptSrc) {
        throw new KisskhTokenError(`Token script not found on ${origin}`);
      }
      const scriptUrl = baseUrl + "/" + scriptSrc;
      const jsCode = await axiosGet<string>(scriptUrl);
      if (!jsCode) {
        throw new KisskhTokenError(
          `Failed to fetch token script from ${origin}`,
        );
      }
      entry = { script: new vm.Script(jsCode), urls: [indexUrl, scriptUrl] };
      // Bounded: many distinct source origins must not grow this map
      while (this.tokenScriptsByOrigin.size >= MAX_TOKEN_SCRIPTS) {
        const oldest = this.tokenScriptsByOrigin.keys().next().value;
        if (oldest === undefined) break;
        this.tokenScriptsByOrigin.delete(oldest);
      }
      this.tokenScriptsByOrigin.set(origin, entry);
    }

    // Fresh empty context per call: the bundle defines the token function in
    // its own scope only, and a hostile bundle gets no process/require access
    try {
      const context = vm.createContext({});
      entry.script.runInContext(context, { timeout: 1000 });
      const token = vm.runInContext(
        `_0x54b991(${episodeId}, null, "2.8.10", "${uid}", 4830201, "kisskh", "kisskh", "kisskh", "kisskh", "kisskh", "kisskh")`,
        context,
        { timeout: 1000 },
      );
      if (!token) {
        throw new KisskhTokenError(`Token generation failed`);
      }
      return token;
    } catch (e) {
      // The source may have rotated its bundle: drop the compiled script and
      // its url-cached sources so the next call re-fetches fresh
      this.tokenScriptsByOrigin.delete(origin);
      for (const url of entry.urls) {
        cache.delete(`url:${url}`);
      }
      throw new KisskhTokenError(`Token generation failed | ${e}`);
    }
  }

  private async _getShows(
    title: string,
    year?: number,
    season?: number,
    isFilter: boolean = true,
    config?: UserConfig,
  ): Promise<SearchResult[]> {
    const searchData = await this.trySources<SearchResult[]>(
      async (source) => {
        const url = `${this.getSearchUrl(config, source)}${encodeURIComponent(title)}&type=0`;
        this.logger.log(`GET search | ${url}`);
        const data = await kisskhFailover.get<SearchResult[]>(url);
        return Array.isArray(data) ? data : null;
      },
    );
    if (!searchData) {
      return [];
    }
    const showList = searchData;
    const show = isFilter
      ? matchTitle(showList, title, year, season)
      : showList;
    this.logger.debug(`SeriesId/MovieId | ${JSON.stringify(show[0]?.id)}`);
    return show;
  }

  public async getDetail(
    kisskhId: string,
    config?: UserConfig,
    source?: string,
  ): Promise<KisskhDetail> {
    if (!/^\d+$/.test(kisskhId)) {
      throw new KisskhDetailError(`Invalid kisskh id | ${kisskhId}`);
    }
    const episodesData = await this.trySources<KisskhDetail>(
      async (candidate) => {
        const url = `${this.getDetailUrl(config, candidate)}/${kisskhId}`;
        this.logger.log(`GET detail | ${url}`);
        const data = await kisskhFailover.get<KisskhDetail>(url, {
          headers: this.headers,
        });
        return data ?? null;
      },
      source ? [source] : undefined,
    );
    if (episodesData) {
      return episodesData;
    } else
      throw new KisskhDetailError(`Not found detail from id | ${kisskhId}`);
  }

  private async _getEpisode(
    seriesId: number,
    episode: number = 1,
    config?: UserConfig,
    source?: string,
  ): Promise<{ episodeId: string; kisskhDetail: KisskhDetail }> {
    const detail = await this.getDetail(seriesId.toString(), config, source);
    const episodes = Array.isArray(detail?.episodes) ? detail.episodes : [];
    const episodeCount = detail?.episodesCount;
    if (!detail || episodeCount === undefined || episodes.length === 0) {
      throw new KisskhEpisodeError("No episode data found");
    }
    const fallbackEpisodeData = episodes[episodeCount - episode];
    const episodeData =
      episodes.find((episodeData) => {
        return episodeData.number == episode;
      }) || fallbackEpisodeData;

    const episodeId = episodeData?.id;
    if (!episodeId) {
      throw new KisskhEpisodeError(
        `Episode ID not found ${this.name}:${seriesId}:${episode}`,
      );
    }
    this.logger.debug(`EpisodeId | ${episodeId}`);
    return { episodeId: episodeId.toString(), kisskhDetail: detail };
  }

  private async _getStream(
    episodeId: string,
    token: string,
    config?: UserConfig,
    source?: string,
  ) {
    const url = this.getEpisodeUrl(config, source).replace("{id}", episodeId) + token;
    this.logger.log(`GET stream | ${url}`);
    try {
      // Short url-cache: stream tokens must not outlive the 30min addon
      // stream cache, or a re-run reuses a dead HLS link
      const stream = await axiosGet<StreamResponse>(
        url,
        { timeout: 15000 },
        25 * 60 * 1000,
      );
      if (!stream) {
        return null;
      }
      this.logger.log(`Stream Url | ${stream.Video}`);
      kisskhFailover.markSuccess(url);
      return stream;
    } catch (error) {
      if (error instanceof RateLimitError) {
        kisskhFailover.markFail(url);
        return { Video: RATE_LIMIT_DESCRIPTION };
      }
      handleError(error, this.logger, `Fail to get stream`);
      return null;
    }
  }

  private async _getSubtitles(
    episodeId: string,
    kisskhId: number,
    episode?: number,
    config?: UserConfig,
    source?: string,
  ): Promise<Subtitle[] | null> {
    const token = await this._getToken(episodeId, this.subGuid, config, source);
    const subtitleUrl =
      this.getSubUrl(config, source).replace("{id}", episodeId) + token;
    this.logger.log(`GET subtitles | ${subtitleUrl}`);
    const subtitleDatas = await kisskhFailover.get<SubResponse[]>(subtitleUrl);
    if (!subtitleDatas || !Array.isArray(subtitleDatas)) return null;
    const listOrigin = parseOrigin(subtitleUrl);
    const subtitles: Subtitle[] = [];
    const subtitleRows: Omit<ESubtitleInsert, "createdAt">[] = [];
    subtitleDatas.forEach((subtitleData, index) => {
      const lang = iso639FromCountryCode(subtitleData.land as CountryCode);
      // src may be source-relative; resolve it against the source that
      // served the list so every later fetch hits a known-good host
        const src = new URL(subtitleData.src, listOrigin).toString();
        rememberSubtitleOrigin(parseOrigin(src));
      // The CDN serves .srt as application/octet-stream, which strict
      // players (Stremio on TV) refuse to render — the handler layer routes
      // every track through the addon's /subtitle/ proxy as text/vtt. The
      // raw url is kept here so caches stay origin-independent.
      subtitles.push({
        id: `${this.name}-${index.toString()}`,
        lang: lang,
        url: src,
        label: subtitleData.label?.trim() || lang || this.name,
      });
      subtitleRows.push({
        id: uuidv7(),
        providerContentId: `${this.name}:${kisskhId}`,
        season: "1",
        episode: episode?.toString() ?? "1",
        url: src,
        lang: lang,
        ttl: TTL_MS.stream,
      });
      // Warm the conversion cache without blocking the response; the proxy
      // route converts on demand if this hasn't landed yet
      void getSubtitleVtt(src).catch(() => {});
    });
    if (subtitleRows.length > 0) {
      upsertSubtitles(subtitleRows);
    }
    this.logger.log(`Subtitles found | ${subtitles.length}`);
    return subtitles;
  }

  private _fixUrl(url: string): string {
    if (!url.startsWith("http")) {
      return `https:${url}`;
    }
    return url;
  }
}

// Deployment sources may live on any host, and subtitle files resolve
// against the source that served the list. The /subtitle proxy allowlist
// admits the origins actually seen serving subtitle lists; entries expire
// with the stream TTL so the registry cannot grow unbounded.
const seenSubtitleOrigins = new Map<string, number>();

export function rememberSubtitleOrigin(origin: string): void {
  const now = Date.now();
  for (const [seenOrigin, seenAt] of seenSubtitleOrigins) {
    if (now - seenAt > TTL_MS.stream) {
      seenSubtitleOrigins.delete(seenOrigin);
    }
  }
  seenSubtitleOrigins.set(origin, now);
}

export function isSeenSubtitleOrigin(origin: string): boolean {
  const seenAt = seenSubtitleOrigins.get(origin);
  if (!seenAt) return false;
  if (Date.now() - seenAt > TTL_MS.stream) {
    seenSubtitleOrigins.delete(origin);
    return false;
  }
  return true;
}
