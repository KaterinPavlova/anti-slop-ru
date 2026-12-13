// @ts-check

const TEXT_FM_KEYS = new Set(["title", "description", "desc", "subtitle", "lead", "summary", "excerpt"]);

function parseFmListValue(raw) {
  const val = raw.trim();
  if (!val) return [];
  if (val.startsWith("[") && val.endsWith("]")) {
    try {
      const parsed = JSON.parse(val);
      if (Array.isArray(parsed)) return parsed.map((x) => String(x).trim()).filter(Boolean);
    } catch {
      const inner = val.slice(1, -1);
      return inner.split(",").map((p) => p.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
    }
  }
  return val.split(",").map((p) => p.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
}

/**
 * Разбирает YAML frontmatter с поддержкой текстовых ключей и списков ignore_rules / ignore_words / ignore_phrases.
 * @param {string[]} lines
 * @returns {[Record<string, string>, number, Array<[number, string]>, Record<string, string[]>]}
 */
export function parseFrontmatterWithLists(lines) {
  /** @type {Record<string, string>} */
  const front = {};
  /** @type {Array<[number, string]>} */
  const textLines = [];
  /** @type {Record<string, string[]>} */
  const fmLists = {};
  if (!lines.length || lines[0].trim() !== "---") return [front, 0, textLines, fmLists];
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  if (end < 0) return [front, 0, textLines, fmLists];

  let inTextKey = false;
  let activeListKey = null;
  for (let i = 1; i < end; i++) {
    const raw = lines[i];
    const m = raw.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (m) {
      const key = m[1].trim();
      const val = m[2].trim();
      front[key] = val;
      inTextKey = TEXT_FM_KEYS.has(key);
      if (key === "ignore_rules" || key === "ignore_words" || key === "ignore_phrases") {
        activeListKey = key;
        if (val) {
          fmLists[key] = [...(fmLists[key] || []), ...parseFmListValue(val)];
        }
      } else {
        activeListKey = null;
      }
      if (inTextKey && val && !["|-", "|", ">-", ">"].includes(val)) textLines.push([i + 1, val]);
    } else if (activeListKey && /^\s*-\s+(.+)$/.test(raw)) {
      const itemVal = raw.replace(/^\s*-\s+/, "").trim().replace(/^["']|["']$/g, "");
      if (itemVal) fmLists[activeListKey] = [...(fmLists[activeListKey] || []), itemVal];
    } else if (inTextKey && (raw.startsWith(" ") || raw.startsWith("\t")) && raw.trim()) {
      textLines.push([i + 1, raw.trim()]);
    } else {
      inTextKey = false;
      activeListKey = null;
    }
  }
  return [front, end + 1, textLines, fmLists];
}
