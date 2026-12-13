#!/usr/bin/env node
/**
 * Линтер русского текста на нейрослоп, кальки с английского, канцелярит и типографику (Node.js ESM, без зависимостей).
 * Читает канонические JSON-правила из ../rules/*.json и поддерживает .md, .mdx, .txt, .tsx, .jsx, .ts, .js, .json, .yaml/.yml.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_RULES_DIR = path.resolve(__dirname, "..", "rules");
const TEXT_FM_KEYS = new Set(["title", "description", "desc", "subtitle", "lead"]);
const SKIP_DIRS = new Set([
  ".git", "node_modules", ".next", "dist", "build", "target",
  ".venv", "__pycache__", ".pytest_cache",
  ".claude", ".codex", ".agents", ".cursor", ".opencode",
]);
const SUPPORTED_EXTS = new Set([
  ".md", ".markdown", ".mdx", ".txt",
  ".tsx", ".jsx", ".ts", ".mts", ".cts", ".js", ".mjs", ".cjs",
  ".json", ".yaml", ".yml",
]);
const CODE_EXTS = new Set([".tsx", ".jsx", ".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"]);

const CYRILLIC_RX = /[А-Яа-яЁё]/;
const URL_RX = /\]\((?:[^()\n]|\([^()\n]*\))*\)|https?:\/\/\S+/g;
const LINK_URL_ONLY_RX = /\]\((?:[^()\n]|\([^()\n]*\))*\)/g;
const BARE_URL_RX = /https?:\/\/\S+/g;
const INLINE_CODE_RX = /`[^`\n]+`/g;
const INLINE_MATH_RX = /(?<!\$)\$(?!\s)(?:[^$\n`]|\\\$)+(?<!\s)\$(?!\$)/g;
const MATH_FENCE_RX = /^\$\$/;
const GLOB_STAR_RX = /(?<![A-Za-zА-Яа-яЁё0-9_*])\*\.[A-Za-z0-9]+/g;
const INLINE_MUL_RX = /(?<=[A-Za-z0-9])\*(?=[A-Za-z0-9])/g;
const UNPAIRED_ASCII_PTR_RX = /(?:^|(?<=\s))\*{1,2}[A-Za-z_][A-Za-z0-9_]*(?=$|[\s,);.])/g;
const TASK_LIST_PREFIX_RX = /^\[(?: |x|X)\]\s+/;
const HTML_COMMENT_RX = /<!--.*?-->/g;
const JSX_COMMENT_RX = /\{\/\*.*?\*\/\}/g;
const ANTISLOP_COMMENT_RX = /<!--\s*antislop:[^>]*-->|\{\/\*\s*antislop:.*?\*\/\}|\/\/\s*antislop:[^\n]*/gi;
const ANTISLOP_DIRECTIVE_RX = /(?:<!--|\{\/\*|\/\/)\s*antislop:(ignore-next-line|ignore-start|ignore-end|ignore)(?:\s+(.*?))?(?:-->|\*\/\}|$)/gi;
const LIST_ITEM_RX = /^\s*(?:[-*+]|\d+\.)\s+(.*)$/;
const CHUNK_SEP_RX = /^[ \t]*---[ \t]*(?:comment.*)?$/i;
const JSX_TEXT_ATTR_RX = /(?<![\p{L}\p{N}_-])(?:title|description|desc|subtitle|question|alt|label|before|before-text)="([^"]*)"/gu;
const QUOTED_STR_RX = /(["'])(?:\\.|(?!\1)[^\\\n])*\1/g;
const CODE_SKIP_TAG_OPEN_RX = /^<(CodeBlock|pre|script|style)(?:\s|>|$)/i;
const QUOTE_TAG_OPEN_RX = /^<(blockquote|Blockquote|Quote)(?:\s|>|$)/;
const JSX_TAG_STRIP_RX = /<\/?[A-Za-z][^>\n]*>/g;
const INLINE_FORMAT_TAG_RX = /<\/?(?:strong|em|b|i|span|mark|u|s|small|sub|sup)\b[^>]*>/gi;
const INLINE_EXT_TAG_RX = /<\/?(?:strong|em|b|i|span|mark|u|s|small|sub|sup|a|Link)\b[^>]*>/gi;
const INLINE_JSX_TAG_NAMES = new Set([
  "strong", "em", "b", "i", "span", "mark", "u", "s", "small", "sub", "sup", "a", "link",
]);
const JSX_ROOT_PREFIX_RX = /(?:^|[=({\[,?:&|;>]|=>|\breturn)\s*$/;
const JSX_TAG_TOKEN_RX = /<(\/?)([A-Za-z][A-Za-z0-9]*)([^>\n]*)>/g;
const INLINE_TYPE_PTR_RX = /(?:^|(?<=\s))[A-Za-z_][A-Za-z0-9_]*\*(?=\s)/g;
const CODE_STMT_RX = /(?:=>|===|!==|&&|\|\||\b(?:const|let|var|return|import|export|function|interface|type|throw|new)\b|[;={}()])/;

const PY_WORD_BOUNDARY = "(?:(?<=[\\p{L}\\p{N}_])(?![\\p{L}\\p{N}_])|(?<![\\p{L}\\p{N}_])(?=[\\p{L}\\p{N}_]))";
const YO_ANY_RX = /[\p{L}\p{N}_]*[ёЁ][\p{L}\p{N}_]*/gu;
const YO_WORD_RX = new RegExp(`${PY_WORD_BOUNDARY}(?=[\\p{L}\\p{N}_]{2,})[\\p{L}\\p{N}_]*[ёЁ][\\p{L}\\p{N}_]*${PY_WORD_BOUNDARY}`, "gu");
const UNAMBIGUOUS_E_FOR_YO_RX = new RegExp(
  `${PY_WORD_BOUNDARY}(?:еще|ее|причем|вперед|придется|найдется|остается|дается|удается|живет|идет|ведет|несет|дает|встает|пойдет|пройдет|дойдет|найдет|придет|возьмет|начнет|поймет|приведет|вернется|надежн[\\p{L}\\p{N}_]*|серьезн[\\p{L}\\p{N}_]*|жестк[\\p{L}\\p{N}_]*|четк[\\p{L}\\p{N}_]*|тяжел[\\p{L}\\p{N}_]*|черн(?:ый|ого|ому|ым|ом|ая|ой|ую|ое|ые|ых|ыми)|объем(?:|а|у|ом|е|ов|ам|ами|ах)|отчет(?:|а|у|ом|е|ов|ам|ами|ах)|учет(?:|а|у|ом|е)|счет(?:|у|ом|е)|расчет(?:|а|у|ом|е|ов|ам|ами|ах)|разъем(?:|а|у|ом|е|ов|ам|ами|ах)|прием(?:|а|у|ом|е|ов|ам|ами|ах)|трех|четырех)${PY_WORD_BOUNDARY}`,
  "giu",
);

export const PROFILES = {
  article: { yo: "mixed", semicolon: "warn", lists: "strict", stars: true, plainText: false, strictExit: false },
  landing: { yo: "mixed", semicolon: "warn", lists: "strict", stars: true, plainText: false, strictExit: false },
  social: { yo: "ignore", semicolon: "warn", lists: "ignore", stars: false, plainText: true, strictExit: false },
  docs: { yo: "mixed", semicolon: "ignore", lists: "sentences", stars: true, plainText: false, strictExit: false },
  strict: { yo: "mixed", semicolon: "error", lists: "strict", stars: true, plainText: false, strictExit: true },
};

const HIDDEN_ARTIFACT_RX = /[\u00ad\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff\ue200-\ue204]|(?<=[A-Za-zА-Яа-яЁё0-9 \t])\u200d|\u200d(?=[A-Za-zА-Яа-яЁё0-9 \t])/u;
const NARROW_WORD_SPACE_RX = /(?<=[\p{L}])\u202f(?=[\p{L}])/u;
const LEAKED_URL_RX = /sandbox:\/|vertexaisearch\.cloud\.google\.com\/grounding-api-redirect|utm_source=(?:openai|chatgpt(?:\.com)?)(?![A-Za-z0-9_-])/i;
const MIXED_TOKEN_RX = /[A-Za-zА-Яа-яЁё]+/g;
const LATIN_LETTER_RX = /[A-Za-z]/;
const JS_ESCAPE_RX = /\\(?:[nrtbfv'"\\]|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2})/g;
const BOLD_LIST_ITEM_RX = /^\s*(?:[-*+]|\d+\.)\s+\*\*[^*\n]{1,80}(?:\*\*\s*[:.—]|\s*[:.]\*\*)\s+\S/;
const QUOTED_SPAN_RX = /"[^"\n]*"|«[^»\n]*»/g;
const COMMENT_SEP_RX = /^[ \t]*---[ \t]*comment\b/i;
const FRAG_ABBREV_RX = /(?<![A-Za-zА-Яа-яЁё0-9_])(?:т\.\s*д|т\.\s*п|т\.\s*е|т\.\s*к|и\.\s*о|см|напр|стр|рис|табл|гг|вв|г|в|руб|коп|млн|млрд|тыс|проф|акад|англ|др|пр)\./giu;
const FRAG_INITIAL_RX = /(?<![A-Za-zА-Яа-яЁё0-9_])([А-ЯЁA-Z])\./gu;
const FRAG_SENT_SPLIT_RX = /(?<=[.!?…])(?:[«"'\])]*)\s+/;
const FRAG_WORD_RX = /[A-Za-zА-Яа-яЁё0-9]+/g;
const FRAG_VERB_ENDING_RX = /(?:ться|тся|[аяеиоуы]ть|[дсзй]ти|чь|чься|ешь|[её]шь|ишь|ете|[её]те|ите|емся|[её]мся|имся|ем|[её]м|им|утся|ются|атся|ятся|ут|ют|ется|[её]тся|ится|ет|[её]т|ит|(?:ал|ял|ел|ил|ол|ул|ыл)(?:ся|ась|ось|ись|а|о|и)?|(?:ш|м|в|н|с|з|р|г|б|п|д|т)(?:ла|ло|ли|лась|лось|лись)|[аяеиоуы]ю|ую|усь|юсь|(?:ен|ена|ено|ены|[её]н|[её]на|[её]но|[её]ны))$/i;
const FRAG_SPECIAL_VERBS = new Set([
  "могу", "смогу", "хочу", "пишу", "вижу", "сижу", "иду", "жду", "беру", "скажу", "напишу", "покажу",
  "шел", "шёл", "шла", "шло", "шли", "вышел", "вышла", "вышло", "вышли",
  "пришел", "пришёл", "пришла", "пришло", "пришли", "ушел", "ушёл", "ушла", "ушло", "ушли",
  "пошел", "пошёл", "пошла", "пошло", "пошли", "прошел", "прошёл", "прошла", "прошло", "прошли",
  "нашел", "нашёл", "нашла", "нашло", "нашли", "дошел", "дошёл", "дошла", "дошло", "дошли",
  "мог", "смог", "могла", "смогла", "могло", "смогло", "могли", "смогли",
  "помог", "помогла", "помогло", "помогли", "стал", "стала", "стало", "стали",
  "дал", "дала", "дало", "дали", "взял", "взяла", "взяло", "взяли",
]);
const FRAG_PREDICATIVES = new Set([
  "безразлично", "больно", "будет", "буду", "будут", "был", "была", "были", "было",
  "важно", "возможно", "готово", "готов", "готова", "готовы", "достаточно", "жаль",
  "интересно", "можно", "мочь", "надо", "нельзя", "непонятно", "нужно", "нужен", "нужна", "нужны",
  "обидно", "понятно", "помочь", "пора", "приятно", "стыдно", "страшно", "трудно",
  "хватит", "ясно", "есть", "нет", "это", "проще", "лучше", "хуже", "быстрее", "верно", "точно",
]);
const FRAG_ABSTRACT_TERMS = new Set([
  "будущее", "важность", "выбор", "возможность", "вопрос", "итог", "ключ", "магия",
  "подход", "проблема", "причина", "решение", "результат", "сила", "смысл", "трата",
  "уровень", "факт", "цена", "ценность", "шанс", "ошибка",
]);
const HTML_ENTITY_RX = /&(?:mdash|ndash|laquo|raquo|nbsp|ldquo|rdquo);/;
const CAPS_RUN_RX = /(?:^|(?<=[\s(*_«„"'—–-]))([А-ЯЁ]{2,}(?:[\s,:-]+[А-ЯЁ]{2,}){2,})(?=$|[\s.,!?:;*_ )»"'\n—–-])/gu;
const CAPS_WORD_RX = /[А-ЯЁ]{2,}/g;
const NOST_WORD_RX = /(?<![\p{L}\p{N}_])(?:прозрачност|предсказуемост|эффективност|масштабируемост|управляемост|гибкост|над[её]жност|стабильност|устойчивост|производительност|отказоустойчивост|актуальност|конкурентоспособност|вовлеч[её]нност|осмысленност|системност|экспертност|релевантност|согласованност|целостност|автономност|доступност|бесшовност|результативност|оперативност|инновационност|универсальност|функциональност)(?:ь|и|ью|ям|ями|ях)(?![\p{L}\p{N}_])/giu;

export class ConfigError extends Error {}

function normalizeSeverity(raw, context, allowOff = false) {
  const val = String(raw ?? "WARN").trim().toUpperCase();
  const allowed = allowOff ? ["ERROR", "WARN", "OFF"] : ["ERROR", "WARN"];
  if (!allowed.includes(val)) {
    const opts = allowOff ? "ERROR, WARN или OFF" : "ERROR или WARN";
    throw new ConfigError(`Некорректное значение severity=${JSON.stringify(raw)} (${context}): ожидается ${opts}.`);
  }
  return val;
}

const REGEX_SAFE_ESCAPES = new Set("bBdDsSwWnrtfv0123456789xuUcCpPkAZ^$.*+?()[]{}\\|/".split(""));

export function pyRegexToJs(pattern, extraFlags = "gu") {
  let src = pattern;
  let flags = extraFlags;
  const inlineFlags = src.match(/^\(\?([imsx]+)\)/);
  if (inlineFlags) {
    src = src.slice(inlineFlags[0].length);
    for (const fl of inlineFlags[1]) {
      if (fl === "i" && !flags.includes("i")) flags += "i";
      else if (fl === "m" && !flags.includes("m")) flags += "m";
      else if (fl === "s" && !flags.includes("s")) flags += "s";
    }
  }
  let out = "";
  let inClass = false;
  let classStart = -1;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\\") {
      const nxt = src[i + 1] ?? "";
      i++;
      if (!inClass && nxt === "b") {
        const prevChar = i >= 2 ? src[i - 2] : "";
        const nextChar = src[i + 1] ?? "";
        if (/[А-Яа-яЁёA-Za-z]/.test(nextChar) || src.slice(i + 1, i + 3) === "\\w") {
          out += "(?<![\\p{L}\\p{N}_])";
        } else if (/[А-Яа-яЁёA-Za-z*]/.test(prevChar) && prevChar !== ")") {
          out += "(?![\\p{L}\\p{N}_])";
        } else {
          out += PY_WORD_BOUNDARY;
        }
      } else if (!inClass && nxt === "A") {
        out += "^";
      } else if (!inClass && nxt === "Z") {
        out += "$";
      } else if (nxt === "w") {
        out += inClass ? "\\p{L}\\p{N}_" : "[\\p{L}\\p{N}_]";
      } else if (!inClass && nxt === "W") {
        out += "[^\\p{L}\\p{N}_]";
      } else if (inClass && nxt === "W") {
        out += "\\P{L}\\P{N}_";
      } else if (!inClass && !REGEX_SAFE_ESCAPES.has(nxt)) {
        out += nxt;
      } else {
        out += `\\${nxt}`;
      }
      continue;
    }
    if (ch === "[" && !inClass) {
      inClass = true;
      classStart = i + 1;
    } else if (ch === "]" && inClass) {
      const isLeadingClose = i === classStart || (i === classStart + 1 && src[classStart] === "^");
      if (!isLeadingClose) inClass = false;
    }
    out += ch;
  }
  return new RegExp(out, flags);
}

export function compileRuleItems(items, defaultCategory = "custom", defaultPack = "core") {
  const loaded = [];
  for (const item of items || []) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new ConfigError(`Ожидался объект правила в категории ${defaultCategory}.`);
    }
    const rid = String(item.id || "").trim();
    if (!rid) throw new ConfigError(`У правила в категории ${defaultCategory} отсутствует поле id.`);
    const severity = normalizeSeverity(item.severity ?? "WARN", `правило ${rid}`);
    const rawFlags = item.flags === undefined ? ["IGNORECASE"] : item.flags;
    if (!Array.isArray(rawFlags)) {
      throw new ConfigError(`Поле flags у правила ${rid} должно быть массивом.`);
    }
    let flags = "gu";
    for (const fl of rawFlags) {
      if (fl === "IGNORECASE") { if (!flags.includes("i")) flags += "i"; }
      else if (fl === "MULTILINE") { if (!flags.includes("m")) flags += "m"; }
      else if (fl === "DOTALL") { if (!flags.includes("s")) flags += "s"; }
      else throw new ConfigError(`Неизвестный флаг ${JSON.stringify(fl)} у правила ${rid}.`);
    }
    if (typeof item.pattern !== "string" || !item.pattern) {
      throw new ConfigError(`У правила ${rid} отсутствует непустое поле pattern.`);
    }
    let regex;
    try {
      regex = pyRegexToJs(item.pattern, flags);
    } catch (err) {
      throw new ConfigError(`Ошибка в regex правила ${rid}: ${err.message}`);
    }
    const rawProfiles = item.profiles === undefined ? ["article", "landing", "social", "docs", "strict"] : item.profiles;
    if (!Array.isArray(rawProfiles) || !rawProfiles.every((p) => typeof p === "string")) {
      throw new ConfigError(`Поле profiles у правила ${rid} должно быть массивом строк.`);
    }
    loaded.push({
      id: rid,
      category: item.category || defaultCategory,
      label: item.label || rid,
      severity,
      profiles: rawProfiles,
      regex,
      why: item.why || "",
      replace_with: item.replace_with || "",
      pack: item.pack || defaultPack,
    });
  }
  return loaded;
}

export function discoverPacks(rulesDir = DEFAULT_RULES_DIR) {
  if (!fs.existsSync(rulesDir) || !fs.statSync(rulesDir).isDirectory()) {
    throw new ConfigError(`Каталог правил не найден: ${rulesDir}`);
  }
  const files = fs.readdirSync(rulesDir).filter((f) => f.endsWith(".json")).sort();
  return files.map((file) => {
    const data = JSON.parse(fs.readFileSync(path.join(rulesDir, file), "utf8"));
    const category = data.category || path.basename(file, ".json");
    const isDefault = data.default !== false;
    const pack = data.pack || (isDefault ? "core" : category);
    return { file, category, pack, default: isDefault, title: data.title || pack };
  });
}

export function loadRules(rulesDir = DEFAULT_RULES_DIR, categories = null, packs = null) {
  if (!fs.existsSync(rulesDir) || !fs.statSync(rulesDir).isDirectory()) {
    throw new ConfigError(`Каталог правил не найден: ${rulesDir}`);
  }
  const loadAll = packs !== null && packs.has("all");
  const requestedPacks = packs || new Set();
  const files = fs.readdirSync(rulesDir).filter((f) => f.endsWith(".json")).sort();
  const loaded = [];
  for (const file of files) {
    const data = JSON.parse(fs.readFileSync(path.join(rulesDir, file), "utf8"));
    const category = data.category || path.basename(file, ".json");
    const isDefault = data.default !== false;
    const pack = data.pack || (isDefault ? "core" : category);
    const explicitCat = Boolean(categories && categories.has(category));
    if (!(loadAll || isDefault || requestedPacks.has(pack) || explicitCat)) continue;
    if (categories && !categories.has(category)) continue;
    loaded.push(...compileRuleItems(data.rules || [], category, pack));
  }
  return loaded;
}

function readConfigJson(filePath) {
  let data;
  try {
    const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    data = JSON.parse(raw);
  } catch (err) {
    throw new ConfigError(`Ошибка JSON в конфиге ${filePath}: ${err.message}`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new ConfigError(`Конфиг ${filePath} должен быть JSON-объектом.`);
  }
  return data;
}

function findConfig(startDir, explicitPath) {
  if (explicitPath) {
    if (!fs.existsSync(explicitPath)) throw new ConfigError(`Конфиг не найден: ${explicitPath}`);
    return [readConfigJson(explicitPath), fs.realpathSync(path.dirname(path.resolve(explicitPath)))];
  }
  let cur = path.resolve(startDir);
  while (true) {
    const cand = path.join(cur, ".antislop.json");
    if (fs.existsSync(cand)) return [readConfigJson(cand), fs.realpathSync(cur)];
    if (fs.existsSync(path.join(cur, ".git"))) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return [{}, null];
}

function globMatch(glob, text) {
  let norm = glob.replace(/\*{2,}/g, "**");
  while (norm.includes("/**/**/")) norm = norm.replace("/**/**/", "/**/");

  const toks = [];
  for (let i = 0; i < norm.length;) {
    if (norm.startsWith("/**/", i)) {
      toks.push(["LIT", "/"], ["LEAD", ""]);
      i += 4;
    } else if (norm.startsWith("**/", i)) {
      toks.push(["LEAD", ""]);
      i += 3;
    } else if (norm.startsWith("/**", i)) {
      toks.push(["TAIL", ""]);
      i += 3;
    } else if (norm.startsWith("**", i)) {
      toks.push(["ANY", ""]);
      i += 2;
    } else if (norm[i] === "*") {
      toks.push(["STAR", ""]);
      i += 1;
    } else if (norm[i] === "?") {
      toks.push(["Q", ""]);
      i += 1;
    } else {
      toks.push(["LIT", norm[i]]);
      i += 1;
    }
  }

  const eps = [];
  const trans = [];
  const newNode = () => {
    const idx = eps.length;
    eps.push([]);
    trans.push(null);
    return idx;
  };

  const start = newNode();
  let cur = start;
  for (const [kind, val] of toks) {
    if (kind === "LIT") {
      const nxt = newNode();
      trans[cur] = ["LIT", val, nxt];
      cur = nxt;
    } else if (kind === "Q") {
      const nxt = newNode();
      trans[cur] = ["NON_SLASH", "", nxt];
      cur = nxt;
    } else if (kind === "STAR") {
      const nxt = newNode();
      eps[cur].push(nxt);
      trans[cur] = ["NON_SLASH", "", cur];
      cur = nxt;
    } else if (kind === "ANY") {
      const nxt = newNode();
      eps[cur].push(nxt);
      trans[cur] = ["ANY", "", cur];
      cur = nxt;
    } else if (kind === "LEAD") {
      const nxt = newNode();
      const anyNode = newNode();
      const slashNode = newNode();
      eps[cur].push(nxt, anyNode);
      trans[anyNode] = ["ANY", "", anyNode];
      eps[anyNode].push(slashNode);
      trans[slashNode] = ["LIT", "/", nxt];
      cur = nxt;
    } else if (kind === "TAIL") {
      const nxt = newNode();
      const tailAny = newNode();
      eps[cur].push(nxt);
      trans[cur] = ["LIT", "/", tailAny];
      eps[tailAny].push(nxt);
      trans[tailAny] = ["ANY", "", tailAny];
      cur = nxt;
    }
  }

  const accept = cur;
  const closure = (initial) => {
    const res = new Set(initial);
    const stack = [...initial];
    while (stack.length) {
      const node = stack.pop();
      for (const nb of eps[node]) {
        if (!res.has(nb)) {
          res.add(nb);
          stack.push(nb);
        }
      }
    }
    return res;
  };

  let states = closure([start]);
  for (const ch of text) {
    const nxtSet = new Set();
    for (const s of states) {
      const tr = trans[s];
      if (!tr) continue;
      const [tKind, tVal, target] = tr;
      if (tKind === "ANY" || (tKind === "NON_SLASH" && ch !== "/") || (tKind === "LIT" && ch === tVal)) {
        nxtSet.add(target);
      }
    }
    states = closure(nxtSet);
    if (!states.size) return false;
  }
  return states.has(accept);
}

function safeRealpath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function isIgnoredPath(filePath, cfgRoot, patterns) {
  const base = path.basename(filePath);
  if (base === ".antislop.json") return true;
  if (!patterns.length) return false;
  const resolved = safeRealpath(filePath);
  let rel = filePath.replace(/\\/g, "/");
  if (cfgRoot) {
    const relFromRoot = path.relative(safeRealpath(cfgRoot), resolved);
    if (relFromRoot && !relFromRoot.startsWith("..") && !path.isAbsolute(relFromRoot)) {
      rel = relFromRoot.replace(/\\/g, "/");
    }
  }
  return patterns.some((p) => globMatch(p, rel) || globMatch(p, base));
}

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

function parseFrontmatterWithLists(lines) {
  const front = {};
  const textLines = [];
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
      if (key === "ignore_rules" || key === "ignore_words") {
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

function buildIgnoreMap(lines, isMarkdown = true) {
  const ignoreMap = new Map();
  let fence = "";
  let inCodeTag = null;
  let inMathBlock = false;
  let inIndentedCode = false;
  let prevBlankOrStart = true;
  let inList = false;
  const openBlocks = [];
  const closedSpans = [];

  for (let idx = 0; idx < lines.length; idx++) {
    const raw = lines[idx];
    const lineNo = idx + 1;
    const stripped = raw.trim();
    if (isMarkdown) {
      const workFence = raw.replace(/^(?:\s*>\s*)+/, "").trim();
      const mFence = workFence.match(/^(`{3,}|~{3,})/);
      if (mFence) {
        const marker = mFence[1];
        if (!fence) fence = marker;
        else if (marker[0] === fence[0] && marker.length >= fence.length) fence = "";
        inIndentedCode = false;
        inList = false;
        prevBlankOrStart = false;
        continue;
      }
      if (fence) continue;

      if (inMathBlock) {
        if (stripped.endsWith("$$")) inMathBlock = false;
        continue;
      }
      if (MATH_FENCE_RX.test(stripped)) {
        if (stripped.length === 2 || !stripped.slice(2).trimEnd().endsWith("$$")) inMathBlock = true;
        prevBlankOrStart = false;
        continue;
      }

      if (inCodeTag) {
        if (new RegExp(`</${escapeRegExp(inCodeTag)}\\s*>`, "i").test(raw)) inCodeTag = null;
        continue;
      }
      const mCodeTag = stripped.match(CODE_SKIP_TAG_OPEN_RX);
      if (mCodeTag) {
        const tagName = mCodeTag[1];
        if (!stripped.includes("/>") && !new RegExp(`</${escapeRegExp(tagName)}\\s*>`, "i").test(stripped)) {
          inCodeTag = tagName;
        }
        inIndentedCode = false;
        prevBlankOrStart = false;
        continue;
      }

      const isListLine = LIST_ITEM_RX.test(raw);
      if (!stripped) {
        prevBlankOrStart = true;
        continue;
      }
      if (inIndentedCode) {
        if (raw.startsWith("    ") || raw.startsWith("\t")) continue;
        inIndentedCode = false;
      }
      if (prevBlankOrStart && !inList && !isListLine) {
        if ((raw.startsWith("    ") || raw.startsWith("\t")) && !stripped.startsWith("<")) {
          inIndentedCode = true;
          prevBlankOrStart = false;
          continue;
        }
      }
      if (isListLine) inList = true;
      else if (prevBlankOrStart && !raw.startsWith(" ") && !raw.startsWith("\t")) inList = false;
      prevBlankOrStart = false;
    }

    ANTISLOP_DIRECTIVE_RX.lastIndex = 0;
    for (const m of raw.matchAll(ANTISLOP_DIRECTIVE_RX)) {
      const kind = m[1].toLowerCase();
      const rids = parseRuleIdsArg(m[2]);
      if (kind === "ignore") addIgnore(ignoreMap, lineNo, rids);
      else if (kind === "ignore-next-line") addIgnore(ignoreMap, lineNo + 1, rids);
      else if (kind === "ignore-start") openBlocks.push([lineNo, rids]);
      else if (kind === "ignore-end") {
        if (openBlocks.length) {
          const [startLine, blockRids] = openBlocks.pop();
          closedSpans.push([startLine, lineNo, blockRids]);
        }
      }
    }
  }

  for (const [startLine, endLine, blockRids] of closedSpans) {
    for (let ln = startLine; ln <= endLine; ln++) addIgnore(ignoreMap, ln, blockRids);
  }
  return ignoreMap;
}

function isLineSuppressed(ignoreMap, lineNo, ruleId = null) {
  if (!ignoreMap.has(lineNo)) return false;
  const allowed = ignoreMap.get(lineNo);
  if (allowed === null) return true;
  if (ruleId === null) return false;
  return allowed.has(ruleId);
}

function getIgnoredSpans(text, ignoredPhrases) {
  if (!ignoredPhrases.length) return [];
  const low = text.toLowerCase();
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

function maskIgnoredPhrases(text, ignoredPhrases) {
  const spans = getIgnoredSpans(text, ignoredPhrases);
  if (!spans.length) return text;
  const chars = [...text];
  // Use UTF-16 code units indexing consistently with indexOf
  const arr = text.split("");
  for (const [start, end] of spans) {
    for (let i = start; i < end; i++) arr[i] = " ";
  }
  void chars;
  return arr.join("");
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractMdxLineText(raw, inOpenTag) {
  const attrs = [];
  for (const m of raw.matchAll(JSX_TEXT_ATTR_RX)) {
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

function iterProseLines(lines, bodyStart, fmTextLines, isMdx = false, ignoreQuotes = false) {
  const out = [...fmTextLines];
  let fence = "";
  let inHtmlComment = false;
  let inJsxComment = false;
  let inCodeTag = null;
  let inQuoteTag = null;
  let inMathBlock = false;
  let inOpenJsxTag = false;
  let inIndentedCode = false;
  let prevBlankOrStart = true;
  let inList = false;

  for (let i = bodyStart; i < lines.length; i++) {
    let raw = lines[i];
    let stripped = raw.trim();
    const workFence = raw.replace(/^(?:\s*>\s*)+/, "").trim();
    const mFence = workFence.match(/^(`{3,}|~{3,})/);
    if (mFence) {
      const marker = mFence[1];
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = "";
      inIndentedCode = false;
      inList = false;
      prevBlankOrStart = false;
      continue;
    }
    if (fence) continue;

    if (inMathBlock) {
      if (stripped.endsWith("$$")) inMathBlock = false;
      continue;
    }
    if (MATH_FENCE_RX.test(stripped)) {
      if (stripped.length === 2 || !stripped.slice(2).trimEnd().endsWith("$$")) inMathBlock = true;
      prevBlankOrStart = false;
      continue;
    }

    if (inHtmlComment) {
      if (raw.includes("-->")) inHtmlComment = false;
      continue;
    }
    if (raw.includes("<!--") && !raw.includes("-->")) {
      inHtmlComment = true;
      continue;
    }

    if (isMdx) {
      if (inJsxComment) {
        if (raw.includes("*/}")) inJsxComment = false;
        continue;
      }
      if (raw.includes("{/*") && !raw.includes("*/}")) {
        inJsxComment = true;
        continue;
      }
      raw = raw.replace(JSX_COMMENT_RX, " ");
      stripped = raw.trim();
    }

    if (inCodeTag) {
      if (new RegExp(`</${escapeRegExp(inCodeTag)}\\s*>`, "i").test(raw)) inCodeTag = null;
      continue;
    }
    const mCodeTag = stripped.match(CODE_SKIP_TAG_OPEN_RX);
    if (mCodeTag) {
      const tagName = mCodeTag[1];
      if (!stripped.includes("/>") && !new RegExp(`</${escapeRegExp(tagName)}\\s*>`, "i").test(stripped)) {
        inCodeTag = tagName;
      }
      inIndentedCode = false;
      prevBlankOrStart = false;
      continue;
    }

    if (inQuoteTag) {
      if (new RegExp(`</${escapeRegExp(inQuoteTag)}\\s*>`, "i").test(raw)) inQuoteTag = null;
      continue;
    }
    if (ignoreQuotes) {
      const mQTag = stripped.match(QUOTE_TAG_OPEN_RX);
      if (mQTag) {
        const qTag = mQTag[1];
        if (!stripped.includes("/>") && !new RegExp(`</${escapeRegExp(qTag)}\\s*>`, "i").test(stripped)) {
          inQuoteTag = qTag;
        }
        prevBlankOrStart = false;
        continue;
      }
      if (stripped.startsWith(">")) {
        inList = false;
        inIndentedCode = false;
        prevBlankOrStart = false;
        continue;
      }
    }

    const isListLine = LIST_ITEM_RX.test(raw);
    if (!stripped) {
      prevBlankOrStart = true;
      continue;
    }

    if (inIndentedCode) {
      if (raw.startsWith("    ") || raw.startsWith("\t")) continue;
      inIndentedCode = false;
    }

    if (prevBlankOrStart && !inList && !isListLine && !inOpenJsxTag) {
      if ((raw.startsWith("    ") || raw.startsWith("\t")) && !stripped.startsWith("<")) {
        inIndentedCode = true;
        prevBlankOrStart = false;
        continue;
      }
    }

    if (isListLine) inList = true;
    else if (prevBlankOrStart && !raw.startsWith(" ") && !raw.startsWith("\t")) inList = false;
    prevBlankOrStart = false;

    if (isMdx) {
      if (/^(?:import|export)\s+/.test(stripped)) continue;
      if (inOpenJsxTag || /^<\/?[A-Za-z]/.test(stripped)) {
        const [extracted, nextOpen] = extractMdxLineText(raw, inOpenJsxTag);
        inOpenJsxTag = nextOpen;
        if (extracted) out.push([i + 1, extracted]);
        continue;
      }
    }
    out.push([i + 1, raw]);
  }
  return out;
}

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
    const buf = [];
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
        buf.push(" ");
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
        continue;
      }
      if (ch === "`") {
        blankOuter(start, pos + 1);
        const joined = buf.join("").trim().replace(/\s+/g, " ");
        if (CYRILLIC_RX.test(joined)) entries.push([startLine, joined]);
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

function extractCodeStrings(lines) {
  const cleanedSource = stripJsCommentsAndConsole(lines.join("\n"));
  const [noTemplatesSource, templateEntries] = extractMultilineTemplates(cleanedSource);
  const out = [...templateEntries];

  let jsxBufLine = 0;
  let jsxBufParts = [];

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
    if (stripped.startsWith("import ") || stripped.startsWith("export type ")) {
      flushJsx();
      continue;
    }

    for (const m of raw.matchAll(QUOTED_STR_RX)) {
      const val = m[0].slice(1, -1);
      if (CYRILLIC_RX.test(val)) out.push([lineNo, val]);
    }

    const noQuotes = raw.replace(QUOTED_STR_RX, " ");
    const noExpr = normalizeInlineJsxTags(stripNonJsxBraces(noQuotes));
    for (const m of noExpr.matchAll(/>([^<>]+)</g)) {
      flushJsx();
      const val = m[1].trim().replace(/\s+/g, " ");
      if (CYRILLIC_RX.test(val) && !/=>|===|!==|\breturn\b/.test(val)) out.push([lineNo, val]);
    }

    const workBare = noExpr.replace(/>[^<>]+</g, " ");
    if (!stripped) {
      flushJsx();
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
    } else {
      const bare = workBare.trim().replace(/\s+/g, " ");
      if (bare && CYRILLIC_RX.test(bare) && !CODE_STMT_RX.test(bare)) {
        if (!jsxBufParts.length) jsxBufLine = lineNo;
        jsxBufParts.push(bare);
      } else {
        flushJsx();
      }
    }
  }
  flushJsx();
  out.sort((a, b) => a[0] - b[0]);
  return out;
}

function extractJsonStrings(text) {
  try {
    JSON.parse(text);
  } catch {
    return [];
  }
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
          // skip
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

function extractYamlStrings(lines) {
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

function stripNonProseSpans(line) {
  let cleaned = line;
  if (cleaned.toLowerCase().includes("antislop:")) cleaned = cleaned.replace(ANTISLOP_COMMENT_RX, " ");
  if (cleaned.includes("-->")) cleaned = cleaned.replace(HTML_COMMENT_RX, " ");
  if (cleaned.includes("*/}")) cleaned = cleaned.replace(JSX_COMMENT_RX, " ");
  if (cleaned.includes("`")) cleaned = cleaned.replace(INLINE_CODE_RX, " ");
  if (cleaned.includes("$")) cleaned = cleaned.replace(INLINE_MATH_RX, " ");
  if (cleaned.includes("](")) cleaned = cleaned.replace(/\[([^\[\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/g, "$1");
  if (cleaned.includes("http")) cleaned = cleaned.replace(BARE_URL_RX, " ");
  if (cleaned.includes("<")) cleaned = cleaned.replace(INLINE_FORMAT_TAG_RX, "");
  return cleaned;
}

function checkYo(filePath, proseEntries, mode, ignoredPhrases = [], ignoreMap = new Map()) {
  if (mode === "ignore") return [];
  const yoHits = [];
  const eHits = [];
  const rxYo = mode === "forbid" ? YO_ANY_RX : YO_WORD_RX;
  const ruleId = mode === "forbid" ? "typo-yo-forbid" : "typo-yo-mixed";
  for (const [lineNo, raw] of proseEntries) {
    if (isLineSuppressed(ignoreMap, lineNo, ruleId)) continue;
    const clean = maskIgnoredPhrases(stripNonProseSpans(raw), ignoredPhrases);
    for (const m of clean.matchAll(rxYo)) {
      const tok = m[0];
      if (mode === "mixed" && /\p{Lu}/u.test(tok[0])) {
        const prefix = clean.slice(0, m.index).trimEnd();
        if (prefix && !/[.!?…:—«"(]$/.test(prefix)) continue;
      }
      yoHits.push([lineNo, tok]);
    }
    for (const m of clean.matchAll(UNAMBIGUOUS_E_FOR_YO_RX)) eHits.push([lineNo, m[0]]);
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

function checkSemicolon(filePath, proseEntries, mode, ignoredPhrases = []) {
  if (mode === "ignore") return [];
  const level = mode === "error" ? "ERROR" : "WARN";
  const out = [];
  for (const [lineNo, raw] of proseEntries) {
    const clean = maskIgnoredPhrases(stripNonProseSpans(raw), ignoredPhrases).replace(/&[a-zA-Z0-9#]+;/g, "");
    if (clean.includes(";")) {
      out.push({
        path: filePath,
        line: lineNo,
        level,
        rule_id: "typo-semicolon",
        message: "точка с запятой «;» утяжеляет синтаксис — разделите на два предложения или запятую",
        match: ";",
        why: "В короткой и живой прозе «;» выглядит канцелярски.",
        replace_with: "Поставьте точку и начните новое предложение, либо используйте запятую.",
      });
    }
  }
  return out;
}

function isCodeOnlyListItem(item) {
  const noLinks = item.replace(LINK_URL_ONLY_RX, "");
  const noCode = noLinks.replace(INLINE_CODE_RX, "");
  const noPunct = noCode.replace(/[\s*_`\[\]«»"'()—–-]+/g, "");
  return !/[A-Za-zА-Яа-яЁё]/.test(noPunct);
}

function isShortFragmentListItem(item) {
  const clean = item.replace(LINK_URL_ONLY_RX, "");
  const noCodeClean = clean.replace(INLINE_CODE_RX, " ");
  if (noCodeClean.includes(";")) return false;
  const words = noCodeClean.match(/[A-Za-zА-Яа-яЁё0-9]+(?:[./_-][A-Za-zА-Яа-яЁё0-9]+)*/g) || [];
  return words.length <= 4;
}

function checkLists(filePath, lines, bodyStart, mode = "strict", ignoreQuotes = false) {
  if (mode === "ignore") return [];
  const out = [];
  const items = [];
  let curLine = 0;
  let curText = null;
  let fence = "";
  let inCodeTag = null;
  let inQuoteTag = null;
  let inMathBlock = false;
  let inIndentedCode = false;
  let prevBlankOrStart = true;

  const flush = () => {
    if (curText !== null) {
      items.push([curLine, curText]);
      curText = null;
    }
  };

  for (let i = bodyStart; i < lines.length; i++) {
    const raw = lines[i];
    const lineNo = i + 1;
    const stripped = raw.trim();
    const workFence = raw.replace(/^(?:\s*>\s*)+/, "").trim();
    const mFence = workFence.match(/^(`{3,}|~{3,})/);
    if (mFence) {
      const marker = mFence[1];
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = "";
      flush();
      inIndentedCode = false;
      prevBlankOrStart = false;
      continue;
    }
    if (fence) continue;

    if (inMathBlock) {
      if (stripped.endsWith("$$")) inMathBlock = false;
      continue;
    }
    if (MATH_FENCE_RX.test(stripped)) {
      flush();
      if (stripped.length === 2 || !stripped.slice(2).trimEnd().endsWith("$$")) inMathBlock = true;
      prevBlankOrStart = false;
      continue;
    }

    if (inCodeTag) {
      if (new RegExp(`</${escapeRegExp(inCodeTag)}\\s*>`, "i").test(raw)) inCodeTag = null;
      continue;
    }
    const mCodeTag = stripped.match(CODE_SKIP_TAG_OPEN_RX);
    if (mCodeTag) {
      flush();
      const tagName = mCodeTag[1];
      if (!stripped.includes("/>") && !new RegExp(`</${escapeRegExp(tagName)}\\s*>`, "i").test(stripped)) {
        inCodeTag = tagName;
      }
      inIndentedCode = false;
      prevBlankOrStart = false;
      continue;
    }

    if (inQuoteTag) {
      if (new RegExp(`</${escapeRegExp(inQuoteTag)}\\s*>`, "i").test(raw)) inQuoteTag = null;
      continue;
    }
    if (ignoreQuotes) {
      const mQ = stripped.match(QUOTE_TAG_OPEN_RX);
      if (mQ) {
        flush();
        const qt = mQ[1];
        if (!stripped.includes("/>") && !new RegExp(`</${escapeRegExp(qt)}\\s*>`, "i").test(stripped)) {
          inQuoteTag = qt;
        }
        prevBlankOrStart = false;
        continue;
      }
      if (stripped.startsWith(">")) {
        flush();
        prevBlankOrStart = false;
        continue;
      }
    }

    if (!stripped) {
      let keepParaItem = false;
      if (curText !== null) {
        let j = i + 1;
        while (j < lines.length && !lines[j].trim()) j++;
        if (j < lines.length) {
          const nxtRaw = lines[j];
          const nxtStripped = nxtRaw.trim();
          if (
            (nxtRaw.startsWith(" ") || nxtRaw.startsWith("\t")) &&
            !LIST_ITEM_RX.test(nxtRaw) &&
            !/^(?::::|#|\||<|>|```|~~~|\$\$)/.test(nxtStripped)
          ) {
            keepParaItem = true;
          }
        }
      }
      if (!keepParaItem) flush();
      prevBlankOrStart = true;
      continue;
    }

    const m = raw.includes("{%") ? null : raw.match(LIST_ITEM_RX);
    if (inIndentedCode) {
      if (raw.startsWith("    ") || raw.startsWith("\t")) continue;
      inIndentedCode = false;
    }
    if (prevBlankOrStart && curText === null && !m && (raw.startsWith("    ") || raw.startsWith("\t")) && !stripped.startsWith("<")) {
      inIndentedCode = true;
      prevBlankOrStart = false;
      continue;
    }
    prevBlankOrStart = false;

    if (m) {
      flush();
      curLine = lineNo;
      curText = m[1].trim();
    } else if (curText !== null && !stripped.startsWith(":::") && !stripped.startsWith("#") && !stripped.startsWith("|") && !stripped.startsWith("<") && !stripped.startsWith(">")) {
      curText += " " + stripped;
    } else {
      flush();
    }
  }
  flush();

  for (const [lineNo, rawItem] of items) {
    const item = rawItem.replace(ANTISLOP_COMMENT_RX, "").trim();
    const itemNoTask = item.replace(TASK_LIST_PREFIX_RX, "");
    const cleanItem = itemNoTask.replace(URL_RX, "");
    const plain = cleanItem.replace(/[*_`\[\]«»"']/g, "").trim();
    if (!plain || item.startsWith("![") || item.startsWith("[fragment:") || item.startsWith("[snippet:")) continue;
    const first = [...plain].find((c) => /[\p{L}\p{N}]/u.test(c)) || "";
    const startsWithCode = /^(?:[*_]{1,3})?(?:`+|\[`|-{1,2}[A-Za-z0-9]|\/[A-Za-z0-9_.~-])/.test(itemNoTask.trimStart());
    if (/\p{Ll}/u.test(first) && !startsWithCode && !/^[a-z]+[A-Z]/.test(plain)) {
      out.push({
        path: filePath,
        line: lineNo,
        level: "ERROR",
        rule_id: "typo-list-capital",
        message: `пункт списка со строчной буквы: «${item.slice(0, 55)}»`,
        match: item.slice(0, 40),
        why: "Для статей и документации пункты списка оформляются с заглавной буквы.",
        replace_with: "Начните пункт с прописной буквы.",
      });
    }
    let tailSrc = item.replace(LINK_URL_ONLY_RX, "]").replace(INLINE_EXT_TAG_RX, "");
    if (tailSrc.includes("-->")) tailSrc = tailSrc.replace(HTML_COMMENT_RX, "");
    const tail = tailSrc.replace(/[*_`\s]+$/g, "");
    const tailForPunct = tail.replace(/[»"')\]\s]+$/g, "");
    if (tail.endsWith(";")) {
      out.push({
        path: filePath,
        line: lineNo,
        level: "ERROR",
        rule_id: "typo-list-semicolon",
        message: `«;» в конце пункта списка, нужна точка: «${item.slice(-55)}»`,
        match: ";",
        why: "Списки с точкой с запятой читаются как юридический документ.",
        replace_with: "Замените «;» на точку (или двоеточие перед вложенным списком).",
      });
    } else if (!/[.:?!]$/.test(tailForPunct)) {
      if (isCodeOnlyListItem(item)) continue;
      if (mode === "sentences" && isShortFragmentListItem(item)) continue;
      out.push({
        path: filePath,
        line: lineNo,
        level: "ERROR",
        rule_id: "typo-list-period",
        message: `нет знака препинания в конце пункта списка: «${item.slice(-55)}»`,
        match: item.slice(-25),
        why: "Каждый пункт развернутого списка завершается точкой (кроме заголовка перед вложенным списком).",
        replace_with: "Поставьте точку в конце пункта.",
      });
    }
  }
  return out;
}

function checkStars(filePath, lines, bodyStart, isMdx = false, ignoreQuotes = false) {
  const out = [];
  let fence = "";
  let inHtmlComment = false;
  let inJsxComment = false;
  let inCodeTag = null;
  let inQuoteTag = null;
  let inMathBlock = false;
  let inIndentedCode = false;
  let prevBlankOrStart = true;
  let inList = false;
  let buf = [];

  const checkBlock = (block) => {
    if (!block.length) return;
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
    t = t.replace(/`[^`]+`/g, "CODE");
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
    const t2 = t.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    const t3 = t2.replace(/\*([^*]+)\*/g, "<em>$1</em>");
    const t4 = t3.replace(UNPAIRED_ASCII_PTR_RX, "PTR");
    const t5 = t4.replace(INLINE_TYPE_PTR_RX, "PTR");
    if (t5.includes("*")) {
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

  for (let i = bodyStart; i < lines.length; i++) {
    let raw = lines[i];
    const lineNo = i + 1;
    let stripped = raw.trimStart();
    let trimmed = raw.trim();
    const workFence = raw.replace(/^(?:\s*>\s*)+/, "").trim();
    const mFence = workFence.match(/^(`{3,}|~{3,})/);
    if (mFence) {
      checkBlock(buf);
      buf = [];
      const marker = mFence[1];
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = "";
      inIndentedCode = false;
      inList = false;
      prevBlankOrStart = false;
      continue;
    }
    if (fence) continue;

    if (inMathBlock) {
      if (trimmed.endsWith("$$")) inMathBlock = false;
      continue;
    }
    if (MATH_FENCE_RX.test(trimmed)) {
      checkBlock(buf);
      buf = [];
      if (trimmed.length === 2 || !trimmed.slice(2).trimEnd().endsWith("$$")) inMathBlock = true;
      prevBlankOrStart = false;
      continue;
    }

    if (inHtmlComment) {
      if (raw.includes("-->")) inHtmlComment = false;
      continue;
    }
    if (raw.includes("<!--") && !raw.includes("-->")) {
      checkBlock(buf);
      buf = [];
      inHtmlComment = true;
      continue;
    }

    if (isMdx) {
      if (inJsxComment) {
        if (raw.includes("*/}")) inJsxComment = false;
        continue;
      }
      if (raw.includes("{/*") && !raw.includes("*/}")) {
        checkBlock(buf);
        buf = [];
        inJsxComment = true;
        continue;
      }
      raw = raw.replace(JSX_COMMENT_RX, " ");
      stripped = raw.trimStart();
      trimmed = raw.trim();
    }

    if (inCodeTag) {
      if (new RegExp(`</${escapeRegExp(inCodeTag)}\\s*>`, "i").test(raw)) inCodeTag = null;
      continue;
    }
    const mCodeTag = trimmed.match(CODE_SKIP_TAG_OPEN_RX);
    if (mCodeTag) {
      checkBlock(buf);
      buf = [];
      const tagName = mCodeTag[1];
      if (!trimmed.includes("/>") && !new RegExp(`</${escapeRegExp(tagName)}\\s*>`, "i").test(trimmed)) {
        inCodeTag = tagName;
      }
      inIndentedCode = false;
      prevBlankOrStart = false;
      continue;
    }

    if (inQuoteTag) {
      if (new RegExp(`</${escapeRegExp(inQuoteTag)}\\s*>`, "i").test(raw)) inQuoteTag = null;
      continue;
    }
    if (ignoreQuotes) {
      const mQ = trimmed.match(QUOTE_TAG_OPEN_RX);
      if (mQ) {
        checkBlock(buf);
        buf = [];
        const qt = mQ[1];
        if (!trimmed.includes("/>") && !new RegExp(`</${escapeRegExp(qt)}\\s*>`, "i").test(trimmed)) {
          inQuoteTag = qt;
        }
        prevBlankOrStart = false;
        continue;
      }
      if (trimmed.startsWith(">")) {
        checkBlock(buf);
        buf = [];
        inList = false;
        inIndentedCode = false;
        prevBlankOrStart = false;
        continue;
      }
    }

    const isListLine = LIST_ITEM_RX.test(raw);
    if (!trimmed) {
      checkBlock(buf);
      buf = [];
      prevBlankOrStart = true;
      continue;
    }

    if (inIndentedCode) {
      if (raw.startsWith("    ") || raw.startsWith("\t")) continue;
      inIndentedCode = false;
    }
    if (prevBlankOrStart && !inList && !isListLine && (raw.startsWith("    ") || raw.startsWith("\t")) && !trimmed.startsWith("<")) {
      checkBlock(buf);
      buf = [];
      inIndentedCode = true;
      prevBlankOrStart = false;
      continue;
    }
    if (isListLine) inList = true;
    else if (prevBlankOrStart && !raw.startsWith(" ") && !raw.startsWith("\t")) inList = false;
    prevBlankOrStart = false;

    if (/^(?::::|\{%|---|\||\[fragment:|\[snippet:)/.test(stripped)) {
      checkBlock(buf);
      buf = [];
      if (stripped.startsWith("|")) {
        const rowClean = raw.trim().replace(INLINE_CODE_RX, "CODE").replace(/^\||\|$/g, "");
        for (const cell of rowClean.split(/(?<!\\)\|/g)) {
          checkBlock([[lineNo, cell.trim()]]);
        }
      }
      continue;
    }
    if (stripped.startsWith("<")) {
      checkBlock(buf);
      buf = [];
      if (isMdx) {
        const inner = raw.replace(JSX_TAG_STRIP_RX, " ").trim();
        if (inner) checkBlock([[lineNo, inner]]);
      }
      continue;
    }
    if (stripped.startsWith("#") || isListLine) {
      checkBlock(buf);
      buf = [[lineNo, raw]];
    } else {
      buf = buf.length ? [...buf, [lineNo, raw.trim()]] : [[lineNo, raw]];
    }
  }
  checkBlock(buf);
  return out;
}

function checkPlainTextMarkdown(filePath, lines, bodyStart) {
  const out = [];
  for (let i = bodyStart; i < lines.length; i++) {
    const lineNo = i + 1;
    const raw = lines[i].replace(ANTISLOP_COMMENT_RX, "");
    if (CHUNK_SEP_RX.test(raw)) continue;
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

function checkMaxChars(filePath, lines, bodyStart, maxChars) {
  const parts = [];
  let cur = [];
  let curStart = bodyStart + 1;
  for (let i = bodyStart; i < lines.length; i++) {
    if (CHUNK_SEP_RX.test(lines[i])) {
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

function buildParaMap(lines, isCodeOrData, bodyStart = 0) {
  if (isCodeOrData) return new Map();
  const paraMap = new Map();
  let paraId = 0;
  let inPara = false;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const lineNo = i + 1;
    if (lineNo <= bodyStart) {
      paraId++;
      paraMap.set(lineNo, paraId);
      inPara = false;
      continue;
    }
    const stripped = raw.trim();
    if (!stripped) {
      inPara = false;
      continue;
    }
    const isBreak =
      stripped.startsWith("#") ||
      stripped.startsWith("---") ||
      stripped.startsWith(":::") ||
      stripped.startsWith("|") ||
      stripped.startsWith("<") ||
      stripped.startsWith(">") ||
      stripped.startsWith("$$") ||
      LIST_ITEM_RX.test(raw);
    if (isBreak) {
      paraId++;
      paraMap.set(lineNo, paraId);
      inPara = false;
    } else {
      if (!inPara) {
        paraId++;
        inPara = true;
      }
      paraMap.set(lineNo, paraId);
    }
  }
  return paraMap;
}

function checkArtifacts(filePath, proseEntries, isCodeOrData, ext, ignoredPhrases = [], ignoreMap = new Map()) {
  const out = [];
  const checkEntities = !isCodeOrData && [".md", ".markdown", ".txt"].includes(ext);

  for (const [lineNo, raw] of proseEntries) {
    const noCode = raw.replace(ANTISLOP_COMMENT_RX, " ").replace(INLINE_CODE_RX, " ");
    const maskedRaw = maskIgnoredPhrases(noCode, ignoredPhrases);

    const mHid = maskedRaw.match(HIDDEN_ARTIFACT_RX);
    if (!isLineSuppressed(ignoreMap, lineNo, "artifact-hidden-char") && mHid) {
      const hex = mHid[0].codePointAt(0).toString(16).toUpperCase().padStart(4, "0");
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
      let mixedSrc = maskIgnoredPhrases(stripNonProseSpans(raw), ignoredPhrases);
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

function checkCapsBand(filePath, proseEntries, isCodeOrData, ignoredPhrases = [], ignoreMap = new Map()) {
  const out = [];
  for (const [lineNo, raw] of proseEntries) {
    if (!isCodeOrData && (raw.trimStart().startsWith("#") || raw.trimStart().startsWith("|"))) continue;
    if (isLineSuppressed(ignoreMap, lineNo, "typo-caps-band")) continue;
    const clean = maskIgnoredPhrases(stripNonProseSpans(raw), ignoredPhrases);
    CAPS_RUN_RX.lastIndex = 0;
    for (const m of clean.matchAll(CAPS_RUN_RX)) {
      const tokens = m[1].match(CAPS_WORD_RX) || [];
      if (tokens.length >= 3 && tokens.filter((t) => t.length >= 4).length >= 2) {
        out.push({
          path: filePath,
          line: lineNo,
          level: "WARN",
          rule_id: "typo-caps-band",
          message: `полоса верхнего регистра (3+ слова подряд): «${m[1].slice(0, 55)}»`,
          match: m[1],
          why: "Короткий акцент из 1–2 слов («СРОЧНО») помогает сканировать текст, но сплошной капс выглядит как крик.",
          replace_with: "Переведите строку в обычный регистр, оставив заглавными максимум 1–2 ключевых слова.",
        });
      }
    }
  }
  return out;
}

function checkNostCluster(filePath, proseEntries, profile, paraMap, ignoredPhrases = [], ignoreMap = new Map()) {
  if (profile === "docs") return [];
  const perPara = new Map();
  const seenWords = new Map();

  for (const [lineNo, raw] of proseEntries) {
    if (isLineSuppressed(ignoreMap, lineNo, "slop-nost-cluster")) continue;
    const pid = paraMap.get(lineNo) ?? lineNo;
    const clean = maskIgnoredPhrases(stripNonProseSpans(raw), ignoredPhrases);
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

function collectProseParagraphs(bodyEntries, { stopAtCommentSep = false, skipQuotesAndLists = false } = {}) {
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
    if (stopAtCommentSep && COMMENT_SEP_RX.test(raw)) break;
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

function checkFinalQuestionChain(filePath, bodyEntries, profile, ignoredPhrases = [], ignoreMap = new Map()) {
  if (profile === "docs") return [];
  const paragraphs = collectProseParagraphs(bodyEntries, { stopAtCommentSep: true, skipQuotesAndLists: true });
  if (!paragraphs.length) return [];
  const [lineNos, rawLines] = paragraphs[paragraphs.length - 1];
  if (lineNos.some((ln) => isLineSuppressed(ignoreMap, ln, "slop-final-question-chain"))) return [];
  const body = rawLines
    .map((line) => maskIgnoredPhrases(stripNonProseSpans(line), ignoredPhrases).replace(QUOTED_SPAN_RX, " "))
    .join(" ")
    .trim();
  if (/^(?:faq|интервью|опрос|вопросы\s+и\s+ответы)\b/i.test(body)) return [];
  const qCount = (body.match(/\?/g) || []).length;
  if (qCount < 2) return [];
  return [
    {
      path: filePath,
      line: lineNos[0],
      level: "WARN",
      rule_id: "slop-final-question-chain",
      message: `финальный абзац содержит ${qCount} вопросов подряд`,
      match: body.slice(0, 55),
      why: "Цепочка дежурных вопросов в конце («А вы? Что думаете?») выглядит как искусственный призыв к активности.",
      replace_with: "Оставьте один конкретный вопрос к опыту читателя или закончите утверждением.",
    },
  ];
}

function hasFragmentPredicate(words) {
  return words.some((w) => FRAG_PREDICATIVES.has(w) || FRAG_SPECIAL_VERBS.has(w) || FRAG_VERB_ENDING_RX.test(w));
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
      if (run.length >= 3 || (run.length === 2 && run.some(([, ws]) => ws.some((w) => FRAG_ABSTRACT_TERMS.has(w))))) {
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
        !hasFragmentPredicate(words);
      if (isCand) run.push([sent, words]);
      else flushFragRun();
    }
    flushFragRun();
  }
  return out;
}

export function checkText(text, opts) {
  const profile = opts.profile || "article";
  if (!(profile in PROFILES)) {
    throw new ConfigError(`Неизвестный профиль ${JSON.stringify(profile)}: выберите ${Object.keys(PROFILES).join(", ")}.`);
  }
  const cfg = PROFILES[profile];
  const effYo = opts.yoMode || cfg.yo;
  const effSemi = opts.semicolonMode || cfg.semicolon;
  const effLists = opts.listsMode || cfg.lists;
  const effStars = opts.checkMdStars ?? cfg.stars;
  const effPlain = opts.checkPlainMd ?? cfg.plainText;
  const effIgnoreQuotes = Boolean(opts.ignoreQuotes ?? false);
  const ignoredIds = new Set(opts.ignoreRules || []);
  const overrides = { ...(opts.severityOverrides || {}) };
  for (const [rid, lvl] of Object.entries(overrides)) {
    if (lvl === "OFF") ignoredIds.add(rid);
  }
  const ignoredPhrases = [...(opts.ignoreWords || [])].map((w) => w.toLowerCase()).filter(Boolean);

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
    for (const w of fmLists.ignore_words || []) {
      const low = w.toLowerCase().trim();
      if (low) ignoredPhrases.push(low);
    }
    proseEntries = iterProseLines(lines, bodyStart, fmLines, ext === ".mdx", effIgnoreQuotes);
  }

  let findings = [];
  if (!isCodeOrData) {
    if (opts.maxChars != null) findings.push(...checkMaxChars(filePath, lines, bodyStart, opts.maxChars));
    if (effPlain) findings.push(...checkPlainTextMarkdown(filePath, lines, bodyStart));
    if (effStars) findings.push(...checkStars(filePath, lines, bodyStart, ext === ".mdx", effIgnoreQuotes));
    if (effLists !== "ignore") findings.push(...checkLists(filePath, lines, bodyStart, effLists, effIgnoreQuotes));
  }
  findings.push(...checkYo(filePath, proseEntries, effYo, ignoredPhrases, ignoreMap));
  findings.push(...checkSemicolon(filePath, proseEntries, effSemi, ignoredPhrases));
  findings.push(...checkArtifacts(filePath, proseEntries, isCodeOrData, ext, ignoredPhrases, ignoreMap));

  const paraMap = buildParaMap(lines, isCodeOrData, bodyStart);

  if (!skipSlop) {
    if (!isCodeOrData) {
      const bodyEntries = proseEntries.filter(([ln]) => ln > bodyStart);
      findings.push(...checkBoldList(filePath, bodyEntries, profile, ignoredPhrases, ignoreMap));
      findings.push(...checkFinalQuestionChain(filePath, bodyEntries, profile, ignoredPhrases, ignoreMap));
      findings.push(...checkNominalFragments(filePath, bodyEntries, profile, ignoredPhrases, ignoreMap));
    }
    findings.push(...checkCapsBand(filePath, proseEntries, isCodeOrData, ignoredPhrases, ignoreMap));
    findings.push(...checkNostCluster(filePath, proseEntries, profile, paraMap, ignoredPhrases, ignoreMap));
    const activeRules = (opts.rules || []).filter((r) => r.profiles.includes(profile) && !ignoredIds.has(r.id));
    for (const [lineNo, raw] of proseEntries) {
      if (profile === "social" && CHUNK_SEP_RX.test(raw)) continue;
      const clean = stripNonProseSpans(raw);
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

function collectTargets(rawPaths) {
  const targets = [];
  const walk = (rootDir, dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      const relParts = path.relative(rootDir, full).split(path.sep);
      if (relParts.some((part) => SKIP_DIRS.has(part))) continue;
      if (entry.isDirectory()) walk(rootDir, full);
      else if (entry.isFile() && SUPPORTED_EXTS.has(path.extname(entry.name).toLowerCase())) targets.push(full);
    }
  };
  for (const p of rawPaths) {
    if (fs.existsSync(p) && fs.statSync(p).isDirectory()) walk(p, p);
    else targets.push(p);
  }
  return targets;
}

function collectGitStagedTargets() {
  const topRes = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (topRes.error || topRes.status !== 0 || !topRes.stdout.trim()) {
    throw new ConfigError("Команда --git-staged должна запускаться внутри Git-репозитория.");
  }
  const repoRoot = topRes.stdout.trim();
  const res = spawnSync("git", ["-C", repoRoot, "diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"], { encoding: null });
  if (res.error || res.status !== 0) {
    throw new ConfigError("Команда --git-staged должна запускаться внутри Git-репозитория.");
  }
  const rawItems = (res.stdout || Buffer.alloc(0)).toString("utf8").split("\0").filter(Boolean);
  const cwd = process.cwd();
  const targets = [];
  for (const item of rawItems) {
    const parts = item.split(/[\\/]/);
    if (parts.some((part) => SKIP_DIRS.has(part))) continue;
    const full = path.join(repoRoot, item);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
    if (!SUPPORTED_EXTS.has(path.extname(item).toLowerCase())) continue;
    const rel = path.relative(cwd, full);
    targets.push(rel || path.basename(full));
  }
  return targets;
}

function requireStrList(cfgData, key) {
  const val = cfgData[key];
  if (val === undefined || val === null) return [];
  if (!Array.isArray(val)) {
    throw new ConfigError(`Поле ${key} в .antislop.json должно быть массивом.`);
  }
  return val.map((x) => String(x));
}

function collectCsvArg(items) {
  const out = new Set();
  for (const raw of items || []) {
    for (const part of String(raw).split(",")) {
      const t = part.trim();
      if (t) out.add(t);
    }
  }
  return out;
}

function parseConfigSettings(cfgData, args, cliIgnoreRules, cliErrorRules, cliWarnRules, cliPacks) {
  const profile = args.profile || String(cfgData.profile || "article");
  if (!(profile in PROFILES)) {
    throw new ConfigError(`Неизвестный профиль ${JSON.stringify(profile)} в конфиге: выберите ${Object.keys(PROFILES).join(", ")}.`);
  }
  const yoMode = args.yo || cfgData.yo;
  if (yoMode !== undefined && !["ignore", "mixed", "forbid"].includes(yoMode)) {
    throw new ConfigError(`Некорректное значение yo=${JSON.stringify(yoMode)}: выберите ignore, mixed или forbid.`);
  }
  const semiMode = args.semicolon || cfgData.semicolon;
  if (semiMode !== undefined && !["ignore", "warn", "error"].includes(semiMode)) {
    throw new ConfigError(`Некорректное значение semicolon=${JSON.stringify(semiMode)}: выберите ignore, warn или error.`);
  }
  const listsMode = args.lists || cfgData.lists;
  if (listsMode !== undefined && !["ignore", "sentences", "strict"].includes(listsMode)) {
    throw new ConfigError(`Некорректное значение lists=${JSON.stringify(listsMode)}: выберите ignore, sentences или strict.`);
  }

  let maxChars = args.maxChars;
  if (maxChars === undefined && cfgData.max_chars !== undefined && cfgData.max_chars !== null) {
    if (typeof cfgData.max_chars !== "number" || !Number.isInteger(cfgData.max_chars) || cfgData.max_chars < 0) {
      throw new ConfigError(`Некорректное значение max_chars=${JSON.stringify(cfgData.max_chars)}: ожидается целое число >= 0.`);
    }
    maxChars = cfgData.max_chars;
  }

  let effPacks = null;
  if (cliPacks !== null) effPacks = new Set(cliPacks);
  else if (cfgData.packs !== undefined && cfgData.packs !== null) {
    if (!Array.isArray(cfgData.packs)) {
      throw new ConfigError("Поле packs в .antislop.json должно быть массивом.");
    }
    effPacks = new Set(cfgData.packs.map((x) => String(x).trim()).filter(Boolean));
  }

  const ignoreRules = new Set(requireStrList(cfgData, "ignore_rules"));
  for (const r of cliIgnoreRules) ignoreRules.add(r);

  const overrides = {};
  if (cfgData.rules_severity !== undefined) {
    if (!cfgData.rules_severity || typeof cfgData.rules_severity !== "object" || Array.isArray(cfgData.rules_severity)) {
      throw new ConfigError("Поле rules_severity в .antislop.json должно быть объектом.");
    }
    for (const [rid, lvl] of Object.entries(cfgData.rules_severity)) {
      overrides[rid] = normalizeSeverity(lvl, `rules_severity[${rid}]`, true);
    }
  }
  for (const rid of requireStrList(cfgData, "error_rules")) overrides[rid] = "ERROR";
  for (const rid of requireStrList(cfgData, "warn_rules")) overrides[rid] = "WARN";
  for (const rid of cliErrorRules) overrides[rid] = "ERROR";
  for (const rid of cliWarnRules) overrides[rid] = "WARN";

  const cliCluster = args.clusterThreshold !== undefined ? args.clusterThreshold : (args.clusterStrict ? 3 : undefined);
  const rawCluster = cliCluster !== undefined ? cliCluster : cfgData.cluster_threshold;
  let clusterThreshold = null;
  if (rawCluster !== undefined && rawCluster !== null) {
    if (typeof rawCluster !== "number" || !Number.isInteger(rawCluster) || rawCluster < 2) {
      throw new ConfigError(`Некорректное значение cluster_threshold=${JSON.stringify(rawCluster)}: ожидается целое число >= 2.`);
    }
    clusterThreshold = rawCluster;
  }

  return {
    profile,
    packs: effPacks,
    yoMode,
    semiMode,
    listsMode,
    starsMode: args.stars ?? cfgData.stars,
    plainMode: args.plainText ?? cfgData.plain_text,
    maxChars,
    ignoreQuotes: args.ignoreQuotes ?? cfgData.ignore_quotes,
    ignoreRules,
    ignoreWords: [...requireStrList(cfgData, "ignore_words"), ...args.ignoreWord],
    ignorePaths: requireStrList(cfgData, "ignore_paths"),
    severityOverrides: overrides,
    clusterThreshold,
  };
}

function parseCli(argv) {
  const args = {
    paths: [],
    packs: [],
    ignoreRule: [],
    ignoreWord: [],
    errorRule: [],
    warnRule: [],
    format: "text",
    rulesDir: DEFAULT_RULES_DIR,
  };
  let afterDoubleDash = false;
  for (let i = 0; i < argv.length; i++) {
    const rawArg = argv[i];
    if (afterDoubleDash) {
      args.paths.push(rawArg);
      continue;
    }
    if (rawArg === "--") {
      afterDoubleDash = true;
      continue;
    }
    let a = rawArg;
    let inlineVal = null;
    if (rawArg.startsWith("--") && rawArg.includes("=")) {
      const eqIdx = rawArg.indexOf("=");
      a = rawArg.slice(0, eqIdx);
      inlineVal = rawArg.slice(eqIdx + 1);
    }
    const takeVal = (flag) => {
      if (inlineVal !== null) return inlineVal;
      if (i + 1 >= argv.length) throw new ConfigError(`Для флага ${flag} не указано значение.`);
      i++;
      return argv[i];
    };
    const noInline = (flag) => {
      if (inlineVal !== null) throw new ConfigError(`Флаг ${flag} не принимает значение.`);
    };

    if (a === "--config") args.config = takeVal(a);
    else if (a === "--profile") args.profile = takeVal(a);
    else if (a === "--rules-dir") args.rulesDir = path.resolve(takeVal(a));
    else if (a === "--categories") args.categories = takeVal(a);
    else if (a === "--packs") args.packs.push(takeVal(a));
    else if (a === "--ignore-rule") args.ignoreRule.push(takeVal(a));
    else if (a === "--ignore-word") args.ignoreWord.push(takeVal(a));
    else if (a === "--error-rule") args.errorRule.push(takeVal(a));
    else if (a === "--warn-rule") args.warnRule.push(takeVal(a));
    else if (a === "--ignore-quotes") { noInline(a); args.ignoreQuotes = true; }
    else if (a === "--no-ignore-quotes") { noInline(a); args.ignoreQuotes = false; }
    else if (a === "--yo") args.yo = takeVal(a);
    else if (a === "--semicolon") args.semicolon = takeVal(a);
    else if (a === "--lists") args.lists = takeVal(a);
    else if (a === "--stars") { noInline(a); args.stars = true; }
    else if (a === "--no-stars") { noInline(a); args.stars = false; }
    else if (a === "--plain-text") { noInline(a); args.plainText = true; }
    else if (a === "--no-plain-text") { noInline(a); args.plainText = false; }
    else if (a === "--max-chars") {
      const rawMax = takeVal(a);
      const parsed = Number(rawMax);
      if (rawMax.trim() === "" || !Number.isInteger(parsed) || parsed < 0) {
        throw new ConfigError(`Некорректное значение --max-chars=${JSON.stringify(rawMax)}: ожидается целое число.`);
      }
      args.maxChars = parsed;
    }
    else if (a === "--cluster-threshold") {
      const rawCl = takeVal(a);
      const parsed = Number(rawCl);
      if (rawCl.trim() === "" || !Number.isInteger(parsed) || parsed < 2) {
        throw new ConfigError(`Некорректное значение --cluster-threshold=${JSON.stringify(rawCl)}: ожидается целое число >= 2.`);
      }
      args.clusterThreshold = parsed;
    }
    else if (a === "--cluster-strict") { noInline(a); args.clusterStrict = true; }
    else if (a === "--strict") { noInline(a); args.strict = true; }
    else if (a === "--explain") { noInline(a); args.explain = true; }
    else if (a === "--format") {
      const fmt = takeVal(a);
      if (fmt !== "text" && fmt !== "json") {
        throw new ConfigError(`Некорректный формат --format=${JSON.stringify(fmt)}: выберите text или json.`);
      }
      args.format = fmt;
    }
    else if (a === "--list-rules") { noInline(a); args.listRules = true; }
    else if (a === "--git-staged") { noInline(a); args.gitStaged = true; }
    else if (a === "-h" || a === "--help") { noInline(a); args.help = true; }
    else if (a.startsWith("-") && a !== "-") throw new ConfigError(`Неизвестный флаг: ${rawArg}.`);
    else args.paths.push(rawArg);
  }
  return args;
}

function printHelp() {
  console.log([
    "Использование: anti-slop-ru [опции] <файл|папка|->",
    "",
    "Опции:",
    "  --profile <article|landing|social|docs|strict>  Профиль проверки (по умолчанию: article)",
    "  --config <путь>                                 Явный путь к .antislop.json",
    "  --packs <ai-tech|all>                           Дополнительные наборы правил",
    "  --categories <список>                           Фильтр категорий (например: neuroslop,calques,custom)",
    "  --ignore-rule <id>                              Исключить правило (можно несколько раз)",
    "  --ignore-word <фраза>                           Исключить слово или фразу",
    "  --error-rule <id> / --warn-rule <id>            Переопределить уровень правила",
    "  --ignore-quotes / --no-ignore-quotes            Пропускать цитаты Markdown (> ...) и <blockquote>",
    "  --yo <ignore|mixed|forbid>                      Политика по букве «ё»",
    "  --semicolon <ignore|warn|error>                 Политика по точке с запятой «;»",
    "  --lists <ignore|sentences|strict>               Проверка списков",
    "  --stars / --no-stars                            Проверка парности * и **",
    "  --plain-text / --no-plain-text                  Запрет сырого Markdown (для соцсетей)",
    "  --max-chars <N>                                 Лимит символов на блок между ---",
    "  --cluster-threshold <N>                         Повышать WARN до ERROR при >= N замечаний в абзаце",
    "  --cluster-strict                                Сокращение для --cluster-threshold 3",
    "  --strict                                        Возвращать код 1 даже на WARN",
    "  --explain                                       Показывать причину и замену",
    "  --format <text|json>                            Формат вывода",
    "  --list-rules                                    Показать активные правила (включая custom_rules)",
    "  --git-staged                                    Проверить только staged-файлы из git diff --cached",
  ].join("\n"));
}

export function main(argv = process.argv.slice(2)) {
  try {
    const args = parseCli(argv);
    if (args.help) {
      printHelp();
      return 0;
    }

    const cats = args.categories ? collectCsvArg([args.categories]) : null;
    const cliPacks = args.packs.length ? collectCsvArg(args.packs) : null;
    const cliIgnoreRules = collectCsvArg(args.ignoreRule);
    const cliErrorRules = collectCsvArg(args.errorRule);
    const cliWarnRules = collectCsvArg(args.warnRule);

    const configCache = new Map();
    const rulesCache = new Map();

    const getConfig = (startDir) => {
      if (args.config) return findConfig(startDir, args.config);
      const key = path.resolve(startDir);
      if (!configCache.has(key)) configCache.set(key, findConfig(key, null));
      return configCache.get(key);
    };

    const getRules = (cfgData, effPacks) => {
      const packKey = [...(effPacks || [])].sort().join(",");
      if (!rulesCache.has(packKey)) rulesCache.set(packKey, loadRules(args.rulesDir, cats, effPacks));
      const rules = [...rulesCache.get(packKey)];
      if (Array.isArray(cfgData.custom_rules) && cfgData.custom_rules.length) {
        let custom = compileRuleItems(cfgData.custom_rules, "custom", "project");
        if (cats) custom = custom.filter((r) => cats.has(r.category));
        rules.push(...custom);
      }
      return rules;
    };

    if (args.listRules) {
      let listStart = process.cwd();
      if (args.paths.length && args.paths[0] !== "-") {
        const p0 = args.paths[0];
        listStart = fs.existsSync(p0) && fs.statSync(p0).isDirectory() ? path.resolve(p0) : path.dirname(path.resolve(p0));
      }
      const [cfgData, cfgRoot] = getConfig(listStart);
      const settings = parseConfigSettings(cfgData, args, cliIgnoreRules, cliErrorRules, cliWarnRules, cliPacks);
      const rules = getRules(cfgData, settings.packs);
      const listed = [];
      for (const r of rules) {
        if (settings.ignoreRules.has(r.id) || settings.severityOverrides[r.id] === "OFF") continue;
        const ov = settings.severityOverrides[r.id];
        listed.push(ov === "ERROR" || ov === "WARN" ? { ...r, severity: ov } : r);
      }

      if (args.format === "json") {
        console.log(JSON.stringify(listed.map(({ regex: _r, ...rest }) => rest), null, 2));
      } else {
        if (cfgRoot) console.log(`Конфиг: ${path.join(cfgRoot, ".antislop.json")}`);
        for (const r of listed) console.log(`[${r.category}] ${r.id} (${r.severity}, pack=${r.pack}, profiles=${r.profiles.join(",")}): ${r.label}`);
        const activePacks = settings.packs || new Set();
        const availableOpt = discoverPacks(args.rulesDir)
          .filter((p) => !p.default && !activePacks.has(p.pack) && !activePacks.has("all"))
          .map((p) => p.pack);
        if (availableOpt.length) console.log(`Дополнительные наборы (--packs): ${availableOpt.join(", ")}`);
      }
      return 0;
    }

    if (!args.paths.length && !args.gitStaged) {
      printHelp();
      return 2;
    }

    const allFindings = [];
    const usedProfiles = [];
    let hasBlockingWarn = false;

    if (args.paths.length === 1 && args.paths[0] === "-") {
      const [cfgData] = getConfig(process.cwd());
      const settings = parseConfigSettings(cfgData, args, cliIgnoreRules, cliErrorRules, cliWarnRules, cliPacks);
      usedProfiles.push(settings.profile);
      const rules = getRules(cfgData, settings.packs);
      const content = fs.readFileSync(0, "utf8");
      const fileFindings = checkText(content, {
        path: "<stdin>",
        rules,
        profile: settings.profile,
        yoMode: settings.yoMode,
        semicolonMode: settings.semiMode,
        listsMode: settings.listsMode,
        checkMdStars: settings.starsMode,
        checkPlainMd: settings.plainMode,
        maxChars: settings.maxChars,
        ignoreRules: settings.ignoreRules,
        ignoreWords: settings.ignoreWords,
        ignoreQuotes: settings.ignoreQuotes,
        severityOverrides: settings.severityOverrides,
        clusterThreshold: settings.clusterThreshold,
      });
      allFindings.push(...fileFindings);
      if ((args.strict || PROFILES[settings.profile].strictExit) && fileFindings.some((f) => f.level === "WARN")) {
        hasBlockingWarn = true;
      }
    } else {
      const targets = args.gitStaged ? collectGitStagedTargets() : collectTargets(args.paths);
      if (!targets.length) {
        if (args.gitStaged) {
          if (args.format === "json") {
            console.log(JSON.stringify({ profile: args.profile || "staged", errors: 0, warnings: 0, findings: [] }, null, 2));
          } else {
            console.log("anti-slop-ru (staged): 0 ERROR, 0 WARN");
          }
          return 0;
        }
        console.error("Файлы для проверки не найдены.");
        return 2;
      }
      for (const target of targets) {
        if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
          console.error(`Файл не найден: ${target}`);
          return 2;
        }
        const [cfgData, cfgRoot] = getConfig(path.dirname(path.resolve(target)));
        const settings = parseConfigSettings(cfgData, args, cliIgnoreRules, cliErrorRules, cliWarnRules, cliPacks);
        if (isIgnoredPath(target, cfgRoot, settings.ignorePaths)) continue;
        usedProfiles.push(settings.profile);
        const rules = getRules(cfgData, settings.packs);
        const content = fs.readFileSync(target, "utf8");
        const fileFindings = checkText(content, {
          path: target,
          rules,
          profile: settings.profile,
          yoMode: settings.yoMode,
          semicolonMode: settings.semiMode,
          listsMode: settings.listsMode,
          checkMdStars: settings.starsMode,
          checkPlainMd: settings.plainMode,
          maxChars: settings.maxChars,
          ignoreRules: settings.ignoreRules,
          ignoreWords: settings.ignoreWords,
          ignoreQuotes: settings.ignoreQuotes,
          severityOverrides: settings.severityOverrides,
          clusterThreshold: settings.clusterThreshold,
        });
        allFindings.push(...fileFindings);
        if ((args.strict || PROFILES[settings.profile].strictExit) && fileFindings.some((f) => f.level === "WARN")) {
          hasBlockingWarn = true;
        }
      }
    }

    const errors = allFindings.filter((f) => f.level === "ERROR").length;
    const warns = allFindings.filter((f) => f.level === "WARN").length;
    const uniqueProfiles = new Set(usedProfiles);
    const summaryProfile = args.profile || (uniqueProfiles.size === 1 ? usedProfiles[0] : (uniqueProfiles.size > 1 ? "mixed" : "article"));

    if (args.format === "json") {
      console.log(JSON.stringify({ profile: summaryProfile, errors, warnings: warns, findings: allFindings }, null, 2));
    } else {
      for (const f of allFindings) {
        console.log(`${f.level} ${f.path}:${f.line}: [${f.rule_id}] ${f.message}`);
        if (args.explain) {
          if (f.why) console.log(`  Почему: ${f.why}`);
          if (f.replace_with) console.log(`  Замена: ${f.replace_with}`);
        }
      }
      console.log(`anti-slop-ru (${summaryProfile}): ${errors} ERROR, ${warns} WARN`);
    }

    return errors || hasBlockingWarn ? 1 : 0;
  } catch (err) {
    if (
      err instanceof ConfigError ||
      (err && (err.code === "ENOENT" || err.code === "ENOTDIR" || (err.message && err.message.startsWith("Конфиг не найден"))))
    ) {
      console.error(`Ошибка: ${err.message}`);
      return 2;
    }
    throw err;
  }
}

if (process.argv[1]) {
  try {
    if (fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
      process.exitCode = main();
    }
  } catch {
    if (path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
      process.exitCode = main();
    }
  }
}
