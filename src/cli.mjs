// @ts-check
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import {
  ConfigError,
  DEFAULT_CLI_PACKS,
  PROFILES,
  SKIP_DIRS,
  SUPPORTED_EXTS,
  findConfig,
  isIgnoredPath,
  parseConfigSettings,
} from "./config/schema.mjs";
import { checkText } from "./engine/checkers.mjs";
import { fixTypography } from "./engine/fix.mjs";
import { buildHandoff } from "./engine/handoff.mjs";
import { initConfigFromCorpus } from "./engine/init.mjs";
import { proposeRule, teachFromGit } from "./engine/propose.mjs";
import { DEFAULT_RULES_DIR, compileRuleItems, discoverPacks, loadRules } from "./engine/regex.mjs";
import { computeSlopScore, countApproxWords } from "./engine/score.mjs";
import { analyzeSeries, analyzeText, compareFidelity, compareFromGit, compareShapes } from "./engine/shape.mjs";
import { evaluatePostWriteHook } from "./hooks/post-write.mjs";
import { installToolkit, runDoctor } from "./install/index.mjs";
import {
  CONNECTOR_CATALOG,
  connectTool,
  normalizeIntegrations,
  probeEnvironment,
  recommendConnectors,
  runIntegrationsAsync,
} from "./integrations/index.mjs";
import { formatReport } from "./reporters/index.mjs";

const SUBCOMMANDS = new Set(["check", "shape", "propose", "teach", "connect", "integrate", "init", "install", "doctor", "hook"]);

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

function collectTargets(rawPaths) {
  const targets = [];
  const walk = (rootDir, dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      const relParts = path.relative(rootDir, full).split(path.sep);
      if (relParts.some((part) => SKIP_DIRS.has(part))) continue;
      if (entry.isDirectory()) walk(rootDir, full);
      else if (entry.isFile() && SUPPORTED_EXTS.has(path.extname(entry.name).toLowerCase())) {
        targets.push({ displayPath: full, absPath: path.resolve(full), readContent: () => fs.readFileSync(full, "utf8") });
      }
    }
  };
  for (const p of rawPaths) {
    if (fs.existsSync(p) && fs.statSync(p).isDirectory()) walk(p, p);
    else targets.push({ displayPath: p, absPath: path.resolve(p), readContent: () => fs.readFileSync(p, "utf8") });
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
    if (!SUPPORTED_EXTS.has(path.extname(item).toLowerCase())) continue;
    const full = path.join(repoRoot, item);
    const rel = path.relative(cwd, full) || path.basename(full);
    targets.push({
      displayPath: rel,
      absPath: full,
      readContent: () => {
        const blob = spawnSync("git", ["-C", repoRoot, "show", `:${item}`], { encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
        if (blob.status === 0 && blob.stdout !== undefined) return blob.stdout;
        return fs.readFileSync(full, "utf8");
      },
    });
  }
  return targets;
}

function collectGitChangedSinceTargets(ref) {
  const topRes = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (topRes.error || topRes.status !== 0 || !topRes.stdout.trim()) {
    throw new ConfigError("Команда --changed-since должна запускаться внутри Git-репозитория.");
  }
  const repoRoot = topRes.stdout.trim();
  const res = spawnSync("git", ["-C", repoRoot, "diff", "--name-only", "--diff-filter=ACMR", "-z", ref], { encoding: null });
  if (res.error || res.status !== 0) {
    throw new ConfigError(`Не удалось получить git diff относительно ${JSON.stringify(ref)}.`);
  }
  const rawItems = (res.stdout || Buffer.alloc(0)).toString("utf8").split("\0").filter(Boolean);
  const cwd = process.cwd();
  const targets = [];
  for (const item of rawItems) {
    const parts = item.split(/[\\/]/);
    if (parts.some((part) => SKIP_DIRS.has(part))) continue;
    if (!SUPPORTED_EXTS.has(path.extname(item).toLowerCase())) continue;
    const full = path.join(repoRoot, item);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
    const rel = path.relative(cwd, full) || path.basename(full);
    targets.push({
      displayPath: rel,
      absPath: full,
      readContent: () => fs.readFileSync(full, "utf8"),
    });
  }
  return targets;
}

function createFlagReader(argv) {
  let idx = 0;
  return {
    next() {
      if (idx >= argv.length) return null;
      const rawArg = argv[idx++];
      let flag = rawArg;
      let inlineVal = null;
      if (rawArg.startsWith("--") && rawArg.includes("=")) {
        const eqIdx = rawArg.indexOf("=");
        flag = rawArg.slice(0, eqIdx);
        inlineVal = rawArg.slice(eqIdx + 1);
      }
      const takeVal = () => {
        if (inlineVal !== null) return inlineVal;
        if (idx >= argv.length) throw new ConfigError(`Для флага ${flag} не указано значение.`);
        return argv[idx++];
      };
      const noInline = () => {
        if (inlineVal !== null) throw new ConfigError(`Флаг ${flag} не принимает значение.`);
      };
      return { rawArg, flag, takeVal, noInline };
    },
  };
}

function printMainHelp() {
  console.log([
    "Использование: anti-slop-ru <команда> [опции]",
    "",
    "Команды:",
    "  check     Проверить файлы, папку, stdin (-), --git-staged или --changed-since <ref>",
    "  shape     Проверить ритм, читаемость (Флеш), тавтологию, инварианты (--compare / --from-git) и серию",
    "  propose   Сгенерировать и проверить правило из правки человека (--bad/--good/--from-git)",
    "  teach     Обучиться на всех ручных правках из git diff и дописать правила в .antislop.json",
    "  connect   Подключить бесплатные модули (yaspeller, languagetool, hunspell, vale, markdownlint) одной командой",
    "  init      Проанализировать корпус текстов (--from <путь>) и собрать калиброванный .antislop.json",
    "  install   Установить скиллы, слэш-команды и хуки под харнес",
    "  doctor    Проверить конфиг .antislop.json, регулярки, внешние модули и хуки",
    "  hook      Обработчик хуков харнеса (hook post-write)",
    "",
    "Опции check:",
    "  --profile <article|landing|social|docs|strict>        Профиль проверки (по умолчанию: article)",
    "  --config <путь>                                       Явный путь к .antislop.json",
    `  --packs <infostyle,marketing,taste,ai-tech|core|all> Наборы правил (по умолчанию: ${DEFAULT_CLI_PACKS.join(",")})`,
    "  --categories <список>                                 Фильтр категорий",
    "  --ignore-rule <id>                                    Исключить правило",
    "  --ignore-word <фраза> / --ignore-phrase <фраза>       Исключить слово или фразу",
    "  --error-rule <id> / --warn-rule <id>                  Переопределить уровень правила",
    "  --ignore-quotes / --no-ignore-quotes                  Пропускать цитаты > и <blockquote>",
    "  --ignore-inline-quotes / --no-ignore-inline-quotes    Пропускать прямую речь в «ёлочках»",
    "  --yo <ignore|mixed|forbid|require>                    Политика по букве «ё»",
    "  --semicolon <ignore|warn|error>                       Политика по «;»",
    "  --lists <ignore|sentences|no-period|strict>           Проверка списков",
    "  --stars / --no-stars                                  Проверка парности * и **",
    "  --plain-text / --no-plain-text                        Запрет сырого Markdown",
    "  --max-chars <N>                                       Лимит символов на часть",
    "  --chunk-separator <regex>                             Разделитель частей текста",
    "  --comment-separator <regex>                           Разделитель ответа/комментария от основного текста",
    "  --jsx-text-attrs <список>                             Дополнительные JSX-атрибуты с текстом",
  "  --quote-tags <список>                                 Дополнительные HTML/JSX-теги цитат (кроме blockquote)",
    "  --skip-line-pattern <regex>                           Исключить служебные строки по regex",
    "  --fix / --fix-dry-run [--nbsp] [--keep-double-dash]  Автоисправление типографики, сущностей и «ё»",
    "  --with <yaspeller,languagetool,vale,...>              Подключить внешние модули на прогон",
    "  --languagetool <url> / --spellcheck <tool> / --vale   Точечный запуск внешнего коннектора",
    "  --cluster-threshold <N> / --cluster-strict            Повышать WARN до ERROR в плотных абзацах",
    "  --series                                              Искать повторяющиеся зачины/финалы в серии файлов",
    "  --handoff / --no-handoff                              Показать/скрыть блок координат риска для модели",
    "  --strict                                              Код выхода 1 даже на WARN",
    "  --explain                                             Показывать причину и замену",
    "  --format <text|json|sarif|github|score>               Формат отчета",
    "  --list-rules                                          Показать активные правила и паки",
    "  --git-staged / --changed-since <ref>                  Проверить staged или изменённые с ветки/коммита файлы",
  ].join("\n"));
}

function parseCheckCli(argv) {
  /** @type {{ paths: string[], packs: string[], ignoreRule: string[], ignoreWord: string[], errorRule: string[], warnRule: string[], jsxTextAttrs: string[], quoteTags: string[], skipLinePatterns: string[], withTools: string[], format: "text" | "json" | "sarif" | "github" | "score", rulesDir: string, [key: string]: any }} */
  const args = {
    paths: [],
    packs: [],
    ignoreRule: [],
    ignoreWord: [],
    errorRule: [],
    warnRule: [],
    jsxTextAttrs: [],
    quoteTags: [],
    skipLinePatterns: [],
    withTools: [],
    format: "text",
    rulesDir: DEFAULT_RULES_DIR,
  };
  let afterDoubleDash = false;
  const reader = createFlagReader(argv);
  while (true) {
    const tok = reader.next();
    if (!tok) break;
    const { rawArg, flag, takeVal, noInline } = tok;
    if (afterDoubleDash) { args.paths.push(rawArg); continue; }
    if (rawArg === "--") { afterDoubleDash = true; continue; }

    if (flag === "--config") args.config = takeVal();
    else if (flag === "--profile") args.profile = takeVal();
    else if (flag === "--rules-dir") args.rulesDir = path.resolve(takeVal());
    else if (flag === "--categories") args.categories = takeVal();
    else if (flag === "--packs") args.packs.push(takeVal());
    else if (flag === "--ignore-rule") args.ignoreRule.push(takeVal());
    else if (flag === "--ignore-word" || flag === "--ignore-phrase") args.ignoreWord.push(takeVal());
    else if (flag === "--error-rule") args.errorRule.push(takeVal());
    else if (flag === "--warn-rule") args.warnRule.push(takeVal());
    else if (flag === "--jsx-text-attrs") args.jsxTextAttrs.push(...collectCsvArg([takeVal()]));
    else if (flag === "--quote-tags") args.quoteTags.push(...collectCsvArg([takeVal()]));
    else if (flag === "--skip-line-pattern") args.skipLinePatterns.push(takeVal());
    else if (flag === "--chunk-separator") args.chunkSeparator = takeVal();
    else if (flag === "--comment-separator") args.commentSeparator = takeVal();
    else if (flag === "--ignore-quotes") { noInline(); args.ignoreQuotes = true; }
    else if (flag === "--no-ignore-quotes") { noInline(); args.ignoreQuotes = false; }
    else if (flag === "--ignore-inline-quotes") { noInline(); args.ignoreInlineQuotes = true; }
    else if (flag === "--no-ignore-inline-quotes") { noInline(); args.ignoreInlineQuotes = false; }
    else if (flag === "--yo") args.yo = takeVal();
    else if (flag === "--semicolon") args.semicolon = takeVal();
    else if (flag === "--lists") args.lists = takeVal();
    else if (flag === "--stars") { noInline(); args.stars = true; }
    else if (flag === "--no-stars") { noInline(); args.stars = false; }
    else if (flag === "--plain-text") { noInline(); args.plainText = true; }
    else if (flag === "--no-plain-text") { noInline(); args.plainText = false; }
    else if (flag === "--fix") { noInline(); args.fix = true; }
    else if (flag === "--fix-dry-run") { noInline(); args.fixDryRun = true; }
    else if (flag === "--nbsp") { noInline(); args.nbsp = true; }
    else if (flag === "--keep-double-dash") { noInline(); args.keepDoubleDash = true; }
    else if (flag === "--no-keep-double-dash") { noInline(); args.keepDoubleDash = false; }
    else if (flag === "--with") args.withTools.push(...collectCsvArg([takeVal()]));
    else if (flag === "--languagetool") args.languagetoolUrl = takeVal();
    else if (flag === "--spellcheck") args.spellcheck = takeVal();
    else if (flag === "--vale") { noInline(); args.vale = true; }
    else if (flag === "--markdownlint") { noInline(); args.markdownlint = true; }
    else if (flag === "--no-md-structure") { noInline(); }
    else if (flag === "--no-recommend") { noInline(); args.noRecommend = true; }
    else if (flag === "--changed-since") args.changedSince = takeVal();
    else if (flag === "--max-chars") {
      const rawMax = takeVal();
      const parsed = Number(rawMax);
      if (rawMax.trim() === "" || !Number.isInteger(parsed) || parsed < 0) {
        throw new ConfigError(`Некорректное значение --max-chars=${JSON.stringify(rawMax)}: ожидается целое число.`);
      }
      args.maxChars = parsed;
    } else if (flag === "--cluster-threshold") {
      const rawCl = takeVal();
      const parsed = Number(rawCl);
      if (rawCl.trim() === "" || !Number.isInteger(parsed) || parsed < 2) {
        throw new ConfigError(`Некорректное значение --cluster-threshold=${JSON.stringify(rawCl)}: ожидается целое число >= 2.`);
      }
      args.clusterThreshold = parsed;
    } else if (flag === "--cluster-strict") { noInline(); args.clusterStrict = true; }
    else if (flag === "--series") { noInline(); args.series = true; }
    else if (flag === "--handoff") { noInline(); args.handoff = true; }
    else if (flag === "--no-handoff") { noInline(); args.noHandoff = true; }
    else if (flag === "--strict") { noInline(); args.strict = true; }
    else if (flag === "--explain") { noInline(); args.explain = true; }
    else if (flag === "--format") {
      const fmt = takeVal();
      if (fmt !== "text" && fmt !== "json" && fmt !== "sarif" && fmt !== "github" && fmt !== "score") {
        throw new ConfigError(`Некорректный формат --format=${JSON.stringify(fmt)}: выберите text, json, sarif, github или score.`);
      }
      args.format = fmt;
    }
    else if (flag === "--list-rules") { noInline(); args.listRules = true; }
    else if (flag === "--git-staged") { noInline(); args.gitStaged = true; }
    else if (flag === "-h" || flag === "--help") { noInline(); args.help = true; }
    else if (rawArg.startsWith("-") && rawArg !== "-") throw new ConfigError(`Неизвестный флаг: ${rawArg}.`);
    else args.paths.push(rawArg);
  }
  return args;
}

/**
 * @param {string} filePath
 * @param {any[]} rules
 * @param {Record<string, any>} settings
 * @param {Set<string> | null} [categories]
 */
function settingsToCheckOpts(filePath, rules, settings, categories = null) {
  return {
    path: filePath,
    rules,
    categories: categories ? [...categories] : null,
    profile: settings.profile,
    yoMode: settings.yoMode,
    semicolonMode: settings.semiMode,
    listsMode: settings.listsMode,
    checkMdStars: settings.starsMode,
    checkPlainMd: settings.plainMode,
    maxChars: settings.maxChars,
    chunkSeparator: settings.chunkSeparator,
    commentSeparator: settings.commentSeparator,
    jsxTextAttrs: settings.jsxTextAttrs,
    codeTags: settings.codeTags,
    quoteTags: settings.quoteTags,
    skipLinePatterns: settings.skipLinePatterns,
    capsMaxWords: settings.capsMaxWords,
    ignoreRules: settings.ignoreRules,
    ignoreWords: settings.ignoreWords,
    ignoreQuotes: settings.ignoreQuotes,
    ignoreInlineQuotes: settings.ignoreInlineQuotes,
    severityOverrides: settings.severityOverrides,
    clusterThreshold: settings.clusterThreshold,
  };
}

function buildCliIntegrationOverrides(args) {
  const ov = {};
  const tools = collectCsvArg(args.withTools);
  for (const t of tools) {
    if (t === "all") {
      for (const k of Object.keys(CONNECTOR_CATALOG)) ov[k] = true;
      continue;
    }
    const low = t.toLowerCase();
    if (!(low in CONNECTOR_CATALOG)) {
      throw new ConfigError(`Неизвестный модуль --with=${JSON.stringify(t)}: выберите ${Object.keys(CONNECTOR_CATALOG).join(", ")} или all.`);
    }
    ov[low] = true;
  }
  if (args.languagetoolUrl) ov.languagetool = { enabled: true, url: args.languagetoolUrl };
  if (args.spellcheck) {
    const sp = args.spellcheck.toLowerCase();
    if (!["yaspeller", "hunspell"].includes(sp)) {
      throw new ConfigError(`Неизвестный спеллчекер --spellcheck=${JSON.stringify(args.spellcheck)}: выберите yaspeller или hunspell.`);
    }
    ov[sp] = true;
  }
  if (args.vale) ov.vale = true;
  if (args.markdownlint) ov.markdownlint = true;
  return ov;
}

async function runCheck(argv) {
  const args = parseCheckCli(argv);
  if (args.help) { printMainHelp(); return 0; }

  const cliIntegrations = buildCliIntegrationOverrides(args);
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

  if (!args.paths.length && !args.gitStaged && !args.changedSince) {
    printMainHelp();
    return 2;
  }

  const doFix = Boolean(args.fix || args.fixDryRun);
  const allFindings = [];
  const usedProfiles = [];
  const seriesInputs = [];
  const handoffInputs = [];
  const activePackNames = new Set();
  const activeRuleIds = new Set();
  let seriesCommentSep = null;
  let totalWords = 0;
  let hasBlockingWarn = false;
  const fixedFiles = [];
  let lastIntegrations = {};
  let primaryDir = process.cwd();

  const recordCoverage = (rules, settings) => {
    for (const r of rules) {
      if (settings.ignoreRules.has(r.id) || settings.severityOverrides[r.id] === "OFF") continue;
      if (!r.profiles.includes(settings.profile)) continue;
      if (cats && !cats.has(r.category)) continue;
      activeRuleIds.add(r.id);
      activePackNames.add(r.pack || "core");
    }
  };

  if (args.paths.length === 1 && args.paths[0] === "-") {
    const [cfgData] = getConfig(process.cwd());
    const settings = parseConfigSettings(cfgData, args, cliIgnoreRules, cliErrorRules, cliWarnRules, cliPacks);
    const effInt = normalizeIntegrations(settings.integrations, cliIntegrations);
    lastIntegrations = effInt;
    usedProfiles.push(settings.profile);
    const rules = getRules(cfgData, settings.packs);
    recordCoverage(rules, settings);
    let content = fs.readFileSync(0, "utf8");
    if (doFix) {
      const fx = fixTypography(content, {
        path: "<stdin>",
        profile: settings.profile,
        yoMode: settings.yoMode ?? PROFILES[settings.profile].yo,
        ignoreQuotes: settings.ignoreQuotes,
        codeTags: settings.codeTags,
        quoteTags: settings.quoteTags,
        skipLinePatterns: settings.skipLinePatterns,
        nbsp: Boolean(args.nbsp),
        keepDoubleDash: Boolean(settings.keepDoubleDash),
      });
      content = fx.text;
      if (args.fix && !args.fixDryRun && args.format === "text") {
        process.stdout.write(content);
        const postFixes = checkText(content, settingsToCheckOpts("<stdin>", rules, settings, cats));
        const postBlocking = postFixes.filter((f) => f.level === "ERROR" || ((args.strict || PROFILES[settings.profile].strictExit) && f.level === "WARN"));
        if (postBlocking.length) {
          for (const f of postBlocking) {
            process.stderr.write(`L${f.line} ${f.level} [${f.rule_id}] ${f.message}\n`);
          }
          return 1;
        }
        return 0;
      }
      if (fx.changed) fixedFiles.push({ path: "<stdin>", changed: true, changes: fx.changes });
    }
    totalWords += countApproxWords(content);
    handoffInputs.push({ path: "<stdin>", text: content });
    const fileFindings = checkText(content, settingsToCheckOpts("<stdin>", rules, settings, cats));
    const extFindings = await runIntegrationsAsync({ text: content, displayPath: "<stdin>", integrations: effInt });
    const combined = [...fileFindings, ...extFindings];
    allFindings.push(...combined);
    if ((args.strict || PROFILES[settings.profile].strictExit) && combined.some((f) => f.level === "WARN")) {
      hasBlockingWarn = true;
    }
  } else {
    const targets = args.gitStaged
      ? collectGitStagedTargets()
      : (args.changedSince ? collectGitChangedSinceTargets(args.changedSince) : collectTargets(args.paths));
    if (!targets.length) {
      if (args.gitStaged || args.changedSince) {
        console.log(formatReport({ profile: args.profile || "changed", findings: [], errors: 0, warnings: 0, score: computeSlopScore([], 0) }, args.format));
        return 0;
      }
      console.error("Файлы для проверки не найдены.");
      return 2;
    }
    primaryDir = fs.existsSync(targets[0].absPath) ? path.dirname(targets[0].absPath) : process.cwd();
    for (const target of targets) {
      if (!args.gitStaged && (!fs.existsSync(target.displayPath) || !fs.statSync(target.displayPath).isFile())) {
        console.error(`Файл не найден: ${target.displayPath}`);
        return 2;
      }
      const [cfgData, cfgRoot] = getConfig(path.dirname(target.absPath));
      const settings = parseConfigSettings(cfgData, args, cliIgnoreRules, cliErrorRules, cliWarnRules, cliPacks);
      if (isIgnoredPath(target.displayPath, cfgRoot, settings.ignorePaths)) continue;
      const effInt = normalizeIntegrations(settings.integrations, cliIntegrations);
      lastIntegrations = effInt;
      usedProfiles.push(settings.profile);
      if (settings.commentSeparator && !seriesCommentSep) seriesCommentSep = settings.commentSeparator;
      const rules = getRules(cfgData, settings.packs);
      recordCoverage(rules, settings);
      let content = target.readContent();

      if (doFix && !args.gitStaged) {
        const fx = fixTypography(content, {
          path: target.displayPath,
          profile: settings.profile,
          yoMode: settings.yoMode ?? PROFILES[settings.profile].yo,
          ignoreQuotes: settings.ignoreQuotes,
          codeTags: settings.codeTags,
          quoteTags: settings.quoteTags,
          skipLinePatterns: settings.skipLinePatterns,
          nbsp: Boolean(args.nbsp),
          keepDoubleDash: Boolean(settings.keepDoubleDash),
        });
        if (fx.changed) {
          if (args.fix && !args.fixDryRun) fs.writeFileSync(target.absPath, fx.text, "utf8");
          content = fx.text;
          fixedFiles.push({ path: target.displayPath, changed: true, changes: fx.changes });
        }
      }

      totalWords += countApproxWords(content);
      handoffInputs.push({ path: target.displayPath, text: content });
      if (args.series) seriesInputs.push({ path: target.displayPath, text: content });
      const fileFindings = checkText(content, settingsToCheckOpts(target.displayPath, rules, settings, cats));
      const extFindings = args.gitStaged
        ? await runIntegrationsAsync({ text: content, displayPath: target.displayPath, integrations: { ...effInt, vale: { enabled: false }, markdownlint: { enabled: false } } })
        : await runIntegrationsAsync({ text: content, absPath: target.absPath, displayPath: target.displayPath, integrations: effInt });
      const combined = [...fileFindings, ...extFindings];
      allFindings.push(...combined);
      if ((args.strict || PROFILES[settings.profile].strictExit) && combined.some((f) => f.level === "WARN")) {
        hasBlockingWarn = true;
      }
    }
  }

  const seriesReport = args.series && seriesInputs.length >= 2
    ? analyzeSeries(seriesInputs, { commentSeparator: seriesCommentSep })
    : null;
  if (seriesReport && !seriesReport.ok && args.strict) hasBlockingWarn = true;

  const errors = allFindings.filter((f) => f.level === "ERROR").length;
  const warnings = allFindings.filter((f) => f.level === "WARN").length;
  const score = computeSlopScore(allFindings, totalWords);
  const uniqueProfiles = new Set(usedProfiles);
  const summaryProfile = args.profile || (uniqueProfiles.size === 1 ? usedProfiles[0] : (uniqueProfiles.size > 1 ? "mixed" : "article"));

  const coverage = {
    rules: activeRuleIds.size,
    packs: [...activePackNames],
    ...(cats ? { categories: [...cats] } : {}),
    mode: "mechanics_only",
  };
  const handoff = args.noHandoff
    ? null
    : buildHandoff(handoffInputs, {
        profile: summaryProfile,
        series: seriesReport,
        commentSeparator: seriesCommentSep,
      });
  const hs = handoff?.hotspots;
  const hasAnyHotspot = Boolean(
    hs &&
      (hs.long_sentences_count ||
        hs.tables_count ||
        hs.fact_lines_count ||
        hs.shape_alerts_count ||
        hs.tautologies_count ||
        hs.series_repeats),
  );
  const showHandoffText = Boolean(handoff) && (Boolean(args.handoff) || totalWords >= 15 || hasAnyHotspot);

  const recommendations = [];

  if (doFix && args.format === "text" && fixedFiles.length) {
    for (const fx of fixedFiles) {
      console.log(`FIX${args.fixDryRun ? " (dry-run)" : ""} ${fx.path}: исправлено строк: ${fx.changes.length}`);
      for (const ch of fx.changes.slice(0, 8)) {
        console.log(`  L${ch.line}: - ${ch.before}`);
        console.log(`       + ${ch.after}`);
      }
    }
  }

  console.log(formatReport({
    profile: summaryProfile,
    findings: allFindings,
    errors,
    warnings,
    score,
    coverage,
    handoff,
    showHandoffText,
    explain: Boolean(args.explain),
    series: seriesReport,
    recommendations,
    fixed: fixedFiles,
  }, args.format));
  return errors || hasBlockingWarn ? 1 : 0;
}

function runShape(argv) {
  const paths = [];
  let compare = false;
  let fromGit = false;
  let ref = "HEAD";
  let series = false;
  let strict = false;
  let commentSeparator = null;
  let format = "text";
  const reader = createFlagReader(argv);
  while (true) {
    const tok = reader.next();
    if (!tok) break;
    const { rawArg, flag, takeVal, noInline } = tok;
    if (flag === "--compare") { noInline(); compare = true; }
    else if (flag === "--from-git") { noInline(); fromGit = true; }
    else if (flag === "--ref") ref = takeVal();
    else if (flag === "--series") { noInline(); series = true; }
    else if (flag === "--strict") { noInline(); strict = true; }
    else if (flag === "--comment-separator") commentSeparator = takeVal();
    else if (flag === "--format") {
      const f = takeVal();
      if (!["text", "json"].includes(f)) throw new ConfigError(`Некорректный формат --format=${JSON.stringify(f)}: выберите text или json.`);
      format = f;
    } else if (flag === "-h" || flag === "--help") {
      noInline();
      console.log("Использование: anti-slop-ru shape [--compare <до> <после> | --from-git [--ref HEAD] <файл> | --series] [--strict] [--format text|json] <файлы...>");
      return 0;
    } else if (rawArg.startsWith("-")) throw new ConfigError(`Неизвестный флаг: ${rawArg}`);
    else paths.push(rawArg);
  }
  if (fromGit) {
    if (paths.length !== 1) throw new ConfigError("Режим --from-git требует ровно один путь к файлу.");
    const gitRep = compareFromGit(paths[0], { ref });
    if (format === "json") {
      console.log(JSON.stringify(gitRep, null, 2));
    } else if (gitRep.untracked_in_ref) {
      console.log(`${gitRep.path}: новый файл (отсутствует в ${ref}); слов ${gitRep.after.words}, Флеш=${gitRep.after.flesch_ru}`);
    } else {
      const v = gitRep.verdict;
      if (v.deltas) {
        const passivePart = v.deltas.passive_diff ? `, пассив ${v.deltas.passive_diff >= 0 ? "+" : ""}${v.deltas.passive_diff}` : "";
        console.log(`Сравнение с ${ref}:${gitRep.path}: слов ${v.deltas.words_pct}%, p90 ${v.deltas.p90_pct}%, Флеш ${v.deltas.flesch_diff >= 0 ? "+" : ""}${v.deltas.flesch_diff}, повторы ${v.deltas.tautologies_diff >= 0 ? "+" : ""}${v.deltas.tautologies_diff}${passivePart}`);
      }
      console.log(v.flattened ? `Предупреждение (ритм): ${v.reasons.join("; ")}` : "Ок (ритм): перепад длин сохранён.");
      console.log(!v.fidelity_ok && v.fidelity ? `Предупреждение (инварианты и факты): ${v.fidelity.issues.join("; ")}` : "Ок (инварианты и факты): числа, ссылки и смысл сохранены.");
    }
    return strict && !gitRep.ok ? 1 : 0;
  }
  if (compare && paths.length !== 2) {
    throw new ConfigError("Режим --compare требует ровно два пути: <ДО> <ПОСЛЕ>.");
  }
  if (!paths.length) {
    throw new ConfigError("Укажите хотя бы один файл.");
  }
  const expanded = series ? collectTargets(paths).map((t) => t.displayPath) : paths;
  if (!expanded.length) {
    throw new ConfigError("Файлы не найдены.");
  }
  const rawTexts = [];
  const metrics = [];
  for (const p of expanded) {
    if (!fs.existsSync(p) || !fs.statSync(p).isFile()) {
      throw new ConfigError(`Файл не найден: ${p}`);
    }
    const raw = fs.readFileSync(p, "utf8");
    rawTexts.push(raw);
    metrics.push(analyzeText(raw, { path: p }));
  }

  if (compare) {
    const verdict = compareShapes(metrics[0], metrics[1]);
    const fidelity = compareFidelity(rawTexts[0], rawTexts[1], { beforePath: expanded[0], afterPath: expanded[1] });
    verdict.fidelity_ok = fidelity.ok;
    verdict.fidelity_issues = fidelity.issues;
    verdict.fidelity = fidelity.details;
    const hasIssue = Boolean(verdict.flattened || !verdict.fidelity_ok);
    const payload = { before: metrics[0], after: metrics[1], verdict };
    if (format === "json") {
      console.log(JSON.stringify(payload, null, 2));
    } else {
      const [b, a] = metrics;
      console.log(`ДО (${b.path}): слов ${b.words}, предл. ${b.sentences}, p90=${b.p90_words}, ст.откл=${b.sd_words}, перепад=${b.step_words}, Флеш=${b.flesch_ru}, пассив=${b.passive_constructions}`);
      console.log(`ПОСЛЕ (${a.path}): слов ${a.words}, предл. ${a.sentences}, p90=${a.p90_words}, ст.откл=${a.sd_words}, перепад=${a.step_words}, Флеш=${a.flesch_ru}, пассив=${a.passive_constructions}`);
      const d = verdict.deltas;
      const passivePart = d.passive_diff ? `, пассив ${d.passive_diff >= 0 ? "+" : ""}${d.passive_diff}` : "";
      console.log(`Дельта: слов ${d.words_pct}%, p90 ${d.p90_pct}%, ст.откл ${d.sd_pct}%, перепад ${d.step_pct}%, Флеш ${d.flesch_diff >= 0 ? "+" : ""}${d.flesch_diff}, повторы ${d.tautologies_diff >= 0 ? "+" : ""}${d.tautologies_diff}${passivePart}`);
      console.log(verdict.flattened ? `Предупреждение (ритм): текст стал заметно более плоским — ${verdict.reasons.join("; ")}` : "Ок (ритм): живой перепад длин и разнообразие фраз сохранены.");
      console.log(!verdict.fidelity_ok ? `Предупреждение (инварианты и факты): ${verdict.fidelity_issues.join("; ")}` : "Ок (инварианты и факты): модальность, причинность, числа и ссылки сохранены.");
    }
    return strict && hasIssue ? 1 : 0;
  }

  if (series) {
    const seriesRep = analyzeSeries(expanded.map((p, idx) => ({ path: p, text: rawTexts[idx] })), { commentSeparator });
    if (format === "json") {
      console.log(JSON.stringify({ metrics, series: seriesRep }, null, 2));
    } else {
      for (const m of metrics) {
        console.log(`${m.path}: слов ${m.words}, предл. ${m.sentences}, средн.=${m.mean_words}, p90=${m.p90_words}, ст.откл=${m.sd_words}, Флеш=${m.flesch_ru}`);
      }
      if (seriesRep.ok) console.log(`Серия (${seriesRep.checked_files} файлов): повторяющихся зачинов и финалов не найдено.`);
      else {
        for (const op of seriesRep.repeated_openers) console.log(`Повтор зачина (${op.count}x): «${op.phrase}» -> ${op.paths.join(", ")}`);
        for (const cl of seriesRep.repeated_closers) console.log(`Повтор финала (${cl.count}x): «${cl.phrase}» -> ${cl.paths.join(", ")}`);
      }
    }
    return strict && !seriesRep.ok ? 1 : 0;
  }

  if (format === "json") console.log(JSON.stringify(metrics, null, 2));
  else {
    for (const m of metrics) {
      const pairsStr = m.tautologies.length
        ? ` (${m.tautologies.slice(0, 4).map((t) => `${t.words[0]}/${t.words[1]}`).join(", ")})`
        : "";
      console.log(`${m.path}: слов ${m.words}, предл. ${m.sentences}, средн.=${m.mean_words}, p90=${m.p90_words}, ст.откл=${m.sd_words}, перепад=${m.step_words}, Флеш=${m.flesch_ru}, цепочек-род.=${m.genitive_chains}, пассив=${m.passive_constructions}, тавтологий=${m.tautologies.length}${pairsStr}`);
    }
  }
  return 0;
}

function runTeach(argv) {
  const opts = { apply: false, format: "text", scope: "project" };
  const reader = createFlagReader(argv);
  while (true) {
    const tok = reader.next();
    if (!tok) break;
    const { rawArg, flag, takeVal, noInline } = tok;
    if (flag === "--apply") { noInline(); opts.apply = true; }
    else if (flag === "--config") opts.configPath = takeVal();
    else if (flag === "--corpus") opts.corpus = takeVal();
    else if (flag === "--rules-dir") opts.rulesDir = path.resolve(takeVal());
    else if (flag === "--scope") opts.scope = takeVal();
    else if (flag === "--format") {
      const f = takeVal();
      if (!["text", "json"].includes(f)) throw new ConfigError(`Некорректный формат --format=${JSON.stringify(f)}.`);
      opts.format = f;
    } else if (flag === "-h" || flag === "--help") {
      noInline();
      console.log("Использование: anti-slop-ru teach [<файл_или_репо>] [--apply] [--corpus <папка>] [--config <путь>] [--format text|json]");
      return 0;
    } else if (rawArg.startsWith("-")) throw new ConfigError(`Неизвестный флаг teach: ${rawArg}`);
    else if (!opts.targetPath) opts.targetPath = rawArg;
    else throw new ConfigError(`Лишний аргумент teach: ${rawArg}`);
  }
  const rep = teachFromGit(opts);
  if (opts.format === "json") {
    console.log(JSON.stringify(rep, null, 2));
  } else {
    console.log(`teach: проанализировано пар правки=${rep.analyzed_pairs}, новых правил=${rep.applied_rules.length || rep.draft_rules.length}, смысловых=${rep.prose_guidelines.length}`);
    for (const r of rep.applied_rules) console.log(`  + [записано] ${r.id}: «${r.label}» -> ${rep.config_path}`);
    for (const r of rep.draft_rules) console.log(`  ~ [черновик] ${r.id}: «${r.label}» (добавьте --apply для записи)`);
    for (const p of rep.prose_guidelines) console.log(`  * [смысловая правка] «${p.bad}» -> «${p.good}»`);
  }
  return 0;
}

async function runConnect(argv) {
  const opts = { list: false, apply: true, format: "text", projectDir: process.cwd() };
  const reader = createFlagReader(argv);
  while (true) {
    const tok = reader.next();
    if (!tok) break;
    const { rawArg, flag, takeVal, noInline } = tok;
    if (flag === "--list") { noInline(); opts.list = true; }
    else if (flag === "--apply") { noInline(); opts.apply = true; }
    else if (flag === "--dry-run") { noInline(); opts.apply = false; }
    else if (flag === "--dir" || flag === "--project") opts.projectDir = takeVal();
    else if (flag === "--config") opts.configPath = takeVal();
    else if (flag === "--url") opts.url = takeVal();
    else if (flag === "--dict") opts.dict = takeVal();
    else if (flag === "--format") {
      const f = takeVal();
      if (!["text", "json"].includes(f)) throw new ConfigError(`Некорректный формат --format=${JSON.stringify(f)}.`);
      opts.format = f;
    } else if (flag === "-h" || flag === "--help") {
      noInline();
      console.log("Использование: anti-slop-ru connect [--list | <yaspeller|languagetool|hunspell|vale|markdownlint|all>] [--url <url>] [--dry-run] [--format text|json]");
      return 0;
    } else if (rawArg.startsWith("-")) throw new ConfigError(`Неизвестный флаг connect: ${rawArg}`);
    else if (!opts.tool) opts.tool = rawArg;
    else throw new ConfigError(`Лишний аргумент connect: ${rawArg}`);
  }

  if (opts.list || !opts.tool) {
    const env = probeEnvironment(opts.projectDir);
    if (opts.format === "json") {
      console.log(JSON.stringify({ catalog: CONNECTOR_CATALOG, environment: env }, null, 2));
    } else {
      console.log("Доступные модули-коннекторы:");
      for (const [id, info] of Object.entries(CONNECTOR_CATALOG)) {
        const state = env.available[id] ? "установлен" : "не найден локально";
        console.log(`  - ${id}: ${info.title} (${state})`);
        console.log(`    Установка: ${info.installHint}`);
      }
      if (env.hasValeConfig) console.log("В проекте обнаружен .vale.ini");
      if (env.hasMarkdownlintConfig) console.log("В проекте обнаружен конфиг markdownlint");
    }
    return 0;
  }

  const res = await connectTool(opts);
  if (opts.format === "json") {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(`Коннекторы (${res.applied ? "сохранено в " + res.configPath : "dry-run"}):`);
    for (const c of res.connectors) {
      console.log(`  - ${c.id}: ${c.available ? "доступен" : "требует локальной установки -> " + c.installHint}`);
    }
  }
  return 0;
}

function runPropose(argv) {
  /** @type {{ bad: string[], good: string[], format: string, scope: string, [key: string]: any }} */
  const opts = { bad: [], good: [], format: "text", scope: "project" };
  const reader = createFlagReader(argv);
  while (true) {
    const tok = reader.next();
    if (!tok) break;
    const { rawArg, flag, takeVal, noInline } = tok;
    if (flag === "--bad") opts.bad.push(takeVal());
    else if (flag === "--good") opts.good.push(takeVal());
    else if (flag === "--from-git") opts.fromGit = takeVal();
    else if (flag === "--diff") opts.diff = takeVal();
    else if (flag === "--phrase") opts.phrase = takeVal();
    else if (flag === "--pattern") opts.pattern = takeVal();
    else if (flag === "--id") opts.id = takeVal();
    else if (flag === "--category") opts.category = takeVal();
    else if (flag === "--profiles") opts.profiles = takeVal();
    else if (flag === "--why") opts.why = takeVal();
    else if (flag === "--replace-with") opts.replaceWith = takeVal();
    else if (flag === "--corpus") opts.corpus = takeVal();
    else if (flag === "--scope") opts.scope = takeVal();
    else if (flag === "--config") opts.config = takeVal();
    else if (flag === "--rules-dir") opts.rulesDir = path.resolve(takeVal());
    else if (flag === "--apply") { noInline(); opts.apply = true; }
    else if (flag === "--format") {
      const f = takeVal();
      if (!["text", "json"].includes(f)) throw new ConfigError(`Некорректный формат --format=${JSON.stringify(f)}: выберите text или json.`);
      opts.format = f;
    } else if (flag === "-h" || flag === "--help") {
      noInline();
      console.log("Использование: anti-slop-ru propose [--bad <текст> --good <текст> | --from-git <файл>] [--corpus <папка>] [--apply] [--format text|json]");
      return 0;
    } else throw new ConfigError(`Неизвестный флаг: ${rawArg}`);
  }
  const res = proposeRule(opts);
  if (res.error || !res.payload) {
    console.error(res.error || "Ошибка анализа правила.");
    return res.exitCode;
  }
  const payload = res.payload;
  if (opts.format === "json") {
    console.log(JSON.stringify(payload, null, 2));
  } else if (payload.status === "prose_guideline") {
    console.log("Рекомендация: для такой правки лучше текстовое правило в скилле, а не регулярка.");
    console.log(`  Было:  ${(payload.bad || [])[0] || ""}`);
    console.log(`  Стало: ${(payload.good || [])[0] || ""}`);
  } else {
    console.log(`Статус: ${payload.status} (${payload.applied ? "записано в " + payload.target : "черновик, цель: " + payload.target})`);
    if (payload.existing_hits?.length) console.log("Пересечение с текущими правилами:", payload.existing_hits);
    if (payload.validation) {
      console.log(`Проверка примеров: bad=${payload.validation.matches_bad ? "OK" : "FAIL"}, good=${payload.validation.skips_good ? "OK" : "FAIL"}`);
    }
    if (opts.corpus && payload.corpus_hits) console.log(`Совпадений в корпусе (${opts.corpus}): ${payload.corpus_hits.length}`);
    console.log("\nПредлагаемое правило JSON:\n" + JSON.stringify(payload.rule, null, 2));
  }
  return res.exitCode;
}

function runInit(argv) {
  const opts = { corpusPath: "", profile: "article", outPath: null, write: false, format: "text" };
  const reader = createFlagReader(argv);
  while (true) {
    const tok = reader.next();
    if (!tok) break;
    const { rawArg, flag, takeVal, noInline } = tok;
    if (flag === "--from") opts.corpusPath = takeVal();
    else if (flag === "--profile") opts.profile = takeVal();
    else if (flag === "--out" || flag === "--config") opts.outPath = takeVal();
    else if (flag === "--write" || flag === "--apply") { noInline(); opts.write = true; }
    else if (flag === "--format") {
      const f = takeVal();
      if (!["text", "json"].includes(f)) throw new ConfigError(`Некорректный формат --format=${JSON.stringify(f)}.`);
      opts.format = f;
    } else if (flag === "-h" || flag === "--help") {
      noInline();
      console.log("Использование: anti-slop-ru init --from <папка_или_файл> [--profile article] [--out .antislop.json] [--write] [--format text|json]");
      return 0;
    } else if (rawArg.startsWith("-")) throw new ConfigError(`Неизвестный флаг init: ${rawArg}`);
    else if (!opts.corpusPath) opts.corpusPath = rawArg;
    else throw new ConfigError(`Лишний аргумент init: ${rawArg}`);
  }
  if (!opts.corpusPath) throw new ConfigError("Укажите корпус эталонов через --from <папка_или_файл>.");
  const res = initConfigFromCorpus(opts);
  if (opts.format === "json") console.log(JSON.stringify(res, null, 2));
  else {
    console.log(`anti-slop-ru init (${res.analyzed_files} файлов): yo=${res.telemetry.yo_words} vs e=${res.telemetry.unambiguous_e_words}, ;=${res.telemetry.semicolons}`);
    if (res.written_path) console.log(`Конфиг записан: ${res.written_path}`);
    console.log(JSON.stringify(res.config, null, 2));
  }
  return 0;
}

function runInstall(argv) {
  const opts = { target: "auto", profile: "article", format: "text" };
  const reader = createFlagReader(argv);
  while (true) {
    const tok = reader.next();
    if (!tok) break;
    const { rawArg, flag, takeVal, noInline } = tok;
    if (flag === "--target") opts.target = takeVal();
    else if (flag === "--project" || flag === "--dir") opts.projectDir = takeVal();
    else if (flag === "--global") { noInline(); opts.global = true; }
    else if (flag === "--local") { noInline(); opts.global = false; }
    else if (flag === "--profile") opts.profile = takeVal();
    else if (flag === "--init") { noInline(); opts.initConfig = true; }
    else if (flag === "--init-config") { noInline(); opts.initConfig = true; }
    else if (flag === "--init-voice") { noInline(); }
    else if (flag === "--commands-only") { noInline(); opts.commandsOnly = true; }
    else if (flag === "--no-hooks") { noInline(); opts.hooks = false; }
    else if (flag === "--dry-run") { noInline(); opts.dryRun = true; }
    else if (flag === "--hook-command") opts.hookCommand = takeVal();
    else if (flag === "--format") {
      const f = takeVal();
      if (!["text", "json"].includes(f)) throw new ConfigError(`Некорректный формат --format=${JSON.stringify(f)}.`);
      opts.format = f;
    } else if (flag === "-h" || flag === "--help") {
      noInline();
      console.log("Использование: anti-slop-ru install [--target auto|claude|codex|cursor|opencode|antigravity|all] [--local|--global] [--init] [--commands-only] [--no-hooks] [--profile article] [--dry-run]");
      return 0;
    } else throw new ConfigError(`Неизвестный флаг install: ${rawArg}`);
  }
  const res = installToolkit(opts);
  if (opts.format === "json") console.log(JSON.stringify(res, null, 2));
  else {
    console.log(`anti-slop-ru install (${res.dryRun ? "dry-run" : "done"}): среды [${res.targets.join(", ")}]`);
    for (const act of res.actions) console.log(`  - ${act}`);
  }
  return 0;
}

function runDoctorCmd(argv) {
  /** @type {{ projectDir?: string, configPath?: string, rulesDir?: string }} */
  const opts = {};
  let format = "text";
  const reader = createFlagReader(argv);
  while (true) {
    const tok = reader.next();
    if (!tok) break;
    const { rawArg, flag, takeVal, noInline } = tok;
    if (flag === "--path" || flag === "--dir") opts.projectDir = takeVal();
    else if (flag === "--config") opts.configPath = takeVal();
    else if (flag === "--rules-dir") opts.rulesDir = path.resolve(takeVal());
    else if (flag === "--format") {
      const f = takeVal();
      if (!["text", "json"].includes(f)) throw new ConfigError(`Некорректный формат --format=${JSON.stringify(f)}.`);
      format = f;
    } else if (flag === "-h" || flag === "--help") {
      noInline();
      console.log("Использование: anti-slop-ru doctor [--path <dir>] [--config <path>] [--format text|json]");
      return 0;
    } else throw new ConfigError(`Неизвестный флаг doctor: ${rawArg}`);
  }
  const res = runDoctor(opts);
  if (format === "json") console.log(JSON.stringify(res, null, 2));
  else {
    for (const line of res.info) console.log(`OK   ${line}`);
    for (const line of res.warnings) console.log(`WARN ${line}`);
    for (const line of res.issues) console.log(`ERR  ${line}`);
  }
  return res.ok ? 0 : 1;
}

function runHookCmd(argv) {
  const sub = argv[0];
  if (sub === "-h" || sub === "--help") {
    console.log("Использование: anti-slop-ru hook post-write [--profile <...>] [--strict] [--errors-only] [--harness antigravity]");
    return 0;
  }
  const rest = sub === "post-write" ? argv.slice(1) : argv;
  const opts = {};
  const reader = createFlagReader(rest);
  while (true) {
    const tok = reader.next();
    if (!tok) break;
    const { rawArg, flag, takeVal, noInline } = tok;
    if (flag === "--profile") opts.profile = takeVal();
    else if (flag === "--harness") opts.harness = takeVal();
    else if (flag === "--strict") { noInline(); opts.strict = true; }
    else if (flag === "--errors-only") { noInline(); opts.errorsOnly = true; }
    else if (flag === "--rules-dir") opts.rulesDir = path.resolve(takeVal());
    else throw new ConfigError(`Неизвестный флаг hook: ${rawArg}`);
  }
  const out = evaluatePostWriteHook(opts);
  if (out) console.log(JSON.stringify(out));
  return 0;
}

export async function main(argv = process.argv.slice(2)) {
  try {
    if (!argv.length || argv[0] === "-h" || argv[0] === "--help") {
      printMainHelp();
      return argv.length ? 0 : 2;
    }
    const first = argv[0];
    if (SUBCOMMANDS.has(first)) {
      const rest = argv.slice(1);
      if (first === "check") return await runCheck(rest);
      if (first === "shape") return runShape(rest);
      if (first === "propose") return runPropose(rest);
      if (first === "teach") return runTeach(rest);
      if (first === "connect" || first === "integrate") return await runConnect(rest);
      if (first === "init") return runInit(rest);
      if (first === "install") return runInstall(rest);
      if (first === "doctor") return runDoctorCmd(rest);
      if (first === "hook") return runHookCmd(rest);
    }
    return await runCheck(argv);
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
