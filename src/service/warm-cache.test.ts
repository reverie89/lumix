import { describe, expect, it } from "vitest";
import { groupWarmBoards, runWarmBoards } from "./warm-cache.js";

describe("groupWarmBoards", () => {
  it("groups by provider while preserving board order", () => {
    const groups = groupWarmBoards([
      { provider: "ole", path: "/ole/1" },
      { provider: "kisskh", path: "/kisskh/1" },
      { provider: "ole", path: "/ole/2" },
      { provider: "cinemaos", path: "/cinemaos/1" },
      { provider: "kisskh", path: "/kisskh/2" },
    ]);
    expect([...groups.keys()]).toEqual(["ole", "kisskh", "cinemaos"]);
    expect(groups.get("ole")?.map((board) => board.path)).toEqual([
      "/ole/1",
      "/ole/2",
    ]);
    expect(groups.get("kisskh")?.map((board) => board.path)).toEqual([
      "/kisskh/1",
      "/kisskh/2",
    ]);
  });
});

describe("runWarmBoards", () => {
  it("runs different providers concurrently", async () => {
    let releaseB!: () => void;
    const bStarted = new Promise<void>((resolve) => {
      releaseB = resolve;
    });
    const calls: string[] = [];
    await runWarmBoards(
      [
        { provider: "a", path: "/catalog/movie/a.Show.json" },
        { provider: "b", path: "/catalog/movie/b.Show.json" },
      ],
      async (path) => {
        calls.push(path);
        if (path.includes("a.Show") && !path.includes("skip=100")) {
          await bStarted;
        }
        if (path.includes("b.Show") && !path.includes("skip=100")) {
          releaseB();
        }
      },
      { delayMs: 0 },
    );
    expect(calls).toHaveLength(4);
    expect(calls).toContain("/catalog/movie/a.Show/skip=100.json");
    expect(calls).toContain("/catalog/movie/b.Show/skip=100.json");
  });

  it("paces each provider independently and stays sequential within one", async () => {
    const calls: string[] = [];
    const sleeps: number[] = [];
    const order: string[] = [];
    await runWarmBoards(
      [
        { provider: "a", path: "/a/1.json" },
        { provider: "a", path: "/a/2.json" },
        { provider: "b", path: "/b/1.json" },
      ],
      async (path) => {
        order.push(`start:${path}`);
        calls.push(path);
        await Promise.resolve();
        order.push(`end:${path}`);
      },
      {
        delayMs: 123,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      },
    );
    // 3 boards × 2 pages = 6 requests; one initial request per provider
    // (2) is unpaced, so 4 delays total.
    expect(calls).toHaveLength(6);
    expect(sleeps).toEqual([123, 123, 123, 123]);
    for (const prefix of ["/a/1", "/a/2", "/b/1"]) {
      const start = order.indexOf(`start:${prefix}.json`);
      const end = order.indexOf(`end:${prefix}.json`);
      const next = order.indexOf(`start:${prefix}/skip=100.json`);
      expect(start).toBeGreaterThanOrEqual(0);
      expect(end).toBeGreaterThan(start);
      expect(next).toBeGreaterThan(end);
    }
  });
});
