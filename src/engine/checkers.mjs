// @ts-check
import path from "node:path";

import {
  CODE_EXTS,
  ConfigError,
  PROFILES,
  VALID_LIST_MODES,
  VALID_SEMI_MODES,
  VALID_YO_MODES,
  compileConfigRegex,
} from "../config/schema.mjs";
import { extractCodeStrings } from "../extractors/code.mjs";
import { extractJsonStrings, extractYamlStrings } from "../extractors/data.mjs";
import { parseFrontmatterWithLists } from "../extractors/frontmatter.mjs";
import {
  ANTISLOP_COMMENT_RX,
  BARE_URL_RX,
  CHUNK_SEP_RX,
  CYRILLIC_RX,
  HTML_COMMENT_RX,
  INLINE_MATH_RX,
  JSX_COMMENT_RX,
  LINK_URL_ONLY_RX,
  LIST_ITEM_RX,
  MD_IMAGE_RX,
  buildIgnoreMap,
  buildParaMap,
  collectProseParagraphs,
  getIgnoredSpans,
  isLineSuppressed,
  iterProseLines,
  maskIgnoredPhrases,
  maskInlineQuotes,
  replaceInlineCodeSpans,
  scanMarkdownLines,
  stripNonProseSpans,
} from "../extractors/markdown.mjs";

const GLOB_STAR_RX = /(?:\*{1,2}\/|(?<![A-Za-zА-Яа-яЁё0-9_*])\/?\*\.[A-Za-z0-9]+|(?<=[A-Za-z0-9_.-])\/\*{1,2}(?=$|[\s.,;:!?)]))/g;
const INLINE_MUL_RX = /(?<=[A-Za-z0-9])\*(?=[A-Za-z0-9])/g;
const UNPAIRED_ASCII_PTR_RX = /(?:^|(?<=\s))\*{1,2}[A-Za-z_][A-Za-z0-9_]*(?=$|[\s,);.])/g;
const INLINE_TYPE_PTR_RX = /(?:^|(?<=\s))[A-Za-z_][A-Za-z0-9_]*\*(?=\s)/g;
const FOOTNOTE_STAR_RX = /(?<=[A-Za-zА-Яа-яЁё0-9).])\*{1,2}(?=$|[\s.,;:!?»")\]])/g;
const TASK_LIST_PREFIX_RX = /^\[(?: |x|X)\]\s+/;
const INLINE_EXT_TAG_RX = /<\/?(?:strong|em|b|i|span|mark|u|s|small|sub|sup|a|Link)\b[^>]*>/gi;
const JSX_TAG_STRIP_RX = /<\/?[A-Za-z][^>\n]*>/g;

const FAST_WB_L = "(?<![A-Za-zА-Яа-яЁё0-9_])";
const FAST_WB_R = "(?![A-Za-zА-Яа-яЁё0-9_])";
const YO_ANY_RX = /[A-Za-zА-Яа-яЁё0-9_]*[ёЁ][A-Za-zА-Яа-яЁё0-9_]*/g;
export const YO_WORD_RX = new RegExp(`${FAST_WB_L}(?=[A-Za-zА-Яа-яЁё0-9_]{2,})[A-Za-zА-Яа-яЁё0-9_]*[ёЁ][A-Za-zА-Яа-яЁё0-9_]*${FAST_WB_R}`, "g");
export const YO_PROPER_NOUN_RX = /^(?:ф[её]дор|п[её]тр|арт[её]м|сем[её]н|ал[её]н|матр[её]н|алф[её]ров|корол[её]в|горбач[её]в|хрущ[её]в|бер[её]зов|шр[её]дингер|г[её]те|р[её]нтген)[а-яё]*$/i;
export const YO_SURNAME_RX = /^[А-ЯЁ][а-яё]{2,}ёв(?:а|у|ым|е|ы|ых|ыми)?$/;

export const UNAMBIGUOUS_E_FOR_YO_MAP = {
  еще: "ещё",
  ее: "её",
  причем: "причём",
  вперед: "вперёд",
  придется: "придётся",
  найдется: "найдётся",
  остается: "остаётся",
  дается: "даётся",
  удается: "удаётся",
  живет: "живёт",
  идет: "идёт",
  ведет: "ведёт",
  несет: "несёт",
  дает: "даёт",
  встает: "встаёт",
  пойдет: "пойдёт",
  пройдет: "пройдёт",
  дойдет: "дойдёт",
  найдет: "найдёт",
  придет: "придёт",
  возьмет: "возьмёт",
  начнет: "начнёт",
  поймет: "поймёт",
  приведет: "приведёт",
  вернется: "вернётся",
  надежен: "надёжен",
  серьезен: "серьёзен",
  четок: "чёток",
  тяжел: "тяжёл",
  черен: "чёрен",
  трех: "трёх",
  четырех: "четырёх",
};

export const UNAMBIGUOUS_E_FOR_YO_RX = new RegExp(
  `${FAST_WB_L}(?:еще|ее|причем|вперед|придется|найдется|остается|дается|удается|живет|идет|ведет|несет|дает|встает|пойдет|пройдет|дойдет|найдет|придет|возьмет|начнет|поймет|приведет|вернется|надежен|серьезен|четок|тяжел|черен|надежн[A-Za-zА-Яа-яЁё0-9_]*|серьезн[A-Za-zА-Яа-яЁё0-9_]*|жестк[A-Za-zА-Яа-яЁё0-9_]*|четк[A-Za-zА-Яа-яЁё0-9_]*|тяжел(?:ый|ого|ому|ым|ом|ая|ой|ую|ое|ые|ых|ыми)|черн(?:ый|ого|ому|ым|ом|ая|ой|ую|ое|ые|ых|ыми)|объем(?:|а|у|ом|е|ы|ов|ам|ами|ах)|отчет(?:|а|у|ом|е|ы|ов|ам|ами|ах)|учет(?:|а|у|ом|е)|счет(?:|ом|е)|подсчет(?:|а|у|ом|е|ы|ов|ам|ами|ах)|расчет(?:|а|у|ом|е|ы|ов|ам|ами|ах)|разъем(?:|а|у|ом|е|ы|ов|ам|ами|ах)|прием(?:|а|у|ом|е|ы|ов|ам|ами|ах)|трех|четырех)${FAST_WB_R}`,
  "gi",
);

const HIDDEN_ARTIFACT_RX = /[\u00ad\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff\ue200-\ue204]|(?<=[A-Za-zА-Яа-яЁё0-9 \t])\u200d|\u200d(?=[A-Za-zА-Яа-яЁё0-9 \t])/u;
const NARROW_WORD_SPACE_RX = /(?<=[A-Za-zА-Яа-яЁё])\u202f(?=[A-Za-zА-Яа-яЁё])/;
const LEAKED_URL_RX = /sandbox:\/|vertexaisearch\.cloud\.google\.com\/grounding-api-redirect|utm_source=(?:openai|chatgpt(?:\.com)?)(?![A-Za-z0-9_-])/i;
const MIXED_TOKEN_RX = /[A-Za-zА-Яа-яЁё]+/g;
const LATIN_LETTER_RX = /[A-Za-z]/;
const JS_ESCAPE_RX = /\\(?:[nrtbfv'"\\]|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2})/g;
const BOLD_LIST_ITEM_RX = /^\s*(?:[-*+]|\d+\.)\s+\*\*[^*\n]{1,80}(?:\*\*\s*[:.—]|\s*[:.]\*\*)\s+\S/;
const QUOTED_SPAN_RX = /"[^"\n]*"|«[^»\n]*»/g;
const HTML_ENTITY_RX = /&(?:mdash|ndash|laquo|raquo|nbsp|ldquo|rdquo);/;
const CAPS_RUN_RX = /(?:^|(?<=[\s(*_«„"'—–-]))([А-ЯЁ]{2,}(?:[\s,:-]+[А-ЯЁ]{2,}){1,})(?=$|[\s.,!?:;*_ )»"'\n—–-])/;
const CAPS_RUN_GLOBAL_RX = new RegExp(CAPS_RUN_RX.source, "g");
const CAPS_WORD_RX = /[А-ЯЁ]{2,}/g;
const NOST_WORD_RX = new RegExp(
  `${FAST_WB_L}(?:прозрачност|предсказуемост|эффективност|масштабируемост|управляемост|гибкост|над[её]жност|стабильност|устойчивост|производительност|отказоустойчивост|актуальност|конкурентоспособност|вовлеч[её]нност|осмысленност|системност|экспертност|релевантност|согласованност|целостност|автономност|доступност|бесшовност|результативност|оперативност|инновационност|универсальност|функциональност)(?:ь|и|ью|ям|ями|ях)${FAST_WB_R}`,
  "gi",
);

const FRAG_ABBREV_RX = /(?<![A-Za-zА-Яа-яЁё0-9_])(?:т\.\s*д|т\.\s*п|т\.\s*е|т\.\s*к|и\.\s*о|см|напр|стр|рис|табл|гг|вв|г|в|руб|коп|млн|млрд|тыс|проф|акад|англ|др|пр)\./gi;
const FRAG_INITIAL_RX = /(?<![A-Za-zА-Яа-яЁё0-9_])([А-ЯЁA-Z])\./g;
const FRAG_SENT_SPLIT_RX = /(?<=[.!?…])(?:[«"'\])]*)\s+/;
const FRAG_WORD_RX = /[A-Za-zА-Яа-яЁё0-9]+/g;
const FRAG_VERB_ENDING_RX = /(?:ться|тся|[аяеиоуы]ть|[дсзй]ти|чь|чься|ешь|[её]шь|ишь|ете|[её]те|ите|емся|[её]мся|имся|ем|[её]м|им|утся|ются|атся|ятся|ут|ют|ется|[её]тся|ится|ет|[её]т|ит|(?:ал|ял|ел|ил|ол|ул|ыл)(?:ся|ась|ось|ись|а|о|и)?|(?:ш|м|в|н|с|з|р|г|б|п|д|т)(?:ла|ло|ли|лась|лось|лись)|(?:[аяе]ю|ирую)|усь|юсь|(?:ен|ена|ено|ены|[её]н|[её]на|[её]но|[её]ны)|(?:ай|яй|уй|ей|айте|яйте|уйте|ейте|ите|ьте))$/i;
const FRAG_SPECIAL_VERBS = new Set([
  "могу", "смогу", "хочу", "пишу", "вижу", "сижу", "иду", "жду", "беру", "скажу", "напишу", "покажу",
  "лег", "лёг", "завис", "исчез", "пропал", "упал", "встал", "сел", "привык", "затих", "иссяк",
  "достиг", "проник", "возник", "потух", "вырос", "спас", "внес", "внёс", "принес", "принёс",
  "провел", "провёл", "нанес", "нанёс", "погиб", "сдох", "высох", "утих", "остыл",
  "смотри", "жми", "читай", "делай", "проверь", "открой", "закрой", "бери", "ставь", "убери",
  "добавь", "выбери", "настрой", "запусти", "удали", "прочти", "держи", "лови", "гони", "верь", "будь",
  "шел", "шёл", "шла", "шло", "шли", "вышел", "вышла", "вышло", "вышли",
  "пришел", "пришёл", "пришла", "пришло", "пришли", "ушел", "ушёл", "ушла", "ушло", "ушли",
  "пошел", "пошёл", "пошла", "пошло", "пошли", "прошел", "прошёл", "прошла", "прошло", "прошли",
  "нашел", "нашёл", "нашла", "нашло", "нашли", "дошел", "дошёл", "дошла", "дошло", "дошли",
  "мог", "смог", "могла", "смогла", "могло", "смогло", "могли", "смогли",
  "помог", "помогла", "помогло", "помогли", "стал", "стала", "стало", "стали",
  "дал", "дала", "дало", "дали", "взял", "взяла", "взяло", "взяли",
  "закрыт", "закрыта", "закрыто", "закрыты", "открыт", "открыта", "открыто", "открыты",
  "сорван", "сорвана", "сорвано", "сорваны", "сломан", "сломана", "сломано", "сломаны",
  "сделан", "сделана", "сделано", "сделаны", "потерян", "потеряна", "потеряно", "потеряны",
  "найден", "найдена", "найдено", "найдены", "собран", "собрана", "собрано", "собраны",
  "выбран", "выбрана", "выбрано", "выбраны", "принят", "принята", "принято", "приняты",
]);
const FRAG_PREDICATIVES = new Set([
  "безразлично", "больно", "будет", "буду", "будут", "был", "была", "были", "было",
  "важно", "возможно", "готово", "готов", "готова", "готовы", "достаточно", "жаль",
  "интересно", "можно", "мочь", "надо", "нельзя", "непонятно", "нужно", "нужен", "нужна", "нужны",
  "обидно", "понятно", "помочь", "пора", "приятно", "стыдно", "страшно", "трудно",
  "хватит", "ясно", "есть", "нет", "это", "проще", "лучше", "хуже", "быстрее", "верно", "точно",
  "дороже", "сложнее", "медленнее", "дешевле", "чаще", "реже", "громче", "тише", "выше", "ниже", "больше", "меньше",
]);
const FRAG_COMPARATIVE_RX = /^(?:дороже|сложнее|медленнее|быстрее|дешевле|проще|лучше|хуже|чаще|реже|громче|тише|выше|ниже|больше|меньше|чище|короче|длиннее|плотнее|слабее|сильнее|точнее|яснее|тяжелее|легче)$/i;
const FRAG_PREP_START_RX = /^(без|для|при|по|на|из|от|к|про)(?=$|[\s.,;:!?»"')—–-])/i;
const FRAG_ABSTRACT_TERMS = new Set([
  "будущее", "важность", "выбор", "возможность", "вопрос", "итог", "ключ", "магия",
  "подход", "проблема", "причина", "решение", "результат", "сила", "смысл", "трата",
  "уровень", "факт", "цена", "ценность", "шанс", "ошибка",
]);

function prepareProseLine(raw, ignoredPhrases, ignoreInlineQuotes) {
  let clean = stripNonProseSpans(raw);
  if (ignoreInlineQuotes) clean = maskInlineQuotes(clean);
  return maskIgnoredPhrases(clean, ignoredPhrases);
}

function checkYo(filePath, proseEntries, mode, ignoredPhrases = [], ignoreMap = new Map(), ignoreInlineQuotes = false) {
  if (mode === "ignore") return [];
  const yoHits = [];
  const eHits = [];
  const rxYo = mode === "forbid" ? YO_ANY_RX : YO_WORD_RX;
  const ruleId = mode === "forbid" ? "typo-yo-forbid" : (mode === "require" ? "typo-yo-require" : "typo-yo-mixed");

  for (const [lineNo, raw] of proseEntries) {
    if (isLineSuppressed(ignoreMap, lineNo, ruleId)) continue;
    const clean = prepareProseLine(raw, ignoredPhrases, ignoreInlineQuotes);
    if (mode !== "require") {
      for (const m of clean.matchAll(rxYo)) {
        const tok = m[0];
        if (mode === "mixed") {
          if (YO_PROPER_NOUN_RX.test(tok) || YO_SURNAME_RX.test(tok)) continue;
          if (/^[А-ЯЁA-Z]/.test(tok[0])) {
            const prefix = clean.slice(0, m.index).trimEnd();
            if (prefix && !/(?:^#{1,6}|^(?:[-*+]|\d+\.)|^>|[.!?…:—«"(])$/.test(prefix)) continue;
          }
        }
        yoHits.push([lineNo, tok]);
      }
    }
    if (mode === "mixed" || mode === "require") {
      for (const m of clean.matchAll(UNAMBIGUOUS_E_FOR_YO_RX)) eHits.push([lineNo, m[0]]);
    }
  }
  if (mode === "forbid" && yoHits.length) {
    const words = [...new Set(yoHits.map(([, w]) => w))].sort().slice(0, 10);
    return [{
      path: filePath,
      line: yoHits[0][0],
      level: "ERROR",
      rule_id: "typo-yo-forbid",
      message: `буква «ё» запрещена профилем, замените на «е»: ${words.join(", ")}`,
      match: words.join(", "),
      why: "В тексте выбран стандарт последовательного письма без «ё».",
      replace_with: "Замените «ё» на «е» во всех найденных словах.",
    }];
  }
  if (mode === "require" && eHits.length) {
    const words = [...new Set(eHits.map(([, w]) => w))].sort().slice(0, 10);
    return [{
      path: filePath,
      line: eHits[0][0],
      level: "ERROR",
      rule_id: "typo-yo-require",
      message: `выбрана обязательная ёфикация, поставьте «ё»: ${words.join(", ")}`,
      match: words.join(", "),
      why: "В тексте выбран стандарт последовательного письма с «ё».",
      replace_with: "Запустите --fix --yo require или замените «е» на «ё» в указанных словах.",
    }];
  }
  if (mode === "mixed" && yoHits.length && eHits.length) {
    const yoWords = [...new Set(yoHits.map(([, w]) => w))].sort().slice(0, 5);
    const eWords = [...new Set(eHits.map(([, w]) => w))].sort().slice(0, 5);
    return [{
      path: filePath,
      line: eHits[0][0],
      level: "WARN",
      rule_id: "typo-yo-mixed",
      message: `смешаны «ё» (${yoWords.join(", ")}) и «е» вместо «ё» (${eWords.join(", ")})`,
      match: eWords.join(", "),
      why: "В одном тексте лучше придерживаться одного стандарта: либо везде писать «ё», либо везде «е».",
      replace_with: "Приведите слова к единому написанию.",
    }];
  }
  return [];
}

function checkSemicolon(filePath, proseEntries, mode, ignoredPhrases = [], ignoreMap = new Map(), ignoreInlineQuotes = false) {
  if (mode === "ignore") return [];
  const level = mode === "error" ? "ERROR" : "WARN";
  const out = [];
  for (const [lineNo, raw] of proseEntries) {
    if (isLineSuppressed(ignoreMap, lineNo, "typo-semicolon")) continue;
    const clean = prepareProseLine(raw, ignoredPhrases, ignoreInlineQuotes).replace(/&[a-zA-Z0-9#]+;/g, "");
    if (clean.includes(";")) {
      out.push({
        path: filePath,
        line: lineNo,
        level,
        rule_id: "typo-semicolon",
        message: "точка с запятой «;» утяжеляет синтаксис — разделите на два предложения или запятую",
        match: ";",
        why: "В короткой и живой прозе «;» выглядит тяжеловесно.",
        replace_with: "Поставьте точку и начните новое предложение, либо используйте запятую.",
      });
    }
  }
  return out;
}

function isCodeOnlyListItem(item) {
  const noLinks = item.replace(LINK_URL_ONLY_RX, "");
  const noCode = replaceInlineCodeSpans(noLinks, "");
  const noPunct = noCode.replace(/[\s*_`\[\]«»"'()—–-]+/g, "");
  return !/[A-Za-zА-Яа-яЁё]/.test(noPunct);
}

function isShortFragmentListItem(item) {
  const clean = item.replace(LINK_URL_ONLY_RX, "");
  const noCodeClean = replaceInlineCodeSpans(clean, " ");
  if (noCodeClean.includes(";")) return false;
  const words = noCodeClean.match(/[A-Za-zА-Яа-яЁё0-9]+(?:[./_-][A-Za-zА-Яа-яЁё0-9]+)*/g) || [];
  return words.length <= 4;
}

function checkLists(filePath, lines, bodyStart, mode = "strict", ignoreQuotes = false, ignoreMap = new Map(), scanOpts = {}) {
  if (mode === "ignore") return [];
  const scanned = scanMarkdownLines(lines, bodyStart, { ...scanOpts, ignoreQuotes });
  const out = [];
  /** @type {Array<{ lineNo: number, lineNos: number[], raw: string, introColon: boolean, groupId: number }>} */
  const items = [];
  let curLine = 0;
  let curLineNos = [];
  let curText = null;
  let curIntroColon = false;
  let listGroupId = 0;
  let lastLeadLine = "";
  let prevWasItem = false;

  const flush = () => {
    if (curText !== null) {
      items.push({ lineNo: curLine, lineNos: curLineNos, raw: curText, introColon: curIntroColon, groupId: listGroupId });
      curText = null;
      curLineNos = [];
    }
  };

  for (const entry of scanned) {
    if (entry.inFence || entry.inMath || entry.inCodeTag || entry.inQuote || entry.inIndentedCode || entry.skippedByPattern) {
      flush();
      prevWasItem = false;
      continue;
    }
    const stripped = entry.proseRaw.trim();
    if (!stripped) {
      let keepParaItem = false;
      if (curText !== null) {
        const curIdx = scanned.indexOf(entry);
        let j = curIdx + 1;
        while (j < scanned.length && scanned[j].isBlank) j++;
        if (j < scanned.length && !scanned[j].isStructuralBreak) {
          const nxtRaw = scanned[j].raw;
          if (nxtRaw.startsWith(" ") || nxtRaw.startsWith("\t")) keepParaItem = true;
        }
      }
      if (!keepParaItem) {
        flush();
        prevWasItem = false;
      }
      continue;
    }

    const m = entry.isListLine ? entry.proseRaw.match(LIST_ITEM_RX) : null;
    if (m) {
      flush();
      if (!prevWasItem) {
        listGroupId++;
        curIntroColon = lastLeadLine.trimEnd().endsWith(":");
      }
      curLine = entry.lineNo;
      curLineNos = [entry.lineNo];
      curText = m[1].trim();
      prevWasItem = true;
    } else if (curText !== null && !entry.isStructuralBreak) {
      curText += " " + stripped;
      curLineNos.push(entry.lineNo);
    } else {
      flush();
      prevWasItem = false;
      lastLeadLine = stripped;
    }
  }
  flush();

  // Определяем списки по Мильчину (п. 4.3.7): вводное с ":", пункты со строчной через ";" или "," и "." в последнем
  const milchinGroupIds = new Set();
  if (mode === "sentences") {
    const byGroup = new Map();
    for (const it of items) {
      if (!byGroup.has(it.groupId)) byGroup.set(it.groupId, []);
      byGroup.get(it.groupId).push(it);
    }
    for (const [gid, gItems] of byGroup.entries()) {
      const hasSemicolons = gItems.some((x) => x.raw.trimEnd().endsWith(";"));
      const hasCommas = gItems.length >= 2 && gItems.slice(0, -1).every((x) => x.raw.trimEnd().endsWith(","));
      if (gItems.length >= 1 && gItems[0].introColon && (hasSemicolons || hasCommas)) {
        milchinGroupIds.add(gid);
      }
    }
  }

  for (const it of items) {
    const { lineNo, lineNos, raw: rawItem, groupId } = it;
    const item = rawItem.replace(ANTISLOP_COMMENT_RX, "").trim();
    const itemNoTask = item.replace(TASK_LIST_PREFIX_RX, "");
    const cleanItem = itemNoTask.replace(MD_IMAGE_RX, " ").replace(LINK_URL_ONLY_RX, "]").replace(BARE_URL_RX, "");
    const plain = cleanItem.replace(/[*_`\[\]«»"']/g, "").trim();
    if (!plain || item.startsWith("![")) continue;

    const isMilchin = milchinGroupIds.has(groupId);
    const first = [...plain].find((c) => /[\p{L}\p{N}]/u.test(c)) || "";
    const startsWithCode = /^(?:[*_]{1,3})?(?:`+|\[`|-{1,2}[A-Za-z0-9]|\/[A-Za-z0-9_.~-])/.test(itemNoTask.trimStart());
    const supCap = lineNos.some((ln) => isLineSuppressed(ignoreMap, ln, "typo-list-capital"));
    if (!supCap && !isMilchin && /\p{Ll}/u.test(first) && !startsWithCode && !/^[a-z]+[A-Z]/.test(plain)) {
      out.push({
        path: filePath,
        line: lineNo,
        level: mode === "strict" ? "ERROR" : "WARN",
        rule_id: "typo-list-capital",
        message: `пункт списка со строчной буквы: «${item.slice(0, 55)}»`,
        match: item.slice(0, 40),
        why: "Для самостоятельных пунктов списка рекомендуется начинать с прописной буквы.",
        replace_with: "Начните пункт с прописной буквы (или оформляйте зависимый перечень по Мильчину после «:» со «;»).",
      });
    }

    let tailSrc = item
      .replace(MD_IMAGE_RX, "")
      .replace(LINK_URL_ONLY_RX, "]")
      .replace(INLINE_EXT_TAG_RX, "")
      .replace(/<(?:img|image)\b[^>]*\/?>/gi, "");
    if (tailSrc.includes("-->")) tailSrc = tailSrc.replace(HTML_COMMENT_RX, "");
    const tail = tailSrc.replace(/[*_`\s]+$/g, "");
    const tailForPunct = tail.replace(/[»"')\]\s]+$/g, "");

    if (tail.endsWith(";")) {
      const supSemi = lineNos.some((ln) => isLineSuppressed(ignoreMap, ln, "typo-list-semicolon"));
      if (!supSemi && !isMilchin && mode === "strict") {
        out.push({
          path: filePath,
          line: lineNo,
          level: "ERROR",
          rule_id: "typo-list-semicolon",
          message: `«;» в конце пункта списка, нужна точка: «${item.slice(-55)}»`,
          match: ";",
          why: "В строгом режиме пункты списка оформляются без «;» на конце.",
          replace_with: "Замените «;» на точку (или двоеточие перед вложенным списком).",
        });
      }
    } else if (mode !== "no-period" && !/[.:?!]$/.test(tailForPunct)) {
      const supPeriod = lineNos.some((ln) => isLineSuppressed(ignoreMap, ln, "typo-list-period"));
      if (supPeriod) continue;
      if (isCodeOnlyListItem(item)) continue;
      if (mode === "sentences" && (isShortFragmentListItem(item) || isMilchin)) continue;
      out.push({
        path: filePath,
        line: lineNo,
        level: mode === "strict" ? "ERROR" : "WARN",
        rule_id: "typo-list-period",
        message: `нет знака препинания в конце пункта списка: «${item.slice(-55)}»`,
        match: item.slice(-25),
        why: "Развернутый пункт списка-предложения обычно завершается точкой.",
        replace_with: "Поставьте точку в конце пункта (или двоеточие перед вложенным списком).",
      });
    }
  }
  return out;
}

/**
 * Проверяет парность и запрет вложенности * и ** в Markdown/MDX (с учетом многобэктикового кода и сносок).
 * @param {string} filePath
 * @param {string[]} lines
 * @param {number} bodyStart
 * @param {boolean} isMdx
 * @param {boolean} ignoreQuotes
 * @param {Map<number, Set<string> | null>} ignoreMap
 * @param {Record<string, any>} scanOpts
 */
export function checkStars(filePath, lines, bodyStart, isMdx = false, ignoreQuotes = false, ignoreMap = new Map(), scanOpts = {}) {
  const scanned = scanMarkdownLines(lines, bodyStart, { ...scanOpts, isMdx, ignoreQuotes });
  const out = [];
  let buf = [];

  const checkBlock = (block) => {
    if (!block.length) return;
    if (block.some(([ln]) => isLineSuppressed(ignoreMap, ln, "md-triple-stars") || isLineSuppressed(ignoreMap, ln, "md-broken-stars"))) {
      return;
    }
    const startLine = block[0][0];
    let joined = block[0][1];
    for (let i = 1; i < block.length; i++) {
      joined = /(^|[^\\])(\\\\)*\\$/.test(joined) ? `${joined.slice(0, -1)} ${block[i][1]}` : `${joined} ${block[i][1]}`;
    }
    const rawHead = joined.replace(/^\s*(?:[-*+]|\d+\.)\s+/, "").trim();
    let t = rawHead
      .replace(/\{%[^%]*%\}/g, "")
      .replace(ANTISLOP_COMMENT_RX, "");
    if (t.includes("-->")) t = t.replace(HTML_COMMENT_RX, "");
    if (t.includes("*/}")) t = t.replace(JSX_COMMENT_RX, "");
    t = replaceInlineCodeSpans(t, "CODE");
    if (t.includes("$")) {
      t = t.replace(/\$\$[^$\n]+\$\$/g, "MATH").replace(INLINE_MATH_RX, "MATH");
    }
    if (t.includes("](")) t = t.replace(LINK_URL_ONLY_RX, "](URL)");
    if (t.includes("http")) t = t.replace(BARE_URL_RX, "URL");
    t = t
      .replace(GLOB_STAR_RX, "GLOB")
      .replace(INLINE_MUL_RX, "MUL")
      .replace(/(?:^|(?<=\s))\*(?=\s|$)/g, "MUL")
      .replace(/\\([!-/:-@\[-`{-~])/g, "ESC");
    if (t.includes("***")) {
      out.push({
        path: filePath,
        line: startLine,
        level: "ERROR",
        rule_id: "md-triple-stars",
        message: `тройные звездочки *** ломают парсеры Markdown: «${rawHead.slice(0, 65)}»`,
        match: "***",
        why: "Многие парсеры Markdown (включая MDX/Markdoc) ломаются на «***» и вложенном курсиве.",
        replace_with: "Оставьте только **жирный** или *курсив* без смешивания.",
      });
      return;
    }
    const t2 = t.replace(/(?<!\*)\*\*(?![*\s.,;:!?»")\]])([^*]+?(?<![*\s(«\[\\]))\*\*(?!\*)/g, "<strong>$1</strong>");
    const t3 = t2.replace(/(?<!\*)\*(?![*\s.,;:!?»")\]])([^*\n]+?(?<![*\s(«\[\\]))\*(?!\*)/g, "<em>$1</em>");
    const t4 = t3.replace(UNPAIRED_ASCII_PTR_RX, "PTR");
    const t5 = t4.replace(INLINE_TYPE_PTR_RX, "PTR");
    // Сноски вида "бесплатно*" или "(см. ниже)*" допустимы, если нет непарной открывающей звездочки
    const t6 = t5.replace(FOOTNOTE_STAR_RX, "FN");
    if (t6.includes("*")) {
      out.push({
        path: filePath,
        line: startLine,
        level: "ERROR",
        rule_id: "md-broken-stars",
        message: `непарная или вложенная звездочка (* внутри **): «${rawHead.slice(0, 65)}»`,
        match: "*",
        why: "Вложенный курсив внутри жирного часто не парсится и остается сырой звездочкой в HTML.",
        replace_with: "Уберите вложенный курсив или закройте парную звездочку.",
      });
    }
  };

  for (const entry of scanned) {
    if (entry.inFence || entry.inMath || entry.inCodeTag || entry.inQuote || entry.inIndentedCode || entry.isBlank) {
      checkBlock(buf);
      buf = [];
      continue;
    }
    if (entry.skippedByPattern || /^(?::::|\{%|---|\|)/.test(entry.proseRaw.trim())) {
      checkBlock(buf);
      buf = [];
      if (entry.proseRaw.trim().startsWith("|")) {
        const rowClean = replaceInlineCodeSpans(entry.proseRaw.trim(), "CODE").replace(/^\||\|$/g, "");
        for (const cell of rowClean.split(/(?<!\\)\|/g)) {
          const trimmedCell = cell.trim();
          if (/^\*{1,3}$/.test(trimmedCell)) continue;
          checkBlock([[entry.lineNo, trimmedCell]]);
        }
      }
      continue;
    }
    const stripped = entry.proseRaw.trimStart();
    if (stripped.startsWith("<")) {
      checkBlock(buf);
      buf = [];
      if (isMdx) {
        const inner = entry.proseRaw.replace(JSX_TAG_STRIP_RX, " ").trim();
        if (inner) checkBlock([[entry.lineNo, inner]]);
      }
      continue;
    }
    if (stripped.startsWith("#") || entry.isListLine) {
      checkBlock(buf);
      buf = [[entry.lineNo, entry.proseRaw]];
    } else {
      buf = buf.length ? [...buf, [entry.lineNo, entry.proseRaw.trim()]] : [[entry.lineNo, entry.proseRaw]];
    }
  }
  checkBlock(buf);
  return out;
}

function checkPlainTextMarkdown(filePath, lines, bodyStart, chunkRx) {
  const out = [];
  for (let i = bodyStart; i < lines.length; i++) {
    const lineNo = i + 1;
    const raw = lines[i].replace(ANTISLOP_COMMENT_RX, "");
    if (chunkRx.test(raw)) continue;
    if (/\[[^\]]+\]\(https?:\/\/[^)]+\)/.test(raw)) {
      out.push({ path: filePath, line: lineNo, level: "ERROR", rule_id: "social-md-link", message: "markdown-ссылка [текст](url) в plain-text — ставьте обычный URL", match: "[...](...)", why: "", replace_with: "" });
    }
    if (/^\s*#{1,6}\s+\S/.test(raw)) {
      out.push({ path: filePath, line: lineNo, level: "ERROR", rule_id: "social-md-heading", message: "markdown-заголовок (#) не рендерится в соцсетях", match: "#", why: "", replace_with: "" });
    }
    if (/\*\*[^*\n]+\*\*/.test(raw)) {
      out.push({ path: filePath, line: lineNo, level: "ERROR", rule_id: "social-md-bold", message: "markdown-жирный (**текст**) остается звездочками в соцсетях", match: "**", why: "", replace_with: "" });
    }
    if (/`[^`\n]+`/.test(raw)) {
      out.push({ path: filePath, line: lineNo, level: "ERROR", rule_id: "social-md-code", message: "бэктики (`код`) остаются символами в plain-text посте", match: "`", why: "", replace_with: "" });
    }
  }
  return out;
}

function checkMaxChars(filePath, lines, bodyStart, maxChars, chunkRx) {
  const parts = [];
  let cur = [];
  let curStart = bodyStart + 1;
  for (let i = bodyStart; i < lines.length; i++) {
    if (chunkRx.test(lines[i])) {
      const chunk = cur.join("\n").trim();
      if (chunk) parts.push([parts.length + 1, curStart, chunk]);
      cur = [];
      curStart = i + 2;
    } else {
      const cleanedLine = lines[i].replace(ANTISLOP_COMMENT_RX, "");
      if (cleanedLine !== lines[i] && !cleanedLine.trim()) continue;
      cur.push(cleanedLine);
    }
  }
  const chunk = cur.join("\n").trim();
  if (chunk) parts.push([parts.length + 1, curStart, chunk]);

  return parts
    .map(([idx, lineNo, text]) => [idx, lineNo, [...text].length])
    .filter(([, , charLen]) => charLen > maxChars)
    .map(([idx, lineNo, charLen]) => ({
      path: filePath,
      line: lineNo,
      level: "ERROR",
      rule_id: "social-max-chars",
      message: `часть ${idx} длиннее ${maxChars} знаков (${charLen})`,
      match: `${charLen}/${maxChars}`,
      why: "",
      replace_with: "",
    }));
}

function checkArtifacts(filePath, proseEntries, isCodeOrData, ext, ignoredPhrases = [], ignoreMap = new Map(), ignoreInlineQuotes = false) {
  const out = [];
  const checkEntities = !isCodeOrData && [".md", ".markdown", ".txt"].includes(ext);

  for (const [lineNo, raw] of proseEntries) {
    let noCode = replaceInlineCodeSpans(raw.replace(ANTISLOP_COMMENT_RX, " "), " ");
    if (ignoreInlineQuotes) noCode = maskInlineQuotes(noCode);
    const maskedRaw = maskIgnoredPhrases(noCode, ignoredPhrases);

    const mHid = maskedRaw.match(HIDDEN_ARTIFACT_RX);
    if (!isLineSuppressed(ignoreMap, lineNo, "artifact-hidden-char") && mHid) {
      const hex = (mHid[0].codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0");
      out.push({
        path: filePath,
        line: lineNo,
        level: "ERROR",
        rule_id: "artifact-hidden-char",
        message: `скрытый служебный или управляющий символ (U+${hex})`,
        match: `U+${hex}`,
        why: "Невидимый Unicode-маркер (zero-width, bidi, мягкий перенос или метка чат-бота) остается после копипаста.",
        replace_with: "Удалите скрытые символы из строки (перенаберите пробел/текст).",
      });
    }
    if (!isLineSuppressed(ignoreMap, lineNo, "artifact-narrow-space") && NARROW_WORD_SPACE_RX.test(maskedRaw)) {
      out.push({
        path: filePath,
        line: lineNo,
        level: "WARN",
        rule_id: "artifact-narrow-space",
        message: "узкий неразрывный пробел между словами (след генерации)",
        match: "U+202F",
        why: "Некоторые модели ставят узкий неразрывный пробел U+202F вместо обычного между словами.",
        replace_with: "Замените на обычный пробел (U+202F оставьте только в разрядах чисел).",
      });
    }
    const mUrl = maskedRaw.match(LEAKED_URL_RX);
    if (!isLineSuppressed(ignoreMap, lineNo, "artifact-leaked-url") && mUrl) {
      out.push({
        path: filePath,
        line: lineNo,
        level: "ERROR",
        rule_id: "artifact-leaked-url",
        message: `служебная ссылка или UTM-метка чат-бота: «${mUrl[0]}»`,
        match: mUrl[0],
        why: "В тексте осталась ссылка песочницы sandbox:/, редирект поиска или метка перехода из чат-интерфейса.",
        replace_with: "Замените на реальную опубликованную ссылку и уберите служебный utm_source.",
      });
    }
    if (!isLineSuppressed(ignoreMap, lineNo, "artifact-mixed-script")) {
      let mixedSrc = prepareProseLine(raw, ignoredPhrases, ignoreInlineQuotes);
      if (isCodeOrData) mixedSrc = mixedSrc.replace(JS_ESCAPE_RX, " ");
      MIXED_TOKEN_RX.lastIndex = 0;
      for (const mTok of mixedSrc.matchAll(MIXED_TOKEN_RX)) {
        const tok = mTok[0];
        if (LATIN_LETTER_RX.test(tok) && CYRILLIC_RX.test(tok)) {
          out.push({
            path: filePath,
            line: lineNo,
            level: "ERROR",
            rule_id: "artifact-mixed-script",
            message: `в одном слове смешаны латиница и кириллица: «${tok}»`,
            match: tok,
            why: "Подмененная буква из другого алфавита ломает чтение и поиск (артефакт OCR или генерации).",
            replace_with: "Замените подмененную букву символом нужного алфавита.",
          });
          break;
        }
      }
    }
    if (checkEntities && !isLineSuppressed(ignoreMap, lineNo, "artifact-html-entity")) {
      const plain = maskedRaw.replace(HTML_COMMENT_RX, " ").replace(/\]\([^)]*\)/g, "]").replace(BARE_URL_RX, " ");
      const mEnt = plain.match(HTML_ENTITY_RX);
      if (mEnt) {
        out.push({
          path: filePath,
          line: lineNo,
          level: "WARN",
          rule_id: "artifact-html-entity",
          message: `неотрендеренная HTML-сущность в тексте: «${mEnt[0]}»`,
          match: mEnt[0],
          why: "Буквальные сущности &mdash; / &laquo; часто остаются при переносе из веб-редактора.",
          replace_with: "Замените на обычный символ («—», ««», «»», пробел).",
        });
      }
    }
  }
  return out;
}

function checkCapsBand(filePath, proseEntries, isCodeOrData, ignoredPhrases = [], ignoreMap = new Map(), ignoreInlineQuotes = false, capsMaxWords = 2) {
  const minRun = Math.max(2, capsMaxWords + 1);
  const out = [];
  for (const [lineNo, raw] of proseEntries) {
    if (!isCodeOrData && (raw.trimStart().startsWith("#") || raw.trimStart().startsWith("|"))) continue;
    if (isLineSuppressed(ignoreMap, lineNo, "typo-caps-band")) continue;
    const clean = prepareProseLine(raw, ignoredPhrases, ignoreInlineQuotes);
    CAPS_RUN_GLOBAL_RX.lastIndex = 0;
    for (const m of clean.matchAll(CAPS_RUN_GLOBAL_RX)) {
      const tokens = m[1].match(CAPS_WORD_RX) || [];
      if (tokens.length >= minRun && tokens.filter((t) => t.length >= 4).length >= 2) {
        out.push({
          path: filePath,
          line: lineNo,
          level: "WARN",
          rule_id: "typo-caps-band",
          message: `полоса верхнего регистра (${tokens.length} слов подряд): «${m[1].slice(0, 55)}»`,
          match: m[1],
          why: "Длинные полосы капса снижают читаемость абзаца и воспринимаются как крик.",
          replace_with: "Переведите строку в обычный регистр, оставив капсом только аббревиатуры.",
        });
      }
    }
  }
  return out;
}

function checkNostCluster(filePath, proseEntries, profile, paraMap, ignoredPhrases = [], ignoreMap = new Map(), ignoreInlineQuotes = false) {
  if (profile === "docs") return [];
  const perPara = new Map();
  const seenWords = new Map();

  for (const [lineNo, raw] of proseEntries) {
    if (isLineSuppressed(ignoreMap, lineNo, "slop-nost-cluster")) continue;
    const pid = paraMap.get(lineNo) ?? lineNo;
    const clean = prepareProseLine(raw, ignoredPhrases, ignoreInlineQuotes);
    NOST_WORD_RX.lastIndex = 0;
    for (const m of clean.matchAll(NOST_WORD_RX)) {
      const word = m[0];
      const low = word.toLowerCase();
      if (!seenWords.has(pid)) seenWords.set(pid, new Set());
      const bucket = seenWords.get(pid);
      if (!bucket.has(low)) {
        bucket.add(low);
        if (!perPara.has(pid)) perPara.set(pid, []);
        perPara.get(pid).push([lineNo, word]);
      }
    }
  }

  const out = [];
  for (const items of perPara.values()) {
    if (items.length >= 3) {
      const wordsPreview = items.slice(0, 5).map(([, w]) => w).join(", ");
      const firstLine = items[2][0];
      out.push({
        path: filePath,
        line: firstLine,
        level: "WARN",
        rule_id: "slop-nost-cluster",
        message: `скопление отвлеченных слов на «-ость» в абзаце: ${wordsPreview}`,
        match: wordsPreview,
        why: "Три и более абстрактных свойства подряд («прозрачность, предсказуемость, эффективность») заменяют действия людей.",
        replace_with: "Назовите глаголом, кто что делает и что именно меняется.",
      });
    }
  }
  return out;
}

const ABSTRACT_NOMINAL_RX = /(?:ени(?:[еяюй]|ем|ям|ями|ях)|ани(?:[еяюй]|ем|ям|ями|ях)|аци(?:[яиюй]|ей|ям|ями|ях)|изаци(?:[яиюй]|ей|ям|ями|ях)|ост(?:[ьиь]|ей|ям|ями|ях|ью)|ств[оауеи]|олог(?:и[яию]|ией))$/i;
const ABSTRACT_CONCRETE_ENTITY_RX = /^(?:подразделени|уведомлени|сообщени|изображени|разрешени|объявлени|распоряжени|заявлени|оглавлени|здани|помещени|удостоверени)/i;
const ABSTRACT_ACTION_IMPERATIVE_RX = /^(?:создайте|выберите|нажмите|откройте|укажите|сохраните|удалите|проверьте|добавьте|введите|перейдите|включите|отключите|установите|задайте|удостоверьтесь|перебирайте|настройте|запустите|очистите|приложите|заполните|отправьте)$/i;
const ABSTRACT_HYPE_RX = /^(?:любой|любого|любому|любых|кажд|большинств|мног|современн|традиционн|правильн|грамотн|устойчив|ключев|базов|передов|интуитивн|принципиальн|разрозненн|фундамент|рычаг|потенциал|системн|един(?:ый|ого|ому|ым|ом|ая|ой|ую|ое|ые|ых|ыми)$|вс(?:е|ех|ем|еми)$|качественн|комплексн|понятн|предсказуем|последовател|централизован|согласованн|упорядочен|повседневн|своевременн|регулярн|рутинн|бесконечн|довери|отдач|целостн|эффективн|совместн|операционн|информационн|корпоративн|стратегическ|стабильн|основн|позволя|обеспеч(?:ит|ат|ил[аои]?|ива\w*)|способству|формиру|снижа|повыша|упроща|укрепля|облегча|оптимизиру|способн|помога|определя|демонстриру|фокусиру|сосредоточи|заставля|игнориру|переста|поддержива|предотвраща|организу|действительн|по-настоящ|сегодня|навсегда)/i;
const CONCRETE_TECH_ACRONYM_RX = /\b(?!(?:AI|IT|B2B|B2C|SaaS)\b)[A-Z]{2,}[A-Za-z0-9-]*\b/;

function isAbstractGroundableSentence(sent) {
  if (/[\d%₽$€`\/]|https?:\/\/|\.[a-z]{2,4}\b|«[^»\n]*\s+[^»\n]*\s+[^»\n]*»/i.test(sent)) return true;
  if (CONCRETE_TECH_ACRONYM_RX.test(sent)) return true;
  if (/(?<![.!?…:])\s+(?!(?:Вы|Вам|Вас|Вами|Ваш\w*|IT|AI|B2B|B2C|SaaS)\b)[А-ЯЁ][а-яё]{2,}/.test(sent)) return true;
  const words = (sent.match(/[А-Яа-яЁё]{2,}/g) || []).map((w) => w.toLowerCase());
  return words.some((w) => ABSTRACT_ACTION_IMPERATIVE_RX.test(w));
}

function checkAbstractParagraph(filePath, proseEntries, paraMap, profile, ignoredPhrases = [], ignoreMap = new Map(), ignoreInlineQuotes = false, isCodeOrData = false) {
  if (!["article", "landing", "social", "docs", "strict"].includes(profile)) return [];
  const groups = new Map();
  for (let idx = 0; idx < proseEntries.length; idx++) {
    const [lineNo, raw] = proseEntries[idx];
    const trimmed = raw.trimStart();
    if (!trimmed || trimmed.startsWith("#") || LIST_ITEM_RX.test(raw)) continue;
    const pid = isCodeOrData ? `entry:${idx}` : (paraMap.get(lineNo) ?? lineNo);
    const clean = prepareProseLine(raw, ignoredPhrases, ignoreInlineQuotes);
    if (!groups.has(pid)) groups.set(pid, { firstLine: lineNo, suppressed: false, parts: [] });
    const grp = groups.get(pid);
    if (isLineSuppressed(ignoreMap, lineNo, "slop-abstract-paragraph")) grp.suppressed = true;
    grp.parts.push(clean);
  }
  const out = [];
  for (const grp of groups.values()) {
    if (grp.suppressed || !grp.parts.length) continue;
    const rawText = grp.parts.join(" ").replace(/\s+/g, " ").trim();
    const sentences = splitParagraphForFragments(rawText);
    const substantive = [];
    let hasConcrete = false;
    for (const sent of sentences) {
      const sWords = (sent.match(/[А-Яа-яЁё]{2,}/g) || []).map((w) => w.toLowerCase());
      if (sWords.length <= 4) continue;
      if (isAbstractGroundableSentence(sent)) {
        hasConcrete = true;
        break;
      }
      substantive.push(...sWords);
    }
    if (hasConcrete || substantive.length < 16) continue;
    const words = substantive;
    let nominalCount = 0;
    let hypeCount = 0;
    for (const w of words) {
      if (w.length >= 7 && ABSTRACT_NOMINAL_RX.test(w) && !ABSTRACT_CONCRETE_ENTITY_RX.test(w)) nominalCount++;
      else if (ABSTRACT_HYPE_RX.test(w)) hypeCount++;
    }
    const total = nominalCount + hypeCount;
    const mixedHeavy = hypeCount >= 1 && total >= 5 && (nominalCount >= 3 || hypeCount >= 3) && total / words.length >= 0.25;
    const nominalHeavy = hypeCount >= 1 && words.length >= 20 && nominalCount >= 6 && nominalCount / words.length >= 0.25;
    if (mixedHeavy || nominalHeavy) {
      out.push({
        path: filePath,
        line: grp.firstLine,
        level: "WARN",
        rule_id: "slop-abstract-paragraph",
        message: "абзац из общих оценок без цифр, примеров, имен и ограничений",
        match: rawText.slice(0, 65),
        why: "Длинный абзац опирается на отвлеченные существительные и универсальные кванторы без единого проверяемого факта или механизма.",
        replace_with: "Добавьте конкретное условие, число, имя сценария или покажите, что именно и на чем ломается.",
      });
    }
  }
  return out;
}

function checkBoldList(filePath, bodyEntries, profile, ignoredPhrases = [], ignoreMap = new Map()) {
  if (!["landing", "social", "strict"].includes(profile)) return [];
  const out = [];
  let run = [];

  const flushRun = () => {
    if (run.length >= 3) {
      const [firstLn, firstRaw] = run[0];
      out.push({
        path: filePath,
        line: firstLn,
        level: "WARN",
        rule_id: "slop-bold-list",
        message: `однотипный список из ${run.length} пунктов с жирными ярлыками`,
        match: firstRaw.trim().slice(0, 55),
        why: "Серия пунктов вида «- **Ярлык:** пояснение» часто выдает сгенерированный листикл.",
        replace_with: "Оставьте список только для реальных шагов или вариантов, а связное описание верните в прозу.",
      });
    }
    run = [];
  };

  for (const [lineNo, raw] of bodyEntries) {
    const stripped = raw.trim();
    if (LIST_ITEM_RX.test(raw)) {
      const clean = maskIgnoredPhrases(stripNonProseSpans(raw), ignoredPhrases);
      if (!isLineSuppressed(ignoreMap, lineNo, "slop-bold-list") && BOLD_LIST_ITEM_RX.test(clean)) {
        run.push([lineNo, raw]);
      } else {
        flushRun();
      }
    } else if ((raw.startsWith(" ") || raw.startsWith("\t")) && run.length && !stripped.startsWith("#") && !stripped.startsWith("---") && !stripped.startsWith(">")) {
      continue;
    } else {
      flushRun();
    }
  }
  flushRun();
  return out;
}

/**
 * @param {string} filePath
 * @param {Array<[number, string]>} bodyEntries
 * @param {string} profile
 * @param {string[]} [ignoredPhrases]
 * @param {Map<number, Set<string> | null>} [ignoreMap]
 * @param {RegExp | null} [commentSepRx]
 */
function checkFinalQuestionChain(filePath, bodyEntries, profile, ignoredPhrases = [], ignoreMap = new Map(), commentSepRx = null) {
  if (profile === "docs") return [];
  const paragraphs = collectProseParagraphs(bodyEntries, { stopAtRx: commentSepRx, skipQuotesAndLists: true });
  if (!paragraphs.length) return [];
  const [lineNos, rawLines] = paragraphs[paragraphs.length - 1];
  if (lineNos.some((ln) => isLineSuppressed(ignoreMap, ln, "slop-final-question-chain"))) return [];
  const body = rawLines
    .map((line) => maskIgnoredPhrases(stripNonProseSpans(line), ignoredPhrases).replace(QUOTED_SPAN_RX, " "))
    .join(" ")
    .trim();
  if (/^(?:faq|интервью|опрос|вопросы\s+и\s+ответы)(?=$|[\s.,;:!?»"')—–-])/i.test(body)) return [];
  const qCount = (body.match(/\?/g) || []).length;
  if (qCount < 2) return [];
  return [{
    path: filePath,
    line: lineNos[0],
    level: "WARN",
    rule_id: "slop-final-question-chain",
    message: `финальный абзац содержит ${qCount} вопросов подряд`,
    match: body.slice(0, 55),
    why: "Цепочка дежурных вопросов в конце («А вы? Что думаете?») выглядит как искусственный призыв к активности.",
    replace_with: "Оставьте один конкретный вопрос к опыту читателя или закончите утверждением.",
  }];
}

function hasFragmentPredicate(sent, words) {
  // Двусоставное номинативное предложение с тире («Цель — скорость.») — норма русского синтаксиса
  if (/\s(?:--|[—–-])\s/.test(sent)) return true;
  if (words.length <= 2 && words.every((w) => FRAG_COMPARATIVE_RX.test(w))) return true;
  return words.some((w) => FRAG_PREDICATIVES.has(w) || FRAG_SPECIAL_VERBS.has(w) || FRAG_VERB_ENDING_RX.test(w));
}

function isUniformPrepAnaphora(run) {
  if (run.length < 3) return false;
  const firstPreps = run.map(([s]) => {
    const m = s.match(FRAG_PREP_START_RX);
    return m ? m[1].toLowerCase() : null;
  });
  return Boolean(firstPreps[0]) && firstPreps.every((p) => p === firstPreps[0]);
}

function splitParagraphForFragments(paraText) {
  const guard = "\x00";
  const work = paraText
    .replace(FRAG_ABBREV_RX, (m) => m.slice(0, -1) + guard)
    .replace(FRAG_INITIAL_RX, `$1${guard}`);
  return work
    .split(FRAG_SENT_SPLIT_RX)
    .map((part) => part.replaceAll(guard, ".").trim())
    .filter(Boolean);
}

function checkNominalFragments(filePath, bodyEntries, profile, ignoredPhrases = [], ignoreMap = new Map()) {
  if (profile === "docs") return [];
  const out = [];
  const paragraphs = collectProseParagraphs(bodyEntries, { skipQuotesAndLists: true });

  for (const [lineNos, rawLines] of paragraphs) {
    if (lineNos.some((ln) => isLineSuppressed(ignoreMap, ln, "slop-nominal-fragments"))) continue;
    const paraText = rawLines
      .map((line) => maskIgnoredPhrases(stripNonProseSpans(line), ignoredPhrases).replace(QUOTED_SPAN_RX, " ").replace(/[*_`]+/g, "").trim())
      .filter(Boolean)
      .join(" ")
      .trim();
    if (!paraText) continue;

    let run = [];
    const flushFragRun = () => {
      const hasAbstract = run.some(([, ws]) => ws.some((w) => FRAG_ABSTRACT_TERMS.has(w)));
      const hasDanglingCaseOrPrep = run.some(([s, ws]) => FRAG_PREP_START_RX.test(s) || ws.some((w) => /(?:ую|юю)$/.test(w)));
      if (!isUniformPrepAnaphora(run) && ((run.length >= 3 && (hasAbstract || hasDanglingCaseOrPrep)) || (run.length === 2 && hasAbstract))) {
        const preview = run.map(([s]) => s).join(" ").slice(0, 65);
        out.push({
          path: filePath,
          line: lineNos[0],
          level: "WARN",
          rule_id: "slop-nominal-fragments",
          message: `цепочка именных фраз без глагола: «${preview}»`,
          match: preview,
          why: "Короткие обломки через точку без сказуемого рвут смысловую связь ради искусственного темпа.",
          replace_with: "Верните сказуемое или свяжите части в одно предложение (причину, определение, контраст).",
        });
      }
      run = [];
    };

    for (const sent of splitParagraphForFragments(paraText)) {
      const words = (sent.match(FRAG_WORD_RX) || []).map((w) => w.toLowerCase());
      const cyrCount = (sent.match(/[А-Яа-яЁё]/g) || []).length;
      const isCand =
        cyrCount >= 2 &&
        words.length >= 1 &&
        words.length <= 6 &&
        !["?", "!", ":", ";"].some((mark) => sent.includes(mark)) &&
        !hasFragmentPredicate(sent, words);
      if (isCand) run.push([sent, words]);
      else flushFragRun();
    }
    flushFragRun();
  }
  return out;
}

/**
 * Запускает все проверки текста (стилистика, типографика, списки, звезды, артефакты, кластеры).
 * @param {string} text
 * @param {Record<string, any>} opts
 */
export function checkText(text, opts = {}) {
  const profile = opts.profile || "article";
  if (!(profile in PROFILES)) {
    throw new ConfigError(`Неизвестный профиль ${JSON.stringify(profile)}: выберите ${Object.keys(PROFILES).join(", ")}.`);
  }
  const cfg = PROFILES[profile];
  const effYo = opts.yoMode ?? cfg.yo;
  const effSemi = opts.semicolonMode ?? cfg.semicolon;
  const effLists = opts.listsMode ?? cfg.lists;
  if (!VALID_YO_MODES.has(effYo)) {
    throw new ConfigError(`Некорректное значение yoMode=${JSON.stringify(effYo)}: выберите ignore, mixed, forbid или require.`);
  }
  if (!VALID_SEMI_MODES.has(effSemi)) {
    throw new ConfigError(`Некорректное значение semicolonMode=${JSON.stringify(effSemi)}: выберите ignore, warn или error.`);
  }
  if (!VALID_LIST_MODES.has(effLists)) {
    throw new ConfigError(`Некорректное значение listsMode=${JSON.stringify(effLists)}: выберите ignore, sentences, no-period или strict.`);
  }

  const effStars = opts.checkMdStars ?? cfg.stars;
  const effPlain = opts.checkPlainMd ?? cfg.plainText;
  const effIgnoreQuotes = Boolean(opts.ignoreQuotes ?? false);
  const effIgnoreInlineQuotes = Boolean(opts.ignoreInlineQuotes ?? false);
  const capsMaxWords = opts.capsMaxWords ?? 2;

  const chunkSepRx = opts.chunkSeparator
    ? compileConfigRegex(opts.chunkSeparator, "i", "chunk_separator")
    : CHUNK_SEP_RX;
  const commentSepRx = opts.commentSeparator
    ? compileConfigRegex(opts.commentSeparator, "i", "comment_separator")
    : null;
  const skipLinePatterns = (opts.skipLinePatterns || []).map((pat) =>
    pat instanceof RegExp ? pat : compileConfigRegex(String(pat), "i", "skip_line_patterns"),
  );
  const scanOpts = {
    jsxTextAttrs: opts.jsxTextAttrs || [],
    codeTags: opts.codeTags || [],
    quoteTags: opts.quoteTags || [],
    skipLinePatterns,
  };

  const ignoredIds = new Set(opts.ignoreRules || []);
  const overrides = { ...(opts.severityOverrides || {}) };
  for (const [rid, lvl] of Object.entries(overrides)) {
    if (lvl === "OFF") ignoredIds.add(rid);
  }
  const ignoredPhrases = [...(opts.ignoreWords || []), ...(opts.ignorePhrases || [])]
    .map((w) => String(w).toLowerCase().trim())
    .filter(Boolean);

  const filePath = opts.path || "<stdin>";
  const ext = filePath === "<stdin>" ? ".md" : path.extname(filePath).toLowerCase();
  const isCodeOrData = CODE_EXTS.has(ext) || [".json", ".yaml", ".yml"].includes(ext);
  const cleanText = text.replace(/^\ufeff/, "");
  const lines = cleanText.split(/\r\n|\r|\n|\u2028|\u2029/);
  const ignoreMap = buildIgnoreMap(lines, !isCodeOrData);

  let bodyStart = 0;
  let skipSlop = false;
  let proseEntries;

  if (CODE_EXTS.has(ext)) {
    proseEntries = extractCodeStrings(lines);
  } else if (ext === ".json") {
    proseEntries = extractJsonStrings(cleanText);
  } else if (ext === ".yaml" || ext === ".yml") {
    proseEntries = extractYamlStrings(lines);
  } else {
    const [front, bs, fmLines, fmLists] = parseFrontmatterWithLists(lines);
    bodyStart = bs;
    skipSlop = ["yes", "true", "1"].includes((front.skip_slop_check || "").toLowerCase());
    for (const r of fmLists.ignore_rules || []) ignoredIds.add(r);
    for (const w of [...(fmLists.ignore_words || []), ...(fmLists.ignore_phrases || [])]) {
      const low = w.toLowerCase().trim();
      if (low) ignoredPhrases.push(low);
    }
    proseEntries = iterProseLines(lines, bodyStart, fmLines, ext === ".mdx", effIgnoreQuotes, scanOpts);
  }

  const cats = Array.isArray(opts.categories) || opts.categories instanceof Set ? new Set(opts.categories) : null;
  const hasCat = (name) => !cats || cats.has(name);

  let findings = [];
  if (!isCodeOrData) {
    if (hasCat("social") && opts.maxChars != null) findings.push(...checkMaxChars(filePath, lines, bodyStart, opts.maxChars, chunkSepRx));
    if ((hasCat("markdown") || hasCat("typography")) && effPlain) findings.push(...checkPlainTextMarkdown(filePath, lines, bodyStart, chunkSepRx));
    if ((hasCat("markdown") || hasCat("typography")) && effStars) findings.push(...checkStars(filePath, lines, bodyStart, ext === ".mdx", effIgnoreQuotes, ignoreMap, scanOpts));
    if (hasCat("typography") && effLists !== "ignore") findings.push(...checkLists(filePath, lines, bodyStart, effLists, effIgnoreQuotes, ignoreMap, scanOpts));
  }
  if (hasCat("typography")) {
    findings.push(...checkYo(filePath, proseEntries, effYo, ignoredPhrases, ignoreMap, effIgnoreInlineQuotes));
    findings.push(...checkSemicolon(filePath, proseEntries, effSemi, ignoredPhrases, ignoreMap, effIgnoreInlineQuotes));
  }
  if (hasCat("artifacts")) {
    findings.push(...checkArtifacts(filePath, proseEntries, isCodeOrData, ext, ignoredPhrases, ignoreMap, effIgnoreInlineQuotes));
  }

  const paraMap = buildParaMap(lines, isCodeOrData, bodyStart);

  if (!skipSlop) {
    if (!isCodeOrData && hasCat("neuroslop")) {
      const bodyEntries = proseEntries.filter(([ln]) => ln > bodyStart);
      findings.push(...checkBoldList(filePath, bodyEntries, profile, ignoredPhrases, ignoreMap));
      findings.push(...checkFinalQuestionChain(filePath, bodyEntries, profile, ignoredPhrases, ignoreMap, commentSepRx));
      findings.push(...checkNominalFragments(filePath, bodyEntries, profile, ignoredPhrases, ignoreMap));
    }
    if (hasCat("typography")) {
      findings.push(...checkCapsBand(filePath, proseEntries, isCodeOrData, ignoredPhrases, ignoreMap, effIgnoreInlineQuotes, capsMaxWords));
    }
    if (hasCat("neuroslop")) {
      findings.push(...checkNostCluster(filePath, proseEntries, profile, paraMap, ignoredPhrases, ignoreMap, effIgnoreInlineQuotes));
    }
    if (hasCat("taste") && (opts.rules || []).some((r) => r.pack === "taste")) {
      findings.push(...checkAbstractParagraph(filePath, proseEntries, paraMap, profile, ignoredPhrases, ignoreMap, effIgnoreInlineQuotes, isCodeOrData));
    }
    const activeRules = (opts.rules || []).filter((r) => {
      if (ignoredIds.has(r.id)) return false;
      return r.profiles.includes(profile);
    });
    for (const [lineNo, raw] of proseEntries) {
      if (chunkSepRx.test(raw)) continue;
      let clean = stripNonProseSpans(raw);
      if (effIgnoreInlineQuotes) clean = maskInlineQuotes(clean);
      const ignoredSpans = getIgnoredSpans(clean, ignoredPhrases);
      for (const rule of activeRules) {
        if (isLineSuppressed(ignoreMap, lineNo, rule.id)) continue;
        rule.regex.lastIndex = 0;
        for (const m of clean.matchAll(rule.regex)) {
          const mStart = m.index;
          const mEnd = m.index + m[0].length;
          if (ignoredSpans.some(([ws, we]) => ws < mEnd && mStart < we)) continue;
          findings.push({
            path: filePath,
            line: lineNo,
            level: rule.severity,
            rule_id: rule.id,
            message: `${rule.label}: «${m[0]}»`,
            match: m[0],
            why: rule.why,
            replace_with: rule.replace_with,
          });
        }
      }
    }
  }

  findings = findings
    .filter((f) => {
      if (ignoredIds.has(f.rule_id)) return false;
      if (f.rule_id === "social-max-chars") {
        const allowed = ignoreMap.get(f.line);
        if (allowed instanceof Set && allowed.has(f.rule_id)) return false;
        return true;
      }
      return !isLineSuppressed(ignoreMap, f.line, f.rule_id);
    })
    .map((f) => (overrides[f.rule_id] === "ERROR" || overrides[f.rule_id] === "WARN" ? { ...f, level: overrides[f.rule_id] } : f));

  const clusterThreshold = opts.clusterThreshold ?? null;
  if (clusterThreshold !== null && clusterThreshold >= 2) {
    const paraRuleIds = new Map();
    for (const f of findings) {
      if (f.level === "WARN") {
        const pid = paraMap.get(f.line) ?? f.line;
        if (!paraRuleIds.has(pid)) paraRuleIds.set(pid, new Set());
        paraRuleIds.get(pid).add(f.rule_id);
      }
    }
    const denseParas = new Map();
    for (const [pid, rids] of paraRuleIds.entries()) {
      if (rids.size >= clusterThreshold) denseParas.set(pid, rids.size);
    }
    if (denseParas.size) {
      findings = findings.map((f) => {
        const pid = paraMap.get(f.line) ?? f.line;
        if (f.level === "WARN" && denseParas.has(pid)) {
          const note = ` (плотный абзац: ${denseParas.get(pid)} разных замечания)`;
          const why = f.why ? `${f.why}${note}` : note.trim();
          return { ...f, level: "ERROR", why };
        }
        return f;
      });
    }
  }

  findings.sort((a, b) => a.line - b.line || (a.level === "ERROR" ? 0 : 1) - (b.level === "ERROR" ? 0 : 1) || a.rule_id.localeCompare(b.rule_id));
  return findings;
}
