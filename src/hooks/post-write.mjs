// @ts-check
import fs from "node:fs";
import path from "node:path";

import { PROFILES, SUPPORTED_EXTS, findConfig, isIgnoredPath, parseConfigSettings, safeRealpath } from "../config/schema.mjs";
import { checkText } from "../engine/checkers.mjs";
import { DEFAULT_RULES_DIR, compileRuleItems, loadRules } from "../engine/regex.mjs";
import { normalizeIntegrations } from "../integrations/index.mjs";

const AGENT_DIR_NAMES = new Set([
  ".git", "node_modules", ".venv", "__pycache__",
  ".claude", ".codex", ".agents", ".cursor", ".opencode",
]);
const PROJECT_SKIP_DIRS = new Set([".next", "dist", "build"]);
const APPLY_PATCH_RX = /^\*\*\*\s+(?:Update|Add)\s+File:\s+(.+?)\s*$|^\*\*\*\s+Move\s+to:\s+(.+?)\s*$/gm;

function resolveCandidate(raw, baseCwd) {
  const p = raw.trim();
  if (!path.isAbsolute(p) && baseCwd) return path.join(baseCwd, p);
  return path.resolve(p);
}

function extractBaseCwd(payload) {
  const toolInput = payload.tool_input;
  const rawCwd =
    (toolInput && typeof toolInput === "object" ? toolInput.cwd : null) ||
    payload.cwd ||
    (Array.isArray(payload.workspacePaths) ? payload.workspacePaths[0] : null);
  return typeof rawCwd === "string" && rawCwd.trim() ? path.resolve(rawCwd) : null;
}

function findProjectAnchor(target, cfgRoot, baseCwd) {
  if (cfgRoot) return safeRealpath(cfgRoot);
  const resolved = safeRealpath(target);
  let cur = path.dirname(resolved);
  while (true) {
    if (fs.existsSync(path.join(cur, ".git"))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  if (baseCwd) {
    const resolvedCwd = safeRealpath(baseCwd);
    const rel = path.relative(resolvedCwd, resolved);
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) return resolvedCwd;
  }
  const cwdResolved = safeRealpath(process.cwd());
  const relCwd = path.relative(cwdResolved, resolved);
  if (relCwd && !relCwd.startsWith("..") && !path.isAbsolute(relCwd)) return cwdResolved;
  return null;
}

function shouldSkipTarget(target, cfgRoot, baseCwd) {
  const resolved = safeRealpath(target);
  const dirParts = path.dirname(resolved).split(path.sep);
  if (dirParts.some((p) => AGENT_DIR_NAMES.has(p))) return true;
  const anchor = findProjectAnchor(target, cfgRoot, baseCwd);
  if (anchor) {
    const rel = path.relative(anchor, resolved);
    if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
      const relDirs = path.dirname(rel).split(path.sep);
      return relDirs.some((p) => AGENT_DIR_NAMES.has(p) || PROJECT_SKIP_DIRS.has(p));
    }
  }
  return PROJECT_SKIP_DIRS.has(path.basename(path.dirname(resolved)));
}

/**
 * Извлекает пути изменённых файлов из payload Claude Code / Codex (включая apply_patch).
 * @param {Record<string, any>} payload
 * @returns {string[]}
 */
export function extractHookTargets(payload) {
  const toolInput = payload.tool_input;
  const agArgs = payload.toolCall && typeof payload.toolCall === "object" ? payload.toolCall.args : null;
  const baseCwd = extractBaseCwd(payload);
  const candidates = [];

  const scanContainer = (obj, includeRawInput) => {
    if (!obj || typeof obj !== "object") return;
    for (const key of ["file_path", "path", "target_file", "Path", "TargetFile", "FilePath"]) {
      if (typeof obj[key] === "string" && obj[key].trim()) {
        candidates.push(resolveCandidate(obj[key], baseCwd));
      }
    }
    for (const listKey of ["files", "paths", "Files", "Paths"]) {
      if (Array.isArray(obj[listKey])) {
        for (const item of obj[listKey]) {
          if (typeof item === "string" && item.trim()) {
            candidates.push(resolveCandidate(item, baseCwd));
          }
        }
      }
    }
    const textKeys = includeRawInput ? ["command", "patch", "input", "raw_input"] : ["command", "patch", "input"];
    for (const tk of textKeys) {
      const val = obj[tk];
      if (typeof val === "string" && val.includes("***")) {
        APPLY_PATCH_RX.lastIndex = 0;
        for (const m of val.matchAll(APPLY_PATCH_RX)) {
          const rawPath = m[1] || m[2];
          if (rawPath) candidates.push(resolveCandidate(rawPath, baseCwd));
        }
      }
    }
  };

  scanContainer(toolInput, true);
  scanContainer(agArgs, false);
  scanContainer(payload, false);

  const unique = [];
  const seen = new Set();
  for (const p of candidates) {
    const key = fs.existsSync(p) ? safeRealpath(p) : path.resolve(p);
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(p);
    }
  }
  return unique;
}

/**
 * Обработчик PostToolUse-хука для Claude Code, Codex, Cursor и Antigravity.
 * @param {{ profile?: string, strict?: boolean, errorsOnly?: boolean, rulesDir?: string, stdinText?: string, harness?: string }} opts
 * @returns {Record<string, any> | null}
 */
export function evaluatePostWriteHook(opts = {}) {
  const isForcedAg = opts.harness === "antigravity";
  const rawStdin = (opts.stdinText ?? fs.readFileSync(0, "utf8")).trim();
  if (!rawStdin) return isForcedAg ? {} : null;
  let payload;
  try {
    payload = JSON.parse(rawStdin);
  } catch {
    return isForcedAg ? {} : null;
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return isForcedAg ? {} : null;

  const isAntigravity = isForcedAg || Boolean(payload.toolCall && typeof payload.toolCall === "object");
  const baseCwd = extractBaseCwd(payload);
  const targets = extractHookTargets(payload).filter(
    (t) => fs.existsSync(t) && fs.statSync(t).isFile() && SUPPORTED_EXTS.has(path.extname(t).toLowerCase()),
  );
  if (!targets.length) return isAntigravity ? {} : null;

  const rulesDir = opts.rulesDir || DEFAULT_RULES_DIR;
  const rulesCache = new Map();
  const allErrors = [];
  const allWarns = [];
  let strictTriggered = false;
  const checkedNames = [];

  try {
    for (const target of targets) {
      const [cfgData, cfgRoot] = findConfig(path.dirname(safeRealpath(target)), null);
      if (shouldSkipTarget(target, cfgRoot, baseCwd)) continue;
      const settings = parseConfigSettings(cfgData, { profile: opts.profile });
      if (isIgnoredPath(target, cfgRoot, settings.ignorePaths)) continue;
      const integrations = normalizeIntegrations(settings.integrations);
      const mdStructure = !(integrations.markdownlint.enabled && integrations.markdownlint.avoidOverlap !== false);

      const profile = settings.profile;
      const effPacks = settings.packs;
      const packKey = [...(effPacks || [])].sort().join(",");
      if (!rulesCache.has(packKey)) rulesCache.set(packKey, loadRules(rulesDir, null, effPacks));
      const rules = [...rulesCache.get(packKey)];
      if (Array.isArray(cfgData.custom_rules) && cfgData.custom_rules.length) {
        rules.push(...compileRuleItems(cfgData.custom_rules, "custom", "project"));
      }

      const content = fs.readFileSync(target, "utf8");
      const findings = checkText(content, {
        path: target,
        rules,
        profile,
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
        mdStructure,
        ignoreRules: settings.ignoreRules,
        ignoreWords: settings.ignoreWords,
        ignoreQuotes: settings.ignoreQuotes,
        ignoreInlineQuotes: settings.ignoreInlineQuotes,
        severityOverrides: settings.severityOverrides,
        clusterThreshold: settings.clusterThreshold,
      });
      checkedNames.push(path.basename(target));
      const fileErrors = findings.filter((f) => f.level === "ERROR");
      const fileWarns = findings.filter((f) => f.level === "WARN");
      for (const f of fileErrors) allErrors.push([target, f]);
      for (const f of fileWarns) allWarns.push([target, f]);
      if ((opts.strict || PROFILES[profile].strictExit) && fileWarns.length) {
        strictTriggered = true;
      }
    }
  } catch (err) {
    const errMsg = `anti-slop ошибка конфигурации: ${err.message}`;
    return isAntigravity ? { overwriteResult: errMsg } : { decision: "block", reason: errMsg };
  }

  if (!checkedNames.length) return isAntigravity ? {} : null;

  const shouldBlock = Boolean(allErrors.length) || strictTriggered;
  const multi = checkedNames.length > 1;
  const label = checkedNames.slice(0, 3).join(", ") + (checkedNames.length > 3 ? ` (+${checkedNames.length - 3})` : "");

  const fmt = (target, f, withReplace) => {
    const prefix = multi ? `${path.basename(target)}:L${f.line}` : `L${f.line}`;
    const suffix = withReplace && f.replace_with ? ` -> ${f.replace_with}` : "";
    return `${prefix} [${f.rule_id}] ${f.message}${suffix}`;
  };

  if (shouldBlock) {
    const shown = [...allErrors, ...allWarns].slice(0, 8);
    const lines = shown.map(([t, f]) => fmt(t, f, true));
    const reason = `anti-slop (${label}, ${allErrors.length} ERROR, ${allWarns.length} WARN):\n${lines.join("\n")}`;
    return isAntigravity ? { overwriteResult: `Файл записан, но найдены замечания — исправь по правилам:\n${reason}` } : { decision: "block", reason };
  }

  if (allWarns.length && !opts.errorsOnly) {
    const shown = allWarns.slice(0, 5);
    const lines = shown.map(([t, f]) => fmt(t, f, false));
    const systemMessage = `anti-slop (${label}, ${allWarns.length} WARN):\n${lines.join("\n")}`;
    return isAntigravity ? { overwriteResult: `Файл записан, проверь замечания:\n${systemMessage}` } : { systemMessage };
  }

  return isAntigravity ? {} : null;
}
