# Config page

`public/landing.html`, `public/js/landing.js` and `public/css/style.css`
form one self-contained page; these files own the on-screen mechanics
(numbered order rows, tap-to-add chips, color-coded provider sections,
TV/10-foot focus and hint rules). Server-side config handling is in
[../../architecture.md](../../architecture.md); provider deployment source
semantics are in
[../providers/overview.md](../providers/overview.md#deployment-sources); the
agent rules are in the root [../../../AGENTS.md](../../../AGENTS.md).

## Behaviors that must survive any edit

- **Language** — the selector (English / 中文, default English) translates
  the page and stores the config's top-level `language`, which localizes
  the Stremio-side catalog names, the manifest description and TMDB text
  (zh fetches TMDB details with `language=zh-CN`; searches stay English so
  title matching is unaffected).
- Removing a provider keeps its picks for a re-add while leaving the
  provider out of the config entirely.
- A fresh page starts all three providers enabled, kisskh first.
- Tiers are individually optional (an empty tier adds no catalogs).
- All three ordering levels (provider list, tier groups, picks within a
  tier) flow into the config as the catalog order Stremio displays.

## Config encoding

The whole config is base64url-encoded JSON in the URL path — standard
base64's `/` would split the path once Chinese tier names are in the
config.

## Provider sources

There is no mirror entry, editing, deduplication or validation UI. The page
renders only provider enable/remove/reorder rows, add-provider chips and the
catalog tier controls; deployment sources stay server-private.
