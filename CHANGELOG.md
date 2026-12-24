# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.6.0] - 2026-12-25

### Added

- CinemaOS provider — catalog, meta, stream and subtitle endpoints; Service and Network catalogs map to TMDB watch providers and networks, stream filters use observed language and quality labels, catalog and search rows require fresh per-title availability, and sidecar captions use the shared VTT proxy
- MacCMS stream-only provider — searches deployment-configured libraries for IMDb/TMDB titles, resolves direct playlists and share-page streams, and serves labelled language/content variants without adding catalogs
- MacCMS playlist ad filtering — proxied HLS playlists drop repeated segment blocks, rewrite master playlists, and resolve relative URIs against the CDN; the MacCMS provider block has an `ad_block` toggle (default on) and the proxy has its own `HLS_PROXY_REQUEST_LIMIT` budget
- per-title availability tracking — background probes record which CinemaOS sources serve each title, hide unavailable or unknown rows, and discover stream language and quality choices for the config page
- provider sources in a server-private YAML file mounted at `/app/sources.yaml` (see `sources.example.yaml`) — mirror providers and MacCMS libraries are configured there; source addresses and labels stay off the config page, manifest and public stream rows, and a missing or invalid file boots degraded with a sanitized warning on the config page
- labelled multilingual streams — matched MacCMS language variants and detail-row groups become separate stream rows

### Changed

- provider source env vars (`KISSKH_MIRRORS`, `OLE_HOSTS`, `KUBB_HOSTS`) are replaced by `/app/sources.yaml`; legacy config links ignore stored `mirrors`
- the default config adds CinemaOS catalogs and MacCMS streams; the config page lists both providers and shows only server-supplied sources
- provider metadata and stream lookups try the display title, then the original title; older saved rows gain the original title from TMDB when available
- boot warming fetches providers concurrently while each provider's own pages stay sequential and paced; background availability probes run one at a time with a pause between them
- catalog responses advertise no positive client cache age so Stremio revalidates boards on each load; lumix still serves catalog metadata from its server cache and applies filters locally
- subtitle fallback covers CinemaOS captions alongside kisskh through one shared VTT conversion path
- subtitle rate limits fold duplicate config links and repeated requests per item or proxied track URL, cached subtitle lists and VTT files skip the budget, and defaults rise to 60 subtitle-list and 120 VTT-proxy requests
- Hono upgraded to 5 (ESM-only major release; routes, middleware and static serving verified unchanged)
- dependency version ranges updated to match the installed versions
- docs reorganised into per-area agent guides under `docs/agents/`, with added link, heading and size checks

### Fixed

- provider-scoped meta ids resolve through their owning provider even when omitted from catalogs; ordinary meta lookups fall through enabled providers when one has no match
- stream cache rows persist and replay the requested season instead of always using season 1

## [0.5.1] - 2026-12-21

### Changed

- dependencies bumped within their ranges

### Fixed

- kisskh subtitle decryption — encrypted cue lines are detected by content and tried against every known AES key, so `.srt.txt2` and future `.txtN` suffixes decrypt correctly while plain SRT and WebVTT pass through untouched

## [0.5.0] - 2026-12-06

### Added

- 酷播 (kubb.tv) provider — catalog, meta and stream endpoints on the same upstream API the removed 爱壹帆 fronted; signed calls take the cert from the provider's own page (`window.pConfig`), cached per host family, with one re-signed retry when the API answers 用户签名错误 (what a cert rotation produces); `IYF_HOSTS` becomes `KUBB_HOSTS`, and old config links drop the dead provider and gain 酷播 with default tiers

### Removed

- 爱壹帆 (iyf) provider — replaced by 酷播

### Changed

- provider searches verify the stream title — the shared matcher keeps CJK characters and every provider streams only the row that confidently matches the requested display or original title
- cached catalog pages and the boot's own warm traffic skip the rate-limit budget; boot warming walks each default board's first two pages one paced fetch at a time
- the docker compose files rename — `compose.yaml` (`lumix`) and `compose-dev.yaml` (`lumix-dev`, joined to the external `cloudflared` network); README and ARCHITECTURE point at the new names
- dependencies bumped within their ranges

## [0.4.0] - 2026-11-24

### Added

- visit logging and an internal live dashboard — `INTERNAL_PORT` opens a stats listener (bind address `INTERNAL_HOST`, loopback by default) and enables the visit log; only salted hashes are stored, no raw IPs or URLs

### Changed

- manifest name — a config-scoped manifest lists the selected providers after the app name (`lumix / kisskh | 欧乐`)
- dependencies bumped within their ranges

### Fixed

- kisskh unaired episodes — their stream endpoint answers with a countdown widget (`Type` 2) instead of media; it is no longer returned as a playable stream

## [0.3.0] - 2026-10-10

### Added

- 爱壹帆 (iyf) provider — catalog, meta and stream endpoints; subtitles are burned in upstream, so its subtitle endpoint serves none
- startup splash — the container log opens with the wordmark and release version

### Changed

- the built-in default selects all three providers — kisskh, 欧乐 and 爱壹帆 — with slimmer picks; the unconfigured manifest, a fresh config page and malformed-config fallback all start from this selection
- kisskh series/movie rows are type-verified against TMDB — confidently mislabeled titles drop out, unsure ones keep the upstream guess
- the docker runtime image shrinks to bare alpine + the node binary
- dependencies bumped to current majors — @hono/node-server 2, better-sqlite3 13, dotenv 18, typescript 7, vitest 5; drizzle stays on the 1.0 release candidate

### Fixed

- a warm content cache resolved without its episode — every episode of a series streamed episode 1 for the cache's lifetime
- kisskh catalogs and search hide pre-premiere rows marked "Coming <date>" upstream

## [0.2.1] - 2026-10-09

### Added

- language selector (English / 中文) — localizes the config page, catalog names and the manifest description; TMDB detail fetches switch to zh-CN
- local-time `[YYYY-MM-DD HH:mm:ss]` timestamps on log lines

### Changed

- the provider controls are a numbered add/remove list with stacked per-provider sections; tabs and Enabled toggles are gone
- TMDB matches persist across restarts — content mappings link once, refresh on remap and never unlink; NaN years and missing posters are handled; shared stream logic moves into the base provider
- provider mirror defaults are a deployment setting — `KISSKH_MIRRORS` / `OLE_HOSTS` env vars feed the config page and the no-mirrors fallback instead of bundled lists
- duplicate mirror picks collapse (case- and trailing-slash-insensitive, first occurrence wins) on the config page and in config normalization
- rate limits raised — catalog 200 / meta 60 / stream 40 / subtitles 30 per 10-minute window, and the catalog budget is counted per provider per IP so one provider's board scrolling doesn't starve the other's

## [0.2.0] - 2026-10-04

### Added

- 欧乐 (ole) provider — catalog, meta and stream endpoints with kisskh-aligned category vocabulary, opt-in from the config page's provider tab; upstream subtitles are burned in, so its subtitle endpoint serves none

## [0.1.0] - 2026-10-04

Initial release of **lumix** — a Stremio addon that streams dramas, series and movies from kisskh, with optional TMDB enrichment.

### Added

- kisskh catalog, meta, stream and subtitle endpoints; the whole config travels as base64 JSON in the URL path and is decoded and normalized server-side
- config page built for 10-foot/TV use — an ordered kisskh mirror list and four Explore tiers (Type / Region / Status / Update) as chip grids, each tier needing at least one pick, `__all__` expanded server-side
- mirror failover — requests walk the picked mirrors in the user's order, skip mirrors that failed within the fail TTL, otherwise fall back to the best success/fail ratio
- embedded SQLite cache (better-sqlite3 + Drizzle, WAL) at `./data/lumix.db` — migrations on startup, catalog warm-up, expired stream/subtitle rows pruned
- optional TMDB enrichment (artwork, overviews, years) via the `TMDB_API_KEY` deployment setting; without it kisskh's own data is served
- search with fuzzy title matching (`MIN_MATCHING_SCORE`, ignore words) and TMDB id fallback
- `/subtitle` VTT proxy for TV clients, restricted to kisskh mirrors and the kisskh CDN, with its own rate-limit budget
- kisskh token scripts run in a node:vm sandbox, compiled once per mirror with eviction on failure
- fixed-window rate limiting per resource (cf-connecting-ip-first keying) answering with HTTP-200 placeholders instead of error bursts
- single-flight fetches for concurrent cold URLs, LRU response cache, negative caching, background m3u8 prefetch and background TMDB/DB persistence
- optional outbound proxies — Webshare rotating proxy for kisskh, Mediaflow-style wrapper for TMDB and subtitles
- Docker deployment — Dockerfile, docker-compose.yaml and a CI workflow publishing the image to ghcr.io; the server always listens on port 55913

[unreleased]: https://github.com/reverie89/lumix/compare/v0.6.0...HEAD
[0.6.0]: https://github.com/reverie89/lumix/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/reverie89/lumix/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/reverie89/lumix/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/reverie89/lumix/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/reverie89/lumix/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/reverie89/lumix/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/reverie89/lumix/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/reverie89/lumix/releases/tag/v0.1.0
