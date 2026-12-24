// The user-config vocabulary shared by every layer: providers, id prefixes,
// and the decoded config shape. Leaf module — nothing here may import from
// source/lib/api/db/service, so lower layers (source, service, db) can speak
// the config language without reaching upward into addon wiring.

export enum Provider {
  KISSKH = "kisskh",
  OLE = "ole",
  KUBB = "kubb",
  CINEMAOS = "cinemaos",
  MACCMS = "maccms",
}

export enum Prefix {
  IMDB = "tt",
  TMDB = "tmdb",
  KISSKH = "kisskh",
  OLE = "ole",
  KUBB = "kubb",
  CINEMAOS = "cinemaos",
}

// Catalog ids (and the meta/stream ids built from them) carry their provider
// as a "<provider>." prefix, so a path can be attributed to a provider. The
// config segment is base64url (no dots), so on a request path the prefix only
// matches resource ids — shared by the per-provider catalog rate limit and
// the visit log.
export const providerIdPrefix = new RegExp(
  `(${Object.values(Provider).join("|")})\\.`,
);

export interface KisskhSettings {
  // Tier order (the page's tier-group order); canonical when absent
  order?: readonly string[];
  type: string[];
  region: string[];
  status: string[];
  update: string[];
}

export interface OleSettings {
  // Tier order (the page's tier-group order); canonical when absent
  order?: readonly string[];
  type: string[];
  region: string[];
  update: string[];
}

export interface KubbSettings {
  // Tier order (the page's tier-group order); canonical when absent
  order?: readonly string[];
  type: string[];
  region: string[];
  year: string[];
  quality: string[];
  sort: string[];
}

export interface CinemaosSettings {
  // Tier order (the page's tier-group order); canonical when absent
  order?: readonly string[];
  service: string[];
  network: string[];
  // Observed stream labels (not a fixed allowlist); absent defaults to
  // Original and English. Explicit empty means all.
  streamLanguages?: string[];
  // Absent keeps the default 1080p-and-above rule; explicit empty means all.
  streamQualities?: string[];
}

// Stream-only providers have no user-configurable settings: the provider
// block's presence means enabled, and their deployment sources come from env.
export type MaccmsSettings = Record<string, never>;

// One entry per provider block on the config page
export type ProviderSettings =
  | KisskhSettings
  | OleSettings
  | KubbSettings
  | CinemaosSettings
  | MaccmsSettings;

// Page + Stremio display language, picked on the config page before the
// provider tabs. Legacy configs predate the field and read as "en".
export type ConfigLanguage = "en" | "zh";

export interface UserConfig {
  language: ConfigLanguage;
  // Per-provider settings (one entry per provider tab on the config page)
  providers: Record<string, ProviderSettings>;
  // Derived server-side from `providers` (kept for the manifest + legacy links)
  catalogs: string[];
  catalog: Provider[];
  stream: Provider[];
}
