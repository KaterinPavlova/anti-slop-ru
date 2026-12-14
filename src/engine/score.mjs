// @ts-check

const WORD_COUNT_RX = /[A-Za-zА-Яа-яЁё0-9]+/g;

const NON_SLOP_EXACT = new Set([
  "calque-punctuation",
  "artifact-hidden-char",
  "artifact-narrow-space",
  "artifact-leaked-url",
  "artifact-html-entity",
  "artifact-mixed-script",
]);
const NON_SLOP_PREFIXES = ["typo-", "md-", "social-", "gram-", "lt-", "yaspeller", "hunspell", "vale", "markdownlint"];

/**
 * Определяет, относится ли находка к стилистическому слопу (а не к техдефектам, типографике или грамматике).
 * @param {{ rule_id?: string }} finding
 * @returns {boolean}
 */
export function isSlopFinding(finding) {
  const rid = String(finding?.rule_id || "");
  if (!rid) return true;
  if (NON_SLOP_EXACT.has(rid)) return false;
  return !NON_SLOP_PREFIXES.some((prefix) => rid.startsWith(prefix));
}

/**
 * Подсчитывает число слов в тексте (без разметки кода и URL).
 * @param {string} text
 * @returns {number}
 */
export function countApproxWords(text) {
  const noCode = text.replace(/```[\s\S]*?```/g, " ").replace(/`[^`\n]+`/g, " ").replace(/https?:\/\/\S+/g, " ");
  return (noCode.match(WORD_COUNT_RX) || []).length;
}

/**
 * Считает единый индекс заслопленности текста (0..100, меньше = чище) только по сигналам слопа и стиля.
 * @param {Array<{ level: string, rule_id?: string }>} findings
 * @param {number} wordCount
 * @returns {{ value: number, band: string, errors: number, warnings: number, words: number, other: number }}
 */
export function computeSlopScore(findings, wordCount = 100) {
  const slopFindings = findings.filter(isSlopFinding);
  const errors = slopFindings.filter((f) => f.level === "ERROR").length;
  const warnings = slopFindings.filter((f) => f.level === "WARN").length;
  const points = errors * 8 + warnings * 3;
  const normWords = Math.max(80, wordCount);
  const densityPer100 = (points / normWords) * 100;
  const value = points === 0 ? 0 : Math.min(100, Math.max(1, Math.round(densityPer100 * 3.2)));

  let band = "механика чиста, смысл не проверен";
  if (value > 60) band = "сильный слоп";
  else if (value > 35) band = "заметный слоп";
  else if (value > 15) band = "легкий слоп";
  else if (value > 0) band = "единичные сигналы";

  return { value, band, errors, warnings, words: wordCount, other: findings.length - slopFindings.length };
}
