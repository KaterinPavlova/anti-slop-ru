// @ts-check
import fs from "node:fs";
import path from "node:path";

import { ConfigError, PROFILES, SKIP_DIRS, SUPPORTED_EXTS } from "../config/schema.mjs";
import { parseFrontmatterWithLists } from "../extractors/frontmatter.mjs";
import { LINK_URL_ONLY_RX, MD_IMAGE_RX } from "../extractors/markdown.mjs";
import { UNAMBIGUOUS_E_FOR_YO_RX, YO_PROPER_NOUN_RX, YO_SURNAME_RX, YO_WORD_RX, checkText } from "./checkers.mjs";
import { DEFAULT_RULES_DIR, loadRules } from "./regex.mjs";
import { analyzeText } from "./shape.mjs";

function collectDocs(inputPath) {
  const resolved = path.resolve(inputPath);
  if (!fs.existsSync(resolved)) throw new ConfigError(`Путь к корпусу эталонов не найден: ${inputPath}`);
  const out = [];
  const walk = (baseDir, dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(baseDir, full).split(path.sep);
      if (rel.some((p) => SKIP_DIRS.has(p))) continue;
      if (entry.isDirectory()) walk(baseDir, full);
      else if (entry.isFile() && SUPPORTED_EXTS.has(path.extname(entry.name).toLowerCase())) out.push(full);
    }
  };
  if (fs.statSync(resolved).isDirectory()) walk(resolved, resolved);
  else out.push(resolved);
  return out;
}

/**
 * Автоматически анализирует корпус текстов пользователя и подбирает настройки .antislop.json.
 * @param {{ corpusPath: string, profile?: string, outPath?: string | null, write?: boolean, packs?: string[] | null }} opts
 */
export function initConfigFromCorpus({ corpusPath, profile = "article", outPath = null, write = false, packs = null }) {
  if (!(profile in PROFILES)) {
    throw new ConfigError(`Неизвестный профиль ${JSON.stringify(profile)}: выберите ${Object.keys(PROFILES).join(", ")}.`);
  }
  const files = collectDocs(corpusPath);
  if (!files.length) throw new ConfigError(`В "${corpusPath}" не найдено поддерживаемых текстовых файлов.`);

  let yoCount = 0;
  let eCount = 0;
  let doubleDashCount = 0;
  let emDashCount = 0;
  let hasQuotes = false;
  let listPeriods = 0;
  let listNoPeriods = 0;
  const shapes = [];
  const ruleFileHits = new Map();
  const ruleTotalHits = new Map();
  const matchedTermsByRule = new Map();

  const rules = loadRules(DEFAULT_RULES_DIR, null, packs ? new Set(packs) : null);

  for (const fp of files) {
    const raw = fs.readFileSync(fp, "utf8");
    const sh = analyzeText(raw, { path: fp });
    if (sh.words > 0) shapes.push(sh);

    const rawLines = raw.replace(/^\ufeff/, "").split(/\r\n|\r|\n/);
    const [, bodyStart] = parseFrontmatterWithLists(rawLines);
    const bodyText = rawLines.slice(bodyStart).join("\n");
    const noCode = bodyText.replace(/```[\s\S]*?```/g, " ").replace(/`[^`\n]+`/g, " ").replace(/https?:\/\/\S+/g, " ");
    for (const yw of noCode.match(YO_WORD_RX) || []) {
      if (!YO_PROPER_NOUN_RX.test(yw) && !YO_SURNAME_RX.test(yw)) yoCount++;
    }
    eCount += (noCode.match(UNAMBIGUOUS_E_FOR_YO_RX) || []).length;
    doubleDashCount += (noCode.match(/\S[ \t]+--[ \t]+\S/g) || []).length;
    emDashCount += (noCode.match(/\S[ \t]+—[ \t]+\S/g) || []).length;
    if (/^\s*>/m.test(noCode)) hasQuotes = true;

    for (const line of noCode.split(/\r?\n/)) {
      if (/^\s*(?:[-*+]|\d+\.)\s+/.test(line)) {
        const trim = line.replace(MD_IMAGE_RX, "").replace(LINK_URL_ONLY_RX, "]").trimEnd();
        if (/[.:?!]$/.test(trim)) listPeriods++;
        else listNoPeriods++;
      }
    }

    const findings = checkText(raw, { path: fp, rules, profile, yoMode: "ignore", semicolonMode: "ignore", listsMode: "ignore" });
    const seenInFile = new Set();
    for (const f of findings) {
      if (f.rule_id.startsWith("artifact-") || f.rule_id.startsWith("md-")) continue;
      ruleTotalHits.set(f.rule_id, (ruleTotalHits.get(f.rule_id) || 0) + 1);
      if (!seenInFile.has(f.rule_id)) {
        seenInFile.add(f.rule_id);
        ruleFileHits.set(f.rule_id, (ruleFileHits.get(f.rule_id) || 0) + 1);
      }
      if (!matchedTermsByRule.has(f.rule_id)) matchedTermsByRule.set(f.rule_id, new Map());
      const mMap = matchedTermsByRule.get(f.rule_id);
      const term = String(f.match || "").toLowerCase().trim();
      if (term) mMap.set(term, (mMap.get(term) || 0) + 1);
    }
  }

  let detectedYo = "mixed";
  if (yoCount === 0 && eCount > 0) detectedYo = "forbid";
  else if (yoCount > 0 && eCount === 0) detectedYo = "require";
  else if (profile === "social" && yoCount === 0 && eCount === 0) detectedYo = "ignore";

  const detectedSemi = PROFILES[profile].semicolon;
  let detectedLists = PROFILES[profile].lists;
  if (listPeriods === 0 && listNoPeriods >= 3) detectedLists = "no-period";
  else if (listNoPeriods === 0 && listPeriods >= 3) detectedLists = "sentences";

  // Если правило срабатывает >= 50% эталонов (или >= 2 раз в корпусе из 1 файла) — предлагаем ignore_rules
  const minRepeat = files.length === 1 ? 2 : Math.max(2, Math.ceil(files.length * 0.5));
  const suggestedIgnoreRules = [];
  const suggestedIgnoreWords = [];
  const hitCounts = files.length === 1 ? ruleTotalHits : ruleFileHits;
  for (const [rid, cnt] of hitCounts.entries()) {
    if (cnt >= minRepeat) {
      const mMap = matchedTermsByRule.get(rid);
      const repeatedTerm = mMap ? [...mMap.entries()].find(([, tc]) => tc >= minRepeat) : null;
      if (repeatedTerm && rid.startsWith("slop-empty")) {
        suggestedIgnoreWords.push(repeatedTerm[0]);
      } else if (!rid.startsWith("gram-")) {
        suggestedIgnoreRules.push(rid);
      }
    }
  }

  const avgMeanWords = shapes.length
    ? Math.round((shapes.reduce((a, s) => a + s.mean_words, 0) / shapes.length) * 10) / 10
    : 0;
  const avgP90Words = shapes.length
    ? Math.round(shapes.reduce((a, s) => a + s.p90_words, 0) / shapes.length)
    : 0;

  const config = {
    profile,
    yo: detectedYo,
    semicolon: detectedSemi,
    lists: detectedLists,
    ...(doubleDashCount >= 3 && emDashCount === 0 ? { keep_double_dash: true } : {}),
    ignore_quotes: hasQuotes,
    ignore_words: [...new Set(suggestedIgnoreWords)].sort(),
    ignore_rules: [...new Set(suggestedIgnoreRules)].sort(),
    custom_rules: [],
  };

  let writtenPath = null;
  if (write) {
    const dst = outPath
      ? path.resolve(outPath)
      : path.join(fs.statSync(path.resolve(corpusPath)).isDirectory() ? path.resolve(corpusPath) : path.dirname(path.resolve(corpusPath)), ".antislop.json");
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, JSON.stringify(config, null, 2) + "\n", "utf8");
    writtenPath = dst;
  }

  return {
    analyzed_files: files.length,
    written_path: writtenPath,
    telemetry: {
      yo_words: yoCount,
      unambiguous_e_words: eCount,
      list_items_with_period: listPeriods,
      list_items_without_period: listNoPeriods,
      avg_sentence_words: avgMeanWords,
      avg_p90_words: avgP90Words,
    },
    config,
  };
}
