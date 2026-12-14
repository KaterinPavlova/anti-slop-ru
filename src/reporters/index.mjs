// @ts-check
import fs from "node:fs";
import path from "node:path";

import { REPO_ROOT } from "../engine/regex.mjs";

const PKG_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")).version || "0.3.0";
  } catch {
    return "0.3.0";
  }
})();

function pluralRu(n, one, few, many) {
  const abs = Math.abs(n) % 100;
  const mod10 = abs % 10;
  if (abs >= 11 && abs <= 19) return many;
  if (mod10 === 1) return one;
  if (mod10 >= 2 && mod10 <= 4) return few;
  return many;
}

function sortPacksForDisplay(packs) {
  return [...(packs || [])].sort((a, b) => (a === "core" ? -1 : b === "core" ? 1 : a.localeCompare(b)));
}

/**
 * Форматирует отчет проверки в text, json, sarif или github annotations.
 * @param {{
 *   profile: string,
 *   findings: Array<Record<string, any>>,
 *   errors: number,
 *   warnings: number,
 *   score?: { value: number, band: string, errors: number, warnings: number, words: number } | null,
 *   coverage?: { rules: number, packs: string[], categories?: string[], mode?: string } | null,
 *   handoff?: Record<string, any> | null,
 *   showHandoffText?: boolean,
 *   explain?: boolean,
 *   series?: Record<string, any> | null,
 *   recommendations?: Array<{ id: string, title: string, reason: string, command: string }>,
 *   fixed?: Array<{ path: string, changed: boolean, changes: Array<{ line: number, before: string, after: string }> }>,
 *   version?: string,
 * }} data
 * @param {"text" | "json" | "sarif" | "github" | "score"} format
 * @returns {string}
 */
export function formatReport(data, format = "text") {
  const {
    profile,
    findings,
    errors,
    warnings,
    score = null,
    coverage = null,
    handoff = null,
    showHandoffText = false,
    explain = false,
    series = null,
    recommendations = [],
    fixed = [],
    version = PKG_VERSION,
  } = data;

  if (format === "score") {
    if (!score || score.value === 0) return "0/100 (механика: 0 совпадений, смысл не проверен)";
    return `${score.value}/100 (${score.band})`;
  }

  if (format === "json") {
    /** @type {Record<string, any>} */
    const out = {
      schemaVersion: 1,
      profile,
      errors,
      warnings,
      findings,
    };
    if (score) out.score = score;
    if (coverage) out.coverage = coverage;
    if (series) out.series = series;
    if (handoff) out.handoff = handoff;
    if (fixed && fixed.length) out.fixed = fixed;
    if (recommendations && recommendations.length) out.recommendations = recommendations;
    return JSON.stringify(out, null, 2);
  }

  if (format === "github") {
    const lines = findings.map((f) => {
      const cmd = f.level === "ERROR" ? "::error" : "::warning";
      const file = String(f.path || "<stdin>").replace(/,/g, "%2C");
      const line = f.line || 1;
      const msg = `[${f.rule_id}] ${f.message}${f.replace_with ? ` — ${f.replace_with}` : ""}`
        .replace(/%/g, "%25")
        .replace(/\r/g, "%0D")
        .replace(/\n/g, "%0A");
      return `${cmd} file=${file},line=${line},title=${f.rule_id}::${msg}`;
    });
    if (series && !series.ok) {
      for (const op of series.repeated_openers || []) {
        lines.push(`::warning title=series-opener::Повторяющийся зачин «${op.phrase}» (${op.count}x): ${op.paths.join(", ")}`);
      }
      for (const cl of series.repeated_closers || []) {
        lines.push(`::warning title=series-closer::Повторяющийся финал «${cl.phrase}» (${cl.count}x): ${cl.paths.join(", ")}`);
      }
    }
    const scoreSuffix = score && score.value > 0
      ? ` | механика слопа: ${score.value}/100 (${score.band})`
      : " | механика слопа: 0 совпадений (смысл и факты не проверены)";
    lines.push(`anti-slop-ru (${profile}): ${errors} ERROR, ${warnings} WARN${scoreSuffix}`);
    return lines.join("\n");
  }

  if (format === "sarif") {
    const ruleMap = new Map();
    for (const f of findings) {
      if (!ruleMap.has(f.rule_id)) {
        ruleMap.set(f.rule_id, {
          id: f.rule_id,
          name: f.rule_id,
          shortDescription: { text: f.rule_id },
          fullDescription: { text: f.why || f.message || f.rule_id },
          defaultConfiguration: { level: f.level === "ERROR" ? "error" : "warning" },
        });
      }
    }
    const sarif = {
      $schema: "https://json.schemastore.org/sarif-2.1.0.json",
      version: "2.1.0",
      runs: [
        {
          tool: {
            driver: {
              name: "anti-slop-ru",
              version,
              rules: [...ruleMap.values()],
            },
          },
          results: findings.map((f) => ({
            ruleId: f.rule_id,
            level: f.level === "ERROR" ? "error" : "warning",
            message: { text: f.why ? `${f.message}. ${f.replace_with || f.why}` : f.message },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: String(f.path || "<stdin>").replace(/\\/g, "/") },
                  region: { startLine: Math.max(1, Number(f.line) || 1) },
                },
              },
            ],
          })),
        },
      ],
    };
    return JSON.stringify(sarif, null, 2);
  }

  const lines = [];
  for (const f of findings) {
    lines.push(`${f.level} ${f.path}:${f.line}: [${f.rule_id}] ${f.message}`);
    if (explain) {
      if (f.why) lines.push(`  Почему: ${f.why}`);
      if (f.replace_with) lines.push(`  Замена: ${f.replace_with}`);
    }
  }
  if (series && !series.ok) {
    for (const op of series.repeated_openers || []) {
      lines.push(`WARN [series-repeated-opener] зачин «${op.phrase}» повторяется в ${op.count} файлах: ${op.paths.join(", ")}`);
    }
    for (const cl of series.repeated_closers || []) {
      lines.push(`WARN [series-repeated-closer] финал «${cl.phrase}» повторяется в ${cl.count} файлах: ${cl.paths.join(", ")}`);
    }
  }
  if (findings.length > 0) {
    const groups = new Map();
    for (const f of findings) {
      const rid = String(f?.rule_id || "");
      let label = "слоп и стиль";
      if (rid.startsWith("typo-") || rid.startsWith("md-") || rid === "social-max-chars") label = "типографика и разметка";
      else if (rid.startsWith("artifact-")) label = "артефакты";
      else if (rid.startsWith("gram-") || rid === "calque-punctuation") label = "грамматика";
      else if (/^(?:lt-|yaspeller|hunspell|vale|markdownlint)/.test(rid)) label = "внешние линтеры";
      groups.set(label, (groups.get(label) || 0) + 1);
    }
    const breakdown = [...groups.entries()].map(([k, v]) => `${k}: ${v}`).join(", ");
    lines.push(`Мест для проверки: ${findings.length} (${breakdown})`);
  }
  if (score) {
    const ruleLabel = coverage ? `${coverage.rules} ${pluralRu(coverage.rules, "правило", "правила", "правил")}` : "";
    if (score.value > 0) {
      const covNote = coverage ? `; ${ruleLabel}` : "";
      lines.push(`anti-slop-ru (${profile}): ${errors} ERROR, ${warnings} WARN · индекс механики: ${score.value}/100 (${score.band}${covNote})`);
    } else {
      const orderedPacks = sortPacksForDisplay(coverage?.packs);
      const covPacks = orderedPacks.length ? `: ${orderedPacks.join(", ")}` : "";
      const covNote = coverage ? ` (${ruleLabel}${covPacks})` : "";
      lines.push(`anti-slop-ru (${profile}): ${errors} ERROR, ${warnings} WARN · механика слопа: 0 совпадений${covNote} — смысл и факты не проверены`);
    }
  } else {
    lines.push(`anti-slop-ru (${profile}): ${errors} ERROR, ${warnings} WARN`);
  }
  if (handoff && showHandoffText) {
    const hs = handoff.hotspots || {};
    const fmtLoc = (item) => (item.path === "<stdin>" ? `L${item.line}` : `${path.basename(item.path)}:L${item.line}`);
    const riskParts = [];
    if (hs.long_sentences_count) {
      const refs = (hs.long_sentences || []).slice(0, 3).map((x) => `${fmtLoc(x)} [${x.words} сл.]`).join(", ");
      riskParts.push(`длинные фразы (>=32 сл.): ${hs.long_sentences_count} (${refs})`);
    }
    if (hs.tables_count) {
      const refs = (hs.tables || []).slice(0, 4).map(fmtLoc).join(", ");
      riskParts.push(`таблицы: ${hs.tables_count} (${refs})`);
    }
    if (hs.fact_lines_count) {
      const refs = (hs.fact_lines || []).slice(0, 5).map(fmtLoc).join(", ");
      const linesWord = pluralRu(hs.fact_lines_count, "строка", "строки", "строк");
      riskParts.push(`цифры/цены/даты: ${hs.fact_lines_count} ${linesWord} (${refs})`);
    }
    if (hs.shape_alerts_count) {
      const refs = (hs.shape_alerts || []).slice(0, 3).map((a) => `${path.basename(a.path)} (${a.flags.join(", ")})`).join(", ");
      riskParts.push(`сложность: ${refs}`);
    }
    if (hs.tautologies_count) {
      const pairs = (hs.tautologies || []).slice(0, 3).map((t) => `«${t.words[0]}/${t.words[1]}»`).join(", ");
      riskParts.push(`тавтологии: ${hs.tautologies_count} (${pairs})`);
    }
    if (hs.series_repeats) {
      const op = (hs.series_repeats.repeated_openers || []).length;
      const cl = (hs.series_repeats.repeated_closers || []).length;
      riskParts.push(`повторы серии: зачины ${op}, финалы ${cl}`);
    }
    lines.push(`На допроверку модели (${handoff.skill}):`);
    lines.push(
      riskParts.length
        ? `  - Зоны риска: ${riskParts.join("; ")}`
        : "  - Зоны риска: аномалий разметки и ритма не найдено — проверьте смысл и факты по чек-листу",
    );
    if (Array.isArray(handoff.blind_spots) && handoff.blind_spots.length) {
      lines.push(`  - Слепые зоны: ${handoff.blind_spots.join("; ")}`);
    }
  }
  if (recommendations && recommendations.length) {
    lines.push("");
    for (const rec of recommendations.slice(0, 2)) {
      lines.push(`Рекомендация (${rec.id}): ${rec.reason} Подключить: ${rec.command}`);
    }
  }
  return lines.join("\n");
}
