import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ConfigError, installToolkit, parseJsonc, runDoctor } from "../src/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CLI = path.join(ROOT, "bin", "anti-slop-ru.mjs");

test("hook post-write blocks on apply_patch and cluster threshold errors without breaking parent build dir", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "antislop-hook-"));
  try {
    const ancestorBuild = path.join(tmp, "build", "workspace");
    fs.mkdirSync(path.join(ancestorBuild, ".git"), { recursive: true });
    fs.writeFileSync(path.join(ancestorBuild, ".antislop.json"), JSON.stringify({ lists: "sentences" }), "utf8");
    const post = path.join(ancestorBuild, "post.md");
    fs.writeFileSync(post, "- строчная без точки\n", "utf8");

    const patchCmd = "apply_patch <<'EOF'\n*** Update File: post.md\n@@\n+- строчная без точки\nEOF";
  const resWarn = spawnSync(process.execPath, [CLI, "hook", "post-write"], {
      input: JSON.stringify({ cwd: ancestorBuild, tool_input: { command: patchCmd } }),
      encoding: "utf8",
    });
    assert.equal(resWarn.status, 0);
    const outWarn = JSON.parse(resWarn.stdout);
    assert.match(outWarn.systemMessage, /typo-list-capital/);

    const res = spawnSync(process.execPath, [CLI, "hook", "post-write", "--strict"], {
      input: JSON.stringify({ cwd: ancestorBuild, tool_input: { command: patchCmd } }),
      encoding: "utf8",
    });
    assert.equal(res.status, 0);
    const out = JSON.parse(res.stdout);
    assert.equal(out.decision, "block");
    assert.match(out.reason, /typo-list-capital/);

    fs.writeFileSync(path.join(ancestorBuild, ".antislop.json"), JSON.stringify({ cluster_threshold: 3 }), "utf8");
    const dense = path.join(ancestorBuild, "dense.md");
    fs.writeFileSync(dense, "На практике эта живая связка сервисов в такой схеме ломается [Скриншот].\n", "utf8");
    const denseRes = spawnSync(process.execPath, [CLI, "hook", "post-write"], {
      input: JSON.stringify({ cwd: ancestorBuild, tool_input: { file_path: dense } }),
      encoding: "utf8",
    });
    assert.equal(denseRes.status, 0);
    assert.equal(JSON.parse(denseRes.stdout).decision, "block");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("install merges hooks safely across harnesses and doctor detects config issues", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "antislop-install-"));
  try {
    fs.mkdirSync(path.join(tmp, ".claude"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, ".claude", "settings.json"),
      JSON.stringify({ hooks: { PostToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo ok" }] }] } }),
      "utf8",
    );
    fs.mkdirSync(path.join(tmp, ".cursor"), { recursive: true });

    const res = installToolkit({ projectDir: tmp, target: "auto", initConfig: true, profile: "landing" });
    assert.equal(res.ok, true);
    assert.deepEqual(res.targets, ["claude", "cursor"]);
    assert.ok(fs.existsSync(path.join(tmp, ".claude", "skills", "anti-slop", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(tmp, ".claude", "skills", "review-site", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(tmp, ".claude", "commands", "slop-fix.md")));
    assert.equal(fs.existsSync(path.join(tmp, ".claude", "commands", "slop-edit.md")), false);
    assert.ok(fs.existsSync(path.join(tmp, ".cursor", "rules", "anti-slop.mdc")));
    assert.ok(fs.existsSync(path.join(tmp, ".antislop.json")));
    assert.equal(fs.existsSync(path.join(tmp, ".antislop", "VOICE.md")), false);

    const settings = JSON.parse(fs.readFileSync(path.join(tmp, ".claude", "settings.json"), "utf8"));
    assert.equal(settings.hooks.PostToolUse.length, 2);
    const hookCmd = settings.hooks.PostToolUse[1].hooks[0].command;
    assert.equal(/\/Users\/|\/home\/|C:[\\/]|_npx/.test(hookCmd), false, `Hook path must be portable: ${hookCmd}`);

    // Cursor hooks.json is also written alongside rules
    const cursorHooks = JSON.parse(fs.readFileSync(path.join(tmp, ".cursor", "hooks.json"), "utf8"));
    assert.ok(Array.isArray(cursorHooks.hooks.afterFileEdit) && cursorHooks.hooks.afterFileEdit.length === 1);

    // Re-running install is idempotent
    installToolkit({ projectDir: tmp, target: "auto" });
    const settings2 = JSON.parse(fs.readFileSync(path.join(tmp, ".claude", "settings.json"), "utf8"));
    assert.equal(settings2.hooks.PostToolUse.length, 2);

    const doc = runDoctor({ projectDir: tmp });
    assert.equal(doc.ok, true);
    assert.equal(doc.issues.length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("installer supports JSONC, upgrades legacy hooks, validates targets, and handles OpenCode global dir", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "antislop-install-edge-"));
  try {
    // Empty directory with --target auto throws ConfigError (does not fallback to claude)
    assert.throws(() => installToolkit({ projectDir: tmp, target: "auto" }), ConfigError);
    assert.throws(() => installToolkit({ projectDir: tmp, target: "bogus" }), ConfigError);

    // JSONC settings with comments and trailing comma + legacy hook
    fs.mkdirSync(path.join(tmp, ".claude"), { recursive: true });
    const settingsPath = path.join(tmp, ".claude", "settings.json");
    const legacyCmd = `python3 ${["", "Users", "example", "post_write_check.py"].join("/")}`;
    fs.writeFileSync(
      settingsPath,
      `{\n  // user comment\n  "hooks": {\n    "PostToolUse": [\n      {\n        "matcher": "Write",\n        "hooks": [{ "type": "command", "command": ${JSON.stringify(legacyCmd)}, },],\n      },\n    ],\n  },\n}\n`,
      "utf8",
    );
    const parsedJsonc = parseJsonc(fs.readFileSync(settingsPath, "utf8"), settingsPath);
    assert.ok(parsedJsonc.hooks.PostToolUse.length === 1);

    // Doctor warns about legacy hook & /Users/ path before upgrade
    const preDoc = runDoctor({ projectDir: tmp });
    assert.equal(preDoc.ok, true);
    assert.ok(preDoc.warnings.some((x) => x.includes("устаревший") || x.includes("локальный путь")));

    installToolkit({ projectDir: tmp, target: "claude" });
    const upgraded = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    assert.equal(upgraded.hooks.PostToolUse.length, 1);
    const upgradedCmd = upgraded.hooks.PostToolUse[0].hooks[0].command;
    assert.ok(!upgradedCmd.includes("post_write_check.py") && !upgradedCmd.includes("/Users/"));

    // Invalid JSON does NOT get overwritten with {}
    const badPath = path.join(tmp, ".claude", "settings.json");
    const corruptContent = "{ broken json";
    fs.writeFileSync(badPath, corruptContent, "utf8");
    assert.throws(() => installToolkit({ projectDir: tmp, target: "claude" }), ConfigError);
    assert.equal(fs.readFileSync(badPath, "utf8"), corruptContent);

    // OpenCode global uses ~/.config/opencode/skills
    const fakeHome = path.join(tmp, "home");
    fs.mkdirSync(path.join(fakeHome, ".config", "opencode"), { recursive: true });
    const ocRes = spawnSync(process.execPath, [CLI, "install", "--target", "opencode", "--global"], {
      cwd: tmp,
      env: { ...process.env, HOME: fakeHome },
      encoding: "utf8",
    });
    assert.equal(ocRes.status, 0, ocRes.stderr);
    assert.ok(fs.existsSync(path.join(fakeHome, ".config", "opencode", "skills", "anti-slop", "SKILL.md")));

    // Codex installs skills and command-skills into .agents/skills alongside .codex/skills and .codex/hooks.json
    const codexDir = path.join(tmp, "codex-proj");
    fs.mkdirSync(codexDir, { recursive: true });
    const codexRes = installToolkit({ projectDir: codexDir, target: "codex" });
    assert.equal(codexRes.ok, true);
    assert.ok(fs.existsSync(path.join(codexDir, ".agents", "skills", "anti-slop", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(codexDir, ".agents", "skills", "review-site", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(codexDir, ".agents", "skills", "slop-audit", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(codexDir, ".codex", "skills", "anti-slop", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(codexDir, ".codex", "hooks.json")));
    // Global install from a local-pkg project never writes local "npx --no-install" to global hooks
    const fakeGlobalHome = path.join(tmp, "global-home");
    fs.mkdirSync(path.join(tmp, "node_modules", "anti-slop-ru"), { recursive: true });
    const gRes = spawnSync(process.execPath, [CLI, "install", "--target", "claude,antigravity", "--global"], {
      cwd: tmp,
      env: { ...process.env, HOME: fakeGlobalHome },
      encoding: "utf8",
    });
    assert.equal(gRes.status, 0, gRes.stderr);
    const gClaudeHook = fs.readFileSync(path.join(fakeGlobalHome, ".claude", "settings.json"), "utf8");
    const gAgHook = fs.readFileSync(path.join(fakeGlobalHome, ".gemini", "config", "hooks.json"), "utf8");
    assert.equal(gClaudeHook.includes("--no-install"), false, `Global hook must not depend on local node_modules: ${gClaudeHook}`);
    assert.equal(gAgHook.includes("--no-install"), false, `Global hook must not depend on local node_modules: ${gAgHook}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("packed tarball installs cleanly in isolated dir and runs Claude/Cursor/Antigravity plugins and hooks", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "antislop-pack-e2e-"));
  try {
    const cacheDir = path.join(tmp, "npm-cache");
    const packDir = path.join(tmp, "pack");
    const cleanProj = path.join(tmp, "clean-proj");
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.mkdirSync(packDir, { recursive: true });
    fs.mkdirSync(cleanProj, { recursive: true });

    const env = { ...process.env, npm_config_cache: cacheDir };
    const packRes = spawnSync("npm", ["pack", "--pack-destination", packDir], { cwd: ROOT, env, encoding: "utf8" });
    assert.equal(packRes.status, 0, packRes.stderr);
    const tgzName = fs.readdirSync(packDir).find((f) => f.endsWith(".tgz"));
    assert.ok(tgzName, "npm pack must produce .tgz");

    fs.writeFileSync(path.join(cleanProj, "package.json"), JSON.stringify({ name: "clean-proj", private: true }), "utf8");
    const instPkg = spawnSync("npm", ["install", "--offline", "--no-audit", "--no-fund", path.join(packDir, tgzName)], {
      cwd: cleanProj,
      env,
      encoding: "utf8",
    });
    assert.equal(instPkg.status, 0, instPkg.stderr);

    const installedPkgDir = path.join(cleanProj, "node_modules", "anti-slop-ru");
    const installedBin = path.join(installedPkgDir, "bin", "anti-slop-ru.mjs");
    for (const rel of [
      ".claude-plugin/plugin.json",
      ".claude-plugin/marketplace.json",
      ".cursor-plugin/plugin.json",
      "hooks/hooks.json",
      "skills/anti-slop/SKILL.md",
      "skills/anti-slop/rules/neuroslop.json",
      "commands/slop-audit.md",
    ]) {
      assert.ok(fs.existsSync(path.join(installedPkgDir, rel)), `Missing packed file: ${rel}`);
    }

    const instRes = spawnSync(process.execPath, [installedBin, "install", "--target", "all", "--init"], {
      cwd: cleanProj,
      encoding: "utf8",
    });
    assert.equal(instRes.status, 0, instRes.stderr);

    const docRes = spawnSync(process.execPath, [installedBin, "doctor", "--format", "json"], {
      cwd: cleanProj,
      encoding: "utf8",
    });
    assert.equal(docRes.status, 0, docRes.stderr);
    const doc = JSON.parse(docRes.stdout);
    assert.equal(doc.ok, true);
    assert.deepEqual(doc.issues, []);

    const sampleBad = path.join(cleanProj, "draft.md");
    fs.writeFileSync(sampleBad, "Утечка oaicite в тексте.\n", "utf8");

    // Claude Code plugin hook command from hooks/hooks.json via CLAUDE_PLUGIN_ROOT
    const claudePluginHooks = JSON.parse(fs.readFileSync(path.join(installedPkgDir, "hooks", "hooks.json"), "utf8"));
    const pluginCmd = claudePluginHooks.hooks.PostToolUse[0].hooks[0].command.replace("${CLAUDE_PLUGIN_ROOT}", installedPkgDir);
    const claudeHookRes = spawnSync("sh", ["-c", pluginCmd], {
      cwd: cleanProj,
      input: JSON.stringify({ cwd: cleanProj, tool_input: { file_path: "draft.md" } }),
      encoding: "utf8",
    });
    assert.equal(claudeHookRes.status, 0, claudeHookRes.stderr);
    assert.equal(JSON.parse(claudeHookRes.stdout).decision, "block");

    // Antigravity PostToolUse hook executed from .agents/ cwd
    const agHookRes = spawnSync(process.execPath, [installedBin, "hook", "post-write"], {
      cwd: path.join(cleanProj, ".agents"),
      input: JSON.stringify({
        cwd: cleanProj,
        workspacePaths: [cleanProj],
        toolCall: { name: "write_file", args: { Path: sampleBad } },
      }),
      encoding: "utf8",
    });
    assert.equal(agHookRes.status, 0, agHookRes.stderr);
    assert.match(JSON.parse(agHookRes.stdout).overwriteResult, /artifact-model-tokens/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
