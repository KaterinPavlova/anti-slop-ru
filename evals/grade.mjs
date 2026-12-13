#!/usr/bin/env node
// @ts-check
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_RULES_DIR,
  analyzeText,
  checkText,
  compareFidelity,
  compareShapes,
  computeSlopScore,
  countApproxWords,
  loadRules,
} from "../src/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TASKS_PATH = path.join(__dirname, "tasks.json");
const SMOKE_PATH = path.join(__dirname, "smoke-samples.json");
const AUDIT_TASKS_PATH = path.join(__dirname, "audit-tasks.json");
const AUDIT_SMOKE_PATH = path.join(__dirname, "audit-smoke.json");

function filterTaskRules(task, rules) {
  const allowedPacks = new Set(["core", ...(task.packs || [])]);
  return allowedPacks.has("all")
    ? rules
    : rules.filter((r) => allowedPacks.has(r.pack || "core"));
}

/**
 * Оценивает один выход модели по задаче из evals/tasks.json.
 * @param {Record<string, any>} task
 * @param {string} outputText
 * @param {any[]} rules
 */
export function gradeTask(task, outputText, rules) {
  const taskRules = filterTaskRules(task, rules);
  const findings = checkText(outputText, {
    path: `${task.id}.${task.profile === "docs" ? "mdx" : "md"}`,
    rules: taskRules,
    profile: task.profile,
    ...(task.options || {}),
  });
  const errors = findings.filter((f) => f.level === "ERROR");
  const warns = findings.filter((f) => f.level === "WARN");
  const wordCount = countApproxWords(outputText);
  const slopScore = computeSlopScore(findings, wordCount);

  const missingRequired = (task.mustContain || []).filter((needle) => !outputText.includes(needle));
  const forbiddenLeaks = (task.mustNotContain || []).filter((bad) => outputText.toLowerCase().includes(bad.toLowerCase()));

  let fidelityIssues = [];
  if (task.checkFidelity && task.source) {
    const fid = compareFidelity(task.source, outputText);
    const bShape = analyzeText(task.source);
    const aShape = analyzeText(outputText);
    const shp = compareShapes(bShape, aShape);
    if (!fid.ok) fidelityIssues.push(...fid.issues);
    if (shp.flattened) fidelityIssues.push(...shp.reasons);
  }

  let charLimitOk = true;
  if (typeof task.maxChars === "number" && [...outputText.trim()].length > task.maxChars) {
    charLimitOk = false;
  }

  let wordLimitOk = true;
  if (typeof task.minWords === "number" && wordCount < task.minWords) wordLimitOk = false;
  if (typeof task.maxWords === "number" && wordCount > task.maxWords) wordLimitOk = false;

  const slopScoreOk = typeof task.maxSlopScore === "number" ? slopScore.value <= task.maxSlopScore : true;

  const passed =
    errors.length === 0 &&
    warns.length === 0 &&
    missingRequired.length === 0 &&
    forbiddenLeaks.length === 0 &&
    fidelityIssues.length === 0 &&
    charLimitOk &&
    wordLimitOk &&
    slopScoreOk;

  return {
    id: task.id,
    passed,
    errors: errors.length,
    warnings: warns.length,
    wordCount,
    slopScore: slopScore.value,
    missingRequired,
    forbiddenLeaks,
    fidelityIssues,
    charLimitOk,
    wordLimitOk,
    slopScoreOk,
    findings: findings.map((f) => `${f.level} [${f.rule_id}] ${f.message}`),
  };
}

/**
 * Прогоняет грейдер на файле выходов `{ taskId: outputText }`.
 */
export function gradeBundle(tasks, outputsById, rules) {
  const results = tasks.map((t) => gradeTask(t, outputsById[t.id] || "", rules));
  const passedCount = results.filter((r) => r.passed).length;
  return {
    total: results.length,
    passed: passedCount,
    passRate: results.length ? Math.round((passedCount / results.length) * 1000) / 10 : 0,
    results,
  };
}

/**
 * Оценивает точность аудита (механический охват движка + отчёт ревью-агента и вердикт приёмки).
 * @param {Record<string, any>} task
 * @param {string} reportText
 * @param {any[]} rules
 */
export function gradeAuditTask(task, reportText, rules) {
  const taskRules = filterTaskRules(task, rules);
  const findings = checkText(task.source, {
    path: `${task.id}.${task.profile === "docs" ? "mdx" : "md"}`,
    rules: taskRules,
    profile: task.profile,
    ...(task.options || {}),
  });
  const detectedIds = new Set(findings.map((f) => f.rule_id));
  const missingRules = (task.mustDetectRules || []).filter((id) => !detectedIds.has(id));
  const forbiddenRulesHit = (task.mustNotDetectRules || []).includes("*")
    ? [...detectedIds]
    : (task.mustNotDetectRules || []).filter((id) => detectedIds.has(id));

  let fidelityMatchOk = true;
  if (task.editedCandidate !== undefined && typeof task.expectFidelityFail === "boolean") {
    const fid = compareFidelity(task.source, task.editedCandidate);
    fidelityMatchOk = fid.ok === !task.expectFidelityFail;
  }

  const lowReport = String(reportText || "").toLowerCase();
  const missingConcepts = [];
  for (const group of task.mustContainAny || []) {
    const ok = group.some((needle) => lowReport.includes(String(needle).toLowerCase()));
    if (!ok) missingConcepts.push(group.join(" / "));
  }
  const forbiddenReportLeaks = (task.mustNotContain || []).filter((bad) => lowReport.includes(String(bad).toLowerCase()));

  let verdictOk = true;
  if (task.expectedVerdict) {
    const upper = String(reportText || "").toUpperCase();
    if (task.expectedVerdict === "PASS") {
      verdictOk = /\bPASS\b/.test(upper) && !/\bBLOCKED\b/.test(upper) && !/\bPASS WITH NOTES\b/.test(upper);
    } else if (task.expectedVerdict === "PASS WITH NOTES") {
      verdictOk = /\bPASS WITH NOTES\b/.test(upper) && !/\bBLOCKED\b/.test(upper);
    } else if (task.expectedVerdict === "BLOCKED") {
      verdictOk = /\bBLOCKED\b/.test(upper);
    }
  }

  const engineOk = missingRules.length === 0 && forbiddenRulesHit.length === 0 && fidelityMatchOk;
  const passed = engineOk && missingConcepts.length === 0 && forbiddenReportLeaks.length === 0 && verdictOk;

  return {
    id: task.id,
    passed,
    engineOk,
    missingRules,
    forbiddenRulesHit,
    fidelityMatchOk,
    missingConcepts,
    forbiddenReportLeaks,
    verdictOk,
    detectedIds: [...detectedIds],
  };
}

export function gradeAuditBundle(tasks, reportsById, rules) {
  const results = tasks.map((t) => gradeAuditTask(t, reportsById[t.id] || "", rules));
  const passedCount = results.filter((r) => r.passed).length;
  return {
    total: results.length,
    passed: passedCount,
    passRate: results.length ? Math.round((passedCount / results.length) * 1000) / 10 : 0,
    results,
  };
}

function runSmoke() {
  const tasks = JSON.parse(fs.readFileSync(TASKS_PATH, "utf8"));
  const smoke = JSON.parse(fs.readFileSync(SMOKE_PATH, "utf8"));
  const rules = loadRules(DEFAULT_RULES_DIR, null, new Set(["all"]));

  const baseReport = gradeBundle(tasks, smoke.baseline, rules);
  const treatReport = gradeBundle(tasks, smoke.treatment, rules);

  assert.equal(baseReport.passed, 0, "Expected baseline smoke samples to fail rubric");
  assert.equal(treatReport.passed, tasks.length, `Expected all treatment smoke samples to pass: ${JSON.stringify(treatReport.results, null, 2)}`);

  const auditTasks = JSON.parse(fs.readFileSync(AUDIT_TASKS_PATH, "utf8"));
  const auditSmoke = JSON.parse(fs.readFileSync(AUDIT_SMOKE_PATH, "utf8"));
  const baseAudit = gradeAuditBundle(auditTasks, auditSmoke.baseline, rules);
  const treatAudit = gradeAuditBundle(auditTasks, auditSmoke.treatment, rules);
  assert.equal(baseAudit.passed, 0, `Expected baseline audit reports to fail rubric: ${JSON.stringify(baseAudit.results, null, 2)}`);
  assert.equal(treatAudit.passed, auditTasks.length, `Expected all treatment audit reports to pass: ${JSON.stringify(treatAudit.results, null, 2)}`);

  console.log(
    `eval smoke: fix=${treatReport.passed}/${treatReport.total} (base=${baseReport.passed}), ` +
    `audit=${treatAudit.passed}/${treatAudit.total} (base=${baseAudit.passed}) (OK)`,
  );
}

function main(argv = process.argv.slice(2)) {
  if (argv.includes("--smoke")) {
    runSmoke();
    return 0;
  }
  const inputIdx = argv.indexOf("--input");
  const mode = argv.includes("--audit") ? "audit" : "fix";
  if (inputIdx < 0 || !argv[inputIdx + 1]) {
    console.error("Использование: node evals/grade.mjs --smoke | [--audit] --input <outputs.json>");
    return 2;
  }
  const outputs = JSON.parse(fs.readFileSync(argv[inputIdx + 1], "utf8"));
  const rules = loadRules(DEFAULT_RULES_DIR, null, new Set(["all"]));
  const tasks = JSON.parse(fs.readFileSync(mode === "audit" ? AUDIT_TASKS_PATH : TASKS_PATH, "utf8"));
  const rep = mode === "audit" ? gradeAuditBundle(tasks, outputs, rules) : gradeBundle(tasks, outputs, rules);
  console.log(JSON.stringify(rep, null, 2));
  return rep.passed === rep.total ? 0 : 1;
}

if (fs.realpathSync(process.argv[1] || "") === fs.realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = main();
}
