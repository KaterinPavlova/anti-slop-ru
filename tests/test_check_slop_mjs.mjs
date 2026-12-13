import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { checkText, loadRules, pyRegexToJs } from "../skills/anti-slop/scripts/check_slop.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const RULES_DIR = path.join(ROOT, "skills", "anti-slop", "rules");

test("all JSON rules convert cleanly to JS RegExp and match bad/good examples", () => {
  const files = fs.readdirSync(RULES_DIR).filter((f) => f.endsWith(".json")).sort();
  assert.equal(files.length, 6);
  for (const file of files) {
    const data = JSON.parse(fs.readFileSync(path.join(RULES_DIR, file), "utf8"));
    for (const item of data.rules) {
      let flags = "u";
      for (const fl of item.flags || ["IGNORECASE"]) {
        if (fl === "IGNORECASE" && !flags.includes("i")) flags += "i";
      }
      const rx = pyRegexToJs(item.pattern, flags);
      for (const bad of item.examples.bad) {
        assert.ok(rx.test(bad), `${item.id} (JS) должен срабатывать на: ${bad}`);
      }
      for (const good of item.examples.good) {
        assert.ok(!rx.test(good), `${item.id} (JS) НЕ должен срабатывать на: ${good}`);
      }
    }
  }
});

test("Node CLI checks TSX, MDX, JSON, social, and .antislop.json", () => {
  const rules = loadRules(RULES_DIR);

  const tsx = [
    "export const Hero = ({ count }: { count: number }) => (",
    "  <section>",
    "    {/* Живая связка сервисов в комментарии */}",
    "    <h1>У нас {count} команд. На практике процесс тормозит.</h1>",
    "    <p>",
    "      Внедрение под ключ",
    "      в кратчайшие сроки.",
    "    </p>",
    "  </section>",
    ");",
    "",
  ].join("\n");
  const resTsx = checkText(tsx, { path: "Hero.tsx", rules, profile: "landing" });
  assert.ok(resTsx.some((f) => f.rule_id === "bur-marketing-cliches"));
  assert.ok(resTsx.some((f) => f.rule_id === "slop-intro-in-practice"));
  assert.ok(!resTsx.some((f) => f.rule_id === "slop-live-bundle"));

  const post = "вот выводы:\n- первый пункт со строчной\n";
  assert.deepEqual(checkText(post, { rules, profile: "social" }), []);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "antislop-mjs-"));
  try {
    fs.writeFileSync(
      path.join(tmp, ".antislop.json"),
      JSON.stringify({
        profile: "landing",
        ignore_rules: ["bur-product-categories"],
        ignore_words: ["экосистема плагинов"],
        custom_rules: [
          {
            id: "custom-regular-basis",
            label: "на регулярной основе",
            severity: "WARN",
            pattern: "\\bна\\s+регулярн\\w*\\s+основ\\w*\\b",
          },
        ],
      }),
      "utf8",
    );
    const md = path.join(tmp, "page.md");
    fs.writeFileSync(md, "Наша платформа и экосистема плагинов.\n", "utf8");
    const stdout = execFileSync(process.execPath, [path.join(ROOT, "scripts", "check_slop.mjs"), "--format", "json", md], { encoding: "utf8" });
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.profile, "landing");
    assert.equal(parsed.findings.length, 0);

    fs.writeFileSync(md, "Отчет собирается на регулярной основе.\n", "utf8");
    const stdoutCustom = execFileSync(process.execPath, [path.join(ROOT, "scripts", "check_slop.mjs"), "--format", "json", md], { encoding: "utf8" });
    const parsedCustom = JSON.parse(stdoutCustom);
    assert.ok(parsedCustom.findings.some((f) => f.rule_id === "custom-regular-basis"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Node CLI skips .claude/.codex/.agents/.cursor/.opencode directories", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "antislop-skip-"));
  try {
    for (const toolDir of [".claude", ".codex", ".agents", ".cursor", ".opencode"]) {
      const dir = path.join(tmp, toolDir, "skills", "anti-slop");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "bad.md"), "- пункт со строчной без точки\n", "utf8");
    }
    const docsDir = path.join(tmp, "docs");
    fs.mkdirSync(docsDir, { recursive: true });
    fs.writeFileSync(path.join(docsDir, "article.md"), "На практике сервис собирает отчет за 3 минуты.\n", "utf8");

    const stdout = execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts", "check_slop.mjs"), "--format", "json", tmp],
      { encoding: "utf8" }
    );
    const payload = JSON.parse(stdout);
    assert.equal(payload.errors, 0);
    assert.ok(payload.warnings >= 1);
    assert.ok(payload.findings.every((f) => f.path.endsWith(path.join("docs", "article.md"))));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Node CLI matches Python on emoji count, targeted ignores, MDX, TS, per-file configs, and large piped JSON", () => {
  const rules = loadRules(RULES_DIR);

  assert.deepEqual(checkText("я".repeat(499) + "🙃", { rules, profile: "social", maxChars: 500 }), []);
  assert.ok(checkText("я".repeat(500) + "🙃", { rules, profile: "social", maxChars: 500 }).some((f) => f.rule_id === "social-max-chars"));

  const md = [
    "> На практике клиент так и сказал.",
    "",
    "Быстрый импорт в кратчайшие сроки.",
    "",
    "    SELECT * FROM reports;",
    "",
    "- `--force`",
    "- Запустите скрипт для полной проверки каталога без записи",
  ].join("\n");
  const resArticle = checkText("Быстрый импорт в кратчайшие сроки.\n", {
    path: "case.md",
    rules,
    profile: "article",
    ignoreWords: ["импорт"],
  });
  assert.ok(resArticle.some((f) => f.line === 1 && f.rule_id === "bur-marketing-cliches"));

  const resDocs = checkText(md, {
    path: "guide.md",
    rules,
    profile: "docs",
    ignoreQuotes: true,
    ignoreWords: ["импорт"],
  });
  assert.ok(!resDocs.some((f) => f.line === 1));
  assert.ok(!resDocs.some((f) => f.rule_id === "md-broken-stars" || f.rule_id === "typo-semicolon"));
  assert.deepEqual(resDocs.filter((f) => f.rule_id === "typo-list-period").map((f) => f.line), [8]);

  const mdx = "{/* На практике */}\n\n<Note>На практике схема ломается.</Note>\n";
  const resMdx = checkText(mdx, { path: "doc.mdx", rules, profile: "docs" });
  assert.ok(resMdx.some((f) => f.line === 3 && f.rule_id === "slop-intro-in-practice"));
  assert.ok(!resMdx.some((f) => f.line === 1));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "antislop-large-"));
  try {
    const docsDir = path.join(tmp, "docs");
    const socialDir = path.join(tmp, "social");
    fs.mkdirSync(docsDir);
    fs.mkdirSync(socialDir);
    fs.writeFileSync(path.join(docsDir, "a.md"), "Чистый текст.\n", "utf8");
    fs.writeFileSync(
      path.join(socialDir, ".antislop.json"),
      JSON.stringify({
        profile: "social",
        custom_rules: [{ id: "custom-promo", label: "промокод", severity: "ERROR", pattern: "\\bпромокод\\b" }],
      }),
      "utf8",
    );
    fs.writeFileSync(path.join(socialDir, "post.md"), "Промокод для всех.\n", "utf8");

    const tsDir = path.join(tmp, "src");
    fs.mkdirSync(tsDir);
    fs.writeFileSync(path.join(tsDir, "ru.ts"), "export const s = 'На практике медленно';\n", "utf8");
    fs.writeFileSync(
      path.join(tsDir, "Hero.tsx"),
      [
        "export function Hero() {",
        "  console.log('На практике лог');",
        "  return (",
        "    <p>",
        "      Запуск в кратчайшие",
        "      сроки.",
        "    </p>",
        "  );",
        "}",
      ].join("\n"),
      "utf8",
    );

    const r1 = spawnSync(
      process.execPath,
      [path.join(ROOT, "scripts", "check_slop.mjs"), "--format", "json", path.join(docsDir, "a.md"), path.join(socialDir, "post.md")],
      { encoding: "utf8" },
    );
    assert.equal(r1.status, 1, r1.stderr);
    const p1 = JSON.parse(r1.stdout);

    const r2 = spawnSync(
      process.execPath,
      [path.join(ROOT, "scripts", "check_slop.mjs"), "--format", "json", path.join(socialDir, "post.md"), path.join(docsDir, "a.md")],
      { encoding: "utf8" },
    );
    assert.equal(r2.status, 1, r2.stderr);
    const p2 = JSON.parse(r2.stdout);
    assert.deepEqual(p1.findings, p2.findings);

    const catRes = spawnSync(
      process.execPath,
      [path.join(ROOT, "scripts", "check_slop.mjs"), "--categories", "custom", "--format", "json", path.join(socialDir, "post.md")],
      { encoding: "utf8" },
    );
    assert.equal(catRes.status, 1, catRes.stderr);
    assert.deepEqual(JSON.parse(catRes.stdout).findings.map((f) => f.rule_id), ["custom-promo"]);

    const listOut = execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts", "check_slop.mjs"), "--list-rules", "--format", "json", path.join(socialDir, "post.md")],
      { encoding: "utf8" },
    );
    assert.ok(JSON.parse(listOut).some((r) => r.id === "custom-promo"));

    const tsOut = execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts", "check_slop.mjs"), "--profile", "landing", "--format", "json", path.join(tmp, "src")],
      { encoding: "utf8" },
    );
    const tsFindings = JSON.parse(tsOut).findings;
    assert.ok(tsFindings.some((f) => f.path.endsWith("ru.ts") && f.rule_id === "slop-intro-in-practice"));
    assert.ok(tsFindings.some((f) => f.path.endsWith("Hero.tsx") && f.rule_id === "bur-marketing-cliches"));
    assert.ok(!tsFindings.some((f) => f.path.endsWith("Hero.tsx") && f.rule_id === "slop-intro-in-practice"));

    // Large piped JSON (> 64KB) must not truncate on process.exitCode
    const bigFile = path.join(tmp, "big.md");
    fs.writeFileSync(bigFile, Array.from({ length: 600 }, () => "На практике эта схема ломается.").join("\n"), "utf8");
    const bigRes = spawnSync(
      process.execPath,
      [path.join(ROOT, "scripts", "check_slop.mjs"), "--format", "json", bigFile],
      { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 },
    );
    assert.equal(bigRes.status, 0, bigRes.stderr);
    const bigParsed = JSON.parse(bigRes.stdout);
    assert.ok(bigParsed.findings.length >= 1200);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Node CLI parity on edge cases: max-chars ignore, stars, inline tags, JS regex, YAML comments, docs lists, flags", () => {
  const rules = loadRules(RULES_DIR);

  // 1. Bare antislop:ignore does not hide social-max-chars
  assert.ok(
    checkText("я".repeat(501) + " <!-- antislop:ignore -->", { rules, profile: "social", maxChars: 500 })
      .some((f) => f.rule_id === "social-max-chars"),
  );
  assert.deepEqual(
    checkText("я".repeat(501) + " <!-- antislop:ignore social-max-chars -->", { rules, profile: "social", maxChars: 500 }),
    [],
  );

  // 2. Arithmetic * and URL *
  assert.deepEqual(
    checkText("Посчитаем: 2 * 3 = 6. Смотрите [формулу](https://example.com/?x=a*b).\n", { rules, profile: "article" }),
    [],
  );

  // 3. Inline formatting tags in MD and TSX
  assert.ok(
    checkText("Запуск в <strong>кратчайшие</strong> сроки.\n", { rules, profile: "landing" })
      .some((f) => f.rule_id === "bur-marketing-cliches"),
  );
  assert.ok(
    checkText("export const Hero = () => <p>Запуск в <strong>кратчайшие</strong> сроки.</p>;\n", {
      path: "Hero.tsx",
      rules,
      profile: "landing",
    }).some((f) => f.rule_id === "bur-marketing-cliches"),
  );

  // 4. JS regex literals and YAML inline comments
  assert.ok(
    checkText('const rx = /[//]/; const rx2 = /a/*b/; const msg = "живая связка";\n', {
      path: "rx.ts",
      rules,
      profile: "article",
    }).some((f) => f.rule_id === "slop-live-bundle"),
  );
  assert.deepEqual(
    checkText("title: Чистый заголовок # на практике\n", { path: "copy.yaml", rules, profile: "article" }),
    [],
  );

  // 5. Docs lists & sentence boundary & technical verbs
  const docsList = "- **`.doc-root.yaml`** — настройки каталога.\n- Подробнее в [статье.](other.md)\n- Markdown-код: `$E = mc^2$`\n";
  assert.deepEqual(checkText(docsList, { path: "guide.md", rules, profile: "docs" }), []);
  assert.deepEqual(
    checkText("Это делает код быстрым. Простым его не назвать.\n", { rules, profile: "article" }),
    [],
  );

  // 6. pyRegexToJs leading inline flags & unknown CLI flag validation & globToRegex
  const rxInline = pyRegexToJs("(?i)\\bтест\\b");
  assert.ok(rxInline.test("Тест"));

  const badFlag = spawnSync(
    process.execPath,
    [path.join(ROOT, "scripts", "check_slop.mjs"), "--profil", "article", path.join(ROOT, "examples", "sample.md")],
    { encoding: "utf8" },
  );
  assert.equal(badFlag.status, 2);
  assert.match(badFlag.stderr, /Неизвестный флаг/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "antislop-glob-"));
  try {
    const docsDir = path.join(tmp, "docs");
    fs.mkdirSync(docsDir);
    fs.writeFileSync(
      path.join(tmp, ".antislop.json"),
      JSON.stringify({ ignore_paths: ["docs/**/*.md"] }),
      "utf8",
    );
    const ignoredDoc = path.join(docsDir, "a.md");
    fs.writeFileSync(ignoredDoc, "На практике все плохо.\n", "utf8");
    const globRes = spawnSync(
      process.execPath,
      [path.join(ROOT, "scripts", "check_slop.mjs"), "--format", "json", ignoredDoc],
      { encoding: "utf8" },
    );
    assert.equal(globRes.status, 0);
    assert.equal(JSON.parse(globRes.stdout).findings.length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Node CLI parity for artifacts, caps-band, nost-cluster, grammar, and --cluster-strict", () => {
  const rules = loadRules(RULES_DIR);

  // 1. Artifacts: hidden char, narrow space, leaked URL, HTML entity (plus safe exceptions)
  const badArtifacts =
    "Строка\ue200 со скрытым знаком.\n" +
    "Узкий\u202fпробел между словами.\n" +
    "Смотрите [файл](sandbox:/mnt/data/a.csv) и [utm](https://example.com/?utm_source=chatgpt.com).\n" +
    "Текст с &mdash; сущностью.\n";
  const artIds = new Set(
    checkText(badArtifacts, { path: "draft.md", rules, profile: "article" }).map((f) => f.rule_id),
  );
  for (const id of ["artifact-hidden-char", "artifact-narrow-space", "artifact-leaked-url", "artifact-html-entity"]) {
    assert.ok(artIds.has(id), `expected ${id}`);
  }
  assert.deepEqual(
    checkText("Сумма 10\u202f000 руб. и `&mdash;` в коде.\n", { path: "ok.md", rules, profile: "article" }),
    [],
  );

  // 2. CAPS band & -ость cluster & grammar
  assert.deepEqual(checkText("ОЧЕНЬ ВАЖНО проверить конфиг.\n", { rules, profile: "article" }), []);
  assert.ok(
    checkText("ВАЖНОЕ ОБЪЯВЛЕНИЕ ДЛЯ ВСЕХ в релизе.\n", { rules, profile: "article" })
      .some((f) => f.rule_id === "typo-caps-band"),
  );
  const nostText = "Прозрачность, предсказуемость и эффективность упрощают процесс.\n";
  assert.ok(checkText(nostText, { rules, profile: "article" }).some((f) => f.rule_id === "slop-nost-cluster"));
  assert.deepEqual(checkText(nostText, { rules, profile: "docs" }), []);
  assert.deepEqual(checkText("Осложнения проявились в течении болезни.\n", { rules, profile: "article" }), []);

  // 3. --cluster-strict CLI parity
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "antislop-cluster-"));
  try {
    const oneFile = path.join(tmp, "one.md");
    const denseFile = path.join(tmp, "dense.md");
    fs.writeFileSync(oneFile, "На практике это работает.\n", "utf8");
    fs.writeFileSync(denseFile, "На практике в течении месяца команды используют [Скриншот] в отчетах.\n", "utf8");

    const oneRes = spawnSync(
      process.execPath,
      [path.join(ROOT, "scripts", "check_slop.mjs"), "--cluster-strict", oneFile],
      { encoding: "utf8" },
    );
    const denseRes = spawnSync(
      process.execPath,
      [path.join(ROOT, "scripts", "check_slop.mjs"), "--cluster-strict", denseFile],
      { encoding: "utf8" },
    );
    assert.equal(oneRes.status, 0);
    assert.equal(denseRes.status, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Round 2 nitpicker regressions: parity on TSX, Markdown, BOM, YAML, CLI, and symlinks", () => {
  const rules = loadRules(RULES_DIR);

  // 1. TSX / JS: item.in / 2 before console.log, arrow+inline tag, regex `/`, \n in template, adjacent props
  const tsx =
    "export const Widget = (item: any, items: any[]) => {\n" +
    "  const half = item.in / 2;\n" +
    "  console.log('на практике не печатай');\n" +
    "  const rx = /`/;\n" +
    "  const msg = `На\\nпрактике сломалось`;\n" +
    "  const adj = { a: 'в', b: 'сути' };\n" +
    "  const mapped = items.map((x) => <span>Живая связка</span>);\n" +
    "  return <Link href='/'>Запуск в кратчайшие сроки.</Link>;\n" +
    "};\n";
  const tsxIds = new Set(
    checkText(tsx, { path: "Widget.tsx", rules, profile: "landing" }).map((f) => `${f.line}:${f.rule_id}`),
  );
  assert.ok(!tsxIds.has("3:slop-intro-in-practice"));
  assert.ok(!tsxIds.has("6:slop-intro-glue"));
  assert.ok(tsxIds.has("5:slop-intro-in-practice"));
  assert.ok(tsxIds.has("7:slop-live-bundle"));
  assert.ok(tsxIds.has("8:bur-marketing-cliches"));

  // 2. Markdown: BOM, LaTeX, parens URL, globs/pointers, tables, fenced quote, task lists, docs fragments, leak guards
  const safeMd =
    "\ufeff---\n" +
    "title: Надежный расчет\n" +
    "---\n\n" +
    "Формула $a * b + c$ и блочный LaTeX:\n\n" +
    "$$\n" +
    "x * y = z\n" +
    "$$\n\n" +
    "Ссылка на [Python](/wiki/Python_(3)*2), маска `*.log`, сложность O(n*m), указатель int *ptr.\n\n" +
    "| Колонка |\n" +
    "| --- |\n" +
    "| **Жирный `a | b`** |\n\n" +
    "> ```md\n" +
    "> - строчная без точки\n" +
    "> ```\n\n" +
    "- [x] **Проверка** в <strong>деталях.</strong>\n" +
    "- Первый абзац пункта.\n\n" +
    "  Продолжение с отступом.\n";
  assert.deepEqual(checkText(safeMd, { path: "safe.md", rules, profile: "article" }), []);
  assert.deepEqual(checkText("- Задержка: 10 мс\n- Версии 1.0, 2.0\n", { path: "ref.md", rules, profile: "docs" }), []);

  const leakMd =
    "<CodeBlock language=\"md\">\n" +
    "<!-- antislop:ignore-start -->\n" +
    "</CodeBlock>\n" +
    "На практике первый пропуск.\n" +
    "<!-- antislop:ignore-start -->\n" +
    "На практике второй пропуск.\n";
  const leakLines = checkText(leakMd, { path: "leak.md", rules, profile: "article" })
    .filter((f) => f.rule_id === "slop-intro-in-practice")
    .map((f) => f.line);
  assert.deepEqual(leakLines, [4, 6]);

  // 3. YAML block scalars, Cyrillic keys, JSON lines, yo homographs, technical -ость
  const yamlHits = checkText("ключ: Живая связка\ndesc: |\n  На практике тут проблема.\n", {
    path: "cfg.yaml",
    rules,
    profile: "article",
  }).map((f) => `${f.line}:${f.rule_id}`);
  assert.deepEqual(yamlHits, ["1:slop-live-bundle", "3:slop-intro-in-practice"]);

  const jsonHits = checkText('{\n  "title": "Живая связка",\n  "desc": "Линия \\u2028 на практике"\n}\n', {
    path: "ru.json",
    rules,
    profile: "article",
  }).map((f) => `${f.line}:${f.rule_id}`);
  assert.deepEqual(jsonHits, ["2:slop-live-bundle", "3:slop-intro-in-practice"]);

  assert.deepEqual(checkText("Она ещё не надела берет.\n", { path: "yo1.md", rules, profile: "article" }), []);
  assert.deepEqual(checkText("Отчет по теореме Гёделя сдали вовремя.\n", { path: "yo2.md", rules, profile: "article" }), []);
  assert.deepEqual(
    checkText("Скорость, стоимость и сложность запроса зависят от индекса.\n", { path: "prose.md", rules, profile: "article" }),
    [],
  );

  // 4. pyRegexToJs handles Python re.escape artifacts without JS /gu SyntaxError
  assert.ok(pyRegexToJs("a\\-b\\&c\\#\\ ").test("a-b&c# "));
  assert.ok(pyRegexToJs("\\Wтест\\W").test(" тест!"));

  // 5. CLI --profile=landing, --rules-dir /missing (exit 2, no stack trace), and symlink execution
  const eqRes = spawnSync(
    process.execPath,
    [path.join(ROOT, "scripts", "check_slop.mjs"), "--profile=landing", "--format=json", "-"],
    { input: "Запуск в кратчайшие сроки.\n", encoding: "utf8" },
  );
  assert.equal(eqRes.status, 0);
  assert.equal(JSON.parse(eqRes.stdout).profile, "landing");

  const missDir = spawnSync(
    process.execPath,
    [path.join(ROOT, "scripts", "check_slop.mjs"), "--rules-dir", "/nonexistent_antislop_rules_dir", "-"],
    { input: "Чистый текст.\n", encoding: "utf8" },
  );
  assert.equal(missDir.status, 2);
  assert.match(missDir.stderr, /^Ошибка:/);

  const symTmp = fs.mkdtempSync(path.join(os.tmpdir(), "antislop-sym-"));
  try {
    const linkPath = path.join(symTmp, "anti-slop-bin.mjs");
    fs.symlinkSync(path.join(ROOT, "skills", "anti-slop", "scripts", "check_slop.mjs"), linkPath);
    const symRun = spawnSync(
      process.execPath,
      [linkPath, "--format", "json", "-"],
      { input: "На практике все плохо.\n", encoding: "utf8" },
    );
    assert.equal(symRun.status, 0);
    assert.ok(JSON.parse(symRun.stdout).findings.some((f) => f.rule_id === "slop-intro-in-practice"));

    // 6. Round 3 parity: TSX inline tags & arrows, BOM JSON, YAML blank-line block, subdir --git-staged, [\W]
    const tsxR3 =
      "export function Card({ show, go }: any) {\n" +
      "  const el = <strong>На практике схема ломается</strong>;\n" +
      "  const arr = [<span>Живая связка</span>];\n" +
      "  return (\n" +
      "    <div>\n" +
      "      {show && <span>В кратчайшие сроки</span>}\n" +
      "      <p>Это делает <Link href='/x' onClick={() => go()}>наш процесс</Link> прозрачным.</p>\n" +
      "    </div>\n" +
      "  );\n" +
      "}\n";
    const tsxR3Ids = new Set(
      checkText(tsxR3, { path: "Card.tsx", rules, profile: "landing" }).map((f) => `${f.line}:${f.rule_id}`),
    );
    assert.ok(tsxR3Ids.has("2:slop-intro-in-practice"));
    assert.ok(tsxR3Ids.has("3:slop-live-bundle"));
    assert.ok(tsxR3Ids.has("6:bur-marketing-cliches"));
    assert.ok(tsxR3Ids.has("7:calque-makes-manageable"));

    const bomJsonHits = checkText('\ufeff{\n  "title": "На практике работает"\n}\n', { path: "bom.json", rules, profile: "article" });
    assert.deepEqual(bomJsonHits.map((f) => [f.line, f.rule_id]), [[2, "slop-intro-in-practice"]]);

    const yamlR3 = checkText("desc: |\n  Строка 1\n\n  # На практике строка 2\n", { path: "r3.yaml", rules, profile: "article" });
    assert.deepEqual(yamlR3.map((f) => [f.line, f.rule_id]), [[4, "slop-intro-in-practice"]]);

    assert.deepEqual(checkText("Ещё один черновик готов.\n", { path: "yo3.md", rules, profile: "article" }), []);
    assert.deepEqual(
      checkText("Функция принимает char* s, *Harness Engineering* и $$a * b$$.\n", { path: "stars3.md", rules, profile: "article" }),
      [],
    );
    assert.ok(pyRegexToJs("[\\W]").test("!"));

    // Subdirectory --git-staged parity
    const gitRepo = path.join(symTmp, "gitrepo");
    const docsSub = path.join(gitRepo, "docs");
    fs.mkdirSync(docsSub, { recursive: true });
    spawnSync("git", ["init"], { cwd: gitRepo });
    spawnSync("git", ["config", "user.email", "t@example.com"], { cwd: gitRepo });
    spawnSync("git", ["config", "user.name", "T"], { cwd: gitRepo });
    fs.writeFileSync(path.join(docsSub, "a.md"), "На практике ошибка.\n", "utf8");
    spawnSync("git", ["add", "docs/a.md"], { cwd: gitRepo });
    const stagedSub = spawnSync(
      process.execPath,
      [path.join(ROOT, "scripts", "check_slop.mjs"), "--git-staged", "--format", "json"],
      { cwd: docsSub, encoding: "utf8" },
    );
    assert.equal(stagedSub.status, 0);
    assert.ok(JSON.parse(stagedSub.stdout).findings.some((f) => f.rule_id === "slop-intro-in-practice"));

    // 7. Editorial cliches & symbolism parity (without noisy literal hardware/tech false positives)
    const sloppyEditorial = [
      "## Момент перелома: 5-часовые лимиты",
      "",
      "Под каждый канал потребовались свои предохранители:",
      "",
      "- Упрощать условия ради красивого слогана.",
      "- Вычищать ритм до сухого учебника.",
      "",
      "Очень быстро начала регулярно упираться в 5-часовые и недельные лимиты. Почти везде уперлась в три ограничения.",
    ].join("\n") + "\n";
    const editorialIds = checkText(sloppyEditorial, { path: "habr.md", rules, profile: "article" }).map((f) => `${f.line}:${f.rule_id}`);
    assert.ok(editorialIds.includes("1:slop-symbolism"));
    assert.ok(editorialIds.includes("3:slop-cliche-metaphor"));
    assert.ok(editorialIds.includes("5:slop-cliche-metaphor"));
    assert.ok(editorialIds.includes("6:slop-cliche-metaphor"));
    assert.equal(editorialIds.filter((x) => x === "8:slop-cliche-metaphor").length, 2);

    const literalClean = [
      "В блоке питания перегорел предохранитель на 10 А.",
      "",
      "История реже упирается в лимит контекста, а школьный учебник лежит на столе.",
      "",
      "Разговор начали точкой перелома и перешли к цифрам.",
    ].join("\n") + "\n";
    assert.deepEqual(checkText(literalClean, { path: "clean.md", rules, profile: "article" }), []);

    // 8. Parity for mixed-script, hidden chars, leaked redirects, punctuation calques, bold lists, final question chain, nominal fragments
    const badArt =
      "Невидимый\u200b пробел и мягкий\u00ad перенос.\n" +
      "В слове рaбота подменена буква.\n" +
      "Ссылки [док](sandbox:/tmp/out.csv), [поиск](https://vertexaisearch.cloud.google.com/grounding-api-redirect/x) и citeturn0search1 attached_file.\n";
    const artIds = new Set(checkText(badArt, { path: "art.md", rules, profile: "article" }).map((f) => f.rule_id));
    for (const id of ["artifact-hidden-char", "artifact-mixed-script", "artifact-leaked-url", "artifact-model-tokens"]) {
      assert.ok(artIds.has(id), `expected ${id}`);
    }
    assert.deepEqual(checkText("Инженер 👩‍💻 проверил файл и CRM-система работает.\n", { path: "ok.md", rules, profile: "article" }), []);
    assert.deepEqual(checkText('export const s = "Привет\\nмир";\n', { path: "ok.ts", rules, profile: "article" }), []);

    const badProse =
      "## Введение\n\n" +
      "Однако, команда не успела. В 2026 году, мы сменили формат. Благодаря этому, все ускорилось.\n\n" +
      "Это не просто заметки, а единый центр работы. Зачем? Потому что так проще.\n";
    const proseIds = new Set(checkText(badProse, { path: "prose.md", rules, profile: "article" }).map((f) => f.rule_id));
    for (const id of ["slop-generic-heading", "calque-punctuation", "slop-not-just-formula", "slop-pseudo-socratic"]) {
      assert.ok(proseIds.has(id), `expected ${id}`);
    }

    const boldList = "- **Скорость:** работает быстро.\n- **Простота:** настройка не нужна.\n- **Контроль:** все видно сразу.\n";
    assert.deepEqual(checkText(boldList, { path: "doc.md", rules, profile: "article" }), []);
    assert.ok(checkText(boldList, { path: "land.md", rules, profile: "landing" }).some((f) => f.rule_id === "slop-bold-list"));

    const fragAndQ =
      "Аккуратный промпт. Трата твоего времени.\n\n" +
      "Тишина. Фокус. Результат.\n\n" +
      "А вы уже пробовали? Что думаете?\n\n" +
      "--- comment after 1 min\n\n" +
      "https://example.com/?a=1&b=2\n";
    const fqIds = checkText(fragAndQ, { path: "social.md", rules, profile: "social" }).map((f) => f.rule_id);
    assert.equal(fqIds.filter((id) => id === "slop-nominal-fragments").length, 2);
    assert.ok(fqIds.includes("slop-final-question-chain"));

    const safeFragAndQ =
      "Обидно. Завтра попробую снова.\n\n" +
      "Простой факт. В этом месяце вышло три релиза на 600 тыс. строк кода.\n\n" +
      "Какой шаг у вас тормозит сильнее всего? Подробности на https://example.com/?a=1&b=2\n";
    assert.deepEqual(checkText(safeFragAndQ, { path: "ok.md", rules, profile: "article" }), []);
  } finally {
    fs.rmSync(symTmp, { recursive: true, force: true });
  }
});
