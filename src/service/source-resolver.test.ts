import { describe, expect, it } from "vitest";
import { Provider } from "../utils/config.js";
import {
  getSourcesStatus,
  loadSourcesFileAt,
  maccmsAdBlockEnabled,
  parseSourcesText,
  parseSourcesYaml,
  providerSources,
  providerSourceUrls,
  providersWithoutSources,
  resolveSources,
} from "./source-resolver.js";

describe("sources.yaml validation", () => {
  it("parses mirror providers with optional provider labels", () => {
    const parsed = parseSourcesYaml(`
      providers:
        kisskh:
          label: Main
          mirrors:
            - https://source-a.example
        ole:
          mirrors: []
    `);
    const sources = resolveSources(parsed);
    expect(sources[Provider.KISSKH]).toEqual([
      { url: "https://source-a.example", key: "source-a.example", label: "Main" },
    ]);
    expect(sources[Provider.OLE]).toEqual([]);
    expect(sources[Provider.KUBB]).toEqual([]);
  });

  it("treats empty YAML as no configured providers", () => {
    expect(parseSourcesYaml("")).toEqual({ providers: {} });
  });

  it("rejects unknown providers and wrong source shapes", () => {
    expect(() =>
      parseSourcesYaml("providers:\n  unknown:\n    mirrors: []"),
    ).toThrow();
    expect(() =>
      parseSourcesYaml(
        "providers:\n  kisskh:\n    sources:\n      - url: https://source-a.example",
      ),
    ).toThrow();
    expect(() =>
      parseSourcesYaml(
        "providers:\n  maccms:\n    mirrors:\n      - https://source-a.example",
      ),
    ).toThrow();
    expect(() =>
      parseSourcesYaml("providers:\n  kisskh:\n    mirrors: https://source-a.example"),
    ).toThrow();
  });
});

describe("deployment source resolution", () => {
  it("normalizes and deduplicates per provider while keeping first occurrence and private label", () => {
    const sources = resolveSources(
      parseSourcesYaml(`
        providers:
          kisskh:
            label: Secret
            mirrors:
              - https://Source-A.example:443/
              - https://source-a.example/
              - ftp://source-b.example
              - https://source-b.example/path
              - https://source-b.example/other
          kubb:
            label: K
            mirrors:
              - https://mirror-a.example
              - https://m10.mirror-a.example/
          ole:
            label: O
            mirrors:
              - http://source-a.example
              - https://source-a.example
      `),
    );
    expect(sources[Provider.KISSKH]).toEqual([
      {
        url: "https://Source-A.example:443/",
        key: "source-a.example",
        label: "Secret",
      },
      {
        url: "https://source-b.example/path",
        key: "source-b.example",
        label: "Secret",
      },
    ]);
    expect(sources[Provider.KUBB]).toEqual([
      {
        url: "https://mirror-a.example",
        key: "mirror-a.example",
        label: "K",
      },
    ]);
    expect(sources[Provider.OLE]).toEqual([
      { url: "http://source-a.example", key: "source-a.example", label: "O" },
    ]);
  });

  it("resolves cinemaos mirror sets like the other mirror providers", () => {
    const sources = resolveSources(
      parseSourcesYaml(`
        providers:
          cinemaos:
            label: CinemaOS
            mirrors:
              - https://source-a.example/
              - https://www.source-a.example
      `),
    );
    expect(sources[Provider.CINEMAOS]).toEqual([
      {
        url: "https://source-a.example/",
        key: "source-a.example",
        label: "CinemaOS",
      },
    ]);
  });

  it("loads the configured test fixture and exposes URLs without labels", () => {
    expect(providerSourceUrls(Provider.CINEMAOS)).toEqual([
      "https://mirror-a.test",
    ]);
    expect(providerSourceUrls(Provider.KISSKH)).toEqual([
      "https://mirror-a.test",
      "https://mirror-b.test",
    ]);
    expect(providerSources(Provider.OLE)).toEqual([
      { url: "https://mirror-a.test", key: "mirror-a.test", label: "A" },
      { url: "https://mirror-b.test", key: "mirror-b.test", label: "A" },
    ]);
  });
});

describe("MacCMS sources", () => {
  it("reads the ad_block toggle with default on and strict boolean validation", () => {
    const off = parseSourcesYaml(`
      providers:
        maccms:
          ad_block: false
          sources:
            - url: https://source-a.example/api.php/provide/vod/
    `);
    expect(maccmsAdBlockEnabled(off)).toBe(false);
    const on = parseSourcesYaml(`
      providers:
        maccms:
          ad_block: true
          sources: []
    `);
    expect(maccmsAdBlockEnabled(on)).toBe(true);
    const omitted = parseSourcesYaml(`
      providers:
        maccms:
          sources: []
    `);
    expect(maccmsAdBlockEnabled(omitted)).toBe(true);
    expect(maccmsAdBlockEnabled()).toBe(true);
    expect(() =>
      parseSourcesYaml(`
        providers:
          maccms:
            ad_block: "false"
            sources: []
      `),
    ).toThrow();
  });

  it("resolves ordered labelled bases with normalized base keys", () => {
    const sources = resolveSources(
      parseSourcesYaml(`
        providers:
          maccms:
            sources:
              - label: A
                url: https://source-a.example/api.php/provide/vod/
              - label: B
                url: https://SOURCE-A.example/api.php/provide/vod/
              - label: C
                url: https://source-a.example/api.php/provide/vod/?lang=zh
      `),
    );
    expect(sources[Provider.MACCMS]).toEqual([
      {
        url: "https://source-a.example/api.php/provide/vod/",
        key: "source-a.example/api.php/provide/vod",
        label: "A",
      },
      {
        url: "https://source-a.example/api.php/provide/vod/?lang=zh",
        key: "source-a.example/api.php/provide/vod?lang=zh",
        label: "C",
      },
    ]);
  });
});

describe("source status", () => {
  it("reports sanitized statuses for missing, unreadable and invalid files", () => {
    expect(loadSourcesFileAt("/definitely/missing/sources.yaml").status).toEqual(
      { state: "missing" },
    );
    expect(loadSourcesFileAt(process.cwd()).status).toEqual({
      state: "unreadable",
    });

    const invalidYaml = parseSourcesText("providers:\n  kisskh: [");
    expect(invalidYaml.status.state).toBe("invalid_yaml");
    if (invalidYaml.status.state === "invalid_yaml") {
      expect(invalidYaml.status.line).toBeGreaterThanOrEqual(1);
      expect(invalidYaml.status.column).toBeGreaterThanOrEqual(1);
    }
    expect(JSON.stringify(invalidYaml.status)).not.toContain("kisskh");

    const invalidSchema = parseSourcesText(
      "providers:\n  kisskh:\n    label: Secret\n    mirrors: https://source-a.example",
    );
    expect(invalidSchema.status.state).toBe("invalid_schema");
    const serialized = JSON.stringify(invalidSchema.status);
    expect(serialized).toContain("providers.kisskh.mirrors");
    expect(serialized).not.toContain("Secret");
    expect(serialized).not.toContain("source-a.example");

    const invalidToggle = parseSourcesText(
      "providers:\n  maccms:\n    ad_block: maybe\n    sources: []",
    );
    expect(invalidToggle.status.state).toBe("invalid_schema");
    expect(JSON.stringify(invalidToggle.status)).toContain(
      "providers.maccms.ad_block",
    );
  });

  it("tracks providers left without usable sources", () => {
    const sources = resolveSources(
      parseSourcesYaml(`
        providers:
          kisskh:
            mirrors:
              - https://source-a.example
          ole:
            mirrors:
              - ftp://invalid.example
      `),
    );
    expect(providersWithoutSources(sources)).toEqual([
      Provider.OLE,
      Provider.KUBB,
      Provider.CINEMAOS,
      Provider.MACCMS,
    ]);
  });

  it("exposes the loaded test fixture status without source values", () => {
    const status = getSourcesStatus();
    expect(status.file).toEqual({ state: "ok" });
    expect(status.providersWithoutSources).toEqual([]);
    expect(JSON.stringify(status)).not.toContain("mirror-a.test");
  });
});
