// @ts-check
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ConfigError, normalizeSeverity } from "../config/schema.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "..", "..");
export const DEFAULT_RULES_DIR = path.resolve(REPO_ROOT, "skills", "anti-slop", "rules");

const REGEX_SAFE_ESCAPES = new Set("bBdDsSwWnrtfv0123456789xuUcCpPkAZ^$.*+?()[]{}\\|/".split(""));

const FAST_WORD_CLASS = "A-Za-zА-Яа-яЁё0-9_";
const FAST_BOUNDARY_L = `(?<![${FAST_WORD_CLASS}])`;
const FAST_BOUNDARY_R = `(?![${FAST_WORD_CLASS}])`;
const FAST_WORD_BOUNDARY = `(?:(?<=[${FAST_WORD_CLASS}])(?![${FAST_WORD_CLASS}])|(?<![${FAST_WORD_CLASS}])(?=[${FAST_WORD_CLASS}]))`;

const UNICODE_BOUNDARY_L = "(?<![\\p{L}\\p{N}_])";
const UNICODE_BOUNDARY_R = "(?![\\p{L}\\p{N}_])";
const UNICODE_WORD_BOUNDARY = "(?:(?<=[\\p{L}\\p{N}_])(?![\\p{L}\\p{N}_])|(?<![\\p{L}\\p{N}_])(?=[\\p{L}\\p{N}_]))";

function needsUnicodeFlag(pattern, extraFlags) {
  if (extraFlags.includes("u")) return true;
  if (/\\p\{|\\P\{|\\u\{|[\uD800-\uDFFF]/.test(pattern)) return true;
  return false;
}

function hasCharClassUppercaseW(pattern) {
  let inClass = false;
  let classStart = -1;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "\\") {
      if (inClass && pattern[i + 1] === "W") return true;
      i++;
      continue;
    }
    if (ch === "[" && !inClass) {
      inClass = true;
      classStart = i + 1;
    } else if (ch === "]" && inClass) {
      const isLeadingClose = i === classStart || (i === classStart + 1 && pattern[classStart] === "^");
      if (!isLeadingClose) inClass = false;
    }
  }
  return false;
}

/**
 * Конвертирует регулярное выражение из Python-диалекта или JS-строки в быстрый JS RegExp.
 * Для кириллицы/латиницы без \\p{...} избегает медленных Unicode lookbehind-проверок в V8.
 * @param {string} pattern
 * @param {string} extraFlags
 * @returns {RegExp}
 */
export function pyRegexToJs(pattern, extraFlags = "g") {
  let src = pattern;
  let flags = extraFlags.replace(/u/g, "");
  const inlineFlags = src.match(/^\(\?([imsx]+)\)/);
  if (inlineFlags) {
    src = src.slice(inlineFlags[0].length);
    for (const fl of inlineFlags[1]) {
      if (fl === "i" && !flags.includes("i")) flags += "i";
      else if (fl === "m" && !flags.includes("m")) flags += "m";
      else if (fl === "s" && !flags.includes("s")) flags += "s";
    }
  }

  const useUnicode = needsUnicodeFlag(src, "") || hasCharClassUppercaseW(src);
  if (useUnicode && !flags.includes("u")) flags += "u";

  const wordClass = useUnicode ? "\\p{L}\\p{N}_" : FAST_WORD_CLASS;
  const boundL = useUnicode ? UNICODE_BOUNDARY_L : FAST_BOUNDARY_L;
  const boundR = useUnicode ? UNICODE_BOUNDARY_R : FAST_BOUNDARY_R;
  const boundBoth = useUnicode ? UNICODE_WORD_BOUNDARY : FAST_WORD_BOUNDARY;

  let out = "";
  let inClass = false;
  let classStart = -1;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\\") {
      const nxt = src[i + 1] ?? "";
      i++;
      if (!inClass && nxt === "b") {
        const prevChar = i >= 2 ? src[i - 2] : "";
        const nextChar = src[i + 1] ?? "";
        if (/[А-Яа-яЁёA-Za-z]/.test(nextChar) || src.slice(i + 1, i + 3) === "\\w") {
          out += boundL;
        } else if (/[А-Яа-яЁёA-Za-z*]/.test(prevChar) && prevChar !== ")") {
          out += boundR;
        } else {
          out += boundBoth;
        }
      } else if (!inClass && nxt === "A") {
        out += "^";
      } else if (!inClass && nxt === "Z") {
        out += "$";
      } else if (nxt === "w") {
        out += inClass ? wordClass : `[${wordClass}]`;
      } else if (!inClass && nxt === "W") {
        out += `[^${wordClass}]`;
      } else if (inClass && nxt === "W") {
        out += "\\P{L}\\P{N}_";
      } else if (!inClass && !REGEX_SAFE_ESCAPES.has(nxt)) {
        out += nxt;
      } else {
        out += `\\${nxt}`;
      }
      continue;
    }
    if (ch === "[" && !inClass) {
      inClass = true;
      classStart = i + 1;
    } else if (ch === "]" && inClass) {
      const isLeadingClose = i === classStart || (i === classStart + 1 && src[classStart] === "^");
      if (!isLeadingClose) inClass = false;
    }
    out += ch;
  }
  return new RegExp(out, flags);
}

function readUnboundedQuantifierAfter(pattern, idx) {
  if (idx >= pattern.length) return [null, idx];
  const ch = pattern[idx];
  if (ch === "*" || ch === "+") {
    const lazy = pattern[idx + 1] === "?" ? 1 : 0;
    return [ch, idx + 1 + lazy];
  }
  if (ch === "{") {
    const m = pattern.slice(idx).match(/^\{(\d+),(\d*)\}(\??)/);
    if (m) {
      if (m[2] === "") return [m[0], idx + m[0].length];
      return [null, idx + m[0].length];
    }
  }
  return [null, idx];
}

function branchesCanOverlap(branches) {
  if (branches.length < 2) return false;
  const cleaned = branches.map((b) => b.replace(/^\(\?[:=!]/, ""));
  if (new Set(cleaned).size < cleaned.length) return true;
  const leadSignature = (b) => {
    const s = b.trimStart();
    if (!s) return "*empty*";
    if (s.startsWith("\\w") || s.startsWith(".") || s.startsWith("[")) return "*wildcard*";
    if (s.startsWith("\\") && s.length >= 2) return s.slice(0, 2);
    return s[0];
  };
  const sigs = cleaned.map(leadSignature);
  for (let i = 0; i < sigs.length; i++) {
    for (let j = i + 1; j < sigs.length; j++) {
      if (sigs[i] === "*wildcard*" || sigs[j] === "*wildcard*" || sigs[i] === "*empty*" || sigs[j] === "*empty*") return true;
      if (sigs[i] === sigs[j]) return true;
    }
  }
  return false;
}

/**
 * Проверяет регулярное выражение на структурные ReDoS-паттерны:
 * вложенные неограниченные квантификаторы (`(?:(?:a)+)+`, `(a+)+`) и неоднозначную альтернацию (`(a|a)+`).
 * @param {string} pattern
 * @returns {string | null}
 */
export function validateRegexSafety(pattern) {
  const stack = [{ start: 0, hasInnerUnbounded: false, branches: [""], isLookaround: false }];
  let inClass = false;
  let classStart = -1;

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "\\") {
      stack[stack.length - 1].branches[stack[stack.length - 1].branches.length - 1] += pattern.slice(i, i + 2);
      i++;
      continue;
    }
    if (ch === "[" && !inClass) {
      inClass = true;
      classStart = i + 1;
      stack[stack.length - 1].branches[stack[stack.length - 1].branches.length - 1] += ch;
      continue;
    }
    if (inClass) {
      stack[stack.length - 1].branches[stack[stack.length - 1].branches.length - 1] += ch;
      if (ch === "]") {
        const isLeadingClose = i === classStart || (i === classStart + 1 && pattern[classStart] === "^");
        if (!isLeadingClose) inClass = false;
      }
      continue;
    }

    if (ch === "(") {
      const look = pattern.startsWith("(?=", i) || pattern.startsWith("(?!", i) || pattern.startsWith("(?<=", i) || pattern.startsWith("(?<!", i);
      stack.push({ start: i, hasInnerUnbounded: false, branches: [""], isLookaround: look });
      continue;
    }

    if (ch === "|" && stack.length > 1) {
      stack[stack.length - 1].branches.push("");
      continue;
    }

    if (ch === ")" && stack.length > 1) {
      const top = stack.pop();
      if (!top) continue;
      const [outerQuant, nextIdx] = readUnboundedQuantifierAfter(pattern, i + 1);
      if (outerQuant && !top.isLookaround) {
        if (top.hasInnerUnbounded) {
          return "обнаружен вложенный неограниченный квантификатор, возможен ReDoS";
        }
        if (top.branches.length > 1 && branchesCanOverlap(top.branches)) {
          return "обнаружена неоднозначная альтернация под квантификатором, возможен ReDoS";
        }
      }
      const parent = stack[stack.length - 1];
      if ((outerQuant || top.hasInnerUnbounded) && !top.isLookaround) {
        parent.hasInnerUnbounded = true;
      }
      parent.branches[parent.branches.length - 1] += pattern.slice(top.start, nextIdx);
      if (nextIdx > i + 1) i = nextIdx - 1;
      continue;
    }

    // Одиночный квантификатор на атоме внутри текущей группы
    if (ch === "*" || ch === "+" || ch === "{") {
      const [q, qEnd] = readUnboundedQuantifierAfter(pattern, i);
      if (q) {
        stack[stack.length - 1].hasInnerUnbounded = true;
        stack[stack.length - 1].branches[stack[stack.length - 1].branches.length - 1] += q;
        i = qEnd - 1;
        continue;
      }
    }
    stack[stack.length - 1].branches[stack[stack.length - 1].branches.length - 1] += ch;
  }

  return null;
}

/**
 * Компилирует массив JSON-правил.
 * @param {unknown[]} items
 * @param {string} defaultCategory
 * @param {string} defaultPack
 */
export function compileRuleItems(items, defaultCategory = "custom", defaultPack = "core") {
  const loaded = [];
  for (const item of items || []) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new ConfigError(`Ожидался объект правила в категории ${defaultCategory}.`);
    }
    const raw = /** @type {Record<string, any>} */ (item);
    const rid = String(raw.id || "").trim();
    if (!rid) throw new ConfigError(`У правила в категории ${defaultCategory} отсутствует поле id.`);
    const severity = normalizeSeverity(raw.severity ?? "WARN", `правило ${rid}`);
    const rawFlags = raw.flags === undefined ? ["IGNORECASE"] : raw.flags;
    if (!Array.isArray(rawFlags)) {
      throw new ConfigError(`Поле flags у правила ${rid} должно быть массивом.`);
    }
    let flags = "g";
    for (const fl of rawFlags) {
      if (fl === "IGNORECASE") {
        if (!flags.includes("i")) flags += "i";
      } else if (fl === "MULTILINE") {
        if (!flags.includes("m")) flags += "m";
      } else if (fl === "DOTALL") {
        if (!flags.includes("s")) flags += "s";
      } else {
        throw new ConfigError(`Неизвестный флаг ${JSON.stringify(fl)} у правила ${rid}.`);
      }
    }
    if (typeof raw.pattern !== "string" || !raw.pattern) {
      throw new ConfigError(`У правила ${rid} отсутствует непустое поле pattern.`);
    }
    let regex;
    try {
      regex = pyRegexToJs(raw.pattern, flags);
    } catch (err) {
      throw new ConfigError(`Ошибка в regex правила ${rid}: ${err.message}`);
    }
    const rawProfiles = raw.profiles === undefined ? ["article", "landing", "social", "docs", "strict"] : raw.profiles;
    if (!Array.isArray(rawProfiles) || !rawProfiles.every((p) => typeof p === "string")) {
      throw new ConfigError(`Поле profiles у правила ${rid} должно быть массивом строк.`);
    }
    loaded.push({
      id: rid,
      category: raw.category || defaultCategory,
      label: raw.label || rid,
      severity,
      profiles: rawProfiles,
      pattern: raw.pattern,
      regex,
      why: raw.why || "",
      replace_with: raw.replace_with || "",
      pack: raw.pack || defaultPack,
    });
  }
  return loaded;
}

/**
 * Возвращает список доступных JSON-паков правил.
 * @param {string} rulesDir
 */
export function discoverPacks(rulesDir = DEFAULT_RULES_DIR) {
  if (!fs.existsSync(rulesDir) || !fs.statSync(rulesDir).isDirectory()) {
    throw new ConfigError(`Каталог правил не найден: ${rulesDir}`);
  }
  const files = fs.readdirSync(rulesDir).filter((f) => f.endsWith(".json") && !f.endsWith(".schema.json")).sort();
  return files.map((file) => {
    const data = JSON.parse(fs.readFileSync(path.join(rulesDir, file), "utf8"));
    const category = data.category || path.basename(file, ".json");
    const isDefault = data.default !== false;
    const pack = data.pack || (isDefault ? "core" : category);
    return { file, category, pack, default: isDefault, title: data.title || pack };
  });
}

/**
 * Загружает и компилирует правила из каталога JSON-файлов.
 * @param {string} rulesDir
 * @param {Set<string> | null} categories
 * @param {Set<string> | null} packs
 */
export function loadRules(rulesDir = DEFAULT_RULES_DIR, categories = null, packs = null) {
  if (!fs.existsSync(rulesDir) || !fs.statSync(rulesDir).isDirectory()) {
    throw new ConfigError(`Каталог правил не найден: ${rulesDir}`);
  }
  const loadAll = packs !== null && packs.has("all");
  const requestedPacks = packs || new Set();
  const files = fs.readdirSync(rulesDir).filter((f) => f.endsWith(".json") && !f.endsWith(".schema.json")).sort();
  const loaded = [];
  for (const file of files) {
    const data = JSON.parse(fs.readFileSync(path.join(rulesDir, file), "utf8"));
    const category = data.category || path.basename(file, ".json");
    const isDefault = data.default !== false;
    const pack = data.pack || (isDefault ? "core" : category);
    const explicitCat = Boolean(categories && categories.has(category));
    if (!(loadAll || isDefault || requestedPacks.has(pack) || explicitCat)) continue;
    if (categories && !categories.has(category)) continue;
    loaded.push(...compileRuleItems(data.rules || [], category, pack));
  }
  return loaded;
}
