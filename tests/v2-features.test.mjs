import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { main as cliMain } from "../src/cli.mjs";
import {
  DEFAULT_RULES_DIR,
  analyzeText,
  checkText,
  compareFromGit,
  connectTool,
  evaluatePostWriteHook,
  fixTypography,
  initConfigFromCorpus,
  installToolkit,
  loadRules,
  recommendConnectors,
  teachFromGit,
} from "../src/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.resolve(__dirname, "..", "bin", "anti-slop-ru.mjs");
const ALL_RULES = loadRules(DEFAULT_RULES_DIR, null, new Set(["all"]));
const CORE_RULES = loadRules(DEFAULT_RULES_DIR);

function initTempGit(dir) {
  spawnSync("git", ["init", "-q"], { cwd: dir });
  spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  spawnSync("git", ["config", "user.name", "Test"], { cwd: dir });
}

test("fixTypography fixes yo-stems, quotes around inline code, nested quotes, ranges, nbsp, and --fix-dry-run", () => {
  const yoSrc = "В отчете черное пятно, тяжелые расчеты, серьезнее некуда, надежное решение на счете, в объеме.\n";
  const yoRes = fixTypography(yoSrc, { yoMode: "require" });
  assert.match(yoRes.text, /В отчёте чёрное пятно, тяжёлые расчёты, серьёзнее некуда, надёжное решение на счёте, в объёме\./);

  const quotesSrc = '"`git push` не работает" — сказал автор.\n"Термин "ИИ" важен".\n';
  const quotesRes = fixTypography(quotesSrc, { yoMode: "ignore" });
  assert.match(quotesRes.text, /«`git push` не работает»/);
  assert.match(quotesRes.text, /«Термин „ИИ“ важен»\./);

  const rangeSrc = "Отчет за 2020-2026 годы на стр. 10-15, хотя 5 - 3 = 2 и 40 % задач закрыты.\n";
  const rangeRes = fixTypography(rangeSrc, { nbsp: true, yoMode: "ignore" });
  assert.match(rangeRes.text, /за\u00a02020–2026/);
  assert.match(rangeRes.text, /на\u00a0стр\. 10–15/);
  assert.match(rangeRes.text, /5 - 3 = 2/);
  assert.match(rangeRes.text, /и\u00a040%/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "antislop-dry-"));
  try {
    const target = path.join(tmp, "note.md");
    const orig = 'Старый текст с "кавычками" за 2020-2026.\n';
    fs.writeFileSync(target, orig, "utf8");
    const dry = spawnSync(process.execPath, [BIN, "check", "--fix-dry-run", target], { encoding: "utf8" });
    assert.match(dry.stdout, /2020–2026/);
    assert.match(dry.stdout, /«кавычками»/);
    assert.equal(fs.readFileSync(target, "utf8"), orig);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("shape detects same-sentence tautologies, avoids форма/формат collision, detects genitive chains & passive, and supports --from-git", () => {
  const sameSent = analyzeText("Новая проверка проходит регулярную проверку документации.");
  assert.ok(sameSent.tautologies.some((t) => t.stem === "провер" && Array.isArray(t.words) && t.words.length === 2));

  const nonCollision = analyzeText("Эта форма удобна. Новый формат экономит время.");
  assert.equal(nonCollision.tautologies.some((t) => t.stem.startsWith("форм")), false);

  const chainAndPassive = analyzeText(
    "Сроки согласования проекта договора поставки оборудования отдела снабжения выросли. Регламент был утвержден комиссией.",
  );
  assert.ok(chainAndPassive.genitive_chains >= 1);
  assert.ok(chainAndPassive.passive_constructions >= 1);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "antislop-shape-git-"));
  try {
    initTempGit(tmp);
    const f = path.join(tmp, "draft.md");
    fs.writeFileSync(
      f,
      "Сначала мы проверили 12 таблиц на реальном сервере. Потому время сборки упало в 2 раза.\n",
      "utf8",
    );
    spawnSync("git", ["add", "draft.md"], { cwd: tmp });
    spawnSync("git", ["commit", "-q", "-m", "init"], { cwd: tmp });
    fs.writeFileSync(f, "Мы проверили таблицы на сервере. Время сборки изменилось.\n", "utf8");

    const cmp = compareFromGit(f, { ref: "HEAD" });
    assert.equal(cmp.verdict.fidelity_ok, false);

    const cliRes = spawnSync(process.execPath, [BIN, "shape", "--from-git", "--strict", "draft.md"], { cwd: tmp, encoding: "utf8" });
    assert.equal(cliRes.status, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("checkers handle yo surnames, Milchin comma lists, docs headings, phantom source exceptions, md-* structure, --quote-tags, and new grammar rules", () => {
  const surnameHits = checkText("Соловьёв приехал вовремя.", { path: "s.md", rules: CORE_RULES, yoMode: "mixed" });
  assert.equal(surnameHits.some((f) => f.rule_id === "typo-yo-mixed"), false);

  const commaList = "Основные этапы:\n- сбор данных,\n- очистка таблиц,\n- проверка отчета.\n";
  const commaHits = checkText(commaList, { path: "list.md", rules: CORE_RULES, profile: "docs" });
  assert.equal(commaHits.some((f) => f.rule_id === "style-list-period"), false);

  const docsIntro = "## Введение\n\nМы провели аудит. Исследования показывают ускорение на 15%.\n";
  const docsHits = checkText(docsIntro, { path: "doc.md", rules: ALL_RULES, profile: "docs" });
  assert.equal(docsHits.some((f) => f.rule_id === "slop-generic-heading"), false);
  assert.equal(docsHits.some((f) => f.rule_id === "slop-phantom-source"), false);

  const artHits = checkText(docsIntro, { path: "art.md", rules: ALL_RULES, profile: "article" });
  assert.ok(artHits.some((f) => f.rule_id === "slop-generic-heading"));

  const mdBad =
    "# Заголовок\n\n### Пропущенный уровень\n\n#### Вложенный\n\n## [Ссылка в заголовке](https://example.org)\n\n" +
    "Смотрите [раздел](#net-takogo-yakorya), [первую](https://example.org), [вторую](https://example.org) и [третью](https://example.org) ссылки.\n";
  const mdHits = checkText(mdBad, { path: "bad-md.md", rules: CORE_RULES, profile: "article" });
  for (const rid of ["md-heading-jump", "md-empty-parent-heading", "md-link-in-heading", "md-broken-local-anchor", "md-duplicate-url"]) {
    assert.ok(mdHits.some((f) => f.rule_id === rid), `Ожидалось правило ${rid}`);
  }
  const mdSuppressed = checkText(mdBad, { path: "bad-md.md", rules: CORE_RULES, profile: "article", mdStructure: false });
  assert.equal(mdSuppressed.some((f) => f.rule_id.startsWith("md-")), false);

  const quoteTagText = "<Quote>\nВ этой схеме все ломается.\n</Quote>\n";
  const ignoredTag = checkText(quoteTagText, {
    path: "q.mdx",
    rules: CORE_RULES,
    profile: "article",
    ignoreQuotes: true,
    quoteTags: ["blockquote", "Blockquote", "Quote"],
  });
  assert.equal(ignoredTag.length, 0);

  const gramBad =
    "Вследствии сбоя в продолжении часа нужно одеть куртку. " +
    "Это более лучшее решение, а прейскурант цен требует придти из за сбоя.\n";
  const gramHits = checkText(gramBad, { path: "g.md", rules: CORE_RULES, profile: "article" });
  for (const gid of [
    "gram-vsledstvie",
    "gram-v-prodolzhenie",
    "gram-odet-nadet",
    "gram-pleonasm-comparative",
    "gram-typo-common",
    "gram-pleonasm-core",
  ]) {
    assert.ok(gramHits.some((f) => f.rule_id === gid), `Ожидалось правило грамматики ${gid}`);
  }
});

test("init skips YAML frontmatter lists and supports single-file corpus", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "antislop-init1-"));
  try {
    fs.writeFileSync(
      path.join(tmp, "sample.md"),
      "---\ntags:\n  - инфостиль\n  - обзор\n---\n\nКороткая живая связка сервисов без кавычек. Вторая живая связка сервисов для прогона.\n",
      "utf8",
    );
    const res = initConfigFromCorpus({ corpusPath: tmp });
    assert.equal(res.analyzed_files, 1);
    assert.equal(res.config.lists, "sentences");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("integrations support connect, markdownlint anti-overlap, recommendations, changed-since, teach --apply, and LanguageTool API", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "antislop-conn-"));
  const origFetch = globalThis.fetch;
  let capturedUrl = null;
  let capturedBody = "";
  globalThis.fetch = async (url, init = {}) => {
    capturedUrl = String(url);
    capturedBody = String(init.body || "");
    return new Response(
      JSON.stringify({
        matches: [
          {
            offset: 0,
            length: 5,
            message: "Возможная орфографическая ошибка",
            shortMessage: "Орфография",
            rule: { id: "MORFOLOGIK_RULE_RU_RU" },
            replacements: [{ value: "Текст" }],
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  try {
    const ltUrl = "http://localhost:8010/v2/check";

    fs.writeFileSync(path.join(tmp, ".vale.ini"), "StylesPath = styles\n", "utf8");
    fs.writeFileSync(path.join(tmp, ".markdownlint.json"), "{}\n", "utf8");
    const recs = recommendConnectors({ projectDir: tmp, totalWords: 150 });
    assert.ok(recs.some((r) => r.id === "vale"));
    assert.ok(recs.some((r) => r.id === "markdownlint"));
    assert.ok(recs.some((r) => r.id === "languagetool"));

    const listRes = spawnSync(process.execPath, [BIN, "connect", "--list"], { cwd: tmp, encoding: "utf8" });
    assert.equal(listRes.status, 0);
    assert.match(listRes.stdout, /yaspeller/);
    assert.match(listRes.stdout, /markdownlint/);

    await connectTool({ tool: "yaspeller,markdownlint", projectDir: tmp, apply: true });
    const cfg = JSON.parse(fs.readFileSync(path.join(tmp, ".antislop.json"), "utf8"));
    assert.equal(cfg.integrations.yaspeller.enabled, true);
    assert.equal(cfg.integrations.markdownlint.enabled, true);
    assert.equal(cfg.integrations.markdownlint.avoidOverlap, true);

    const mdFile = path.join(tmp, "doc.md");
    fs.writeFileSync(mdFile, "# Заголовок\n\n### Скачок\n", "utf8");
    const hookRes = spawnSync(process.execPath, [BIN, "hook", "post-write"], {
      cwd: tmp,
      input: JSON.stringify({ tool_input: { file_path: mdFile } }),
      encoding: "utf8",
    });
    assert.equal(hookRes.status, 0);
    assert.equal(hookRes.stdout.includes("md-heading-jump"), false);

    // CLI --quote-tags пропускает кастомный JSX-тег <Quote> при --ignore-quotes
    const qtFile = path.join(tmp, "qt.mdx");
    fs.writeFileSync(qtFile, "<Quote>\nВ этой схеме все ломается.\n</Quote>\n", "utf8");
    const qtCli = spawnSync(
      process.execPath,
      [BIN, "check", "--ignore-quotes", "--quote-tags", "blockquote,Quote", "--no-recommend", "--format", "json", qtFile],
      { cwd: tmp, encoding: "utf8" },
    );
    assert.equal(qtCli.status, 0);
    assert.equal(JSON.parse(qtCli.stdout).findings.length, 0);

    // --fix --ignore-quotes protects <Quote> (via --quote-tags) and <note type="quote">, while fixing <note type="info">
    const fixQuoteFile = path.join(tmp, "case-quotes.md");
    const fixQuoteOrig = [
      "Обычный абзац -- с тире.",
      "",
      '<note type="quote">',
      "",
      "Цитата -- остается дословной.",
      "",
      "</note>",
      "",
      '<note type="info">',
      "",
      "Подсказка -- правится обычно.",
      "",
      "</note>",
      "",
      "<Quote>",
      "Кастомная цитата -- не меняется.",
      "</Quote>",
      "",
    ].join("\n");
    fs.writeFileSync(fixQuoteFile, fixQuoteOrig, "utf8");
    const fixQuoteCli = spawnSync(
      process.execPath,
      [BIN, "check", "--fix", "--ignore-quotes", "--quote-tags", "blockquote,Quote", "--no-recommend", "--format", "json", fixQuoteFile],
      { cwd: tmp, encoding: "utf8" },
    );
    assert.equal(fixQuoteCli.status, 0);
    const fixedQuoteText = fs.readFileSync(fixQuoteFile, "utf8");
    assert.ok(fixedQuoteText.includes("Обычный абзац — с тире."));
    assert.ok(fixedQuoteText.includes("Подсказка — правится обычно."));
    assert.ok(fixedQuoteText.includes("Цитата -- остается дословной."));
    assert.ok(fixedQuoteText.includes("Кастомная цитата -- не меняется."));

    const ltFile = path.join(tmp, "lt.md");
    fs.writeFileSync(ltFile, "Ткест без явного слопа, но с опечаткой в первом слове.\n", "utf8");
    const chunks = [];
    const origLog = console.log;
    console.log = (...items) => chunks.push(items.join(" "));
    let ltStatus;
    try {
      ltStatus = await cliMain(["check", "--languagetool", ltUrl, "--no-recommend", "--format", "json", ltFile]);
    } finally {
      console.log = origLog;
    }
    assert.equal(ltStatus, 0);
    assert.equal(capturedUrl, ltUrl);
    assert.match(capturedBody, /language=ru-RU/);
    const ltJson = JSON.parse(chunks.join("\n"));
    assert.ok(ltJson.findings.some((f) => f.rule_id === "lt-morfologik_rule_ru_ru"));

    // Git changed-since and teach --apply
    initTempGit(tmp);
    const tracked = path.join(tmp, "post.md");
    fs.writeFileSync(tracked, "Мы на регулярной основе проверяем логи.\n", "utf8");
    spawnSync("git", ["add", "post.md"], { cwd: tmp });
    spawnSync("git", ["commit", "-q", "-m", "base"], { cwd: tmp });

    fs.writeFileSync(tracked, "Мы ежедневно проверяем логи.\n", "utf8");
    const changed = spawnSync(
      process.execPath,
      [BIN, "check", "--changed-since", "HEAD", "--no-recommend", "--format", "json"],
      { cwd: tmp, encoding: "utf8" },
    );
    assert.equal(changed.status, 0);

    const taught = teachFromGit({ targetPath: tmp, configPath: path.join(tmp, ".antislop.json"), apply: true });
    assert.ok(taught.analyzed_pairs >= 1);
    assert.ok(taught.applied_rules.length >= 1);
    const updatedCfg = JSON.parse(fs.readFileSync(path.join(tmp, ".antislop.json"), "utf8"));
    assert.ok(Array.isArray(updatedCfg.custom_rules) && updatedCfg.custom_rules.length >= 1);
  } finally {
    globalThis.fetch = origFetch;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("antigravity harness installs command-skills, .agents/hooks.json, global .gemini/config, and protojson PostToolUse", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "antislop-ag-"));
  try {
    const res = installToolkit({
      projectDir: tmp,
      target: "antigravity",
      commandsOnly: true,
      hookCommand: "node ../anti-slop-ru/bin/anti-slop-ru.mjs hook post-write --errors-only",
    });
    assert.equal(res.ok, true);
    assert.ok(fs.existsSync(path.join(tmp, ".agents", "skills", "slop-audit", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(tmp, ".agents", "skills", "slop-fix", "SKILL.md")));
    assert.equal(fs.existsSync(path.join(tmp, ".agents", "skills", "anti-slop", "SKILL.md")), false);

    const agHooks = JSON.parse(fs.readFileSync(path.join(tmp, ".agents", "hooks.json"), "utf8"));
    assert.ok(agHooks["anti-slop-ru"]?.PostToolUse?.[0]?.matcher?.includes("write_file"));
    assert.ok(agHooks["anti-slop-ru"].PostToolUse[0].hooks[0].command.includes("--errors-only"));

    // Idempotent re-install
    const res2 = installToolkit({
      projectDir: tmp,
      target: "antigravity",
      commandsOnly: true,
      hookCommand: "node ../anti-slop-ru/bin/anti-slop-ru.mjs hook post-write --errors-only",
    });
    assert.ok(res2.actions.some((a) => a.startsWith("keep hook in")));

    // PostToolUse protojson payload & overwriteResult on slop/error vs {} on clean
    const dirtyFile = path.join(tmp, "article.md");
    fs.writeFileSync(dirtyFile, "В этом тексте являeтся смешанная буква.\n", "utf8");
    const dirtyHook = evaluatePostWriteHook({
      stdinText: JSON.stringify({
        toolCall: { name: "write_file", args: { Path: "article.md" } },
        workspacePaths: [tmp],
        cwd: tmp,
      }),
    });
    assert.ok(dirtyHook && typeof dirtyHook.overwriteResult === "string");
    assert.match(dirtyHook.overwriteResult, /artifact-mixed-script/);

    const cleanFile = path.join(tmp, "clean.md");
    fs.writeFileSync(cleanFile, "Короткий ясный абзац без сбоев.\n", "utf8");
    const cleanHook = evaluatePostWriteHook({
      stdinText: JSON.stringify({
        toolCall: { name: "edit_file", args: { TargetFile: cleanFile } },
        cwd: tmp,
      }),
    });
    assert.deepEqual(cleanHook, {});

    // Global antigravity installs to ~/.gemini/config
    const fakeHome = path.join(tmp, "fakehome");
    fs.mkdirSync(path.join(fakeHome, ".gemini", "config"), { recursive: true });
    const gRes = spawnSync(
      process.execPath,
      [BIN, "install", "--target", "antigravity", "--global"],
      { cwd: tmp, env: { ...process.env, HOME: fakeHome }, encoding: "utf8" },
    );
    assert.equal(gRes.status, 0, gRes.stderr);
    assert.ok(fs.existsSync(path.join(fakeHome, ".gemini", "config", "skills", "anti-slop", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(fakeHome, ".gemini", "config", "skills", "slop-audit", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(fakeHome, ".gemini", "config", "hooks.json")));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
