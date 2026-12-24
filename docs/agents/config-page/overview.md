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
- A fresh page starts all four providers enabled with kisskh first; MacCMS
  is last, stream-only, and appears only in the provider list
  (no settings panel and no catalog tiers).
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
renders only provider enable/remove/reorder rows, add-provider chips and the
catalog tier controls for kisskh, ole and kubb. Stream-only provider rows are
controlled through the same provider list; no address or server-side setting
is disclosed.
