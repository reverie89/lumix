// Install
function setInstallUrl(url) {
  const webLink = `https://web.stremio.com/#/addons?addon=${encodeURIComponent(url)}`;
  const stremioAppLink = url
    .replace("https://", "stremio://")
    .replace("http://", "stremio://");
  // Set up install links
  document.getElementById("installApp").href = stremioAppLink;
  document.getElementById("installWeb").href = webLink;
  document.getElementById("manifestUrl").textContent = url;
}

// Copy URL function. TV webviews often have neither the async clipboard API
// nor execCommand, in which case the user can still install via the buttons
// or scroll the manifest URL and read it out.
// Check icon (icons.svg sprite) flashed inside the copy button on success
const CHECK_ICON =
  '<svg class="icon" aria-hidden="true"><use href="/icons.svg#check"></use></svg>';

function copyUrl() {
  const manifestUrl = document.getElementById("manifestUrl").textContent;
  const btn = document.getElementById("copyManifestBtn");
  let flashTimer;
  const restore = () => {
    btn.style.minWidth = "";
    btn.removeAttribute("aria-label");
    btn.textContent = t("copy");
  };
  // Success swaps the label for the check icon; the aria-label keeps it
  // announcing "Copied" and the frozen width keeps the wrapped manifest URL
  // from reflowing during the swap
  const flashCheck = () => {
    clearTimeout(flashTimer);
    btn.style.minWidth = `${btn.offsetWidth}px`;
    btn.setAttribute("aria-label", t("copied"));
    btn.innerHTML = CHECK_ICON;
    flashTimer = setTimeout(restore, 2000);
  };
  const flashText = (text) => {
    clearTimeout(flashTimer);
    btn.textContent = text;
    flashTimer = setTimeout(restore, 2000);
  };
  const legacyCopy = () => {
    const textArea = document.createElement("textarea");
    textArea.value = manifestUrl;
    document.body.appendChild(textArea);
    textArea.select();
    let copied = false;
    try {
      copied = document.execCommand("copy");
    } catch {
      copied = false;
    }
    document.body.removeChild(textArea);
    if (copied) flashCheck();
    else flashText(t("copyUnavailable"));
  };
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(manifestUrl).then(flashCheck, legacyCopy);
  } else {
    legacyCopy();
  }
}

// UTF-8-safe, URL-safe base64: btoa alone throws on non-Latin-1 characters
// (Chinese tier names can carry them), and standard base64's "+" and "/"
// would split the manifest path into extra segments — the server decodes
// base64url, so emit that instead
function encodeConfig(configJson) {
  const bytes = new TextEncoder().encode(configJson);
  let binary = "";
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Accepts both standard and URL-safe base64 (older links carry standard)
function decodeConfig(configBase64) {
  const binary = atob(
    configBase64.replace(/-/g, "+").replace(/_/g, "/"),
  );
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

// ---- Language (English / 中文) ----
// Everything user-visible renders through this table: static page text via
// data-i18n attributes, aria-labels via data-i18n-aria, JS-built strings via
// t() below. Chip text for tier options comes from OPTION_LABELS(_ZH).
let language = "en";
const STRINGS = {
  en: {
    tagline: "Stremio addon for dramas, series & movies.",
    language: "Language",
    languageHint: "Applies to this page and your Stremio catalogs",
    provider: "Provider",
    providerOrderHint:
      "Sections below follow this order — it's the catalog order in Stremio",
    catalogProviders: "Catalog providers",
    streamOnly: "Stream-only",
    streamOnlyHint:
      "Adds streams for IMDb/TMDB titles — no catalogs or settings",
    streamQuality: "Stream quality",
    streamQualityHint:
      "None selected = all · default 1080p and above",
    streamLanguages: "Stream languages",
    streamLanguagesHint:
      "None selected = all · default Original and English",
    streamOptionsEmpty:
      "No CinemaOS options discovered yet — load a CinemaOS item, then reload this page.",
    sourcesWarningTitle: "Source configuration problem",
    sourcesMissing:
      "The source configuration file is missing. Fix it and restart the server; catalogs and streams will stay empty until then.",
    sourcesUnreadable:
      "The source configuration file cannot be read. Check its permissions and restart the server.",
    sourcesInvalidYaml: (line, column) =>
      `The source configuration file has invalid YAML at line ${line}, column ${column}. Fix it and restart the server.`,
    sourcesInvalidSchema: (paths) =>
      `The source configuration file has invalid fields: ${paths}. Fix it and restart the server.`,
    sourcesProviders: (providers) =>
      `No usable sources are configured for: ${providers}. Those providers will return no catalogs or streams until the file is fixed and the server restarted.`,
    addProvider: "Add provider · tap to add",
    type: "Type",
    region: "Region",
    status: "Status",
    sort: "Sort",
    year: "Year",
    quality: "Quality",
    service: "Service",
    network: "Network",
    tierHintType:
      "At least one tier must have picks · rows appear in Stremio in this order",
    tierHintRegion:
      "At least one tier must have picks · each region adds a series and a movies catalog · rows appear in Stremio in this order",
    tierHintStatus:
      "At least one tier must have picks · applies to series · rows appear in Stremio in this order",
    tierHintYear:
      "At least one tier must have picks · each year adds a series and a movies catalog · rows appear in Stremio in this order",
    tierHintQuality:
      "At least one tier must have picks · each quality adds a series and a movies catalog · rows appear in Stremio in this order",
    tierHintSort:
      "At least one tier must have picks · sort order of the selected catalogs · rows appear in Stremio in this order",
    tierHintService:
      "At least one tier must have picks · each service adds a series and a movies catalog · rows appear in Stremio in this order",
    tierHintNetwork:
      "At least one tier must have picks · each network adds a series catalog · rows appear in Stremio in this order",
    installApp: "Install Stremio",
    installWeb: "Install Web",
    copy: "Copy",
    copied: "Copied",
    copyUnavailable: "Copy unavailable — use an Install button",
    noClipboard: "No clipboard access",
    enableOne: "Add at least one provider",
    more: "More · tap to add",
    all: "All",
    allAria: "Add every remaining option",
    clear: "Clear",
    clearAria: "Clear every picked option",
    moveUpType: "Move the Type group up",
    moveDownType: "Move the Type group down",
    moveUpRegion: "Move the Region group up",
    moveDownRegion: "Move the Region group down",
    moveUpStatus: "Move the Status group up",
    moveDownStatus: "Move the Status group down",
    moveUpSort: "Move the Sort group up",
    moveDownSort: "Move the Sort group down",
    moveUpYear: "Move the Year group up",
    moveDownYear: "Move the Year group down",
    moveUpQuality: "Move the Quality group up",
    moveDownQuality: "Move the Quality group down",
    moveUpService: "Move the Service group up",
    moveDownService: "Move the Service group down",
    moveUpNetwork: "Move the Network group up",
    moveDownNetwork: "Move the Network group down",
    moveUp: (label) => `Move ${label} up`,
    moveDown: (label) => `Move ${label} down`,
    remove: (label) => `Remove ${label}`,
    addOption: (label) => `Add ${label}`,
  },
  zh: {
    tagline: "在 Stremio 上观看剧集、电影、综艺与动漫。",
    language: "语言",
    languageHint: "应用于本页面及 Stremio 中的目录",
    provider: "内容源",
    providerOrderHint: "下方分区按此顺序排列 — 也是 Stremio 中的目录顺序",
    catalogProviders: "目录内容源",
    streamOnly: "仅提供播放源",
    streamOnlyHint: "为 IMDb/TMDB 条目添加播放源 — 不添加目录或设置",
    streamQuality: "播放画质",
    streamQualityHint: "未选择 = 全部 · 默认 1080p 及以上",
    streamLanguages: "播放语言",
    streamLanguagesHint: "未选择 = 全部 · 默认原声和英语",
    streamOptionsEmpty:
      "尚未发现 CinemaOS 选项 — 加载一个 CinemaOS 条目后刷新此页。",
    sourcesWarningTitle: "源配置问题",
    sourcesMissing:
      "缺少源配置文件。请修复后重启服务器；在此之前目录与播放源将为空。",
    sourcesUnreadable:
      "无法读取源配置文件。请检查权限并重启服务器。",
    sourcesInvalidYaml: (line, column) =>
      `源配置文件的 YAML 无效（第 ${line} 行，第 ${column} 列）。请修复后重启服务器。`,
    sourcesInvalidSchema: (paths) =>
      `源配置文件包含无效字段：${paths}。请修复后重启服务器。`,
    sourcesProviders: (providers) =>
      `以下内容源没有可用来源：${providers}。修复文件并重启服务器前，这些内容源不会返回目录或播放源。`,
    addProvider: "添加内容源 · 点按添加",
    type: "类型",
    region: "地区",
    status: "状态",
    sort: "排序",
    year: "年份",
    quality: "画质",
    service: "平台",
    network: "电视网",
    tierHintType:
      "至少在一个分组中选择选项 · 目录行按此顺序显示在 Stremio 中",
    tierHintRegion:
      "至少在一个分组中选择选项 · 每个地区会添加剧集和电影两个目录 · 目录行按此顺序显示在 Stremio 中",
    tierHintStatus:
      "至少在一个分组中选择选项 · 仅作用于剧集 · 目录行按此顺序显示在 Stremio 中",
    tierHintYear:
      "至少在一个分组中选择选项 · 每个年份会添加剧集和电影两个目录 · 目录行按此顺序显示在 Stremio 中",
    tierHintQuality:
      "至少在一个分组中选择选项 · 每个画质会添加剧集和电影两个目录 · 目录行按此顺序显示在 Stremio 中",
    tierHintSort:
      "至少在一个分组中选择选项 · 所选目录的排列方式 · 目录行按此顺序显示在 Stremio 中",
    tierHintService:
      "至少在一个分组中选择选项 · 每个平台会添加剧集和电影两个目录 · 目录行按此顺序显示在 Stremio 中",
    tierHintNetwork:
      "至少在一个分组中选择选项 · 每个电视网会添加一个剧集目录 · 目录行按此顺序显示在 Stremio 中",
    installApp: "安装 Stremio",
    installWeb: "安装网页版",
    copy: "复制",
    copied: "已复制",
    copyUnavailable: "复制不可用 — 请使用安装按钮",
    noClipboard: "无法访问剪贴板",
    enableOne: "请至少添加一个内容源",
    more: "更多 · 点按添加",
    all: "全部",
    allAria: "添加其余全部选项",
    clear: "清空",
    clearAria: "清空已选选项",
    moveUpType: "上移类型分组",
    moveDownType: "下移类型分组",
    moveUpRegion: "上移地区分组",
    moveDownRegion: "下移地区分组",
    moveUpStatus: "上移状态分组",
    moveDownStatus: "下移状态分组",
    moveUpSort: "上移排序分组",
    moveDownSort: "下移排序分组",
    moveUpYear: "上移年份分组",
    moveDownYear: "下移年份分组",
    moveUpQuality: "上移画质分组",
    moveDownQuality: "下移画质分组",
    moveUpService: "上移平台分组",
    moveDownService: "下移平台分组",
    moveUpNetwork: "上移电视网分组",
    moveDownNetwork: "下移电视网分组",
    moveUp: (label) => `上移 ${label}`,
    moveDown: (label) => `下移 ${label}`,
    remove: (label) => `移除 ${label}`,
    addOption: (label) => `添加 ${label}`,
  },
};
const t = (key) => STRINGS[language][key];

// The tagline's TMDB credit is conditional on the deployment's env, so the
// server injects both languages' credit text and the tagline composes it
const TMDB_CREDIT = JSON.parse(
  document.getElementById("tmdbCredit").textContent,
);
const SOURCES_STATUS = JSON.parse(
  document.getElementById("sourcesStatus")?.textContent || "{}",
);

// Swap every static string, aria-label and rendered widget to `language`.
// Called at boot (the markup's English text is the pre-JS default) and on
// every language radio change.
function applyLanguage() {
  document.documentElement.lang = language;
  document.querySelectorAll("[data-i18n]").forEach((node) => {
    const text = STRINGS[language][node.dataset.i18n];
    if (text) node.textContent = text;
  });
  document.querySelectorAll("[data-i18n-aria]").forEach((node) => {
    const text = STRINGS[language][node.dataset.i18nAria];
    if (text) node.setAttribute("aria-label", text);
  });
  document.getElementById("tagline").textContent =
    t("tagline") + (TMDB_CREDIT[language] ?? "");
  // Ordered rows and add-chips carry labels and aria-labels of their own
  providerOrder.render();
  renderStreamOnly();
  renderProviderMore();
  for (const provider of PROVIDERS) {
    for (const tier of PROVIDER_TIERS[provider]) {
      tierWidgets[provider][tier].render();
    }
  }
  renderSourcesWarning();
  renderCinemaosFilters();
}

const form = document.getElementById("configureForm");

// One provider entry: its optional panel and tier fieldsets. A new catalog
// provider adds a PROVIDERS entry + panel; stream-only providers live only
// in the provider list because their deployment sources are not editable.
const CATALOG_PROVIDERS = ["kisskh", "ole", "kubb", "cinemaos"];
const STREAM_ONLY_PROVIDERS = ["maccms"];
const PROVIDERS = [...CATALOG_PROVIDERS, ...STREAM_ONLY_PROVIDERS];
const PANEL_PROVIDERS = CATALOG_PROVIDERS;
const PROVIDER_TIERS = {
  kisskh: ["type", "region", "status", "update"],
  ole: ["type", "region", "update"],
  kubb: ["type", "region", "year", "quality", "sort"],
  cinemaos: ["service", "network"],
  maccms: [],
};

// Tier options in canonical order. Values are the server's option names (the
// option lists in src/source/*-catalogs.ts); labels are this page's chip
// text. A category change touches those lists and this table — nothing else.
const TIER_OPTIONS = {
  kisskh: {
    type: ["TVSeries", "Movies", "Anime", "Hollywood"],
    region: [
      "Korean",
      "Chinese",
      "Japanese",
      "Hongkong",
      "Thai",
      "Taiwanese",
      "Philippine",
      "Indonesian",
      "Singaporean",
      "Vietnamese",
      "Turkish",
      "Indian",
      "Malaysian",
      "US",
    ],
    status: ["Ongoing", "Completed"],
    update: ["Popular", "Last Update", "Release Date"],
  },
  ole: {
    type: ["TVSeries", "Movies", "Variety", "Anime", "ShortDrama"],
    region: [
      "Chinese",
      "Hongkong",
      "Taiwanese",
      "Japanese",
      "Korean",
      "US",
      "UK",
      "Thai",
      "French",
      "German",
      "Italian",
      "Spanish",
      "Canadian",
      "Russian",
      "Dutch",
      "Australian",
    ],
    update: ["Popular", "Last Update", "Score", "Release Date"],
  },
  kubb: {
    type: ["TVSeries", "Movies", "Variety", "Anime", "ShortDrama"],
    region: [
      "Chinese",
      "Hongkong",
      "Taiwanese",
      "Japanese",
      "Korean",
      "Western",
      "UK",
      "Thai",
      "Others",
    ],
    year: ["ThisYear", "LastYear", "Earlier", "Nineties", "Eighties", "Nostalgia"],
    quality: ["4K", "1080P", "900P", "720P"],
    sort: ["Popular", "Score", "Latest"],
  },
  cinemaos: {
    service: [
      "Netflix",
      "Disney+",
      "Prime Video",
      "Hulu",
      "Peacock",
      "Paramount+",
      "HBO Max",
      "Apple TV+",
    ],
    network: ["Showtime", "AMC", "FX", "BBC One", "Cartoon Network"],
  },
};
// Values whose chip text differs from the config value
const OPTION_LABELS = {
  TVSeries: "TV Series",
  US: "United States",
  UK: "United Kingdom",
  ShortDrama: "Short Drama",
  Western: "Western",
  Others: "Others",
  ThisYear: "This Year",
  LastYear: "Last Year",
  Earlier: "Earlier",
  Nineties: "90s",
  Eighties: "80s",
  Nostalgia: "Nostalgic",
  Popular: "Popular",
  Score: "Score",
  Latest: "Latest",
};
// 中文 chip text, mirroring TIER_LABELS_ZH in src/utils/constant.ts (the
// same labels name the catalogs in Stremio) — a category change updates both
const OPTION_LABELS_ZH = {
  TVSeries: "剧集",
  Movies: "电影",
  Anime: "动漫",
  Hollywood: "好莱坞",
  Variety: "综艺",
  ShortDrama: "短剧",
  Korean: "韩国",
  Chinese: "大陆",
  Japanese: "日本",
  Hongkong: "香港",
  Thai: "泰国",
  Taiwanese: "台湾",
  Philippine: "菲律宾",
  Indonesian: "印度尼西亚",
  Singaporean: "新加坡",
  Vietnamese: "越南",
  Turkish: "土耳其",
  Indian: "印度",
  Malaysian: "马来西亚",
  US: "美国",
  UK: "英国",
  French: "法国",
  German: "德国",
  Italian: "意大利",
  Spanish: "西班牙",
  Canadian: "加拿大",
  Russian: "俄罗斯",
  Dutch: "荷兰",
  Australian: "澳大利亚",
  Ongoing: "连载中",
  Completed: "已完结",
  Popular: "热门",
  "Last Update": "最近更新",
  "Release Date": "最新上架",
  Score: "评分",
  Latest: "最新",
  Western: "欧美",
  Others: "其它",
  ThisYear: "今年",
  LastYear: "去年",
  Earlier: "更早",
  Nineties: "90年代",
  Eighties: "80年代",
  Nostalgia: "怀旧",
  "4K": "4K",
  "1080P": "1080P",
  "900P": "900P",
  "720P": "720P",
  Netflix: "Netflix",
  "Disney+": "Disney+",
  "Prime Video": "Prime Video",
  Hulu: "Hulu",
  Peacock: "Peacock",
  "Paramount+": "Paramount+",
  "HBO Max": "HBO Max",
  "Apple TV+": "Apple TV+",
  Showtime: "Showtime",
  AMC: "AMC",
  FX: "FX",
  "BBC One": "BBC One",
  "Cartoon Network": "Cartoon Network",
};
const optionLabel = (value) =>
  language === "zh"
    ? (OPTION_LABELS_ZH[value] ?? value)
    : (OPTION_LABELS[value] ?? value);
const PROVIDER_LABELS = {
  kisskh: "kisskh",
  ole: "欧乐",
  kubb: "酷播",
  cinemaos: "CinemaOS",
  maccms: "MacCMS",
};

function renderSourcesWarning() {
  const box = document.getElementById("sources-warning");
  const detail = document.getElementById("sources-warning-detail");
  if (!box || !detail) return;
  const status = SOURCES_STATUS?.file;
  let message = "";
  if (status?.state === "missing") {
    message = t("sourcesMissing");
  } else if (status?.state === "unreadable") {
    message = t("sourcesUnreadable");
  } else if (status?.state === "invalid_yaml") {
    message = t("sourcesInvalidYaml")(status.line ?? 1, status.column ?? 1);
  } else if (status?.state === "invalid_schema") {
    const paths = Array.isArray(status.issues)
      ? [...new Set(status.issues.map((issue) => issue.path).filter(Boolean))]
      : [];
    message = t("sourcesInvalidSchema")(paths.join(", ") || "root");
  } else if (
    (!status || status.state === "ok") &&
    Array.isArray(SOURCES_STATUS?.providersWithoutSources) &&
    SOURCES_STATUS.providersWithoutSources.length > 0
  ) {
    const labels = SOURCES_STATUS.providersWithoutSources.map(
      (provider) => PROVIDER_LABELS[provider] ?? provider,
    );
    message = t("sourcesProviders")(labels.join(", "));
  }
  if (!message) {
    box.hidden = true;
    detail.textContent = "";
    return;
  }
  detail.textContent = message;
  box.hidden = false;
}

// all five providers start enabled on a fresh page (kisskh, 欧乐, 酷播,
// CinemaOS, MacCMS); the ✕ and the chips remove and re-add each one
const FRESH_ENABLED = {
  kisskh: true,
  ole: true,
  kubb: true,
  cinemaos: true,
  maccms: true,
};

function el(tag, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

// Ordered value lists — tier picks and the provider order render through
// this. The values array is the single source of ordering truth; it is what
// the config carries as the catalog/provider order Stremio displays.
function createOrderedList({ listEl, labelOf, titleOf = null, canRemove = true, onChange }) {
  let values = [];

  function render() {
    listEl.replaceChildren(
      ...values.map((value, index) => {
        const label = labelOf(value);
        const row = el("li", "order-row");
        // CSS keys per-provider coloring off the row's value
        row.dataset.value = value;
        const badge = el("span", "order-index");
        badge.textContent = String(index + 1);
        const name = el("span", "order-name");
        name.textContent = label;
        if (titleOf) name.title = titleOf(value);
        const moveUp = el("button", "order-btn");
        moveUp.type = "button";
        moveUp.textContent = "‹";
        moveUp.setAttribute("aria-label", t("moveUp")(label));
        moveUp.disabled = index === 0;
        const moveDown = el("button", "order-btn");
        moveDown.type = "button";
        moveDown.textContent = "›";
        moveDown.setAttribute("aria-label", t("moveDown")(label));
        moveDown.disabled = index === values.length - 1;
        const buttons = [moveUp, moveDown];
        if (canRemove) {
          const remove = el("button", "order-btn");
          remove.type = "button";
          remove.textContent = "✕";
          remove.setAttribute("aria-label", t("remove")(label));
          remove.dataset.action = "remove";
          buttons.push(remove);
        }
        moveUp.dataset.action = "up";
        moveDown.dataset.action = "down";
        for (const btn of buttons) {
          btn.dataset.value = value;
        }
        row.append(badge, name, ...buttons);
        return row;
      }),
    );
  }

  listEl.addEventListener("click", (e) => {
    const btn = e.target.closest(".order-btn");
    if (!btn) return;
    const index = values.indexOf(btn.dataset.value);
    if (index === -1) return;
    if (btn.dataset.action === "remove") {
      values.splice(index, 1);
    } else if (btn.dataset.action === "up" && index > 0) {
      [values[index - 1], values[index]] = [values[index], values[index - 1]];
    } else if (
      btn.dataset.action === "down" &&
      index < values.length - 1
    ) {
      [values[index + 1], values[index]] = [values[index], values[index + 1]];
    } else {
      return;
    }
    render();
    onChange();
  });

  return {
    render,
    get values() {
      return [...values];
    },
    setValues(next) {
      values = [...next];
    },
  };
}

// One tier widget per provider tier: the ordered rows are that tier's
// catalog rows in Stremio order; unpicked options sit below as tap-to-add
// chips. "All" appends every remaining option and flips to "Clear" once
// everything is picked. setValues accepts "__all__" (fresh pages and the
// server's default config carry it) and drops unknown options.
function createTierWidget(provider, tier) {
  const options = TIER_OPTIONS[provider][tier];
  const moreLabel = document.getElementById(`${provider}-${tier}-more-label`);
  const more = document.getElementById(`${provider}-${tier}-more`);

  const list = createOrderedList({
    listEl: document.getElementById(`${provider}-${tier}-order`),
    labelOf: optionLabel,
    // Row remove/reorder must refresh the add-chip grid too (a removed pick
    // returns there)
    onChange: () => {
      render();
      updateManifestUrl();
    },
  });

  function addChip(text, ariaLabel, dataset) {
    const option = el("span", "chip-option");
    const chip = el("button", "chip");
    chip.type = "button";
    chip.textContent = text;
    chip.setAttribute("aria-label", ariaLabel);
    Object.assign(chip.dataset, dataset);
    option.append(chip);
    return option;
  }

  function render() {
    list.render();
    const picked = list.values;
    const remaining = options.filter((value) => !picked.includes(value));
    moreLabel.hidden = remaining.length === 0;
    more.replaceChildren(
      ...remaining.map((value) =>
        addChip(optionLabel(value), t("addOption")(optionLabel(value)), {
          value,
        }),
      ),
      remaining.length > 0
        ? addChip(t("all"), t("allAria"), { action: "all" })
        : addChip(t("clear"), t("clearAria"), { action: "clear" }),
    );
  }

  more.addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    const picked = list.values;
    if (chip.dataset.action === "all") {
      list.setValues([
        ...picked,
        ...options.filter((value) => !picked.includes(value)),
      ]);
    } else if (chip.dataset.action === "clear") {
      list.setValues([]);
    } else if (chip.dataset.value) {
      list.setValues([...picked, chip.dataset.value]);
    } else {
      return;
    }
    render();
    updateManifestUrl();
  });

  return {
    render,
    get values() {
      return list.values;
    },
    setValues(next) {
      list.setValues(
        next.includes("__all__")
          ? options
          : [...new Set(next)].filter((value) => options.includes(value)),
      );
    },
  };
}

const tierWidgets = Object.fromEntries(
  PROVIDERS.map((provider) => [
    provider,
    Object.fromEntries(
      PROVIDER_TIERS[provider].map((tier) => [
        tier,
        createTierWidget(provider, tier),
      ]),
    ),
  ]),
);

// CinemaOS stream filters: options are discovered from the server, never
// hardcoded. Absent qualities keep the server's 1080p-and-above default;
// explicit selections (including an empty list) are written to the config.
const cinemaosFilters = {
  observed: { languages: [], qualities: [] },
  languages: [],
  qualities: [],
  qualitiesTouched: false,
};

function cinemaosDefaultLanguages() {
  const values = defaultConfig.providers?.cinemaos?.streamLanguages;
  return Array.isArray(values) ? [...values] : [];
}

function cinemaosQualityRank(value) {
  const text = String(value).trim().toLowerCase();
  if (text === "4k" || text === "uhd") return 2160;
  if (text === "8k") return 4320;
  if (text === "fhd") return 1080;
  if (text === "hd") return 720;
  if (text === "sd") return 480;
  const match = /^(\d{3,4})[pi]?$/.exec(text);
  return match ? Number(match[1]) : null;
}

function mergeFilterOptions(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const value of list ?? []) {
      if (typeof value !== "string") continue;
      const trimmed = value.trim();
      if (!trimmed) continue;
      const key = trimmed.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out;
}

function sortLanguageOptions(values) {
  const preferred = cinemaosDefaultLanguages();
  const rank = (value) => {
    const index = preferred.findIndex(
      (entry) => entry.toLowerCase() === value.toLowerCase(),
    );
    return index === -1 ? Number.POSITIVE_INFINITY : index;
  };
  return [...values].sort((a, b) => {
    const rankA = rank(a);
    const rankB = rank(b);
    if (rankA !== rankB) return rankA - rankB;
    return a.localeCompare(b, "en", { sensitivity: "base" });
  });
}

function sortQualityOptions(values) {
  return [...values].sort((a, b) => {
    const rankA = cinemaosQualityRank(a);
    const rankB = cinemaosQualityRank(b);
    if (rankA !== null && rankB !== null) return rankB - rankA;
    if (rankA !== null) return -1;
    if (rankB !== null) return 1;
    return a.localeCompare(b, "en", { sensitivity: "base" });
  });
}

function derivedDefaultQualities() {
  return cinemaosFilters.observed.qualities.filter((value) => {
    const rank = cinemaosQualityRank(value);
    return rank === null || rank >= 1080;
  });
}

function renderFilterChips(container, options, selected, filterKind) {
  const selectedKeys = new Set(selected.map((value) => value.toLowerCase()));
  container.replaceChildren(
    ...options.map((value, index) => {
      const option = el("span", "chip-option");
      const id = `cinemaos-filter-${filterKind}-${index}`;
      const input = document.createElement("input");
      input.type = "checkbox";
      input.id = id;
      input.value = value;
      input.checked = selectedKeys.has(value.toLowerCase());
      input.dataset.filter = filterKind;
      const label = document.createElement("label");
      label.className = "chip";
      label.htmlFor = id;
      label.textContent = value;
      option.append(input, label);
      return option;
    }),
  );
}

function renderCinemaosFilters() {
  const qualityGrid = document.getElementById("cinemaos-quality-filters");
  const languageGrid = document.getElementById("cinemaos-language-filters");
  if (!qualityGrid || !languageGrid) return;
  const qualityOptions = sortQualityOptions(
    mergeFilterOptions(
      cinemaosFilters.observed.qualities,
      cinemaosFilters.qualities,
    ),
  );
  const empty = document.getElementById("cinemaos-quality-empty");
  if (empty) empty.hidden = qualityOptions.length > 0;
  renderFilterChips(
    qualityGrid,
    qualityOptions,
    cinemaosFilters.qualities,
    "qualities",
  );
  const languageOptions = sortLanguageOptions(
    mergeFilterOptions(
      cinemaosFilters.observed.languages,
      cinemaosFilters.languages,
      cinemaosDefaultLanguages(),
    ),
  );
  renderFilterChips(
    languageGrid,
    languageOptions,
    cinemaosFilters.languages,
    "languages",
  );
}

function toggleFilterValue(list, value) {
  const index = list.findIndex(
    (entry) => entry.toLowerCase() === value.toLowerCase(),
  );
  if (index >= 0) list.splice(index, 1);
  else list.push(value);
}

document
  .getElementById("cinemaos-quality-filters")
  .addEventListener("change", (e) => {
    const input = e.target.closest('input[type="checkbox"][data-filter]');
    if (!input) return;
    if (!cinemaosFilters.qualitiesTouched) {
      cinemaosFilters.qualities = derivedDefaultQualities();
      cinemaosFilters.qualitiesTouched = true;
    }
    toggleFilterValue(cinemaosFilters.qualities, input.value);
    updateManifestUrl();
  });

document
  .getElementById("cinemaos-language-filters")
  .addEventListener("change", (e) => {
    const input = e.target.closest('input[type="checkbox"][data-filter]');
    if (!input) return;
    toggleFilterValue(cinemaosFilters.languages, input.value);
    updateManifestUrl();
  });

function loadCinemaosFilterState(settings) {
  cinemaosFilters.languages = Array.isArray(settings?.streamLanguages)
    ? [...settings.streamLanguages]
    : cinemaosDefaultLanguages();
  if (Array.isArray(settings?.streamQualities)) {
    cinemaosFilters.qualities = [...settings.streamQualities];
    cinemaosFilters.qualitiesTouched = true;
  } else {
    cinemaosFilters.qualities = derivedDefaultQualities();
    cinemaosFilters.qualitiesTouched = false;
  }
}

async function fetchCinemaosStreamOptions() {
  try {
    const response = await fetch("/api/cinemaos/stream-options", {
      cache: "no-store",
    });
    if (!response.ok) return;
    const data = await response.json();
    cinemaosFilters.observed = {
      languages: Array.isArray(data.languages) ? data.languages : [],
      qualities: Array.isArray(data.qualities) ? data.qualities : [],
    };
    if (!cinemaosFilters.qualitiesTouched) {
      cinemaosFilters.qualities = derivedDefaultQualities();
    }
    renderCinemaosFilters();
  } catch {
    // Keep the restored/default selections usable; observed options can load
    // on the next page view.
  }
}

// Catalog provider order: the added catalog providers, top to bottom. A
// row's ✕ removes its provider from the page and the config; the chip grid
// under the list adds one back. The sections stack in this order and the
// config carries it as the catalog order Stremio displays.
const providerOrder = createOrderedList({
  listEl: document.getElementById("catalog-provider-order"),
  labelOf: (name) => PROVIDER_LABELS[name] ?? name,
  onChange: () => {
    syncProviderSections();
    updateManifestUrl();
  },
});

let streamOnlyProviders = [];

function renderStreamOnly() {
  const list = document.getElementById("stream-only-order");
  list.replaceChildren(
    ...streamOnlyProviders.map((provider) => {
      const label = PROVIDER_LABELS[provider] ?? provider;
      const row = el("li", "order-row");
      row.dataset.value = provider;
      const name = el("span", "order-name");
      name.textContent = label;
      const remove = el("button", "order-btn");
      remove.type = "button";
      remove.textContent = "✕";
      remove.setAttribute("aria-label", t("remove")(label));
      remove.dataset.action = "remove";
      remove.dataset.value = provider;
      row.append(name, remove);
      return row;
    }),
  );
}

document.getElementById("stream-only-order").addEventListener("click", (e) => {
  const btn = e.target.closest('[data-action="remove"]');
  if (!btn) return;
  streamOnlyProviders = streamOnlyProviders.filter(
    (provider) => provider !== btn.dataset.value,
  );
  renderStreamOnly();
  renderProviderMore();
  updateManifestUrl();
});

// Tier groups are reorderable within their provider section — the fieldset
// order is the tier order the config carries (‹ › in each tier legend move
// the group).
function getTierGroup(provider, tier) {
  return document.querySelector(
    `.provider-section[data-provider="${provider}"] .config-group[data-tier="${tier}"]`,
  );
}

function tierGroupsOf(provider) {
  return [
    ...document.querySelectorAll(
      `.provider-section[data-provider="${provider}"] .config-group[data-tier]`,
    ),
  ];
}

const tierOrderOf = (provider) =>
  tierGroupsOf(provider).map((group) => group.dataset.tier);

function moveTierGroup(group, direction) {
  const siblings = tierGroupsOf(
    group.closest(".provider-section").dataset.provider,
  );
  const index = siblings.indexOf(group);
  const swapWith =
    direction === "up" ? siblings[index - 1] : siblings[index + 1];
  if (!swapWith) return;
  if (direction === "up") {
    group.parentElement.insertBefore(group, swapWith);
  } else {
    group.parentElement.insertBefore(swapWith, group);
  }
}

// Reorder a provider's tier groups to `tiers` (unknown names dropped,
// missing tiers appended in their current order)
function setTierOrder(provider, tiers) {
  const panel = document.getElementById(`panel-${provider}`);
  const groups = tierGroupsOf(provider);
  const byTier = new Map(groups.map((group) => [group.dataset.tier, group]));
  const named = [...new Set(tiers)].filter((tier) => byTier.has(tier));
  // The tier groups sit at the end of their panel: re-appending in order
  // moves nothing else
  for (const tier of named) panel.append(byTier.get(tier));
  for (const group of groups) {
    if (!named.includes(group.dataset.tier)) panel.append(group);
  }
  renderTierMoves(provider);
}

// The ‹ › buttons disable at the group boundaries
function renderTierMoves(provider) {
  const groups = tierGroupsOf(provider);
  groups.forEach((group, index) => {
    group.querySelector('.tier-move[data-action="up"]').disabled = index === 0;
    group.querySelector('.tier-move[data-action="down"]').disabled =
      index === groups.length - 1;
  });
}

document.querySelectorAll(".provider-section").forEach((panel) => {
  panel.addEventListener("click", (e) => {
    const btn = e.target.closest(".tier-move");
    if (!btn) return;
    const group = btn.closest(".config-group[data-tier]");
    if (!group) return;
    moveTierGroup(group, btn.dataset.action);
    renderTierMoves(panel.dataset.provider);
    updateManifestUrl();
  });
});

// A provider is configured exactly when it sits in its enabled group;
// anything not in a list is hidden and left out of the config entirely
const isEnabled = (provider) =>
  providerOrder.values.includes(provider) ||
  streamOnlyProviders.includes(provider);

// A provider appears on the page exactly when it sits in the list:
// syncProviderSections hides the removed ones and stacks the added ones in
// list order (re-appending moves the sections physically, the same trick
// setTierOrder uses for tier groups)
function syncProviderSections() {
  const added = providerOrder.values;
  for (const provider of PANEL_PROVIDERS) {
    document.getElementById(`panel-${provider}`).hidden = !added.includes(
      provider,
    );
  }
  const configure = document.querySelector("section.configure");
  for (const provider of added) {
    if (!PANEL_PROVIDERS.includes(provider)) continue;
    configure.append(document.getElementById(`panel-${provider}`));
  }
  renderProviderMore();
}

// Providers missing from either group sit below it as tap-to-add chips; each
// grid hides once its group has every provider.
function renderProviderChips(moreId, labelId, remaining) {
  const moreLabel = document.getElementById(labelId);
  const more = document.getElementById(moreId);
  moreLabel.hidden = remaining.length === 0;
  more.hidden = remaining.length === 0;
  more.replaceChildren(
    ...remaining.map((provider) => {
      const label = PROVIDER_LABELS[provider] ?? provider;
      const option = el("span", "chip-option");
      const chip = el("button", "chip");
      chip.type = "button";
      chip.textContent = label;
      chip.setAttribute("aria-label", t("addOption")(label));
      chip.dataset.value = provider;
      option.append(chip);
      return option;
    }),
  );
}

function renderProviderMore() {
  renderProviderChips(
    "catalog-provider-more",
    "catalog-provider-more-label",
    CATALOG_PROVIDERS.filter(
      (provider) => !providerOrder.values.includes(provider),
    ),
  );
  renderProviderChips(
    "stream-only-more",
    "stream-only-more-label",
    STREAM_ONLY_PROVIDERS.filter(
      (provider) => !streamOnlyProviders.includes(provider),
    ),
  );
}

// Adding a provider shows its section with the same selection a fresh page
// shows (the server's default tier picks) unless it still carries picks from
// an earlier add — removal keeps them
function addProvider(provider) {
  if (isEnabled(provider)) return;
  if (CATALOG_PROVIDERS.includes(provider)) {
    seedProviderDefaults(provider);
    providerOrder.setValues([...providerOrder.values, provider]);
    providerOrder.render();
    syncProviderSections();
  } else if (STREAM_ONLY_PROVIDERS.includes(provider)) {
    streamOnlyProviders = [...streamOnlyProviders, provider];
    renderStreamOnly();
    renderProviderMore();
  } else {
    return;
  }
  updateManifestUrl();
}

// Add-chip wiring (seeding must run before the url refresh in addProvider)
for (const id of ["catalog-provider-more", "stream-only-more"]) {
  document.getElementById(id).addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip || !chip.dataset.value) return;
    addProvider(chip.dataset.value);
  });
}

// Adding a provider seeds only the empty widgets, so a re-add restores the
// picks it carried before removal
function seedProviderDefaults(provider) {
  for (const tier of PROVIDER_TIERS[provider]) {
    const tierWidget = tierWidgets[provider][tier];
    const defaults = defaultConfig.providers?.[provider]?.[tier] ?? ["__all__"];
    // An empty default (an optional tier) seeds nothing — empty is its default
    if (tierWidget.values.length === 0 && defaults.length > 0) {
      tierWidget.setValues(defaults);
      tierWidget.render();
    }
  }
}

const defaultConfig = JSON.parse(
  document.getElementById("defaultConfig").textContent,
);

// Configure
form.addEventListener("change", function () {
  updateManifestUrl();
});

function collectProvider(provider) {
  if (PROVIDER_TIERS[provider].length === 0) return {};
  const settings = {
    order: tierOrderOf(provider),
  };
  for (const tier of PROVIDER_TIERS[provider]) {
    settings[tier] = tierWidgets[provider][tier].values;
  }
  if (provider === "cinemaos") {
    settings.streamLanguages = [...cinemaosFilters.languages];
    if (cinemaosFilters.qualitiesTouched) {
      settings.streamQualities = [...cinemaosFilters.qualities];
    }
  }
  return settings;
}

function hasValidationError(provider, settings) {
  const tiers = PROVIDER_TIERS[provider];
  if (tiers.length === 0) return false;
  // Tiers are optional one by one — an empty tier adds no catalogs — so a
  // provider is only invalid when no tier has a pick at all
  return tiers.every((tier) => settings[tier].length === 0);
}

// An unmet requirement alerts on the offending group itself (red outline +
// hint, .required-alert in style.css); a provider with no tier picked flags
// every tier group, since no single one is at fault, and an empty provider
// list flags the list card itself — its red message sits right above the
// tap-to-add chips that resolve it
function updateRequiredAlerts(providers) {
  document
    .getElementById("provider-group")
    .classList.toggle(
      "required-alert",
      Object.keys(providers).length === 0,
    );
  for (const provider of PROVIDERS) {
    const settings = providers[provider];
    const noTierPicked =
      !!settings &&
      PROVIDER_TIERS[provider].length > 0 &&
      PROVIDER_TIERS[provider].every((tier) => settings[tier].length === 0);
    for (const tier of PROVIDER_TIERS[provider]) {
      getTierGroup(provider, tier).classList.toggle(
        "required-alert",
        noTierPicked,
      );
    }
  }
}

function updateManifestUrl() {
  const providers = {};
  let invalid = false;
  for (const provider of PROVIDERS) {
    if (!isEnabled(provider)) continue;
    const settings = collectProvider(provider);
    invalid = invalid || hasValidationError(provider, settings);
    providers[provider] = settings;
  }
  const noneEnabled = Object.keys(providers).length === 0;

  updateRequiredAlerts(providers);

  const hint = document.getElementById("config-hint");
  hint.textContent = noneEnabled ? t("enableOne") : "";
  hint.hidden = !noneEnabled;
  if (invalid || noneEnabled) {
    setInstallUrl(window.location.origin + "/manifest.json");
    return;
  }

  const configJson = JSON.stringify({
    language,
    order: [...providerOrder.values, ...streamOnlyProviders],
    providers,
  });
  const configBase64 = encodeConfig(configJson);
  const manifestUrl =
    window.location.origin + "/" + configBase64 + "/manifest.json";
  setInstallUrl(manifestUrl);
}

// Language radios: swap every string (the radio's own change event also
// bubbles to the form listener below, refreshing the manifest url — the
// config JSON carries the language)
document.querySelectorAll('input[name="language"]').forEach((radio) => {
  radio.addEventListener("change", () => {
    language = radio.value;
    applyLanguage();
  });
});

// Update config redirect from stremio (/config64/configure). Fresh visitors
// start from the server's default selection (all providers added, default
// tiers pre-selected); a restored config reinstates its own language,
// provider list, tier order and picks.
document.addEventListener("DOMContentLoaded", () => {
  const path = window.location.pathname;
  const match = path.match(/\/(.+)\/configure/);
  const hasConfig = match && match[1];
  let config;
  try {
    config = hasConfig ? JSON.parse(decodeConfig(match[1])) : defaultConfig;
  } catch (error) {
    console.error("Failed to decode configuration:", error);
    config = defaultConfig;
  }
  try {
    language = config.language === "zh" ? "zh" : "en";
    document.getElementById(`language-${language}`).checked = true;
    applyLanguage();

    // Provider list: a config adds exactly the providers it carries settings
    // for; a fresh page starts from FRESH_ENABLED. The saved order sequences
    // them (unknown names dropped, missing ones appended in canonical order)
    const savedOrder =
      hasConfig && Array.isArray(config.order) ? config.order : [];
    const enabledSet = new Set(
      hasConfig
        ? Object.keys(config.providers ?? {}).filter((name) =>
            PROVIDERS.includes(name),
          )
        : PROVIDERS.filter((name) => FRESH_ENABLED[name]),
    );
    const namedCatalog = [
      ...new Set(
        savedOrder.filter(
          (name) => enabledSet.has(name) && CATALOG_PROVIDERS.includes(name),
        ),
      ),
    ];
    for (const name of CATALOG_PROVIDERS) {
      if (enabledSet.has(name) && !namedCatalog.includes(name)) {
        namedCatalog.push(name);
      }
    }
    const namedStreamOnly = [
      ...new Set(
        savedOrder.filter(
          (name) =>
            enabledSet.has(name) && STREAM_ONLY_PROVIDERS.includes(name),
        ),
      ),
    ];
    for (const name of STREAM_ONLY_PROVIDERS) {
      if (enabledSet.has(name) && !namedStreamOnly.includes(name)) {
        namedStreamOnly.push(name);
      }
    }
    providerOrder.setValues(namedCatalog);
    providerOrder.render();
    streamOnlyProviders = namedStreamOnly;
    renderStreamOnly();
    syncProviderSections();

    loadCinemaosFilterState(
      enabledSet.has("cinemaos")
        ? config.providers?.cinemaos
        : defaultConfig.providers?.cinemaos,
    );

    for (const provider of PROVIDERS) {
      if (PROVIDER_TIERS[provider].length === 0) continue;
      const settings = config.providers?.[provider];
      const enabled = enabledSet.has(provider);
      if (enabled) {
        setTierOrder(
          provider,
          Array.isArray(settings?.order) ? settings.order : [],
        );
        for (const tier of PROVIDER_TIERS[provider]) {
          // A fresh page carries the server's defaultConfig, so its tiers
          // seed from the same default picks a restored config's own picks
          // reinstate (setValues expands "__all__")
          const values = Array.isArray(settings?.[tier])
            ? settings[tier]
            : [];
          const widget = tierWidgets[provider][tier];
          widget.setValues(values);
          widget.render();
        }
      }
    }
    renderCinemaosFilters();
    // After applying saved config, update the install links
    updateManifestUrl();
    void fetchCinemaosStreamOptions();
  } catch (error) {
    console.error("Failed to decode configuration:", error);
  }
});
