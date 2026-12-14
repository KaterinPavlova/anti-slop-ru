import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  ConfigError,
  DEFAULT_RULES_DIR,
  checkText,
  computeSlopScore,
  fixTypography,
  isIgnoredPath,
  loadRules,
} from "../src/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CLI = path.join(ROOT, "bin", "anti-slop-ru.mjs");

test("CLI checks TSX, MDX, JSON, YAML, social, landing no-period, spoken options, and .antislop.json", () => {
  const rules = loadRules(DEFAULT_RULES_DIR);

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

  // Explicit no-period list mode: capital letter checked, missing trailing period allowed
  const landingCards = "- Первый пункт без точки\n- второй со строчной\n";
  const landingIds = checkText(landingCards, { path: "cards.md", rules, profile: "landing", listsMode: "no-period" }).map((f) => f.rule_id);
  assert.deepEqual(landingIds, ["typo-list-capital"]);

  // Spoken script using social profile with explicit overrides (no magic voice profile)
  const spokenScript = "Ещё один тест.\nЖивая связка для *ролика*.\n- строка без точки\n";
  const spokenIds = checkText(spokenScript, {
    path: "spoken.md",
    rules,
    profile: "social",
    yoMode: "ignore",
    listsMode: "ignore",
    stars: false,
  }).map((f) => f.rule_id);
  assert.deepEqual(spokenIds, ["slop-live-bundle"]);

  // Social profile allows lowercase list without period
  const post = "вот выводы:\n- первый пункт со строчной\n";
  assert.deepEqual(checkText(post, { rules, profile: "social" }), []);

  // ignoreInlineQuotes and ignorePhrases protect direct quotes and SEO keys
  const quotedArticle = "Клиент сказал: «На практике мы тратили три часа». Наш ключ: живая связка сервисов.\n";
  assert.deepEqual(
    checkText(quotedArticle, {
      path: "blog.md",
      rules,
      profile: "article",
      ignoreInlineQuotes: true,
      ignorePhrases: ["живая связка сервисов"],
    }),
    [],
  );

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "antislop-cfg-"));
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
    const parsed = JSON.parse(execFileSync(process.execPath, [CLI, "check", "--format", "json", md], { encoding: "utf8" }));
    assert.equal(parsed.schemaVersion, 1);
    assert.equal(parsed.profile, "landing");
    assert.equal(parsed.findings.length, 0);

    // Explicit extends inheritance
    const childDir = path.join(tmp, "sub");
    fs.mkdirSync(childDir);
    fs.writeFileSync(path.join(childDir, ".antislop.json"), JSON.stringify({ extends: "../.antislop.json", yo: "forbid" }), "utf8");
    const childMd = path.join(childDir, "sub.md");
    fs.writeFileSync(childMd, "Ещё отчёт собирается на регулярной основе.\n", "utf8");
    const childProc = spawnSync(process.execPath, [CLI, "check", "--format", "json", childMd], { encoding: "utf8" });
    assert.equal(childProc.status, 1);
    const childOut = JSON.parse(childProc.stdout);
    assert.ok(childOut.findings.some((f) => f.rule_id === "typo-yo-forbid"));
    assert.ok(childOut.findings.some((f) => f.rule_id === "custom-regular-basis"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("CLI skips tool directories and preserves parity on emoji count, quotes, MDX, TS, large piped JSON", () => {
  const rules = loadRules(DEFAULT_RULES_DIR);

  assert.deepEqual(checkText("я".repeat(499) + "🙃", { rules, profile: "social", maxChars: 500 }), []);
  assert.ok(checkText("я".repeat(500) + "🙃", { rules, profile: "social", maxChars: 500 }).some((f) => f.rule_id === "social-max-chars"));

  // Bare antislop:ignore does not hide social-max-chars
  assert.ok(
    checkText("я".repeat(501) + " <!-- antislop:ignore -->", { rules, profile: "social", maxChars: 500 }).some((f) => f.rule_id === "social-max-chars"),
  );
  assert.deepEqual(
    checkText("я".repeat(501) + " <!-- antislop:ignore social-max-chars -->", { rules, profile: "social", maxChars: 500 }),
    [],
  );

  // Inline tags including <a> do not hide cliches
  assert.ok(checkText("Запуск в <strong>кратчайшие</strong> сроки.\n", { rules, profile: "landing" }).some((f) => f.rule_id === "bur-marketing-cliches"));
  assert.ok(checkText('Запуск в <a href="/x">кратчайшие</a> сроки.\n', { rules, profile: "landing" }).some((f) => f.rule_id === "bur-marketing-cliches"));

  // Docs lists & MDX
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
  const resDocs = checkText(md, { path: "guide.md", rules, profile: "docs", listsMode: "sentences", ignoreQuotes: true, ignoreWords: ["импорт"] });
  assert.ok(!resDocs.some((f) => f.line === 1));
  const docsPeriodFindings = resDocs.filter((f) => f.rule_id === "typo-list-period");
  assert.deepEqual(docsPeriodFindings.map((f) => f.line), [8]);
  assert.equal(docsPeriodFindings[0].level, "WARN");

  // Milchin 4.3.7: lowercase list items ending with ; or . after intro colon are valid Russian typography
  const milchinList = [
    "Инструмент проверяет следующие категории:",
    "- механические артефакты и скрытые символы;",
    "- типографику в обычных списках;",
    "- кальки и канцеляризмы в прозе.",
  ].join("\n");
  assert.deepEqual(checkText(milchinList, { path: "milchin.md", rules, profile: "article" }), []);

  const mdx = "{/* На практике */}\n\n<Note>На практике схема ломается.</Note>\n";
  const resMdx = checkText(mdx, { path: "doc.mdx", rules, profile: "docs" });
  assert.ok(resMdx.some((f) => f.line === 3 && f.rule_id === "slop-intro-in-practice"));
  assert.ok(!resMdx.some((f) => f.line === 1));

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
    const payload = JSON.parse(execFileSync(process.execPath, [CLI, "check", "--format", "json", tmp], { encoding: "utf8" }));
    assert.equal(payload.errors, 0);
    assert.ok(payload.findings.every((f) => f.path.endsWith(path.join("docs", "article.md"))));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Artifacts, clusters, SARIF/GitHub reporters, staged git content, and glob ReDoS safety", () => {
  const rules = loadRules(DEFAULT_RULES_DIR);

  const badArtifacts =
    "Строка\ue200 со скрытым знаком.\n" +
    "Узкий\u202fпробел между словами.\n" +
    "Смотрите [файл](sandbox:/mnt/data/a.csv) и [utm](https://example.com/?utm_source=chatgpt.com).\n" +
    "Текст с &mdash; сущностью.\n" +
    "В слове рaбота подменена буква.\n";
  const artIds = new Set(checkText(badArtifacts, { path: "draft.md", rules, profile: "article" }).map((f) => f.rule_id));
  for (const id of ["artifact-hidden-char", "artifact-narrow-space", "artifact-leaked-url", "artifact-html-entity", "artifact-mixed-script"]) {
    assert.ok(artIds.has(id), `expected ${id}`);
  }
  assert.deepEqual(checkText("Сумма 10\u202f000 руб. и `&mdash;` в коде.\n", { path: "ok.md", rules, profile: "article" }), []);
  assert.equal(isIgnoredPath("a".repeat(35), null, ["a**a**a**a**a**a**a**a**a**a**b"]), false);

  // Bold list, final question chain, nominal fragments
  const boldList = "- **Скорость:** работает быстро.\n- **Простота:** настройка не нужна.\n- **Контроль:** все видно сразу.\n";
  assert.deepEqual(checkText(boldList, { path: "doc.md", rules, profile: "article" }), []);
  assert.ok(checkText(boldList, { path: "land.md", rules, profile: "landing" }).some((f) => f.rule_id === "slop-bold-list"));

  const fragAndQ =
    "Аккуратный промпт. Трата твоего времени.\n\nТишина. Фокус. Результат.\n\nА вы уже пробовали? Что думаете?\n\n--- comment after 1 min\n\nhttps://example.com/?a=1&b=2\n";
  const fqIds = checkText(fragAndQ, {
    path: "social.md",
    rules,
    profile: "social",
    commentSeparator: "^[ \\t]*---[ \\t]*comment\\b",
  }).map((f) => f.rule_id);
  assert.equal(fqIds.filter((id) => id === "slop-nominal-fragments").length, 2);
  assert.ok(fqIds.includes("slop-final-question-chain"));

  // SARIF and GitHub formats
  const sarifRes = spawnSync(process.execPath, [CLI, "check", "--format", "sarif", "-"], {
    input: "На практике все плохо.\n",
    encoding: "utf8",
  });
  const sarif = JSON.parse(sarifRes.stdout);
  assert.equal(sarif.version, "2.1.0");
  assert.ok(sarif.runs[0].results.some((r) => r.ruleId === "slop-intro-in-practice"));

  const ghRes = spawnSync(process.execPath, [CLI, "check", "--format", "github", "-"], {
    input: "На практике все плохо.\n",
    encoding: "utf8",
  });
  assert.match(ghRes.stdout, /^::warning file=<stdin>,line=1,title=slop-intro-in-practice::/m);

  // --git-staged checks staged index blob rather than unstaged disk edits
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "antislop-staged-"));
  try {
    spawnSync("git", ["init"], { cwd: tmp });
    spawnSync("git", ["config", "user.email", "t@example.com"], { cwd: tmp });
    spawnSync("git", ["config", "user.name", "T"], { cwd: tmp });
    const f = path.join(tmp, "note.md");
    fs.writeFileSync(f, "На практике ошибка в индексе.\n", "utf8");
    spawnSync("git", ["add", "note.md"], { cwd: tmp });
    // Overwrite working tree with clean text without staging
    fs.writeFileSync(f, "Чистый текст только на диске.\n", "utf8");
    const stagedRes = spawnSync(process.execPath, [CLI, "check", "--git-staged", "--format", "json"], { cwd: tmp, encoding: "utf8" });
    assert.equal(stagedRes.status, 0);
    assert.ok(JSON.parse(stagedRes.stdout).findings.some((x) => x.rule_id === "slop-intro-in-practice"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Eliminates all 16 Russian editorial false positives while catching true slop fragments", () => {
  const allRules = loadRules(DEFAULT_RULES_DIR, null, new Set(["all"]));

  const cleanEditorialSamples = [
    "Сервер лег. Запрос завис. Кэш исчез.",
    "Смотри логи. Жми старт. Читай вывод.",
    "Кэш исчез. Доступ закрыт. Релиз сорван.",
    "Цель — скорость. Результат — ноль ошибок. Цена — 500 рублей.",
    "Без регистрации. Без карты. Без лимитов.",
    "Дороже. Сложнее. Медленнее.",
    "Однако, как показала проверка, база пуста.\nВ 2026 году, по данным Росстата, инфляция замедлилась.",
    "Фёдор написал отчет еще вчера.",
    "Тяжело дышать после забега.",
    "В итоге конференции участники подписали меморандум.",
    "Она обожглась кипятком на кухне.",
    "Корабль тонет у берега.",
    "Ответ простой: мы не успеваем.\nЗа кадром остались еще две настройки.",
    "Предел системы — 1000 запросов в секунду.",
    "Вы просто платите за трафик, а не за хранение.",
    "Это переломный момент для продукта.\nЭто не баг. Это документированное поведение ядра.\nЭкосистема плагинов помогает интеграциям.\nМы провели исследование. Исследования показывают стабильный рост.",
    "Он тихо умирал в больнице.\nМы передаем секреты через HashiCorp Vault.",
  ];

  for (const sample of cleanEditorialSamples) {
    const res = checkText(sample, { path: "clean.md", rules: allRules, profile: "article" });
    assert.deepEqual(res, [], `Unexpected finding on clean Russian text "${sample}": ${JSON.stringify(res)}`);
  }

  const coreRules = loadRules(DEFAULT_RULES_DIR);
  assert.deepEqual(checkText("Под капотом у PostgreSQL лежит MVCC.", { path: "core.md", rules: coreRules, profile: "article" }), []);
  assert.deepEqual(checkText("Вывод простой: сервер перегружен.", { path: "core.md", rules: coreRules, profile: "article" }), []);
  assert.deepEqual(
    checkText("Важно понимать, что транзакции блокируют файл целиком.\nЭта функция является асинхронной.", {
      path: "core.md",
      rules: coreRules,
      profile: "article",
    }),
    [],
  );
  assert.equal(checkText("Вывод простой: сервер перегружен.", { path: "taste.md", rules: allRules, profile: "article" }).length, 1);

  const docsClean = checkText("В рамках данного руководства описана настройка среды.", {
    path: "guide.md",
    rules: allRules,
    profile: "docs",
  });
  assert.deepEqual(docsClean, []);

  const trueSlop = checkText("Чистый код. Новую сборку. В прямую трансляцию.", {
    path: "slop.md",
    rules: allRules,
    profile: "article",
  });
  assert.ok(trueSlop.some((f) => f.rule_id === "slop-nominal-fragments"));

  const newPatternsBad = [
    ["### Что изменилось на выходе", "slop-generic-heading"],
    ["## Что получилось в итоге", "slop-generic-heading"],
    ["На выходе получили единый шаблон.", "slop-intro-glue"],
    ["Мы выровняли работу команды и общие ожидания.", "calque-align-process"],
    ["Задача этапа — выровнять стиль и структуру документов в отделах.", "calque-align-process"],
    ["После смены редактора началось выравнивание внутренних процессов.", "calque-align-process"],
  ];
  for (const [sample, expectedId] of newPatternsBad) {
    const res = checkText(sample, { path: "bad.md", rules: allRules, profile: "article" });
    assert.ok(res.some((f) => f.rule_id === expectedId), `Expected ${expectedId} for "${sample}", got ${JSON.stringify(res)}`);
  }

  const newPatternsClean = [
    "## Что изменилось после смены парсера",
    "## Результаты работы новой очереди",
    "На выходе скрипта появляется JSON, а на входе — массив строк.",
    "На входе подаем Markdown, на выходе получаем HTML.",
    "Редактор помог выровнять ширину колонок и длину строк в карточке.",
    "Выровняли таблицы, а работу отложили до утра.",
    "Нагрузка выровнялась между тремя узлами.",
  ];
  for (const sample of newPatternsClean) {
    const res = checkText(sample, { path: "clean2.md", rules: allRules, profile: "article" });
    assert.deepEqual(res, [], `Unexpected finding on "${sample}": ${JSON.stringify(res)}`);
  }
});

test("Fixes HTML multiline comments, footnotes, double backticks, cross-quote JSX, TS types, --yo require, and --fix", () => {
  const allRules = loadRules(DEFAULT_RULES_DIR, null, new Set(["all"]));

  const htmlRes = checkText("На практике ошибка <!-- начало\nконец --> и схема ломается.", {
    path: "comment.md",
    rules: allRules,
    profile: "article",
  }).map((f) => f.rule_id);
  assert.ok(htmlRes.includes("slop-intro-in-practice"));
  assert.ok(htmlRes.includes("slop-scheme-breaks"));

  assert.deepEqual(
    checkText("Тариф бесплатно* при оплате за год.\nКод ``*x*`` работает стабильно.\n", {
      path: "stars.md",
      rules: allRules,
      profile: "article",
      checkMdStars: true,
    }),
    [],
  );

  const jsxCross = '<p>Работа "на практике" занимает три часа.</p>\n';
  assert.ok(checkText(jsxCross, { path: "Page.tsx", rules: allRules, profile: "landing" }).some((f) => f.rule_id === "slop-intro-in-practice"));

  const tsAndCss = [
    'type Mode = "на практике";',
    'interface Opts { note: "схема ломается"; }',
    "const styles = { margin: 0; padding: 4; };",
  ].join("\n");
  assert.deepEqual(checkText(tsAndCss, { path: "types.ts", rules: allRules, profile: "strict", semicolonMode: "error" }), []);

  const yoReq = checkText("Еще вчера отчет приняли без замечаний.", {
    path: "yo.md",
    rules: allRules,
    profile: "article",
    yoMode: "require",
  });
  assert.ok(yoReq.some((f) => f.rule_id === "typo-yo-require"));

  assert.throws(() => checkText("Текст.", { yoMode: "bogus" }), ConfigError);
  const badCli = spawnSync(process.execPath, [CLI, "check", "--yo", "bogus", "-"], { input: "Текст.", encoding: "utf8" });
  assert.equal(badCli.status, 2);

  const raw = [
    "---",
    'title: "Заголовок в YAML" ...',
    "---",
    "",
    'Еще вчера он сказал: "Текст..." — и 10-15 дней читал https://example.com/?q="тест"&mdash;=1.',
    "",
    "`кодовый 'фрагмент' ...` &mdash; готово.",
    "",
    "```js",
    'const s = "не трогать ... Еще";',
    "```",
  ].join("\n");
  const fixed = fixTypography(raw, { path: "fix.md", yoMode: "require" });
  assert.equal(fixed.changed, true);
  assert.ok(fixed.text.includes('title: "Заголовок в YAML" ...'));
  assert.ok(fixed.text.includes("Ещё вчера"));
  assert.ok(fixed.text.includes("«Текст…»"));
  assert.ok(fixed.text.includes("10–15 дней"));
  assert.ok(fixed.text.includes('https://example.com/?q="тест"&mdash;=1'));
  assert.ok(fixed.text.includes("`кодовый 'фрагмент' ...` — готово."));
  assert.ok(fixed.text.includes('const s = "не трогать ... Еще";'));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "antislop-fix-"));
  try {
    const f = path.join(tmp, "doc.md");
    const dirty = 'Еще раз скажем: "Пример ... 10-15 дней".\n';
    fs.writeFileSync(f, dirty, "utf8");
    const dry = spawnSync(process.execPath, [CLI, "check", "--fix-dry-run", f], { encoding: "utf8" });
    assert.equal(dry.status, 0);
    assert.equal(fs.readFileSync(f, "utf8"), dirty);

    const applied = spawnSync(process.execPath, [CLI, "check", "--fix", "--yo", "require", "--format", "score", f], { encoding: "utf8" });
    assert.equal(applied.status, 0);
    assert.match(applied.stdout.trim(), /^\d+\/100 \(/);
    const updated = fs.readFileSync(f, "utf8");
    assert.ok(updated.includes("Ещё раз скажем: «Пример … 10–15 дней»."));

    const scoreOut = spawnSync(process.execPath, [CLI, "check", "--format", "json", "-"], {
      input: "Знакомая история: на практике все ломается.\n",
      encoding: "utf8",
    });
    const parsedScore = JSON.parse(scoreOut.stdout);
    assert.ok(parsedScore.score && typeof parsedScore.score.value === "number" && parsedScore.score.value > 0);
    assert.equal(computeSlopScore([], 120).value, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
