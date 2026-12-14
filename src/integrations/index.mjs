// @ts-check
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { ConfigError } from "../config/schema.mjs";
import { parseFrontmatterWithLists } from "../extractors/frontmatter.mjs";
import { iterProseLines, replaceInlineCodeSpans, stripNonProseSpans } from "../extractors/markdown.mjs";

export const CONNECTOR_CATALOG = {
  yaspeller: {
    id: "yaspeller",
    title: "Yaspeller (RU/EN орфография)",
    covers: "Опечатки и орфография русского/английского текста",
    installHint: "npm i -g yaspeller  # или запускается через npx yaspeller",
    checkCmd: ["yaspeller", ["--version"]],
  },
  languagetool: {
    id: "languagetool",
    title: "LanguageTool (RU орфография, пунктуация, падежи)",
    covers: "Сложные запятые, падежное согласование и полная орфография русского",
    installHint: "docker run -d -p 8010:8010 erikvl87/languagetool  # либо --url <ваш_сервер>",
    defaultUrl: "http://localhost:8010/v2/check",
  },
  hunspell: {
    id: "hunspell",
    title: "Hunspell (офлайн-орфография)",
    covers: "Локальная словарная проверка без сети и Docker",
    installHint: "brew install hunspell  # и словарь ru_RU в ~/Library/Spelling",
    checkCmd: ["hunspell", ["--version"]],
  },
  vale: {
    id: "vale",
    title: "Vale (внешние YAML-стайлгайды)",
    covers: "Корпоративные и мультиязычные правила Vale без дублирования",
    installHint: "brew install vale  # автоматически подхватывает .vale.ini",
    checkCmd: ["vale", ["--version"]],
  },
  markdownlint: {
    id: "markdownlint",
    title: "markdownlint (структура Markdown)",
    covers: "Жёсткий линт синтаксиса Markdown и заголовков в одном отчёте",
    installHint: "npm i -g markdownlint-cli2  # или npx markdownlint-cli",
    checkCmd: ["markdownlint", ["--version"]],
  },
};

function commandExists(cmd, versionArgs = ["--version"]) {
  const res = spawnSync(cmd, versionArgs, { encoding: "utf8", timeout: 2500 });
  return res.status === 0;
}

/**
 * Обнаруживает доступные внешние модули и конфиги других линтеров в проекте.
 * @param {string} projectDir
 */
export function probeEnvironment(projectDir = process.cwd()) {
  const resolved = path.resolve(projectDir);
  const projectFiles = new Set();
  if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
    for (const name of fs.readdirSync(resolved)) projectFiles.add(name);
  }
  const hasValeConfig = projectFiles.has(".vale.ini") || projectFiles.has("_vale.ini");
  const hasMarkdownlintConfig =
    projectFiles.has(".markdownlint.json") ||
    projectFiles.has(".markdownlint.yaml") ||
    projectFiles.has(".markdownlint.yml") ||
    projectFiles.has(".markdownlintrc");

  return {
    hasValeConfig,
    hasMarkdownlintConfig,
    available: {
      yaspeller: commandExists("yaspeller"),
      hunspell: commandExists("hunspell"),
      vale: commandExists("vale"),
      markdownlint: commandExists("markdownlint") || commandExists("markdownlint-cli2"),
      languagetool: false,
    },
  };
}

/**
 * Предлагает, какие бесплатные внешние модули стоит подключить под текущий текст и проект.
 * @param {{
 *   projectDir?: string,
 *   findings?: Array<Record<string, any>>,
 *   totalWords?: number,
 *   integrations?: Record<string, any>,
 * }} opts
 */
export function recommendConnectors({ projectDir = process.cwd(), findings = [], totalWords = 0, integrations = {} } = {}) {
  const env = probeEnvironment(projectDir);
  const active = normalizeIntegrations(integrations);
  const recs = [];

  if (env.hasValeConfig && !active.vale.enabled) {
    recs.push({
      id: "vale",
      title: CONNECTOR_CATALOG.vale.title,
      reason: "В проекте найден .vale.ini — подключите Vale как модуль, чтобы все замечания собирались в одном отчёте без конфликта.",
      command: "npx anti-slop-ru connect vale --apply",
    });
  }
  if (env.hasMarkdownlintConfig && !active.markdownlint.enabled) {
    recs.push({
      id: "markdownlint",
      title: CONNECTOR_CATALOG.markdownlint.title,
      reason: "В проекте найден конфиг markdownlint — подключите его модулем, чтобы собирать замечания разметки и стиля в одном отчёте.",
      command: "npx anti-slop-ru connect markdownlint --apply",
    });
  }
  const hasGrammarOrPunct = findings.some((f) => f.rule_id?.startsWith("gram-") || f.rule_id === "calque-punctuation");
  if (!active.languagetool.enabled && (totalWords >= 120 || hasGrammarOrPunct)) {
    recs.push({
      id: "languagetool",
      title: CONNECTOR_CATALOG.languagetool.title,
      reason: "Для полной проверки пунктуации, опечаток и согласования падежей можно подключить бесплатный локальный LanguageTool.",
      command: "npx anti-slop-ru connect languagetool --apply",
    });
  }
  if (!active.yaspeller.enabled && !active.hunspell.enabled && !active.languagetool.enabled && totalWords >= 40) {
    recs.push({
      id: "yaspeller",
      title: CONNECTOR_CATALOG.yaspeller.title,
      reason: "Для автоматической проверки обычных опечаток без словарей в ядре можно подключить бесплатный yaspeller.",
      command: "npx anti-slop-ru connect yaspeller --apply",
    });
  }
  return recs;
}

/**
 * Нормализует секцию integrations из .antislop.json и CLI --with / флагов.
 */
export function normalizeIntegrations(raw = {}, cliOverrides = {}) {
  const normOne = (key, defObj = {}) => {
    const val = raw?.[key];
    const base = typeof val === "boolean" ? { enabled: val } : (val && typeof val === "object" ? { enabled: val.enabled !== false, ...val } : { enabled: false });
    const ov = cliOverrides[key];
    if (ov && typeof ov === "object") return { ...defObj, ...base, ...ov, enabled: ov.enabled ?? true };
    if (ov === true) return { ...defObj, ...base, enabled: true };
    return { ...defObj, ...base };
  };
  return {
    languagetool: normOne("languagetool", { url: CONNECTOR_CATALOG.languagetool.defaultUrl, language: "ru-RU" }),
    yaspeller: normOne("yaspeller", {}),
    hunspell: normOne("hunspell", { dict: "ru_RU,en_US" }),
    vale: normOne("vale", {}),
    markdownlint: normOne("markdownlint", { avoidOverlap: true }),
  };
}

/**
 * Подключает внешний модуль в .antislop.json одной командой (и проверяет конфликты/наличие бинаря).
 * @param {{ tool?: string, projectDir?: string, configPath?: string | null, url?: string | null, dict?: string | null, apply?: boolean }} opts
 */
export async function connectTool({ tool, projectDir = process.cwd(), configPath = null, url = null, dict = null, apply = true } = {}) {
  const tools = tool === "all"
    ? Object.keys(CONNECTOR_CATALOG)
    : String(tool || "")
        .split(",")
        .map((x) => x.trim().toLowerCase())
        .filter(Boolean);

  if (!tools.length) {
    throw new ConfigError(`Укажите коннектор: ${Object.keys(CONNECTOR_CATALOG).join(", ")} или all.`);
  }
  for (const t of tools) {
    if (!(t in CONNECTOR_CATALOG)) {
      throw new ConfigError(`Неизвестный коннектор ${JSON.stringify(t)}: выберите ${Object.keys(CONNECTOR_CATALOG).join(", ")}.`);
    }
  }

  const resolvedDir = path.resolve(projectDir);
  const env = probeEnvironment(resolvedDir);
  const cfgDst = path.resolve(configPath || path.join(resolvedDir, ".antislop.json"));
  const cfg = fs.existsSync(cfgDst) ? JSON.parse(fs.readFileSync(cfgDst, "utf8").replace(/^\uFEFF/, "")) : { profile: "article", yo: "mixed" };
  if (!cfg.integrations || typeof cfg.integrations !== "object") cfg.integrations = {};

  const statusList = [];
  for (const t of tools) {
    const info = CONNECTOR_CATALOG[t];
    let available = Boolean(env.available[t]);
    let entry = { enabled: true };
    if (t === "languagetool") {
      const targetUrl = url || CONNECTOR_CATALOG.languagetool.defaultUrl;
      entry.url = targetUrl;
      entry.language = "ru-RU";
      try {
        const res = await fetch(targetUrl, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ text: "Проверка.", language: "ru-RU" }),
          signal: AbortSignal.timeout(2000),
        });
        available = res.ok;
      } catch {
        available = false;
      }
    } else if (t === "hunspell" && dict) {
      entry.dict = dict;
    } else if (t === "markdownlint") {
      entry.avoidOverlap = true;
    }

    cfg.integrations[t] = entry;
    statusList.push({
      id: t,
      title: info.title,
      available,
      installHint: available ? null : info.installHint,
      configEntry: entry,
    });
  }

  if (apply) {
    fs.mkdirSync(path.dirname(cfgDst), { recursive: true });
    fs.writeFileSync(cfgDst, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  }

  return {
    ok: true,
    applied: Boolean(apply),
    configPath: cfgDst,
    connectors: statusList,
  };
}

function buildLineOffsetIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") starts.push(i + 1);
  }
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (starts[mid] <= offset) lo = mid + 1;
      else hi = mid - 1;
    }
    return hi + 1;
  };
}

function extractCleanProseWithLineMap(rawText) {
  const clean = rawText.replace(/^\ufeff/, "");
  const lines = clean.split(/\r\n|\r|\n/);
  const [, bodyStart] = parseFrontmatterWithLists(lines);
  const proseEntries = iterProseLines(lines, bodyStart, [], false, false);
  const mappedLines = [];
  const lineNumbers = [];
  for (const [ln, line] of proseEntries) {
    const cleaned = replaceInlineCodeSpans(stripNonProseSpans(line), " ").trim();
    if (!cleaned) continue;
    mappedLines.push(cleaned);
    lineNumbers.push(ln);
  }
  const joined = mappedLines.join("\n");
  const findMappedLine = buildLineOffsetIndex(joined);
  return {
    text: joined,
    mappedLines,
    lineNumbers,
    offsetToLine: (offset) => lineNumbers[Math.max(0, findMappedLine(offset) - 1)] || 1,
    rowToLine: (row) => lineNumbers[Math.max(0, (Number(row) || 1) - 1)] || 1,
  };
}

async function runLanguageTool(text, filePath, cfg) {
  const { text: cleanProse, offsetToLine } = extractCleanProseWithLineMap(text);
  if (!cleanProse.trim()) return [];
  const url = cfg.url || CONNECTOR_CATALOG.languagetool.defaultUrl;
  const language = cfg.language || "ru-RU";
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ text: cleanProse, language }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    const out = [];
    for (const m of data.matches || []) {
      const lineNo = offsetToLine(m.offset || 0);
      const rid = `lt-${String(m.rule?.id || "grammar").toLowerCase().replace(/[^a-z0-9_-]+/g, "-")}`;
      const matchWord = cleanProse.slice(m.offset || 0, (m.offset || 0) + (m.length || 0)).trim();
      const repl = (m.replacements || []).slice(0, 3).map((r) => r.value).filter(Boolean).join(" / ");
      out.push({
        path: filePath,
        line: lineNo,
        level: "WARN",
        rule_id: rid,
        message: `[LanguageTool] ${m.message}`,
        match: matchWord || m.shortMessage || rid,
        why: m.rule?.description || "Проверка грамматики и орфографии LanguageTool.",
        replace_with: repl ? `Варианты замены: ${repl}` : "",
      });
    }
    return out;
  } catch {
    return [];
  }
}

function runYaspeller(text, filePath) {
  const { text: cleanProse, rowToLine } = extractCleanProseWithLineMap(text);
  if (!cleanProse.trim()) return [];
  const res = spawnSync("yaspeller", ["--format", "json", "--stdin"], {
    input: cleanProse,
    encoding: "utf8",
    timeout: 5000,
  });
  if (!res.stdout && res.error) return [];
  try {
    const parsed = JSON.parse(res.stdout || "[]");
    const items = Array.isArray(parsed) ? parsed : (parsed.data || []);
    return items.slice(0, 25).map((item) => {
      const suggestions = Array.isArray(item.s) ? item.s.slice(0, 3).join(", ") : "";
      return {
        path: filePath,
        line: rowToLine(item.row),
        level: "WARN",
        rule_id: "spell-yaspeller",
        message: `[yaspeller] возможная опечатка: «${item.word}»`,
        match: String(item.word || ""),
        why: "Словарная проверка орфографии yaspeller.",
        replace_with: suggestions ? `Возможные замены: ${suggestions}` : "Проверьте написание слова.",
      };
    });
  } catch {
    return [];
  }
}

function runHunspell(text, filePath, cfg) {
  const { text: cleanProse, mappedLines, lineNumbers } = extractCleanProseWithLineMap(text);
  if (!cleanProse.trim()) return [];
  const dict = cfg.dict || "ru_RU,en_US";
  const res = spawnSync("hunspell", ["-d", dict, "-l"], {
    input: cleanProse,
    encoding: "utf8",
    timeout: 5000,
  });
  if (res.error) return [];
  const misspelled = [...new Set((res.stdout || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean))].slice(0, 20);
  return misspelled.map((word) => {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const wordRx = new RegExp(`(?<![A-Za-zА-Яа-яЁё0-9_])${escaped}(?![A-Za-zА-Яа-яЁё0-9_])`);
    const mappedIdx = mappedLines.findIndex((ln) => wordRx.test(ln));
    return {
      path: filePath,
      line: mappedIdx >= 0 ? lineNumbers[mappedIdx] : 1,
      level: "WARN",
      rule_id: "spell-hunspell",
      message: `[hunspell] неизвестное слово или опечатка: «${word}»`,
      match: word,
      why: `Словарь hunspell (${dict}) не распознал словоформу.`,
      replace_with: "Проверьте орфографию слова или добавьте термин в личный словарь.",
    };
  });
}

function runVale(absPath, displayPath) {
  if (!absPath || !fs.existsSync(absPath)) return [];
  const res = spawnSync("vale", ["--output=JSON", absPath], { encoding: "utf8", timeout: 5000 });
  if (res.error || !res.stdout) return [];
  try {
    const data = JSON.parse(res.stdout);
    const items = data[absPath] || Object.values(data)[0] || [];
    return items.slice(0, 30).map((item) => ({
      path: displayPath,
      line: Math.max(1, Number(item.Line) || 1),
      level: String(item.Severity || "").toLowerCase() === "error" ? "ERROR" : "WARN",
      rule_id: `vale-${String(item.Check || "rule").toLowerCase().replace(/[^a-z0-9_.-]+/g, "-")}`,
      message: `[Vale] ${item.Message}`,
      match: String(item.Match || ""),
      why: `Правило подключённого стиля Vale (${item.Check || "vale"}).`,
      replace_with: "",
    }));
  } catch {
    return [];
  }
}

function runMarkdownlint(absPath, displayPath) {
  if (!absPath || !fs.existsSync(absPath)) return [];
  const bin = commandExists("markdownlint") ? "markdownlint" : (commandExists("markdownlint-cli2") ? "markdownlint-cli2" : null);
  if (!bin) return [];
  const res = spawnSync(bin, ["--json", absPath], { encoding: "utf8", timeout: 5000 });
  const payloadStr = (res.stderr || res.stdout || "").trim();
  if (!payloadStr) return [];
  try {
    const items = JSON.parse(payloadStr);
    if (!Array.isArray(items)) return [];
    return items.slice(0, 30).map((it) => ({
      path: displayPath,
      line: Math.max(1, Number(it.lineNumber) || 1),
      level: "WARN",
      rule_id: `mdl-${String((it.ruleNames && it.ruleNames[0]) || "md").toLowerCase()}`,
      message: `[markdownlint] ${it.ruleDescription || "Нарушение разметки Markdown"}`,
      match: String(it.errorContext || ""),
      why: "Структурное правило подключённого markdownlint.",
      replace_with: "",
    }));
  } catch {
    return [];
  }
}

/**
 * Запускает все включённые внешние коннекторы без конфликта с ядром.
 * @param {{ text: string, absPath?: string | null, displayPath?: string, integrations?: Record<string, any> }} opts
 */
export async function runIntegrationsAsync({ text, absPath = null, displayPath = "<stdin>", integrations = {} }) {
  const norm = normalizeIntegrations(integrations);
  const out = [];
  if (norm.languagetool.enabled) out.push(...(await runLanguageTool(text, displayPath, norm.languagetool)));
  if (norm.yaspeller.enabled) out.push(...runYaspeller(text, displayPath));
  if (norm.hunspell.enabled) out.push(...runHunspell(text, displayPath, norm.hunspell));
  if (norm.vale.enabled && absPath) out.push(...runVale(absPath, displayPath));
  if (norm.markdownlint.enabled && absPath) out.push(...runMarkdownlint(absPath, displayPath));
  return out;
}
