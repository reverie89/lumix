import { describe, expect, it } from "vitest";
import {
  iso639FromLanguageName,
  languageNameFromIso639,
} from "./language.js";

describe("language lookup", () => {
  it("maps upstream language names and short codes to ISO 639-3", () => {
    expect(iso639FromLanguageName("English")).toBe("eng");
    expect(iso639FromLanguageName("Filipino")).toBe("tgl");
    expect(iso639FromLanguageName("HA")).toBe("hau");
    expect(iso639FromLanguageName("SW")).toBe("swa");
    expect(iso639FromLanguageName("Klingon")).toBe("");
    expect(languageNameFromIso639("hau")).toBe("Hausa");
    expect(languageNameFromIso639("swa")).toBe("Swahili");
  });
});
