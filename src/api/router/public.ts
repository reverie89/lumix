import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { defaultConfig } from "../../lib/manifest.js";
import { ENV } from "../../utils/env.js";
import { Provider } from "../../utils/config.js";
import { getSourcesStatus } from "../../service/source-resolver.js";
import { getStreamOptions } from "../../service/stream-options.js";
import { APP_VERSION } from "../../utils/version.js";
import { assetHash, renderTemplate } from "./template.js";

const publicRouter = new Hono();

// Serve custom landing page at root
let cachedLandingHtml: string | null = null;
const getLandingPage = () => {
  if (cachedLandingHtml) return cachedLandingHtml;
  const html = renderTemplate("landing.html", {
    VERSION: APP_VERSION,
    DEFAULT_CONFIG: JSON.stringify(defaultConfig),
    // The tagline only credits TMDB on deployments that actually enrich with
    // it; both languages' credit text ships as one payload the page appends
    // to its (localized) tagline
    SOURCES_STATUS: JSON.stringify(getSourcesStatus()),
    TMDB_CREDIT: JSON.stringify(
      ENV.TMDB_API_KEY
        ? { en: " Metadata provided by TMDB.", zh: " 元数据由 TMDB 提供。" }
        : { en: "", zh: "" },
    ),
    CSS_HASH: assetHash("css/style.css"),
    JS_HASH: assetHash("js/landing.js"),
  });
  if (html) cachedLandingHtml = html;
  return html;
};

// Public static file
const CACHE_SECONDS = 3600;
const CACHE_CONTROL = `max-age=${CACHE_SECONDS}, public`;
publicRouter.use(async (c, next) => {
  c.header("cache-control", CACHE_CONTROL);
  return next();
});
publicRouter.on("GET", ["/", "/configure", "/:configBase64/configure"], (c) => {
  const html = getLandingPage();
  if (!html) return c.notFound();
  // The HTML is the only thing that knows the current asset hashes, so it
  // must revalidate on every load (it is tiny; assets stay cached)
  c.header("cache-control", "no-cache");
  return c.html(html);
});
publicRouter.get("/api/cinemaos/stream-options", async (c) => {
  // Observed labels change as streams are scraped; never cache stale lists.
  c.header("cache-control", "no-store");
  try {
    return c.json(await getStreamOptions(Provider.CINEMAOS));
  } catch {
    return c.json({ languages: [], qualities: [] });
  }
});
publicRouter.use(
  "/*",
  serveStatic({
    root: "./public",
  }),
);

export default publicRouter;
