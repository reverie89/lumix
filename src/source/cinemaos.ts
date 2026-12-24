// CinemaOS provider: catalogs and metadata come from the site's TMDB proxy;
// playback comes from its signed relay scrape endpoint. All upstream base
// origins are deployment-only (sources.yaml) and never emitted publicly.
import {
  CatalogHandlerArgs,
  ContentType,
  MetaDetail,
  MetaPreview,
  MetaVideo,
  Stream,
  Subtitle,
} from "@stremio-addon/sdk";
import * as crypto from "node:crypto";
import { token_sort_ratio } from "fuzzball";
import { MirrorFailover } from "../service/mirror-failover.js";
import { providerSourceUrls, SOURCES_PATH } from "../service/source-resolver.js";
import ProviderService from "../service/provider/provider-service.js";
import { rememberSubtitleOrigin } from "../service/resource/subtitle-origin.js";
import {
  CinemaosSettings,
  Prefix,
  Provider,
  UserConfig,
} from "../utils/config.js";
import { MIRROR_FAIL_TTL_MS } from "../utils/constant.js";
import { axiosProbeHeaders } from "../utils/axios.js";
import { cache, TTL_MS } from "../utils/cache.js";
import { ENV } from "../utils/env.js";
import { streamProbeQueue } from "../service/probe-queue.js";
import { recordObservedStreamLabels } from "../service/stream-options.js";
import {
  getTitleAvailability,
  getTitleAvailabilityBatch,
  recordObservedTitleLabels,
} from "../service/stream-availability.js";
import { RateLimitError } from "../utils/error.js";
import { normalize, parseOrigin, safeYear } from "../utils/format.js";
import { findTitleMatch } from "../utils/fuse.js";
import { iso639FromLanguageName } from "../utils/language.js";
import { Logger } from "../utils/logger.js";
import { getCinemaosQuery } from "./cinemaos-catalogs.js";
import {
  cinemaosAnyLabelAllowed,
  cinemaosLabelAllowed,
  cinemaosStreamFilterSignature,
  formatCinemaosStreamLabel,
} from "./cinemaos-filters.js";
import { ContentDetail, titleAliases } from "./meta.js";
import { BaseProvider } from "./provider.js";
import { tmdbImageUrl, tmdbLanguage } from "./tmdb.js";

type MediaKind = "movie" | "series";

export interface CinemaosApiItem {
  id?: number;
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  release_date?: string | null;
  first_air_date?: string | null;
  overview?: string;
  origin_country?: string[];
}

interface CinemaosListResponse {
  page?: number;
  results?: CinemaosApiItem[];
}

interface CinemaosSeason {
  season_number?: number;
  episode_count?: number;
  air_date?: string | null;
  name?: string;
  poster_path?: string | null;
  overview?: string;
}

export interface CinemaosDetail extends CinemaosApiItem {
  seasons?: CinemaosSeason[];
  images?: {
    logos?: Array<{ file_path?: string; iso_639_1?: string }>;
  };
}

interface CinemaosScrapePayload {
  encrypted: string;
  cin: string;
  mao: string;
  salt: string;
  version?: number;
}

interface CinemaosScrapeResponse {
  data?: CinemaosScrapePayload;
  encrypted?: boolean;
}

interface DecodedScrapeSource {
  url?: string;
  language?: string;
  quality?: string;
  server?: string;
  provider?: string;
}

interface DecodedScrapeCaption {
  url?: string;
  language?: string;
  label?: string;
}

export interface DecodedScrapePayload {
  name?: string;
  sources?: Record<string, DecodedScrapeSource>;
  captions?: DecodedScrapeCaption[];
}

export interface MappedScrapeSource {
  url: string;
  label: string;
}

export interface MappedScrapeCaption {
  url: string;
  lang: string;
  label: string;
}

export interface ScrapeResult {
  sources: MappedScrapeSource[];
  captions: MappedScrapeCaption[];
}

// Public client-bundle constants the site uses to sign scrape requests and
// encrypt their JSON responses. Server-private: isolated here, never logged
// or returned to clients.
const SCRAPE_PRIMARY_KEY =
  "a7f3b9c2e8d4f1a6b5c9e2d7f4a8b3c6e1d9f7a4b2c8e5d3f9a6b4c1e7d2f8a5";
const SCRAPE_SECONDARY_KEY =
  "d3f8a5b2c9e6d1f7a4b8c5e2d9f3a6b1c7e4d8f2a9b5c3e7d4f1a8b6c2e9d5f3";
const SCRAPE_AES_KEY =
  "a1b2c3d4e4f6477658455678901477567890abcdef1234567890abcdef123456";

export function formatCinemaosExternalId(
  type: MediaKind,
  tmdbId: number | string,
): string {
  return `${type === "movie" ? "movie" : "series"}-${tmdbId}`;
}

export function parseCinemaosExternalId(
  value: string,
): { type: MediaKind; tmdbId: number } | null {
  const match = /^(movie|series)-(\d+)$/.exec(value);
  if (!match) return null;
  return {
    type: match[1] === "movie" ? "movie" : "series",
    tmdbId: Number(match[2]),
  };
}

export function generateScrapeSecret(params: {
  tmdbId: number | string;
  imdbId?: string;
  seasonId?: string;
  episodeId?: string;
}): string {
  const parts: string[] = [];
  if (params.tmdbId) parts.push(`tmdbId:${params.tmdbId}`);
  if (params.imdbId) parts.push(`imdbId:${params.imdbId}`);
  if (params.seasonId) parts.push(`seasonId:${params.seasonId}`);
  if (params.episodeId) parts.push(`episodeId:${params.episodeId}`);
  const inner = crypto
    .createHmac("sha256", SCRAPE_PRIMARY_KEY)
    .update(parts.join("|"))
    .digest("hex");
  return crypto
    .createHmac("sha256", SCRAPE_SECONDARY_KEY)
    .update(inner)
    .digest("hex");
}

export function decryptScrapePayload(
  payload: CinemaosScrapePayload,
): DecodedScrapePayload | null {
  try {
    const fromHex = (value: string) => Buffer.from(value, "hex");
    const key = crypto.pbkdf2Sync(
      Buffer.from(SCRAPE_AES_KEY, "utf8"),
      fromHex(payload.salt),
      100000,
      32,
      "sha256",
    );
    const ciphertext = fromHex(payload.encrypted + payload.mao);
    if (ciphertext.length <= 16) return null;
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      key,
      fromHex(payload.cin),
    );
    decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
    const plaintext = Buffer.concat([
      decipher.update(ciphertext.subarray(0, ciphertext.length - 16)),
      decipher.final(),
    ]).toString("utf8");
    return JSON.parse(plaintext) as DecodedScrapePayload;
  } catch {
    return null;
  }
}

export function extractScrapeToken(html: string): string | null {
  const match = html.match(/scrapeToken\\*"\s*:\s*\\*"([^"\\]+)/);
  return match?.[1] ?? null;
}

export function mapScrapeSources(
  decoded: DecodedScrapePayload,
): MappedScrapeSource[] {
  const out: MappedScrapeSource[] = [];
  const seen = new Set<string>();
  for (const source of Object.values(decoded.sources ?? {})) {
    if (!source || typeof source !== "object") continue;
    const url = typeof source.url === "string" ? source.url.trim() : "";
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    const language = source.language?.trim() || source.server?.trim() || "";
    const quality = source.quality?.trim() || "";
    const label = formatCinemaosStreamLabel(language, quality);
    out.push({ url, label });
  }
  return out;
}

export function mapScrapeCaptions(
  decoded: DecodedScrapePayload,
): MappedScrapeCaption[] {
  const out: MappedScrapeCaption[] = [];
  const seen = new Set<string>();
  const captions = Array.isArray(decoded.captions) ? decoded.captions : [];
  for (const caption of captions) {
    if (!caption || typeof caption !== "object") continue;
    const url = typeof caption.url === "string" ? caption.url.trim() : "";
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    try {
      new URL(url);
    } catch {
      continue;
    }
    const rawLanguage =
      typeof caption.language === "string" ? caption.language.trim() : "";
    const rawLabel =
      typeof caption.label === "string" ? caption.label.trim() : "";
    const languageSource = rawLanguage || rawLabel;
    if (!languageSource) continue;
    const lang =
      iso639FromLanguageName(languageSource) || languageSource.toLowerCase();
    seen.add(url);
    out.push({ url, lang, label: rawLabel || rawLanguage });
  }
  return out;
}

export function filterCinemaosPreviewsByAvailability(
  previews: MetaPreview[],
  settings: CinemaosSettings | undefined,
  availability: ReadonlyMap<string, string[]>,
): MetaPreview[] {
  const idPrefix = `${Prefix.CINEMAOS}:`;
  return previews.filter((preview) => {
    if (!preview.id.startsWith(idPrefix)) return true;
    const labels = availability.get(preview.id.slice(idPrefix.length));
    if (labels === undefined) return false;
    return cinemaosAnyLabelAllowed(settings, labels);
  });
}

function titleOf(detail: CinemaosApiItem, type: MediaKind): string {
  return (
    (type === "movie"
      ? detail.title || detail.original_title
      : detail.name || detail.original_name) ?? ""
  );
}

function dateOf(detail: CinemaosApiItem, type: MediaKind): string {
  return (type === "movie" ? detail.release_date : detail.first_air_date) ?? "";
}

export function mapCinemaosPreview(
  item: CinemaosApiItem,
  type: MediaKind,
): MetaPreview | null {
  const id = Number(item.id);
  const name = titleOf(item, type).trim();
  if (!Number.isFinite(id) || id <= 0 || !name) return null;
  const poster = tmdbImageUrl(item.poster_path) ?? "";
  const background = tmdbImageUrl(item.backdrop_path) ?? poster;
  const externalId = formatCinemaosExternalId(type, id);
  const preview: MetaPreview = {
    id: `${Prefix.CINEMAOS}:${externalId}`,
    type,
    name,
    poster,
    background,
  };
  if (type === "movie") {
    preview.behaviorHints = { defaultVideoId: `${preview.id}:1:1` };
  }
  return preview;
}

export function mapCinemaosMeta(
  detail: CinemaosDetail,
  type: MediaKind,
  externalId: string,
  config?: UserConfig,
): MetaDetail | null {
  const name = titleOf(detail, type).trim();
  if (!name) return null;
  const dateText = dateOf(detail, type);
  const parsedDate = dateText ? new Date(dateText) : null;
  const validDate = parsedDate && !Number.isNaN(parsedDate.getTime());
  const released = (validDate ? parsedDate : new Date()).toISOString();
  const poster = tmdbImageUrl(detail.poster_path) ?? "";
  const background = tmdbImageUrl(detail.backdrop_path) ?? poster;
  const preferredLanguage = config?.language === "zh" ? "zh" : "en";
  const logos = detail.images?.logos ?? [];
  const logoPath =
    logos.find((logo) => logo.iso_639_1 === preferredLanguage)?.file_path ??
    logos.find((logo) => logo.iso_639_1 === "en")?.file_path ??
    logos[0]?.file_path;
  const logo = tmdbImageUrl(logoPath, "w500") ?? "";
  const description = detail.overview ?? "";
  const metaId = `${Prefix.CINEMAOS}:${externalId}`;
  const videos: MetaVideo[] = [];
  if (type === "movie") {
    videos.push({
      id: `${metaId}:1:1`,
      released,
      title: name,
      thumbnail: poster,
      season: 1,
      episode: 1,
    });
  } else {
    const seasons = [...(detail.seasons ?? [])].sort(
      (a, b) => (a.season_number ?? 0) - (b.season_number ?? 0),
    );
    for (const season of seasons) {
      const seasonNumber = season.season_number ?? 0;
      const episodeCount = season.episode_count ?? 0;
      if (seasonNumber < 1 || episodeCount < 1) continue;
      const seasonPoster = tmdbImageUrl(season.poster_path) ?? poster;
      const seasonReleased = season.air_date
        ? new Date(season.air_date)
        : null;
      const seasonDate =
        seasonReleased && !Number.isNaN(seasonReleased.getTime())
          ? seasonReleased.toISOString()
          : released;
      for (let episode = 1; episode <= episodeCount; episode += 1) {
        videos.push({
          id: `${metaId}:${seasonNumber}:${episode}`,
          released: seasonDate,
          title: `Episode ${episode}`,
          thumbnail: seasonPoster,
          season: seasonNumber,
          episode,
        });
      }
    }
  }
  return {
    id: metaId,
    type,
    name,
    logo,
    poster,
    background,
    description,
    released,
    videos,
  };
}

const cinemaosSources = providerSourceUrls(Provider.CINEMAOS);
if (cinemaosSources.length === 0) {
  new Logger("CINEMAOS").warn(`No sources configured | check ${SOURCES_PATH}`);
}

const GENERIC_FILENAMES = new Set([
  "video",
  "stream",
  "file",
  "movie",
  "episode",
  "index",
  "playlist",
  "download",
  "media",
  "clip",
  "source",
  "output",
]);

function decodeDispositionFilename(value: string): string {
  const cleaned = value.trim().replace(/^"|"$/g, "");
  try {
    return decodeURIComponent(cleaned);
  } catch {
    return cleaned;
  }
}

/** Extract a served filename from Content-Disposition response headers. */
export function mediaFilenameFromHeaders(
  headers: Record<string, unknown> | null | undefined,
): string | null {
  if (!headers) return null;
  const raw =
    headers["content-disposition"] ?? headers["Content-Disposition"] ?? null;
  const header = Array.isArray(raw)
    ? raw.filter((part) => typeof part === "string").join("; ")
    : typeof raw === "string"
      ? raw
      : "";
  if (!header) return null;
  const star = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i.exec(header);
  if (star?.[1]) return decodeDispositionFilename(star[1]);
  const plain = /filename\s*=\s*(?:"([^"]+)"|([^;]+))/i.exec(header);
  const value = plain?.[1] ?? plain?.[2];
  return value ? decodeDispositionFilename(value) : null;
}

/** Strip extension, episode marker and quality suffix from a served name. */
export function titleFromMediaFilename(filename: string): string | null {
  let base = filename.trim().split(/[\\/]/).pop() ?? "";
  base = base.replace(/\.[a-z0-9]{2,5}$/i, "");
  base = base.replace(
    /[-_.\s]+(?:S\d{1,2}E\d{1,2}|S\d{1,2}|EP?\d{1,3}|第\d+集|E\d{1,3})(?:[-_.\s].*)?$/i,
    "",
  );
  base = base.replace(
    /[-_.\s]+(?:480p|576p|720p|1080p|2160p|4k|uhd|fhd|hd|web[-_.]?dl|webrip|hdtv|bluray)(?:[-_.\s].*)?$/i,
    "",
  );
  base = base.replace(/[._]+/g, " ").replace(/\s+/g, " ").trim();
  return base || null;
}

function looksLikeTitle(title: string): boolean {
  if (title.length < 3 || title.length > 120) return false;
  if (/^[0-9a-f]{16,}$/i.test(title)) return false;
  if (!/\p{L}/u.test(title)) return false;
  const normalized = title.toLowerCase();
  if (GENERIC_FILENAMES.has(normalized)) return false;
  if (/^(?:[a-z]+)[\s_-]*\d+$/i.test(normalized)) return false;
  return true;
}

/**
 * Compare a served filename title with the requested aliases. Null means the
 * filename is missing or generic and must not reject the source.
 */
export function mediaFilenameMatchesTitles(
  filename: string,
  titles: string[],
): boolean | null {
  const parsed = titleFromMediaFilename(filename);
  if (!parsed || !looksLikeTitle(parsed)) return null;
  const normalized = normalize(parsed);
  if (!normalized) return null;
  return titles.some(
    (title) =>
      token_sort_ratio(normalize(title), normalized) > ENV.MIN_MATCHING_SCORE,
  );
}
const cinemaosFailover = new MirrorFailover(
  MIRROR_FAIL_TTL_MS,
  cinemaosSources[0] ?? "",
);

export class CinemaosScraper extends BaseProvider {
  readonly failover = cinemaosFailover;
  readonly supportedPrefix: Prefix[] = [
    Prefix.IMDB,
    Prefix.TMDB,
    Prefix.CINEMAOS,
  ];
  protected providerIdField = "cinemaosId" as const;
  private readonly pageSize = 20;

  getBaseUrl(_config?: UserConfig, source?: string): string {
    const base =
      source ?? cinemaosFailover.select(providerSourceUrls(Provider.CINEMAOS));
    return base.replace(/\/+$/, "");
  }

  override streamCacheKey(config: UserConfig): string {
    return cinemaosStreamFilterSignature(
      config.providers.cinemaos as CinemaosSettings | undefined,
    );
  }

  override catalogCacheKey(config: UserConfig): string {
    // Raw catalog metadata is localized by config language; availability and
    // stream filters apply per request after the cache lookup.
    return config.language === "zh" ? "zh" : "en";
  }

  protected override allowsStreamLabel(
    label: string | null | undefined,
    config: UserConfig,
  ): boolean {
    return cinemaosLabelAllowed(
      config.providers.cinemaos as CinemaosSettings | undefined,
      label,
    );
  }

  private async sourceTitleAllowed(
    url: string,
    content: ContentDetail,
  ): Promise<boolean> {
    const key = `cinemaos:source-title:${crypto
      .createHash("sha256")
      .update(url)
      .digest("hex")}`;
    const cached = cache.get(key);
    if (typeof cached === "boolean") return cached;
    const headers = await axiosProbeHeaders(url);
    const filename = mediaFilenameFromHeaders(headers);
    const verdict = filename
      ? mediaFilenameMatchesTitles(filename, titleAliases(content))
      : null;
    const allowed = verdict !== false;
    cache.set(key, allowed, TTL_MS.stream);
    return allowed;
  }

  override async filterCatalogMetas(
    previews: MetaPreview[],
    config: UserConfig,
  ): Promise<MetaPreview[]> {
    if (previews.length === 0) return previews;
    const idPrefix = `${Prefix.CINEMAOS}:`;
    const externalIds = previews
      .filter((preview) => preview.id.startsWith(idPrefix))
      .map((preview) => preview.id.slice(idPrefix.length));
    if (externalIds.length === 0) return previews;
    const availability = await getTitleAvailabilityBatch(
      this.name,
      externalIds,
    );
    const knownLabels = new Map<string, string[]>();
    for (const externalId of new Set(externalIds)) {
      const entry = availability.get(externalId);
      if (entry) knownLabels.set(externalId, entry.labels);
      if (entry?.fresh) continue;
      streamProbeQueue.enqueue(`${this.name}:${externalId}`, () =>
        this.probeExternalId(externalId),
      );
    }
    return filterCinemaosPreviewsByAvailability(
      previews,
      config.providers.cinemaos as CinemaosSettings | undefined,
      knownLabels,
    );
  }

  private async observeLabels(
    extId: string,
    labels: string[],
  ): Promise<void> {
    await Promise.all([
      recordObservedStreamLabels(this.name, labels),
      recordObservedTitleLabels(this.name, extId, labels),
    ]);
  }

  private async scrapeSource(
    base: string,
    parsed: { type: MediaKind; tmdbId: number },
    content: ContentDetail,
    scrapeType: "movie" | "tv",
    seasonId?: string,
    episodeId?: string,
  ): Promise<ScrapeResult | null> {
    const watchPath =
      scrapeType === "movie"
        ? `/watch/movie/${parsed.tmdbId}`
        : `/watch/tv/${parsed.tmdbId}?season=${seasonId}&episode=${episodeId}`;
    const watchUrl = `${base}${watchPath}`;
    const html = await cinemaosFailover.get<string>(watchUrl, {
      headers: {
        ...this.headers,
        Accept: "text/html,application/xhtml+xml",
      },
    });
    const token = html ? extractScrapeToken(html) : null;
    if (!token) return null;
    const params: Record<string, string> = {
      type: scrapeType,
      tmdbId: String(parsed.tmdbId),
      ...(scrapeType === "tv"
        ? { seasonId: seasonId!, episodeId: episodeId! }
        : {}),
      t: content.title,
      ry: String(content.year ?? ""),
      secret: generateScrapeSecret({
        tmdbId: parsed.tmdbId,
        ...(scrapeType === "tv"
          ? { seasonId: seasonId!, episodeId: episodeId! }
          : {}),
      }),
      _st: token,
      scraper: "mb2",
    };
    const scrapeUrl = `${base}/api/relay/scrape?${new URLSearchParams(params).toString()}`;
    const payload = await cinemaosFailover.get<CinemaosScrapeResponse>(
      scrapeUrl,
      {
        headers: {
          ...this.headers,
          Accept: "application/json",
          Referer: watchUrl,
          Origin: new URL(base).origin,
        },
      },
    );
    if (!payload?.data?.encrypted) return null;
    const decoded = decryptScrapePayload(payload.data);
    if (!decoded) return null;
    const mapped = mapScrapeSources(decoded);
    if (mapped.length === 0) {
      return { sources: [], captions: [] };
    }
    const titleAllowed = await Promise.all(
      mapped.map((row) => this.sourceTitleAllowed(row.url, content)),
    );
    const validRows = mapped.filter((_, index) => titleAllowed[index]);
    if (validRows.length < mapped.length) {
      this.logger.warn(
        `Rejected ${mapped.length - validRows.length} source(s) | title mismatch | ${content.title}`,
      );
    }
    return { sources: validRows, captions: mapScrapeCaptions(decoded) };
  }

  private language(config?: UserConfig): string {
    return tmdbLanguage(config) ?? "en-US";
  }

  private async apiGet<T>(
    params: Record<string, string>,
    source: string,
    config?: UserConfig,
  ): Promise<T | null> {
    const url = `${this.getBaseUrl(config, source)}/api/tmdb?${new URLSearchParams(params).toString()}`;
    return cinemaosFailover.get<T>(url, {
      headers: { ...this.headers, Accept: "application/json" },
    });
  }

  async searchCatalog(
    args: CatalogHandlerArgs,
    config: UserConfig,
  ): Promise<MetaPreview[]> {
    const { type, extra } = args;
    const search = extra.search?.trim();
    this.logger.log(`Search | ${search}`);
    if (!search) return [];
    const dbType: MediaKind = type === "movie" ? "movie" : "series";
    const page = this.getPage(this.pageSize, extra.skip);
    const response = await this.trySources<CinemaosListResponse>(
      async (source) =>
        this.apiGet<CinemaosListResponse>(
          {
            requestID: dbType === "movie" ? "searchMovie" : "searchTv",
            query: search,
            language: "en-US",
            page: String(page),
          },
          source,
          config,
        ),
    );
    const previews = (response?.results ?? [])
      .map((item) => mapCinemaosPreview(item, dbType))
      .filter((preview): preview is MetaPreview => preview !== null);
    return previews;
  }

  async getCatalog(
    args: CatalogHandlerArgs,
    config: UserConfig,
  ): Promise<MetaPreview[]> {
    const { id, type, extra } = args;
    const [, , ...nameParts] = id.split(".");
    const name = nameParts.join(".");
    const dbType: MediaKind = type === "movie" ? "movie" : "series";
    const query = getCinemaosQuery(name, dbType);
    if (!query) return [];
    const page = this.getPage(this.pageSize, extra.skip);
    const params: Record<string, string> = {
      requestID: query.requestID,
      language: this.language(config),
      page: String(page),
    };
    if (query.watchProviderId !== undefined) {
      params.watch_provider_id = String(query.watchProviderId);
    }
    if (query.networkId !== undefined) {
      params.network_id = String(query.networkId);
    }
    const response = await this.trySources<CinemaosListResponse>(
      async (source) =>
        this.apiGet<CinemaosListResponse>(params, source, config),
    );
    const previews = (response?.results ?? [])
      .map((item) => mapCinemaosPreview(item, dbType))
      .filter((preview): preview is MetaPreview => preview !== null);
    return previews;
  }

  public async getDetail(
    externalId: string,
    config?: UserConfig,
  ): Promise<CinemaosDetail | null> {
    const parsed = parseCinemaosExternalId(externalId);
    if (!parsed) return null;
    return this.trySources<CinemaosDetail>(async (source) =>
      this.apiGet<CinemaosDetail>(
        {
          requestID: parsed.type === "movie" ? "movieData" : "tvData",
          id: String(parsed.tmdbId),
          language: this.language(config),
        },
        source,
        config,
      ),
    );
  }

  async getMeta(
    content: ContentDetail,
    type: ContentType,
    config?: UserConfig,
  ): Promise<MetaDetail | null> {
    const externalId = await this.resolveDetailId(content, config);
    if (!externalId) return null;
    const parsed = parseCinemaosExternalId(externalId);
    if (!parsed) return null;
    const detail = await this.getDetail(externalId, config);
    if (!detail) return null;
    const mediaType: MediaKind = type === "movie" ? "movie" : "series";
    const meta = mapCinemaosMeta(detail, mediaType, externalId, config);
    if (!meta) return null;
    const dateText = dateOf(detail, mediaType);
    const year = safeYear(
      dateText ? Number(dateText.slice(0, 4)) : undefined,
    );
    await ProviderService.persistContentMapping(
      null,
      this.name,
      externalId,
      meta.name,
      { year },
    );
    return meta;
  }

  private async searchRows(
    title: string,
    type: MediaKind,
    config?: UserConfig,
  ): Promise<Array<{ id: number; title: string }>> {
    const response = await this.trySources<CinemaosListResponse>(
      async (source) =>
        this.apiGet<CinemaosListResponse>(
          {
            requestID: type === "movie" ? "searchMovie" : "searchTv",
            query: title,
            language: "en-US",
            page: "1",
          },
          source,
          config,
        ),
    );
    return (response?.results ?? []).flatMap((item) => {
      const id = Number(item.id);
      const name = titleOf(item, type).trim();
      return Number.isFinite(id) && id > 0 && name ? [{ id, title: name }] : [];
    });
  }

  protected async resolveStreamTarget(
    content: ContentDetail,
    config?: UserConfig,
  ): Promise<string | null> {
    if (content.cinemaosId) return content.cinemaosId;
    const type: MediaKind = content.type === "movie" ? "movie" : "series";
    if (content.tmdbId) {
      return formatCinemaosExternalId(type, content.tmdbId);
    }
    const match = await findTitleMatch(
      titleAliases(content),
      (query) => this.searchRows(query, type, config),
      content.year,
      content.season,
    );
    return match
      ? formatCinemaosExternalId(type, match.id)
      : null;
  }

  protected override dbStreamUrl(url: string): string {
    // Playback urls carry their signed query; stripping it breaks the replay.
    return url;
  }

  protected async generateStreams(
    extId: string,
    content: ContentDetail,
    config: UserConfig,
  ): Promise<Stream[]> {
    const parsed = parseCinemaosExternalId(extId);
    if (!parsed) return [];
    const scrapeType = parsed.type === "movie" ? "movie" : "tv";
    const seasonId =
      scrapeType === "tv" ? String(content.season ?? 1) : undefined;
    const episodeId =
      scrapeType === "tv" ? String(content.episode ?? 1) : undefined;
    let sawValidScrape = false;
    let sawRows = false;
    const streams = await this.trySources<Stream[]>(async (source) => {
      const base = this.getBaseUrl(config, source);
      const scrape = await this.scrapeSource(
        base,
        parsed,
        content,
        scrapeType,
        seasonId,
        episodeId,
      );
      if (scrape === null) return null;
      sawValidScrape = true;
      const validRows = scrape.sources;
      if (validRows.length === 0) return null;
      sawRows = true;
      await this.observeLabels(
        extId,
        validRows.map((row) => row.label),
      );
      const rows = validRows.filter((row) =>
        this.allowsStreamLabel(row.label, config),
      );
      if (rows.length === 0) return null;
      const built: Stream[] = [];
      for (const row of rows) {
        built.push(
          ...(await this.buildStream(extId, row.url, content, config, {
            label: row.label || undefined,
          })),
        );
      }
      return built.length > 0 ? built : null;
    });
    if (sawValidScrape && !sawRows) {
      await this.observeLabels(extId, []);
    }
    return streams ?? [];
  }

  /** Background availability probe for a catalog/search row. */
  public async probeExternalId(extId: string): Promise<void> {
    const parsed = parseCinemaosExternalId(extId);
    if (!parsed) return;
    const existing = await getTitleAvailability(this.name, extId);
    if (existing?.fresh) return;
    const detail = await this.getDetail(extId);
    if (!detail) throw new Error(`CinemaOS probe detail unavailable | ${extId}`);
    const mediaType: MediaKind = parsed.type;
    const title = titleOf(detail, mediaType).trim();
    if (!title) return;
    const originalTitle = (
      mediaType === "movie" ? detail.original_title : detail.original_name
    )?.trim();
    const dateText = dateOf(detail, mediaType);
    const year = safeYear(
      dateText ? Number(dateText.slice(0, 4)) : undefined,
    );
    const content: ContentDetail = {
      id: extId,
      title,
      ...(originalTitle ? { originalTitle } : {}),
      year,
      type: mediaType,
      cinemaosId: extId,
      ...(mediaType === "series" ? { season: 1, episode: 1 } : {}),
    };
    const scrapeType = mediaType === "movie" ? "movie" : "tv";
    const seasonId = scrapeType === "tv" ? "1" : undefined;
    const episodeId = scrapeType === "tv" ? "1" : undefined;
    const labels = new Set<string>();
    let sawValidScrape = false;
    let hadFailure = false;
    for (const source of providerSourceUrls(this.name)) {
      try {
        const base = this.getBaseUrl(undefined, source);
        const scrape = await this.scrapeSource(
          base,
          parsed,
          content,
          scrapeType,
          seasonId,
          episodeId,
        );
        if (scrape === null) continue;
        sawValidScrape = true;
        for (const row of scrape.sources) labels.add(row.label);
      } catch (error) {
        if (error instanceof RateLimitError) throw error;
        hadFailure = true;
        this.logger.warn(`Probe source failed | ${extId}`);
      }
    }
    if (!sawValidScrape) throw new Error(`CinemaOS probe unavailable | ${extId}`);
    if (labels.size === 0 && hadFailure) {
      throw new Error(`CinemaOS probe incomplete | ${extId}`);
    }
    await this.observeLabels(extId, [...labels]);
    const labelText = labels.size > 0 ? [...labels].join(", ") : "streamless";
    this.logger.log(`Probe ok | ${extId} | ${title} | ${labelText}`);
  }

  /**
   * CinemaOS captions are served as sidecar SRT files in the scrape payload.
   * Return those tracks through the shared subtitle proxy; they follow the
   * same mirror retry and title-match guard as streams.
   */
  async getSubtitles(
    content: ContentDetail,
    config?: UserConfig,
  ): Promise<Subtitle[]> {
    const extId = await this.resolveStreamTarget(content, config);
    if (!extId) return [];
    const parsed = parseCinemaosExternalId(extId);
    if (!parsed) return [];
    const scrapeType = parsed.type === "movie" ? "movie" : "tv";
    const seasonId =
      scrapeType === "tv" ? String(content.season ?? 1) : undefined;
    const episodeId =
      scrapeType === "tv" ? String(content.episode ?? 1) : undefined;
    const captions = await this.trySources<MappedScrapeCaption[]>(
      async (source) => {
        const scrape = await this.scrapeSource(
          this.getBaseUrl(config, source),
          parsed,
          content,
          scrapeType,
          seasonId,
          episodeId,
        );
        if (!scrape || scrape.sources.length === 0) return null;
        return scrape.captions.length > 0 ? scrape.captions : null;
      },
    );
    if (!captions || captions.length === 0) return [];
    for (const caption of captions) {
      rememberSubtitleOrigin(parseOrigin(caption.url));
    }
    return captions.map((caption, index) => ({
      id: `${this.name}-${index}`,
      lang: caption.lang,
      label: caption.label || caption.lang || this.name,
      url: caption.url,
    }));
  }
}
