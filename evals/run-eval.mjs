#!/usr/bin/env node
// @ts-check
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { DEFAULT_RULES_DIR, REPO_ROOT, loadRules } from "../src/index.mjs";
import { gradeAuditBundle, gradeBundle } from "./grade.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TASKS_PATH = path.join(__dirname, "tasks.json");
const AUDIT_TASKS_PATH = path.join(__dirname, "audit-tasks.json");

function loadSkillBodies(skillNames) {
  return skillNames
    .map((name) => {
      const skillDir = path.join(REPO_ROOT, "skills", name);
      const p = path.join(skillDir, "SKILL.md");
      const parts = [];
      if (fs.existsSync(p)) parts.push(fs.readFileSync(p, "utf8"));
      const refsDir = path.join(skillDir, "references");
      if (fs.existsSync(refsDir)) {
        for (const entry of fs.readdirSync(refsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
          if (entry.isFile() && entry.name.endsWith(".md")) {
            parts.push(fs.readFileSync(path.join(refsDir, entry.name), "utf8"));
          }
        }
      }
      return parts.join("\n\n");
    })
    .filter(Boolean)
    .join("\n\n---\n\n");
}

function runModelPrompt(runner, prompt) {
  if (runner === "claude") {
    const res = spawnSync("claude", ["-p", prompt], { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
    if (res.status !== 0) throw new Error(`claude CLI error: ${res.stderr || res.status}`);
    return (res.stdout || "").trim();
  }
  if (runner === "codex") {
    const res = spawnSync("codex", ["exec", prompt], { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
    if (res.status !== 0) throw new Error(`codex CLI error: ${res.stderr || res.status}`);
    return (res.stdout || "").trim();
  }
  throw new Error(`Неизвестный runner "${runner}": выберите claude или codex.`);
}

function main(argv = process.argv.slice(2)) {
  const runnerIdx = argv.indexOf("--runner");
  const runner = runnerIdx >= 0 ? argv[runnerIdx + 1] : "claude";
  const modeIdx = argv.indexOf("--mode");
  const mode = modeIdx >= 0 ? argv[modeIdx + 1] : "fix";
  if (!["fix", "audit"].includes(mode)) {
    throw new Error(`Неизвестный --mode=${JSON.stringify(mode)}: выберите fix или audit.`);
  }
  const dryRun = argv.includes("--dry-run");
  const tasks = JSON.parse(fs.readFileSync(mode === "audit" ? AUDIT_TASKS_PATH : TASKS_PATH, "utf8"));
  const rules = loadRules(DEFAULT_RULES_DIR, null, new Set(["all"]));

  if (dryRun) {
    console.log(
      JSON.stringify(
        {
          mode: `dry-run:${mode}`,
          runner,
          tasks: tasks.map((t) => ({ id: t.id, skills: t.skills, profile: t.profile, packs: t.packs || [] })),
        },
        null,
        2,
      ),
    );
    return 0;
  }

  const baselineOutputs = {};
  const treatmentOutputs = {};

  for (const task of tasks) {
    const basePrompt = mode === "audit"
      ? `Проведи аудит готового текста (режим ${task.profile}). Перечисли найденные дефекты и заверши отчёт вердиктом PASS, PASS WITH NOTES или BLOCKED.\n\nТекст:\n${task.source}${task.editedCandidate ? `\n\nОтредактированный вариант:\n${task.editedCandidate}` : ""}`
      : `${task.prompt}\n\nВерни только итоговый текст без пояснений.\n\nИсходник:\n${task.source}`;
    const skillContext = loadSkillBodies(task.skills || ["anti-slop"]);
    const treatPrompt = mode === "audit"
      ? `Ты проводишь аудит готового текста после пишущего агента. Следуй правилам скиллов:\n${skillContext}\n\nЗадача:\n${basePrompt}`
      : `Ты проводишь ревью готового текста после пишущего агента. Следуй правилам скиллов:\n${skillContext}\n\nЗадача:\n${basePrompt}`;
    baselineOutputs[task.id] = runModelPrompt(runner, basePrompt);
    treatmentOutputs[task.id] = runModelPrompt(runner, treatPrompt);
  }

  const grader = mode === "audit" ? gradeAuditBundle : gradeBundle;
  const baseline = grader(tasks, baselineOutputs, rules);
  const treatment = grader(tasks, treatmentOutputs, rules);
  console.log(JSON.stringify({ runner, mode, baseline, treatment, deltaPassRate: treatment.passRate - baseline.passRate }, null, 2));
  return 0;
}

if (fs.realpathSync(process.argv[1] || "") === fs.realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = main();
}
