// @ts-check
import path from "node:path";

import { CODE_EXTS, ConfigError, PROFILES, VALID_YO_MODES, compileConfigRegex } from "../config/schema.mjs";
import { parseFrontmatterWithLists } from "../extractors/frontmatter.mjs";
import { CYRILLIC_RX, scanMarkdownLines } from "../extractors/markdown.mjs";
import { UNAMBIGUOUS_E_FOR_YO_MAP } from "./checkers.mjs";

const HIDDEN_STRIP_RX = /[\u00ad\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u206f\ue200-\ue204]|(?<=[A-Za-zА-Яа-яЁё0-9 \t])\u200d|\u200d(?=[A-Za-zА-Яа-яЁё0-9 \t])/gu;
const NARROW_BETWEEN_LETTERS_RX = /(?<=[A-Za-zА-Яа-яЁё])\u202f(?=[A-Za-zА-Яа-яЁё])/g;
const HTML_ENTITIES_FIX = [
  [/&mdash;/g, "—"],
  [/&ndash;/g, "–"],
  [/&laquo;/g, "«"],
  [/&raquo;/g, "»"],
  [/&nbsp;/g, "\u00A0"],
];

/**
 * Точная карта замены корневой «е -> ё» без порчи окончаний (в отличие от слепого lastIndexOf).
 * Каждая запись: [RegExp, yoPrefix] — заменяется только первая группа (основа), флексия остаётся нетронутой.
 * @type {Array<[RegExp, string]>}
 */
const YO_STEM_FIX_RULES = [
  [/^(надежн)([а-яё]+)$/i, "надёжн"],
  [/^(серьезн)([а-яё]+)$/i, "серьёзн"],
  [/^(жестк)([а-яё]+)$/i, "жёстк"],
  [/^(четк)([а-яё]+)$/i, "чётк"],
  [/^(тяжел)(ый|ого|ому|ым|ом|ая|ой|ую|ое|ые|ых|ыми)$/i, "тяжёл"],
  [/^(черн)(ый|ого|ому|ым|ом|ая|ой|ую|ое|ые|ых|ыми)$/i, "чёрн"],
  [/^(отчет)(а|у|ом|е|ы|ов|ам|ами|ах|н[а-яё]*)?$/i, "отчёт"],
  [/^(объем)(а|у|ом|е|ы|ов|ам|ами|ах|н[а-яё]*)?$/i, "объём"],
  [/^(учет)(а|у|ом|е|н[а-яё]*)?$/i, "учёт"],
  [/^(счет)(ом|е|н[а-яё]*)?$/i, "счёт"],
  [/^(подсчет)(а|у|ом|е|ы|ов|ам|ами|ах)?$/i, "подсчёт"],
  [/^(расчет)(а|у|ом|е|ы|ов|ам|ами|ах|н[а-яё]*)?$/i, "расчёт"],
  [/^(разъем)(а|у|ом|е|ы|ов|ам|ами|ах|н[а-яё]*)?$/i, "разъём"],
  [/^(прием)(а|у|ом|е|ы|ов|ам|ами|ах|н[а-яё]*)?$/i, "приём"],
];

const RANGE_UNITS = "дней|дня|день|лет|год|года|гг?\\.|век(?:а|ов)?|вв?\\.|месяц(?:ев|а)?|недел[ьяи]|часов|часа|минут|секунд|слов|знаков|строк|файлов|файл|файла|пунктов|пункт|пункта|раз|раза|человек|команд|проектов|пользователей|млн|млрд|тыс\\.|мс|сек|КБ|МБ|ГБ|ТБ|Мбит|Гбит|экз\\.|шт\\.|чел\\.|руб\\.|долл\\.|евро|тонн|кг|км|см|мм|%|₽|\\$|€";
const UNIT_RANGE_RX = new RegExp(
  `(?<![\\d.,/=+*-])(\\d{1,4})\\s*[-—]\\s*(\\d{1,4})(?=\\s*(?:${RANGE_UNITS})(?![A-Za-zА-Яа-яЁё0-9_]))`,
  "gi",
);
const YEAR_RANGE_RX = /(?<![\d.,/=+*-])((?:19|20)\d{2})\s*[-—]\s*((?:19|20)\d{2})(?![-\d/=]|\.\d)/g;
const MARKED_RANGE_RX = /((?:стр\.|с\.|п\.|пп\.|гл\.|разд\.|ч\.)\s*)(\d{1,4})\s*[-—]\s*(\d{1,4})(?![-\d/=]|\.\d)/gi;
const HTML_MULTILINE_TAG_RX =
  /^<(?:[A-Z][A-Za-z0-9.:-]*|[a-z]+-[a-z0-9-]+|[a-z][a-z0-9]*(?=\s*$|\s+[a-zA-Z_:][a-zA-Z0-9_.:-]*\s*=|\/?>))(?=\s|$|\/?>)/;
const NBSP_PREPS_OR_TOK_RX = /(?<![A-Za-zА-Яа-яЁё0-9_])(в|во|на|с|со|к|ко|у|о|об|и|а|но|не|ни|по|из|за|от|до|для|при|без|под|над|про|№)[ \t]+(?=[A-Za-zА-Яа-яЁё0-9«"(№]|\x00M?TOK\d+\x00)/gi;
const WORD_CYR_RX = /(?<![A-Za-zА-Яа-яЁё0-9_])([А-Яа-я]+)(?![A-Za-zА-Яа-яЁё0-9_])/g;

function preserveCaseReplace(orig, lowerRepl) {
  if (orig.toUpperCase() === orig && orig.toLowerCase() !== orig) return lowerRepl.toUpperCase();
  if (/^[А-ЯЁ]/.test(orig[0])) return lowerRepl[0].toUpperCase() + lowerRepl.slice(1);
  return lowerRepl;
}

function preserveCaseStem(origPrefix, lowerYoPrefix) {
  if (origPrefix.toUpperCase() === origPrefix && origPrefix.toLowerCase() !== origPrefix) {
    return lowerYoPrefix.toUpperCase();
  }
  if (/^[А-ЯЁ]/.test(origPrefix[0])) {
    return lowerYoPrefix[0].toUpperCase() + lowerYoPrefix.slice(1);
  }
  return lowerYoPrefix;
}

function applyYoFix(segment, yoMode) {
  if (yoMode === "forbid") {
    return segment.replace(/ё/g, "е").replace(/Ё/g, "Е");
  }
  if (yoMode === "require") {
    return segment.replace(WORD_CYR_RX, (word) => {
      const rep = UNAMBIGUOUS_E_FOR_YO_MAP[word.toLowerCase()];
      if (rep) return preserveCaseReplace(word, rep);
      for (const [rx, yoPrefix] of YO_STEM_FIX_RULES) {
        const m = word.match(rx);
        if (m) {
          return preserveCaseStem(m[1], yoPrefix) + (m[2] || "");
        }
      }
      return word;
    });
  }
  return segment;
}

/**
 * Заменяет прямые кавычки "..." в русской прозе на «...» и вложенные „...“.
 * Работает со стэкованными токенами (например, "`git push` не работает") и не выворачивает вложенные кавычки.
 * @param {string} text
 * @returns {string}
 */
function replaceRussianQuotes(text) {
  if (!text.includes('"')) return text;
  const quoteIdx = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') quoteIdx.push(i);
  }
  if (quoteIdx.length < 2) return text;

  const isOpener = (idx) => {
    const prev = idx > 0 ? text[idx - 1] : " ";
    const next = idx + 1 < text.length ? text[idx + 1] : "";
    if (!next || /\s/.test(next)) return false;
    return /[\s(\[{«„>—–:*"_-]/.test(prev) || idx === 0;
  };
  const isCloser = (idx) => {
    const prev = idx > 0 ? text[idx - 1] : "";
    const next = idx + 1 < text.length ? text[idx + 1] : " ";
    if (!prev || /\s/.test(prev)) return false;
    return /[\s.,;:!?»")\]—–*_-]/.test(next) || idx === text.length - 1;
  };

  /** @type {Array<{ open: number, close: number, depth: number }>} */
  const stack = [];
  /** @type {Map<number, string>} */
  const replacements = new Map();
  /** @type {Array<[number, number]>} */
  const outerConverted = [];

  for (let qi = 0; qi < quoteIdx.length; qi++) {
    const idx = quoteIdx[qi];
    const prevWasJustOpened = stack.length > 0 && stack[stack.length - 1].open === idx - 1;
    // Не закрываем кавычку на знаке дюйма (например, 27"), если впереди есть закрывающая пара
    const looksLikeInch = stack.length > 0 && idx > 0 && /\d/.test(text[idx - 1]) && qi + 1 < quoteIdx.length && isCloser(quoteIdx[qi + 1]);
    if (looksLikeInch) continue;

    const canClose = !prevWasJustOpened && stack.length > 0 && isCloser(idx);
    const canOpen = isOpener(idx);
    if (canClose && (!canOpen || text[idx - 1] !== " ")) {
      const top = stack.pop();
      if (!top) continue;
      const inner = text.slice(top.open + 1, idx);
      if (top.depth > 1 || CYRILLIC_RX.test(inner)) {
        // Проверяем, не находится ли одиночная кавычка уже внутри готовых «...»
        const beforeSlice = text.slice(0, top.open);
        const insideExistingChevrons = (beforeSlice.match(/«/g) || []).length > (beforeSlice.match(/»/g) || []).length;
        const depth = insideExistingChevrons ? top.depth + 1 : top.depth;
        replacements.set(top.open, depth === 1 ? "«" : "„");
        replacements.set(idx, depth === 1 ? "»" : "“");
        if (depth === 1) outerConverted.push([top.open, idx]);
      }
    } else if (canOpen) {
      stack.push({ open: idx, close: -1, depth: stack.length + 1 });
    } else if (stack.length > 0) {
      const top = stack.pop();
      if (!top) continue;
      const inner = text.slice(top.open + 1, idx);
      if (top.depth > 1 || CYRILLIC_RX.test(inner)) {
        const beforeSlice = text.slice(0, top.open);
        const insideExistingChevrons = (beforeSlice.match(/«/g) || []).length > (beforeSlice.match(/»/g) || []).length;
        const depth = insideExistingChevrons ? top.depth + 1 : top.depth;
        replacements.set(top.open, depth === 1 ? "«" : "„");
        replacements.set(idx, depth === 1 ? "»" : "“");
        if (depth === 1) outerConverted.push([top.open, idx]);
      }
    }
  }

  if (!replacements.size) return text;
  // Если внутри сконвертированной внешней пары «...» уже были «ёлочки», меняем внутренние на „...“
  for (const [oStart, oEnd] of outerConverted) {
    for (let j = oStart + 1; j < oEnd; j++) {
      if (text[j] === "«" && !replacements.has(j)) replacements.set(j, "„");
      else if (text[j] === "»" && !replacements.has(j)) replacements.set(j, "“");
    }
  }
  let out = "";
  for (let i = 0; i < text.length; i++) {
    out += replacements.get(i) ?? text[i];
  }
  return out.replace(/«[ \t]+/g, "«").replace(/[ \t]+»/g, "»").replace(/„[ \t]+/g, "„").replace(/[ \t]+“/g, "“");
}

function maskMultilineProtectedSpans(line, state, isMdx) {
  const mTokens = [];
  const stashM = (s) => {
    const idx = mTokens.length;
    mTokens.push(s);
    return `\x00MTOK${idx}\x00`;
  };
  let out = "";
  let i = 0;
  const n = line.length;

  const scanJsxTagFragment = (startPos) => {
    let p = startPos;
    while (p < n) {
      const c = line[p];
      if (state.jsxQuote) {
        if (c === "\\" && p + 1 < n) { p += 2; continue; }
        if (c === state.jsxQuote) state.jsxQuote = "";
        p++;
        continue;
      }
      if (c === '"' || c === "'") {
        state.jsxQuote = c;
        p++;
        continue;
      }
      if (c === "{") { state.jsxBraceDepth++; p++; continue; }
      if (c === "}") { state.jsxBraceDepth = Math.max(0, state.jsxBraceDepth - 1); p++; continue; }
      if (c === ">" && state.jsxBraceDepth === 0) {
        state.inJsxTag = false;
        return p + 1;
      }
      p++;
    }
    return n;
  };

  while (i < n) {
    if (state.inHtmlComment) {
      const end = line.indexOf("-->", i);
      if (end < 0) {
        out += stashM(line.slice(i));
        break;
      }
      out += stashM(line.slice(i, end + 3));
      state.inHtmlComment = false;
      i = end + 3;
      continue;
    }
    if (state.inJsxComment) {
      const end = line.indexOf("*/}", i);
      if (end < 0) {
        out += stashM(line.slice(i));
        break;
      }
      out += stashM(line.slice(i, end + 3));
      state.inJsxComment = false;
      i = end + 3;
      continue;
    }
    if (state.inJsxTag) {
      const endPos = scanJsxTagFragment(i);
      out += stashM(line.slice(i, endPos));
      i = endPos;
      continue;
    }
    if (line[i] === "`") {
      let ticks = 0;
      while (i + ticks < n && line[i + ticks] === "`") ticks++;
      let closeStart = -1;
      let j = i + ticks;
      while (j < n) {
        if (line[j] !== "`") { j++; continue; }
        let run = 0;
        while (j + run < n && line[j + run] === "`") run++;
        if (run === ticks) { closeStart = j; break; }
        j += run;
      }
      if (closeStart >= 0) {
        out += stashM(line.slice(i, closeStart + ticks));
        i = closeStart + ticks;
        continue;
      }
      out += line.slice(i, i + ticks);
      i += ticks;
      continue;
    }
    if (line.startsWith("<!--", i)) {
      const end = line.indexOf("-->", i + 4);
      if (end < 0) {
        out += stashM(line.slice(i));
        state.inHtmlComment = true;
        break;
      }
      out += stashM(line.slice(i, end + 3));
      i = end + 3;
      continue;
    }
    if (isMdx && line.startsWith("{/*", i)) {
      const end = line.indexOf("*/}", i + 3);
      if (end < 0) {
        out += stashM(line.slice(i));
        state.inJsxComment = true;
        break;
      }
      out += stashM(line.slice(i, end + 3));
      i = end + 3;
      continue;
    }
    if (line[i] === "<") {
      const rest = line.slice(i);
      const isTagOpen = isMdx
        ? /^<[A-Za-z][A-Za-z0-9.:-]*(?=[\s/>]|$)/.test(rest)
        : HTML_MULTILINE_TAG_RX.test(rest);
      if (isTagOpen) {
        state.inJsxTag = true;
        state.jsxQuote = "";
        state.jsxBraceDepth = 0;
        const endPos = scanJsxTagFragment(i + 1);
        out += stashM(line.slice(i, endPos));
        i = endPos;
        continue;
      }
    }
    out += line[i++];
  }
  return { maskedLine: out, mTokens };
}

function protectSegmentsAndFixProse(line, opts) {
  const tokens = [];
  let work = line;
  const stash = (m) => {
    const idx = tokens.length;
    tokens.push(m);
    return `\x00TOK${idx}\x00`;
  };

  // Защищаем инлайн-код (включая многобэктиковый), формулы, комментарии, ссылки, URL и XML/JSX теги
  work = work.replace(/(`+)([^\n]*?)\1/g, stash);
  work = work.replace(/<!--[\s\S]*?-->|\{\/\*[\s\S]*?\*\/\}/g, stash);
  work = work.replace(/(?<!\$)\$(?!\s)(?:[^$\n`]|\\\$)+(?<!\s)\$(?!\$)/g, stash);
  work = work.replace(/\]\((?:[^()\n]|\([^()\n]*\))*\)(?:\{[^{}\n]+\})?/g, stash);
  work = work.replace(/https?:\/\/\S+/g, stash);
  work = work.replace(/<\/?[A-Za-z][^>\n]*>/g, stash);

  if (opts.yoMode) work = applyYoFix(work, opts.yoMode);

  // Удаление невидимых символов и замена узкого пробела между буквами
  work = work.replace(HIDDEN_STRIP_RX, "");
  work = work.replace(NARROW_BETWEEN_LETTERS_RX, " ");

  // HTML-сущности
  for (const [rx, rep] of HTML_ENTITIES_FIX) work = work.replace(rx, rep);

  if (opts.fixTypography !== false) {
    // Многоточие и лишние пробелы перед пунктуацией
    work = work.replace(/(?<!\.)\.\.\.(?!\.)/g, "…");
    work = work.replace(/([А-Яа-яЁёA-Za-z0-9»)])[ \t]+([.,;:!?])(?=$|[\s»")\]\x00])/g, "$1$2");

    // Процент слитно и сокращения с пробелом
    work = work.replace(/(\d)[ \t]+%/g, "$1%");
    work = work.replace(/(?<![А-Яа-яЁёA-Za-z0-9_.])(т)\.(д|п)\.(?![А-Яа-яЁёA-Za-z0-9_])/gi, "$1. $2.");

    // Прямые кавычки -> «...» и вложенные „...“
    work = replaceRussianQuotes(work);

    const leadMatch = work.match(/^(\s*(?:[-*+]|\d+\.)\s+|\s*>\s*|\s*#{1,6}\s+|\s+)/);
    const lead = leadMatch ? leadMatch[0] : "";
    let bodyPart = work.slice(lead.length);

    // Короткое тире для диапазонов ДО замены длинного тире и без поломки математики/ISO-дат
    bodyPart = bodyPart.replace(YEAR_RANGE_RX, "$1–$2");
    bodyPart = bodyPart.replace(MARKED_RANGE_RX, "$1$2–$3");
    bodyPart = bodyPart.replace(UNIT_RANGE_RX, "$1–$2");

    // Длинное тире (защищаем вычитание вида "5 - 3 = 2" или выражения между числами; при keepDoubleDash сохраняем "--")
    bodyPart = bodyPart.replace(/(\S)[ \t]+(--|-)([ \t]+)(\S)/g, (full, left, dash, sp, right, offset, whole) => {
      if (dash === "--" && opts.keepDoubleDash) return full;
      const beforeDigit = /\d$/.test(left);
      const afterDigit = /^\d/.test(right);
      if (beforeDigit && afterDigit) return full;
      if (afterDigit && /=/.test(whole.slice(offset, offset + 24))) return full;
      return `${left}${opts.nbsp ? "\u00A0" : " "}—${sp}${right}`;
    });

    if (opts.nbsp) {
      bodyPart = bodyPart.replace(/[ \t]+—/g, "\u00A0—");
      const applyNbsp = (txt) =>
        txt.replace(NBSP_PREPS_OR_TOK_RX, (full, prep, offset, whole) => {
          const after = whole.slice(offset + full.length);
          const tokMatch = after.match(/^\x00(M)?TOK(\d+)\x00/);
          if (tokMatch) {
            const pool = tokMatch[1] ? (opts.mTokens || []) : tokens;
            const tokVal = pool[Number(tokMatch[2])] || "";
            if (!/^[`$"«(A-Za-zА-Яа-яЁё0-9№]/.test(tokVal)) return full;
          }
          return `${prep}\u00A0`;
        });
      bodyPart = applyNbsp(applyNbsp(bodyPart));
    }

    if (!/^\s*\|/.test(line)) {
      bodyPart = bodyPart.replace(/ {2,}/g, " ");
    }
    work = lead + bodyPart;
  }

  return work.replace(/\x00TOK(\d+)\x00/g, (_, idx) => tokens[Number(idx)]);
}

/**
 * Безопасно исправляет русскую типографику, скрытые Unicode-символы, сущности и политику «ё» в Markdown/plain-text.
 * Не затрагивает код-блоки, инлайн-код, формулы, URL и YAML frontmatter.
 * @param {string} text
 * @param {{ path?: string, profile?: string, yoMode?: string, ignoreQuotes?: boolean, codeTags?: string[], quoteTags?: string[], skipLinePatterns?: Array<string | RegExp>, fixTypography?: boolean, nbsp?: boolean, keepDoubleDash?: boolean }} opts
 * @returns {{ text: string, changed: boolean, changes: Array<{ line: number, before: string, after: string }> }}
 */
export function fixTypography(text, opts = {}) {
  const profile = opts.profile || "article";
  if (!(profile in PROFILES)) {
    throw new ConfigError(`Неизвестный профиль ${JSON.stringify(profile)}: выберите ${Object.keys(PROFILES).join(", ")}.`);
  }
  const yoMode = opts.yoMode ?? PROFILES[profile].yo;
  if (!VALID_YO_MODES.has(yoMode)) {
    throw new ConfigError(`Некорректное значение yoMode=${JSON.stringify(yoMode)}.`);
  }
  const filePath = opts.path || "<stdin>";
  const ext = filePath === "<stdin>" ? ".md" : path.extname(filePath).toLowerCase();
  if (CODE_EXTS.has(ext) || [".json", ".yaml", ".yml"].includes(ext)) {
    return { text, changed: false, changes: [] };
  }

  const lineEnding = text.includes("\r\n") ? "\r\n" : "\n";
  const hasBom = text.startsWith("\ufeff");
  const clean = text.replace(/^\ufeff/, "");
  const lines = clean.split(/\r\n|\r|\n/);
  const [, bodyStart] = parseFrontmatterWithLists(lines);
  const compiledSkipPatterns = (opts.skipLinePatterns || []).map((pat) =>
    pat instanceof RegExp ? pat : compileConfigRegex(String(pat), "i", "skip_line_patterns"),
  );
  const scanned = scanMarkdownLines(lines, bodyStart, {
    isMdx: ext === ".mdx",
    ignoreQuotes: Boolean(opts.ignoreQuotes),
    codeTags: opts.codeTags,
    quoteTags: opts.quoteTags,
    skipLinePatterns: compiledSkipPatterns,
  });
  const proseLineSet = new Set();
  for (const entry of scanned) {
    if (!entry.inFence && !entry.inMath && !entry.inCodeTag && !entry.inQuote && !entry.inIndentedCode && !entry.isBlank) {
      if (CYRILLIC_RX.test(entry.proseRaw) || /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ue200-\ue204]|&(mdash|ndash|laquo|raquo|nbsp);/.test(entry.raw)) {
        proseLineSet.add(entry.lineNo);
      }
    }
  }

  const outLines = [...lines];
  const changes = [];
  const state = { inHtmlComment: false, inJsxComment: false, inJsxTag: false, jsxQuote: "", jsxBraceDepth: 0 };
  const isMdx = ext === ".mdx";
  for (let idx = 0; idx < scanned.length; idx++) {
    const entry = scanned[idx];
    const lineNo = entry.lineNo;
    if (entry.inFence || entry.inMath || entry.inCodeTag || entry.inIndentedCode) continue;
    const orig = lines[lineNo - 1];
    const { maskedLine, mTokens } = maskMultilineProtectedSpans(orig, state, isMdx);
    if (!proseLineSet.has(lineNo)) continue;
    const fixedMasked = protectSegmentsAndFixProse(maskedLine, {
      yoMode,
      fixTypography: opts.fixTypography !== false,
      nbsp: Boolean(opts.nbsp),
      keepDoubleDash: Boolean(opts.keepDoubleDash),
      mTokens,
    });
    const fixed = fixedMasked.replace(/\x00MTOK(\d+)\x00/g, (_, k) => mTokens[Number(k)]);
    if (fixed !== orig) {
      outLines[lineNo - 1] = fixed;
      changes.push({ line: lineNo, before: orig, after: fixed });
    }
  }

  const outText = (hasBom ? "\ufeff" : "") + outLines.join(lineEnding);
  return {
    text: outText,
    changed: outText !== text,
    changes,
  };
}
