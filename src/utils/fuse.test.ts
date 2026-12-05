import { describe, expect, it } from "vitest";
import { FuseError } from "./error.js";
import { normalize } from "./format.js";
import { bestMatch, matchTitle } from "./fuse.js";

const candidates = [
  { title: "The Glory" },
  { title: "Take Charge of My Heart" },
];

// The lookalike rows a Chinese-language provider search returns for a title
// it does not carry (observed live: a fuzzy keyword list, no exact row)
const lookalikes = [
  { title: "幻想巨塔" },
  { title: "白色巨塔" },
  { title: "The Underwear" },
];

describe("bestMatch", () => {
  it("returns the winning item with the scores behind it", () => {
    const match = bestMatch(candidates, "The Glory");
    expect(match.item.title).toBe("The Glory");
    // Fuse score is a distance: a normalized exact match lands near 0
    expect(match.fuseScore).toBeLessThanOrEqual(0.2);
    expect(match.tokenScore).toBeGreaterThan(75);
  });

  it("matchTitle picks the same item bestMatch scores", () => {
    expect(matchTitle(candidates, "Take Charge of My Heart")[0]).toEqual(
      bestMatch(candidates, "Take Charge of My Heart").item,
    );
  });

  it("throws FuseError when nothing is close", () => {
    expect(() =>
      bestMatch(candidates, "Completely Unrelated Words Here"),
    ).toThrow(FuseError);
  });

  it("normalizes CJK titles instead of erasing them", () => {
    // Normalization once stripped every non-latin character, so a pure
    // Chinese title normalized to "" and matched anything
    expect(normalize("巨塔之后")).toBe("巨塔之后");
    expect(normalize("어떤 드라마 시즌 2")).toBe("어떤 드라마 시즌 2");
  });

  it("matches an exact CJK title among lookalikes", () => {
    expect(
      bestMatch([...lookalikes, { title: "巨塔之后" }], "巨塔之后").item.title,
    ).toBe("巨塔之后");
  });

  it("rejects lookalike rows that merely share keywords", () => {
    // An unrelated CJK row (2 shared of 4 chars) and a cross-language row
    // never survive the gates — no stream, not a wrong show. The fuse
    // threshold filters these outright; MatchingError backs it up for rows
    // fuse deems close but the token score rejects.
    expect(() => bestMatch(lookalikes, "巨塔之后")).toThrow(FuseError);
    expect(() => bestMatch(lookalikes, "The Queen of Castle")).toThrow(
      FuseError,
    );
  });
});
