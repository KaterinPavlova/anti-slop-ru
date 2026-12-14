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
  computeSlopScore,
  countApproxWords,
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
  {
    id: "clean-rosental-and-sources",
    path: "rosental.md",
    profile: "article",
    packs: ["core", "taste"],
    options: {},
    text: [
      "## Рабочая схема маршрутизации",
      "",
      "Однако, по моим наблюдениям, сервер упал утром. Однако, по правде говоря, лог уцелел. Однако, без сомнения, зрелые процессы тестирования сложились после сбоя.",
      "В 2026 году, несмотря на кризис, нагрузка выросла. В 2026 году, получив грант, команда переписала ядро. В 2026 году, как и ожидалось, запрос ускорился.",
      "Согласно исследованию ВЦИОМ за март 2026 года, доля команд выросла на 12%. Эксперты Роскомнадзора отмечают рост запросов.",
      "",
      "Скрипт экономит ресурсы CPU, минимизирует риски повторной индексации и налаживает коммуникацию между отделами разработки и поддержки. Причина проста: неправильная схема репликации ломает сборку индекса.",
      "",
      "Безусловно, по нашим замерам, задержка выросла. Во-первых, проверьте логи. Во-вторых, перезапустите сервис.",
      "",
      "Тариф (базовый*) и (старший**) описаны ниже; бесплатный*, а доплаты** есть. Укажите путь src/**/*.mjs и см. и т.д.*.",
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
    packs: ["core", "grammar"],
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
    id: "defect-md-stars-and-heading",
    path: "broken.md",
    profile: "article",
    packs: ["core"],
    options: { checkMdStars: true },
    text: "## Введение\n\n### Подраздел\n\n*незакрытый курсив.\n",
    expectedRules: ["slop-generic-heading", "md-broken-stars"],
  },
  {
    id: "defect-llm-slop-trend-necessity",
    path: "llm-trend.md",
    profile: "article",
    packs: ["core", "taste"],
    text: "Внедрение подхода становится не просто трендом, а жизненной необходимостью. Подводя черту, можно с уверенностью сказать: будущее за теми, кто работает системно и осознанно.\n",
    expectedRules: ["slop-not-just-formula", "slop-empty-buzzwords", "slop-hollow-opener"],
    minSlopScore: 20,
  },
  {
    id: "defect-llm-slop-unique-triad",
    path: "llm-triad.md",
    profile: "article",
    packs: ["core", "taste"],
    text: "Безусловно, каждый проект уникален. Во-первых, нужна база. Во-вторых, важна скорость. И наконец, это дает результат.\n",
    expectedRules: ["slop-hollow-opener", "slop-triadic-scaffold"],
    minSlopScore: 20,
  },
  {
    id: "defect-llm-slop-digitalization",
    path: "llm-digital.md",
    profile: "article",
    packs: ["core", "taste"],
    text: "В эпоху стремительной цифровизации скорость принятия решений определяет успех бизнеса. Это не о технологиях — это о людях. Пора перестать тушить пожары и строить систему, которая работает на вас, а не вы на нее.\n",
    expectedRules: ["slop-empty-buzzwords", "slop-not-just-formula", "slop-cliche-metaphor", "slop-synthetic-wisdom", "bur-promo-cliches"],
    minSlopScore: 20,
  },
  {
    id: "defect-llm-slop-what-it-means",
    path: "llm-what-it-means.md",
    profile: "article",
    packs: ["core", "taste"],
    text: "Что это значит для вас? Все просто. Вы получаете инструмент, который экономит ресурсы, минимизирует риски и открывает новые горизонты.\n",
    expectedRules: ["slop-hollow-opener", "slop-pseudo-socratic", "bur-promo-cliches", "slop-empty-buzzwords"],
    minSlopScore: 20,
  },
  {
    id: "defect-llm-slop-no-surprise",
    path: "llm-no-surprise.md",
    profile: "article",
    packs: ["core", "taste"],
    text: "Неудивительно, что все больше команд переходят на новый стек. Причина проста: цена выросла. В результате выигрывают те, кто строит процессы заранее.\n",
    expectedRules: ["slop-hollow-opener", "slop-intro-glue"],
    minSlopScore: 20,
  },
  {
    id: "defect-llm-slop-paraphrase-epoch",
    path: "llm-paraphrase-1.md",
    profile: "article",
    packs: ["core", "taste"],
    text: "Сегодня рынок меняется быстрее, чем когда-либо прежде. Важно не просто внедрять модные фичи, а выстраивать культуру постоянных улучшений. В конечном счете выигрывает тот, кто слышит своих клиентов.\n",
    expectedRules: ["slop-epoch-zoom", "slop-not-just-formula", "bur-promo-cliches", "slop-empty-buzzwords", "slop-intro-glue"],
    minSlopScore: 24,
  },
  {
    id: "defect-llm-slop-paraphrase-challenges",
    path: "llm-paraphrase-2.md",
    profile: "article",
    packs: ["core", "taste"],
    text: "В современном мире компании сталкиваются с беспрецедентными вызовами. Чтобы оставаться конкурентоспособными, необходимо переосмыслить подход к работе с данными. Давайте разберемся, как сделать это правильно.\n",
    expectedRules: ["bur-promo-cliches", "slop-epoch-zoom", "slop-hollow-opener"],
    minSlopScore: 24,
  },
  {
    id: "defect-llm-slop-paraphrase-aphorisms",
    path: "llm-paraphrase-3.md",
    profile: "article",
    packs: ["core", "taste"],
    text: "Это не про софт, а про мышление. Технология — лишь инструмент, который усиливает зрелые процессы. Если внутри бардак, автоматизация лишь ускорит хаос.\n",
    expectedRules: ["slop-not-just-formula", "slop-mentor-aphorisms"],
    minSlopScore: 24,
  },
  {
    id: "defect-llm-slop-paraphrase-secret",
    path: "llm-paraphrase-4.md",
    profile: "article",
    packs: ["core", "taste"],
    text: "Секрет успеха кроется в деталях. Команда перестает бороться со следствиями и начинает управлять причинами. И это кардинально меняет правила игры на длинной дистанции.\n",
    expectedRules: ["slop-empty-buzzwords", "slop-mentor-aphorisms"],
    minSlopScore: 24,
  },
  {
    id: "defect-llm-slop-paraphrase-oldways",
    path: "llm-paraphrase-5.md",
    profile: "article",
    packs: ["core", "taste"],
    text: "Многие до сих пор работают по старинке, теряя время на рутину. Однако мир уже ушел вперед: грамотная настройка конвейера освобождает руки для действительно важных задач.\n",
    expectedRules: ["slop-epoch-zoom", "slop-empty-buzzwords"],
    minSlopScore: 24,
  },
  {
    id: "defect-punctuation-calque",
    path: "punct.md",
    profile: "article",
    packs: ["core", "grammar"],
    text: "Однако, команда опоздала. В 2026 году, релиз перенесли.\n",
    expectedRules: ["calque-punctuation"],
  },
  {
    id: "defect-llm-slop-unseen-abstract",
    path: "llm-abstract.md",
    profile: "article",
    packs: ["core", "taste"],
    text: "Методология формирования единого информационного пространства помогает подразделениям адаптировать взаимодействие и поддерживать актуальность корпоративных регламентов без необходимости постоянного ручного контроля руководства.\n",
    expectedRules: ["slop-abstract-paragraph"],
  },
  {
    id: "defect-llm-slop-w1",
    path: "llm-w1.md",
    profile: "article",
    packs: ["core", "taste"],
    text: "Качественная контент-стратегия строится вокруг потребностей аудитории и согласованности всех каналов коммуникации. Единая редакционная политика задает понятные стандарты публикации, укрепляет доверие читателей и повышает отдачу от каждого материала без увеличения нагрузки на команду.\n",
    expectedRules: ["bur-promo-cliches", "slop-abstract-paragraph"],
    minSlopScore: 24,
  },
  {
    id: "defect-llm-slop-w2",
    path: "llm-w2.md",
    profile: "article",
    packs: ["core", "taste"],
    text: "Цифровая трансформация перестала быть опцией для избранных — теперь она определяет жизнеспособность компании. Выигрышную позицию занимают организации, способные быстро перестраивать внутренние регламенты и превращать накопленную экспертизу в управляемый актив.\n",
    expectedRules: ["slop-epoch-zoom", "bur-promo-cliches", "calque-makes-manageable"],
    minSlopScore: 24,
  },
  {
    id: "defect-llm-slop-w3",
    path: "llm-w3.md",
    profile: "article",
    packs: ["core", "taste"],
    text: "Частая иллюзия растущих команд звучит соблазнительно: стоит купить модный трекер, и порядок появится сам собой. На самом деле софт лишь подсвечивает уже существующие разрывы в договоренностях. Порядок начинается там, где появляется личная ответственность за актуальность регламента.\n",
    expectedRules: ["slop-scene-opener", "slop-intro-glue", "slop-personification"],
    minSlopScore: 24,
  },
  {
    id: "defect-llm-slop-w4",
    path: "llm-w4.md",
    profile: "article",
    packs: ["core", "taste"],
    text: "Создавайте документацию, к которой сотрудники возвращаются с удовольствием. Наш сервис берет на себя рутинную синхронизацию разделов и освобождает инженеров от бесконечных созвонов по уточнению деталей, чтобы вы запускали фичи в разы увереннее.\n",
    expectedRules: ["bur-promo-cliches", "slop-scene-opener"],
    minSlopScore: 24,
  },
  {
    id: "defect-llm-slop-w5",
    path: "llm-w5.md",
    profile: "article",
    packs: ["core", "taste"],
    text: "Повышение качества внутренней коммуникации напрямую сказывается на скорости адаптации новых сотрудников. Четкое распределение ролей и регулярное обновление справочных материалов создают предсказуемую рабочую среду, снижая вероятность дублирования усилий между смежными группами.\n",
    expectedRules: ["slop-abstract-paragraph"],
    minSlopScore: 12,
  },
  {
    id: "defect-llm-slop-w6",
    path: "llm-w6.md",
    profile: "article",
    packs: ["core", "taste"],
    text: "Комплексная модернизация корпоративного портала стала точкой отсчета для нового этапа масштабирования. Обновленная инфраструктура знаний объединила распределенные филиалы в едином контуре и обеспечила быстрый доступ к проверенным регламентам на всех уровнях управления.\n",
    expectedRules: ["bur-promo-cliches", "slop-abstract-paragraph"],
    minSlopScore: 24,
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
    const findings = checkText(item.text, { path: item.path, rules, profile: item.profile, ...(item.options || {}) });
    const gotIds = new Set(findings.map((f) => f.rule_id));
    expectedTotal += item.expectedRules.length;
    const missing = item.expectedRules.filter((id) => !gotIds.has(id));
    detectedTotal += item.expectedRules.length - missing.length;
    if (typeof item.minSlopScore === "number") {
      expectedTotal += 1;
      const slopScore = computeSlopScore(findings, countApproxWords(item.text));
      if (slopScore.value >= item.minSlopScore) detectedTotal += 1;
      else missing.push(`score>=${item.minSlopScore}(got=${slopScore.value})`);
    }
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
