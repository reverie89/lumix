import { afterEach, describe, expect, it, vi } from "vitest";
import { createSeenOriginRegistry } from "./seen-origin.js";

describe("seen origin registry factory", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("expires entries after the configured TTL", () => {
    vi.useFakeTimers();
    const registry = createSeenOriginRegistry(1000);
    expect(registry.isSeen("https://origin.test")).toBe(false);
    registry.remember("https://origin.test");
    expect(registry.isSeen("https://origin.test")).toBe(true);
    vi.advanceTimersByTime(1001);
    expect(registry.isSeen("https://origin.test")).toBe(false);
  });

  it("keeps separate instances isolated", () => {
    const first = createSeenOriginRegistry();
    const second = createSeenOriginRegistry();
    first.remember("https://only-first.test");
    expect(first.isSeen("https://only-first.test")).toBe(true);
    expect(second.isSeen("https://only-first.test")).toBe(false);
  });
});
