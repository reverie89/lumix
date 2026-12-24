import {
  AddonBuilder,
  createRouter,
  Manifest,
  MetaDetail,
  MetaPreview,
  ShortManifestResource,
  Stream,
  Subtitle,
} from "@stremio-addon/sdk";
import { rateLimiter, type RateLimitInfo } from "hono-rate-limiter";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import {
  buildCatalogHandler,
  buildMetaHandler,
  buildStreamHandler,
  buildSubtitleHandler,
  catalogCacheHit,
  subtitleCacheHit,
} from "../../lib/addon.js";
import {
  buildManifest,
  defaultConfig,
} from "../../lib/manifest.js";
import {
  Prefix,
  Provider,
  ProviderSettings,
  UserConfig,
  providerIdPrefix,
} from "../../utils/config.js";
import {
  getSubtitleVtt,
  subtitleVttCacheHit,
} from "../../service/resource/subtitle-vtt.js";
import {
  expandKisskhCatalogs,
  getKisskhQuery,
  isSubtitleSourceHost,
  KISSKH_HIDDEN_CATALOGS,
  normalizeKisskhTiers,
} from "../../source/kisskh-catalogs.js";
import { isSeenSubtitleOrigin } from "../../service/resource/subtitle-origin.js";
import {
  isSeenHlsOrigin,
  rememberHlsOrigin,
} from "../../service/resource/hls-origin.js";
import { resolveHlsPlaylist } from "../../service/resource/hls-proxy.js";
import { maccmsAdBlockEnabled } from "../../service/source-resolver.js";
import { decodeProxyTarget } from "../../utils/domain.js";
import { isDirectM3u8Url } from "../../utils/format.js";
import {
  expandOleCatalogs,
  normalizeOleTiers,
  OLE_HIDDEN_CATALOGS,
} from "../../source/ole-catalogs.js";
import {
  expandKubbCatalogs,
  KUBB_HIDDEN_CATALOGS,
  normalizeKubbTiers,
} from "../../source/kubb-catalogs.js";
import {
  CINEMAOS_HIDDEN_CATALOGS,
  expandCinemaosCatalogs,
  normalizeCinemaosTiers,
} from "../../source/cinemaos-catalogs.js";
import {
  DEFAULT_CINEMAOS_STREAM_LANGUAGES,
  normalizeStreamFilterValues,
} from "../../source/cinemaos-filters.js";
import { SHORT_NAME } from "../../utils/constant.js";
import { ENV } from "../../utils/env.js";
import { Logger } from "../../utils/logger.js";
import { extractHeaderInfo, getRequestOrigin } from "../../utils/request.js";
import { TTL_SECS } from "../../utils/cache.js";

const logger = new Logger("SERVER");

const stremio = new Hono();

function getDescription(remaining: number) {
  const description = "Too Many Request\nRetry after";
  return `${description} ${getRetryAfterText(remaining)}`;
}
function getRetryAfterText(remaining: number) {
  if (remaining < 60) {
    return `${remaining} seconds`;
  } else {
    const minutes = Math.ceil(remaining / 60);
    return `${minutes} minutes`;
  }
}
const getName = () => `⏱️${SHORT_NAME}\nRate Limit`;

// Catalog requests are provider-scoped by id ("kisskh.series.Korean"), so the
// catalog budget splits per provider per IP — scrolling one provider's boards
// can't starve the other. Meta/stream/subtitles stay one budget per IP:
// imdb/tmdb ids resolve against every provider in a single request.
export const limiterKey = (
  resource: ShortManifestResource,
  ip: string,
  path: string,
): string => {
  if (resource !== "catalog") return ip;
  const provider = providerIdPrefix.exec(path)?.[1];
  return provider ? `${ip}:${provider}` : ip;
};

// Hono's default Env has no `rateLimit` variable typed; hono-rate-limiter
// stores the per-request info there. One accessor keeps that boundary in
// one place.
function rateLimitInfo(c: Context): RateLimitInfo | undefined {
  return (c.get as (key: string) => unknown)("rateLimit") as
    | RateLimitInfo
    | undefined;
}

function remainingSeconds(resetTime?: number): string {
  if (!resetTime) return "5";
  return String(Math.max(1, Math.ceil((resetTime - Date.now()) / 1000)));
}

function buildResourceLimitResponse(
  c: Context,
  resource: ShortManifestResource,
  resetTime?: number,
): Response {
  const { ip } = extractHeaderInfo(c);
  const remaining = remainingSeconds(resetTime);
  const description = getDescription(parseInt(remaining));
  logger.warn(
    `Rate limit | Resource: ${resource}, IP: ${ip}, Wait: ${remaining}s`,
  );
  const limitResponse = getResourceLimitResponse(
    resource,
    description,
    getRequestOrigin(c),
  );
  const response = c.json({ ...limitResponse, retryAfter: remaining }, 200);
  // Limit responses are transient — clients must re-fetch after the
  // window instead of caching the placeholder payload
  response.headers.set("Cache-Control", "no-cache");
  return response;
}

const getLimiter = (
  resource: ShortManifestResource,
  windowMs: number = 30 * 60 * 1000,
  limit: number = 30,
) => {
  const limiter = (resource: ShortManifestResource) => {
    return rateLimiter({
      windowMs: windowMs,
      limit: limit,
      keyGenerator: (c) => {
        const { ip } = extractHeaderInfo(c);
        return limiterKey(resource, ip, c.req.path);
      },
      handler: (c) => {
        return buildResourceLimitResponse(
          c,
          resource,
          rateLimitInfo(c)?.resetTime?.getTime(),
        );
      },
    });
  };
  return limiter(resource);
};
export function getResourceLimitResponse(
  resource: ShortManifestResource,
  description: string,
  origin: string,
) {
  let limitResponse = {};
  switch (resource) {
    case "catalog":
      const catalogLimit: { metas: MetaPreview[] } = {
        metas: [
          {
            id: "catalog.ratelimit",
            type: "series",
            name: getName(),
            description: description,
          },
        ],
      };
      limitResponse = catalogLimit;
      break;
    case "meta":
      const metaLimit: { meta: MetaDetail } = {
        meta: {
          id: "meta.ratelimit",
          type: "series",
          name: getName(),
          description: description,
        },
      };
      limitResponse = metaLimit;
      break;
    case "stream":
      const streamsLimit: { streams: Stream[] } = {
        streams: [
          {
            name: getName(),
            description: description,
            externalUrl: origin,
          },
        ],
      };
      limitResponse = streamsLimit;
      break;
    case "subtitles":
      // No placeholder track: players would try to render it and show
      // nothing; an empty list lets them retry once the window passes
      const subtitlesLimit: { subtitles: Subtitle[] } = {
        subtitles: [],
      };
      limitResponse = subtitlesLimit;
      break;
    default:
      limitResponse = { description: description };
      break;
  }
  return limitResponse;
}
const catalogLimiter = getLimiter(
  "catalog",
  ENV.CATALOG_WINDOW_MINUTES * 60 * 1000,
  ENV.CATALOG_REQUEST_LIMIT,
);
const metaLimiter = getLimiter(
  "meta",
  ENV.META_WINDOW_MINUTES * 60 * 1000,
  ENV.META_REQUEST_LIMIT,
);
const streamLimiter = getLimiter(
  "stream",
  ENV.STREAM_WINDOW_MINUTES * 60 * 1000,
  ENV.STREAM_REQUEST_LIMIT,
);
const subtitlesLimiter = getLimiter(
  "subtitles",
  ENV.SUBTITLES_WINDOW_MINUTES * 60 * 1000,
  ENV.SUBTITLES_REQUEST_LIMIT,
);

// One decoder for the optional config segment in cache-aware routes
// (catalog and subtitles). Bare resource paths use the default config.
function configFromResourcePath(path: string): UserConfig {
  const segments = path.split("/").filter(Boolean);
  const resource = segments.findIndex(
    (segment) => segment === "catalog" || segment === "subtitles",
  );
  if (resource <= 0) return defaultConfig;
  try {
    return decodeConfig(segments[resource - 1] ?? "");
  } catch {
    return defaultConfig;
  }
}

// Logical resource path without the optional config prefix, shared across
// every installed config link the client asks for the same media item.
function logicalResourcePath(
  pathname: string,
  resource: "subtitles" | "subtitle" | "hls",
): string | null {
  const segments = pathname.split("/").filter(Boolean);
  const index = segments.indexOf(resource);
  if (index < 0) return null;
  return `/${segments.slice(index).join("/")}`;
}

interface RateLimitDecision {
  allowed: boolean;
  resetTime: number;
}

interface FoldEntry {
  until: number;
  decision: Promise<RateLimitDecision>;
}

/**
 * A limiter wrapper that counts one request per (IP, logical path) for the
 * whole limiter window. Different config segments for the same media item
 * collapse to one slot, and repeats stay free even if the response cache
 * changed; every request still reaches the handler. Concurrent duplicates
 * share the first request's allow/block decision so a batch can never slip
 * past an exhausted budget.
 */
function foldLimiter(
  limiter: MiddlewareHandler,
  windowMs: number,
  logicalPath: (pathname: string) => string | null,
  buildBlocked: (c: Context, resetTime: number) => Response,
): MiddlewareHandler {
  const entries = new Map<string, FoldEntry>();
  return async (c, next) => {
    const pathname = new URL(c.req.raw.url).pathname;
    const logical = logicalPath(pathname);
    if (!logical) return limiter(c, next);
    const key = `${extractHeaderInfo(c).ip}:${logical}`;
    const now = Date.now();
    for (const [storedKey, entry] of entries) {
      if (entry.until <= now) entries.delete(storedKey);
    }
    const existing = entries.get(key);
    if (existing) {
      const decision = await existing.decision;
      if (!decision.allowed) return buildBlocked(c, decision.resetTime);
      return next();
    }
    let resolveDecision!: (decision: RateLimitDecision) => void;
    const decision = new Promise<RateLimitDecision>((resolve) => {
      resolveDecision = resolve;
    });
    const entry: FoldEntry = { until: now + windowMs, decision };
    entries.set(key, entry);
    let allowed = false;
    try {
      const result = await limiter(c, async () => {
        const resetTime =
          rateLimitInfo(c)?.resetTime?.getTime() ?? now + windowMs;
        allowed = true;
        entry.until = resetTime;
        resolveDecision({ allowed: true, resetTime });
        await next();
      });
      if (allowed) return result;
      const resetTime =
        rateLimitInfo(c)?.resetTime?.getTime() ?? now + windowMs;
      entry.until = resetTime;
      resolveDecision({ allowed: false, resetTime });
      return result ?? buildBlocked(c, resetTime);
    } catch (error) {
      entries.delete(key);
      resolveDecision({ allowed: false, resetTime: now + windowMs });
      throw error;
    }
  };
}

// Cached catalog pages are free: a request the handler will answer from
// memory skips the budget, and so does the boot's own warm traffic
// ("x-lumix-warm", the same marker visitLog drops) — otherwise a restart
// inside the window would burn the loopback budget mid-warm-up
const catalogLimiterWithBypass: MiddlewareHandler = async (c, next) => {
  const path = new URL(c.req.raw.url).pathname;
  if (
    c.req.header("x-lumix-warm") ||
    catalogCacheHit(path, configFromResourcePath(path))
  ) {
    return next();
  }
  return catalogLimiter(c, next);
};

// Subtitle lists fold duplicate config links and free cached responses, and
// still count one slot per distinct requested item per IP per window.
const foldedSubtitlesLimiter = foldLimiter(
  subtitlesLimiter,
  ENV.SUBTITLES_WINDOW_MINUTES * 60 * 1000,
  (pathname) => logicalResourcePath(pathname, "subtitles"),
  (c, resetTime) => buildResourceLimitResponse(c, "subtitles", resetTime),
);
const subtitlesLimiterWithBypass: MiddlewareHandler = async (c, next) => {
  const path = new URL(c.req.raw.url).pathname;
  if (subtitleCacheHit(path, configFromResourcePath(path))) {
    return next();
  }
  return foldedSubtitlesLimiter(c, next);
};

// Handle config routes
stremio.get("/manifest.json", (c) => {
  const manifest = buildManifest(undefined, getRequestOrigin(c));
  return c.json(manifest);
});
stremio.get("/:configBase64/manifest.json", (c) => {
  const configBase64 = c.req.param("configBase64");
  const config = decodeConfig(configBase64);
  const manifest = buildManifest(config, getRequestOrigin(c));
  return c.json(manifest);
});

// Stremio addon routes handler
interface RouteConfig {
  route: string;
  limiter: MiddlewareHandler;
}

// One AddonBuilder wiring shared by both route families: the default routes
// serve the unconfigured manifest, the config-scoped ones a decoded config —
// handlers register against the manifest's advertised resources either way
function registerAddonRoutes(
  routes: RouteConfig[],
  scope: (
    origin: string,
    c: Context,
  ) => { config: UserConfig; manifest: Manifest },
) {
  routes.forEach((route) => {
    stremio.use(route.route, route.limiter);
    stremio.get(route.route, async (c) => {
      const origin = getRequestOrigin(c);
      const { config, manifest } = scope(origin, c);
      const builder = new AddonBuilder(manifest);
      const resources = new Set(
        manifest.resources.map((r) => (typeof r === "string" ? r : r.name)),
      );
      if (resources.has("catalog")) {
        builder.defineCatalogHandler(async (args) => {
          return await buildCatalogHandler(args, config);
        });
      }
      if (resources.has("meta")) {
        builder.defineMetaHandler(async (args) => {
          return await buildMetaHandler(args, config);
        });
      }
      if (resources.has("stream")) {
        builder.defineStreamHandler(async (args) => {
          return await buildStreamHandler(args, config, origin);
        });
      }
      if (resources.has("subtitles")) {
        builder.defineSubtitlesHandler(async (args) => {
          return await buildSubtitleHandler(args, config, origin);
        });
      }
      const addonRouter = createRouter(builder.getInterface());
      const response = await addonRouter(c.req.raw);
      if (response && !response.headers.get("Cache-Control")) {
        response.headers.set("Cache-Control", "no-cache");
      }
      return response || c.notFound();
    });
  });
}

const stremioRouteConfigs: RouteConfig[] = [
  { route: "/catalog/*", limiter: catalogLimiterWithBypass },
  { route: "/meta/*", limiter: metaLimiter },
  { route: "/stream/*", limiter: streamLimiter },
  { route: "/subtitles/*", limiter: subtitlesLimiterWithBypass },
];
registerAddonRoutes(stremioRouteConfigs, (origin) => ({
  config: defaultConfig,
  manifest: buildManifest(undefined, origin),
}));

const asStringArray = (value: any): string[] =>
  Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];

const KNOWN_PROVIDERS: readonly Provider[] = [
  Provider.KISSKH,
  Provider.OLE,
  Provider.KUBB,
  Provider.CINEMAOS,
  Provider.MACCMS,
];

// The config's top-level `order` names the enabled providers in the order the
// user picked on the page: unknown names are dropped, providers missing from
// it are appended in canonical order.
function normalizeProviderOrder(values: string[]): Provider[] {
  const picked = [
    ...new Set(
      values
        .map((name) => name.toLowerCase())
        .filter((name): name is Provider =>
          KNOWN_PROVIDERS.includes(name as Provider),
        ),
    ),
  ];
  return [
    ...picked,
    ...KNOWN_PROVIDERS.filter((provider) => !picked.includes(provider)),
  ];
}

// A provider block present in the config contributes its settings, its
// expanded catalog rows (hidden Search rows close the block) and the
// catalog/stream provider lists — in the config's own order
function addProviderBlock(
  config: UserConfig,
  provider: Provider,
  settings: ProviderSettings,
  catalogs: string[],
  hidden: readonly string[],
) {
  config.providers[provider] = settings;
  config.catalogs.push(...catalogs, ...hidden);
  config.catalog.push(provider);
  config.stream.push(provider);
}

/**
 * Normalize a decoded config: validate tier picks, expand catalog ids and
 * derive catalog/stream providers. Providers contribute in the config's
 * `order` and tiers in each provider's `order` — that ordering is the catalog
 * order the manifest carries and Stremio displays. Every provider block
 * present in the raw config contributes — a config may enable kisskh and
 * 欧乐 together. Any legacy `mirrors` field is ignored: sources are
 * deployment-only and never user-supplied. Legacy flat configs (older
 * manifest links) fall back to their kisskh catalog ids.
 */
function normalizeConfig(raw: any): UserConfig {
  const config: UserConfig = {
    // Strict pick: anything but "zh" (absent, invalid, legacy) reads as "en"
    language: raw?.language === "zh" ? "zh" : "en",
    providers: {},
    catalogs: [],
    catalog: [],
    stream: [],
  };

  for (const provider of normalizeProviderOrder(asStringArray(raw?.order))) {
    const rawSettings = raw?.providers?.[provider];
    if (!rawSettings || typeof rawSettings !== "object") continue;
    if (provider === Provider.MACCMS) {
      // Stream-only: no tiers, no catalogs, no meta, no user sources
      config.providers[provider] = {};
      config.stream.push(provider);
      continue;
    }
    if (provider === Provider.KISSKH) {
      const tiers = normalizeKisskhTiers({
        order: asStringArray(rawSettings.order),
        type: asStringArray(rawSettings.type),
        region: asStringArray(rawSettings.region),
        status: asStringArray(rawSettings.status),
        update: asStringArray(rawSettings.update),
      });
      addProviderBlock(
        config,
        provider,
        { ...tiers },
        expandKisskhCatalogs(tiers),
        KISSKH_HIDDEN_CATALOGS,
      );
    } else if (provider === Provider.KUBB) {
      const tiers = normalizeKubbTiers({
        order: asStringArray(rawSettings.order),
        type: asStringArray(rawSettings.type),
        region: asStringArray(rawSettings.region),
        year: asStringArray(rawSettings.year),
        quality: asStringArray(rawSettings.quality),
        sort: asStringArray(rawSettings.sort),
      });
      addProviderBlock(
        config,
        provider,
        { ...tiers },
        expandKubbCatalogs(tiers),
        KUBB_HIDDEN_CATALOGS,
      );
    } else if (provider === Provider.OLE) {
      const tiers = normalizeOleTiers({
        order: asStringArray(rawSettings.order),
        type: asStringArray(rawSettings.type),
        region: asStringArray(rawSettings.region),
        update: asStringArray(rawSettings.update),
      });
      addProviderBlock(
        config,
        provider,
        { ...tiers },
        expandOleCatalogs(tiers),
        OLE_HIDDEN_CATALOGS,
      );
    } else if (provider === Provider.CINEMAOS) {
      const tiers = normalizeCinemaosTiers({
        order: asStringArray(rawSettings.order),
        service: asStringArray(rawSettings.service),
        network: asStringArray(rawSettings.network),
      });
      // Absent languages use the Original + English default; an explicit [] means all.
      const streamLanguages = Array.isArray(rawSettings.streamLanguages)
        ? normalizeStreamFilterValues(
            asStringArray(rawSettings.streamLanguages),
          )
        : [...DEFAULT_CINEMAOS_STREAM_LANGUAGES];
      // Absent qualities keep the server's 1080p-and-above default rule;
      // an explicit [] means all qualities.
      const streamQualities = Array.isArray(rawSettings.streamQualities)
        ? normalizeStreamFilterValues(
            asStringArray(rawSettings.streamQualities),
          )
        : undefined;
      addProviderBlock(
        config,
        provider,
        {
          ...tiers,
          streamLanguages,
          ...(streamQualities !== undefined ? { streamQualities } : {}),
        },
        expandCinemaosCatalogs(tiers),
        CINEMAOS_HIDDEN_CATALOGS,
      );
    }
  }

  // Any recognized provider block makes this a valid config — a config with
  // only the stream-only provider carries no catalog rows by design
  if (Object.keys(config.providers).length > 0) {
    return config;
  }

  if (Array.isArray(raw?.catalogs)) {
    // Legacy config format: keep known kisskh catalogs, drop other providers.
    // Names are reflected into the manifest, so only the known taxonomy passes.
    config.catalogs = raw.catalogs.filter((id: string) => {
      if (typeof id !== "string" || !id.startsWith(`${Prefix.KISSKH}.`)) {
        return false;
      }
      const [, type, name] = id.split(".");
      if (name === "Search") return true;
      return (
        getKisskhQuery(name ?? "", type === "movie" ? "movie" : "series") !==
        null
      );
    });
    config.catalog = asStringArray(raw.catalog).some(
      (name: string) => name.toLowerCase() === Provider.KISSKH,
    )
      ? [Provider.KISSKH]
      : [];
    config.stream = asStringArray(raw.stream).some(
      (name: string) => name.toLowerCase() === Provider.KISSKH,
    )
      ? [Provider.KISSKH]
      : [];
    return config;
  }

  // Unrecognized shape: serve the default catalogs instead of an addon
  // with no rows
  return { ...defaultConfig };
}

export const decodeConfig = (configBase64: string): UserConfig => {
  try {
    const decoded = Buffer.from(configBase64, "base64").toString("utf-8");
    const raw = JSON.parse(decoded);
    const config = normalizeConfig(raw);
    const providers = Object.keys(config.providers).join(",") || "default";
    logger.debug(
      `Config | catalogs: ${config.catalogs.length}, providers: ${providers}`,
    );
    return config;
  } catch (error) {
    logger.error(`Fail parse config | ${error}`);
    return defaultConfig;
  }
};

const configStremioRoutes: RouteConfig[] = [
  { route: "/:configBase64/catalog/*", limiter: catalogLimiterWithBypass },
  { route: "/:configBase64/meta/*", limiter: metaLimiter },
  { route: "/:configBase64/stream/*", limiter: streamLimiter },
  { route: "/:configBase64/subtitles/*", limiter: subtitlesLimiterWithBypass },
];
registerAddonRoutes(configStremioRoutes, (origin, c) => {
  const config = decodeConfig(c.req.param("configBase64") as string);
  return { config, manifest: buildManifest(config, origin) };
});

// Serve subtitles converted to WebVTT. The upstream URL is attacker-
// controlled input, so it is pinned to kisskh hosts and kisskh's CDN plus
// the deployment-source origins actually seen serving subtitle lists, and
// rate limited — otherwise this route is an unauthenticated proxy for
// internal addresses. The upstream fetch is server-side, so http sources are
// as safe as https.
// The VTT proxy serves a file, not a Stremio resource payload — a limited
// response must stay plain text (players would try to parse the resource
// placeholder JSON as VTT and fail every track).
function subtitleUrlFromPath(pathname: string): string | null {
  const segments = pathname.split("/").filter(Boolean);
  const index = segments.indexOf("subtitle");
  if (index < 0) return null;
  const raw = segments.slice(index + 1).join("/");
  return raw ? decodeProxyTarget(raw) : null;
}

function buildTextProxyLimitResponse(
  c: Context,
  resetTime: number | undefined,
  resource: string,
): Response {
  const { ip } = extractHeaderInfo(c);
  const remaining = remainingSeconds(resetTime);
  logger.warn(
    `Rate limit | Resource: ${resource}, IP: ${ip}, Wait: ${remaining}s`,
  );
  const response = c.text(
    `Too Many Requests\nRetry after ${remaining} seconds`,
    429,
  );
  response.headers.set("Retry-After", remaining);
  // Transient: clients must re-fetch after the window passes
  response.headers.set("Cache-Control", "no-cache");
  return response;
}

const subtitleProxyLimiter = rateLimiter({
  windowMs: ENV.SUBTITLES_WINDOW_MINUTES * 60 * 1000,
  limit: ENV.SUBTITLES_PROXY_REQUEST_LIMIT,
  keyGenerator: (c) => {
    const { ip } = extractHeaderInfo(c);
    return ip;
  },
  handler: (c) => {
    return buildTextProxyLimitResponse(
      c,
      rateLimitInfo(c)?.resetTime?.getTime(),
      "subtitles-proxy",
    );
  },
});
const foldedSubtitleProxyLimiter = foldLimiter(
  subtitleProxyLimiter,
  ENV.SUBTITLES_WINDOW_MINUTES * 60 * 1000,
  (pathname) => logicalResourcePath(pathname, "subtitle"),
  (c, resetTime) =>
    buildTextProxyLimitResponse(c, resetTime, "subtitles-proxy"),
);
const subtitleProxyBudget: MiddlewareHandler = async (c, next) => {
  const path = new URL(c.req.raw.url).pathname;
  const subtitleUrl = subtitleUrlFromPath(path);
  if (subtitleUrl && subtitleVttCacheHit(subtitleUrl)) return next();
  return foldedSubtitleProxyLimiter(c, next);
};
stremio.use("/subtitle/:url{.*}", subtitleProxyBudget);
stremio.get("/subtitle/:url{.*}", async (c) => {
  const rawParam = c.req.param("url");
  const candidate = decodeProxyTarget(rawParam);
  let subtitleOrigin = "";
  try {
    const parsed = new URL(candidate);
    if (
      (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
      (!isSubtitleSourceHost(parsed.hostname) &&
        !isSeenSubtitleOrigin(parsed.origin))
    ) {
      return c.text("Invalid subtitle URL", 400);
    }
    subtitleOrigin = parsed.origin;
  } catch {
    return c.text("Invalid subtitle URL", 400);
  }

  try {
    const subtitleVtt = await getSubtitleVtt(candidate);
    if (subtitleVtt) {
      return c.text(subtitleVtt, 200, {
        "Content-Type": "text/vtt; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        // The VTT for a given upstream URL is immutable
        "Cache-Control": `max-age=${TTL_SECS.stream}, public`,
      });
    } else {
      logger.error(`Missing subtitle | ${subtitleOrigin}`);
      return c.text("Subtitle not found or conversion failed", 404);
    }
  } catch (error) {
    logger.error(`Fail subtitle proxy | ${error}`);
    return c.text("Invalid subtitle URL", 400);
  }
});

const hlsProxyLimiter = rateLimiter({
  windowMs: ENV.STREAM_WINDOW_MINUTES * 60 * 1000,
  limit: ENV.HLS_PROXY_REQUEST_LIMIT,
  keyGenerator: (c) => {
    const { ip } = extractHeaderInfo(c);
    return ip;
  },
  handler: (c) => {
    return buildTextProxyLimitResponse(
      c,
      rateLimitInfo(c)?.resetTime?.getTime(),
      "hls-proxy",
    );
  },
});
const foldedHlsProxyLimiter = foldLimiter(
  hlsProxyLimiter,
  ENV.STREAM_WINDOW_MINUTES * 60 * 1000,
  (pathname) => logicalResourcePath(pathname, "hls"),
  (c, resetTime) => buildTextProxyLimitResponse(c, resetTime, "hls-proxy"),
);
const hlsProxyBudget: MiddlewareHandler = async (c, next) => {
  return foldedHlsProxyLimiter(c, next);
};
stremio.use("/hls/:url{.*}", hlsProxyBudget);
stremio.get("/hls/:url{.*}", async (c) => {
  const rawParam = c.req.param("url");
  const candidate = decodeProxyTarget(rawParam ?? "");
  const redirectToUpstream = () => {
    const response = c.redirect(candidate, 302);
    response.headers.set("Cache-Control", "no-store");
    return response;
  };
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return c.text("Invalid HLS playlist URL", 400);
  }
  if (
    (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
    !isDirectM3u8Url(candidate)
  ) {
    return c.text("Invalid HLS playlist URL", 400);
  }
  // Disabled filtering still lets an already-issued proxied link continue to
  // play by falling back to the upstream playlist; no server-side fetch.
  if (!maccmsAdBlockEnabled()) return redirectToUpstream();
  if (!isSeenHlsOrigin(parsed.origin)) {
    return c.text("Invalid HLS playlist URL", 400);
  }
  try {
    const result = await resolveHlsPlaylist(candidate);
    if (!result) return redirectToUpstream();
    for (const origin of result.origins) rememberHlsOrigin(origin);
    return c.text(result.text, 200, {
      "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8",
      "Cache-Control": `max-age=${TTL_SECS.stream}, public`,
    });
  } catch (error) {
    logger.error(`Fail HLS playlist proxy | ${error}`);
    return redirectToUpstream();
  }
});

export default stremio;
