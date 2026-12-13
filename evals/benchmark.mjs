#!/usr/bin/env node
// @ts-check
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_RULES_DIR,
  analyzeSeries,
  analyzeText,
  checkText,
  compareFidelity,
  compareShapes,
  fixTypography,
  loadRules,
} from "../src/index.mjs";

const CLEAN_CORPUS = [
  {
    id: "clean-article-engineering",
    path: "postmortem.md",
    profile: "article",
    packs: ["core", "infostyle", "taste"],
    options: { ignoreQuotes: true },
    text: [
      "# Как мы сократили ночную проверку конфигов с 12 до 4 минут",
      "",
      "Честно, сначала команда проверяла логи глазами после каждого релиза. Пожалуй, этот способ работал до десяти сервисов: дальше дежурный тратил два часа каждую пятницу на ручной разбор.",
      "",
      "Посмотрите живой пример в соседнем разделе: формулы `$a * b$` и ссылки `https://example.org/docs` не мешают парсеру, а перенос вложений не затрагивает тексты статей. Формат хранения здесь ни при чём.",
      "",
      "> «На деле мы просто убрали лишнюю ручную сверку».",
      "",
      "Ограничение прежнее: скрипт проверяет только YAML-файлы и пропускает бинарные архивы.",
    ].join("\n"),
  },
  {
    id: "clean-article-python-ecosystem",
    path: "tooling.md",
    profile: "article",
    packs: ["core", "taste"],
    options: {},
    text: [
      "## Выбор парсера для команды редакторов",
      "",
      "Гибкость генератора ограничена Python-экосистемой, но для 40 авторов этого запаса достаточно. Экосистема плагинов закрывает проверку таблиц и диаграмм без самописных скриптов.",
      "",
      "В 2025 году, когда проект запускали, мы использовали другой сборщик. Однако команда отказалась от него после трех релизов.",
    ].join("\n"),
  },
  {
    id: "clean-landing-concrete",
    path: "pricing.md",
    profile: "landing",
    packs: ["core", "marketing"],
    options: { listsMode: "no-period" },
    text: [
      "## Единый редактор регламентов в Git",
      "",
      "Авторы правят статьи в браузере, а разработчики видят изменения в обычном pull request. Запуск для команды до 5 редакторов бесплатный.",
      "",
      "- Экспорт архива в Markdown за один клик",
      "- Проверка битых внутренних якорей перед сборкой",
      "- Поиск по заголовкам и тегам за 40 мс",
    ].join("\n"),
  },
  {
    id: "clean-docs-mdx",
    path: "cli-guide.mdx",
    profile: "docs",
    packs: ["core", "ai-tech"],
    options: { ignoreQuotes: true },
    text: [
      "# Проверка документации перед коммитом",
      "",
      "Команда читает локальный каталог и печатает отчет по строкам. Утилита требует Node.js версии 18 или выше.",
      "",
      "## Основные команды",
      "",
      "Ниже приведены два сценария запуска для локального стенда:",
      "",
      "<CodeBlock language=\"bash\">",
      "# На практике этот пример игнорируется",
      "anti-slop-ru check --strict docs/",
      "</CodeBlock>",
      "",
      "- `--strict` — возвращает код выхода 1 при любом предупреждении.",
      "- `--format json` — выводит машинный отчет для CI.",
    ].join("\n"),
  },
  {
    id: "clean-social-lowercase",
    path: "thread.md",
    profile: "social",
    packs: ["core", "taste"],
    options: { plainText: true, maxChars: 500, capsMaxWords: 2 },
    text: [
      "вчера проверяли время сборки на 14 каталогах — ушло 18 минут вместо обещанных трех 🙃",
      "",
      "ограничение у нас простое: скрипт пропускает файлы тяжелее 2 МБ и не лезет в бинарники",
      "",
      "- кэш индекса чистим раз в сутки",
      "- битые ссылки ловим до слияния ветки",
    ].join("\n"),
  },
  {
    id: "clean-tsx-ui",
    path: "SettingsModal.tsx",
    profile: "landing",
    packs: ["core", "marketing"],
    options: {},
    text: [
      "export function DeleteDialog({ name }: { name: string }) {",
      "  return (",
      "    <section>",
      "      <h2>Удалить раздел «Регламенты»?</h2>",
      "      <p>Файлы останутся в истории Git: при ошибке раздел можно вернуть из ветки main.</p>",
      "      <button type=\"button\">Удалить раздел</button>",
      "    </section>",
      "  );",
      "}",
    ].join("\n"),
  },
  {
    id: "clean-yaml-ui",
    path: "ru.yaml",
    profile: "docs",
    packs: ["core"],
    options: {},
    text: [
      "errors:",
      "  permission_denied: \"Нет прав на запись в каталог: проверьте роль пользователя.\"",
      "  file_too_large: \"Файл превышает лимит 10 МБ и не загружен на сервер.\"",
      "actions:",
      "  save: \"Сохранить изменения\"",
    ].join("\n"),
  },
  {
    id: "clean-milchin-list",
    path: "checklist.md",
    profile: "article",
    packs: ["core", "infostyle"],
    options: {},
    text: [
      "## Порядок проверки перед выпуском",
      "",
      "Редактор проверяет следующие пункты:",
      "- сохранность цифр и единиц измерения;",
      "- отсутствие выдуманных примеров и цитат;",
      "- актуальность тарифов и сроков доставки.",
    ].join("\n"),
  },
];

const DEFECT_CORPUS = [
  {
    id: "defect-llm-leak-and-mixed-script",
    path: "leak.md",
    profile: "article",
    packs: ["core"],
    text: "Сервис являeтся быстрым oaicite.\n<think>черновик</think>\n",
    expectedRules: ["artifact-model-tokens", "artifact-mixed-script"],
  },
  {
    id: "defect-hidden-unicode",
    path: "hidden.md",
    profile: "article",
    packs: ["core"],
    text: "Оплата\u200bпрошла без задержек.\n",
    expectedRules: ["artifact-hidden-char"],
  },
  {
    id: "defect-grammar-cases",
    path: "grammar.md",
    profile: "article",
    packs: ["core"],
    text: "Согласно приказа оплатить за подписку нужно в течении месяца, не смотря на сбой.\n",
    expectedRules: ["gram-soglasno-case", "gram-oplatit-za", "gram-v-techenie", "gram-nesmotrya-na"],
  },
  {
    id: "defect-calques",
    path: "calques.md",
    profile: "docs",
    packs: ["core", "ai-tech"],
    text: "Один коммит затрагивает пять файлов, а парсер тихо падает и фабрикует дефекты.\n",
    expectedRules: ["calque-touches-files", "calque-silent-failure", "calque-llm-artifacts"],
  },
  {
    id: "defect-marketing-cliches",
    path: "landing.md",
    profile: "landing",
    packs: ["core", "marketing"],
    text: "## Платформа нового уровня\n\nНаше решение внедряется под ключ в кратчайшие сроки.\n",
    expectedRules: ["bur-product-categories", "bur-marketing-cliches", "slop-empty-buzzwords"],
  },
  {
    id: "defect-md-structure",
    path: "broken.md",
    profile: "article",
    packs: ["core"],
    text: "## Введение\n\n### Подраздел\n\n##### Прыжок уровня\n\nСм. [отчет](#missing) и *незакрытый курсив.\n",
    expectedRules: ["slop-generic-heading", "md-empty-parent-heading", "md-heading-jump", "md-broken-local-anchor", "md-broken-stars"],
  },
  {
    id: "defect-punctuation-calque",
    path: "punct.md",
    profile: "article",
    packs: ["core"],
    text: "Однако, команда опоздала. В 2026 году, релиз перенесли.\n",
    expectedRules: ["calque-punctuation"],
  },
  {
    id: "defect-taste-and-infostyle",
    path: "taste.md",
    profile: "article",
    packs: ["core", "infostyle", "taste"],
    text: "В рамках данного подхода поиск бодро отвечает невпопад и уверенно додумывает факты.\n",
    expectedRules: ["calque-given-frame", "slop-personification", "slop-moral-labels"],
  },
];

const FIDELITY_CASES = [
  {
    id: "fid-lost-limit-and-number",
    before: "Бесплатно до 5 проектов. Сборка отчета занимает 4 часа.",
    after: "Бесплатно для команд. Сборка отчета стала быстрее.",
    expectFidelityOk: false,
  },
  {
    id: "fid-flipped-modality",
    before: "Сервис может импортировать таблицы из CSV.",
    after: "Сервис гарантированно импортирует любые таблицы без исключений.",
    expectFidelityOk: false,
  },
  {
    id: "fid-lost-url",
    before: "Подробности в [справке](https://example.org/docs/api).",
    after: "Подробности в справке на сайте.",
    expectFidelityOk: false,
  },
  {
    id: "fid-flattened-rhythm",
    before: [
      "Сервер лег.",
      "Когда в хранилище накопилось сорок тысяч черновиков, ночная сборка начала падать по таймауту через каждые восемнадцать минут работы.",
      "Удалили кэш.",
      "После очистки старых логов и разделения очереди на четыре воркера время сборки упало до трех минут.",
      "Ждали зря.",
      "Оказалось, что лишнюю нагрузку создавал один забытый триггер на таблице архивных версий, который перечитывал весь каталог.",
    ].join(" "),
    after: [
      "Сервер остановился ночью.",
      "В хранилище скопилось сорок тысяч черновиков.",
      "Ночная сборка падала по таймауту.",
      "Команда очистила кэш и разделила очередь.",
      "Нагрузку создавал забытый триггер архива.",
      "Теперь сборка занимает всего три минуты.",
    ].join(" "),
    expectFlattened: true,
  },
  {
    id: "fid-preserved-clean-edit",
    before: "Команда может подключить до 5 проектов. Детали в [гайдах](https://example.org/guides). Работаем 4 часа.",
    after: "Команда может добавить до 5 проектов за 4 часа; шаги описаны в [гайдах](https://example.org/guides).",
    expectFidelityOk: true,
  },
];

const TYPOGRAPHY_CASES = [
  {
    id: "typo-quotes-and-code",
    input: "В \"живом\" отчете за 2020-2026 годы -- `npm test -- --fix` &mdash; без сбоев.\n\n> \"Цитата в блоке\" -- без правки.\n",
    options: { ignoreQuotes: true, yoMode: "ignore" },
    mustInclude: ["«живом»", "2020–2026", "`npm test -- --fix`", "—", "> \"Цитата в блоке\" -- без правки."],
  },
];

/**
 * Запускает детерминированный бенчмарк ядра (ложные срабатывания, полнота, инварианты, типографика).
 */
export function runBenchmark() {
  const allRules = loadRules(DEFAULT_RULES_DIR, null, new Set(["all"]));
  const t0 = performance.now();

  let cleanErrors = 0;
  let cleanWarns = 0;
  /** @type {Array<{ id: string, findings: any[] }>} */
  const cleanFailures = [];
  for (const item of CLEAN_CORPUS) {
    const allowed = new Set(item.packs);
    const rules = allRules.filter((r) => allowed.has(r.pack || "core"));
    const findings = checkText(item.text, { path: item.path, rules, profile: item.profile, ...(item.options || {}) });
    const errs = findings.filter((f) => f.level === "ERROR");
    const warns = findings.filter((f) => f.level === "WARN");
    cleanErrors += errs.length;
    cleanWarns += warns.length;
    if (findings.length) cleanFailures.push({ id: item.id, findings });
  }

  let expectedTotal = 0;
  let detectedTotal = 0;
  /** @type {Array<{ id: string, missing: string[] }>} */
  const defectMisses = [];
  for (const item of DEFECT_CORPUS) {
    const allowed = new Set(item.packs);
    const rules = allRules.filter((r) => allowed.has(r.pack || "core"));
    const findings = checkText(item.text, { path: item.path, rules, profile: item.profile });
    const gotIds = new Set(findings.map((f) => f.rule_id));
    expectedTotal += item.expectedRules.length;
    const missing = item.expectedRules.filter((id) => !gotIds.has(id));
    detectedTotal += item.expectedRules.length - missing.length;
    if (missing.length) defectMisses.push({ id: item.id, missing });
  }

  const seriesRes = analyzeSeries([
    { path: "a.md", text: "Знакомая история о релизе.\n\nПоделитесь в комментариях." },
    { path: "b.md", text: "Знакомая история про дежурство.\n\nНапишите в комментариях." },
  ]);
  expectedTotal += 2;
  if (seriesRes.repeated_openers.length > 0) detectedTotal++;
  if (seriesRes.repeated_closers.length > 0) detectedTotal++;

  let fidelityPassed = 0;
  for (const fc of FIDELITY_CASES) {
    const fid = compareFidelity(fc.before, fc.after);
    const shp = compareShapes(analyzeText(fc.before), analyzeText(fc.after));
    const ok =
      (fc.expectFidelityOk === undefined || fid.ok === fc.expectFidelityOk) &&
      (fc.expectFlattened === undefined || shp.flattened === fc.expectFlattened);
    if (ok) fidelityPassed++;
  }

  let typographyPassed = 0;
  for (const tc of TYPOGRAPHY_CASES) {
    const fx = fixTypography(tc.input, tc.options);
    if (tc.mustInclude.every((needle) => fx.text.includes(needle))) typographyPassed++;
  }

  const durationMs = Math.round((performance.now() - t0) * 10) / 10;

  return {
    ok:
      cleanErrors === 0 &&
      cleanWarns === 0 &&
      detectedTotal === expectedTotal &&
      fidelityPassed === FIDELITY_CASES.length &&
      typographyPassed === TYPOGRAPHY_CASES.length,
    durationMs,
    llmTokensUsed: 0,
    cleanCorpus: {
      cases: CLEAN_CORPUS.length,
      falsePositiveErrors: cleanErrors,
      falsePositiveWarnings: cleanWarns,
      failures: cleanFailures,
    },
    defectRecall: {
      cases: DEFECT_CORPUS.length + 1,
      detected: detectedTotal,
      expected: expectedTotal,
      recallPct: Math.round((detectedTotal / expectedTotal) * 1000) / 10,
      misses: defectMisses,
    },
    fidelityAndShape: {
      passed: fidelityPassed,
      total: FIDELITY_CASES.length,
    },
    typographyAutoFix: {
      passed: typographyPassed,
      total: TYPOGRAPHY_CASES.length,
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url).endsWith(process.argv[1].replace(/^.*[/\\]/, ""))) {
  const rep = runBenchmark();
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(rep, null, 2));
  } else {
    console.log(
      `benchmark: clean=${rep.cleanCorpus.cases} (0 ERROR, 0 WARN=${rep.cleanCorpus.falsePositiveWarnings}), ` +
      `recall=${rep.defectRecall.detected}/${rep.defectRecall.expected} (${rep.defectRecall.recallPct}%), ` +
      `fidelity=${rep.fidelityAndShape.passed}/${rep.fidelityAndShape.total}, ` +
      `typography=${rep.typographyAutoFix.passed}/${rep.typographyAutoFix.total}, ` +
      `time=${rep.durationMs}ms, tokens=0`,
    );
    if (!rep.ok) console.log(JSON.stringify(rep, null, 2));
  }
  assert.equal(rep.ok, true, "Benchmark assertions failed");
}
