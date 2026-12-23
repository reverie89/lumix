#!/usr/bin/env node
// Docs lint gate (npm run lint:docs) over AGENTS.md and docs/**/*.md:
// - every relative markdown link resolves to an existing file;
// - every guide lives in a folder under docs/agents/, and is reachable: each
//   folder's overview.md from the AGENTS.md table, its other files from its
//   overview.md;
// - no duplicate `##` heading within one file;
// - no guide over MAX_LINES (docs/agents/ only);
// - no `##` section over MAX_SECTION lines without `###` subsections.
// Exits 1 on any hit. Run from the repo root.

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const ROOT = process.cwd();
const MAX_LINES = 300;
const MAX_SECTION = 100;
const AGENTS = join(ROOT, "AGENTS.md");
const GUIDES = join(ROOT, "docs", "agents");

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith(".md")) out.push(full);
  }
  return out;
}

const rel = (f) => relative(ROOT, f).split(sep).join("/");
// Prose only: fenced and inline code never carry real links or headings.
const prose = (text) =>
  text.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
const LINK_RE = /\]\(([^)\s#]+)(?:#[^)]*)?\)/g;

function linksOf(file) {
  const found = [];
  for (const m of prose(readFileSync(file, "utf8")).matchAll(LINK_RE)) {
    const target = m[1];
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    found.push(resolve(dirname(file), target));
  }
  return found;
}

const violations = [];
const ban = (rule, file, msg) =>
  violations.push(`${rel(file)}  [${rule}] ${msg}`);

const files = [AGENTS, ...walk(join(ROOT, "docs"))];
const guides = walk(GUIDES);

for (const file of files) {
  for (const target of linksOf(file)) {
    if (!existsSync(target)) ban("link", file, `broken link -> ${rel(target)}`);
  }
  const seen = new Set();
  for (const m of prose(readFileSync(file, "utf8")).matchAll(
    /^## (.+)$/gm,
  )) {
    if (seen.has(m[1])) ban("heading", file, `duplicate heading "${m[1]}"`);
    seen.add(m[1]);
  }
}

const fromAgents = new Set(linksOf(AGENTS));
for (const guide of guides) {
  const lines = readFileSync(guide, "utf8").split("\n").length - 1;
  if (lines > MAX_LINES)
    ban("size", guide, `${lines} lines (max ${MAX_LINES})`);
  const text = readFileSync(guide, "utf8");
  const parts = prose(text)
    .split(/^(?=## )/m)
    .filter((part) => part.startsWith("## "));
  for (const part of parts) {
    const size = part.split("\n").length;
    if (size > MAX_SECTION && !/^### /m.test(part))
      ban(
        "section",
        guide,
        `"${part.split("\n")[0].slice(3)}" is ${size} lines with no ### subsections`,
      );
  }
  const dir = dirname(guide);
  if (dir === GUIDES) {
    ban("loose", guide, "guides live in a folder: docs/agents/<area>/overview.md");
    continue;
  }
  const overview = join(dir, "overview.md");
  const reachable =
    guide === overview
      ? fromAgents.has(guide)
      : existsSync(overview) && linksOf(overview).includes(guide);
  if (!reachable)
    ban(
      "unlisted",
      guide,
      "not linked from AGENTS.md (overview.md) or its folder's overview.md",
    );
}

if (violations.length) {
  console.error(`Found ${violations.length} docs violation(s):\n`);
  violations.forEach((v) => console.error("  " + v));
  process.exit(1);
}
console.log(
  "check-docs: links resolve, guides are listed, headings unique, sizes within cap.",
);
