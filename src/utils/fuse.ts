import Fuse, { FuseResult, IFuseOptions } from "fuse.js";
import { token_sort_ratio } from "fuzzball";
import { Logger } from "./logger.js";
import { ENV } from "./env.js";
import { extractTitle, normalize } from "./format.js";
import { FuseError, MatchingError } from "./error.js";

interface SearchItem<T> {
  original: T;
  normalizedTitle: string;
}
interface BestMatch<T> {
  queryUsed: string;
  fuseResult: FuseResult<SearchItem<T>>;
}

const logger = new Logger("FUSE");

export interface Search {
  title: string;
}

/** A match plus the scores behind it: fuse is a distance (lower is
 * better), tokenScore the fuzzball ratio that passed the gate. */
export interface ScoredMatch<T> {
  item: T;
  fuseScore: number;
  tokenScore: number;
}

function createTitleFuse<T extends Search>(results: T[]) {
  const options: IFuseOptions<SearchItem<T>> = {
    keys: ["normalizedTitle"],
    includeScore: true,
    threshold: 0.2, // 0 is perfect match, 1 is all
    isCaseSensitive: false,
    location: 0,
    ignoreLocation: false,
    ignoreFieldNorm: true,
    includeMatches: false,
    distance: 100,
    shouldSort: true,
    findAllMatches: false,
  };
  const searchList: SearchItem<T>[] = results.map((originalItem) => ({
    original: originalItem,
    normalizedTitle: normalize(originalItem.title),
  }));
  return new Fuse(searchList, options);
}

/**
 * Loop through all search terms and find the best fit, scores included —
 * callers comparing matches across surfaces (tv vs movie) need them.
 */
export function bestMatch<T extends Search>(
  results: T[],
  title: string,
  year?: number,
  season?: number,
): ScoredMatch<T> {
  const fuse = createTitleFuse(results);

  const searchTitles = createSearchList(title, season, year);

  let best: BestMatch<T> | null = null;

  for (const query of searchTitles) {
    const normalizedQuery = normalize(query);
    const searchResults = fuse.search(normalizedQuery);
    if (searchResults.length === 0) continue;
    const candidate = searchResults[0]!;
    if (
      !best ||
      (candidate.score?.toFixed(3) ?? 1) <=
        (best.fuseResult.score?.toFixed(3) ?? 1)
    ) {
      best = { fuseResult: candidate, queryUsed: normalizedQuery };
    }
  }

  if (!best) {
    throw new FuseError(
      `FUSE filtered all results | ${title} ${year} Season ${season}`,
    );
  }
  const candidateTitle = best.fuseResult.item.normalizedTitle;
  const candidateTitleMatch = candidateTitle;
  const tokenScore = token_sort_ratio(best.queryUsed, candidateTitle);
  if (tokenScore <= ENV.MIN_MATCHING_SCORE) {
    throw new MatchingError(
      `Token-set score too low (${tokenScore}) | "${best.queryUsed}" -> "${candidateTitle}"`,
    );
  }
  logger.debug(
    `Match | ${best.fuseResult.item.original.title}, Fuse ${best.fuseResult.score?.toFixed(3)}, Fuzz ${tokenScore}`,
  );

  return {
    item: best.fuseResult.item.original,
    fuseScore: best.fuseResult.score ?? 1,
    tokenScore,
  };
}

/**
 * Loop through all search terms and find the best fit
 */
export function matchTitle<T extends Search>(
  results: T[],
  title: string,
  year?: number,
  season?: number,
): T[] {
  return [bestMatch(results, title, year, season).item];
}

/**
 * Every result that passes the same Fuse and token-score gates as bestMatch
 * for the title (and its search-term variants), preserving upstream order.
 */
export function matchTitles<T extends Search>(
  results: T[],
  title: string,
  year?: number,
  season?: number,
): T[] {
  if (results.length === 0) return [];
  const fuse = createTitleFuse(results);
  const indexByOriginal = new Map<T, number>();
  results.forEach((item, index) => indexByOriginal.set(item, index));
  const matched = new Set<number>();
  for (const query of createSearchList(title, season, year)) {
    const normalizedQuery = normalize(query);
    for (const candidate of fuse.search(normalizedQuery)) {
      const normalizedTitle = candidate.item.normalizedTitle;
      const tokenScore = token_sort_ratio(normalizedQuery, normalizedTitle);
      if (tokenScore <= ENV.MIN_MATCHING_SCORE) continue;
      const index = indexByOriginal.get(candidate.item.original);
      if (index !== undefined) matched.add(index);
    }
  }
  return results.filter((_, index) => matched.has(index));
}

/**
 * Search once per title alias and match each query against its own rows.
 * Alias misses (FuseError/MatchingError) continue to the next alias; any
 * other failure propagates so mirror failover and rate limits still see it.
 */
export async function findTitleMatch<T extends Search>(
  titles: string[],
  search: (title: string) => Promise<T[]>,
  year?: number,
  season?: number,
): Promise<T | null> {
  for (const title of titles) {
    try {
      const results = await search(title);
      if (results.length === 0) continue;
      return matchTitle(results, title, year, season)[0] ?? null;
    } catch (error) {
      if (!(error instanceof FuseError) && !(error instanceof MatchingError)) {
        throw error;
      }
    }
  }
  return null;
}

function createSearchList(rawTitle: string, season?: number, year?: number) {
  const extractedTitle = extractTitle(rawTitle);
  const title = extractedTitle.title;
  const searchTitles = [title];
  if (season) {
    searchTitles.push(
      ...[
        `${title} ${season}`,
        `${title} Season ${season}`,
        `${title} ${season} Season`,
      ],
    );
  }
  if (year) {
    searchTitles.push(`${title} ${year}`);
  }
  if (season && year) {
    searchTitles.push(
      ...[`${title} ${season} ${year}`, `${title} Season ${season} ${year}`],
    );
  }
  return searchTitles;
}
