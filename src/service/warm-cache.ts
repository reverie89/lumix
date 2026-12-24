import { WARM_PAGE_DELAY_MS } from "../utils/constant.js";

export interface WarmBoard {
  provider: string;
  path: string;
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Group boards by their catalog provider so each provider can warm
 * sequentially while different upstream providers run concurrently. */
export function groupWarmBoards(
  boards: readonly WarmBoard[],
): Map<string, WarmBoard[]> {
  const groups = new Map<string, WarmBoard[]>();
  for (const board of boards) {
    const list = groups.get(board.provider);
    if (list) {
      list.push(board);
    } else {
      groups.set(board.provider, [board]);
    }
  }
  return groups;
}

export interface WarmCacheOptions {
  delayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Warm every provider's boards concurrently; each provider stays sequential
 * with `delayMs` between its own requests and always warms both pages. */
export async function runWarmBoards(
  boards: readonly WarmBoard[],
  warmPath: (path: string) => Promise<void>,
  options: WarmCacheOptions = {},
): Promise<void> {
  const delayMs = options.delayMs ?? WARM_PAGE_DELAY_MS;
  const wait = options.sleep ?? sleep;
  await Promise.all(
    [...groupWarmBoards(boards).values()].map(async (providerBoards) => {
      let first = true;
      for (const board of providerBoards) {
        for (const skip of [0, 100]) {
          if (!first && delayMs > 0) await wait(delayMs);
          first = false;
          const url =
            skip === 0
              ? board.path
              : board.path.replace(/\.json$/, `/skip=${skip}.json`);
          await warmPath(url);
        }
      }
    }),
  );
}
