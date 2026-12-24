import { describe, expect, it } from "vitest";
import {
  cinemaosAnyLabelAllowed,
  cinemaosLabelAllowed,
  cinemaosLanguageFilter,
  cinemaosQualityFilter,
  cinemaosQualityRank,
  cinemaosStreamFilterSignature,
  formatCinemaosStreamLabel,
  normalizeObservedStreamLabels,
  normalizeStreamFilterValues,
  parseCinemaosStreamLabel,
} from "./cinemaos-filters.js";

const settings = (overrides: Record<string, unknown> = {}) =>
  ({
    order: ["service", "network"],
    service: [],
    network: [],
    ...overrides,
  }) as any;

describe("CinemaOS stream label parsing", () => {
  it("round-trips formatted labels and handles single-part labels", () => {
    const label = formatCinemaosStreamLabel("English", "1080p");
    expect(label).toBe("English · 1080p");
    expect(parseCinemaosStreamLabel(label)).toEqual({
      language: "English",
      quality: "1080p",
    });
    expect(parseCinemaosStreamLabel("Hindi")).toEqual({
      language: "Hindi",
      quality: "",
    });
    expect(parseCinemaosStreamLabel("2160p")).toEqual({
      language: "",
      quality: "2160p",
    });
    expect(parseCinemaosStreamLabel(null)).toEqual({
      language: "",
      quality: "",
    });
  });

  it("parses known quality labels numerically", () => {
    expect(cinemaosQualityRank("1080p")).toBe(1080);
    expect(cinemaosQualityRank("4K")).toBe(2160);
    expect(cinemaosQualityRank("720p")).toBe(720);
    expect(cinemaosQualityRank("HD")).toBe(720);
    expect(cinemaosQualityRank("unknown")).toBeNull();
  });

  it("normalizes filter values without a fixed allowlist", () => {
    expect(
      normalizeStreamFilterValues([
        " English ",
        "english",
        "हिन्दी",
        "",
        "x".repeat(100),
      ]),
    ).toEqual(["English", "हिन्दी"]);
  });
});

describe("CinemaOS stream filtering", () => {
  it("defaults to Original and English and 1080p and above", () => {
    expect(cinemaosLanguageFilter(settings())).toEqual(["Original", "English"]);
    expect(cinemaosQualityFilter(settings())).toEqual({
      mode: "default",
      values: [],
    });
    expect(cinemaosLabelAllowed(settings(), "Original · 1080p")).toBe(true);
    expect(cinemaosLabelAllowed(settings(), "English · 1080p")).toBe(true);
    expect(cinemaosLabelAllowed(settings(), "English · 4K")).toBe(true);
    expect(cinemaosLabelAllowed(settings(), "English · 720p")).toBe(false);
    expect(cinemaosLabelAllowed(settings(), "English · Unknown")).toBe(true);
    expect(cinemaosLabelAllowed(settings(), "Hindi · 1080p")).toBe(false);
    expect(cinemaosLabelAllowed(settings(), "1080p")).toBe(false);
  });

  it("multi-selects languages and qualities with OR inside and AND across", () => {
    const multi = settings({
      streamLanguages: ["English", "Hindi", "Bengali"],
      streamQualities: ["1080p"],
    });
    expect(cinemaosLabelAllowed(multi, "English · 1080p")).toBe(true);
    expect(cinemaosLabelAllowed(multi, "Hindi · 1080p")).toBe(true);
    expect(cinemaosLabelAllowed(multi, "Tamil · 1080p")).toBe(false);
    expect(cinemaosLabelAllowed(multi, "English · 720p")).toBe(false);
  });

  it("treats explicit empty selections as all options", () => {
    const all = settings({ streamLanguages: [], streamQualities: [] });
    expect(cinemaosLanguageFilter(all)).toBeNull();
    expect(cinemaosQualityFilter(all)).toEqual({ mode: "all", values: [] });
    expect(cinemaosLabelAllowed(all, "Tamil · 480p")).toBe(true);
    expect(cinemaosLabelAllowed(all, "Unknown")).toBe(true);
  });

  it("sanitizes per-title labels and checks any-label availability", () => {
    expect(
      normalizeObservedStreamLabels([
        " English · 1080p ",
        "english · 1080p",
        "",
        "",
      ]),
    ).toEqual(["English · 1080p", ""]);
    expect(
      cinemaosAnyLabelAllowed(undefined, ["Hindi · 1080p", "English · 720p"]),
    ).toBe(false);
    expect(
      cinemaosAnyLabelAllowed(
        settings({ streamLanguages: ["Hindi"], streamQualities: ["1080p"] }),
        ["Hindi · 1080p", "English · 720p"],
      ),
    ).toBe(true);
    expect(
      cinemaosAnyLabelAllowed(
        settings({ streamLanguages: [], streamQualities: [] }),
        [""],
      ),
    ).toBe(true);
  });

  it("keeps default and explicit quality selections in separate cache keys", () => {
    const defaultKey = cinemaosStreamFilterSignature(settings());
    const explicitKey = cinemaosStreamFilterSignature(
      settings({ streamQualities: ["2160p", "1080p"] }),
    );
    const allKey = cinemaosStreamFilterSignature(
      settings({ streamQualities: [] }),
    );
    expect(defaultKey).not.toBe(explicitKey);
    expect(defaultKey).not.toBe(allKey);
    expect(explicitKey).toBe(
      cinemaosStreamFilterSignature(
        settings({ streamQualities: ["1080p", "2160p"] }),
      ),
    );
    expect(cinemaosStreamFilterSignature(settings())).toBe(
      cinemaosStreamFilterSignature(
        settings({ streamLanguages: ["English", "Original"] }),
      ),
    );
    expect(cinemaosStreamFilterSignature(settings())).not.toBe(
      cinemaosStreamFilterSignature(
        settings({ streamLanguages: ["English"] }),
      ),
    );
  });
});
