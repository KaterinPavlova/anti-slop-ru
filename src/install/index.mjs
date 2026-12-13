// @ts-check
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { ConfigError, PROFILES, findConfig, validateConfigData } from "../config/schema.mjs";
import { DEFAULT_RULES_DIR, REPO_ROOT, compileRuleItems, loadRules, validateRegexSafety } from "../engine/regex.mjs";
import { probeEnvironment, recommendConnectors } from "../integrations/index.mjs";

const ALL_HARNESSES = ["claude", "codex", "cursor", "opencode", "antigravity"];
const LOCAL_PATH_CHECK_RX = /\/Users\/|\/home\/|C:[\\/]Users|_npx/;

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === "__pycache__" || entry.name.endsWith(".pyc")) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else fs.copyFileSync(s, d);
  }
}

/** Убирает висячие запятые только вне строк (внутри строк, например a{2,}, ничего не трогает). */
function stripTrailingCommas(text) {
  let out = "";
  let inStr = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      if (text[j] === "}" || text[j] === "]") continue;
    }
    out += ch;
  }
  return out;
}

/**
 * Парсит JSON и JSONC (комментарии // и /* *\/, висячие запятые), не затирая файл при ошибке.
 * @param {string} raw
 * @param {string} filePath
 */
export function parseJsonc(raw, filePath) {
  const cleanBom = raw.replace(/^\uFEFF/, "");
  let stripped = "";
  let inStr = false;
  let escaped = false;
  for (let i = 0; i < cleanBom.length; i++) {
    const ch = cleanBom[i];
    if (inStr) {
      stripped += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      stripped += ch;
      continue;
    }
    if (cleanBom.startsWith("//", i)) {
      const nl = cleanBom.indexOf("\n", i);
      if (nl < 0) break;
      i = nl - 1;
      continue;
    }
    if (cleanBom.startsWith("/*", i)) {
      const end = cleanBom.indexOf("*/", i + 2);
      if (end < 0) throw new ConfigError(`Незакрытый комментарий /* ... */ в ${filePath}.`);
      i = end + 1;
      continue;
    }
    stripped += ch;
  }
  const noTrailing = stripTrailingCommas(stripped);
  try {
    const parsed = JSON.parse(noTrailing);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new ConfigError(`Файл ${filePath} должен быть JSON-объектом.`);
    }
    return parsed;
  } catch (err) {
    if (err instanceof ConfigError) throw err;
    throw new ConfigError(`Ошибка синтаксиса JSON/JSONC в ${filePath}: ${err.message}`);
  }
}

function isLegacyOrAntislopHook(cmd) {
  return typeof cmd === "string" && (cmd.includes("anti-slop-ru") || cmd.includes("post_write_check.py") || cmd.includes("check_slop.py"));
}

function writeJsonMergedHook(settingsPath, matcher, commandStr, dryRun, actions) {
  let data = {};
  if (fs.existsSync(settingsPath)) {
    data = parseJsonc(fs.readFileSync(settingsPath, "utf8"), settingsPath);
  }
  if (!data.hooks || typeof data.hooks !== "object") data.hooks = {};
  if (!Array.isArray(data.hooks.PostToolUse)) data.hooks.PostToolUse = [];

  let updatedExisting = false;
  let alreadyIdentical = false;
  for (const entry of data.hooks.PostToolUse) {
    if (!entry || !Array.isArray(entry.hooks)) continue;
    for (const h of entry.hooks) {
      if (isLegacyOrAntislopHook(h?.command)) {
        if (entry.matcher === matcher && h.command === commandStr) {
          alreadyIdentical = true;
        } else {
          entry.matcher = matcher;
          h.type = "command";
          h.command = commandStr;
          updatedExisting = true;
        }
      }
    }
  }

  if (alreadyIdentical) {
    actions.push(`keep hook in ${settingsPath}`);
    return;
  }
  if (!updatedExisting) {
    data.hooks.PostToolUse.push({
      matcher,
      hooks: [{ type: "command", command: commandStr }],
    });
  }
  actions.push(`update hook in ${settingsPath}`);
  if (!dryRun) {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.writeFileSync(settingsPath, JSON.stringify(data, null, 2) + "\n", "utf8");
  }
}

function writeCursorHooks(cursorHooksPath, commandStr, dryRun, actions) {
  let data = { version: 1, hooks: {} };
  if (fs.existsSync(cursorHooksPath)) {
    data = parseJsonc(fs.readFileSync(cursorHooksPath, "utf8"), cursorHooksPath);
  }
  if (!data.version) data.version = 1;
  if (!data.hooks || typeof data.hooks !== "object") data.hooks = {};
  if (!Array.isArray(data.hooks.afterFileEdit)) data.hooks.afterFileEdit = [];

  let updated = false;
  let identical = false;
  for (const h of data.hooks.afterFileEdit) {
    if (isLegacyOrAntislopHook(h?.command)) {
      if (h.command === commandStr) identical = true;
      else {
        h.command = commandStr;
        updated = true;
      }
    }
  }
  if (identical) {
    actions.push(`keep hook in ${cursorHooksPath}`);
    return;
  }
  if (!updated) data.hooks.afterFileEdit.push({ command: commandStr });
  actions.push(`update hook in ${cursorHooksPath}`);
  if (!dryRun) {
    fs.mkdirSync(path.dirname(cursorHooksPath), { recursive: true });
    fs.writeFileSync(cursorHooksPath, JSON.stringify(data, null, 2) + "\n", "utf8");
  }
}

function writeAntigravityHooks(agHooksPath, commandStr, dryRun, actions) {
  const matcher = "write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content";
  let data = {};
  if (fs.existsSync(agHooksPath)) {
    data = parseJsonc(fs.readFileSync(agHooksPath, "utf8"), agHooksPath);
  }
  const existing = data["anti-slop-ru"];
  const curEntry = existing?.PostToolUse?.[0];
  const curCmd = curEntry?.hooks?.[0]?.command;
  if (curEntry?.matcher === matcher && curCmd === commandStr) {
    actions.push(`keep hook in ${agHooksPath}`);
    return;
  }
  data["anti-slop-ru"] = {
    PostToolUse: [
      {
        matcher,
        hooks: [{ type: "command", command: commandStr }],
      },
    ],
  };
  actions.push(`update hook in ${agHooksPath}`);
  if (!dryRun) {
    fs.mkdirSync(path.dirname(agHooksPath), { recursive: true });
    fs.writeFileSync(agHooksPath, JSON.stringify(data, null, 2) + "\n", "utf8");
  }
}

function installCommandSkills(commandsSrc, skillsDst, dryRun, actions) {
  if (!fs.existsSync(commandsSrc)) return;
  const cmdFiles = fs.readdirSync(commandsSrc).filter((f) => f.endsWith(".md")).sort();
  for (const file of cmdFiles) {
    const cmdName = path.basename(file, ".md");
    const raw = fs.readFileSync(path.join(commandsSrc, file), "utf8");
    const fmMatch = raw.match(/^---\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)$/);
    let desc = `Команда ${cmdName} из anti-slop-ru.`;
    let body = raw;
    if (fmMatch) {
      const dm = fmMatch[1].match(/^description:\s*(.+)$/m);
      if (dm) desc = dm[1].trim().replace(/^['"]|['"]$/g, "");
      body = fmMatch[2];
    }
    const cleanBody = body.replaceAll("$ARGUMENTS", "<файл_или_папка_из_запроса>").trimStart();
    const skillMd = [
      "---",
      `name: ${cmdName}`,
      `description: ${JSON.stringify(desc)}`,
      "---",
      "",
      cleanBody,
    ].join("\n");
    const dstDir = path.join(skillsDst, cmdName);
    const dstFile = path.join(dstDir, "SKILL.md");
    actions.push(`write command-skill -> ${dstFile}`);
    if (!dryRun) {
      fs.mkdirSync(dstDir, { recursive: true });
      fs.writeFileSync(dstFile, skillMd, "utf8");
    }
  }
}

/**
 * Определяет установленные харнесы в проекте или домашней директории.
 * @param {string} baseDir
 * @param {boolean} isGlobal
 * @returns {string[]}
 */
export function detectHarnesses(baseDir, isGlobal = false) {
  const found = [];
  if (fs.existsSync(path.join(baseDir, ".claude"))) found.push("claude");
  if (fs.existsSync(path.join(baseDir, ".codex"))) found.push("codex");
  if (fs.existsSync(path.join(baseDir, ".cursor"))) found.push("cursor");
  if (
    fs.existsSync(path.join(baseDir, ".opencode")) ||
    (isGlobal && fs.existsSync(path.join(baseDir, ".config", "opencode")))
  ) {
    found.push("opencode");
  }
  if (
    fs.existsSync(path.join(baseDir, ".agents")) ||
    (isGlobal && fs.existsSync(path.join(baseDir, ".gemini", "config"))) ||
    fs.existsSync(path.join(baseDir, ".gemini"))
  ) {
    found.push("antigravity");
  }
  return found;
}

function resolveDefaultHookCommand(projectDir, isGlobal = false) {
  if (!isGlobal && fs.existsSync(path.join(projectDir, "node_modules", "anti-slop-ru"))) {
    return "npx --no-install anti-slop-ru hook post-write";
  }
  // Под npx бинарь временно лежит в PATH из _npx-кэша: такая команда после установки исчезнет.
  const locator = process.platform === "win32" ? "where" : "which";
  const found = spawnSync(locator, ["anti-slop-ru"], { encoding: "utf8", timeout: 1200 });
  const resolved = found.status === 0 ? (found.stdout || "").split(/\r?\n/)[0].trim() : "";
  if (resolved && !/_npx|[\\/]npm-cache[\\/]/.test(resolved) && !LOCAL_PATH_CHECK_RX.test(resolved.replace(os.homedir(), ""))) {
    return "anti-slop-ru hook post-write";
  }
  return "npx -y github:KaterinPavlova/anti-slop-ru hook post-write";
}

/**
 * Устанавливает скиллы, слэш-команды, переносимые хуки и опциональный стартовый конфиг.
 * @param {{
 *   projectDir?: string,
 *   target?: string,
 *   global?: boolean,
 *   profile?: string,
 *   initConfig?: boolean,
 *   initVoice?: boolean,
 *   dryRun?: boolean,
 *   commandsOnly?: boolean,
 *   hooks?: boolean,
 *   hookCommand?: string,
 * }} opts
 */
export function installToolkit(opts = {}) {
  const projectDir = path.resolve(opts.projectDir || process.cwd());
  const isGlobal = Boolean(opts.global);
  const baseDir = isGlobal ? os.homedir() : projectDir;
  const dryRun = Boolean(opts.dryRun);
  const profile = opts.profile || "article";
  if (!(profile in PROFILES)) {
    throw new ConfigError(`Неизвестный профиль ${JSON.stringify(profile)}: выберите ${Object.keys(PROFILES).join(", ")}.`);
  }

  let targets;
  if (!opts.target || opts.target === "auto") {
    targets = detectHarnesses(baseDir, isGlobal);
    if (!targets.length) {
      throw new ConfigError(
        `В "${baseDir}" не обнаружены папки харнесов (.claude, .codex, .cursor, .opencode, .agents). Укажите --target <claude|codex|cursor|opencode|antigravity|all>.`,
      );
    }
  } else if (opts.target === "all") {
    targets = [...ALL_HARNESSES];
  } else {
    targets = opts.target.split(",").map((s) => s.trim()).filter(Boolean);
    for (const t of targets) {
      if (!ALL_HARNESSES.includes(t)) {
        throw new ConfigError(`Неизвестная среда "${t}": поддерживаются ${ALL_HARNESSES.join(", ")}, auto, all.`);
      }
    }
  }

  const hasLocalPkg = !isGlobal && fs.existsSync(path.join(projectDir, "node_modules", "anti-slop-ru"));
  const defaultHookCmd = resolveDefaultHookCommand(projectDir, isGlobal);
  const hookCmd = opts.hookCommand || defaultHookCmd;
  const checkCmdPrefix = hasLocalPkg ? "npx --no-install anti-slop-ru" : "npx -y github:KaterinPavlova/anti-slop-ru";
  const commandsOnly = Boolean(opts.commandsOnly);
  const installHooks = opts.hooks !== false;

  const actions = [];
  const skillsSrc = path.join(REPO_ROOT, "skills");
  const commandsSrc = path.join(REPO_ROOT, "commands");

  for (const harness of targets) {
    if (harness === "claude") {
      const skillsDst = path.join(baseDir, ".claude", "skills");
      const cmdDst = path.join(baseDir, ".claude", "commands");
      if (!commandsOnly) {
        actions.push(`copy skills -> ${skillsDst}`);
        if (!dryRun) copyDirRecursive(skillsSrc, skillsDst);
      }
      if (fs.existsSync(commandsSrc)) {
        actions.push(`copy commands -> ${cmdDst}`);
        if (!dryRun) copyDirRecursive(commandsSrc, cmdDst);
      }
      if (installHooks) {
        writeJsonMergedHook(path.join(baseDir, ".claude", "settings.json"), "Write|Edit|MultiEdit", hookCmd, dryRun, actions);
      }
    } else if (harness === "codex") {
      const agentsSkillsDst = path.join(baseDir, ".agents", "skills");
      const codexSkillsDst = path.join(baseDir, ".codex", "skills");
      if (!commandsOnly) {
        actions.push(`copy skills -> ${agentsSkillsDst}`);
        if (!dryRun) copyDirRecursive(skillsSrc, agentsSkillsDst);
        actions.push(`copy skills -> ${codexSkillsDst}`);
        if (!dryRun) copyDirRecursive(skillsSrc, codexSkillsDst);
      }
      installCommandSkills(commandsSrc, agentsSkillsDst, dryRun, actions);
      if (installHooks) {
        writeJsonMergedHook(path.join(baseDir, ".codex", "hooks.json"), "Write|Edit|apply_patch", hookCmd, dryRun, actions);
      }
    } else if (harness === "cursor") {
      const skillsDst = path.join(baseDir, ".cursor", "skills");
      if (!commandsOnly) {
        actions.push(`copy skills -> ${skillsDst}`);
        if (!dryRun) copyDirRecursive(skillsSrc, skillsDst);
      }
      if (installHooks) {
        writeCursorHooks(path.join(baseDir, ".cursor", "hooks.json"), hookCmd, dryRun, actions);
      }
      const mdcPath = path.join(baseDir, ".cursor", "rules", "anti-slop.mdc");
      actions.push(`write rule -> ${mdcPath}`);
      if (!dryRun) {
        fs.mkdirSync(path.dirname(mdcPath), { recursive: true });
        fs.writeFileSync(
          mdcPath,
          [
            "---",
            "description: Проверка русских текстов (Markdown, MDX, TSX/TS, YAML) через anti-slop-ru после правок",
            'globs: "**/*.{md,mdx,txt,tsx,jsx,ts,yaml,yml}"',
            "alwaysApply: false",
            "---",
            "",
            "После редактирования русского текста запускай:",
            `\`${checkCmdPrefix} check --explain <путь>\`.`,
            "Исправляй все `ERROR`, а `WARN` разбирай на слух без искажения фактов и цитат.",
            "",
          ].join("\n"),
          "utf8",
        );
      }
    } else if (harness === "opencode") {
      const skillsDst = isGlobal
        ? path.join(baseDir, ".config", "opencode", "skills")
        : path.join(baseDir, ".opencode", "skills");
      if (!commandsOnly) {
        actions.push(`copy skills -> ${skillsDst}`);
        if (!dryRun) copyDirRecursive(skillsSrc, skillsDst);
      }
    } else if (harness === "antigravity") {
      const agRoot = isGlobal
        ? path.join(baseDir, ".gemini", "config")
        : path.join(baseDir, ".agents");
      const skillsDst = path.join(agRoot, "skills");
      if (!commandsOnly) {
        actions.push(`copy skills -> ${skillsDst}`);
        if (!dryRun) copyDirRecursive(skillsSrc, skillsDst);
      }
      installCommandSkills(commandsSrc, skillsDst, dryRun, actions);
      if (installHooks) {
        writeAntigravityHooks(path.join(agRoot, "hooks.json"), hookCmd, dryRun, actions);
      }
    }
  }

  if (opts.initConfig) {
    const cfgPath = path.join(projectDir, ".antislop.json");
    if (!fs.existsSync(cfgPath)) {
      const starter = {
        profile,
        yo: PROFILES[profile].yo,
        semicolon: PROFILES[profile].semicolon,
        lists: PROFILES[profile].lists,
        ignore_quotes: profile === "article" || profile === "docs",
        ignore_words: [],
        custom_rules: [],
      };
      actions.push(`create ${cfgPath}`);
      if (!dryRun) fs.writeFileSync(cfgPath, JSON.stringify(starter, null, 2) + "\n", "utf8");
    } else {
      actions.push(`keep existing ${cfgPath}`);
    }
  }

  return {
    ok: true,
    dryRun,
    projectDir,
    targets,
    actions,
  };
}

function findParentConfigs(startDir) {
  const found = [];
  let cur = path.resolve(startDir);
  while (true) {
    const cand = path.join(cur, ".antislop.json");
    if (fs.existsSync(cand)) found.push(cand);
    if (fs.existsSync(path.join(cur, ".git"))) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return found;
}

/**
 * Диагностика окружения, конфига, регулярок, хуков и вложенных .antislop.json.
 * @param {{ projectDir?: string, configPath?: string | null, rulesDir?: string }} opts
 */
export function runDoctor(opts = {}) {
  const projectDir = path.resolve(opts.projectDir || process.cwd());
  const rulesDir = opts.rulesDir || DEFAULT_RULES_DIR;
  const issues = [];
  const warnings = [];
  const info = [];

  const nodeMajor = Number(process.versions.node.split(".")[0]);
  if (nodeMajor < 18) issues.push(`Требуется Node.js >= 18 (сейчас ${process.versions.node}).`);
  else info.push(`Node.js ${process.versions.node} OK`);

  const gitRes = spawnSync("git", ["--version"], { encoding: "utf8" });
  if (gitRes.status === 0) info.push(`${(gitRes.stdout || "").trim()} OK`);
  else warnings.push("git не найден в PATH (--git-staged и propose --from-git не будут работать).");

  try {
    const coreRules = loadRules(rulesDir, null, new Set(["all"]));
    for (const r of coreRules) {
      const redos = validateRegexSafety(r.pattern);
      if (redos) issues.push(`Правило ${r.id}: ${redos}`);
    }
    info.push(`Загружено встроенных правил: ${coreRules.length}`);
  } catch (err) {
    issues.push(`Ошибка встроенных правил: ${err.message}`);
  }

  let cfgData = {};
  let cfgFile = null;
  try {
    const found = findConfig(projectDir, opts.configPath || null);
    cfgData = found[0];
    cfgFile = found[2];
    if (cfgFile) {
      info.push(`Активный конфиг: ${cfgFile}`);
      const rawSelf = JSON.parse(fs.readFileSync(cfgFile, "utf8").replace(/^\uFEFF/, ""));
      const allUp = findParentConfigs(projectDir);
      if (allUp.length > 1 && !rawSelf.extends) {
        warnings.push(`Вложенный конфиг ${allUp[0]} полностью перекрывает родительский ${allUp[1]} (добавьте "extends", если нужно наследование).`);
      }
      warnings.push(...validateConfigData(cfgData, cfgFile));
      if (Array.isArray(cfgData.custom_rules) && cfgData.custom_rules.length) {
        const compiled = compileRuleItems(cfgData.custom_rules, "custom", "project");
        for (const cr of compiled) {
          const redos = validateRegexSafety(cr.pattern);
          if (redos) warnings.push(`custom_rule ${cr.id}: ${redos}`);
        }
        info.push(`custom_rules в конфиге: ${compiled.length}`);
      }
    } else {
      info.push("Локальный .antislop.json не найден (используются профили по умолчанию).");
    }
  } catch (err) {
    issues.push(`Ошибка конфига: ${err.message}`);
  }

  const harnesses = detectHarnesses(projectDir);
  info.push(`Обнаруженные харнесы: ${harnesses.length ? harnesses.join(", ") : "нет"}`);

  const hookFiles = [
    path.join(projectDir, ".claude", "settings.json"),
    path.join(projectDir, ".codex", "hooks.json"),
    path.join(projectDir, ".cursor", "hooks.json"),
    path.join(projectDir, ".agents", "hooks.json"),
  ];
  for (const hf of hookFiles) {
    if (!fs.existsSync(hf)) continue;
    const raw = fs.readFileSync(hf, "utf8");
    if (/(?:post_write_check|check_slop)\.py/.test(raw)) {
      warnings.push(`В ${hf} прописан устаревший Python-хук; обновите через "npx anti-slop-ru install".`);
    } else if (/"command"\s*:\s*"anti-slop-ru\s/.test(raw) && spawnSync(process.platform === "win32" ? "where" : "which", ["anti-slop-ru"], { encoding: "utf8" }).status !== 0) {
      warnings.push(`В ${hf} хук вызывает "anti-slop-ru", но команды нет в PATH; переустановите: "npx anti-slop-ru install".`);
    } else if (raw.includes("anti-slop-ru") && LOCAL_PATH_CHECK_RX.test(raw)) {
      warnings.push(`В ${hf} записан непереносимый локальный путь или _npx-кэш; обновите через "npx anti-slop-ru install".`);
    }
  }

  const env = probeEnvironment(projectDir);
  const availNames = Object.entries(env.available).filter(([, ok]) => ok).map(([k]) => k);
  info.push(`Доступные внешние модули: ${availNames.length ? availNames.join(", ") : "не найдены (подключаются через connect)"}`);
  const recommendations = recommendConnectors({ projectDir, integrations: cfgData.integrations || {} });
  for (const rec of recommendations) {
    if (rec.id === "vale" || rec.id === "markdownlint") {
      warnings.push(`${rec.reason} -> ${rec.command}`);
    }
  }

  return {
    ok: issues.length === 0,
    issues,
    warnings,
    info,
    recommendations,
  };
}
