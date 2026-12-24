import { describe, expect, it, vi } from "vitest";
import { BackgroundProbeQueue } from "./probe-queue.js";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("BackgroundProbeQueue", () => {
  it("deduplicates queued work and runs tasks sequentially", async () => {
    const queue = new BackgroundProbeQueue(0);
    const order: string[] = [];
    let active = 0;
    let maxActive = 0;
    const task = (name: string) => async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      order.push(`${name}:start`);
      await tick();
      order.push(`${name}:end`);
      active -= 1;
    };
    queue.enqueue("a", task("a"));
    queue.enqueue("a", task("a-duplicate"));
    queue.enqueue("b", task("b"));
    await queue.idle();
    expect(maxActive).toBe(1);
    expect(order).toEqual(["a:start", "a:end", "b:start", "b:end"]);
  });

  it("lets failed work retry on a later enqueue", async () => {
    const queue = new BackgroundProbeQueue(0);
    let attempts = 0;
    const failing = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("temporary");
    };
    queue.enqueue("retry-me", failing);
    await queue.idle();
    expect(attempts).toBe(1);
    queue.enqueue("retry-me", failing);
    await queue.idle();
    expect(attempts).toBe(2);
  });

  it("allows completed work to be enqueued again after expiry", async () => {
    const queue = new BackgroundProbeQueue(0);
    let runs = 0;
    const task = async () => {
      runs += 1;
    };
    queue.enqueue("reprobe-me", task);
    await queue.idle();
    expect(runs).toBe(1);
    queue.enqueue("reprobe-me", task);
    await queue.idle();
    expect(runs).toBe(2);
  });

  it("logs queue summaries every ten tasks and once on drain", async () => {
    const queue = new BackgroundProbeQueue(0);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      for (let i = 0; i < 25; i += 1) {
        queue.enqueue(`task-${i}`, async () => {});
      }
      await queue.idle();
      const summaries = logSpy.mock.calls
        .map(([line]) => String(line))
        .filter((line) => line.includes("Probe queue |"));
      expect(summaries).toEqual([
        expect.stringContaining("Probe queue | done=10 pending=15 failed=0"),
        expect.stringContaining("Probe queue | done=20 pending=5 failed=0"),
        expect.stringContaining("Probe queue | done=25 pending=0 failed=0"),
      ]);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("counts failed tasks in queue summaries", async () => {
    const queue = new BackgroundProbeQueue(0);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      queue.enqueue("bad", async () => {
        throw new Error("boom");
      });
      await queue.idle();
      const summaries = logSpy.mock.calls
        .map(([line]) => String(line))
        .filter((line) => line.includes("Probe queue |"));
      expect(summaries).toEqual([
        expect.stringContaining("Probe queue | done=1 pending=0 failed=1"),
      ]);
    } finally {
      logSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });
});
