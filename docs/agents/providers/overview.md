# Providers

Provider mechanics, catalogs, mirrors, hosts and the provider contract.
Read this before editing `src/source/` or adding/removing a provider.
Server layout lives in [../../architecture.md](../../architecture.md);
page-side mirror UX is in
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
mirrors get the no-redirect client; ole and kubb hosts use the default
client) — it does not validate user mirrors (`isMirrorUrl`, same file: a
mirror is any http(s) URL). Subtitles are separate:
`isSubtitleSourceHost` (`kisskh-catalogs.ts`) owns the static `/subtitle`
allowlist, its tests pin the tricky cases (a lookalike host built on an
allowlisted domain must not pass), and other-host origins are admitted at runtime via the
seen-subtitle-origin registry in `kisskh.ts`. ole, kubb and maccms serve no
subtitle files (subs are hardcoded into the stream upstream) — their
`getSubtitles` return `[]`.

## Mirrors

kisskh has no single canonical domain; ole's picks are its API hosts (not
web mirrors); a kubb pick names a host family root or one of its subdomains
— `kubbFamily` in `src/source/kubb.ts` derives the
m10./rankv21./static./www. spellings. Mirror and source defaults are a deployment setting: `KISSKH_SOURCES` /
`OLE_SOURCES` / `KUBB_SOURCES` / `MACCMS_SOURCES` in env, comma-separated
`label=url` entries (bare URLs keep the provider/hostname fallback label).
Valid URLs are filtered through `isMirrorUrl` and deduplicated per provider
by normalized source key into `SOURCE_LABELS` maps and `*_DEFAULT_MIRRORS` in
`src/utils/constant.ts`; URL lists are injected into the config page by
`public.ts` while labels stay server-side for stream rows. An empty env means
no default mirrors. Mirrors in
[../config-page/overview.md](../config-page/overview.md) govern the
page-side UX. The page and `normalizeConfig` deduplicate picks (case- and
trailing-slash-insensitive, first occurrence wins). `MirrorFailover`
(`src/service/mirror-failover.ts`) owns the per-origin success/fail memory and
selection algorithm, and its tests pin it. Read paths walk the picked mirrors
in the user's chosen order through `BaseProvider.tryMirrors`: catalog, detail
and meta, search and kisskh subtitles retry each configured mirror with a
mirror-scoped config (`configForMirror`) and return the first non-null result.
A failed mirror is logged and skipped, rate-limit errors propagate only after
every mirror is tried, and all-mirror failures preserve the caller's existing
detail error or empty result. Ole's `getApi` and Kubb's signed API calls loop
their configured hosts/families the same way; Kubb fetches each family's page
cert independently and retries a signature rejection once per family. Stream
generation tries every picked mirror/family in order, labels each distinct
resolved URL with its configured source label (or normalized hostname when
unmapped), skips failing mirrors, and deduplicates identical URLs.

maccms is stream-only: it has no catalogs, tiers or provider-scoped ids and
is registered for `Prefix.IMDB` / `Prefix.TMDB` only. Its picks are full
MacCMS API bases (e.g. `https://source-a.example/api.php/provide/vod/`),
searched in order across every configured base; every confidently matching
row (language variants included) contributes its detail row's playable
`vod_play_from` groups. Direct `.m3u8` source groups win, share/play pages
are resolved by extracting their embedded playlist URL, and the signed query
is preserved in the DB stream row. Each stream is labelled with its source
name, language suffix and (when a row has several playable groups) group
name; identical resolved URLs are deduplicated. The provider-content row is
persisted before the stream row (the stream FK requires it), keyed on the
inbound content id because no provider-scoped id exists.

Signing credentials are per provider and never user-facing: ole's `_vv` is
a pure function of the timestamp (`vvParam`); kisskh derives its per-request
`kkey` from the site's `common.js` bundle, cached per origin and re-fetched
when it fails (`_getToken` in `src/source/kisskh.ts`); kubb signs its `m10.`
calls with the cert the page ships as `pConfig` — fetched per host family,
cached, and dropped for a single re-signed retry when the API answers
用户签名错误 (`extractPageCert`/`getPageCert` in `src/source/kubb.ts`).

## Provider contract and vocabulary

The abstract `BaseProvider` (`src/source/provider.ts`) owns the shared
stream template; a scraper implements the catalog/meta/subtitle methods
plus the stream hooks, with `getMeta`/`getSubtitles` taking the optional
`config` for per-user mirrors. `getMeta` resolves its provider detail id
through `BaseProvider.resolveDetailId` (the content's provider id when
present, otherwise a title search) and returns `null` when the provider has
no match; handler fallthrough and returned-meta ids live in
[../../architecture.md](../../architecture.md). Explicit provider-scoped meta
ids fall back to their owning provider even when the current config omits it
from catalogs; catalogs and streams remain config-gated. `Provider`/`Prefix`/`UserConfig` live in
`src/utils/config.ts` (leaf vocabulary — no upward imports).

### Adding a provider

A new scraper class + (for catalog providers) a `*-catalogs.ts` +
`Provider`/`Prefix` enum entries + a settings type in `config.ts` + defaults
in `manifest.ts` + a color-coded config-page section (`landing.html`,
`landing.js`, a `style.css` accent) + its mirror env var with the `public.ts`
injection. A stream-only provider skips the catalogs file and tier widgets;
its `normalizeConfig` block contributes to `stream` only. Removing a provider
is a **purge** — see "Purge, don't deprecate" in
[../../../AGENTS.md](../../../AGENTS.md).
