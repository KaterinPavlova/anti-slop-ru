// @ts-check
import fs from "node:fs";
import path from "node:path";

/** Ошибка конфигурации или аргументов CLI (код выхода 2). */
export class ConfigError extends Error {}

export const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  ".next",
  "dist",
  "build",
  "target",
  ".venv",
  "__pycache__",
  ".pytest_cache",
  ".claude",
  ".codex",
  ".agents",
  ".cursor",
  ".opencode",
]);

export const SUPPORTED_EXTS = new Set([
  ".md",
  ".markdown",
  ".mdx",
  ".txt",
  ".tsx",
  ".jsx",
  ".ts",
  ".mts",
  ".cts",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".yaml",
  ".yml",
]);

export const CODE_EXTS = new Set([".tsx", ".jsx", ".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"]);

/** Наборы правил антислопа, подключаемые в CLI/хуках по умолчанию (без grammar). */
export const DEFAULT_CLI_PACKS = ["infostyle", "marketing", "taste", "ai-tech"];

/** Встроенные универсальные профили проверки текста. */
export const PROFILES = {
  article: { yo: "mixed", semicolon: "ignore", lists: "ignore", stars: false, plainText: false, strictExit: false },
  landing: { yo: "mixed", semicolon: "ignore", lists: "ignore", stars: false, plainText: false, strictExit: false },
  social: { yo: "ignore", semicolon: "ignore", lists: "ignore", stars: false, plainText: true, strictExit: false },
  docs: { yo: "mixed", semicolon: "ignore", lists: "ignore", stars: false, plainText: false, strictExit: false },
  strict: { yo: "mixed", semicolon: "ignore", lists: "ignore", stars: false, plainText: false, strictExit: true },
};

export const VALID_YO_MODES = new Set(["ignore", "mixed", "forbid", "require"]);
export const VALID_SEMI_MODES = new Set(["ignore", "warn", "error"]);
export const VALID_LIST_MODES = new Set(["ignore", "sentences", "no-period", "strict"]);

const KNOWN_CONFIG_KEYS = new Set([
  "$schema",
  "extends",
  "profile",
  "packs",
  "yo",
  "semicolon",
  "lists",
  "stars",
  "plain_text",
  "keep_double_dash",
  "max_chars",
  "chunk_separator",
  "comment_separator",
  "jsx_text_attrs",
  "code_tags",
  "quote_tags",
  "skip_line_patterns",
  "caps_max_words",
  "ignore_quotes",
  "ignore_inline_quotes",
  "ignore_rules",
  "ignore_words",
  "ignore_phrases",
  "ignore_paths",
  "rules_severity",
  "error_rules",
  "warn_rules",
  "cluster_threshold",
  "custom_rules",
  "integrations",
]);

/**
 * Нормализует уровень серьезности правила.
 * @param {unknown} raw
 * @param {string} context
 * @param {boolean} allowOff
 * @returns {"ERROR" | "WARN" | "OFF"}
 */
export function normalizeSeverity(raw, context, allowOff = false) {
  const val = String(raw ?? "WARN").trim().toUpperCase();
  const allowed = allowOff ? ["ERROR", "WARN", "OFF"] : ["ERROR", "WARN"];
  if (!allowed.includes(val)) {
    const opts = allowOff ? "ERROR, WARN или OFF" : "ERROR или WARN";
    throw new ConfigError(`Некорректное значение severity=${JSON.stringify(raw)} (${context}): ожидается ${opts}.`);
  }
  return /** @type {"ERROR" | "WARN" | "OFF"} */ (val);
}

/**
 * Компилирует пользовательский regex из конфига/CLI, выбрасывая ConfigError при синтаксической ошибке.
 * @param {string} pattern
 * @param {string} flags
 * @param {string} context
 * @returns {RegExp}
 */
export function compileConfigRegex(pattern, flags = "", context = "pattern") {
  try {
    return new RegExp(pattern, flags);
  } catch (err) {
    throw new ConfigError(`Некорректное регулярное выражение (${context}): ${err.message}`);
  }
}

/**
 * Линейный NFA-матчер glob-шаблонов без экспоненциального бэктрекинга.
 * @param {string} glob
 * @param {string} text
 * @returns {boolean}
 */
export function globMatch(glob, text) {
  let norm = glob.replace(/\*{2,}/g, "**");
  while (norm.includes("/**/**/")) norm = norm.replace("/**/**/", "/**/");

  const toks = [];
  for (let i = 0; i < norm.length;) {
    if (norm.startsWith("/**/", i)) {
      toks.push(["LIT", "/"], ["LEAD", ""]);
      i += 4;
    } else if (norm.startsWith("**/", i)) {
      toks.push(["LEAD", ""]);
      i += 3;
    } else if (norm.startsWith("/**", i)) {
      toks.push(["TAIL", ""]);
      i += 3;
    } else if (norm.startsWith("**", i)) {
      toks.push(["ANY", ""]);
      i += 2;
    } else if (norm[i] === "*") {
      toks.push(["STAR", ""]);
      i += 1;
    } else if (norm[i] === "?") {
      toks.push(["Q", ""]);
      i += 1;
    } else {
      toks.push(["LIT", norm[i]]);
      i += 1;
    }
  }

  const eps = [];
  const trans = [];
  const newNode = () => {
    const idx = eps.length;
    eps.push([]);
    trans.push(null);
    return idx;
  };

  const start = newNode();
  let cur = start;
  for (const [kind, val] of toks) {
    if (kind === "LIT") {
      const nxt = newNode();
      trans[cur] = ["LIT", val, nxt];
      cur = nxt;
    } else if (kind === "Q") {
      const nxt = newNode();
      trans[cur] = ["NON_SLASH", "", nxt];
      cur = nxt;
    } else if (kind === "STAR") {
      const nxt = newNode();
      eps[cur].push(nxt);
      trans[cur] = ["NON_SLASH", "", cur];
      cur = nxt;
    } else if (kind === "ANY") {
      const nxt = newNode();
      eps[cur].push(nxt);
      trans[cur] = ["ANY", "", cur];
      cur = nxt;
    } else if (kind === "LEAD") {
      const nxt = newNode();
      const anyNode = newNode();
      const slashNode = newNode();
      eps[cur].push(nxt, anyNode);
      trans[anyNode] = ["ANY", "", anyNode];
      eps[anyNode].push(slashNode);
      trans[slashNode] = ["LIT", "/", nxt];
      cur = nxt;
    } else if (kind === "TAIL") {
      const nxt = newNode();
      const tailAny = newNode();
      eps[cur].push(nxt);
      trans[cur] = ["LIT", "/", tailAny];
      eps[tailAny].push(nxt);
      trans[tailAny] = ["ANY", "", tailAny];
      cur = nxt;
    }
  }

  const accept = cur;
  const closure = (initial) => {
    const res = new Set(initial);
    const stack = [...initial];
    while (stack.length) {
      const node = stack.pop();
      for (const nb of eps[node]) {
        if (!res.has(nb)) {
          res.add(nb);
          stack.push(nb);
        }
      }
    }
    return res;
  };

  let states = closure([start]);
  for (const ch of text) {
    const nxtSet = new Set();
    for (const s of states) {
      const tr = trans[s];
      if (!tr) continue;
      const [tKind, tVal, target] = tr;
      if (tKind === "ANY" || (tKind === "NON_SLASH" && ch !== "/") || (tKind === "LIT" && ch === tVal)) {
        nxtSet.add(target);
      }
    }
    states = closure(nxtSet);
    if (!states.size) return false;
  }
  return states.has(accept);
}

/**
 * Безопасный realpath без падения на несуществующем пути.
 * @param {string} p
 * @returns {string}
 */
export function safeRealpath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

/**
 * Проверяет, исключен ли файл по ignore_paths конфига.
 * @param {string} filePath
 * @param {string | null} cfgRoot
 * @param {string[]} patterns
 * @returns {boolean}
 */
export function isIgnoredPath(filePath, cfgRoot, patterns) {
  const base = path.basename(filePath);
  if (base === ".antislop.json") return true;
  if (!patterns.length) return false;
  const resolved = safeRealpath(filePath);
  let rel = filePath.replace(/\\/g, "/");
  if (cfgRoot) {
    const relFromRoot = path.relative(safeRealpath(cfgRoot), resolved);
    if (relFromRoot && !relFromRoot.startsWith("..") && !path.isAbsolute(relFromRoot)) {
      rel = relFromRoot.replace(/\\/g, "/");
    }
  }
  return patterns.some((p) => globMatch(p, rel) || globMatch(p, base));
}

function readRawConfigJson(filePath) {
  let data;
  try {
    const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    data = JSON.parse(raw);
  } catch (err) {
    throw new ConfigError(`Ошибка JSON в конфиге ${filePath}: ${err.message}`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new ConfigError(`Конфиг ${filePath} должен быть JSON-объектом.`);
  }
  return data;
}

function mergeConfigLayers(parentCfg, childCfg) {
  const merged = { ...parentCfg, ...childCfg };
  const mergeLists = [
    "ignore_rules",
    "ignore_words",
    "ignore_phrases",
    "ignore_paths",
    "error_rules",
    "warn_rules",
    "jsx_text_attrs",
    "code_tags",
    "quote_tags",
    "skip_line_patterns",
  ];
  for (const listKey of mergeLists) {
    if (Array.isArray(parentCfg[listKey]) || Array.isArray(childCfg[listKey])) {
      merged[listKey] = [...(parentCfg[listKey] || []), ...(childCfg[listKey] || [])];
    }
  }
  if (parentCfg.rules_severity || childCfg.rules_severity) {
    merged.rules_severity = { ...(parentCfg.rules_severity || {}), ...(childCfg.rules_severity || {}) };
  }
  if (Array.isArray(parentCfg.custom_rules) || Array.isArray(childCfg.custom_rules)) {
    merged.custom_rules = [...(parentCfg.custom_rules || []), ...(childCfg.custom_rules || [])];
  }
  delete merged.extends;
  return merged;
}

function resolveExtends(cfgData, cfgFilePath, visited = new Set()) {
  if (!cfgData.extends) return cfgData;
  if (typeof cfgData.extends !== "string" || !cfgData.extends.trim()) {
    throw new ConfigError(`Поле extends в ${cfgFilePath} должно быть строкой с путем к базовому конфигу.`);
  }
  const absSelf = safeRealpath(cfgFilePath);
  if (visited.has(absSelf)) {
    throw new ConfigError(`Цикл наследования extends в конфиге ${cfgFilePath}.`);
  }
  visited.add(absSelf);
  const parentPath = path.resolve(path.dirname(absSelf), cfgData.extends);
  if (!fs.existsSync(parentPath)) {
    throw new ConfigError(`Базовый конфиг из extends не найден: ${parentPath} (указан в ${cfgFilePath}).`);
  }
  const rawParent = readRawConfigJson(parentPath);
  const resolvedParent = resolveExtends(rawParent, parentPath, visited);
  return mergeConfigLayers(resolvedParent, cfgData);
}

/**
 * Ищет ближайший .antislop.json вверх до корня git-репозитория.
 * Поддерживает явное наследование через поле `"extends"`.
 * @param {string} startDir
 * @param {string | null} explicitPath
 * @returns {[Record<string, any>, string | null, string | null]}
 */
export function findConfig(startDir, explicitPath = null) {
  if (explicitPath) {
    if (!fs.existsSync(explicitPath)) throw new ConfigError(`Конфиг не найден: ${explicitPath}`);
    const absPath = path.resolve(explicitPath);
    const data = resolveExtends(readRawConfigJson(absPath), absPath);
    return [data, safeRealpath(path.dirname(absPath)), absPath];
  }
  let cur = path.resolve(startDir);
  while (true) {
    const cand = path.join(cur, ".antislop.json");
    if (fs.existsSync(cand)) {
      const data = resolveExtends(readRawConfigJson(cand), cand);
      return [data, safeRealpath(cur), cand];
    }
    if (fs.existsSync(path.join(cur, ".git"))) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return [{}, null, null];
}

/**
 * Проверяет структуру конфига .antislop.json и возвращает список предупреждений.
 * @param {Record<string, any>} cfgData
 * @param {string} sourceLabel
 * @returns {string[]}
 */
export function validateConfigData(cfgData, sourceLabel = ".antislop.json") {
  const warnings = [];
  for (const key of Object.keys(cfgData)) {
    if (!KNOWN_CONFIG_KEYS.has(key)) {
      warnings.push(`Неизвестное поле "${key}" в ${sourceLabel}.`);
    }
  }
  if (cfgData.profile !== undefined && !(String(cfgData.profile) in PROFILES)) {
    throw new ConfigError(`Неизвестный профиль ${JSON.stringify(cfgData.profile)} в ${sourceLabel}.`);
  }
  if (cfgData.yo !== undefined && !VALID_YO_MODES.has(String(cfgData.yo))) {
    throw new ConfigError(`Некорректное значение yo=${JSON.stringify(cfgData.yo)} в ${sourceLabel}.`);
  }
  if (cfgData.semicolon !== undefined && !VALID_SEMI_MODES.has(String(cfgData.semicolon))) {
    throw new ConfigError(`Некорректное значение semicolon=${JSON.stringify(cfgData.semicolon)} в ${sourceLabel}.`);
  }
  if (cfgData.lists !== undefined && !VALID_LIST_MODES.has(String(cfgData.lists))) {
    throw new ConfigError(`Некорректное значение lists=${JSON.stringify(cfgData.lists)} в ${sourceLabel}.`);
  }
  for (const boolKey of ["stars", "plain_text", "keep_double_dash", "ignore_quotes", "ignore_inline_quotes"]) {
    if (cfgData[boolKey] !== undefined && typeof cfgData[boolKey] !== "boolean") {
      throw new ConfigError(`Поле ${boolKey} в ${sourceLabel} должно быть boolean.`);
    }
  }
  for (const rxKey of ["chunk_separator", "comment_separator"]) {
    if (cfgData[rxKey] !== undefined && cfgData[rxKey] !== null) {
      if (typeof cfgData[rxKey] !== "string") throw new ConfigError(`Поле ${rxKey} в ${sourceLabel} должно быть строкой regex.`);
      compileConfigRegex(cfgData[rxKey], "i", `${sourceLabel}:${rxKey}`);
    }
  }
  if (cfgData.skip_line_patterns !== undefined) {
    if (!Array.isArray(cfgData.skip_line_patterns)) {
      throw new ConfigError(`Поле skip_line_patterns в ${sourceLabel} должно быть массивом строк.`);
    }
    for (const pat of cfgData.skip_line_patterns) {
      compileConfigRegex(String(pat), "i", `${sourceLabel}:skip_line_patterns`);
    }
  }
  return warnings;
}

function requireStrList(cfgData, key) {
  const val = cfgData[key];
  if (val === undefined || val === null) return [];
  if (!Array.isArray(val)) {
    throw new ConfigError(`Поле ${key} в .antislop.json должно быть массивом.`);
  }
  return val.map((x) => String(x).trim()).filter(Boolean);
}

/**
 * Собирает итоговые параметры проверки из конфига и CLI-флагов.
 * @param {Record<string, any>} cfgData
 * @param {Record<string, any>} args
 * @param {Set<string>} cliIgnoreRules
 * @param {Set<string>} cliErrorRules
 * @param {Set<string>} cliWarnRules
 * @param {Set<string> | null} cliPacks
 */
export function parseConfigSettings(cfgData, args = {}, cliIgnoreRules = new Set(), cliErrorRules = new Set(), cliWarnRules = new Set(), cliPacks = null) {
  const profile = args.profile || String(cfgData.profile || "article");
  if (!(profile in PROFILES)) {
    throw new ConfigError(`Неизвестный профиль ${JSON.stringify(profile)} в конфиге: выберите ${Object.keys(PROFILES).join(", ")}.`);
  }
  const yoMode = args.yo || cfgData.yo;
  if (yoMode !== undefined && !VALID_YO_MODES.has(yoMode)) {
    throw new ConfigError(`Некорректное значение yo=${JSON.stringify(yoMode)}: выберите ignore, mixed, forbid или require.`);
  }
  const semiMode = args.semicolon || cfgData.semicolon;
  if (semiMode !== undefined && !VALID_SEMI_MODES.has(semiMode)) {
    throw new ConfigError(`Некорректное значение semicolon=${JSON.stringify(semiMode)}: выберите ignore, warn или error.`);
  }
  const listsMode = args.lists || cfgData.lists;
  if (listsMode !== undefined && !VALID_LIST_MODES.has(listsMode)) {
    throw new ConfigError(`Некорректное значение lists=${JSON.stringify(listsMode)}: выберите ignore, sentences, no-period или strict.`);
  }

  let maxChars = args.maxChars;
  if (maxChars === undefined && cfgData.max_chars !== undefined && cfgData.max_chars !== null) {
    if (typeof cfgData.max_chars !== "number" || !Number.isInteger(cfgData.max_chars) || cfgData.max_chars < 0) {
      throw new ConfigError(`Некорректное значение max_chars=${JSON.stringify(cfgData.max_chars)}: ожидается целое число >= 0.`);
    }
    maxChars = cfgData.max_chars;
  }

  let effPacks = new Set(DEFAULT_CLI_PACKS);
  if (cliPacks !== null) effPacks = new Set(cliPacks);
  else if (cfgData.packs !== undefined && cfgData.packs !== null) {
    if (!Array.isArray(cfgData.packs)) {
      throw new ConfigError("Поле packs в .antislop.json должно быть массивом.");
    }
    effPacks = new Set(cfgData.packs.map((x) => String(x).trim()).filter(Boolean));
  }

  const ignoreRules = new Set(requireStrList(cfgData, "ignore_rules"));
  for (const r of cliIgnoreRules) ignoreRules.add(r);

  const overrides = {};
  if (cfgData.rules_severity !== undefined) {
    if (!cfgData.rules_severity || typeof cfgData.rules_severity !== "object" || Array.isArray(cfgData.rules_severity)) {
      throw new ConfigError("Поле rules_severity в .antislop.json должно быть объектом.");
    }
    for (const [rid, lvl] of Object.entries(cfgData.rules_severity)) {
      overrides[rid] = normalizeSeverity(lvl, `rules_severity[${rid}]`, true);
    }
  }
  for (const rid of requireStrList(cfgData, "error_rules")) overrides[rid] = "ERROR";
  for (const rid of requireStrList(cfgData, "warn_rules")) overrides[rid] = "WARN";
  for (const rid of cliErrorRules) overrides[rid] = "ERROR";
  for (const rid of cliWarnRules) overrides[rid] = "WARN";

  const cliCluster = args.clusterThreshold !== undefined ? args.clusterThreshold : (args.clusterStrict ? 3 : undefined);
  const rawCluster = cliCluster !== undefined ? cliCluster : cfgData.cluster_threshold;
  let clusterThreshold = null;
  if (rawCluster !== undefined && rawCluster !== null) {
    if (typeof rawCluster !== "number" || !Number.isInteger(rawCluster) || rawCluster < 2) {
      throw new ConfigError(`Некорректное значение cluster_threshold=${JSON.stringify(rawCluster)}: ожидается целое число >= 2.`);
    }
    clusterThreshold = rawCluster;
  }

  const capsRaw = args.capsMaxWords !== undefined ? args.capsMaxWords : cfgData.caps_max_words;
  let capsMaxWords = 2;
  if (capsRaw !== undefined && capsRaw !== null) {
    if (typeof capsRaw !== "number" || !Number.isInteger(capsRaw) || capsRaw < 0) {
      throw new ConfigError(`Некорректное значение caps_max_words=${JSON.stringify(capsRaw)}: ожидается целое число >= 0.`);
    }
    capsMaxWords = capsRaw;
  }

  const rawChunkSep = args.chunkSeparator ?? cfgData.chunk_separator;
  const rawCommentSep = args.commentSeparator ?? cfgData.comment_separator;
  if (rawChunkSep) compileConfigRegex(String(rawChunkSep), "i", "chunk_separator");
  if (rawCommentSep) compileConfigRegex(String(rawCommentSep), "i", "comment_separator");

  const skipLinePatterns = [
    ...requireStrList(cfgData, "skip_line_patterns"),
    ...(args.skipLinePatterns || []),
  ];
  for (const pat of skipLinePatterns) compileConfigRegex(pat, "i", "skip_line_patterns");

  const jsxTextAttrs = [
    ...requireStrList(cfgData, "jsx_text_attrs"),
    ...(args.jsxTextAttrs || []),
  ];

  let integrations = {};
  if (cfgData.integrations !== undefined) {
    if (!cfgData.integrations || typeof cfgData.integrations !== "object" || Array.isArray(cfgData.integrations)) {
      throw new ConfigError("Поле integrations в .antislop.json должно быть объектом.");
    }
    integrations = cfgData.integrations;
  }

  if (cfgData.keep_double_dash !== undefined && typeof cfgData.keep_double_dash !== "boolean") {
    throw new ConfigError(`Поле keep_double_dash в .antislop.json должно быть boolean.`);
  }

  return {
    profile,
    packs: effPacks,
    yoMode,
    semiMode,
    listsMode,
    starsMode: args.stars ?? cfgData.stars,
    plainMode: args.plainText ?? cfgData.plain_text,
    keepDoubleDash: args.keepDoubleDash ?? cfgData.keep_double_dash ?? false,
    maxChars,
    chunkSeparator: rawChunkSep ? String(rawChunkSep) : null,
    commentSeparator: rawCommentSep ? String(rawCommentSep) : null,
    jsxTextAttrs,
    codeTags: requireStrList(cfgData, "code_tags"),
    quoteTags: [
      ...requireStrList(cfgData, "quote_tags"),
      ...(args.quoteTags || []),
    ],
    skipLinePatterns,
    capsMaxWords,
    ignoreQuotes: args.ignoreQuotes ?? cfgData.ignore_quotes,
    ignoreInlineQuotes: args.ignoreInlineQuotes ?? cfgData.ignore_inline_quotes,
    ignoreRules,
    ignoreWords: [
      ...requireStrList(cfgData, "ignore_words"),
      ...requireStrList(cfgData, "ignore_phrases"),
      ...(args.ignoreWord || []),
    ],
    ignorePaths: requireStrList(cfgData, "ignore_paths"),
    severityOverrides: overrides,
    clusterThreshold,
    integrations,
  };
}
