import { describe, expect, it } from "vitest";
import {
  formatStreamFilename,
  formatStreamPresentation,
  formatStreamTitle,
  isSourceUrl,
  kubbHostKey,
  sourceBaseKey,
  sourceHostKey,
} from "./format.js";

describe("formatStreamTitle", () => {
  it("shows only the episode tag for series", () => {
    expect(formatStreamTitle("Lovely Runner", 2024, 1, 5)).toBe("S01E05");
  });

  it("pads season and episode numbers", () => {
    expect(formatStreamTitle("Lovely Runner", 2024, 2, 11)).toBe("S02E11");
  });

  it("keeps title // year for movies", () => {
    expect(formatStreamTitle("Exhuma", 2024)).toBe("Exhuma // 2024");
  });

  it("drops the year when it is already in the title", () => {
    expect(formatStreamTitle("Exhuma 2024", 2024)).toBe("Exhuma 2024");
  });

  it("returns the title when the year is unknown", () => {
    expect(formatStreamTitle("Exhuma")).toBe("Exhuma");
  });
});

describe("formatStreamFilename", () => {
  it("keeps title and episode for series", () => {
    expect(formatStreamFilename("Lovely Runner", 2024, 1, 5)).toBe(
      "Lovely Runner S01E05",
    );
  });

  it("keeps title and year for movies", () => {
    expect(formatStreamFilename("Exhuma", 2024)).toBe("Exhuma 2024");
  });

  it("keeps the bare title when the year is unknown", () => {
    expect(formatStreamFilename("Exhuma")).toBe("Exhuma");
  });
});

describe("formatStreamPresentation", () => {
  it("keeps unlabelled output unchanged", () => {
    expect(
      formatStreamPresentation({
        provider: "kisskh",
        displayName: "L/kisskh",
        title: "Lovely Runner",
        year: 2024,
        season: 1,
        episode: 5,
      }),
    ).toEqual({
      name: "L/kisskh",
      description: "S01E05",
      filename: "Lovely Runner S01E05-kisskh",
      bingeGroup: "L/kisskh",
    });
  });

  it("shows source and variant labels and gives each variant its own group", () => {
    expect(
      formatStreamPresentation({
        provider: "maccms",
        displayName: "L/MacCMS",
        title: "巨塔之后",
        year: 2025,
        season: 1,
        episode: 1,
        source: "A",
        label: "国语",
      }),
    ).toEqual({
      name: "A",
      description: "S01E01 · 国语",
      filename: "巨塔之后 S01E01-maccms-A-国语",
      bingeGroup: "L/MacCMS:A:国语",
    });
  });
});

describe("source keys", () => {
  it("normalizes hostnames, Kubb families and MacCMS bases", () => {
    expect(sourceHostKey("https://www.Sub.Example/api")).toBe("sub.example");
    expect(kubbHostKey("https://rankv21.Family-A.test/")).toBe("family-a.test");
    expect(kubbHostKey("https://m10.family-a.test")).toBe("family-a.test");
    expect(
      sourceBaseKey("https://www.source-a.example/api.php/provide/vod/"),
    ).toBe("source-a.example/api.php/provide/vod");
  });
});

describe("isSourceUrl", () => {
  it("accepts any http(s) URL regardless of hostname", () => {
    expect(isSourceUrl("https://mirror-a.test")).toBe(true);
    expect(isSourceUrl("https://mirror-a.test/path")).toBe(true);
    expect(isSourceUrl("http://mirror.example")).toBe(true);
    expect(isSourceUrl("https://api.mirror-a.test")).toBe(true);
    // Hostnames never matter: a source is whatever the deployment configures
    expect(isSourceUrl("https://mirror-a.example.evil.com")).toBe(true);
  });

  it("rejects non-http protocols and garbage", () => {
    expect(isSourceUrl("ftp://mirror-a.test")).toBe(false);
    expect(isSourceUrl("mirror-a.test")).toBe(false);
    expect(isSourceUrl("not a url")).toBe(false);
  });
});
