import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import internalRouter from "./api/router/internal.js";
import publicRouter from "./api/router/public.js";
import stremio from "./api/router/stremio.js";
import { visitLog } from "./api/middleware/visit-log.js";
import { closeSqlite } from "./db/sqlite.js";
import { initMigrations } from "./db/drizzle.js";
import { buildManifest } from "./lib/manifest.js";
import { ENV } from "./utils/env.js";
import { WARM_PAGE_DELAY_MS } from "./utils/constant.js";
import { Logger } from "./utils/logger.js";
import { APP_NAME, APP_VERSION } from "./utils/version.js";

const logger = new Logger("SERVER");
const HOST = "0.0.0.0";
const PORT = 55913;

// Boot-time splash; APP_VERSION is the release version from package.json.
// Logged as one multi-line message so only the first line carries the
// timestamp prefix.
const SPLASH = `
██╗      ██╗   ██╗███╗   ███╗██╗██╗  ██╗
██║      ██║   ██║████╗ ████║██║╚██╗██╔╝
██║      ██║   ██║██╔████╔██║██║ ╚███╔╝
██║      ██║   ██║██║╚██╔╝██║██║ ██╔██╗
███████╗ ╚██████╔╝██║ ╚═╝ ██║██║██╔╝ ██╗
╚══════╝  ╚═════╝ ╚═╝     ╚═╝╚═╝╚═╝  ╚═╝
  ${APP_NAME} v${APP_VERSION}`;

/**
 * Warm the default boards' first two Stremio pages (~200 latest items per
 * board) so scrolling a board opens on cache hits. One request in flight
 * at a time, WARM_PAGE_DELAY_MS between fetches — upstream sees a slow
 * trickle instead of a burst. An empty page ends its board: no deeper
 * pages exist, or every row was filtered. Failures are logged, not
 * fatal — the first client request warms the page instead.
 */
async function warmCache() {
  const boards = buildManifest()
    .catalogs.filter((catalog) => {
      return !catalog.id.toLowerCase().includes("search");
    })
    .map((catalog) => `/catalog/${catalog.type}/${catalog.id}.json`);
  const skips = [0, 100]; // ~200 latest items per board
  const warmUrl = async (url: string): Promise<number> => {
    // 127.0.0.1, not localhost: the name may resolve to ::1, which a
    // 0.0.0.0 bind does not cover. The marker header keeps the boot's
    // own traffic out of the visit log and the rate limiter
    const response = await fetch(`http://127.0.0.1:${PORT}${url}`, {
      headers: { "x-lumix-warm": "1" },
    });
    const metas = (await response.json())?.metas;
    // -1: no metas array (the manifest, or an unparsable body) — nothing
    // to decide about deeper pages
    return Array.isArray(metas) ? metas.length : -1;
  };
  let failures = 0;
  let first = true;
  const pacedFetch = async (url: string) => {
    if (!first) {
      await new Promise((resolve) => setTimeout(resolve, WARM_PAGE_DELAY_MS));
    }
    first = false;
    try {
      return await warmUrl(url);
    } catch {
      failures += 1;
      return -1;
    }
  };
  await pacedFetch("/manifest.json");
  for (const board of boards) {
    for (const skip of skips) {
      const url =
        skip === 0 ? board : board.replace(/\.json$/, `/skip=${skip}.json`);
      // Availability filtering can hide every row on a page before probes
      // fill in; always warm both pages so every catalog title can be probed.
      await pacedFetch(url);
    }
  }
  if (failures > 0) {
    logger.error(`Warm cache failures | ${failures}`);
  }
}

const app = new Hono();
app.use("*", cors());
// Visit logging rides the INTERNAL_PORT switch — off means no dashboard and
// no log rows (see visitLog)
app.use("*", visitLog());
app.route("/", stremio);
app.route("/", publicRouter);

// Error handling
app.onError((err, c) => {
  logger.error(`${err}`);
  return c.text("Internal Server Error", 500);
});

// Start server
logger.log(SPLASH);
await initMigrations();
try {
  serve({ fetch: app.fetch, port: PORT, hostname: HOST }, () => {
    logger.log(`${APP_NAME} running on http://${HOST}:${PORT}`);
  });
  if (ENV.INTERNAL_PORT) {
    // Loopback-bound by default (INTERNAL_HOST): the dashboard exists only
    // for the operator — Docker deployments publish the port from the host
    // loopback only (see README)
    serve(
      {
        fetch: internalRouter.fetch,
        port: ENV.INTERNAL_PORT,
        hostname: ENV.INTERNAL_HOST,
      },
      () => {
        logger.log(
          `Internal dashboard on http://${ENV.INTERNAL_HOST}:${ENV.INTERNAL_PORT}`,
        );
      },
    );
  }
  // Warming runs last and paced: it takes minutes by design, and the
  // server above already serves traffic while it works
  if (ENV.WARM_CACHE) {
    await warmCache();
    logger.log(`Warming cache completed`);
  }
} catch (error) {
  logger.log(`Fail to start | ${error}`);
}

// Global catch to prevent crashes
process.on("unhandledRejection", (reason, _) => {
  logger.error(`UNHANDLED_REJECTION | Reason: ${reason}`);
});
process.on("uncaughtException", (err) => {
  logger.error(`UNCAUGHT_EXCEPTION | ${err}`);
});
async function shutdown(signal: string) {
  logger.log(signal);
  closeSqlite();
  process.exit();
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
