# Config page

`public/landing.html`, `public/js/landing.js` and `public/css/style.css`
form one self-contained page; these files own the on-screen mechanics
(numbered order rows, tap-to-add chips, color-coded provider sections,
TV/10-foot focus and hint rules). Server-side config handling is in
[../../architecture.md](../../architecture.md); deployment source semantics
are in [../providers/overview.md](../providers/overview.md#deployment-sources);
agent rules are in the root [../../../AGENTS.md](../../../AGENTS.md).

## Behaviors that must survive any edit

- **Language** — the selector (English / 中文, default English) translates
  the page and stores the config's top-level `language`, which localizes the
  Stremio-side catalog names, the manifest description and TMDB text (zh
  fetches TMDB details with `language=zh-CN`; searches stay English so title
  matching is unaffected).
- Removing a provider keeps its tier picks for a re-add while leaving the
  provider out of the config entirely.
- A fresh page starts all five providers enabled with kisskh first; MacCMS
  is last, stream-only, and appears only in the stream-only provider group
  (no settings panel and no catalog tiers). Catalog providers and the
  stream-only provider are separate groups: only catalog providers have
  numbering/reorder controls, and the emitted order is catalog providers
  first, then enabled stream-only providers.
- CinemaOS has Service and Network reorderable tiers (services add movie and
  series rows; networks add series rows); fresh setups select every option
  from both tiers. Its non-reorderable stream filters sit above the tiers in
  order: Stream quality, then Stream languages. Options come dynamically from
  `GET /api/cinemaos/stream-options` (observed labels) plus the default
  languages; saved selections not currently observed still render checked.
  Quality
  defaults to 1080p and above (including 1080p), languages default to
  Original and English (in that order), and an explicit empty selection means
  all. Filter groups do not move
  when Service/Network are reordered. Boot warming and catalog/search loads
  queue background probes that add newly observed labels to this list, and
  CinemaOS catalog rows appear only after a probe/scrape confirms
  streams matching the active filters (unknown, streamless and mismatched
  rows hide; stale known rows stay visible while refreshing).
- Startup source problems appear as a localized `role="alert"` warning card:
  missing/unreadable file, invalid YAML with line/column, invalid schema field
  path, or providers with no usable sources. The card is non-interactive and
  contains no addresses or labels.
- Tiers are individually optional (an empty tier adds no catalogs), but a
  catalog provider is invalid when none of its tiers has a pick. Stream-only
  providers have no tier requirement.
- All three ordering levels (provider list, tier groups, picks within a
  tier) flow into the config as the catalog order Stremio displays.
- Provider source addresses have no page controls. Deployment sources,
  their labels and derived hostnames are never injected into the page,
  placeholders, suggestion chips or default rows. A config contains only
  language, provider order and tier selections; any legacy `mirrors` field
  is ignored server-side.

## Config encoding

The whole config is base64url-encoded JSON in the URL path — standard
base64's `/` would split the path once Chinese tier names are in the config.

## Provider sources

There is no mirror entry, editing, deduplication or validation UI. The page
renders provider enable/remove/reorder rows, add-provider chips, the catalog
tier and CinemaOS stream-filter controls, and the sanitized startup warning
card. Stream-only provider rows are controlled through the stream-only group;
no address or server-side setting is disclosed.
