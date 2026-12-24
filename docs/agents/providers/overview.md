# Providers

Provider mechanics, catalogs, deployment sources, hosts and the provider
contract. Read this before editing `src/source/` or adding/removing a provider.
Server layout lives in [../../architecture.md](../../architecture.md);
page-side UX is in
[../config-page/overview.md](../config-page/overview.md); agent rules are in
[../../../AGENTS.md](../../../AGENTS.md).

## Provider catalogs are the single sources of truth

`src/source/kisskh-catalogs.ts`, `src/source/ole-catalogs.ts` and
`src/source/kubb-catalogs.ts` are the single sources of truth for their
provider's categories: tier option lists, the canonical tier order
(`*_TIER_ORDER`), `expand*Catalogs` (tier picks → catalog ids) and
`get*Query` (catalog name → upstream API query). Option names are shared
where the concept is shared (Korean, TVSeries, Update…; kubb's Popular/Score
reuse ole's update names, while its Latest is add-time ordering — a
different concept from ole's Last Update, so it keeps its own name); each
catalogs file maps the names to its own upstream API values. A category
change touches the catalogs file, the `TIER_OPTIONS` table in
`public/js/landing.js`, and the zh label tables (`TIER_LABELS_ZH` in
`src/utils/constant.ts`, `OPTION_LABELS_ZH` in `landing.js`) — nothing else.
The `*-catalogs.test.ts` files pin the row-expansion rules.

Tier picks default to the explicit sets in `src/lib/manifest.ts`
`defaultKisskhSettings` / `defaultOleSettings` / `defaultKubbSettings` (the
unconfigured manifest, a fresh page and a re-added provider all start from
them); `__all__` remains a valid pick that the normalizers expand
server-side to every option of the tier.

## kisskh mislabels types

kisskh's Hollywood/US rows serve one mixed upstream list (`type=4`) to both
the series and the movie row, and search guesses from episode count — so
`KisskhScraper` is the only provider with `verifyTypes` on:
`tmdb.verifyType` searches both TMDB surfaces and keeps the confident match,
catalog/search rows drop items whose verdict contradicts the row
(unverifiable titles — TMDB off, no confident match — keep the
episode-count guess, so TMDB-off behavior is unchanged), and the verdict
also steers which surface enrichment searches. `BaseProvider.verifyTypes`
defaults off; ole/kubb rows are already type-filtered upstream.

## Hosts and subtitles

`isKisskhHost` (`src/utils/format.ts`, second-level label rule) classifies
hosts for the axios client selection (`src/utils/axios.ts`: kisskh-domain
sources get the no-redirect client; ole and kubb hosts use the default
client) — it does not validate deployment sources (`isSourceUrl`, same file:
a source is any http(s) URL). Subtitles are separate:
`isSubtitleSourceHost` (`kisskh-catalogs.ts`) owns the static `/subtitle`
allowlist, its tests pin the tricky cases (a lookalike host built on an
allowlisted domain must not pass), and other-host origins are admitted at
runtime via the seen-subtitle-origin registry in `kisskh.ts`. ole, kubb and
maccms serve no external subtitle files — their `getSubtitles` return `[]`.

## Deployment sources

Provider sources are deployment-only and server-private: the operator mounts
the YAML file at `/app/sources.yaml` (see `sources.example.yaml`). The file
contains a `providers` map: mirror
providers (`kisskh`, `ole`, `kubb`) have an optional operator `label` naming
the mirror set and an ordered `mirrors` list of base URLs; stream-only
`maccms` has ordered `sources` entries with per-base `label` and `url` (full
MacCMS API bases), plus an optional provider-wide `ad_block`
boolean toggling playlist ad filtering (default `true`; read at startup and
never exposed publicly). Source addresses and labels never appear on the config
page, manifest or public stream rows, and users cannot add or override
sources from their configuration. A provider block's presence enables that
provider; disabling a provider suppresses all its outbound source use.

`src/service/source-resolver.ts` is the single source authority. It loads and
validates the YAML once at startup (missing file means no sources; malformed
YAML or schema fails fast), filters entries through `isSourceUrl`,
deduplicates per provider by normalized key preserving the first occurrence,
and exposes ordered URLs to scrapers:

- kisskh and ole: normalized hostname without `www.` (`sourceHostKey`);
- kubb: host family with the derived API subdomain prefix stripped
  (`kubbHostKey`);
- maccms: full API base including path, port and query (`sourceBaseKey`).

`public.ts` never receives source values. `BaseProvider.trySources` walks a
provider's deployment sources in configured order, skips failures, propagates
a rate-limit error only after every source is tried, and leaves all-failure
behavior to the caller. `MirrorFailover` (`src/service/mirror-failover.ts`)
owns per-origin health memory and its tests pin the selection algorithm.
Catalog, search, meta and kisskh subtitles retry through it; kubb fetches
each family's page cert independently and re-signs once per family. Stream
generation tries every deployment source in order, skips failing sources and
deduplicates identical resolved playback URLs. Persisted stream rows key by
provider content, season and episode (`content.season ?? 1`) so multi-season
replays cannot collide. Deployment labels and
hostnames are never used as public stream names or group keys; every stream
row uses the provider's public display label (`PROVIDER_LABELS`/SHORT_NAME)
while content-level variant labels (language, group) remain visible.

## Stream-only providers

maccms has no catalogs, tiers or provider-scoped ids and is registered for
`Prefix.IMDB` / `Prefix.TMDB` only. Its deployment bases are full MacCMS API
bases searched in order across every configured base; every confidently
matching row (language variants included) contributes its detail row's
playable `vod_play_from` groups. Direct `.m3u8` source groups win, share/play
pages are resolved by extracting their embedded playlist URL, and the signed
query is preserved in the DB stream row. Each stream carries its content
variant/group label; identical resolved URLs are deduplicated. The
provider-content row is persisted before the stream row, keyed on the
inbound content id because no provider-scoped id exists.

When `maccms.ad_block` is enabled, MacCMS stream responses replace each
resolved playlist URL with an origin-independent `/hls/<encoded>` proxy path
rendered against the requesting origin (`withStreamProxyUrls` in
`src/lib/addon.ts`) and keep DB persistence raw. The playlist-only endpoint
(`GET /hls/...`, `src/api/router/stremio.ts`, `src/service/resource/hls-proxy.ts`)
fetches the playlist, drops every occurrence of repeated contiguous
segment-URL blocks from media playlists, routes master variant/rendition
playlists back through `/hls`, and resolves relative URI references against
the upstream URL so segments still load directly from the CDN. Only origins
remembered from returned stream URLs or rewritten master playlists are
admitted while filtering is enabled; fetch/parse failures and toggled-off
filtering fall back with a `302` to the upstream playlist. Only the small
playlist passes through the
addon; video segments are never relayed and baked-in sponsor overlays in the
video remain. See `src/service/resource/hls-playlist.ts` for the pure filter
and `src/service/resource/hls-origin.ts` for the per-resource origin
registry.

Signing credentials are per provider and never user-facing: ole's `_vv` is
a pure function of the timestamp (`vvParam`); kisskh derives its per-request
`kkey` from the site's `common.js` bundle, cached per origin and re-fetched
when it fails (`_getToken` in `src/source/kisskh.ts`); kubb signs its `m10.`
calls with the cert the page ships as `pConfig` — fetched per host family,
cached, and dropped for a single re-signed retry when the API answers
用户签名错误 (`extractPageCert`/`getPageCert` in `src/source/kubb.ts`).

## Provider contract and vocabulary

The abstract `BaseProvider` (`src/source/provider.ts`) owns the shared
stream template and source retry helper; a scraper implements the
catalog/meta/subtitle methods plus the stream hooks, with
`getMeta`/`getSubtitles` still accepting the optional `config` for language
and enablement context, not per-user sources. Its `playbackUrl` hook wraps
live and DB-replayed stream response URLs origin-independently before
provider/response caching while `dbStreamUrl` continues to own the raw
persisted URL; MacCMS uses it for its `/hls` proxy path when ad filtering is
enabled. `getMeta` resolves its provider detail id
through `BaseProvider.resolveDetailId` (the content's provider id when
present, otherwise a title search) and returns `null` when the provider has
no match; handler fallthrough and returned-meta ids live in
[../../architecture.md](../../architecture.md). Explicit provider-scoped meta
ids fall back to their owning provider even when the current config omits it
from catalogs; catalogs and streams remain config-gated. `Provider`/`Prefix`/`UserConfig` live in
`src/utils/config.ts` (leaf vocabulary — no upward imports).

### Adding a provider

A new scraper class + a `*-catalogs.ts` + `Provider`/`Prefix` enum entries +
a settings type in `config.ts` + defaults in `manifest.ts` + a color-coded
config-page section (`landing.html`, `landing.js`, a `style.css` accent) +
its source entry in `sources.example.yaml` and the source resolver's
provider map. A stream-only provider skips the catalogs file and tier
widgets; its `normalizeConfig` block contributes to `stream` only. Removing a
provider is a **purge** — see "Purge, don't deprecate" in
[../../../AGENTS.md](../../../AGENTS.md).
