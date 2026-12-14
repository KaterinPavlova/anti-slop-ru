// @ts-check
import { CYRILLIC_RX } from "./markdown.mjs";

const QUOTED_STR_RX = /(["'])(?:\\.|(?!\1)[^\\\n])*\1/g;
const INLINE_JSX_TAG_NAMES = new Set([
  "strong", "em", "b", "i", "span", "mark", "u", "s", "small", "sub", "sup", "a", "link",
]);
const JSX_ROOT_PREFIX_RX = /(?:^|[=({\[,?:&|;>]|=>|\breturn)\s*$/;
const JSX_TAG_TOKEN_RX = /<(\/?)([A-Za-z][A-Za-z0-9]*)([^>\n]*)>/g;
const CODE_STMT_RX = /(?:=>|===|!==|&&|\|\||\b(?:const|let|var|return|import|export|function|interface|type|throw|new)\b|[;={}()])/;
const TS_TYPE_DECL_RX = /^(?:export\s+)?(?:declare\s+)?(?:type|interface)\s+[A-Za-z_$][A-Za-z0-9_$]*/;
const CSS_DECL_LINE_RX = /^[a-z-]{2,32}\s*:\s*[^;]+;\s*$/i;

function canStartJsRegex(text, slashPos) {
  let k = slashPos - 1;
  while (k >= 0 && " \t\r\n".includes(text[k])) k--;
  if (k < 0) return true;
  const prev = text[k];
  if ("([={,:!&|?^~*;".includes(prev)) return true;
  if ((prev === "+" || prev === "-") && (k === 0 || text[k - 1] !== prev)) return true;
  if (prev === ">") return true;
  if (/[A-Za-z0-9_$]/.test(prev)) {
    const end = k + 1;
    while (k >= 0 && /[A-Za-z0-9_$]/.test(text[k])) k--;
    const ident = text.slice(k + 1, end);
    if (!["return", "throw", "case", "typeof", "void", "delete", "in", "instanceof", "new", "await", "yield", "else", "do", "default"].includes(ident)) {
      return false;
    }
    let j = k;
    while (j >= 0 && " \t\r\n".includes(text[j])) j--;
    if (j >= 0 && text[j] === ".") return false;
    return true;
  }
  return false;
}

function skipJsRegexLiteral(text, startPos) {
  const n = text.length;
  let pos = startPos + 1;
  let inClass = false;
  while (pos < n) {
    const ch = text[pos];
    if (ch === "\\") { pos += 2; continue; }
    if (ch === "\n") return pos;
    if (ch === "[") inClass = true;
    else if (ch === "]" && inClass) inClass = false;
    else if (ch === "/" && !inClass) {
      pos++;
      while (pos < n && /[A-Za-z]/.test(text[pos])) pos++;
      return pos;
    }
    pos++;
  }
  return pos;
}

function stripJsCommentsAndConsole(text) {
  const n = text.length;
  const out = text.split("");
  let i = 0;

  const blankSlice = (start, end) => {
    for (let k = start; k < end; k++) {
      if (out[k] !== "\n") out[k] = " ";
    }
  };

  const skipBraces = (startPos) => {
    let pos = startPos;
    let depth = 1;
    while (pos < n && depth > 0) {
      const ch = text[pos];
      if (ch === "'" || ch === '"' || ch === "`") pos = skipString(pos, ch);
      else if (ch === "{") { depth++; pos++; }
      else if (ch === "}") { depth--; pos++; }
      else if (text.startsWith("//", pos)) {
        const nl = text.indexOf("\n", pos);
        pos = nl >= 0 ? nl : n;
      } else if (text.startsWith("/*", pos)) {
        const end = text.indexOf("*/", pos + 2);
        pos = end >= 0 ? end + 2 : n;
      } else if (ch === "/" && canStartJsRegex(text, pos)) {
        pos = skipJsRegexLiteral(text, pos);
      } else {
        pos++;
      }
    }
    return pos;
  };

  const skipString = (startPos, quote) => {
    let pos = startPos + 1;
    while (pos < n) {
      const ch = text[pos];
      if (ch === "\\") { pos += 2; continue; }
      if (quote !== "`" && ch === "\n") return pos + 1;
      if (quote === "`" && ch === "$" && text[pos + 1] === "{") {
        pos = skipBraces(pos + 2);
        continue;
      }
      if (ch === quote) return pos + 1;
      pos++;
    }
    return pos;
  };

  const consoleRx = /(?<![A-Za-z0-9_$.])console\s*\.\s*(?:log|warn|error|info|debug|trace)\s*\(/y;

  while (i < n) {
    const ch = text[i];
    if (ch === "'" || ch === '"' || ch === "`") {
      i = skipString(i, ch);
      continue;
    }
    if (text.startsWith("//", i)) {
      const nl = text.indexOf("\n", i);
      const end = nl >= 0 ? nl : n;
      blankSlice(i, end);
      i = end;
      continue;
    }
    if (text.startsWith("{/*", i)) {
      const endIdx = text.indexOf("*/}", i + 3);
      const end = endIdx >= 0 ? endIdx + 3 : n;
      blankSlice(i, end);
      i = end;
      continue;
    }
    if (text.startsWith("/*", i)) {
      const endIdx = text.indexOf("*/", i + 2);
      const end = endIdx >= 0 ? endIdx + 2 : n;
      blankSlice(i, end);
      i = end;
      continue;
    }
    if (ch === "/" && canStartJsRegex(text, i)) {
      i = skipJsRegexLiteral(text, i);
      continue;
    }
    if (ch === "c") {
      consoleRx.lastIndex = i;
      const m = consoleRx.exec(text);
      if (m) {
        let j = consoleRx.lastIndex;
        let depth = 1;
        while (j < n && depth > 0) {
          const c2 = text[j];
          if (c2 === "'" || c2 === '"' || c2 === "`") j = skipString(j, c2);
          else if (text.startsWith("//", j)) {
            const nl = text.indexOf("\n", j);
            j = nl >= 0 ? nl : n;
          } else if (text.startsWith("/*", j)) {
            const e2 = text.indexOf("*/", j + 2);
            j = e2 >= 0 ? e2 + 2 : n;
          } else if (c2 === "(") { depth++; j++; }
          else if (c2 === ")") { depth--; j++; }
          else j++;
        }
        blankSlice(i, j);
        i = j;
        continue;
      }
    }
    i++;
  }
  return out.join("");
}

function extractMultilineTemplates(text) {
  const n = text.length;
  const out = text.split("");
  const entries = [];
  let i = 0;
  let lineNo = 1;

  const blankOuter = (start, end) => {
    for (let k = start; k < end; k++) {
      if (out[k] !== "\n") out[k] = " ";
    }
  };

  const scanTemplate = (startPos, startLine) => {
    let start = startPos;
    let pos = startPos + 1;
    let curLine = startLine;
    let chunkLine = startLine;
    let buf = [];
    const flushChunk = () => {
      const joined = buf.join("").trim().replace(/\s+/g, " ");
      if (CYRILLIC_RX.test(joined)) entries.push([chunkLine, joined]);
      buf = [];
    };
    while (pos < n) {
      const ch = text[pos];
      if (ch === "\\" && pos + 1 < n) {
        const nxt = text[pos + 1];
        if (nxt === "\n") { curLine++; buf.push(" "); }
        else if (nxt === "n" || nxt === "r" || nxt === "t") buf.push(" ");
        else buf.push(nxt);
        pos += 2;
        continue;
      }
      if (ch === "$" && text[pos + 1] === "{") {
        blankOuter(start, pos + 2);
        flushChunk();
        pos += 2;
        let depth = 1;
        while (pos < n && depth > 0) {
          const c2 = text[pos];
          if (c2 === "\n") { curLine++; pos++; }
          else if (c2 === "'" || c2 === '"') {
            pos++;
            while (pos < n) {
              if (text[pos] === "\\") { pos += 2; continue; }
              if (text[pos] === c2 || text[pos] === "\n") {
                if (text[pos] === "\n") curLine++;
                pos++;
                break;
              }
              pos++;
            }
          } else if (c2 === "/" && canStartJsRegex(text, pos)) {
            const oldP = pos;
            pos = skipJsRegexLiteral(text, pos);
            curLine += (text.slice(oldP, pos).match(/\n/g) || []).length;
          } else if (c2 === "`") {
            [pos, curLine] = scanTemplate(pos, curLine);
          } else if (c2 === "{") { depth++; pos++; }
          else if (c2 === "}") { depth--; pos++; }
          else pos++;
        }
        start = pos;
        chunkLine = curLine;
        continue;
      }
      if (ch === "`") {
        blankOuter(start, pos + 1);
        flushChunk();
        return [pos + 1, curLine];
      }
      if (ch === "\n") { curLine++; buf.push(" "); }
      else buf.push(ch);
      pos++;
    }
    return [pos, curLine];
  };

  while (i < n) {
    const ch = text[i];
    if (ch === "\n") { lineNo++; i++; }
    else if (ch === "'" || ch === '"') {
      const q = ch;
      i++;
      while (i < n) {
        if (text[i] === "\\") {
          if (text[i + 1] === "\n") lineNo++;
          i += 2;
          continue;
        }
        if (text[i] === "\n") { lineNo++; i++; break; }
        if (text[i] === q) { i++; break; }
        i++;
      }
    } else if (ch === "/" && canStartJsRegex(text, i)) {
      i = skipJsRegexLiteral(text, i);
    } else if (ch === "`") {
      [i, lineNo] = scanTemplate(i, lineNo);
    } else {
      i++;
    }
  }
  return [out.join(""), entries];
}

function stripNonJsxBraces(raw) {
  const n = raw.length;
  const out = raw.split("");
  for (let i = 0; i < n;) {
    if (raw[i] === "{") {
      let depth = 1;
      let j = i + 1;
      while (j < n && depth > 0) {
        if (raw[j] === "{") depth++;
        else if (raw[j] === "}") depth--;
        j++;
      }
      if (depth === 0) {
        const inner = raw.slice(i + 1, j - 1);
        if (!inner.includes("<") && !CYRILLIC_RX.test(inner)) {
          for (let k = i; k < j; k++) out[k] = " ";
          i = j;
          continue;
        }
      }
    }
    i++;
  }
  return out.join("");
}

function normalizeInlineJsxTags(s) {
  const parts = [];
  let last = 0;
  let outerDepth = 0;
  const rootInlineStack = [];
  JSX_TAG_TOKEN_RX.lastIndex = 0;
  for (const m of s.matchAll(JSX_TAG_TOKEN_RX)) {
    const isClose = Boolean(m[1]);
    const tagLow = m[2].toLowerCase();
    const attrs = m[3];
    const selfClosing = !isClose && attrs.trimEnd().endsWith("/");
    parts.push(s.slice(last, m.index));

    if (INLINE_JSX_TAG_NAMES.has(tagLow)) {
      if (selfClosing) {
        parts.push(" ");
      } else if (!isClose) {
        if (outerDepth === 0) {
          const prefix = parts.join("");
          if (JSX_ROOT_PREFIX_RX.test(prefix)) {
            rootInlineStack.push(tagLow);
            outerDepth++;
            parts.push("<_>");
          }
        }
      } else if (rootInlineStack.length && rootInlineStack[rootInlineStack.length - 1] === tagLow && outerDepth === rootInlineStack.length) {
        rootInlineStack.pop();
        outerDepth = Math.max(0, outerDepth - 1);
        parts.push("</_>");
      }
    } else {
      if (!selfClosing) {
        if (isClose) outerDepth = Math.max(0, outerDepth - 1);
        else outerDepth++;
      }
      parts.push(m[0]);
    }
    last = m.index + m[0].length;
  }
  parts.push(s.slice(last));
  return parts.join("");
}

/** Маскирует кавычки только внутри открывающих/закрывающих JSX-тегов `<Tag ...>`, не трогая прозу между `>...<`. */
function maskQuotesInsideTagsOnly(raw, outAttrStrings, lineNo) {
  JSX_TAG_TOKEN_RX.lastIndex = 0;
  let out = "";
  let last = 0;
  for (const m of raw.matchAll(JSX_TAG_TOKEN_RX)) {
    out += raw.slice(last, m.index);
    const cleanTag = m[0].replace(QUOTED_STR_RX, (qMatch) => {
      const inner = qMatch.slice(1, -1);
      if (CYRILLIC_RX.test(inner)) outAttrStrings.push([lineNo, inner]);
      return '"_"';
    });
    out += cleanTag;
    last = m.index + m[0].length;
  }
  out += raw.slice(last);
  return out;
}

/**
 * Извлекает кириллические строковые литералы и JSX-тексты из .ts/.tsx/.js/.jsx,
 * пропуская комментарии, console.log, TypeScript type/interface объявления и регексы.
 * @param {string[]} lines
 * @returns {Array<[number, string]>}
 */
export function extractCodeStrings(lines) {
  const cleanedSource = stripJsCommentsAndConsole(lines.join("\n"));
  const [noTemplatesSource, templateEntries] = extractMultilineTemplates(cleanedSource);
  /** @type {Array<[number, string]>} */
  const out = [...templateEntries];

  let jsxBufLine = 0;
  let jsxBufParts = [];
  let jsxTextExpected = false;
  let inTsTypeBlock = 0;

  const flushJsx = () => {
    if (jsxBufParts.length) {
      const joined = jsxBufParts.join(" ").trim().replace(/\s+/g, " ");
      if (CYRILLIC_RX.test(joined)) out.push([jsxBufLine, joined]);
      jsxBufLine = 0;
      jsxBufParts = [];
    }
  };

  const srcLines = noTemplatesSource.split(/\r?\n/);
  for (let idx = 0; idx < srcLines.length; idx++) {
    const lineNo = idx + 1;
    const raw = srcLines[idx];
    const stripped = raw.trim();

    if (stripped.startsWith("import ") || TS_TYPE_DECL_RX.test(stripped)) {
      flushJsx();
      const opens = (raw.match(/\{/g) || []).length;
      const closes = (raw.match(/\}/g) || []).length;
      if (opens > closes) inTsTypeBlock = opens - closes;
      continue;
    }
    if (inTsTypeBlock > 0) {
      flushJsx();
      inTsTypeBlock += (raw.match(/\{/g) || []).length - (raw.match(/\}/g) || []).length;
      if (inTsTypeBlock < 0) inTsTypeBlock = 0;
      continue;
    }
    if (CSS_DECL_LINE_RX.test(stripped) && !CYRILLIC_RX.test(stripped)) {
      flushJsx();
      continue;
    }

    const attrEntries = [];
    const maskedTagsRaw = maskQuotesInsideTagsOnly(raw, attrEntries, lineNo);
    const hasJsxTag = JSX_TAG_TOKEN_RX.test(raw);
    JSX_TAG_TOKEN_RX.lastIndex = 0;
    const hasJsxMarkup =
      hasJsxTag ||
      jsxBufParts.length > 0 ||
      (jsxTextExpected && Boolean(stripped) && CYRILLIC_RX.test(stripped) && !CODE_STMT_RX.test(stripped));

    if (hasJsxMarkup) {
      for (const ae of attrEntries) out.push(ae);
      // Строки-литералы вне JSX-детей на той же строке (если есть JS-выражение до <)
      const beforeTag = maskedTagsRaw.split("<")[0];
      if (!jsxBufParts.length && beforeTag) {
        for (const m of beforeTag.matchAll(QUOTED_STR_RX)) {
          const val = m[0].slice(1, -1);
          if (CYRILLIC_RX.test(val)) out.push([lineNo, val]);
        }
      }
      const noJsExprQuotes = maskedTagsRaw.replace(/\{([^{}]*)\}/g, (expr) =>
        CYRILLIC_RX.test(expr) ? expr : " ",
      );
      const noExpr = normalizeInlineJsxTags(stripNonJsxBraces(noJsExprQuotes));
      for (const m of noExpr.matchAll(/>([^<>]+)</g)) {
        flushJsx();
        const val = m[1].trim().replace(/\s+/g, " ");
        if (CYRILLIC_RX.test(val) && !/=>|===|!==|\breturn\b/.test(val)) out.push([lineNo, val]);
      }

      const workBare = noExpr.replace(/>[^<>]+</g, " ");
      if (!stripped) {
        flushJsx();
        jsxTextExpected = false;
        continue;
      }
      if (workBare.includes("<") || workBare.includes(">")) {
        const mClose = workBare.match(/^([^<>]+)</);
        if (mClose && jsxBufParts.length) {
          const tail = mClose[1].trim().replace(/\s+/g, " ");
          if (tail && !CODE_STMT_RX.test(tail)) jsxBufParts.push(tail);
          flushJsx();
        } else {
          flushJsx();
        }
        const mOpen = workBare.match(/(?<!=)>([^<>]+)$/);
        if (mOpen) {
          const head = mOpen[1].trim().replace(/\s+/g, " ");
          if (head && CYRILLIC_RX.test(head) && !CODE_STMT_RX.test(head)) {
            jsxBufLine = lineNo;
            jsxBufParts = [head];
          }
        }
        jsxTextExpected = /<[A-Za-z][A-Za-z0-9]*(?:\s+[^<>]*)?>\s*$/.test(workBare) && !/\/>\s*$/.test(workBare);
      } else {
        const bare = workBare.trim().replace(/\s+/g, " ");
        if (bare && CYRILLIC_RX.test(bare) && !CODE_STMT_RX.test(bare)) {
          if (!jsxBufParts.length) jsxBufLine = lineNo;
          jsxBufParts.push(bare);
          jsxTextExpected = true;
        } else {
          flushJsx();
          jsxTextExpected = false;
        }
      }
    } else {
      jsxTextExpected = false;
      flushJsx();
      for (const m of raw.matchAll(QUOTED_STR_RX)) {
        const val = m[0].slice(1, -1);
        if (CYRILLIC_RX.test(val)) out.push([lineNo, val]);
      }
    }
  }
  flushJsx();
  out.sort((a, b) => a[0] - b[0]);
  return out;
}
