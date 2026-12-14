// @ts-check
import path from "node:path";

import { CODE_EXTS } from "../config/schema.mjs";
import { parseFrontmatterWithLists } from "../extractors/frontmatter.mjs";
import { scanMarkdownLines, stripNonProseSpans } from "../extractors/markdown.mjs";
import { analyzeSeries, analyzeText } from "./shape.mjs";

const WORD_RX = /[А-Яа-яЁёA-Za-z0-9]+(?:-[А-Яа-яЁёA-Za-z0-9]+)*/g;
const FACT_METRIC_RX = /\d+(?:[.,]\d+)?\s*(?:%|₽|\$|€|тыс\.?|млн|млрд|руб\.?|раз(?:а)?|дн(?:я|ей)|час(?:а|ов)?|мин(?:ут[а-я]*)?|сек(?:унд[а-я]*)?|мс|мес\.?|год(?:а|ов|у)?|лет|чел(?:овек)?\.?|мест[а]?|редактор(?:а|ов)?|сотрудник(?:а|ов)?|пользовател(?:я|ей)?|команд[а-я]*|проект(?:а|ов)?|строк[а-я]*|слов[а-я]*|файл(?:а|ов)?|страниц[а-я]*|раздел(?:а|ов)?|каталог(?:а|ов)?)(?![A-Za-zА-Яа-яЁё0-9_])/i;
const YEAR_FACT_RX = /\b(?:19|20)\d{2}\b/;
const MD_TABLE_SEP_RX = /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/;
const HTML_TABLE_OPEN_RX = /<table(?:\s|>)/i;
const LIST_PREFIX_RX = /^\s*(?:[-*+]|\d+[.)])\s+/;
const ABBREV_PROTECT_RX = /\b(?:т\.\s*д|т\.\s*п|т\.\s*е|т\.\s*к|и\.\s*о|см|напр|стр|рис|табл|руб|млн|млрд|тыс|др|пр)\./gi;

const HANDOFF_BY_PROFILE = {
  article: {
    skill: "review-article / review-case (+ reader-critic)",
    blind_spots: [
      "сверить цифры, цены, даты, единицы измерения и источники на противоречия",
      "проверить дубли между текстом, таблицами и врезками, а также статус («факт / пилот / план»)",
      "оценить заголовок, лид, логику выводов и пользу читателю",
    ],
  },
  landing: {
    skill: "review-site (+ reader-critic)",
    blind_spots: [
      "проверить тарифы, ограничения, CTA и разграничение редакций или ролей",
      "заменить оставшиеся общие обещания на конкретное действие и проверяемый эффект",
      "оценить экранный ритм и сценарии решения глазами покупателя",
    ],
  },
  docs: {
    skill: "review-article",
    blind_spots: [
      "сверить CLI-флаги, примеры кода, предусловия и порядок шагов",
      "убрать дубли определений и рекламные подводки в описаниях",
      "упростить тяжелые абзацы с длинными фразами или низким Флешем",
    ],
  },
  social: {
    skill: "review-external (+ reader-critic)",
    blind_spots: [
      "подтвердить все цифры, кейсы и ссылки на первоисточники",
      "убрать выдуманные сценки, морализаторство и рекламную подачу",
      "сохранить живой авторский голос без сглаживания в шаблон",
    ],
  },
  strict: {
    skill: "review-article / review-case (+ reader-critic)",
    blind_spots: [
      "разделить подтвержденный факт, пилот и планы; сверить цифры и цитаты",
      "проверить логику таблиц (одна ось и сопоставимые единицы в столбце)",
      "убрать смысловые повторы и перегруженные конструкции",
    ],
  },
};

function getProfileSpec(profile) {
  return HANDOFF_BY_PROFILE[profile] || HANDOFF_BY_PROFILE.article;
}

/**
 * Извлекает строки риска (таблицы, факты с цифрами, длинные фразы >= 32 слов) из Markdown/текста.
 * @param {string} filePath
 * @param {string} rawText
 */
function scanTextHotspots(filePath, rawText) {
  const ext = filePath === "<stdin>" ? ".md" : path.extname(filePath).toLowerCase();
  if (CODE_EXTS.has(ext) || [".json", ".yaml", ".yml"].includes(ext)) {
    return { tables: [], factLines: [], longSentences: [] };
  }

  const lines = rawText.replace(/^\ufeff/, "").split(/\r\n|\r|\n|\u2028|\u2029/);
  const [, bodyStart] = parseFrontmatterWithLists(lines);
  const scanned = scanMarkdownLines(lines, bodyStart, { isMdx: ext === ".mdx", ignoreQuotes: false });

  /** @type {Array<{ path: string, line: number }>} */
  const tables = [];
  /** @type {Array<{ path: string, line: number }>} */
  const factLines = [];
  /** @type {Array<{ path: string, line: number, words: number, snippet: string }>} */
  const longSentences = [];

  let inMdTable = false;
  let paraText = "";
  let paraStartLine = 0;

  const flushParagraph = () => {
    const trimmed = paraText.trim();
    if (!trimmed) {
      paraText = "";
      paraStartLine = 0;
      return;
    }
    const guarded = trimmed.replace(ABBREV_PROTECT_RX, (m) => m.slice(0, -1) + "\x00");
    for (const part of guarded.split(/(?<=[.!?…])\s+/)) {
      const sent = part.replaceAll("\x00", ".").trim();
      const words = (sent.match(WORD_RX) || []).length;
      if (words >= 32) {
        longSentences.push({
          path: filePath,
          line: paraStartLine,
          words,
          snippet: sent.slice(0, 72) + (sent.length > 72 ? "…" : ""),
        });
      }
    }
    paraText = "";
    paraStartLine = 0;
  };

  for (let i = 0; i < scanned.length; i++) {
    const entry = scanned[i];
    if (entry.inFence || entry.inMath || entry.inCodeTag || entry.inIndentedCode || entry.skippedByPattern) {
      inMdTable = false;
      flushParagraph();
      continue;
    }

    const raw = entry.proseRaw;
    const trimmed = raw.trim();
    if (!trimmed) {
      inMdTable = false;
      flushParagraph();
      continue;
    }

    if (HTML_TABLE_OPEN_RX.test(trimmed)) {
      tables.push({ path: filePath, line: entry.lineNo });
      flushParagraph();
    }

    if (trimmed.startsWith("|")) {
      const next = scanned[i + 1]?.proseRaw?.trim() || "";
      if (!inMdTable && MD_TABLE_SEP_RX.test(next)) {
        tables.push({ path: filePath, line: entry.lineNo });
        inMdTable = true;
      }
      flushParagraph();
    } else {
      inMdTable = false;
    }

    const cleanProse = stripNonProseSpans(raw).replace(LIST_PREFIX_RX, "").trim();
    if (cleanProse && !MD_TABLE_SEP_RX.test(trimmed)) {
      if (FACT_METRIC_RX.test(cleanProse) || YEAR_FACT_RX.test(cleanProse)) {
        factLines.push({ path: filePath, line: entry.lineNo });
      }
    }

    if (
      trimmed.startsWith("#") ||
      trimmed.startsWith("|") ||
      trimmed.startsWith(":::") ||
      trimmed.startsWith("{%") ||
      trimmed.startsWith("---") ||
      entry.inQuote ||
      entry.isListLine
    ) {
      flushParagraph();
      if (entry.isListLine && cleanProse) {
        paraStartLine = entry.lineNo;
        paraText = cleanProse;
        flushParagraph();
      }
      continue;
    }

    if (!paraStartLine) paraStartLine = entry.lineNo;
    paraText += (paraText ? " " : "") + cleanProse;
  }
  flushParagraph();

  return { tables, factLines, longSentences };
}

/**
 * Формирует компактный пакет допроверки для умной модели (координаты риска + слепые зоны профиля).
 * Работает детерминированно за 0 токенов на базе shape и сканера разметки.
 *
 * @param {Array<{ path: string, text: string }>} inputs
 * @param {{
 *   profile: string,
 *   series?: Record<string, any> | null,
 *   commentSeparator?: string | null,
 * }} opts
 */
export function buildHandoff(inputs, { profile = "article", series = null, commentSeparator = null } = {}) {
  const spec = getProfileSpec(profile);
  /** @type {Array<{ path: string, line: number, words: number, snippet: string }>} */
  const longSentences = [];
  /** @type {Array<{ path: string, line: number }>} */
  const tables = [];
  /** @type {Array<{ path: string, line: number }>} */
  const factLines = [];
  /** @type {Array<{ path: string, words: number, flesch_ru: number, p90_words: number, genitive_chains: number, passive_constructions: number, tautologies_count: number, flags: string[] }>} */
  const shapeAlerts = [];
  /** @type {Array<{ path: string, words: [string, string], stem: string }>} */
  const tautologies = [];
  const proseInputs = [];

  for (const item of inputs) {
    const ext = item.path === "<stdin>" ? ".md" : path.extname(item.path).toLowerCase();
    const isCodeOrData = CODE_EXTS.has(ext) || [".json", ".yaml", ".yml"].includes(ext);
    const { tables: tbls, factLines: facts, longSentences: longs } = scanTextHotspots(item.path, item.text);
    tables.push(...tbls);
    factLines.push(...facts);
    longSentences.push(...longs);

    if (!isCodeOrData) {
      proseInputs.push(item);
      const sh = analyzeText(item.text, { path: item.path });
      if (sh.words >= 120) {
        const flags = [];
        if (sh.flesch_ru < 40) flags.push(`Флеш=${sh.flesch_ru}`);
        if (sh.p90_words >= 30) flags.push(`p90=${sh.p90_words} сл.`);
        if (sh.genitive_chains >= 3) flags.push(`цепочки род.п.: ${sh.genitive_chains}`);
        if (sh.passive_constructions >= 5) flags.push(`пассивов: ${sh.passive_constructions}`);
        if (sh.tautologies.length >= 4) flags.push(`тавтологий: ${sh.tautologies.length}`);
        if (flags.length) {
          shapeAlerts.push({
            path: item.path,
            words: sh.words,
            flesch_ru: sh.flesch_ru,
            p90_words: sh.p90_words,
            genitive_chains: sh.genitive_chains,
            passive_constructions: sh.passive_constructions,
            tautologies_count: sh.tautologies.length,
            flags,
          });
        }
      }
      for (const tau of (sh.tautologies || []).slice(0, 3)) {
        tautologies.push({ path: item.path, words: tau.words, stem: tau.stem });
      }
    }
  }

  longSentences.sort((a, b) => b.words - a.words);
  shapeAlerts.sort((a, b) => a.flesch_ru - b.flesch_ru || b.p90_words - a.p90_words);

  let effectiveSeries = series;
  if (!effectiveSeries && proseInputs.length >= 2 && proseInputs.length <= 60) {
    effectiveSeries = analyzeSeries(proseInputs, { commentSeparator });
  }
  const seriesRepeats = effectiveSeries && !effectiveSeries.ok
    ? {
        repeated_openers: effectiveSeries.repeated_openers || [],
        repeated_closers: effectiveSeries.repeated_closers || [],
      }
    : null;

  return {
    needs_llm_review: true,
    skill: spec.skill,
    blind_spots: spec.blind_spots,
    hotspots: {
      long_sentences_count: longSentences.length,
      long_sentences: longSentences.slice(0, 5),
      tables_count: tables.length,
      tables: tables.slice(0, 8),
      fact_lines_count: factLines.length,
      fact_lines: factLines.slice(0, 10),
      shape_alerts_count: shapeAlerts.length,
      shape_alerts: shapeAlerts.slice(0, 5),
      tautologies_count: tautologies.length,
      tautologies: tautologies.slice(0, 5),
      series_repeats: seriesRepeats,
    },
  };
}
