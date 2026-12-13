#!/usr/bin/env node
// @ts-check
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { REPO_ROOT } from "../src/engine/regex.mjs";

const SKIP_DIRS = new Set([".git", ".venv", "__pycache__", ".pytest_cache", "node_modules", "dist", "build"]);
const LOCAL_PATH_RX = /\/Users\/[A-Za-z0-9._-]+|\/home\/[A-Za-z0-9._-]+|C:[\\/]Users[\\/][A-Za-z0-9._-]+/;
const SECRET_RX = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY|AIza[0-9A-Za-z_-]{35}|(?<![A-Za-z0-9_-])sk-(?=[A-Za-z_-]*[0-9])[A-Za-z0-9_-]{20,}|(?<![A-Za-z0-9_])y0_[A-Za-z0-9_-]{20,}|(?<![A-Za-z0-9_-])glpat-[A-Za-z0-9_-]{20,}|(?<![A-Za-z0-9_-])(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|(?<![A-Za-z0-9_-])github_pat_[A-Za-z0-9_]{20,}|(?<![A-Za-z0-9_])AKIA[0-9A-Z]{16}|(?<![A-Za-z0-9_-])xox[baprs]-[A-Za-z0-9-]{10,}|(?<![A-Za-z0-9_-])npm_[A-Za-z0-9]{20,}/;
const EMAIL_RX = /(?<![A-Za-z0-9._%+-/])([A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}))(?![A-Za-z0-9._-])/g;
const ALLOWED_EMAIL_DOMAINS = new Set(["example.com", "example.org", "example.net", "users.noreply.github.com"]);
const INTERNAL_URL_RX = /https?:\/\/(?:10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|[A-Za-z0-9.-]+\.(?:internal|corp|lan|local))\b/i;
const ALLOWED_ENV_TEMPLATES = new Set([".env.example", ".env.sample", ".env.template"]);
const FORBIDDEN_TRACKED_RX = /(?:^|\/)(?:\.env(?:\..+)?|[^/]+\.local\.md|[^/]+\.(?:pem|key|p12|pfx|token)|\.token|\.cloud_key|\.folder_id|[^/]+\.sa\.json|credentials[^/]*\.(?:json|ya?ml)|id_(?:rsa|ed25519).*)$/i;

function walkFiles(root, extraSkip = new Set()) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      const resolved = fs.realpathSync(full);
      if (SKIP_DIRS.has(entry.name)) continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        if (extraSkip.has(resolved)) continue;
        if (entry.name === ".env" || entry.name.endsWith(".local.md")) continue;
        out.push(full);
      }
    }
  };
  walk(root);
  return out;
}

export function loadExtraPatterns(filePath) {
  const raw = fs.readFileSync(filePath, "utf8");
  const patterns = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    patterns.push([line, new RegExp(line, "i")]);
  }
  return patterns;
}

export function checkTrackedFiles(root) {
  if (!fs.existsSync(path.join(root, ".git"))) return [];
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  const res = spawnSync("git", ["-C", root, "ls-files", "-z"], { env, encoding: null });
  if (res.status !== 0) return [];
  const findings = [];
  for (const relPath of (res.stdout || Buffer.alloc(0)).toString("utf8").split("\0").filter(Boolean)) {
    const name = path.basename(relPath);
    if (ALLOWED_ENV_TEMPLATES.has(name)) continue;
    if (FORBIDDEN_TRACKED_RX.test(relPath)) {
      findings.push(`ERROR ${relPath}: приватный или локальный файл отслеживается git`);
    }
  }
  return findings;
}

export function scanText(text, relPosix, extraPatterns = []) {
  const findings = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const line = lines[i];
    if (LOCAL_PATH_RX.test(line)) {
      findings.push(`ERROR ${relPosix}:${lineNo}: локальный путь пользователя`);
    }
    if (SECRET_RX.test(line)) {
      findings.push(`ERROR ${relPosix}:${lineNo}: строка похожа на ключ или токен`);
    }
    EMAIL_RX.lastIndex = 0;
    for (const m of line.matchAll(EMAIL_RX)) {
      const domain = m[2].toLowerCase();
      if (!ALLOWED_EMAIL_DOMAINS.has(domain)) {
        findings.push(`ERROR ${relPosix}:${lineNo}: нетестовый email (${domain})`);
      }
    }
    if (INTERNAL_URL_RX.test(line)) {
      findings.push(`ERROR ${relPosix}:${lineNo}: внутренняя или локальная ссылка`);
    }
    for (const [label, rx] of extraPatterns) {
      if (rx.test(line)) {
        findings.push(`ERROR ${relPosix}:${lineNo}: совпадение с локальным стоп-паттерном (${label})`);
      }
    }
  }
  return findings;
}

/**
 * Служебный скрипт CI/мейнтейнера: проверяет публичный репозиторий на утечки путей, токенов и приватных файлов.
 * @param {string} [root]
 * @param {{ extraPatternsFile?: string | null, checkGit?: boolean, skipFiles?: Set<string> }} [opts]
 */
export function scanRepo(root = REPO_ROOT, { extraPatternsFile = null, checkGit = true, skipFiles = new Set() } = {}) {
  const resolvedRoot = path.resolve(root);
  const findings = [];
  const extraSkip = new Set([...skipFiles].map((p) => fs.realpathSync(p)));
  const selfFile = path.join(REPO_ROOT, "scripts", "check-repo-hygiene.mjs");
  const testHygieneFile = path.join(REPO_ROOT, "tests", "hygiene.test.mjs");
  const installFile = path.join(REPO_ROOT, "src", "install", "index.mjs");
  if (fs.existsSync(selfFile)) extraSkip.add(fs.realpathSync(selfFile));
  if (fs.existsSync(testHygieneFile)) extraSkip.add(fs.realpathSync(testHygieneFile));
  if (fs.existsSync(installFile)) extraSkip.add(fs.realpathSync(installFile));

  let extraPatterns = [];
  if (extraPatternsFile) {
    extraSkip.add(fs.realpathSync(extraPatternsFile));
    extraPatterns = loadExtraPatterns(extraPatternsFile);
  }

  if (checkGit) findings.push(...checkTrackedFiles(resolvedRoot));

  for (const filePath of walkFiles(resolvedRoot, extraSkip)) {
    let buf;
    try {
      buf = fs.readFileSync(filePath);
    } catch {
      continue;
    }
    if (buf.includes(0)) continue;
    const text = buf.toString("utf8");
    const relPosix = path.relative(resolvedRoot, filePath).replace(/\\/g, "/");
    findings.push(...scanText(text, relPosix, extraPatterns));
  }
  return findings;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const extra = process.env.ANTISLOP_PRIVATE_PATTERNS ? process.env.ANTISLOP_PRIVATE_PATTERNS.trim() : null;
  const hits = scanRepo(REPO_ROOT, { extraPatternsFile: extra, checkGit: true });
  for (const h of hits) console.log(h);
  if (hits.length) {
    console.error(`Найдено ${hits.length} проблем чистоты публичного репозитория.`);
    process.exitCode = 1;
  } else {
    console.log("hygiene: ok (утечек путей, ключей, контактов и приватных файлов не найдено)");
  }
}
