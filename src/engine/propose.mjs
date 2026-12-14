// @ts-check
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { CODE_EXTS, ConfigError, SKIP_DIRS, SUPPORTED_EXTS, findConfig, isIgnoredPath } from "../config/schema.mjs";
import { extractCodeStrings } from "../extractors/code.mjs";
import { extractJsonStrings, extractYamlStrings } from "../extractors/data.mjs";
import { parseFrontmatterWithLists } from "../extractors/frontmatter.mjs";
import { iterProseLines, stripNonProseSpans } from "../extractors/markdown.mjs";
import { checkText } from "./checkers.mjs";
import { DEFAULT_RULES_DIR, compileRuleItems, loadRules, pyRegexToJs, validateRegexSafety } from "./regex.mjs";

const CYR_STOP = new Set(["и", "в", "во", "на", "но", "а", "с", "со", "к", "по", "о", "об", "от", "до", "из", "у", "за", "для", "что", "как", "это", "не"]);
const INVARIABLE_WORDS = new Set([
  "почти", "вместо", "после", "между", "очень", "вокруг", "внутри", "снаружи", "среди",
  "напротив", "вопреки", "согласно", "касательно", "относительно", "благодаря",
  "словно", "будто", "якобы", "именно", "просто", "более", "менее", "далее",
  "затем", "потом", "всегда", "никогда", "иногда", "часто", "редко", "быстро",
  "медленно", "тихо", "громко", "прямо", "точно", "явно", "ровно", "чисто",
  "строго", "полностью", "сразу", "вместе", "назад", "вперед", "вперёд",
]);
const ENDINGS = [
  "аться", "яться", "иться", "ться", "ать", "ять", "ить", "еть",
  "ого", "его", "ому", "ему", "ыми", "ими", "ами", "ями",
  "ою", "ею", "ую", "юю", "ая", "яя", "ое", "ее", "ые", "ие",
  "ой", "ей", "ёй", "ый", "ий", "ом", "ем", "ём", "ых", "их", "ах", "ях", "ов", "ев", "ёв",
  "ет", "ёт", "ут", "ют", "ит", "ят", "ся", "сь",
  "а", "я", "о", "е", "ё", "у", "ю", "ы", "и",
];
const REGEX_META_CHARS = new Set("\\.^$*+?()[]{}|");
const TRANSLIT = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh",
  з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o",
  п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts",
  ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
};
const CATEGORY_FILES = {
  neuroslop: "neuroslop.json",
  calques: "calques.json",
  bureaucracy: "bureaucracy.json",
  infostyle: "infostyle.json",
  marketing: "marketing.json",
  taste: "taste.json",
  grammar: "grammar.json",
  artifacts: "artifacts.json",
  "ai-tech": "ai_tech.json",
};

export function slugify(text, prefix) {
  let out = "";
  for (const ch of text.toLowerCase()) {
    if (ch in TRANSLIT) out += TRANSLIT[ch];
    else if (/^[a-z0-9]$/.test(ch)) out += ch;
    else out += "-";
  }
  const slug = out.replace(/-{2,}/g, "-").replace(/^-|-$/g, "").split("-").slice(0, 4).join("-").slice(0, 40).replace(/^-|-$/g, "") || "rule";
  return `${prefix}-${slug}`;
}

const GUESS_WB_L = "(?<![А-Яа-яЁёA-Za-z0-9_])";
const GUESS_WB_R = "(?![А-Яа-яЁёA-Za-z0-9_])";
const GUESS_W = "[А-Яа-яЁёA-Za-z0-9_]*";
const GUESS_CALQUE_RX = new RegExp(`${GUESS_WB_L}(?:тих${GUESS_W}|молча|затрагив${GUESS_W}|прозрачн${GUESS_W}|управля${GUESS_W}|на\\s+${GUESS_W}\\s+основе)${GUESS_WB_R}`, "i");
const GUESS_MARKETING_RX = new RegExp(`${GUESS_WB_L}(?:под\\s+ключ|полн${GUESS_W}\\s+цикл|кратчайш${GUESS_W}|партн[её]р)${GUESS_WB_R}`, "i");
const GUESS_INFOSTYLE_RX = new RegExp(`${GUESS_WB_L}(?:осуществл${GUESS_W}|явля${GUESS_W}|в\\s+рамках|функционал)${GUESS_WB_R}`, "i");

export function guessCategory(phrase) {
  const low = phrase.toLowerCase();
  if (/[a-z]{3,}/.test(low) || GUESS_CALQUE_RX.test(low)) return "calques";
  if (GUESS_MARKETING_RX.test(low)) return "marketing";
  if (GUESS_INFOSTYLE_RX.test(low)) return "infostyle";
  return "neuroslop";
}

function catPrefix(category, scope) {
  if (scope === "project") return "custom";
  return {
    neuroslop: "slop",
    calques: "calque",
    infostyle: "bur",
    marketing: "mkt",
    taste: "taste",
    grammar: "gram",
    artifacts: "artifact",
    "ai-tech": "tech",
  }[category] || "custom";
}

function tokenizeWords(text) {
  return text.match(/[A-Za-zА-Яа-яЁё0-9]+(?:[/-][A-Za-zА-Яа-яЁё0-9]+)*/g) || [];
}

/**
 * Извлекает пары «было/стало» из unified diff.
 * @param {string} diffText
 * @returns {Array<[string, string]>}
 */
export function extractPairsFromDiff(diffText) {
  /** @type {Array<[string, string]>} */
  const pairs = [];
  let removed = [];
  let added = [];

  const flush = () => {
    if (removed.length && added.length) {
      const len = Math.min(removed.length, added.length);
      for (let i = 0; i < len; i++) {
        if (removed[i].trim() !== added[i].trim()) pairs.push([removed[i].trim(), added[i].trim()]);
      }
    }
    removed = [];
    added = [];
  };

  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith("---") || line.startsWith("+++") || line.startsWith("@@") || line.startsWith("diff ") || line.startsWith("index ")) {
      flush();
      continue;
    }
    if (line.startsWith("-")) {
      const txt = line.slice(1).replace(/^\s*(?:[-*+]|\d+\.)\s+/, "").trim();
      if (txt) removed.push(txt);
    } else if (line.startsWith("+")) {
      const txt = line.slice(1).replace(/^\s*(?:[-*+]|\d+\.)\s+/, "").trim();
      if (txt) added.push(txt);
    } else {
      flush();
    }
  }
  flush();
  return pairs;
}

function tokenDiffOps(aToks, bToks) {
  const n = aToks.length;
  const m = bToks.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (aToks[i] === bToks[j]) dp[i][j] = 1 + dp[i + 1][j + 1];
      else dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const matches = dp[0][0];
  const ratio = (2 * matches) / (n + m);
  const removedSpans = [];
  let i = 0;
  let j = 0;
  let curStart = -1;
  while (i < n && j < m) {
    if (aToks[i] === bToks[j]) {
      if (curStart >= 0) {
        removedSpans.push([curStart, i]);
        curStart = -1;
      }
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      if (curStart < 0) curStart = i;
      i++;
    } else {
      j++;
    }
  }
  if (i < n) removedSpans.push([curStart >= 0 ? curStart : i, n]);
  else if (curStart >= 0) removedSpans.push([curStart, n]);
  return { ratio, removedSpans };
}

/**
 * Выделяет заменённый фрагмент (1–4 слова) из пары предложений.
 * @param {string} bad
 * @param {string} good
 * @returns {[string | null, number]}
 */
export function extractCandidatePhrase(bad, good) {
  const bToks = tokenizeWords(bad);
  const gToks = tokenizeWords(good);
  if (!bToks.length) return [null, 0];
  const { ratio, removedSpans } = tokenDiffOps(
    bToks.map((t) => t.toLowerCase()),
    gToks.map((t) => t.toLowerCase()),
  );
  const candidates = [];
  for (const [i1, i2] of removedSpans) {
    const chunk = bToks.slice(i1, i2);
    const meaningful = chunk.filter((w) => !CYR_STOP.has(w.toLowerCase()));
    if (meaningful.length && chunk.length >= 1 && chunk.length <= 4) {
      candidates.push(chunk.join(" "));
    }
  }
  if (!candidates.length) return [null, ratio];
  candidates.sort((a, b) => {
    const aW = a.split(" ").length;
    const bW = b.split(" ").length;
    const aScore = aW >= 2 && aW <= 3 ? 1 : 0;
    const bScore = bW >= 2 && bW <= 3 ? 1 : 0;
    return bScore - aScore || b.length - a.length;
  });
  return [candidates[0], ratio];
}

function escapeSharedRegex(text) {
  let out = "";
  for (const ch of text) {
    if (ch === "е" || ch === "ё") out += "[её]";
    else if (REGEX_META_CHARS.has(ch)) out += `\\${ch}`;
    else out += ch;
  }
  return out;
}

function tokenToRegex(tok, stem) {
  const low = tok.toLowerCase();
  if (stem && /[а-яё]/.test(low) && low.length >= 5 && !INVARIABLE_WORDS.has(low)) {
    for (const suf of ENDINGS) {
      if (suf.length === 1 && low.length < 6) continue;
      const allowRoot3 = suf === "ый" || suf === "ий" || (suf === "ой" && /^(?:живой|сухой|сырой|худой|тупой|седой)$/.test(low));
      const minRoot = allowRoot3 ? 3 : (suf.length === 1 ? 5 : 4);
      if (low.endsWith(suf) && low.length - suf.length >= minRoot) {
        return `${escapeSharedRegex(low.slice(0, -suf.length))}\\w*`;
      }
    }
    if (/[бвгджзклмнпрстфхцчшщ]$/.test(low)) {
      return `${escapeSharedRegex(low)}\\w*`;
    }
  }
  return escapeSharedRegex(low);
}

/**
 * Генерирует безопасный regex для фразы с поддержкой словоизменения.
 * @param {string} phrase
 * @param {{ stem?: boolean }} opts
 * @returns {string}
 */
export function buildRegex(phrase, { stem = true } = {}) {
  const toks = tokenizeWords(phrase);
  if (!toks.length) return escapeSharedRegex(phrase);
  const parts = [];
  for (const t of toks) {
    if (t.includes("/") || t.includes("-")) {
      const sub = t.split(/([/-])/).filter(Boolean);
      parts.push(sub.map((s) => (s === "/" || s === "-" ? s : tokenToRegex(s, stem))).join(""));
    } else {
      parts.push(tokenToRegex(t, stem));
    }
  }
  const prefix = /^[A-Za-zА-Яа-яЁё0-9_]/.test(toks[0]) ? "\\b" : "";
  const suffix = /[A-Za-zА-Яа-яЁё0-9_]$/.test(toks[toks.length - 1]) ? "\\b" : "";
  return `${prefix}${parts.join("\\s+")}${suffix}`;
}

export function testPatternOnExamples(pattern, badList, goodList) {
  const rx = pyRegexToJs(pattern, "i");
  const badOk = badList.every((b) => new RegExp(rx.source, rx.flags.replace("g", "")).test(b));
  const goodOk = goodList.every((g) => !new RegExp(rx.source, rx.flags.replace("g", "")).test(g));
  return [badOk, goodOk];
}

function collectCorpusFiles(rootPath) {
  const out = [];
  const walk = (baseDir, dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      const relParts = path.relative(baseDir, full).split(path.sep);
      if (relParts.some((p) => SKIP_DIRS.has(p))) continue;
      if (entry.isDirectory()) walk(baseDir, full);
      else if (entry.isFile() && SUPPORTED_EXTS.has(path.extname(entry.name).toLowerCase())) out.push(full);
    }
  };
  if (fs.existsSync(rootPath) && fs.statSync(rootPath).isDirectory()) walk(rootPath, rootPath);
  else if (fs.existsSync(rootPath)) out.push(rootPath);
  return out;
}

export function scanCorpus(pattern, corpusPath, ignorePaths = []) {
  const rx = pyRegexToJs(pattern, "i");
  const singleRx = new RegExp(rx.source, rx.flags.replace("g", ""));
  const hits = [];
  for (const target of collectCorpusFiles(corpusPath)) {
    const base = path.basename(target);
    if (base === ".antislop.json") continue;
    if (isIgnoredPath(target, null, ignorePaths)) continue;
    const rawText = fs.readFileSync(target, "utf8").replace(/^\ufeff/, "");
    const ext = path.extname(target).toLowerCase();
    let entries;
    if (CODE_EXTS.has(ext)) entries = extractCodeStrings(rawText.split(/\r\n|\r|\n/));
    else if (ext === ".json") entries = extractJsonStrings(rawText);
    else if (ext === ".yaml" || ext === ".yml") entries = extractYamlStrings(rawText.split(/\r\n|\r|\n/));
    else {
      const lines = rawText.split(/\r\n|\r|\n/);
      const [, bs, fmLines] = parseFrontmatterWithLists(lines);
      entries = iterProseLines(lines, bs, fmLines, ext === ".mdx", false);
    }
    for (const [lineNo, raw] of entries) {
      const clean = stripNonProseSpans(raw);
      const m = singleRx.exec(clean);
      if (m) {
        hits.push({ path: target, line: lineNo, match: m[0], line_text: clean.trim().slice(0, 100) });
        if (hits.length >= 15) return hits;
      }
    }
  }
  return hits;
}

export function applyRule(ruleObj, { scope, category, rulesDir, configPath }) {
  if (scope === "global") {
    const target = path.join(rulesDir, CATEGORY_FILES[category] || `${category}.json`);
    if (!fs.existsSync(target)) throw new ConfigError(`Файл категории не найден: ${target}`);
    const data = JSON.parse(fs.readFileSync(target, "utf8"));
    const existingIds = new Set((data.rules || []).map((r) => r.id));
    if (existingIds.has(ruleObj.id)) throw new ConfigError(`Правило с id '${ruleObj.id}' уже существует в ${target}`);
    data.rules.push(ruleObj);
    fs.writeFileSync(target, JSON.stringify(data, null, 2) + "\n", "utf8");
    return target;
  }

  const cfg = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, "utf8")) : { profile: "article", yo: "mixed" };
  if (!Array.isArray(cfg.custom_rules)) cfg.custom_rules = [];
  const existingIds = new Set(cfg.custom_rules.filter((r) => r && r.id).map((r) => r.id));
  if (existingIds.has(ruleObj.id)) throw new ConfigError(`Правило с id '${ruleObj.id}' уже существует в ${configPath}`);
  cfg.custom_rules.push(ruleObj);
  fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  return configPath;
}

/**
 * Генерирует и проверяет новое правило из правки человека или git diff.
 * @param {Record<string, any>} opts
 */
export function proposeRule(opts) {
  const badList = [...(opts.bad || [])];
  const goodList = [...(opts.good || [])];

  if (opts.fromGit) {
    const gitPath = path.resolve(opts.fromGit);
    if (fs.existsSync(gitPath) && fs.statSync(gitPath).isDirectory()) {
      const diffRes = spawnSync(
        "git",
        ["diff", "--unified=0", "HEAD", "--", "*.md", "*.markdown", "*.mdx", "*.txt", "*.tsx", "*.jsx"],
        { cwd: gitPath, encoding: "utf8" },
      );
      const rawDiff = diffRes.status === 0 && diffRes.stdout.trim()
        ? diffRes.stdout
        : spawnSync("git", ["diff", "--unified=0", "--", "*.md", "*.markdown", "*.mdx", "*.txt", "*.tsx", "*.jsx"], { cwd: gitPath, encoding: "utf8" }).stdout || "";
      for (const [b, g] of extractPairsFromDiff(rawDiff)) {
        badList.push(b);
        goodList.push(g);
      }
    } else {
      const gitCwd = fs.existsSync(path.dirname(gitPath)) ? path.dirname(gitPath) : process.cwd();
      const gitArg = path.basename(gitPath);
      let diffRes = spawnSync("git", ["diff", "--unified=0", "HEAD", "--", gitArg], { cwd: gitCwd, encoding: "utf8" });
      if (diffRes.status !== 0 || !diffRes.stdout.trim()) {
        diffRes = spawnSync("git", ["diff", "--unified=0", "--", gitArg], { cwd: gitCwd, encoding: "utf8" });
      }
      for (const [b, g] of extractPairsFromDiff(diffRes.stdout || "")) {
        badList.push(b);
        goodList.push(g);
      }
    }
  } else if (opts.diff) {
    const diffTxt = opts.diff === "-" ? fs.readFileSync(0, "utf8") : fs.readFileSync(opts.diff, "utf8");
    for (const [b, g] of extractPairsFromDiff(diffTxt)) {
      badList.push(b);
      goodList.push(g);
    }
  }

  if (!badList.length || !goodList.length) {
    return { exitCode: 2, error: "Нужна хотя бы одна пара --bad/--good либо правка в --from-git / --diff." };
  }

  let phrase = opts.phrase || null;
  let simRatio = 1.0;
  let repGood = goodList[0];
  if (!phrase) {
    for (let i = 0; i < Math.min(badList.length, goodList.length); i++) {
      const [cand, rRatio] = extractCandidatePhrase(badList[i], goodList[i]);
      if (cand) {
        phrase = cand;
        simRatio = rRatio;
        repGood = goodList[i];
        break;
      }
      simRatio = phrase ? Math.max(simRatio, rRatio) : rRatio;
    }
  }

  let cfgStart = process.cwd();
  if (opts.fromGit) {
    const gp = path.resolve(opts.fromGit);
    if (fs.existsSync(path.dirname(gp))) cfgStart = path.dirname(gp);
  }
  const [cfgData, cfgRoot] = /** @type {[Record<string, any>, string | null, string | null]} */ (
    opts.config && !fs.existsSync(opts.config) ? [{}, path.dirname(path.resolve(opts.config)), null] : findConfig(cfgStart, opts.config || null)
  );
  const rulesDir = opts.rulesDir || DEFAULT_RULES_DIR;
  let rules = loadRules(rulesDir, null, new Set(["all"]));
  if (Array.isArray(cfgData.custom_rules) && cfgData.custom_rules.length) {
    rules = [...rules, ...compileRuleItems(cfgData.custom_rules, "custom")];
  }

  const existingHits = [];
  for (const b of badList) {
    for (const f of checkText(b, { rules, profile: "strict" })) {
      if (!["typo-semicolon", "typo-list-capital", "typo-list-period"].includes(f.rule_id)) {
        existingHits.push({ rule_id: f.rule_id, match: f.match });
      }
    }
  }

  if (!phrase && !opts.pattern) {
    return {
      exitCode: opts.apply ? 1 : 0,
      payload: {
        status: "prose_guideline",
        recommendation: "Изменение затрагивает структуру или тон всей фразы (нет короткого повторяемого штампа).",
        suggestion: "Запишите это как правило формулировок в текстовый справочник скилла, а не в регулярку.",
        bad: badList,
        good: goodList,
        existing_hits: existingHits,
      },
    };
  }

  const category = opts.category || guessCategory(phrase || badList[0]);
  const scope = opts.scope || "project";
  const ruleId = opts.id || slugify(phrase || "custom", catPrefix(category, scope));
  const profiles = (opts.profiles || "article,landing,social,docs,strict").split(",").map((p) => p.trim()).filter(Boolean);

  let pattern;
  if (opts.pattern) {
    pattern = opts.pattern;
  } else {
    const stemmed = buildRegex(phrase || "", { stem: true });
    const exact = buildRegex(phrase || "", { stem: false });
    const [sBad, sGood] = testPatternOnExamples(stemmed, badList, goodList);
    pattern = sBad && sGood ? stemmed : exact;
  }

  const redosWarn = validateRegexSafety(pattern);
  if (redosWarn) {
    return { exitCode: 2, error: `Опасный regex: ${redosWarn}` };
  }

  let badOk, goodOk, corpusHits;
  try {
    [badOk, goodOk] = testPatternOnExamples(pattern, badList, goodList);
    corpusHits = opts.corpus ? scanCorpus(pattern, opts.corpus, (cfgData.ignore_paths || []).map(String)) : [];
  } catch (err) {
    return { exitCode: 2, error: `Ошибка в regex: ${err.message}` };
  }

  const alreadyCovered = existingHits.some(
    (h) => phrase && (h.match.toLowerCase().includes(phrase.toLowerCase()) || phrase.toLowerCase().includes(h.match.toLowerCase())),
  );

  const ruleObj = {
    id: ruleId,
    label: phrase || ruleId,
    severity: "WARN",
    profiles,
    pattern,
    flags: ["IGNORECASE"],
    why: opts.why || `Фразу «${phrase}» пользователь заменил на более точную формулировку.`,
    replace_with: opts.replaceWith || `Например: «${repGood}».`,
    examples: { bad: badList, good: goodList },
  };

  const targetCfg = opts.config ? path.resolve(opts.config) : (cfgRoot ? path.join(cfgRoot, ".antislop.json") : path.join(process.cwd(), ".antislop.json"));
  const targetPreview = scope === "global" ? path.join(rulesDir, CATEGORY_FILES[category] || `${category}.json`) : targetCfg;

  let status = "ready";
  if (alreadyCovered) status = "already_covered";
  else if (!(badOk && goodOk)) status = "invalid_examples";
  else if (simRatio < 0.25 && !opts.phrase && !opts.pattern) status = "needs_review";

  let appliedTo = null;
  if (opts.apply) {
    if (status === "invalid_examples" || status === "already_covered") {
      return { exitCode: 1, error: `Не применяю правило (${status}): проверьте примеры или дубликат.` };
    }
    appliedTo = applyRule(ruleObj, { scope, category, rulesDir, configPath: targetCfg });
  }

  return {
    exitCode: badOk && goodOk ? 0 : 1,
    payload: {
      status,
      scope,
      target: appliedTo || targetPreview,
      applied: Boolean(appliedTo),
      validation: { matches_bad: badOk, skips_good: goodOk },
      existing_hits: existingHits,
      corpus_hits: corpusHits,
      rule: ruleObj,
    },
  };
}

/**
 * Автоматически обучается на всех ручных правках из git diff (файла или всего репозитория)
 * и опционально дописывает найденные точечные правила в .antislop.json.
 * @param {{ targetPath?: string, configPath?: string | null, rulesDir?: string, corpus?: string | null, scope?: string, apply?: boolean }} opts
 */
export function teachFromGit(opts = {}) {
  const targetPath = path.resolve(opts.targetPath || process.cwd());
  const isDir = fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory();
  const gitCwd = isDir ? targetPath : (fs.existsSync(path.dirname(targetPath)) ? path.dirname(targetPath) : process.cwd());
  const diffArgs = isDir
    ? ["diff", "--unified=0", "HEAD", "--", "*.md", "*.markdown", "*.mdx", "*.txt", "*.tsx", "*.jsx"]
    : ["diff", "--unified=0", "HEAD", "--", path.basename(targetPath)];

  let res = spawnSync("git", diffArgs, { cwd: gitCwd, encoding: "utf8" });
  if (res.status !== 0 || !(res.stdout || "").trim()) {
    const fallbackArgs = isDir
      ? ["diff", "--unified=0", "--", "*.md", "*.markdown", "*.mdx", "*.txt", "*.tsx", "*.jsx"]
      : ["diff", "--unified=0", "--", path.basename(targetPath)];
    res = spawnSync("git", fallbackArgs, { cwd: gitCwd, encoding: "utf8" });
  }
  const pairs = extractPairsFromDiff(res.stdout || "");
  if (!pairs.length) {
    return {
      analyzed_pairs: 0,
      applied_rules: [],
      draft_rules: [],
      already_covered: [],
      prose_guidelines: [],
      skipped: [],
      config_path: opts.configPath || null,
    };
  }

  const appliedRules = [];
  const draftRules = [];
  const alreadyCovered = [];
  const proseGuidelines = [];
  const skipped = [];
  const seenIds = new Set();
  const seenPhrases = new Set();
  let finalCfgPath = opts.configPath || null;

  for (const [bad, good] of pairs) {
    if (bad.length < 6 || good.length < 4) {
      skipped.push({ bad, good, reason: "слишком короткий фрагмент" });
      continue;
    }
    const proposed = proposeRule({
      bad: [bad],
      good: [good],
      config: opts.configPath || undefined,
      rulesDir: opts.rulesDir || DEFAULT_RULES_DIR,
      corpus: opts.corpus || undefined,
      scope: opts.scope || "project",
      apply: false,
    });
    if (proposed.error || !proposed.payload) {
      skipped.push({ bad, good, reason: proposed.error || "empty payload" });
      continue;
    }
    const p = proposed.payload;
    if (p.status === "prose_guideline") {
      proseGuidelines.push({ bad, good, suggestion: p.suggestion });
      continue;
    }
    if (p.status === "already_covered") {
      alreadyCovered.push({ phrase: p.rule?.label, hits: p.existing_hits });
      continue;
    }
    if (!p.rule || !p.validation?.matches_bad || !p.validation?.skips_good) {
      skipped.push({ bad, good, reason: `статус ${p.status}` });
      continue;
    }
    const key = String(p.rule.label || p.rule.id).toLowerCase();
    if (seenIds.has(p.rule.id) || seenPhrases.has(key)) continue;
    seenIds.add(p.rule.id);
    seenPhrases.add(key);
    if (!finalCfgPath) finalCfgPath = p.target;

    if (opts.apply) {
      try {
        const writtenTo = applyRule(p.rule, {
          scope: opts.scope || "project",
          category: guessCategory(p.rule.label || ""),
          rulesDir: opts.rulesDir || DEFAULT_RULES_DIR,
          configPath: finalCfgPath,
        });
        finalCfgPath = writtenTo;
        appliedRules.push(p.rule);
      } catch (err) {
        skipped.push({ bad, good, reason: err.message });
      }
    } else {
      draftRules.push(p.rule);
    }
  }

  return {
    analyzed_pairs: pairs.length,
    applied_rules: appliedRules,
    draft_rules: draftRules,
    already_covered: alreadyCovered,
    prose_guidelines: proseGuidelines,
    skipped,
    config_path: finalCfgPath,
  };
}
