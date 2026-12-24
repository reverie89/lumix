import { describe, expect, it } from "vitest";
import {
  formatStreamFilename,
  formatStreamTitle,
  isSourceUrl,
  kubbHostKey,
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

describe("isSourceUrl", () => {
  it("accepts any http(s) URL regardless of hostname", () => {
    expect(isSourceUrl("https://kisskh.test")).toBe(true);
    expect(isSourceUrl("https://kisskh.test/path")).toBe(true);
    expect(isSourceUrl("http://mirror.example")).toBe(true);
    expect(isSourceUrl("https://api.ole.test")).toBe(true);
    // Hostnames never matter: a source is whatever the operator supplies
    expect(isSourceUrl("https://kisskh.example.evil.com")).toBe(true);
  });

  it("rejects non-http protocols and garbage", () => {
    expect(isSourceUrl("ftp://kisskh.test")).toBe(false);
    expect(isSourceUrl("kisskh.test")).toBe(false);
    expect(isSourceUrl("not a url")).toBe(false);
  });
});

describe("source keys", () => {
  it("normalizes hostnames and kubb families", () => {
    expect(sourceHostKey("https://www.Source-A.example/path")).toBe(
      "source-a.example",
    );
    expect(kubbHostKey("https://m10.mirror-a.example")).toBe("mirror-a.example");
    expect(kubbHostKey("https://rankv21.mirror-a.example")).toBe(
      "mirror-a.example",
    );
    expect(sourceHostKey("not a url")).toBeNull();
  });
});
