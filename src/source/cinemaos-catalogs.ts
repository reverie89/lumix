// Single source of truth for CinemaOS Explore categories: tier option lists,
// tier order, catalog-id expansion and the upstream TMDB filter parameters
// all derive from these tables. Kept free of imports from cinemaos.ts/
// provider.ts to avoid cycles.
import { expandPicks, normalizeTierOrder } from "../utils/catalog.js";

export const CINEMAOS_SERVICE_OPTIONS = [
  "Netflix",
  "Disney+",
  "Prime Video",
  "Hulu",
  "Peacock",
  "Paramount+",
  "HBO Max",
  "Apple TV+",
] as const;

export const CINEMAOS_NETWORK_OPTIONS = [
  "Showtime",
  "AMC",
  "FX",
  "BBC One",
  "Cartoon Network",
] as const;

// TMDB watch-provider ids, verified against CinemaOS's /api/tmdb proxy.
const API_WATCH_PROVIDER: Record<string, number> = {
  Netflix: 8,
  "Disney+": 337,
  "Prime Video": 9,
  Hulu: 15,
  Peacock: 386,
  "Paramount+": 2303,
  "HBO Max": 1899,
  "Apple TV+": 350,
};

// TMDB network ids; networks only apply to TV catalogs.
const API_NETWORK: Record<string, number> = {
  Showtime: 67,
  AMC: 174,
  FX: 88,
  "BBC One": 4,
  "Cartoon Network": 56,
};

export interface CinemaosQuery {
  requestID: "filterMovie" | "filterTv";
  watchProviderId?: number;
  networkId?: number;
}

/**
 * Resolve the upstream query for a catalog name
 * (`cinemaos.{movie|series}.{name}`). Streaming services exist on both
 * movie and series sides; networks are series-only.
 */
export function getCinemaosQuery(
  name: string,
  type: "movie" | "series",
): CinemaosQuery | null {
  const watchProviderId = API_WATCH_PROVIDER[name];
  if (watchProviderId !== undefined) {
    return {
      requestID: type === "movie" ? "filterMovie" : "filterTv",
      watchProviderId,
    };
  }
  if (type !== "series") return null;
  const networkId = API_NETWORK[name];
  if (networkId === undefined) return null;
  return { requestID: "filterTv", networkId };
}

type CinemaosTier = "service" | "network";

export const CINEMAOS_TIER_ORDER: readonly CinemaosTier[] = [
  "service",
  "network",
];

/** Tier picks as they arrive from a decoded config (order optional). */
type CinemaosTiers = {
  order?: readonly string[];
  service: string[];
  network: string[];
};

type NormalizedCinemaosTiers = Omit<CinemaosTiers, "order"> & {
  order: readonly CinemaosTier[];
};

// Row-emission rule per tier: a streaming service adds a movie and a series
// catalog; a TV network adds a series catalog only.
const EMIT_TIER: Record<CinemaosTier, (pick: string, ids: Set<string>) => void> =
  {
    service: (pick, ids) => {
      ids.add(`cinemaos.movie.${pick}`);
      ids.add(`cinemaos.series.${pick}`);
    },
    network: (pick, ids) => {
      ids.add(`cinemaos.series.${pick}`);
    },
  };

/**
 * Expand tier picks into manifest catalog ids, tiers in `settings.order`
 * and picks in their array order.
 */
export function expandCinemaosCatalogs(settings: CinemaosTiers): string[] {
  const { order, ...picks } = normalizeCinemaosTiers(settings);
  const ids = new Set<string>();
  for (const tier of order) {
    for (const pick of picks[tier]) {
      EMIT_TIER[tier](pick, ids);
    }
  }
  return [...ids];
}

/** Hidden rows always appended to a cinemaos config (search catalogs). */
export const CINEMAOS_HIDDEN_CATALOGS = [
  "cinemaos.series.Search",
  "cinemaos.movie.Search",
];

/** Normalize tier picks/order, expanding "__all__" and dropping unknowns. */
export function normalizeCinemaosTiers(
  settings: CinemaosTiers,
): NormalizedCinemaosTiers {
  return {
    order: normalizeTierOrder(settings.order, CINEMAOS_TIER_ORDER),
    service: expandPicks(settings.service, CINEMAOS_SERVICE_OPTIONS),
    network: expandPicks(settings.network, CINEMAOS_NETWORK_OPTIONS),
  };
}
