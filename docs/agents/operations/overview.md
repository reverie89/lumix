# Operations

Rate limits, boot warming and the visit dashboard. Cross-cutting mechanics
are in [../../architecture.md](../../architecture.md); agent rules are in the
root [../../../AGENTS.md](../../../AGENTS.md).

## Rate limits and boot warming

Every Stremio resource route rides a per-IP limiter (`hono-rate-limiter`
memory store; catalogs split the budget per provider through `limiterKey`).
An exhausted budget answers with a valid payload holding a
`⏱️L Rate Limit` placeholder row instead of an error status, so clients
re-fetch after the window. Only cache misses count:
`catalogLimiterWithBypass` (`src/api/router/stremio.ts`) waves a request
through when `catalogCacheHit` (`src/lib/addon.ts`) says the handler would
answer from the response cache, and the boot's own warm traffic
(`x-lumix-warm`) is exempt too. Subtitle lists and the VTT proxy get the same
cache-hit exemption through `subtitleCacheHit` (`src/lib/addon.ts`) and
`subtitleVttCacheHit` (`src/service/resource/subtitle-vtt.ts`). Both subtitle
budgets also fold repeats per IP and logical resource path (config prefix
stripped) for the whole limiter window: several installed config links asking
for the same item count once, and repeating that item later in the window
stays free even if the response cache changed. Concurrent duplicates share the
first request's allow/block decision, so a batch cannot slip past an exhausted
budget. The HLS playlist proxy (`/hls/...`) has its own per-IP budget
(`HLS_PROXY_REQUEST_LIMIT`, default 120, in the stream window) folded per
logical playlist URL: repeats of one playlist URL stay free and an exhausted
budget answers plain-text `429` with `Retry-After`; its fetch/parse failures
fail open with a `302` to the upstream playlist. `WARM_CACHE` runs
`warmCache()`
(`src/server.ts`) at startup for each default board's first two Stremio pages
(~200 latest items). Providers warm concurrently through `runWarmBoards`
(`src/service/warm-cache.ts`), while each provider's own boards stay
sequential with `WARM_PAGE_DELAY_MS` between its requests so each upstream
sees a trickle. Both pages are always warmed even when availability filtering
hides unknown rows before probes complete; known stale rows stay visible while
their refresh is queued. Warm catalog responses enqueue unknown or stale
CinemaOS titles for the same serial, paced background probe pass as client
catalog/search requests; refresh is demand-driven (no periodic sweep). Catalog responses advertise no
positive client cache age, so Stremio revalidates boards on each load; lumix
still serves raw catalog metadata from its server cache (4h positive, 1m
negative/empty) and applies availability filtering locally without upstream
traffic.

Probe progress logs at INFO: each finished probe records
`Probe ok | <externalId> | <title> | <labels>` (or `streamless` when it found
no streams), and the queue logs
`Probe queue | done=<n> pending=<n> failed=<n>` after every 10 completed tasks
while work remains and once when it drains. Neither line includes source URLs.
Probe titles run serially with a 777 ms gap between them; the shared axios
client honors upstream `Retry-After` and backs off on 429/403/451.

## Visit log and internal dashboard

Setting `INTERNAL_PORT` opens a second listener (`INTERNAL_HOST`, default
`127.0.0.1`) serving `public/stats.html` through its own router
(`src/api/router/internal.ts`) — summary cards, a 14-day bar chart and a
live feed. That env var is also the visit log's switch: the `visitLog`
middleware on the main app (`src/api/middleware/visit-log.ts`) classifies
every request (landing / manifest / catalog / meta / stream / subtitle,
provider from the `providerIdPrefix` id rule), writes one `visit` row and
emits it to an in-process bus; `GET /events` on the internal router streams
the bus as SSE (heartbeat keep-alive, `EventSource` auto-reconnect). Only
salted hashes are stored — `ip_hash` rotates daily (same-day dedup only)
and `config_hash` per config; the salt lives in the `meta` table. Static
assets, the warm-cache's own boot requests (`x-lumix-warm` header), the
unclassified `/hls/` playlist proxy and other unrecognized paths are never
logged, and rows older than 30 days are
pruned at startup next to `pruneExpiredRows`. With `INTERNAL_PORT` unset
there is no second listener and nothing is logged. The chart library is
the Chart.js UMD build vendored at `public/vendor/chart.umd.js` (its
`LICENSE.md` sits next to it) — the internal page loads nothing from the
internet. The public config-page stack is untouched.
