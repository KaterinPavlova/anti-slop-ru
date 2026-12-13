import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { scanRepo, scanText } from "../scripts/check-repo-hygiene.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SKIP_DIRS = new Set([".git", ".venv", "__pycache__", ".pytest_cache", "node_modules", "dist", "build"]);
const VENDOR_NEUTRAL_RX = /(?:gramax|gram\.ax)/i;
const VENDOR_ALLOWED_FILES = new Set(["README.md"]);
const CODE_FENCE_RX = /```[\s\S]*?```/g;
const INLINE_CODE_RX = /(`+).+?\1/g;
const LINK_RX = /(?<!!)\[[^\]]+\]\(([^)#?\s]+)(?:[#?][^)]*)?\)/g;

function walkAll(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkAll(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

test("repo has no private leaks, vendor mentions outside README, or broken skill/markdown links", () => {
  const findings = scanRepo(ROOT, { checkGit: true });
  assert.deepEqual(findings, [], findings.join("\n"));

  const selfReal = fs.realpathSync(fileURLToPath(import.meta.url));
  const hygieneReal = fs.realpathSync(path.join(ROOT, "scripts", "check-repo-hygiene.mjs"));

  for (const filePath of walkAll(ROOT)) {
    const resolved = fs.realpathSync(filePath);
    if (resolved === selfReal || resolved === hygieneReal) continue;
    const relPosix = path.relative(ROOT, filePath).replace(/\\/g, "/");
    if (VENDOR_ALLOWED_FILES.has(relPosix)) continue;
    const buf = fs.readFileSync(filePath);
    if (buf.includes(0)) continue;
    const lines = buf.toString("utf8").split(/\r?\n/);
    lines.forEach((line, idx) => {
      assert.equal(VENDOR_NEUTRAL_RX.test(line), false, `Продуктовая привязка в ${relPosix}:${idx + 1}: ${line}`);
    });
  }

  // Zero private tags/profiles or deleted MCP remnants in public docs/skills/commands/evals
  assert.equal(fs.existsSync(path.join(ROOT, "src", "mcp")), false, "В публичном репо не должно быть src/mcp");
  for (const filePath of walkAll(ROOT)) {
    const relPosix = path.relative(ROOT, filePath).replace(/\\/g, "/");
    if (relPosix.startsWith(".git/") || relPosix.startsWith("tests/")) continue;
    if (!/\.(md|json|mjs|yml)$/i.test(relPosix)) continue;
    const content = fs.readFileSync(filePath, "utf8");
    assert.equal(content.includes("[НУЖЕН ФАКТ]"), false, `Служебный тег [НУЖЕН ФАКТ] в ${relPosix}`);
    assert.equal(/"profile"\s*:\s*"voice"/.test(content), false, `Приватный профиль voice в ${relPosix}`);
  }

  // Plugin manifests and commands
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const claudePlugin = JSON.parse(fs.readFileSync(path.join(ROOT, ".claude-plugin", "plugin.json"), "utf8"));
  const cursorPlugin = JSON.parse(fs.readFileSync(path.join(ROOT, ".cursor-plugin", "plugin.json"), "utf8"));
  const marketplace = JSON.parse(fs.readFileSync(path.join(ROOT, ".claude-plugin", "marketplace.json"), "utf8"));
  const pluginHooks = JSON.parse(fs.readFileSync(path.join(ROOT, "hooks", "hooks.json"), "utf8"));
  assert.equal(claudePlugin.version, pkg.version);
  assert.equal(cursorPlugin.version, pkg.version);
  assert.equal(claudePlugin.name, "anti-slop-ru");
  assert.ok(Array.isArray(marketplace.plugins) && marketplace.plugins.some((p) => p.name === "anti-slop-ru"));
  assert.ok(fs.existsSync(path.join(ROOT, claudePlugin.skills)));
  assert.ok(fs.existsSync(path.join(ROOT, claudePlugin.commands)));
  assert.ok(fs.existsSync(path.join(ROOT, claudePlugin.hooks)));
  const hooksJsonStr = JSON.stringify(pluginHooks);
  assert.ok(hooksJsonStr.includes("${CLAUDE_PLUGIN_ROOT}"));
  assert.equal(/\/Users\/|_npx|mcp/i.test(hooksJsonStr), false);

  assert.equal(fs.existsSync(path.join(ROOT, "commands", "slop-edit.md")), false, "Устаревшая команда slop-edit.md должна быть удалена");
  for (const cmd of ["slop-init.md", "slop-audit.md", "slop-fix.md", "slop-critique.md", "slop-teach.md"]) {
    const cmdPath = path.join(ROOT, "commands", cmd);
    assert.ok(fs.existsSync(cmdPath), `Нет команды ${cmd}`);
    const cmdText = fs.readFileSync(cmdPath, "utf8");
    assert.ok(cmdText.includes("argument-hint:") && cmdText.includes("$ARGUMENTS"), `Команда ${cmd} должна содержать argument-hint и $ARGUMENTS`);
  }

  // Framing check in plugin manifests & docs: post-agent review, no old voice/writing skills
  assert.equal(/калибровка голоса/i.test(claudePlugin.description), false);
  assert.equal(/writing skills/i.test(cursorPlugin.description), false);
  assert.equal(fs.existsSync(path.join(ROOT, "VOICE.md")), false, "В репозитории не должно быть VOICE.md");

  // Skills frontmatter & exact task-based skill directory set
  const skillsDir = path.join(ROOT, "skills");
  const skillDirs = fs
    .readdirSync(skillsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  assert.deepEqual(
    skillDirs,
    ["anti-slop", "reader-critic", "review-article", "review-case", "review-external", "review-site"],
  );
  const evalTasks = JSON.parse(fs.readFileSync(path.join(ROOT, "evals", "tasks.json"), "utf8"));
  for (const task of evalTasks) {
    for (const sk of task.skills || []) {
      assert.ok(skillDirs.includes(sk), `В evals/tasks.json указан несуществующий скилл: ${sk}`);
    }
  }
  for (const name of skillDirs) {
    const skillMd = path.join(skillsDir, name, "SKILL.md");
    assert.ok(fs.existsSync(skillMd), `Нет SKILL.md в ${name}`);
    const content = fs.readFileSync(skillMd, "utf8");
    const m = content.match(/^---\s*\n([\s\S]*?)\n---/);
    assert.ok(m, `Нет YAML frontmatter в ${skillMd}`);
    const nm = m[1].match(/^name:\s*(.+)$/m);
    const dm = m[1].match(/^description:\s*\S/m);
    assert.ok(nm && dm, `Нет name или description в ${skillMd}`);
    assert.equal(nm[1].trim().replace(/^['"]|['"]$/g, ""), name);
  }

  // All markdown relative links resolve
  for (const filePath of walkAll(ROOT)) {
    if (!filePath.endsWith(".md")) continue;
    const raw = fs.readFileSync(filePath, "utf8");
    const cleaned = raw.replace(CODE_FENCE_RX, "").replace(INLINE_CODE_RX, "");
    for (const match of cleaned.matchAll(LINK_RX)) {
      const target = match[1];
      if (/^[a-z]+:\/\//i.test(target) || target.startsWith("mailto:") || target.startsWith("#")) continue;
      const resolved = path.resolve(path.dirname(filePath), target);
      const relRoot = path.relative(ROOT, resolved);
      assert.ok(!relRoot.startsWith("..") && !path.isAbsolute(relRoot), `Ссылка выходит за репо в ${filePath}: ${target}`);
      assert.ok(fs.existsSync(resolved), `Битая ссылка в ${path.relative(ROOT, filePath)}: ${target}`);
    }
  }

  // Single source of truth for rules/*.json
  const rootRules = fs.existsSync(path.join(ROOT, "rules"))
    ? fs.readdirSync(path.join(ROOT, "rules")).filter((f) => f.endsWith(".json"))
    : [];
  assert.deepEqual(rootRules, []);
});

test("hygiene scanner catches paths, tokens, emails, internal urls, and tracked secrets", () => {
  const clean = "Пишите test@example.com или @classmethod в `@AGENTS.md`, `https://example.org/docs`.\n";
  assert.deepEqual(scanText(clean, "ok.md"), []);

  const badText =
    "Путь /Users/alice/work/file.md\n" +
    "Токен ghp_1234567890abcdefghij\n" +
    "Почта alice@acme-company.ru\n" +
    "Внутренняя wiki http://192.168.10.2/docs\n" +
    "Внутренний портал https://portal.internal/page\n";
  assert.equal(scanText(badText, "bad.md").length, 5);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "antislop-hyg-"));
  try {
    fs.writeFileSync(path.join(tmp, "clean.md"), "Синтетический пример про внутренний-проект.\n", "utf8");
    const patterns = path.join(tmp, "private.txt");
    fs.writeFileSync(patterns, "# комментарий\nвнутренний-проект\n", "utf8");

    spawnSync("git", ["init", "-q"], { cwd: tmp });
    spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: tmp });
    spawnSync("git", ["config", "user.name", "Test"], { cwd: tmp });
    fs.writeFileSync(path.join(tmp, ".env"), "PORT=3000\n", "utf8");
    fs.writeFileSync(path.join(tmp, "notes.local.md"), "Черновик\n", "utf8");
    spawnSync("git", ["add", "-f", ".env", "notes.local.md", "clean.md"], { cwd: tmp });

    const hits = scanRepo(tmp, { extraPatternsFile: patterns, checkGit: true }).join("\n");
    assert.match(hits, /\.env: приватный или локальный файл отслеживается git/);
    assert.match(hits, /notes\.local\.md: приватный или локальный файл отслеживается git/);
    assert.match(hits, /clean\.md:1: совпадение с локальным стоп-паттерном/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
