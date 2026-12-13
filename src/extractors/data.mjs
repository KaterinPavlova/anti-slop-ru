// @ts-check
import { CYRILLIC_RX } from "./markdown.mjs";

/**
 * Извлекает строковые значения с кириллицей из JSON-файла.
 * @param {string} text
 * @returns {Array<[number, string]>}
 */
export function extractJsonStrings(text) {
  try {
    JSON.parse(text);
  } catch {
    return [];
  }
  /** @type {Array<[number, string]>} */
  const out = [];
  const n = text.length;
  let lineNo = 1;
  let i = 0;
  while (i < n) {
    const ch = text[i];
    if (ch === "\n") {
      lineNo++;
      i++;
      continue;
    }
    if (ch === '"') {
      const strLine = lineNo;
      let j = i + 1;
      while (j < n) {
        const c2 = text[j];
        if (c2 === "\\") { j += 2; continue; }
        if (c2 === "\n") lineNo++;
        else if (c2 === '"') { j++; break; }
        j++;
      }
      const rawTok = text.slice(i, j);
      let k = j;
      while (k < n && " \t\r\n".includes(text[k])) k++;
      const isKey = k < n && text[k] === ":";
      if (!isKey) {
        try {
          const val = JSON.parse(rawTok);
          if (typeof val === "string" && CYRILLIC_RX.test(val)) out.push([strLine, val]);
        } catch {
          // ignore malformed token
        }
      }
      i = j;
      continue;
    }
    i++;
  }
  return out;
}

function stripYamlComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote !== null) {
      if (ch === "\\" && quote === '"') { i++; continue; }
      if (ch === quote) quote = null;
    } else {
      if (ch === "'" || ch === '"') quote = ch;
      else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i).trimEnd();
    }
  }
  return line;
}

function splitYamlKeyValue(line) {
  let quote = null;
  const n = line.length;
  for (let i = 0; i < n; i++) {
    const ch = line[i];
    if (quote !== null) {
      if (ch === "\\" && quote === '"') { i++; continue; }
      if (ch === quote) quote = null;
    } else {
      if (ch === "'" || ch === '"') quote = ch;
      else if (ch === ":" && (i + 1 === n || /\s/.test(line[i + 1]))) {
        return [true, line.slice(i + 1).trim()];
      }
    }
  }
  return [false, line];
}

/**
 * Извлекает строки с кириллицей из YAML-файлов (включая многострочные блочные скаляры).
 * @param {string[]} lines
 * @returns {Array<[number, string]>}
 */
export function extractYamlStrings(lines) {
  /** @type {Array<[number, string]>} */
  const out = [];
  let blockIndent = null;
  let blockStartLine = 0;
  let blockParts = [];

  const flushBlock = (exitBlock = true) => {
    if (blockParts.length) {
      const joined = blockParts.join(" ").trim();
      if (CYRILLIC_RX.test(joined)) out.push([blockStartLine, joined]);
    }
    blockParts = [];
    blockStartLine = 0;
    if (exitBlock) blockIndent = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const raw = lines[i];
    const indent = raw.length - raw.replace(/^ +/, "").length;
    const strippedRaw = raw.trim();
    if (blockIndent !== null) {
      if (!strippedRaw) {
        flushBlock(false);
        continue;
      }
      if (indent >= blockIndent) {
        if (!blockParts.length) blockStartLine = lineNo;
        blockParts.push(strippedRaw);
        continue;
      }
      flushBlock(true);
    }

    const stripped = stripYamlComment(strippedRaw);
    if (!stripped) continue;
    const work = stripped.replace(/^-\s+/, "");
    const [hasKey, val] = splitYamlKeyValue(work);
    if (hasKey && ["|", "|-", ">", ">-"].includes(val)) {
      blockIndent = indent + 1;
      blockStartLine = lineNo + 1;
      blockParts = [];
      continue;
    }
    const cleaned = (hasKey ? val : work).trim().replace(/^["']|["']$/g, "");
    if (CYRILLIC_RX.test(cleaned)) out.push([lineNo, cleaned]);
  }
  flushBlock(true);
  return out;
}
