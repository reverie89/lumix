# Architecture

Cross-cutting server mechanics: the stack, module map, config path and
development layout. Area rules live under `docs/agents/`:

- [providers/overview.md](agents/providers/overview.md) — scrapers, catalog
  sources of truth, deployment sources, hosts, subtitles and the provider
  contract
- [config-page/overview.md](agents/config-page/overview.md) — config-page
  behaviors, encoding and page-side UX
- [operations/overview.md](agents/operations/overview.md) — rate limits, boot
  warming and the visit dashboard

Agent rules live in the root [AGENTS.md](../AGENTS.md).

## Tech stack (locked — do not change without asking)

| Layer    | Choice                          | Notes                                                                        |
| -------- | ------------------------------- | ---------------------------------------------------------------------------- |
| Server   | **Hono + @hono/node-server**    | TypeScript ESM, `tsc` build to `dist/`, Node `--env-file` for config          |
| Database | **SQLite via better-sqlite3**   | Drizzle ORM (`drizzle-orm/better-sqlite3`), WAL mode, always on (`./data/lumix.db`) |
| Migrations | **drizzle-kit**                | `drizzle/lumix/`, applied on startup                                       |
| Scraper  | **axios + cheerio**             | One shared client factory in `src/utils/axios.ts` with retry on 429/451/403   |
| Matching | **fuse.js / fuzzball**          | Fuzzy title matching, threshold from `MIN_MATCHING_SCORE`                     |
| Config UI | **Vanilla JS ordered lists + chip grids** | No framework, no dropdowns; native checkboxes/buttons for D-pad use          |
| Tests    | **vitest**                      | Pure-domain tests only; no network in unit tests                              |
| Deployment sources | **YAML via yaml** | `/app/sources.yaml` parsed once at startup |

## Module map

- `src/server.ts` — entry point, listeners and boot warming.
- `src/api/` — Hono routers and request middleware.
- `src/lib/addon.ts` — Stremio handlers and provider dispatch; `manifest.ts`
  builds the manifest and default config.
- `src/source/` — one scraper per provider plus the provider contract,
  catalogs sources of truth and TMDB enrichment.
- `src/service/` — shared provider, deployment-source resolution, failover
  and resource services.
- `src/db/` — Drizzle schema, queries, SQLite connection and migrations.
- `src/utils/` — leaf helpers and shared configuration; the bottom of the
  import graph.
- `docs/` — architecture and area guides; `public/` holds the config page
  and internal stats page.

## The config path

1. `public/js/landing.js` collects the form into
   `{ language, order, providers: { kisskh: { order, type, region, status, update }, ole: { order, type, region, update }, kubb: { order, type, region, year, quality, sort }, cinemaos: { order, service, network, streamLanguages, streamQualities? }, maccms: {} } }`,
   base64url-encodes it and shows `/{configBase64}/manifest.json`. The
   public configuration carries no source addresses.
2. `decodeConfig` (`src/api/router/stremio.ts`) decodes and **normalizes**:
   tier picks (`__all__` expands), tier/provider order (unknowns dropped,
   missing appended in canonical order), `language` (`"zh"` only when
   exactly that), CinemaOS stream-language/quality filters (arbitrary bounded
   strings, no fixed allowlist; absent languages default to Original and
   English, absent qualities keep the 1080p-and-above rule, explicit `[]`
   means all) and
   server-side catalog-id expansion. Every provider block present contributes;
   stream-only blocks are empty settings and contribute to `stream` only. Any
   legacy `mirrors` field is discarded. Never trust a decoded config's shape
   — `stremio.test.ts` pins each rule.
3. `buildManifest(config)` turns the expanded `catalogs` into Stremio catalog
   declarations, localized through `TIER_LABELS_ZH` / `PROVIDER_LABELS` in
   `utils/constant.ts` when `language` is zh (`manifest.test.ts` pins label
   completeness for all providers). The manifest embeds only the public
   config, never deployment sources or labels. The unconfigured manifest
   lists kisskh, 欧乐, 酷播 and CinemaOS catalogs; MacCMS is stream-only and
   adds no rows. Handlers in `src/lib/addon.ts` gate every
   request through `filterProvider` (config's `catalog`/`stream` lists); a
   stream-only config still emits `stream` and `subtitles`, never
   `catalog`/`meta`. Disabling a provider removes it from the embedded
   config, provider name and dispatch lists.
4. `src/service/source-resolver.ts` supplies deployment-only source URLs to
   enabled providers at request time. It is a server boundary: the resolved
   working sources are never serialized into config or manifest responses.

## Metadata resolution

IMDb/TMDB meta requests resolve their content through TMDB/DB first, then
`buildMetaHandler` tries every enabled provider matching the id prefix in
order. A provider without the title returns `null`; a failing provider is
skipped so it cannot hide the others. Explicit provider-scoped ids
(`cinemaos:…`, `kisskh:…`, etc.) also fall back to their owning provider for
metadata when the current config omits that provider from its catalog list;
catalogs and streams remain config-gated. Each provider resolves its own detail
id with `BaseProvider.resolveDetailId` — the content's provider id when
present, otherwise its title search — so an IMDb/TMDB id never reaches a
provider detail endpoint. The returned meta keeps the requested id while
video ids stay provider-scoped (`kisskh:…`, `ole:…`, `kubb:…`,
`cinemaos:…`) so stream requests resolve normally. Successful metadata is cached; total misses keep
the brief negative cache.

## Deployment sources

Provider sources live only in the server-private YAML file at
`/app/sources.yaml` and are parsed once at startup; see
[providers/overview.md](agents/providers/overview.md#deployment-sources) for
the schema, sanitized startup status and failover rules, and
`sources.example.yaml` for a template (the image bundles it at
`/app/sources.yaml.example`). A missing or invalid file boots in
degraded mode and surfaces a sanitized warning on the config page; the config
page, manifest and embedded config never contain source values.

## Development notes

- The sqlite database lives at `./data/lumix.db` (gitignored, hardcoded —
  tests run on an in-memory database).
- Bare-metal development needs Node 26 and reads deployment sources from
  `/app/sources.yaml`; unit tests use the synthetic fixture.
- The repo's `compose.yaml` (`lumix`) and `compose-dev.yaml` (`lumix-dev`,
  joined to the external `cloudflared` network) both build from the
  Dockerfile and publish port 55913 with `env_file: .env`, a `./data` bind
  mount and a read-only `./sources.yaml:/app/sources.yaml` mount. README
  carries the production compose, CI pushes images to ghcr.io, and
  `script/local-*-build.sh` builds them locally.
