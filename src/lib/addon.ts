import {
  AddonCatalogHandlerArgs,
  Cache,
  CatalogHandlerArgs,
  MetaDetail,
  MetaHandlerArgs,
  MetaPreview,
  ShortManifestResource,
  Stream,
  StreamHandlerArgs,
  Subtitle,
  SubtitlesHandlerArgs,
} from "@stremio-addon/sdk";
import ProviderService, {
  ProviderContentSource,
} from "../service/provider/provider-service.js";
import { rememberHlsOrigin } from "../service/resource/hls-origin.js";
import { upsertContent } from "../db/queries.js";
import { KisskhScraper } from "../source/kisskh.js";
import { OleScraper } from "../source/ole.js";
import { KubbScraper } from "../source/kubb.js";
import { MaccmsScraper } from "../source/maccms.js";
import { CinemaosScraper, parseCinemaosExternalId } from "../source/cinemaos.js";
import { ContentDetail, ContentId } from "../source/meta.js";
import { BaseProvider } from "../source/provider.js";
import { tmdb, isTmdbEnabled, tmdbLanguage } from "../source/tmdb.js";
import { cache, TTL_MS, TTL_SECS } from "../utils/cache.js";
import {
  HLS_PROXY_PREFIX,
  createHlsProxyUrl,
  createSubtitleProxyUrl,
  decodeProxyTarget,
} from "../utils/domain.js";
import { extractTitle, safeYear } from "../utils/format.js";
import { Logger } from "../utils/logger.js";
import { defaultConfig } from "./manifest.js";
import { Prefix, Provider, UserConfig } from "../utils/config.js";

const kisskh = new KisskhScraper(Provider.KISSKH);
const ole = new OleScraper(Provider.OLE);
const kubb = new KubbScraper(Provider.KUBB);
const cinemaos = new CinemaosScraper(Provider.CINEMAOS);
const maccms = new MaccmsScraper(Provider.MACCMS);
export const providers: BaseProvider[] = [
  kisskh,
  ole,
  kubb,
  cinemaos,
  maccms,
];
const logger = new Logger("ADDON");

// Empty/error results are cached briefly so a dead upstream or unresolvable
// id doesn't re-run the whole upstream chain on every client retry
const NEGATIVE_TTL_MS = 60 * 1000;

// Shared cache → db → remote skeleton for the meta-id branches (imdb/tmdb):
// memory cache first, then the db join, then the remote lookup, cached for
// the content TTL on success
async function resolveMetaContent(
  contentKey: string,
  contentType: "movie" | "series",
  probe: ContentId,
  season: string | undefined,
  episode: string | undefined,
  remote: () => Promise<ContentDetail | null>,
  onMiss: () => void,
): Promise<ContentDetail | null> {
  let content: ContentDetail | null = cache.get(contentKey);
  if (!content) {
    const dbContent = await ProviderService.getDbContent(
      contentType,
      probe,
      parseInt(season ?? "1"),
    );
    if (dbContent) {
      content = dbContent;
      // Rows saved before originalTitle was persisted heal from TMDB once,
      // then serve every provider both title aliases from the db.
      if (!content.originalTitle && isTmdbEnabled()) {
        const refreshed = await remote();
        if (refreshed?.originalTitle) {
          content = { ...content, ...refreshed };
          await upsertContent(content.id, content);
          cache.set(contentKey, content, TTL_MS.content);
        }
      }
    } else {
      content = await remote();
      if (content) cache.set(contentKey, content, TTL_MS.content);
      else onMiss();
    }
  }
  if (!content) return null;
  if (season) content = { ...content, season: parseInt(season) };
  if (episode) content = { ...content, episode: parseInt(episode) };
  return content;
}

// The providers' id-based detail lookups, normalized to (title, year) for
// the service's content resolver
const kisskhContentSource: ProviderContentSource = {
  provider: Provider.KISSKH,
  idField: "kisskhId",
  async fetchDetail(externalId, config) {
    const { title, releaseDate } = await kisskh.getDetail(externalId, config);
    const extracted = extractTitle(title);
    return {
      title: extracted.title,
      year:
        extracted.year || safeYear(new Date(releaseDate).getFullYear()),
    };
  },
};

const oleContentSource: ProviderContentSource = {
  provider: Provider.OLE,
  idField: "oleId",
  async fetchDetail(externalId, config) {
    const { name, year: detailYear } = await ole.getDetail(
      externalId,
      config,
    );
    const extracted = extractTitle(name);
    return {
      title: extracted.title,
      year: extracted.year || safeYear(detailYear),
    };
  },
};

const cinemaosContentSource: ProviderContentSource = {
  provider: Provider.CINEMAOS,
  idField: "cinemaosId",
  async fetchDetail(externalId, config) {
    const detail = await cinemaos.getDetail(externalId, config);
    if (!detail) throw new Error(`Not found cinemaos detail | ${externalId}`);
    const parsed = parseCinemaosExternalId(externalId);
    const rawTitle =
      parsed?.type === "movie"
        ? detail.title || detail.original_title
        : detail.name || detail.original_name;
    const dateText =
      parsed?.type === "movie"
        ? detail.release_date
        : detail.first_air_date;
    const extracted = extractTitle(rawTitle ?? "");
    return {
      title: extracted.title,
      year:
        extracted.year ||
        safeYear(dateText ? Number(dateText.slice(0, 4)) : undefined),
    };
  },
};

const kubbContentSource: ProviderContentSource = {
  provider: Provider.KUBB,
  idField: "kubbId",
  async fetchDetail(externalId, config) {
    const { title, post_Year } = await kubb.getDetail(externalId, config);
    const extracted = extractTitle(title);
    return {
      title: extracted.title,
      year: extracted.year || safeYear(post_Year),
    };
  },
};

async function getContent(
  args: SubtitlesHandlerArgs | CatalogHandlerArgs,
  config: UserConfig = defaultConfig,
): Promise<ContentDetail | null> {
  const contentType = args.type === "series" ? "series" : "movie";
  switch (true) {
    case args.id.startsWith(Prefix.IMDB): {
      // imdb | tt0000:season:episode
      const [imdbId, season, episode] = args.id.split(":");
      if (!imdbId) return null;
      return resolveMetaContent(
        `content:imdb:${imdbId}`,
        contentType,
        { imdbId },
        season,
        episode,
        () =>
          isTmdbEnabled()
            ? tmdb.findDetailImdb(imdbId, contentType)
            : Promise.resolve(null),
        () => logger.warn(`No TMDB found with IMDB ${imdbId}`),
      );
    }
    case args.id.startsWith(Prefix.TMDB): {
      // tmdb | tmdb:movieId
      // tmdb | tmdb:seriesId:season:episode
      const [, tmdbId, season, episode] = args.id.split(":");
      if (!tmdbId) return null;
      return resolveMetaContent(
        `content:tmdb:${tmdbId}`,
        contentType,
        { tmdbId: parseInt(tmdbId) },
        season,
        episode,
        () =>
          isTmdbEnabled()
            ? tmdb.getDetailTmdb(tmdbId, contentType, tmdbLanguage(config))
            : Promise.resolve(null),
        () => logger.error(`Not found TMDB ${tmdbId}`),
      );
    }
    case args.id.startsWith(Prefix.KISSKH): {
      // id | kisskh:episodeId:season:episode
      const [, externalId, season, episode] = args.id.split(":");
      if (!externalId) return null;
      return ProviderService.resolveProviderDetail(
        kisskhContentSource,
        externalId,
        contentType,
        season,
        episode,
        config,
      );
    }
    case args.id.startsWith(Prefix.OLE): {
      // id | ole:vodId:season:episode
      const [, externalId, season, episode] = args.id.split(":");
      if (!externalId) return null;
      return ProviderService.resolveProviderDetail(
        oleContentSource,
        externalId,
        contentType,
        season,
        episode,
        config,
      );
    }
    case args.id.startsWith(Prefix.KUBB): {
      // id | kubb:videoKey:season:episode
      const [, externalId, season, episode] = args.id.split(":");
      if (!externalId) return null;
      return ProviderService.resolveProviderDetail(
        kubbContentSource,
        externalId,
        contentType,
        season,
        episode,
        config,
      );
    }
    case args.id.startsWith(Prefix.CINEMAOS): {
      // id | cinemaos:series-123:season:episode
      const [, externalId, season, episode] = args.id.split(":");
      if (!externalId) return null;
      return ProviderService.resolveProviderDetail(
        cinemaosContentSource,
        externalId,
        contentType,
        season,
        episode,
        config,
      );
    }
  }
  return null;
}

// One authority for the catalog response-cache key: buildCatalogHandler
// writes through it and catalogCacheHit (the rate-limit bypass) reads
// through it, so the two can never drift
const catalogCacheKey = (
  type: string,
  id: string,
  skip?: string,
  search?: string,
  extras: string = "",
): string =>
  `catalog:${type}:${id}:${skip}:${search}${extras ? `:${extras}` : ""}`;

/**
 * True when a catalog request would be answered from the response cache —
 * the signal the catalog rate limiter uses to serve cached pages without
 * counting them. The extra segment parses exactly like the addon SDK's
 * router (`new URLSearchParams` on the last path segment), so the key
 * always matches the handler's; anything unparsable reads as a miss.
 */
export function catalogCacheHit(
  path: string,
  config: UserConfig = defaultConfig,
): boolean {
  const segments = path.split("/").filter(Boolean);
  const resource = segments.indexOf("catalog");
  if (resource < 0) return false;
  const [, type, rawId, rawExtra] = segments.slice(resource);
  if (!type || !rawId) return false;
  // The SDK route anchors ".json" on the last segment, id or extra alike
  const id = rawExtra
    ? rawId
    : rawId.replace(/\.json$/, "");
  const extra = new URLSearchParams((rawExtra ?? "").replace(/\.json$/, ""));
  const providerName = id.split(".")[0];
  const provider = providers.find((entry) => entry.name === providerName);
  const extras = provider?.catalogCacheKey(config) ?? "";
  return (
    cache.get(
      catalogCacheKey(
        type,
        id,
        extra.get("skip") ?? undefined,
        extra.get("search") ?? undefined,
        extras,
      ),
    ) != null
  );
}

export async function buildCatalogHandler(
  args: AddonCatalogHandlerArgs,
  config: UserConfig = defaultConfig,
): Promise<{ metas: MetaPreview[] } & Cache> {
  // id | kisskh.series.Korean
  logger.log(`Catalog | ${args.id}`);
  try {
    const { id, type } = args;
    const { skip, search } = args.extra;
    const filteredProviders = filterProvider(providers, id, config, "catalog");
    const [provider] = filteredProviders;
    if (!provider) {
      logger.error(`No provider found for catalog ${id}`);
      return { metas: [] };
    }
    const catalogKey = catalogCacheKey(
      type,
      id,
      skip,
      search,
      provider.catalogCacheKey(config),
    );
    let cacheCatalog = cache.get(catalogKey);
    if (!cacheCatalog) {
      const metas = search
        ? await provider.searchCatalog(args, config)
        : await provider.getCatalog(args, config);
      cacheCatalog = { metas };
      if (metas.length > 0) {
        cache.set(catalogKey, cacheCatalog, 4 * 60 * 60 * 1000);
      } else {
        cache.set(catalogKey, cacheCatalog, NEGATIVE_TTL_MS);
      }
    }
    // Provider-owned per-request filtering: raw catalog metadata stays
    // cached server-side, while stored availability snapshots and filters
    // apply on every read. Do not advertise a positive client cache age:
    // boards can change as probes/freshness update, so Stremio revalidates
    // each load.
    const metas = await provider.filterCatalogMetas(
      cacheCatalog.metas ?? [],
      config,
    );
    return { metas };
  } catch (error) {
    logger.error(`Catalog handler error: ${error}`);
    return { metas: [] };
  }
}

export async function buildMetaHandler(
  args: MetaHandlerArgs,
  config: UserConfig = defaultConfig,
): Promise<{ meta: MetaDetail } & Cache> {
  logger.log(`Meta | ${args.id}`);
  const { id, type } = args;
  // The meta detail carries TMDB text localized to the config language
  const metaKey = `meta:${type}:${id}:${config.language}`;
  const cacheMeta = cache.get(metaKey);
  if (cacheMeta) return cacheMeta;

  const defaultMeta: { meta: MetaDetail } & Cache = {
    meta: {
      id: args.id,
      type: args.type,
      name: "Error getting meta. Please try again later.",
    },
  };
  try {
    const content = await getContent(args, config);
    if (!content) {
      cache.set(metaKey, defaultMeta, NEGATIVE_TTL_MS);
      return defaultMeta;
    }

    // Dispatch through the config+prefix filter (not an id-prefix map lookup)
    // so every advertised prefix — kisskh:, tt:, tmdb: — resolves to the
    // provider that supports it. A provider without the title (or a failing
    // upstream) falls through to the next enabled provider in order.
    const metaProviders = filterProvider(providers, args.id, config, "meta");
    // Explicit provider-scoped ids keep resolving their metadata even when
    // a newer config no longer lists that catalog provider. Catalogs and
    // streams remain config-gated.
    const owner = owningProviderForId(args.id);
    if (owner) {
      const ownerProvider = providers.find((provider) => provider.name === owner);
      if (ownerProvider && !metaProviders.includes(ownerProvider)) {
        metaProviders.push(ownerProvider);
      }
    }
    if (metaProviders.length === 0) {
      logger.error(`No meta provider found for ${args.id}`);
      return defaultMeta;
    }
    for (const provider of metaProviders) {
      try {
        const detail = await provider.getMeta(content, args.type, config);
        if (!detail) continue;
        // The returned meta answers the requested id; video ids keep the
        // provider's own prefix so stream lookups resolve against it.
        const meta: { meta: MetaDetail } & Cache = {
          meta: { ...detail, id: args.id },
          cacheMaxAge: 1 * 60 * 60,
        };
        cache.set(metaKey, meta, 4 * 60 * 60 * 1000);
        return meta;
      } catch (error) {
        logger.error(`Meta provider ${provider.name} failed: ${error}`);
      }
    }
    cache.set(metaKey, defaultMeta, NEGATIVE_TTL_MS);
    return defaultMeta;
  } catch (error) {
    logger.error(`Meta handler error: ${error}`);
    return defaultMeta;
  }
}

export async function buildStreamHandler(
  args: StreamHandlerArgs,
  config: UserConfig = defaultConfig,
  origin: string,
): Promise<{ streams: Stream[] } & Cache> {
  logger.log(`Stream | ${args.id}`);
  try {
    const filteredProviders = filterProvider(
      providers,
      args.id,
      config,
      "stream",
    );
    const filterKeys = filteredProviders
      .map((provider) => `${provider.name}:${provider.streamCacheKey(config)}`)
      .join("|");
    const streamKey = `streams:${args.type}:${args.id}:${JSON.stringify(config.stream)}:${filterKeys}`;
    const cacheStreams = cache.get(streamKey);
    if (cacheStreams) return withStreamProxyUrls(origin, cacheStreams);
    const content = await getContent(args, config);
    if (!content) {
      return { streams: [] };
    }
    const streams = (
      await Promise.all(
        filteredProviders.map(async (provider) => {
          return await provider.getStreams(content, config);
        }),
      )
    ).flat();
    const notDone = streams.some((stream) => stream.url == undefined);
    const streamResults: { streams: Stream[] } & Cache = {
      streams: streams,
    };
    if (streams.length > 0 && !notDone) {
      streamResults.cacheMaxAge = 1 * 60 * 60;
      cache.set(streamKey, streamResults, TTL_MS.stream);
    } else {
      // Nothing usable (empty, or a rate-limit placeholder without a url):
      // cache briefly so a throttled upstream isn't re-scraped by every
      // client retry
      cache.set(streamKey, streamResults, NEGATIVE_TTL_MS);
    }
    return withStreamProxyUrls(origin, streamResults);
  } catch (error) {
    logger.error(`Streams handler error: ${error}`);
    return { streams: [] };
  }
}

// One authority for the subtitle-list response-cache key: buildSubtitleHandler
// writes through it and subtitleCacheHit (the rate-limit bypass) reads
// through it, so the two can never drift
const subtitleCacheKey = (
  type: string,
  id: string,
  config: UserConfig = defaultConfig,
): string => `subtitles:${type}:${id}:${JSON.stringify(config.stream)}`;

/**
 * True when a subtitle-list request would be answered from the response
 * cache — the signal the subtitle limiter uses to serve cached lists without
 * counting them. The path shape matches the addon SDK's router: an optional
 * leading config segment, then `subtitles/<type>/<id>.json`.
 */
export function subtitleCacheHit(
  path: string,
  config: UserConfig = defaultConfig,
): boolean {
  const segments = path.split("/").filter(Boolean);
  const resource = segments.indexOf("subtitles");
  if (resource < 0) return false;
  const [, type, rawId] = segments.slice(resource);
  if (!type || !rawId) return false;
  const id = rawId.replace(/\.json$/, "");
  return cache.get(subtitleCacheKey(type, id, config)) != null;
}

// Cached lists keep raw upstream urls so one entry can serve every origin
// the addon is reached through; the /subtitle/ proxy url is rendered
// against the requesting client's origin at response time.
export function withProxyUrls(
  origin: string,
  result: { subtitles: Subtitle[] } & Cache,
): { subtitles: Subtitle[] } & Cache {
  return {
    ...result,
    subtitles: result.subtitles.map((subtitle) => ({
      ...subtitle,
      url: createSubtitleProxyUrl(origin, subtitle.url),
    })),
  };
}

// Cached stream lists keep origin-independent /hls/ paths; render them
// against the requesting client's origin and admit the playlist origin only
// when a stream is actually returned.
export function withStreamProxyUrls(
  origin: string,
  result: { streams: Stream[] } & Cache,
): { streams: Stream[] } & Cache {
  return {
    ...result,
    streams: result.streams.map((stream) => {
      if (!stream.url?.startsWith(HLS_PROXY_PREFIX)) return stream;
      const target = decodeProxyTarget(
        stream.url.slice(HLS_PROXY_PREFIX.length),
      );
      try {
        const parsed = new URL(target);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          return stream;
        }
        rememberHlsOrigin(parsed.origin);
      } catch {
        return stream;
      }
      return { ...stream, url: createHlsProxyUrl(origin, target) };
    }),
  };
}

export async function buildSubtitleHandler(
  args: SubtitlesHandlerArgs,
  config: UserConfig,
  origin: string,
): Promise<{ subtitles: Subtitle[] } & Cache> {
  logger.log(`Subtitles | ${args.id}`);
  try {
    const { id, type } = args;
    const subtitleKey = subtitleCacheKey(type, id, config);
    const cacheAllSubtitles = cache.get(subtitleKey);
    if (cacheAllSubtitles) return withProxyUrls(origin, cacheAllSubtitles);
    const content = await getContent(args, config);
    if (content == null) {
      return { subtitles: [] };
    }
    const { season, episode } = content;
    const filteredProviders = filterProvider(
      providers,
      id,
      config,
      "subtitles",
    );
    const results = await Promise.allSettled(
      filteredProviders.map(async (provider) => {
        const providerSubtitleKey = `subtitles:${type}:${provider.name}:${content.id}:${season}:${episode}`;
        const cacheSubtitles: Subtitle[] = cache.get(providerSubtitleKey);
        if (cacheSubtitles) return cacheSubtitles;
        const providerSubtitles = await provider.getSubtitles(content, config);
        if (providerSubtitles) return providerSubtitles;
        return [];
      }),
    );
    const subsResults = results
      .filter((r) => r.status === "fulfilled")
      .map((r) => r.value)
      .flat();
    const subtitleResults: { subtitles: Subtitle[] } & Cache = {
      subtitles: subsResults.flat(),
    };
    if (subsResults.length > 0) {
      subtitleResults.cacheMaxAge = TTL_SECS.stream;
      cache.set(subtitleKey, subtitleResults, TTL_MS.stream);
    } else {
      cache.set(subtitleKey, subtitleResults, NEGATIVE_TTL_MS);
    }
    return withProxyUrls(origin, subtitleResults);
  } catch (error) {
    logger.error(`Subtitles handler error: ${error}`);
    return { subtitles: [] };
  }
}

function owningProviderForId(id: string): Provider | null {
  const prefix = id.split(":")[0];
  return Object.values(Provider).includes(prefix as Provider)
    ? (prefix as Provider)
    : null;
}

function filterProvider(
  providers: BaseProvider[],
  id: string,
  config: UserConfig,
  resource: ShortManifestResource,
) {
  let configResource: Provider[] = [];
  if (resource === "catalog" || resource === "meta") {
    configResource = config.catalog;
  } else if (resource === "stream" || resource === "subtitles") {
    configResource = config.stream;
  }
  return providers.filter((provider) => {
    return (
      configResource.includes(provider.name) &&
      provider.supportedPrefix.some((prefix) => {
        return id.startsWith(prefix);
      })
    );
  });
}
