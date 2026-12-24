# AGENTS.md

## Scope

These instructions apply to the entire repository. Per-area rules live in
`docs/agents/` and are equally binding — read the relevant guide before
planning or editing. Each guide carries that area's rules, key files and
manual checks; this file keeps only what always applies.

| Area | Start here |
| --- | --- |
| Providers, scrapers, catalogs, mirrors, hosts, subtitles | [`providers/overview.md`](docs/agents/providers/overview.md) |
| Config page UI, behaviors, encoding, page-side UX | [`config-page/overview.md`](docs/agents/config-page/overview.md) |
| Rate limits, boot warming, visit log, internal dashboard | [`operations/overview.md`](docs/agents/operations/overview.md) |

Cross-cutting server mechanics and the module map live in
[`docs/architecture.md`](docs/architecture.md). The public config page is
`public/landing.html`, `public/js/landing.js` and `public/css/style.css`.

## Project Context

**lumix** is a [Stremio](https://www.stremio.com/) addon that streams dramas,
series and movies. Users configure it once on a web page and Stremio calls
the addon's catalog/meta/stream/subtitles endpoints with that config baked
into every URL. TMDB enrichment is optional: set `TMDB_API_KEY` in `.env`,
or leave it empty and the addon skips TMDB. There is no server-side user
storage.

- Server source lives in `src/`; the config page in `public/landing.html`,
  `public/js/landing.js` and `public/css/style.css`.
- Not source: `dist/`, `data/` (the sqlite database, gitignored) and
  `node_modules/` — ignore their diffs unless the task targets them.
- Dev commands: `npm run dev` (tsc + server, reads `.env`), `npm test`,
  `npm run lint:docs`, `npm run db:generate` / `npm run db:migrate` (drizzle
  migrations also apply on server start). Copy `.env.example` — every var is
  optional.
- The stack is locked — do not change it without asking. The full table and
  the module map live in `docs/architecture.md`.
- Self-hosting, Docker and the dev compose are documented in README.

## Engineering Principles

Follow these principles for every code change:

- DRY: every rule is written once — extract into `src/service/` or
  `src/utils/` instead of copying a local variant.
- SSOT: one authority per answer — a change lands in one file and everything
  else reads from it.
- KISS: prefer the boring solution — plain functions over clever
  abstractions, the shared axios client over bespoke retry loops.
- YAGNI: build what the request needs — no "in case a provider comes back"
  hooks (see Purge, don't deprecate), no abstraction with one caller.
- SOLID: one reason to change per module — a new provider is a new scraper
  class behind the `BaseProvider` contract, not an edit threaded through
  every layer.
- One name per thing: a concept has one name across identifiers, config
  fields, UI labels, docs and tests. After a rename grep the old name and
  expect zero occurrences; only stored data under an older name survives
  (display-map at read time, mark historic).

## Plans (enforce)

Every plan, UI or not, opens its body with a **What changes, in plain
language** section under its own heading: 3–6 sentences a non-engineer can
follow — what is different for users or operators before and after, and why.
No file names, identifiers or jargon. A Context section or file list does not
satisfy this. A plan without it is incomplete; do not request approval until
it is present. Every plan also carries the reuse assessment from
"Duplication & shared-logic checks".

The config page is the app's single shared visual language: a change to one
section (a provider's tier grid, the order rows) is a change to the whole
form. Reuse the existing section/chip/row patterns rather than inventing a
parallel version for the new surface. When two sections look similar, flag
it for a decision rather than silently diverging.

### Reuse Assessment

Every plan names the components, helpers and modules it reuses or extracts
and justifies each new piece against them. Reusing an existing helper and
consolidating same-task duplicates happen directly; extracting shared logic
across features is a product decision — propose it first.

### Plans that change the UI

Applies to any change to what the user sees or does on the config page:
screens, states, copy, flows, navigation. UI plans include a
**UX-convention audit** describing what the change follows and marking each
divergence as a locked house decision or an accidental gap the plan closes.
They also include an ASCII mockup and a plain-language explanation for a
non-technical reader. The mockup is reviewed in the conversation; it does not
replace a working implementation.

## Fix suggestions must be validated, not guessed

Any fix, root cause or solution must be grounded in the actual code. Read
before claiming; verify behavior, not just existence; run (`npm run build`,
`npm test`, `npm run lint:docs`, `grep`) when feasible; flag assumptions as
unverified; no "should"-as-fact. Probe SQLite behavior directly instead of
reasoning about what it ought to do from the schema or code.

## Duplication & shared-logic checks (enforce)

**Two code paths computing "the same answer" differently is a correctness
bug, not a style issue.** Every shared authority lives in
`docs/architecture.md` or its named area guide; never add a second
implementation.

Before requesting plan approval and again before declaring done, load the
**`duplication-guard`** skill: it grounds the reuse assessment in the
authority map and audits the plan or diff for divergent logic paths,
near-synonym identifiers/state, and same-task clones.

Every plan names the components, helpers and modules it reuses or extracts
and justifies each new piece against them. Reusing an existing helper and
consolidating same-task duplicates happen directly; extracting shared logic
across features is a product decision — propose it first. Never silently
rewrite unrelated code outside task scope.

## Server Guidelines

- One scraper per provider in `src/source/`, reusable logic in
  `src/service/`, addon wiring in `src/lib/`, HTTP routers in `src/api/`,
  drizzle schema + queries in `src/db/`, leaf helpers in `src/utils/`. The
  provider-catalogs SSOT rules and the add/remove-a-provider checklists are
  in [docs/agents/providers/overview.md](docs/agents/providers/overview.md).
- `src/utils/` must not import from `src/source/` or `src/lib/` — it is the
  bottom of the graph. Constants a util needs live in
  `src/utils/constant.ts`.
- Env vars are server deployment settings only — including `TMDB_API_KEY`.
  Per-user choices (categories, provider order) belong in the config page,
  never in env; provider sources live in the server-private `sources.yaml`.
  New flags that users will write as `FLAG=false` must use the strict
  `booleanFlag` zod parser (`z.coerce.boolean` treats `"false"` as true).

## Config Page Guidelines

- Vanilla JS ordered lists + chip grids: no framework, no dropdowns; native
  checkboxes and buttons so TV D-pads can drive the form.
- The behaviors that must survive any edit are pinned by tests and detailed
  in
  [docs/agents/config-page/overview.md](docs/agents/config-page/overview.md)
  — read it before editing the page.

## Security Guidelines

- Never commit API keys, tokens, or personal data. API keys are deployment
  settings in `.env` only — never config-page fields.
- Never commit real provider source URLs or live upstream hostnames in
  README examples, docs, tests or fixtures. Use non-identifying placeholder
  hosts (e.g. `source-a.example`, `mirror-a.test`) and opaque source labels
  (e.g. `A`, `B`) that do not name a provider, source, or region; real source
  values live only in the gitignored server-private `sources.yaml` (mounted
  at `/app/sources.yaml` in the container). Functional upstream constants
  required by provider code
  and provider host-classification tests are the only exceptions.
- There is no server-side user storage; do not add any.
- Do not log secrets, authorization headers, or user-identifying URLs.

## Testing And Verification

Run the smallest relevant verification set before finishing a change:

- `npm run lint:docs` — docs links, guide reachability, headings and sizes.
- `npm run build` — tsc clean.
- `npm test` — vitest green (pure-domain tests only; no network in unit
  tests).
- For HTTP-facing changes, run the server with a scratch env (set
  `TMDB_API_KEY` only when testing the TMDB path) and check: `/manifest.json`
  lists the expected catalogs (default: kisskh, 欧乐, 酷播 and CinemaOS;
  MacCMS is stream-only and adds no catalogs); a config-scoped `/catalog/...`
  returns metas for each enabled provider; a legacy (old-format) config link
  still resolves its kisskh catalogs.
- For config-page changes, verify the behaviors in
  [docs/agents/config-page/overview.md](docs/agents/config-page/overview.md)
  against the rendered page.
- Grep for identifiers you meant to purge or renamed — expect zero hits
  outside history.
- Load `duplication-guard` for a final self-review; report what was checked
  and what was not, naming any skipped manual pass, test or probe and marking
  unverified claims as unverified.

If a command cannot run in the current environment, report the command and
the reason.

## Purge, don't deprecate

When a provider or feature is removed, remove **every** trace in the same
change: source files, tests, schemas + a migration, env vars from `env.ts`
and `.env.example`, UI markup, fixtures (.hurl), deps from `package.json`,
and the vitest projects that only matched the deleted tests. `grep` for the
deleted identifiers before declaring done — the history keeps what git
keeps. Dead code is not kept "in case a provider comes back"; re-adding is
what git history is for.

## Git Commits

- Never commit on your own. After the verification set above passes, ask the
  user for permission to commit, and only commit (with a Conventional
  Commits message) when they approve.
- A commit message is `type(scope): subject` — lowercase, imperative, no
  trailing period, subject-only, 50 chars max. Scope is the localized area
  (`providers`, `landing`, `manifest`…), omitted when the change spans the
  app. Never add attribution trailers (e.g. `Co-Authored-By:`). The initial
  commit is the one exception: it stays `Initial commit`.
- If the user commits themselves, do not amend or rewrite their history
  unless asked.

## Working Agreements (enforce)

- **Ask first** before changing the locked tech stack, extracting shared
  logic across features, or anything destructive (deleting data, rewriting
  history).
- **Stay in scope.** Flag a nearby problem; do not fold an unrelated refactor
  into the task.
- **Report what was and was not checked.** Name any manual pass, test or
  probe you skipped; mark anything unverified as unverified.
- **Answer a direct question directly**, in plain language, before the next
  action or request for approval.

## Documentation

- Keep README behavior claims aligned with code.
- Comments state the rule, not the history. No extraction archaeology, no
  "this bit us once".
- One canonical home per explanation:
  - `docs/architecture.md` — cross-cutting server mechanics, stack, module
    map and config path;
  - `docs/agents/providers/overview.md` — provider contract, catalogs SSOT,
    mirrors, hosts, subtitles and signing;
  - `docs/agents/config-page/overview.md` — config-page mechanics;
  - `docs/agents/operations/overview.md` — rate limits, warming, visit log
    and internal dashboard.
  Cross-reference instead of restating. A rule declared or reversed gets an
  entry in its canonical doc.
- Guides live under `docs/agents/<area>/overview.md`; every area is linked
  from the table above and every doc link must pass `npm run lint:docs`.
