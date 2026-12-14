// @ts-check
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { ConfigError, compileConfigRegex } from "../config/schema.mjs";
import { parseFrontmatterWithLists } from "../extractors/frontmatter.mjs";
import {
  JSX_TAG_STRIP_RX,
  buildJsxAttrRx,
  extractMdxLineText,
  hasJsxComponents,
  scanMarkdownLines,
  stripNonProseSpans,
} from "../extractors/markdown.mjs";

const ABBREV_WORDS = [
  "т. д", "т. п", "т. е", "т. к", "и. о", "см", "напр", "стр", "рис", "табл",
  "гг", "вв", "г", "в", "с", "ул", "д", "кв", "п", "пп", "гл", "ст", "ч",
  "им", "ред", "пер", "изд", "руб", "коп", "млн", "млрд", "тыс", "проф", "акад", "англ", "др", "пр",
];
const SUBORD_WORDS = [
  "что", "чтобы", "который", "которая", "которое", "которые", "которых", "которым",
  "которого", "которой", "если", "когда", "пока", "потому", "поскольку", "так как",
  "хотя", "несмотря", "чем", "будто", "словно", "кто", "где", "куда", "откуда",
  "почему", "насколько", "пусть",
];
const VOICE_MARKERS = [
  "честно", "реально", "правда", "пожалуй", "кажется", "похоже", "видимо",
  "наверное", "впрочем", "кстати", "к сожалению", "возможно", "на мой взгляд",
];

const WB_L = "(?<![А-Яа-яЁёA-Za-z0-9_-])";
const WB_R = "(?![А-Яа-яЁёA-Za-z0-9_-])";
const WORD_RX = /[А-Яа-яЁёA-Za-z0-9]+(?:-[А-Яа-яЁёA-Za-z0-9]+)*/g;
const CYR_WORD_RX = /[А-Яа-яЁё]+/g;
const SUBORD_RX = new RegExp(`${WB_L}(?:${SUBORD_WORDS.map(escapeRx).join("|")})${WB_R}`, "gi");
const VOICE_RX = new RegExp(`${WB_L}(?:${VOICE_MARKERS.map(escapeRx).join("|")})${WB_R}`, "gi");
const INITIAL_RX = /(?<![А-Яа-яЁёA-Za-z0-9_])([А-ЯЁA-Z])\./g;
const SENT_SPLIT_RX = /(?<=[.!?…])\s+(?=[«"(\[]?[А-ЯЁA-Z0-9])/;
const ANY_SENT_SPLIT_RX = /(?<=[.!?…])(?:[«"'\])]*)\s+/;
const QUOTED_SPEECH_RX = /"[^"\n]*"|«[^»\n]*»/g;

const MODAL_RX = new RegExp(
  `${WB_L}(?:не\\s+менее|не\\s+более|при\\s+условии|не|ни|нельзя|только|если|может|могут|возможно|вероятно|примерно|чаще|обычно|иногда|редко|всегда|никогда|надо|нужно|следует|обязан(?:а|о|ы)?|должен|должна|должно|должны)${WB_R}`,
  "gi",
);
/** @type {Array<[RegExp, string]>} */
const MODAL_SYNONYMS = [
  [new RegExp(`${WB_L}име(?:ть|ю|ет|ем|ете|ют|л[аои]?)\\s+возможност[а-яё]*${WB_R}`, "gi"), "может"],
  [new RegExp(`${WB_L}облада(?:ть|ет|ют)\\s+возможност[а-яё]*${WB_R}`, "gi"), "может"],
  [new RegExp(`${WB_L}способ(?:ен|на|но|ны)${WB_R}`, "gi"), "может"],
  [new RegExp(`${WB_L}необходимо${WB_R}`, "gi"), "нужно"],
];
/** @type {Array<[RegExp, string | null]>} */
const CAUSAL_SYNONYMS = [
  [new RegExp(`${WB_L}(?:потому\\s+что|так\\s+как|поскольку|ввиду\\s+того\\s+что)${WB_R}`, "gi"), "ПРИЧИНА_СОЮЗ"],
  [new RegExp(`${WB_L}(?:поэтому|вследствие\\s+чего|из-за|благодаря|вследствие|прив(?:ел|ёл|ела|ело|ели)\\s+к)${WB_R}`, "gi"), null],
];
const CAUSALITY_RX = new RegExp(
  `${WB_L}(?:ПРИЧИНА_СОЮЗ|поэтому|из-за|благодаря|вследствие|прив(?:ел|ёл|ела|ело|ели)\\s+к)${WB_R}`,
  "gi",
);
const INFORMAL_ADDRESS_RX = new RegExp(
  `${WB_L}(?:ты|тебя|тебе|тобой|тобою|тво(?:й|я|е|ё|и|его|ей|ему|ем|ём|им|ими|их|ю))${WB_R}`,
  "gi",
);
const FORMAL_ADDRESS_RX = new RegExp(
  `${WB_L}(?:вы|вас|вам|вами|ваш(?:а|е|и|его|ей|ему|ем|ём|им|ими|их|у)?)${WB_R}`,
  "gi",
);

const PAIRED_RELATIONS = [
  ["на входе … на выходе", new RegExp(`${WB_L}на\\s+входе${WB_R}`, "i"), new RegExp(`${WB_L}на\\s+выходе${WB_R}`, "i")],
  ["с одной стороны … с другой стороны", new RegExp(`${WB_L}с\\s+одной\\s+стороны${WB_R}`, "i"), new RegExp(`${WB_L}с\\s+другой\\s+стороны${WB_R}`, "i")],
  ["сначала … потом", new RegExp(`${WB_L}сначала${WB_R}`, "i"), new RegExp(`${WB_L}потом${WB_R}`, "i")],
  ["либо … либо", new RegExp(`${WB_L}либо${WB_R}`, "i"), new RegExp(`${WB_L}либо${WB_R}`, "i")],
  ["если … то", new RegExp(`${WB_L}если${WB_R}`, "i"), new RegExp(`${WB_L}то${WB_R}`, "i")],
  ["чем … тем", new RegExp(`${WB_L}чем${WB_R}`, "i"), new RegExp(`${WB_L}тем${WB_R}`, "i")],
];

const NUMBER_TOKEN_RX = /(?<![A-Za-zА-Яа-яЁё0-9_/.-])\d+(?:[\s\u00A0\u202F]\d{3})*(?:[.,]\d+)?(?:\s*%|[₽$€])?(?![A-Za-zА-Яа-яЁё0-9_/.-])/g;
const MD_LINK_TARGET_RX = /\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g;
const RAW_URL_RX = /https?:\/\/[^\s)>\]"'»]+/g;
const TAUTOLOGY_STOP = new Set([
  "который", "которая", "которое", "которые", "которых", "которым", "потому", "поэтому",
  "может", "можно", "нужно", "должен", "будет", "будут", "только", "чтобы", "когда",
  "после", "перед", "между", "очень", "более", "менее", "также", "всего", "каждый",
  "другой", "другая", "другое", "другие", "своего", "своему", "этого", "этому",
  "такой", "такого", "таким", "данный", "самый", "через", "время",
]);
const REDUPLICATIVE_IDIOMS_RX = new RegExp(
  `${WB_L}(?:день\\s+ото\\s+дня|год\\s+от\\s+года|раз\\s+за\\s+разом|шаг\\s+за\\s+шагом|друг\\s+(?:друга|другу|другом|о\\s+друге)|время\\s+от\\s+времени|из\\s+года\\s+в\\s+год|час\\s+от\\s+часу|один\\s+на\\s+один|лицом\\s+к\\s+лицу)${WB_R}`,
  "gi",
);
const TAUTOLOGY_TAILS = [
  "остями", "остью", "остей", "ости", "ость", "ением", "анием", "ения", "ания", "ение", "ание",
  "иями", "иям", "иях", "овать", "ивать", "ывать", "ешься", "ются", "ятся",
  "ться", "ого", "его", "ому", "ему", "ыми", "ими", "ами", "ями",
  "ать", "ять", "ить", "еть", "ешь", "ишь", "яет", "ет", "ит", "ут", "ют", "ят",
  "ый", "ий", "ой", "ая", "яя", "ое", "ее", "ые", "ие",
  "ов", "ев", "ей", "ах", "ях", "ам", "ям", "ом", "ем", "ую", "юю",
  "а", "я", "о", "е", "у", "ю", "ы", "и", "ь",
];
const UNMISTAKABLE_GENITIVE_RX = /^[а-яё]{4,}(?:ния|тия|вия|ции|ости|ести|ов|ев|ей|ий|ых|их|ого|его)$/i;
const GENITIVE_CHAIN_WORD_RX = /^[а-яё]{3,}(?:ния|тия|вия|ции|ости|ести|ов|ев|ей|ий|ых|их|ого|его|[аяыи])$/i;
const CHAIN_BREAK_POS_RX = /^(?:в|во|на|с|со|к|ко|у|о|об|обо|и|а|но|или|да|же|бы|ли|не|ни|по|из|за|от|до|для|при|без|под|над|про|через|между|что|как|где|если|когда|потому|так|уже|еще|ещё|очень|это|эти|все|весь|вчера|сегодня|завтра|дома|справа|слева|сначала|снова|сразу|туда|сюда|всегда|никогда|иногда|тогда|куда|откуда|внутри|снаружи|позади|впереди|дважды|трижды|однажды|нельзя|пора|надо|нужно|можно|мало|много|почти|совсем)$/i;
const CHAIN_VERB_OR_NOM_ADJ_RX = /(?:ться|тся|[аяеиоуы]ть|[дсзй]ти|чь|ешь|[её]шь|ишь|ете|[её]те|ите|емся|[её]мся|имся|ут|ют|ат|ят|ет|ит|[аяеиоуы]л[аои]?|л[аои]сь|ые|ие|ая|яя|ое|ее)$/i;
const SHORT_PARTICIPLE_STEMS = [
  "написан", "сделан", "создан", "передан", "выдан", "задан", "собран", "выбран", "разобран", "убран",
  "признан", "связан", "показан", "указан", "доказан", "назван", "вызван", "описан", "подписан", "записан", "вписан",
  "прочитан", "сломан", "сорван", "закрыт", "открыт", "скрыт", "покрыт", "принят", "занят", "снят", "начат",
  "поднят", "понят", "забыт", "разбит", "сжат", "ст[её]рт", "разв[её]рнут", "св[её]рнут",
  "выполнен", "заполнен", "дополнен", "проверен", "замерен", "потерян", "рассмотрен", "предусмотрен", "ускорен",
  "внедр[её]н", "перенес[её]н", "отмен[её]н", "измен[её]н", "замен[её]н", "утвержд[её]н", "подтвержд[её]н",
  "одобрен", "отклон[её]н", "удал[её]н", "отправлен", "добавлен", "исправлен", "подготовлен", "оформлен",
  "обнаружен", "запущен", "включ[её]н", "выключен", "исключ[её]н", "назначен", "получен", "прекращ[её]н",
  "определ[её]н", "установлен", "обновл[её]н", "раздел[её]н", "настроен", "построен", "перестроен", "устроен",
  "встроен", "подключ[её]н", "реш[её]н", "сохран[её]н", "защищ[её]н", "запрещ[её]н", "разреш[её]н",
  "ограничен", "остановлен", "выделен", "учт[её]н", "поддержан", "составлен", "представлен", "доставлен", "выставлен",
  "выгружен", "загружен", "перегружен", "разгружен", "погружен", "устран[её]н",
  "(?:пере|в|про|за|при|до|вы|от|с|под)вед[её]н", "вынесен", "принесен", "отнесен", "уведомлен",
].join("|");
const PASSIVE_PARTICIPLE_BODY = `(?:[а-яё]{2,}(?:ова|ева|ирова|изирова)н(?:а|о|ы)?|(?:${SHORT_PARTICIPLE_STEMS})(?:а|о|ы)?)`;
const PASSIVE_AUX_PART_RX = new RegExp(
  `${WB_L}(?:(?:бы(?:л|ла|ло|ли|ть)|буд(?:ет|ут)|стан(?:ет|ут))\\s+)?${PASSIVE_PARTICIPLE_BODY}${WB_R}`,
  "gi",
);
const REFLEXIVE_VERB_RX = new RegExp(
  `${WB_L}[а-яё]{4,}(?:ает|яет|ует|юет|еет|ит|ет|ают|яют|уют|юют|ят|ут)ся${WB_R}`,
  "gi",
);
const PASSIVE_MANNER_RX = new RegExp(
  `${WB_L}(?:автоматически|вручную|принудительно|централизованно|системой|сервером|скриптом|движком|модулем|алгоритмом|пользователем|администратором|редактором|оператором|роботом|программой|командой|комиссией)${WB_R}`,
  "i",
);
const AGENT_PREP_INSTR_RX = new RegExp(
  `(?<!${WB_L}(?:с|со|под|над|между|перед|за|при|в|на|о|об|по|к|от|до|для|из|без)\\s+)${WB_L}[а-яё]{4,}(?:ом|ем|ём|ою|ею|ью|ами|ями)${WB_R}`,
  "gi",
);
const NON_AGENT_INSTR_RX = /^(?:образом|временем|целом|итогом|утром|вечером|днем|ночью|летом|зимой|весной|осенью|разом|рядом|шагом|боком|рукой)$/i;
const REFLEXIVE_SELF_RX = new RegExp(`${WB_L}сам(?:а|о|и)?${WB_R}`, "i");

const NON_PASSIVE_REFLEXIVE_RX = /^(?:занима|пользу|обща|интересу|увлека|восхища|горди|довольно|довольству|явля|станов|каж|оказыва|оста|наде|бо|сме|улыба|соглаша|сомнева|стара|пыта|руководству|обменива|дел|отлича|ограничива|сталкива|стрем|добива|наслажда|любу|распоряжа|обзавод|владе)/i;

function countPassiveConstructions(sents) {
  let total = 0;
  for (const s of sents) {
    total += (s.match(PASSIVE_AUX_PART_RX) || []).length;
    for (const clause of s.split(/[,;—–]/)) {
      if (REFLEXIVE_SELF_RX.test(clause)) continue;
      const rMatches = (clause.match(REFLEXIVE_VERB_RX) || []).filter((m) => !NON_PASSIVE_REFLEXIVE_RX.test(m));
      if (!rMatches.length) continue;
      let hasAgentOrManner = PASSIVE_MANNER_RX.test(clause);
      if (!hasAgentOrManner) {
        AGENT_PREP_INSTR_RX.lastIndex = 0;
        for (const im of clause.matchAll(AGENT_PREP_INSTR_RX)) {
          if (!NON_AGENT_INSTR_RX.test(im[0])) {
            hasAgentOrManner = true;
            break;
          }
        }
      }
      if (hasAgentOrManner) total += rMatches.length;
    }
  }
  return total;
}
const NOT_ONLY_PAIR_RX = new RegExp(`${WB_L}не\\s+только(?=${WB_R}[^\\n.!?]*${WB_L}(?:но|а)\\s+и${WB_R})`, "gi");

function escapeRx(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function protectAbbreviations(text) {
  const guard = "\x00";
  let work = text;
  for (const abbr of ABBREV_WORDS) {
    const rx = new RegExp(`(?<![А-Яа-яЁё0-9_])${escapeRx(abbr)}\\.`, "gi");
    work = work.replace(rx, (m) => `${m.slice(0, -1)}${guard}`);
  }
  work = work.replace(INITIAL_RX, `$1${guard}`);
  return [work, guard];
}

const EDITORIAL_NOTE_RX = /\[(?:уточнить(?:\s+(?:у\s+автора|[^:\]]+))?|нужен\s+факт|вопрос(?:\s+(?:для\s+)?автору)?|автору|примечание(?:\s+(?:для\s+автора|автору))?)(?:\s*:[^\]]*)?\]|\((?:вопрос\s+(?:для\s+)?автору|уточнить|автору|примечание(?:\s+(?:для\s+автора|автору))?)\s*:[^)\n]*\)/gi;

const HTML_STRUCT_SPLIT_RX = /(<\/?(?:table|thead|tbody|tfoot|colgroup|col|tr|td|th|caption|details|summary|p|div|section|li)\b[^>]*>)/gi;
const HTML_TABLE_TAG_RX = /<\/?(?:table|thead|tbody|tfoot|colgroup|col|tr|td|th|caption)\b[^>]*>/i;
const HTML_BLOCK_END_TAG_RX = /^<\/(?:td|th|tr|table|caption|summary|p|div|li)\s*>$/i;

function ensureSentenceEnding(text, replaceTrailingColon = false) {
  let trimmed = text.trim();
  if (!trimmed) return "";
  if (replaceTrailingColon && trimmed.endsWith(":")) {
    trimmed = trimmed.slice(0, -1).trimEnd();
    if (!trimmed) return "";
  }
  const tailStripped = trimmed.replace(/[»")\]\s]+$/, "");
  if (/[.!?…:]$/.test(tailStripped)) return trimmed;
  return `${trimmed}.`;
}

function cleanProseFragment(fragment) {
  let cleaned = fragment.replace(JSX_TAG_STRIP_RX, " ");
  cleaned = cleaned.replace(/^\s*(?:[-*+]|\d+\.)\s+/, "");
  cleaned = cleaned.replace(/[*_`>]+/g, "").replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned.startsWith("#") || cleaned.startsWith("|") || cleaned.startsWith(":::") || cleaned.startsWith("{%") || cleaned.startsWith("---")) {
    return "";
  }
  return cleaned;
}

/**
 * Извлекает чистую прозу без frontmatter, кода, таблиц, заголовков и ссылок.
 * Корректно делит ячейки HTML-таблиц и JSX-компоненты на самостоятельные предложения.
 * @param {string} raw
 * @param {{ path?: string }} opts
 */
export function extractProseText(raw, { path: filePath = "<stdin>" } = {}) {
  const lines = raw.replace(/^\ufeff/, "").split(/\r\n|\r|\n|\u2028|\u2029/);
  const [, bodyStart] = parseFrontmatterWithLists(lines);
  const jsxMode = path.extname(filePath).toLowerCase() === ".mdx" || hasJsxComponents(lines, bodyStart);
  const scanned = scanMarkdownLines(lines, bodyStart, { isMdx: jsxMode, ignoreQuotes: false });
  const jsxAttrRx = buildJsxAttrRx();
  const kept = [];
  let tableDepth = 0;
  let inOpenJsxTag = false;

  const closeLastSentence = (replaceColon = false) => {
    if (kept.length) kept[kept.length - 1] = ensureSentenceEnding(kept[kept.length - 1], replaceColon);
  };

  for (const entry of scanned) {
    if (entry.inFence || entry.inMath || entry.inCodeTag || entry.inQuote || entry.inIndentedCode || entry.skippedByPattern) {
      if (tableDepth > 0) closeLastSentence(true);
      continue;
    }
    if (entry.isBlank || !entry.proseRaw.trim()) {
      if (tableDepth > 0) closeLastSentence(true);
      continue;
    }

    const rawLine = entry.proseRaw;
    const trimmed = rawLine.trim();
    if (jsxMode && /^(?:import|export)\s+/.test(trimmed)) continue;

    if (
      jsxMode &&
      (inOpenJsxTag || (/^<\/?[A-Za-z]/.test(trimmed) && !HTML_TABLE_TAG_RX.test(trimmed)))
    ) {
      const [extracted, nextOpen] = extractMdxLineText(rawLine, inOpenJsxTag, jsxAttrRx);
      inOpenJsxTag = nextOpen;
      if (extracted) {
        const cleaned = cleanProseFragment(stripNonProseSpans(extracted));
        if (cleaned) kept.push(ensureSentenceEnding(cleaned));
      }
      continue;
    }

    const preCleaned = stripNonProseSpans(rawLine);
    if (!preCleaned.trim()) continue;
    const sPre = preCleaned.trim();
    if (sPre.startsWith("#") || sPre.startsWith("|") || sPre.startsWith(":::") || sPre.startsWith("{%") || sPre.startsWith("---")) {
      continue;
    }

    if (tableDepth > 0 && entry.isListLine) closeLastSentence(true);

    const parts = preCleaned.includes("<") ? preCleaned.split(HTML_STRUCT_SPLIT_RX) : [preCleaned];
    for (const part of parts) {
      if (!part) continue;
      if (part.startsWith("<") && HTML_STRUCT_SPLIT_RX.test(part)) {
        HTML_STRUCT_SPLIT_RX.lastIndex = 0;
        if (/^<table(?:\s|>)/i.test(part) && !part.endsWith("/>")) tableDepth++;
        else if (/^<\/table\s*>$/i.test(part)) {
          closeLastSentence(true);
          tableDepth = Math.max(0, tableDepth - 1);
        } else if (HTML_BLOCK_END_TAG_RX.test(part)) {
          closeLastSentence(tableDepth > 0);
        } else if (/^<(?:td|th)\b/i.test(part)) {
          closeLastSentence(true);
        }
        continue;
      }
      HTML_STRUCT_SPLIT_RX.lastIndex = 0;
      const frag = cleanProseFragment(part);
      if (!frag) continue;
      const hasJsxAttr = jsxMode && /\b(?:title|subtitle|description|summary|excerpt|alt|label|placeholder)="[^"]*"/.test(rawLine);
      kept.push(hasJsxAttr ? ensureSentenceEnding(frag) : frag);
    }
  }
  if (tableDepth > 0) closeLastSentence(true);
  return kept.join("\n");
}

function splitSentences(prose) {
  const [work, guard] = protectAbbreviations(prose);
  const out = [];
  for (const part of work.split(SENT_SPLIT_RX)) {
    const restored = part.replaceAll(guard, ".").trim();
    if ((restored.match(WORD_RX) || []).length >= 1) out.push(restored);
  }
  return out;
}

function splitAllSentences(prose) {
  const [work, guard] = protectAbbreviations(prose);
  const out = [];
  for (const rawPara of work.split(/\n\s*\n/)) {
    const para = rawPara.trim();
    if (!para) continue;
    for (const part of para.split(ANY_SENT_SPLIT_RX)) {
      const restored = part.replaceAll(guard, ".").trim();
      if (restored) out.push(restored);
    }
  }
  return out;
}

function countSyllables(word) {
  const clean = word.toLowerCase();
  const ruGroups = clean.match(/[аеёиоуыэюя]+/g);
  if (ruGroups) return ruGroups.length;
  if (/[а-яё]/i.test(clean)) return 0;
  const enGroups = clean.match(/[aeiouy]+/g);
  if (enGroups) return enGroups.length;
  return 1;
}

function stemRuForTautology(w) {
  let low = w.toLowerCase().replace(/ё/g, "е");
  if (low.length < 5 || TAUTOLOGY_STOP.has(low)) return null;
  for (const tail of TAUTOLOGY_TAILS) {
    if (low.endsWith(tail) && low.length - tail.length >= 4) {
      low = low.slice(0, -tail.length);
      break;
    }
  }
  if (low.length >= 6 && /[жшчщ]ат$/.test(low)) {
    low = low.slice(0, -2);
  }
  if (low.length > 5 && low.endsWith("к") && /[аеиоуыяюлрнмтд]$/.test(low.slice(0, -1))) {
    low = low.slice(0, -1);
  }
  return low;
}

function detectTautologies(sentences) {
  const found = [];
  const seenKeys = new Set();
  const sentTokens = sentences.map((sent) => {
    const clean = sent.replace(REDUPLICATIVE_IDIOMS_RX, " ");
    return (clean.match(CYR_WORD_RX) || [])
      .map((w, idx) => [w, stemRuForTautology(w), idx])
      .filter(([, s]) => Boolean(s));
  });

  // 1. Повторы внутри одного предложения (на расстоянии >= 2 слов друг от друга)
  for (let i = 0; i < sentTokens.length; i++) {
    const toks = sentTokens[i];
    for (let a = 0; a < toks.length; a++) {
      for (let b = a + 1; b < toks.length; b++) {
        if (toks[b][2] - toks[a][2] < 2) continue;
        if (toks[a][1] === toks[b][1]) {
          const stem = toks[a][1];
          const pairKey = `${i}:${i}:${stem}`;
          if (!seenKeys.has(pairKey)) {
            seenKeys.add(pairKey);
            found.push({ sentencePair: [i + 1, i + 1], words: [toks[a][0], toks[b][0]], stem });
          }
          break;
        }
      }
    }
  }

  // 2. Повторы между соседними предложениями
  for (let i = 0; i < sentTokens.length - 1; i++) {
    const w1 = sentTokens[i];
    const w2 = sentTokens[i + 1];
    const map1 = new Map();
    for (const [word, stem] of w1) {
      if (!map1.has(stem)) map1.set(stem, word);
    }
    for (const [word2, stem2] of w2) {
      if (map1.has(stem2)) {
        const word1 = map1.get(stem2);
        const pairKey = `${i}:${i + 1}:${stem2}`;
        if (!seenKeys.has(pairKey)) {
          seenKeys.add(pairKey);
          found.push({ sentencePair: [i + 1, i + 2], words: [word1, word2], stem: stem2 });
        }
      }
    }
  }
  return found;
}

function countGenitiveChains(sentences) {
  let chains = 0;
  for (const s of sentences) {
    // Разбиваем по знакам препинания: запятые и тире рвут цепочку падежей
    const clauses = s.split(/(?:[,;:—–()]+|\s--\s)/);
    for (const clause of clauses) {
      const words = clause.match(CYR_WORD_RX) || [];
      let runWords = [];
      const flushRun = () => {
        if (runWords.length >= 4) {
          const tailWords = runWords.slice(1);
          const allGenLike = tailWords.every((w) => GENITIVE_CHAIN_WORD_RX.test(w));
          const hasClearGen = runWords.some((w) => UNMISTAKABLE_GENITIVE_RX.test(w));
          if (allGenLike && (hasClearGen || runWords.length >= 5)) chains++;
        }
        runWords = [];
      };
      for (const w of words) {
        if (CHAIN_BREAK_POS_RX.test(w) || CHAIN_VERB_OR_NOM_ADJ_RX.test(w)) {
          flushRun();
          continue;
        }
        if (GENITIVE_CHAIN_WORD_RX.test(w) || runWords.length === 0) {
          runWords.push(w);
        } else {
          flushRun();
        }
      }
      flushRun();
    }
  }
  return chains;
}

function percentile(sortedVals, frac) {
  if (!sortedVals.length) return 0;
  const idx = Math.min(sortedVals.length - 1, Math.floor(frac * sortedVals.length));
  return sortedVals[idx];
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

/**
 * Считает метрики ритма, читаемости (Флеш-Оборнева) и синтаксического разнообразия текста.
 * @param {string} raw
 * @param {{ path?: string }} opts
 */
export function analyzeText(raw, { path: filePath = "<stdin>" } = {}) {
  const prose = extractProseText(raw, { path: filePath });
  const sents = splitSentences(prose);
  const lengths = sents.map((s) => (s.match(WORD_RX) || []).length);
  const n = lengths.length;
  if (!n) {
    return {
      path: filePath,
      words: 0,
      sentences: 0,
      mean_words: 0,
      median_words: 0,
      p90_words: 0,
      sd_words: 0,
      step_words: 0,
      subord_per_sent: 0,
      commas_per_sent: 0,
      voice_markers: 0,
      flesch_ru: 0,
      genitive_chains: 0,
      passive_constructions: 0,
      tautologies: [],
    };
  }
  const totalWords = lengths.reduce((a, b) => a + b, 0);
  const allWords = prose.match(WORD_RX) || [];
  let totalSyllables = 0;
  for (const w of allWords) totalSyllables += countSyllables(w);
  const mean = totalWords / n;
  const asw = totalWords ? totalSyllables / totalWords : 1;
  const fleschRu = round1(Math.max(0, Math.min(100, 206.835 - 1.3 * mean - 60.1 * asw)));
  const sortedLen = [...lengths].sort((a, b) => a - b);
  const mid = Math.floor(n / 2);
  const median = n % 2 === 1 ? sortedLen[mid] : (sortedLen[mid - 1] + sortedLen[mid]) / 2;
  const p90 = percentile(sortedLen, 0.9);
  const sd = Math.sqrt(lengths.reduce((acc, x) => acc + (x - mean) ** 2, 0) / n);
  let step = 0;
  if (n > 1) {
    let diffSum = 0;
    for (let i = 0; i < n - 1; i++) diffSum += Math.abs(lengths[i] - lengths[i + 1]);
    step = diffSum / (n - 1);
  }
  const subords = sents.reduce((acc, s) => acc + (s.match(SUBORD_RX) || []).length, 0);
  const commas = sents.reduce((acc, s) => acc + (s.split(",").length - 1), 0);
  const voiceMarkers = (prose.match(VOICE_RX) || []).length;
  const genitiveChains = countGenitiveChains(sents);
  const passiveConstructions = countPassiveConstructions(sents);
  const tautologies = detectTautologies(sents);

  return {
    path: filePath,
    words: totalWords,
    sentences: n,
    mean_words: round2(mean),
    median_words: round2(median),
    p90_words: p90,
    sd_words: round2(sd),
    step_words: round2(step),
    subord_per_sent: round2(subords / n),
    commas_per_sent: round2(commas / n),
    voice_markers: voiceMarkers,
    flesch_ru: fleschRu,
    genitive_chains: genitiveChains,
    passive_constructions: passiveConstructions,
    tautologies,
  };
}

/**
 * Оценивает, не сжала ли правка ритм текста в однообразную «гребенку».
 */
export function compareShapes(before, after) {
  const pctDelta = (a, b) => (a === 0 ? null : round1(((b - a) / a) * 100));
  const deltas = {
    words_pct: pctDelta(before.words, after.words),
    p90_pct: pctDelta(before.p90_words, after.p90_words),
    sd_pct: pctDelta(before.sd_words, after.sd_words),
    step_pct: pctDelta(before.step_words, after.step_words),
    subord_pct: pctDelta(before.subord_per_sent, after.subord_per_sent),
    voice_markers_diff: after.voice_markers - before.voice_markers,
    flesch_diff: round1((after.flesch_ru || 0) - (before.flesch_ru || 0)),
    tautologies_diff: (after.tautologies?.length || 0) - (before.tautologies?.length || 0),
    passive_diff: (after.passive_constructions || 0) - (before.passive_constructions || 0),
  };

  const reasons = [];
  const enough = before.sentences >= 5 && after.sentences >= 5;
  if (enough) {
    const p90D = deltas.p90_pct ?? 0;
    const sdD = deltas.sd_pct ?? 0;
    const stepD = deltas.step_pct ?? 0;
    const subD = deltas.subord_pct ?? 0;
    if (p90D <= -25 && (sdD <= -25 || stepD <= -25)) {
      reasons.push(`резко сжался длинный ритм (p90 ${p90D >= 0 ? "+" : ""}${p90D}%, разброс ${sdD >= 0 ? "+" : ""}${sdD}%)`);
    }
    if (before.sd_words >= 4.5 && after.sd_words < 3.0) {
      reasons.push(`предложения стали однообразными по длине (ст.откл ${before.sd_words} -> ${after.sd_words})`);
    }
    if (p90D <= -20 && subD <= -40 && before.subord_per_sent >= 0.4) {
      reasons.push(`упала сложность фраз (придаточных ${subD >= 0 ? "+" : ""}${subD}% при сжатии p90 ${p90D >= 0 ? "+" : ""}${p90D}%)`);
    }
  }
  if (before.voice_markers >= 2 && after.voice_markers === 0) {
    reasons.push("исчезли все авторские оговорки и маркеры живой речи");
  }
  return { flattened: Boolean(reasons.length), enough_sentences: enough, reasons, deltas };
}

function normalizeForModalFidelity(text) {
  let out = text.replace(NOT_ONLY_PAIR_RX, " ");
  for (const [rx, repl] of MODAL_SYNONYMS) {
    rx.lastIndex = 0;
    out = out.replace(rx, repl);
  }
  return out;
}

function normalizeForCausalFidelity(text) {
  let out = text;
  for (const [rx, repl] of CAUSAL_SYNONYMS) {
    if (!repl) continue;
    rx.lastIndex = 0;
    out = out.replace(rx, repl);
  }
  return out;
}

function countTokens(rx, text) {
  const counts = new Map();
  rx.lastIndex = 0;
  for (const m of text.matchAll(rx)) {
    const k = m[0].replace(/\s+/g, " ").trim().toLowerCase();
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  return counts;
}

function diffCounters(a, b) {
  const missing = [];
  for (const [k, v] of a.entries()) {
    const diff = v - (b.get(k) || 0);
    for (let i = 0; i < diff; i++) missing.push(k);
  }
  return missing.sort();
}

function extractFactNumbers(prose) {
  const counts = new Map();
  NUMBER_TOKEN_RX.lastIndex = 0;
  for (const m of prose.matchAll(NUMBER_TOKEN_RX)) {
    const norm = m[0]
      .replace(/[\s\u00A0\u202F]+/g, "")
      .replace(/,/g, ".");
    counts.set(norm, (counts.get(norm) || 0) + 1);
  }
  return counts;
}

function extractLinkTargets(raw) {
  const counts = new Map();
  MD_LINK_TARGET_RX.lastIndex = 0;
  for (const m of raw.matchAll(MD_LINK_TARGET_RX)) {
    const u = m[1].trim();
    if (u) counts.set(u, (counts.get(u) || 0) + 1);
  }
  const withoutMd = raw.replace(MD_LINK_TARGET_RX, "]");
  RAW_URL_RX.lastIndex = 0;
  for (const m of withoutMd.matchAll(RAW_URL_RX)) {
    const u = m[0].replace(/[.,;:!?]+$/, "");
    if (u) counts.set(u, (counts.get(u) || 0) + 1);
  }
  return counts;
}

function addressRegister(prose) {
  const unquoted = prose.replace(QUOTED_SPEECH_RX, " ");
  const hasInf = new RegExp(INFORMAL_ADDRESS_RX.source, "i").test(unquoted);
  const hasForm = new RegExp(FORMAL_ADDRESS_RX.source, "i").test(unquoted);
  if (hasInf && hasForm) return "mixed";
  if (hasInf) return "informal";
  if (hasForm) return "formal";
  return "none";
}

function intactPairCount(sentences, rx1, rx2) {
  let count = 0;
  for (const s of sentences) {
    const m1 = rx1.exec(s);
    if (m1) {
      const tail = s.slice(m1.index + m1[0].length);
      if (rx2.test(tail)) count++;
    }
  }
  return count;
}

function hasSplitPair(sentences, rx1, rx2) {
  for (let i = 0; i < sentences.length - 1; i++) {
    if (rx1.test(sentences[i]) && rx2.test(sentences[i + 1])) return true;
  }
  return false;
}

/**
 * Сверяет смысловые и фактические инварианты ДО и ПОСЛЕ правки:
 * модальность/отрицания, причинность, ты/вы, парные союзы, числа/проценты и ссылки.
 */
export function compareFidelity(beforeRaw, afterRaw, { beforePath = "<before>", afterPath = "<after>" } = {}) {
  const beforeProse = extractProseText(beforeRaw, { path: beforePath }).replace(EDITORIAL_NOTE_RX, " ");
  const afterProse = extractProseText(afterRaw, { path: afterPath }).replace(EDITORIAL_NOTE_RX, " ");
  const issues = [];

  const stripQuestions = (p) => splitAllSentences(p).filter((s) => !/\?[«"')\]\s]*$/.test(s)).join("\n");
  const bMod = countTokens(MODAL_RX, normalizeForModalFidelity(stripQuestions(beforeProse)));
  const aMod = countTokens(MODAL_RX, normalizeForModalFidelity(stripQuestions(afterProse)));
  const modMissing = diffCounters(bMod, aMod);
  const modAdded = diffCounters(aMod, bMod);
  if (modMissing.length && modAdded.length) {
    issues.push(`сдвинулись маркеры модальности или отрицания (исчезли: ${modMissing.join(", ")}; появились: ${modAdded.join(", ")})`);
  } else if (modMissing.length) {
    issues.push(`исчезли маркеры модальности, условий или отрицания: ${modMissing.join(", ")}`);
  } else if (modAdded.length) {
    issues.push(`появились новые маркеры модальности, условий или отрицания: ${modAdded.join(", ")}`);
  }

  const bCausal = countTokens(CAUSALITY_RX, normalizeForCausalFidelity(beforeProse));
  const aCausal = countTokens(CAUSALITY_RX, normalizeForCausalFidelity(afterProse));
  const sumMap = (m) => [...m.values()].reduce((acc, v) => acc + v, 0);
  let causalAdded = [];
  if (sumMap(aCausal) > sumMap(bCausal)) {
    causalAdded = diffCounters(aCausal, bCausal);
    if (causalAdded.length) {
      const labelList = causalAdded.map((x) => (x === "причина_союз" ? "причинный союз" : x));
      issues.push(`добавлена причинная связь, которой не было в исходнике: ${labelList.join(", ")}`);
    }
  }

  const addrBefore = addressRegister(beforeProse);
  const addrAfter = addressRegister(afterProse);
  const addrLabels = { informal: "на «ты»", formal: "на «вы»", mixed: "смешанное", none: "без обращения" };
  if (addrAfter === "mixed" && addrBefore !== "mixed") {
    issues.push("после правки смешались обращения на «ты» и «вы»");
  } else if ((addrBefore === "informal" || addrBefore === "formal") && (addrAfter === "informal" || addrAfter === "formal") && addrBefore !== addrAfter) {
    issues.push(`сменилось обращение к читателю (было ${addrLabels[addrBefore]}, стало ${addrLabels[addrAfter]})`);
  }

  const bNums = extractFactNumbers(beforeProse);
  const aNums = extractFactNumbers(afterProse);
  const numbersMissing = diffCounters(bNums, aNums);
  const numbersAdded = diffCounters(aNums, bNums);
  if (numbersMissing.length) {
    issues.push(`при правке потеряны или изменены числа: ${numbersMissing.join(", ")}`);
  }
  if (numbersAdded.length) {
    issues.push(`появились новые числа, которых не было в исходнике: ${numbersAdded.join(", ")}`);
  }

  const bLinks = extractLinkTargets(beforeRaw);
  const aLinks = extractLinkTargets(afterRaw);
  const linksMissing = diffCounters(bLinks, aLinks);
  const linksAdded = diffCounters(aLinks, bLinks);
  if (linksMissing.length) {
    issues.push(`удалены ссылки из исходника: ${linksMissing.join(", ")}`);
  }
  if (linksAdded.length) {
    issues.push(`добавлены новые ссылки, которых не было в исходнике: ${linksAdded.join(", ")}`);
  }

  const bSents = splitAllSentences(beforeProse);
  const aSents = splitAllSentences(afterProse);
  const brokenPairs = [];
  for (const [label, rx1, rx2] of PAIRED_RELATIONS) {
    const bIntact = intactPairCount(bSents, rx1, rx2);
    if (!bIntact) continue;
    const aIntact = intactPairCount(aSents, rx1, rx2);
    if (aIntact < bIntact && hasSplitPair(aSents, rx1, rx2)) {
      brokenPairs.push(label);
      issues.push(`разорвана точкой парная конструкция «${label}»`);
    }
  }

  return {
    ok: !issues.length,
    issues,
    details: {
      modality_missing: modMissing,
      modality_added: modAdded,
      causality_added: causalAdded,
      address_before: addrBefore,
      address_after: addrAfter,
      numbers_missing: numbersMissing,
      numbers_added: numbersAdded,
      links_missing: linksMissing,
      links_added: linksAdded,
      broken_pairs: brokenPairs,
    },
  };
}

function collectRepeatedNgrams(entries, minLen, maxLen, fromEnd = false) {
  const candidates = new Map();
  for (const { path: filePath, words } of entries) {
    const seenInFile = new Set();
    for (let k = Math.min(maxLen, words.length); k >= minLen; k--) {
      const slice = fromEnd ? words.slice(-k) : words.slice(0, k);
      const key = slice.join(" ");
      if (seenInFile.has(key)) continue;
      seenInFile.add(key);
      if (!candidates.has(key)) candidates.set(key, []);
      candidates.get(key).push(filePath);
    }
  }
  return [...candidates.entries()]
    .filter(([, paths]) => paths.length >= 2)
    .sort((a, b) => b[0].split(" ").length - a[0].split(" ").length || b[1].length - a[1].length);
}

/**
 * Находит повторяющиеся шаблонные зачины и концовки (по префиксу и хвосту) в серии публикаций/статей.
 * @param {Array<{ path: string, text: string }>} items
 * @param {{ commentSeparator?: string | null }} opts
 */
export function analyzeSeries(items, opts = {}) {
  const openers = [];
  const closers = [];
  const sepRx = opts.commentSeparator ? compileConfigRegex(opts.commentSeparator, "i", "comment_separator") : null;

  for (const item of items) {
    const rawLines = item.text.split(/\r?\n/);
    const mainLines = [];
    for (const line of rawLines) {
      if (sepRx && sepRx.test(line)) break;
      mainLines.push(line);
    }
    const prose = extractProseText(mainLines.join("\n"), { path: item.path });
    const sents = splitAllSentences(prose);
    if (!sents.length) continue;

    const firstWords = (sents[0].match(WORD_RX) || []).map((w) => w.toLowerCase());
    if (firstWords.length >= 2) openers.push({ path: item.path, words: firstWords });

    const lastSent = sents[sents.length - 1];
    const lastWords = (lastSent.match(WORD_RX) || []).map((w) => w.toLowerCase());
    if (lastWords.length >= 2) closers.push({ path: item.path, words: lastWords });
  }

  const dedupe = (pairs) => {
    const coveredPathSets = new Set();
    const out = [];
    for (const [phrase, paths] of pairs) {
      const sig = [...paths].sort().join("\0");
      if (coveredPathSets.has(sig)) continue;
      coveredPathSets.add(sig);
      out.push({ phrase, count: paths.length, paths });
    }
    return out;
  };

  const repeatedOpeners = dedupe(collectRepeatedNgrams(openers, 2, 3, false));
  const closerCombined = [
    ...collectRepeatedNgrams(closers, 2, 4, true),
    ...collectRepeatedNgrams(closers, 3, 4, false),
  ].sort((a, b) => b[0].split(" ").length - a[0].split(" ").length || b[1].length - a[1].length);
  const repeatedClosers = dedupe(closerCombined);

  return {
    checked_files: items.length,
    repeated_openers: repeatedOpeners,
    repeated_closers: repeatedClosers,
    ok: !repeatedOpeners.length && !repeatedClosers.length,
  };
}

/**
 * Сравнивает текущий файл с версией в git (`ref`, по умолчанию HEAD) на уплощение ритма и потерю фактов.
 * @param {string} filePath
 * @param {{ ref?: string }} opts
 */
export function compareFromGit(filePath, { ref = "HEAD" } = {}) {
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    throw new ConfigError(`Файл для сравнения с git не найден: ${filePath}`);
  }
  const cwd = path.dirname(abs);
  const rootRes = spawnSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (rootRes.status !== 0) {
    throw new ConfigError(`Файл ${filePath} не находится внутри git-репозитория.`);
  }
  const repoRoot = rootRes.stdout.trim();
  const relPosix = path.relative(fs.realpathSync(repoRoot), fs.realpathSync(abs)).replace(/\\/g, "/");
  const showRes = spawnSync("git", ["-C", repoRoot, "show", `${ref}:${relPosix}`], { encoding: "utf8" });
  const afterRaw = fs.readFileSync(abs, "utf8");

  if (showRes.status !== 0) {
    const afterMetrics = analyzeText(afterRaw, { path: abs });
    return {
      mode: "new-file",
      ref,
      path: filePath,
      untracked_in_ref: true,
      after: afterMetrics,
      verdict: { flattened: false, fidelity_ok: true, reasons: [], fidelity: null },
      ok: true,
    };
  }

  const beforeRaw = showRes.stdout;
  const before = analyzeText(beforeRaw, { path: `${ref}:${relPosix}` });
  const after = analyzeText(afterRaw, { path: filePath });
  const shapeRes = compareShapes(before, after);
  const fidRes = compareFidelity(beforeRaw, afterRaw, { beforePath: `${ref}:${relPosix}`, afterPath: abs });
  return {
    mode: "git-compare",
    ref,
    path: filePath,
    untracked_in_ref: false,
    before,
    after,
    verdict: {
      flattened: shapeRes.flattened,
      reasons: shapeRes.reasons,
      deltas: shapeRes.deltas,
      fidelity_ok: fidRes.ok,
      fidelity: { issues: fidRes.issues, ...fidRes.details },
    },
    ok: !shapeRes.flattened && fidRes.ok,
  };
}
