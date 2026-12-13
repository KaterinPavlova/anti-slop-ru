// @ts-check

const WORD_COUNT_RX = /[A-Za-zА-Яа-яЁё0-9]+/g;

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
 * Считает единый индекс заслопленности текста (0..100, меньше = чище) и категорию.
 * @param {Array<{ level: string }>} findings
 * @param {number} wordCount
 * @returns {{ value: number, band: string, errors: number, warnings: number, words: number }}
 */
export function computeSlopScore(findings, wordCount = 100) {
  const errors = findings.filter((f) => f.level === "ERROR").length;
  const warnings = findings.filter((f) => f.level === "WARN").length;
  const points = errors * 8 + warnings * 3;
  const normWords = Math.max(80, wordCount);
  const densityPer100 = (points / normWords) * 100;
  const value = points === 0 ? 0 : Math.min(100, Math.max(1, Math.round(densityPer100 * 3.2)));

  let band = "чисто";
  if (value > 60) band = "сильный слоп";
  else if (value > 35) band = "заметный слоп";
  else if (value > 15) band = "легкий слоп";

  return { value, band, errors, warnings, words: wordCount };
}
