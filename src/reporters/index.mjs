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

/**
 * Форматирует отчет проверки в text, json, sarif или github annotations.
 * @param {{
 *   profile: string,
 *   findings: Array<Record<string, any>>,
 *   errors: number,
 *   warnings: number,
 *   score?: { value: number, band: string, errors: number, warnings: number, words: number } | null,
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
    explain = false,
    series = null,
    recommendations = [],
    fixed = [],
    version = PKG_VERSION,
  } = data;

  if (format === "score") {
    return score ? `${score.value}/100 (${score.band})` : "0/100 (нет сигналов)";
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
    if (series) out.series = series;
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
    const scoreSuffix = score ? ` | slop-score ${score.value}/100 (${score.band})` : "";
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
  const scoreSuffix = score ? ` · slop-score ${score.value}/100 (${score.band})` : "";
  lines.push(`anti-slop-ru (${profile}): ${errors} ERROR, ${warnings} WARN${scoreSuffix}`);
  if (recommendations && recommendations.length) {
    lines.push("");
    for (const rec of recommendations.slice(0, 2)) {
      lines.push(`Рекомендация (${rec.id}): ${rec.reason} Подключить: ${rec.command}`);
    }
  }
  return lines.join("\n");
}
