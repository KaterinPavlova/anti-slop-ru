// @ts-check

export const CYRILLIC_RX = /[А-Яа-яЁё]/;
export const URL_RX = /\]\((?:[^()\n]|\([^()\n]*\))*\)|https?:\/\/\S+/g;
// Поддерживаем опциональный суффикс атрибутов Pandoc / markdown-it-attrs: [text](url){width=200px}
export const LINK_URL_ONLY_RX = /\]\((?:[^()\n]|\([^()\n]*\))*\)(?:\{[^{}\n]+\})?/g;
export const MD_IMAGE_RX = /!\[[^\[\]\n]*\]\((?:[^()\n]|\([^()\n]*\))*\)(?:\{[^{}\n]+\})?/g;
export const BARE_URL_RX = /https?:\/\/\S+/g;
export const INLINE_CODE_RX = /`[^`\n]+`/g;
export const INLINE_MATH_RX = /(?<!\$)\$(?!\s)(?:[^$\n`]|\\\$)+(?<!\s)\$(?!\$)/g;
export const MATH_FENCE_RX = /^\$\$/;
export const HTML_COMMENT_RX = /<!--[\s\S]*?-->/g;
export const JSX_COMMENT_RX = /\{\/\*[\s\S]*?\*\/\}/g;
export const ANTISLOP_COMMENT_RX = /<!--\s*antislop:[^>]*-->|\{\/\*\s*antislop:.*?\*\/\}|\/\/\s*antislop:[^\n]*/gi;
export const ANTISLOP_DIRECTIVE_RX = /(?:<!--|\{\/\*|\/\/)\s*antislop:(ignore-next-line|ignore-start|ignore-end|ignore)(?:\s+(.*?))?(?:-->|\*\/\}|$)/gi;
export const LIST_ITEM_RX = /^\s*(?:[-*+]|\d+\.)\s+(.*)$/;
export const CHUNK_SEP_RX = /^[ \t]*---[ \t]*$/;

export const DEFAULT_CODE_TAGS = ["pre", "script", "style", "CodeBlock"];
export const DEFAULT_QUOTE_TAGS = ["blockquote"];
export const DEFAULT_JSX_TEXT_ATTRS = ["title", "subtitle", "description", "summary", "excerpt", "alt", "label", "placeholder"];

const INLINE_FORMAT_TAG_RX = /<\/?(?:strong|em|b|i|span|mark|u|s|small|sub|sup|a|Link)\b[^>]*>/gi;
export const JSX_TAG_STRIP_RX = /<\/?[A-Za-z][A-Za-z0-9:-]*(?:\s+[^>\n]*)?\/?>|<\/?[A-Za-z][^>\n]*>/g;
const INLINE_CHEVRON_QUOTE_RX = /«[^»\n]+»/g;
const DATA_URI_RX = /\bdata:[a-z0-9.+-]+\/[a-z0-9.+-]+(?:;[a-z0-9=.+-]+)*(?:;base64)?,[A-Za-z0-9+/=%_-]*/gi;
const HTML_IMG_TAG_RX = /<img\b([^>]*)>/gi;
const HTML_ALT_ATTR_RX = /\balt=["']([^"']*)["']/i;

export function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Заменяет все инлайн-код блоки (`...`, ``...``, ```...```) по правилам CommonMark.
 * @param {string} text
 * @param {string} replacement
 * @returns {string}
 */
export function replaceInlineCodeSpans(text, replacement = " ") {
  if (!text.includes("`")) return text;
  let out = "";
  let i = 0;
  const n = text.length;
  while (i < n) {
    if (text[i] !== "`") {
      const next = text.indexOf("`", i);
      if (next < 0) {
        out += text.slice(i);
        break;
      }
      out += text.slice(i, next);
      i = next;
      continue;
    }
    let ticks = 0;
    while (i + ticks < n && text[i + ticks] === "`") ticks++;
    let closeStart = -1;
    let j = i + ticks;
    while (j < n) {
      if (text[j] !== "`") {
        j++;
        continue;
      }
      let run = 0;
      while (j + run < n && text[j + run] === "`") run++;
      if (run === ticks) {
        closeStart = j;
        break;
      }
      j += run;
    }
    if (closeStart >= 0) {
      const span = text.slice(i, closeStart + ticks);
      if (!span.includes("\n")) {
        out += replacement;
        i = closeStart + ticks;
        continue;
      }
    }
    out += text.slice(i, i + ticks);
    i += ticks;
  }
  return out;
}

/**
 * Удаляет HTML (`<!-- ... -->`) и опционально MDX JSX (`{/* ... *\/}`) комментарии из строки,
 * сохраняя живую прозу до открытия и после закрытия многострочного комментария.
 * @param {string} raw
 * @param {{ inHtmlComment: boolean, inJsxComment: boolean }} state
 * @param {boolean} isMdx
 * @returns {string}
 */
function stripStatefulComments(raw, state, isMdx) {
  let out = "";
  let i = 0;
  const n = raw.length;
  while (i < n) {
    if (state.inHtmlComment) {
      const end = raw.indexOf("-->", i);
      if (end < 0) {
        out += " ".repeat(n - i);
        break;
      }
      out += " ".repeat(end + 3 - i);
      state.inHtmlComment = false;
      i = end + 3;
      continue;
    }
    if (isMdx && state.inJsxComment) {
      const end = raw.indexOf("*/}", i);
      if (end < 0) {
        out += " ".repeat(n - i);
        break;
      }
      out += " ".repeat(end + 3 - i);
      state.inJsxComment = false;
      i = end + 3;
      continue;
    }

    const htmlIdx = raw.indexOf("<!--", i);
    const jsxIdx = isMdx ? raw.indexOf("{/*", i) : -1;
    let nextIdx = -1;
    let kind = "";
    if (htmlIdx >= 0 && (jsxIdx < 0 || htmlIdx <= jsxIdx)) {
      nextIdx = htmlIdx;
      kind = "html";
    } else if (jsxIdx >= 0) {
      nextIdx = jsxIdx;
      kind = "jsx";
    }

    if (nextIdx < 0) {
      out += raw.slice(i);
      break;
    }
    out += raw.slice(i, nextIdx);
    if (kind === "html") {
      out += "    ";
      state.inHtmlComment = true;
      i = nextIdx + 4;
    } else {
      out += "   ";
      state.inJsxComment = true;
      i = nextIdx + 3;
    }
  }
  return out;
}

export function hasJsxComponents(lines, bodyStart = 0) {
  let fence = "";
  for (let i = bodyStart; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const mFence = trimmed.match(/^(`{3,}|~{3,})/);
    if (mFence) {
      if (!fence) fence = mFence[1];
      else if (mFence[1][0] === fence[0] && mFence[1].length >= fence.length) fence = "";
      continue;
    }
    if (fence) continue;
    if (/^<(?:[a-z]+-[a-z0-9-]+|[A-Z][A-Za-z0-9]*)(?:\s|\/?>|$)/.test(trimmed)) {
      return true;
    }
  }
  return false;
}

function buildTagOpenRx(tags) {
  const escaped = tags.map(escapeRegExp).join("|");
  return new RegExp(`^<(${escaped})(?:\\s|>|$)`, "i");
}

/**
 * Единый линейный сканер Markdown/MDX-строк: синхронно отслеживает блоки кода, LaTeX,
 * многострочные HTML/JSX-комментарии (не теряя прозу по краям), code/quote теги и отступной код.
 * @param {string[]} lines
 * @param {number} bodyStart
 * @param {{
 *   isMdx?: boolean,
 *   ignoreQuotes?: boolean,
 *   codeTags?: string[],
 *   quoteTags?: string[],
 *   skipLinePatterns?: RegExp[],
 * }} opts
 */
export function scanMarkdownLines(lines, bodyStart = 0, opts = {}) {
  const isMdx = Boolean(opts.isMdx);
  const ignoreQuotes = Boolean(opts.ignoreQuotes);
  const codeTags = opts.codeTags?.length ? opts.codeTags : DEFAULT_CODE_TAGS;
  const quoteTags = opts.quoteTags?.length ? opts.quoteTags : DEFAULT_QUOTE_TAGS;
  const skipLinePatterns = opts.skipLinePatterns || [];
  const codeTagOpenRx = buildTagOpenRx(codeTags);
  const quoteTagOpenRx = buildTagOpenRx(quoteTags);

  let fence = "";
  let inCodeTag = null;
  let inQuoteTag = null;
  let inMathBlock = false;
  let inIndentedCode = false;
  let htmlTableDepth = 0;
  let prevBlankOrStart = true;
  let inList = false;
  const commentState = { inHtmlComment: false, inJsxComment: false };

  /** @type {Array<{ lineNo: number, raw: string, proseRaw: string, isBlank: boolean, inFence: boolean, inMath: boolean, inCodeTag: boolean, inQuote: boolean, inIndentedCode: boolean, isListLine: boolean, isStructuralBreak: boolean, skippedByPattern: boolean }>} */
  const scanned = [];

  for (let i = bodyStart; i < lines.length; i++) {
    const raw = lines[i];
    const lineNo = i + 1;
    const workFence = raw.replace(/^(?:\s*>\s*)+/, "").trim();
    const mFence = workFence.match(/^(`{3,}|~{3,})/);

    if (mFence) {
      const marker = mFence[1];
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = "";
      inIndentedCode = false;
      inList = false;
      prevBlankOrStart = false;
      scanned.push({ lineNo, raw, proseRaw: "", isBlank: false, inFence: true, inMath: false, inCodeTag: false, inQuote: false, inIndentedCode: false, isListLine: false, isStructuralBreak: true, skippedByPattern: false });
      continue;
    }
    if (fence) {
      scanned.push({ lineNo, raw, proseRaw: "", isBlank: false, inFence: true, inMath: false, inCodeTag: false, inQuote: false, inIndentedCode: false, isListLine: false, isStructuralBreak: true, skippedByPattern: false });
      continue;
    }

    const strippedRaw = raw.trim();
    if (inMathBlock) {
      if (strippedRaw.endsWith("$$")) inMathBlock = false;
      scanned.push({ lineNo, raw, proseRaw: "", isBlank: false, inFence: false, inMath: true, inCodeTag: false, inQuote: false, inIndentedCode: false, isListLine: false, isStructuralBreak: true, skippedByPattern: false });
      continue;
    }
    if (MATH_FENCE_RX.test(strippedRaw)) {
      if (strippedRaw.length === 2 || !strippedRaw.slice(2).trimEnd().endsWith("$$")) inMathBlock = true;
      prevBlankOrStart = false;
      scanned.push({ lineNo, raw, proseRaw: "", isBlank: false, inFence: false, inMath: true, inCodeTag: false, inQuote: false, inIndentedCode: false, isListLine: false, isStructuralBreak: true, skippedByPattern: false });
      continue;
    }

    const noComment = stripStatefulComments(raw, commentState, isMdx);
    const trimmedNoComment = noComment.trim();

    if (inCodeTag) {
      if (new RegExp(`</${escapeRegExp(inCodeTag)}\\s*>`, "i").test(noComment)) inCodeTag = null;
      scanned.push({ lineNo, raw, proseRaw: "", isBlank: false, inFence: false, inMath: false, inCodeTag: true, inQuote: false, inIndentedCode: false, isListLine: false, isStructuralBreak: true, skippedByPattern: false });
      continue;
    }
    const mCodeTag = trimmedNoComment.match(codeTagOpenRx);
    if (mCodeTag) {
      const tagName = mCodeTag[1];
      if (!trimmedNoComment.includes("/>") && !new RegExp(`</${escapeRegExp(tagName)}\\s*>`, "i").test(trimmedNoComment)) {
        inCodeTag = tagName;
      }
      inIndentedCode = false;
      prevBlankOrStart = false;
      scanned.push({ lineNo, raw, proseRaw: "", isBlank: false, inFence: false, inMath: false, inCodeTag: true, inQuote: false, inIndentedCode: false, isListLine: false, isStructuralBreak: true, skippedByPattern: false });
      continue;
    }

    if (inQuoteTag) {
      if (new RegExp(`</${escapeRegExp(inQuoteTag)}\\s*>`, "i").test(noComment)) inQuoteTag = null;
      scanned.push({ lineNo, raw, proseRaw: "", isBlank: false, inFence: false, inMath: false, inCodeTag: false, inQuote: true, inIndentedCode: false, isListLine: false, isStructuralBreak: true, skippedByPattern: false });
      continue;
    }
    if (ignoreQuotes) {
      const mQTag = trimmedNoComment.match(quoteTagOpenRx);
      const isNoteQuote = !mQTag && /^<note\b[^>]*\btype\s*=\s*["']quote["']/i.test(trimmedNoComment);
      if (mQTag || isNoteQuote) {
        const qTag = mQTag ? mQTag[1] : "note";
        if (!trimmedNoComment.includes("/>") && !new RegExp(`</${escapeRegExp(qTag)}\\s*>`, "i").test(trimmedNoComment)) {
          inQuoteTag = qTag;
        }
        prevBlankOrStart = false;
        scanned.push({ lineNo, raw, proseRaw: "", isBlank: false, inFence: false, inMath: false, inCodeTag: false, inQuote: true, inIndentedCode: false, isListLine: false, isStructuralBreak: true, skippedByPattern: false });
        continue;
      }
      if (trimmedNoComment.startsWith(">")) {
        inList = false;
        inIndentedCode = false;
        prevBlankOrStart = false;
        scanned.push({ lineNo, raw, proseRaw: "", isBlank: false, inFence: false, inMath: false, inCodeTag: false, inQuote: true, inIndentedCode: false, isListLine: false, isStructuralBreak: true, skippedByPattern: false });
        continue;
      }
    }

    if (!trimmedNoComment) {
      if (!strippedRaw) prevBlankOrStart = true;
      scanned.push({ lineNo, raw, proseRaw: "", isBlank: !strippedRaw, inFence: false, inMath: false, inCodeTag: false, inQuote: false, inIndentedCode: false, isListLine: false, isStructuralBreak: true, skippedByPattern: false });
      continue;
    }

    const isListLine = LIST_ITEM_RX.test(noComment) && !noComment.includes("{%");
    const tableProbe = replaceInlineCodeSpans(trimmedNoComment, " ");
    const tableOpens = (tableProbe.match(/<table(?:\s[^>\n]*)?>/gi) || []).filter((t) => !t.endsWith("/>")).length;
    const tableCloses = (tableProbe.match(/<\/table\s*>/gi) || []).length;
    if (inIndentedCode) {
      if (raw.startsWith("    ") || raw.startsWith("\t")) {
        scanned.push({ lineNo, raw, proseRaw: "", isBlank: false, inFence: false, inMath: false, inCodeTag: false, inQuote: false, inIndentedCode: true, isListLine: false, isStructuralBreak: true, skippedByPattern: false });
        continue;
      }
      inIndentedCode = false;
    }
    if (htmlTableDepth === 0 && prevBlankOrStart && !inList && !isListLine && (raw.startsWith("    ") || raw.startsWith("\t")) && !trimmedNoComment.startsWith("<")) {
      inIndentedCode = true;
      prevBlankOrStart = false;
      scanned.push({ lineNo, raw, proseRaw: "", isBlank: false, inFence: false, inMath: false, inCodeTag: false, inQuote: false, inIndentedCode: true, isListLine: false, isStructuralBreak: true, skippedByPattern: false });
      continue;
    }
    if (tableOpens || tableCloses) {
      htmlTableDepth = Math.max(0, htmlTableDepth + tableOpens - tableCloses);
    }

    if (isListLine) inList = true;
    else if (prevBlankOrStart && !raw.startsWith(" ") && !raw.startsWith("\t")) inList = false;
    prevBlankOrStart = false;

    const skippedByPattern = skipLinePatterns.some((rx) => {
      rx.lastIndex = 0;
      return rx.test(trimmedNoComment);
    });
    const isStructuralBreak = /^(?:#|\||:::|\{%|---|\$\$|>|<)/.test(trimmedNoComment) || isListLine || skippedByPattern;

    scanned.push({
      lineNo,
      raw,
      proseRaw: noComment,
      isBlank: false,
      inFence: false,
      inMath: false,
      inCodeTag: false,
      inQuote: false,
      inIndentedCode: false,
      isListLine,
      isStructuralBreak,
      skippedByPattern,
    });
  }

  return scanned;
}

function parseRuleIdsArg(arg) {
  if (!arg || !arg.trim()) return null;
  const parts = arg.trim().split(/[\s,]+/).map((p) => p.trim()).filter(Boolean);
  return parts.length ? new Set(parts) : null;
}

function addIgnore(ignoreMap, lineNo, ruleIds) {
  if (ruleIds === null) {
    ignoreMap.set(lineNo, null);
    return;
  }
  if (ignoreMap.has(lineNo)) {
    const existing = ignoreMap.get(lineNo);
    if (existing === null) return;
    for (const r of ruleIds) existing.add(r);
  } else {
    ignoreMap.set(lineNo, new Set(ruleIds));
  }
}

/**
 * Строит карту построчных директив antislop:ignore*.
 * @param {string[]} lines
 * @param {boolean} isMarkdown
 * @returns {Map<number, Set<string> | null>}
 */
export function buildIgnoreMap(lines, isMarkdown = true) {
  /** @type {Map<number, Set<string> | null>} */
  const ignoreMap = new Map();
  /** @type {Array<[number, Set<string> | null]>} */
  const openBlocks = [];
  /** @type {Array<[number, number, Set<string> | null]>} */
  const closedSpans = [];

  if (isMarkdown) {
    const scanned = scanMarkdownLines(lines, 0, { isMdx: false, ignoreQuotes: false });
    for (const entry of scanned) {
      if (entry.inFence || entry.inMath || entry.inCodeTag || entry.inIndentedCode) continue;
      ANTISLOP_DIRECTIVE_RX.lastIndex = 0;
      for (const m of entry.raw.matchAll(ANTISLOP_DIRECTIVE_RX)) {
        const kind = m[1].toLowerCase();
        const rids = parseRuleIdsArg(m[2]);
        if (kind === "ignore") addIgnore(ignoreMap, entry.lineNo, rids);
        else if (kind === "ignore-next-line") addIgnore(ignoreMap, entry.lineNo + 1, rids);
        else if (kind === "ignore-start") openBlocks.push([entry.lineNo, rids]);
        else if (kind === "ignore-end" && openBlocks.length) {
          const popped = openBlocks.pop();
          if (popped) closedSpans.push([popped[0], entry.lineNo, popped[1]]);
        }
      }
    }
  } else {
    for (let idx = 0; idx < lines.length; idx++) {
      const lineNo = idx + 1;
      ANTISLOP_DIRECTIVE_RX.lastIndex = 0;
      for (const m of lines[idx].matchAll(ANTISLOP_DIRECTIVE_RX)) {
        const kind = m[1].toLowerCase();
        const rids = parseRuleIdsArg(m[2]);
        if (kind === "ignore") addIgnore(ignoreMap, lineNo, rids);
        else if (kind === "ignore-next-line") addIgnore(ignoreMap, lineNo + 1, rids);
        else if (kind === "ignore-start") openBlocks.push([lineNo, rids]);
        else if (kind === "ignore-end" && openBlocks.length) {
          const popped = openBlocks.pop();
          if (popped) closedSpans.push([popped[0], lineNo, popped[1]]);
        }
      }
    }
  }

  for (const [startLine, endLine, blockRids] of closedSpans) {
    for (let ln = startLine; ln <= endLine; ln++) addIgnore(ignoreMap, ln, blockRids);
  }
  return ignoreMap;
}

/**
 * @param {Map<number, Set<string> | null>} ignoreMap
 * @param {number} lineNo
 * @param {string | null} ruleId
 */
export function isLineSuppressed(ignoreMap, lineNo, ruleId = null) {
  if (!ignoreMap.has(lineNo)) return false;
  const allowed = ignoreMap.get(lineNo);
  if (allowed === null || allowed === undefined) return true;
  if (ruleId === null) return false;
  return allowed.has(ruleId);
}

/**
 * Возвращает пары [start, end] для маскировки игнорируемых слов и фраз.
 * @param {string} text
 * @param {string[]} ignoredPhrases
 * @returns {Array<[number, number]>}
 */
export function getIgnoredSpans(text, ignoredPhrases) {
  if (!ignoredPhrases.length) return [];
  const low = text.toLowerCase();
  /** @type {Array<[number, number]>} */
  const spans = [];
  for (const w of ignoredPhrases) {
    let pos = 0;
    while (true) {
      const idx = low.indexOf(w, pos);
      if (idx < 0) break;
      spans.push([idx, idx + w.length]);
      pos = idx + 1;
    }
  }
  return spans;
}

/**
 * Заменяет игнорируемые фразы пробелами.
 * @param {string} text
 * @param {string[]} ignoredPhrases
 */
export function maskIgnoredPhrases(text, ignoredPhrases) {
  const spans = getIgnoredSpans(text, ignoredPhrases);
  if (!spans.length) return text;
  const arr = text.split("");
  for (const [start, end] of spans) {
    for (let i = start; i < end; i++) arr[i] = " ";
  }
  return arr.join("");
}

/**
 * Заменяет содержимое прямых цитат в «ёлочках» на пробелы (сохраняя сами кавычки).
 * @param {string} text
 */
export function maskInlineQuotes(text) {
  if (!text.includes("«")) return text;
  return text.replace(INLINE_CHEVRON_QUOTE_RX, (m) => `«${" ".repeat(Math.max(0, m.length - 2))}»`);
}

export function buildJsxAttrRx(extraAttrs = []) {
  const names = [...new Set([...DEFAULT_JSX_TEXT_ATTRS, ...extraAttrs])].map(escapeRegExp);
  return new RegExp(`(?<![\\p{L}\\p{N}_-])(?:${names.join("|")})="([^"]*)"`, "gu");
}

/**
 * @param {string} raw
 * @param {boolean} inOpenTag
 * @param {RegExp} jsxAttrRx
 * @returns {[string, boolean]}
 */
export function extractMdxLineText(raw, inOpenTag, jsxAttrRx) {
  const attrs = [];
  jsxAttrRx.lastIndex = 0;
  for (const m of raw.matchAll(jsxAttrRx)) {
    if (CYRILLIC_RX.test(m[1])) attrs.push(m[1]);
  }
  if (inOpenTag) {
    const closed = raw.includes(">");
    const after = closed ? raw.slice(raw.indexOf(">") + 1) : "";
    const parts = [...attrs];
    if (after.trim()) {
      const cleaned = after.replace(JSX_TAG_STRIP_RX, " ").trim();
      if (CYRILLIC_RX.test(cleaned)) parts.push(cleaned);
    }
    return [parts.join(" . "), !closed];
  }
  const stripped = raw.trimStart();
  if (/^<[A-Za-z]/.test(stripped) && !stripped.includes(">")) {
    return [attrs.join(" . "), true];
  }
  const cleaned = raw.replace(JSX_TAG_STRIP_RX, " ").replace(/\s+/g, " ").trim();
  const parts = [...attrs];
  if (cleaned && !parts.includes(cleaned)) parts.push(cleaned);
  return [parts.join(" . "), false];
}

/**
 * Извлекает строки прозы из Markdown / MDX, пропуская блоки кода, LaTeX, комментарии и цитаты.
 * @param {string[]} lines
 * @param {number} bodyStart
 * @param {Array<[number, string]>} fmTextLines
 * @param {boolean} isMdx
 * @param {boolean} ignoreQuotes
 * @param {{ jsxTextAttrs?: string[], codeTags?: string[], quoteTags?: string[], skipLinePatterns?: RegExp[] }} extraOpts
 * @returns {Array<[number, string]>}
 */
export function iterProseLines(lines, bodyStart, fmTextLines, isMdx = false, ignoreQuotes = false, extraOpts = {}) {
  const out = [...fmTextLines];
  const scanned = scanMarkdownLines(lines, bodyStart, { isMdx, ignoreQuotes, ...extraOpts });
  const jsxAttrRx = buildJsxAttrRx(extraOpts.jsxTextAttrs);
  let inOpenJsxTag = false;

  for (const entry of scanned) {
    if (entry.inFence || entry.inMath || entry.inCodeTag || entry.inQuote || entry.inIndentedCode || entry.isBlank || entry.skippedByPattern) {
      continue;
    }
    if (!entry.proseRaw.trim()) continue;
    const stripped = entry.proseRaw.trim();
    if (isMdx) {
      if (/^import\s+/.test(stripped)) continue;
      if (/^export\s+/.test(stripped)) {
        if (/<[A-Za-z][^>\n]*>/.test(stripped)) {
          const jsxStart = entry.proseRaw.indexOf("<");
          const [extracted, nextOpen] = extractMdxLineText(entry.proseRaw.slice(jsxStart), false, jsxAttrRx);
          inOpenJsxTag = nextOpen;
          if (extracted) out.push([entry.lineNo, extracted]);
        }
        continue;
      }
      if (inOpenJsxTag || /^<\/?[A-Za-z]/.test(stripped)) {
        const [extracted, nextOpen] = extractMdxLineText(entry.proseRaw, inOpenJsxTag, jsxAttrRx);
        inOpenJsxTag = nextOpen;
        if (extracted) out.push([entry.lineNo, extracted]);
        continue;
      }
    }
    out.push([entry.lineNo, entry.proseRaw]);
  }
  return out;
}

/**
 * Очищает строку прозы от комментариев, инлайн-кода, формул, URL и инлайн-тегов (сохраняя видимый текст).
 * @param {string} line
 * @returns {string}
 */
export function stripNonProseSpans(line) {
  let cleaned = line;
  if (cleaned.toLowerCase().includes("antislop:")) cleaned = cleaned.replace(ANTISLOP_COMMENT_RX, " ");
  if (cleaned.includes("-->")) cleaned = cleaned.replace(/<!--.*?-->/g, " ");
  if (cleaned.includes("*/}")) cleaned = cleaned.replace(/\{\/\*.*?\*\/\}/g, " ");
  if (cleaned.includes("`")) cleaned = replaceInlineCodeSpans(cleaned, " ");
  if (cleaned.includes("$")) cleaned = cleaned.replace(INLINE_MATH_RX, " ");
  if (cleaned.includes("](")) {
    cleaned = cleaned
      .replace(/!\[([^\[\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)(?:\{[^{}\n]+\})?/g, "$1")
      .replace(/\[([^\[\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)(?:\{[^{}\n]+\})?/g, "$1");
  }
  if (cleaned.includes("data:")) cleaned = cleaned.replace(DATA_URI_RX, " ");
  if (/<img\b/i.test(cleaned)) {
    cleaned = cleaned.replace(HTML_IMG_TAG_RX, (_, attrs) => {
      const alt = attrs.match(HTML_ALT_ATTR_RX);
      return alt && alt[1] ? ` ${alt[1]} ` : " ";
    });
  }
  if (cleaned.includes("http")) cleaned = cleaned.replace(BARE_URL_RX, " ");
  if (cleaned.includes("<")) cleaned = cleaned.replace(INLINE_FORMAT_TAG_RX, "");
  return cleaned;
}

/**
 * Собирает прозаические абзацы (исключая заголовки, таблицы, разделители, Markdoc-блоки).
 * @param {Array<[number, string]>} bodyEntries
 * @param {{ stopAtRx?: RegExp | null, skipQuotesAndLists?: boolean }} opts
 * @returns {Array<[number[], string[]]>}
 */
export function collectProseParagraphs(bodyEntries, { stopAtRx = null, skipQuotesAndLists = false } = {}) {
  const paragraphs = [];
  let curLines = [];
  let curText = [];
  let prevLn = -10;

  const flush = () => {
    if (curText.length) {
      paragraphs.push([curLines, curText]);
      curLines = [];
      curText = [];
    }
  };

  for (const [lineNo, raw] of bodyEntries) {
    if (stopAtRx && stopAtRx.test(raw)) break;
    const s = raw.trim();
    const isBreak =
      !s ||
      s.startsWith("#") ||
      s.startsWith("|") ||
      s.startsWith(":::") ||
      s.startsWith("{%") ||
      s.startsWith("---") ||
      (skipQuotesAndLists && (s.startsWith(">") || LIST_ITEM_RX.test(raw)));
    if (isBreak) {
      flush();
      prevLn = lineNo;
      continue;
    }
    if (curLines.length && lineNo !== prevLn + 1) flush();
    curLines.push(lineNo);
    curText.push(s);
    prevLn = lineNo;
  }
  flush();
  return paragraphs;
}

/**
 * Строит карту соответствия номер_строки -> id_абзаца для кластерной эскалации.
 * @param {string[]} lines
 * @param {boolean} isCodeOrData
 * @param {number} bodyStart
 * @returns {Map<number, number>}
 */
export function buildParaMap(lines, isCodeOrData, bodyStart = 0) {
  if (isCodeOrData) return new Map();
  const paraMap = new Map();
  let paraId = 0;
  let inPara = false;
  for (let i = 0; i < Math.min(bodyStart, lines.length); i++) {
    paraId++;
    paraMap.set(i + 1, paraId);
  }
  const scanned = scanMarkdownLines(lines, bodyStart, { isMdx: false, ignoreQuotes: false });
  for (const entry of scanned) {
    if (entry.isBlank || entry.inFence || entry.inMath || entry.inCodeTag || entry.inIndentedCode) {
      inPara = false;
      continue;
    }
    const stripped = entry.proseRaw.trim();
    const isBreak = !stripped || entry.isStructuralBreak;
    if (isBreak) {
      paraId++;
      paraMap.set(entry.lineNo, paraId);
      inPara = false;
    } else {
      if (!inPara) {
        paraId++;
        inPara = true;
      }
      paraMap.set(entry.lineNo, paraId);
    }
  }
  return paraMap;
}
