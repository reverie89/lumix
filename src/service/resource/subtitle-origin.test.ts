import { afterEach, describe, expect, it, vi } from "vitest";
import { TTL_MS } from "../../utils/cache.js";
import {
  isSeenSubtitleOrigin,
  rememberSubtitleOrigin,
} from "./subtitle-origin.js";

describe("subtitle origin registry", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("admits remembered origins and expires them after the stream TTL", () => {
    vi.useFakeTimers();
    const origin = "https://sub-expiry.test";
    expect(isSeenSubtitleOrigin(origin)).toBe(false);
    rememberSubtitleOrigin(origin);
    expect(isSeenSubtitleOrigin(origin)).toBe(true);
    vi.advanceTimersByTime(TTL_MS.stream + 1);
    expect(isSeenSubtitleOrigin(origin)).toBe(false);
  });
});
