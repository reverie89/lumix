import fs from "node:fs";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { Provider } from "../utils/config.js";
import {
  isSourceUrl,
  kubbHostKey,
  sourceBaseKey,
  sourceHostKey,
} from "../utils/format.js";
import { Logger } from "../utils/logger.js";

// Provider sources live at a fixed container-mounted path; tests load the
// synthetic fixture so assertions stay deterministic.
export const SOURCES_PATH = "/app/sources.yaml";
const TEST_SOURCES_PATH = "./src/service/sources.test.yaml";

export interface DeploymentSource {
  url: string;
  key: string;
  // Operator-only label; never emitted in responses, manifests or stream rows.
  label: string;
}

// Mirror providers: equivalent upstream hosts tried in failover order. The
// optional provider label names the mirror set for the operator only.
const mirrorProviderSchema = z
  .object({
    label: z.string().optional(),
    mirrors: z.array(z.string()),
  })
  .strict();

// MacCMS bases are independent content libraries: each entry is its own
// upstream source with an optional operator label. ad_block toggles the
// playlist ad filter provider-wide; omitted means on.
const maccmsProviderSchema = z
  .object({
    ad_block: z.boolean().optional(),
    sources: z.array(
      z
        .object({
          label: z.string().optional(),
          url: z.string(),
        })
        .strict(),
    ),
  })
  .strict();

const sourcesFileSchema = z
  .object({
    providers: z
      .object({
        kisskh: mirrorProviderSchema.optional(),
        ole: mirrorProviderSchema.optional(),
        kubb: mirrorProviderSchema.optional(),
        cinemaos: mirrorProviderSchema.optional(),
        maccms: maccmsProviderSchema.optional(),
      })
      .strict(),
  })
  .strict();

export type SourcesFile = z.infer<typeof sourcesFileSchema>;

export interface SchemaIssue {
  path: string;
  code: string;
}

// Safe to render publicly: no YAML text, source addresses, operator labels,
// parser messages or filesystem paths.
export type SourcesFileStatus =
  | { state: "ok" }
  | { state: "missing" }
  | { state: "unreadable" }
  | { state: "invalid_yaml"; line: number; column: number }
  | { state: "invalid_schema"; issues: SchemaIssue[] };

export interface SourcesStatus {
  file: SourcesFileStatus;
  providersWithoutSources: Provider[];
}

interface LoadedSources {
  file: SourcesFile;
  status: SourcesFileStatus;
}

const NO_SOURCES: SourcesFile = { providers: {} };

/** Validate the deployment source file contents (empty YAML means no sources). */
export function parseSourcesYaml(text: string): SourcesFile {
  const raw = parseYaml(text);
  if (raw == null) return { providers: {} };
  return sourcesFileSchema.parse(raw);
}

function schemaIssues(error: z.ZodError): SchemaIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join(".") || "root",
    code: String(issue.code),
  }));
}

/** Parse source YAML text into sources + a sanitized public status. */
export function parseSourcesText(text: string): LoadedSources {
  try {
    return { file: parseSourcesYaml(text), status: { state: "ok" } };
  } catch (error) {
    if (error instanceof z.ZodError) {
      return {
        file: NO_SOURCES,
        status: { state: "invalid_schema", issues: schemaIssues(error) },
      };
    }
    const linePos = (
      error as { linePos?: Array<{ line?: number; col?: number }> }
    ).linePos?.[0];
    return {
      file: NO_SOURCES,
      status: {
        state: "invalid_yaml",
        line: linePos?.line ?? 1,
        column: linePos?.col ?? 1,
      },
    };
  }
}

/** Read and validate a source file path into sources + sanitized status. */
export function loadSourcesFileAt(filePath: string): LoadedSources {
  let text: string;
  try {
    text = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return {
      file: NO_SOURCES,
      status: { state: code === "ENOENT" ? "missing" : "unreadable" },
    };
  }
  return parseSourcesText(text);
}

function sourceKey(provider: Provider, url: string): string | null {
  switch (provider) {
    case Provider.KISSKH:
    case Provider.OLE:
    case Provider.CINEMAOS:
      return sourceHostKey(url);
    case Provider.KUBB:
      return kubbHostKey(url);
    case Provider.MACCMS:
      return sourceBaseKey(url);
  }
}

interface RawSourceEntry {
  label: string;
  url: string;
}

function readSourceEntries(
  sources: SourcesFile,
  provider: Provider,
): RawSourceEntry[] {
  const config = sources.providers[provider];
  if (!config) return [];
  if (provider === Provider.MACCMS) {
    const maccmsConfig = config as z.infer<typeof maccmsProviderSchema>;
    return maccmsConfig.sources.map((source) => ({
      label: source.label?.trim() ?? "",
      url: source.url.trim(),
    }));
  }
  const mirrorConfig = config as z.infer<typeof mirrorProviderSchema>;
  const label = mirrorConfig.label?.trim() ?? "";
  return mirrorConfig.mirrors.map((url) => ({ label, url: url.trim() }));
}

function parseSources(
  provider: Provider,
  entries: RawSourceEntry[],
): DeploymentSource[] {
  const seen = new Set<string>();
  return entries.flatMap((entry) => {
    if (!isSourceUrl(entry.url)) return [];
    const key = sourceKey(provider, entry.url);
    if (!key || seen.has(key)) return [];
    seen.add(key);
    return [{ url: entry.url, key, label: entry.label }];
  });
}

/** Resolve the parsed file into per-provider deployment sources. */
export function resolveSources(
  file: SourcesFile,
): Record<Provider, DeploymentSource[]> {
  return {
    [Provider.KISSKH]: parseSources(
      Provider.KISSKH,
      readSourceEntries(file, Provider.KISSKH),
    ),
    [Provider.OLE]: parseSources(
      Provider.OLE,
      readSourceEntries(file, Provider.OLE),
    ),
    [Provider.KUBB]: parseSources(
      Provider.KUBB,
      readSourceEntries(file, Provider.KUBB),
    ),
    [Provider.CINEMAOS]: parseSources(
      Provider.CINEMAOS,
      readSourceEntries(file, Provider.CINEMAOS),
    ),
    [Provider.MACCMS]: parseSources(
      Provider.MACCMS,
      readSourceEntries(file, Provider.MACCMS),
    ),
  };
}

function logLoadFailure(status: SourcesFileStatus) {
  const logger = new Logger("SOURCES");
  if (status.state === "ok") return;
  if (status.state === "missing") {
    logger.warn(`Sources file missing | ${SOURCES_PATH}`);
  } else if (status.state === "unreadable") {
    logger.error(`Sources file unreadable | ${SOURCES_PATH}`);
  } else if (status.state === "invalid_yaml") {
    logger.error(
      `Invalid sources file | invalid YAML at line ${status.line}, column ${status.column}`,
    );
  } else {
    logger.error(
      `Invalid sources file | invalid schema ${JSON.stringify(status.issues)}`,
    );
  }
}

const loaded = loadSourcesFileAt(
  process.env.NODE_ENV === "test" ? TEST_SOURCES_PATH : SOURCES_PATH,
);
logLoadFailure(loaded.status);
const SOURCES_STATUS = loaded.status;
const DEPLOYMENT_SOURCES = resolveSources(loaded.file);
export function providersWithoutSources(
  sources: Record<Provider, DeploymentSource[]>,
): Provider[] {
  return Object.values(Provider).filter(
    (provider) => sources[provider].length === 0,
  );
}

const PROVIDERS_WITHOUT_SOURCES = providersWithoutSources(DEPLOYMENT_SOURCES);

/** Deployment sources for a provider, in configured order, deduplicated. */
export function providerSources(provider: Provider): DeploymentSource[] {
  return DEPLOYMENT_SOURCES[provider];
}

/** Deployment source URLs for a provider. */
export function providerSourceUrls(provider: Provider): string[] {
  return providerSources(provider).map((source) => source.url);
}

/** Operator toggle for MacCMS playlist ad filtering; omitted means on. */
export function maccmsAdBlockEnabled(
  file: SourcesFile = loaded.file,
): boolean {
  return file.providers.maccms?.ad_block ?? true;
}

/** Sanitized startup source status for the config page. */
export function getSourcesStatus(): SourcesStatus {
  return {
    file: SOURCES_STATUS,
    providersWithoutSources: [...PROVIDERS_WITHOUT_SOURCES],
  };
}
