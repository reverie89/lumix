import { AxiosRequestConfig } from "axios";
import { Buffer } from "buffer";
import * as crypto from "crypto";
import { axiosGet } from "../utils/axios.js";
import { cache } from "../utils/cache.js";
import { ENV } from "../utils/env.js";
import { Logger } from "../utils/logger.js";
import { getProxyUrl } from "../utils/proxy/proxy.js";

const logger = new Logger("SUB");

interface DecryptionKey {
  key: Buffer;
  iv: Buffer;
}

// kisskh rotates the suffix on its encrypted subtitle files, so keys are
// matched against the payload content rather than the URL extension.
const DECRYPT_KEYS: DecryptionKey[] = [
  {
    key: Buffer.from("8056483646328763"),
    iv: Buffer.from("6852612370185273"),
  },
  {
    key: Buffer.from("AmSmZVcH93UQUezi"),
    iv: Buffer.from("ReBKWW8cqdjPEnF6"),
  },
  {
    key: Buffer.from("sWODXX04QRTkHdlZ"),
    iv: Buffer.from("8pwhapJeC4hrS9hO"),
  },
];

const BASE64_LINE = /^[A-Za-z0-9+/]+={0,2}$/;
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/;

/**
 * Encrypted cue lines are AES-128-CBC ciphertext in base64: a strict
 * base64 string decoding to at least one full 16-byte block. Plain subtitle
 * text rarely matches, and never across a whole file.
 */
function isEncryptedLine(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length < 24 || trimmed.length % 4 !== 0) return false;
  if (!BASE64_LINE.test(trimmed)) return false;
  const bytes = Buffer.from(trimmed, "base64");
  return bytes.length >= 16 && bytes.length % 16 === 0;
}

function decryptLine(line: string, { key, iv }: DecryptionKey): string | null {
  try {
    const decipher = crypto.createDecipheriv("aes-128-cbc", key, iv);
    let decrypted = decipher.update(line.trim(), "base64", "utf8");
    decrypted += decipher.final("utf8");
    if (decrypted.includes("\uFFFD") || CONTROL_CHARS.test(decrypted)) {
      return null;
    }
    return decrypted;
  } catch {
    return null;
  }
}

/**
 * Decrypt a kisskh subtitle payload when its cue lines are encrypted. The
 * key is chosen by trying every known key against all encrypted lines; a
 * wrong key fails padding or yields invalid text. Unencrypted payloads are
 * returned untouched.
 */
export function decryptSubtitle(data: string): string {
  const normalizedData = data
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r")
    .replace(/^"|"$/g, "");
  const lines = normalizedData.split(/\r?\n/);
  const encryptedLines = lines.filter(isEncryptedLine);
  if (encryptedLines.length === 0) {
    return data;
  }

  const matchedKey = DECRYPT_KEYS.find((candidate) =>
    encryptedLines.every((line) => decryptLine(line, candidate) !== null),
  );
  if (!matchedKey) {
    logger.warn(
      `No matching subtitle key for ${encryptedLines.length} encrypted lines`,
    );
    return data;
  }

  return lines
    .map((line) => {
      if (!isEncryptedLine(line)) return line;
      return decryptLine(line, matchedKey) ?? line;
    })
    .join("\n");
}

// SRT timestamps separate milliseconds with a comma; WebVTT requires a dot
const SRT_TIMESTAMP = /(\d{2}:\d{2}:\d{2}),(\d{3})/g;

/**
 * Normalize subtitle text to WebVTT. The kisskh CDN serves .srt files as
 * application/octet-stream, which strict players (Stremio on TV) refuse to
 * render — every track is converted before it reaches a client.
 */
export function srtToVtt(source: string): string {
  const normalized = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  // Already WebVTT (some decrypted .txt payloads): only normalize newlines
  if (normalized.startsWith("WEBVTT")) {
    return normalized;
  }
  return `WEBVTT\n\n${normalized.replace(SRT_TIMESTAMP, "$1.$2")}`;
}

// Subtitle text is immutable per URL — a long TTL is safe
const VTT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

const vttInFlight = new Map<string, Promise<string | null>>();

/**
 * Fetch a subtitle from its source URL and return it as WebVTT, decrypted
 * first when its cue lines are kisskh-encrypted ciphertext. Results are
 * cached and concurrent callers share one upstream fetch.
 */
export async function getSubtitleVtt(
  subtitleUrl: string,
): Promise<string | null> {
  const vttKey = `subtitle_vtt:${subtitleUrl}`;

  const cached = cache.get(vttKey);
  if (cached !== null) {
    return cached;
  }
  const pending = vttInFlight.get(subtitleUrl);
  if (pending) return pending;

  const request = (async (): Promise<string | null> => {
    try {
      const config: AxiosRequestConfig = {
        responseType: "text",
        timeout: 20000,
      };
      let subtitleData = await axiosGet<string>(subtitleUrl, config);
      if (!subtitleData) {
        subtitleData = await axiosGet<string>(
          getProxyUrl(subtitleUrl),
          config,
        );
      }
      if (!subtitleData) return null;
      const text = decryptSubtitle(subtitleData);
      logger.log(`Subtitle → VTT | ${subtitleUrl}`);
      const vtt = srtToVtt(text);
      cache.set(vttKey, vtt, VTT_CACHE_TTL_MS, vtt.length * 2);
      return vtt;
    } catch (error: any) {
      logger.error(`Failed to prepare subtitle | ${error.message}`);
      return null;
    }
  })().finally(() => {
    vttInFlight.delete(subtitleUrl);
  });

  vttInFlight.set(subtitleUrl, request);
  return request;
}
