export enum CountryCode {
  multi = "multi",
  al = "al",
  ar = "ar",
  bg = "bg",
  bn = "bn",
  cs = "cs",
  de = "de",
  el = "el",
  en = "en",
  es = "es",
  et = "et",
  fa = "fa",
  fr = "fr",
  gu = "gu",
  ha = "ha",
  he = "he",
  hi = "hi",
  hr = "hr",
  hu = "hu",
  id = "id",
  it = "it",
  ja = "ja",
  km = "km",
  kn = "kn",
  ko = "ko",
  lt = "lt",
  lv = "lv",
  ms = "ms",
  ml = "ml",
  mr = "mr",
  mx = "mx",
  nl = "nl",
  no = "no",
  pa = "pa",
  pl = "pl",
  pt = "pt",
  ro = "ro",
  ru = "ru",
  sk = "sk",
  sl = "sl",
  sr = "sr",
  sw = "sw",
  ta = "ta",
  tl = "tl",
  te = "te",
  th = "th",
  tr = "tr",
  uk = "uk",
  ur = "ur",
  vi = "vi",
  zh = "zh",
}

const countryCodeMap: Record<
  CountryCode,
  { language: string; iso639: string | undefined }
> = {
  multi: { language: "Multi", iso639: "mul" },
  al: { language: "Albanian", iso639: "sqi" },
  ar: { language: "Arabic", iso639: "ara" },
  bg: { language: "Bulgarian", iso639: "bul" },
  bn: { language: "Bengali", iso639: "ben" },
  cs: { language: "Czech", iso639: "ces" },
  de: { language: "German", iso639: "deu" },
  el: { language: "Greek", iso639: "ell" },
  en: { language: "English", iso639: "eng" },
  es: { language: "Spanish", iso639: "spa" },
  et: { language: "Estonian", iso639: "est" },
  fa: { language: "Persian", iso639: "fas" },
  fr: { language: "French", iso639: "fra" },
  gu: { language: "Gujarati", iso639: "guj" },
  ha: { language: "Hausa", iso639: "hau" },
  he: { language: "Hebrew", iso639: "heb" },
  hi: { language: "Hindi", iso639: "hin" },
  hr: { language: "Croatian", iso639: "hrv" },
  hu: { language: "Hungarian", iso639: "hun" },
  id: { language: "Indonesian", iso639: "ind" },
  it: { language: "Italian", iso639: "ita" },
  ja: { language: "Japanese", iso639: "jpn" },
  km: { language: "Khmer", iso639: "khm" },
  kn: { language: "Kannada", iso639: "kan" },
  ko: { language: "Korean", iso639: "kor" },
  lt: { language: "Lithuanian", iso639: "lit" },
  lv: { language: "Latvian", iso639: "lav" },
  ms: { language: "Malay", iso639: "msa" },
  ml: { language: "Malayalam", iso639: "mal" },
  mr: { language: "Marathi", iso639: "mar" },
  mx: { language: "Spanish (Mexico)", iso639: "spa" },
  nl: { language: "Dutch", iso639: "nld" },
  no: { language: "Norwegian", iso639: "nor" },
  pa: { language: "Punjabi", iso639: "pan" },
  pl: { language: "Polish", iso639: "pol" },
  pt: { language: "Portuguese", iso639: "por" },
  ro: { language: "Romanian", iso639: "ron" },
  ru: { language: "Russian", iso639: "rus" },
  sk: { language: "Slovak", iso639: "slk" },
  sl: { language: "Slovenian", iso639: "slv" },
  sr: { language: "Serbian", iso639: "srp" },
  sw: { language: "Swahili", iso639: "swa" },
  ta: { language: "Tamil", iso639: "tam" },
  tl: { language: "Tagalog", iso639: "tgl" },
  te: { language: "Telugu", iso639: "tel" },
  th: { language: "Thai", iso639: "tha" },
  tr: { language: "Turkish", iso639: "tur" },
  uk: { language: "Ukrainian", iso639: "ukr" },
  ur: { language: "Urdu", iso639: "urd" },
  vi: { language: "Vietnamese", iso639: "vie" },
  zh: { language: "Chinese", iso639: "zho" },
};

export const iso639FromCountryCode = (countryCode: CountryCode) => {
  return countryCodeMap[countryCode]?.iso639 || "";
};

const iso639ToLanguage = new Map(
  Object.values(countryCodeMap)
    .filter((entry) => entry.iso639)
    .map((entry) => [entry.iso639 as string, entry.language]),
);

export const languageNameFromIso639 = (iso639: string) => {
  return iso639ToLanguage.get(iso639) || "";
};

const languageNameToIso639 = new Map(
  Object.values(countryCodeMap)
    .filter((entry) => entry.iso639)
    .map((entry) => [entry.language.toLowerCase(), entry.iso639 as string]),
);
// Upstreams may use a language name that differs from the canonical label.
languageNameToIso639.set("filipino", "tgl");

/** Map an upstream language name (or short code) to its ISO 639-3 code. */
export const iso639FromLanguageName = (name: string) => {
  const normalized = name.trim().toLowerCase();
  if (!normalized) return "";
  return (
    languageNameToIso639.get(normalized) ??
    countryCodeMap[normalized as CountryCode]?.iso639 ??
    (iso639ToLanguage.has(normalized) ? normalized : "")
  );
};
