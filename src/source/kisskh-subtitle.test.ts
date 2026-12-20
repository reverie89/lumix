import * as crypto from "crypto";
import { describe, expect, it } from "vitest";
import { decryptSubtitle, srtToVtt } from "./kisskh-subtitle.js";

const KEYS = [
  { key: "8056483646328763", iv: "6852612370185273" },
  { key: "AmSmZVcH93UQUezi", iv: "ReBKWW8cqdjPEnF6" },
  { key: "sWODXX04QRTkHdlZ", iv: "8pwhapJeC4hrS9hO" },
];

function encryptLine(text: string, { key, iv }: (typeof KEYS)[number]) {
  const cipher = crypto.createCipheriv(
    "aes-128-cbc",
    Buffer.from(key),
    Buffer.from(iv),
  );
  return Buffer.concat([cipher.update(text, "utf8"), cipher.final()]).toString(
    "base64",
  );
}

function encryptedSrt(text: string, keySpec: (typeof KEYS)[number]) {
  return [
    "1",
    "00:00:17,220 --> 00:00:20,100",
    encryptLine(text, keySpec),
    "",
  ].join("\r\n");
}

const srt = [
  "1",
  "00:01:30,340 --> 00:01:33,578",
  "=Against The Current=",
  "",
  "2",
  "00:01:33,579 --> 00:01:35,000",
  "(Adapted from a novel)",
].join("\n");

describe("srtToVtt", () => {
  it("prepends the WEBVTT header and rewrites comma timestamps to dots", () => {
    const vtt = srtToVtt(srt);
    expect(vtt.startsWith("WEBVTT\n\n")).toBe(true);
    expect(vtt).toContain("00:01:30.340 --> 00:01:33.578");
    expect(vtt).toContain("00:01:33.579 --> 00:01:35.000");
    expect(vtt).not.toContain(",340");
    expect(vtt).not.toContain(",578");
  });

  it("normalizes CRLF line endings and strips a UTF-8 BOM", () => {
    const crlf = `\uFEFF${srt.replace(/\n/g, "\r\n")}`;
    const vtt = srtToVtt(crlf);
    expect(vtt.startsWith("WEBVTT\n\n")).toBe(true);
    expect(vtt).not.toContain("\r");
    expect(vtt).not.toContain("\uFEFF");
  });

  it("rewrites only timestamps — text commas stay intact", () => {
    const vtt = srtToVtt(
      "1\n00:00:01,000 --> 00:00:02,000\nHello, world, again\n",
    );
    expect(vtt).toContain("Hello, world, again");
  });

  it("passes already-VTT text through with newline normalization only", () => {
    const vtt = "WEBVTT\r\n\r\n00:00:01.000 --> 00:00:02.000\nHi";
    expect(srtToVtt(vtt)).toBe("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi");
  });

  it("keeps non-ASCII cue text intact", () => {
    const vtt = srtToVtt("1\n00:00:01,000 --> 00:00:02,000\n=عكر التيار= ♪\n");
    expect(vtt).toContain("=عكر التيار= ♪");
  });
});

describe("decryptSubtitle", () => {
  it.each(KEYS)("decrypts payloads encrypted with %#", (keySpec) => {
    const encrypted = encryptedSrt("Hello from the other side", keySpec);
    const decrypted = decryptSubtitle(encrypted);
    expect(decrypted).toContain("Hello from the other side");
    expect(decrypted).not.toContain(encryptLine("Hello from the other side", keySpec));
    expect(srtToVtt(decrypted)).toContain("00:00:17.220 --> 00:00:20.100");
  });

  it("decrypts the episode 40 .srt.txt2 sample", () => {
    // One cue from The Melody of Love Ep40 (Kisskh suffix .srt.txt2)
    const payload = [
      "1",
      "00:00:17,220 --> 00:00:20,100",
      "yzU5LAusDriBOwW8B1BknfZGcZ5rJGdXNuCTUeA40zGvfUdv+/ZweL9l7EgU0Nnn",
      "",
    ].join("\r\n");
    expect(decryptSubtitle(payload)).toContain("♪A kiss till the end of time♪");
  });

  it("leaves plain SRT untouched, including base64-looking cue text", () => {
    const base64Looking = Buffer.from("plain subtitle!!").toString("base64");
    const plain = [
      "1",
      "00:00:01,000 --> 00:00:02,000",
      base64Looking,
      "",
    ].join("\n");
    expect(decryptSubtitle(plain)).toBe(plain);
  });

  it("leaves payloads with an unknown key untouched", () => {
    const unknownKey = {
      key: "0123456789abcdef",
      iv: "fedcba9876543210",
    };
    const payload = encryptedSrt("Cannot decrypt me", unknownKey);
    expect(decryptSubtitle(payload)).toBe(payload);
  });

  it("leaves already-WebVTT payloads untouched", () => {
    const vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi";
    expect(decryptSubtitle(vtt)).toBe(vtt);
  });
});
