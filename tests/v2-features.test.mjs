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
    const orig = 'Старый текст -- с "кавычками" за 2020-2026 и ![схема](./a.png){width="200px"}.\n| Колонка   | Значение |\n';
    fs.writeFileSync(target, orig, "utf8");
    const dry = spawnSync(process.execPath, [BIN, "check", "--fix-dry-run", target], { encoding: "utf8" });
    assert.match(dry.stdout, /2020–2026/);
    assert.match(dry.stdout, /«кавычками»/);
    assert.match(dry.stdout, /текст — с/);
    assert.match(dry.stdout, /\{width="200px"\}/);
    assert.equal(fs.readFileSync(target, "utf8"), orig);

    // --keep-double-dash and aligned Markdown tables
    const keepDry = spawnSync(process.execPath, [BIN, "check", "--fix-dry-run", "--keep-double-dash", target], { encoding: "utf8" });
    assert.match(keepDry.stdout, /текст -- с «кавычками»/);
    assert.equal(keepDry.stdout.includes("Колонка | Значение"), false);

    // keep_double_dash in .antislop.json
    fs.writeFileSync(path.join(tmp, ".antislop.json"), JSON.stringify({ keep_double_dash: true }), "utf8");
    const cfgKeep = spawnSync(process.execPath, [BIN, "check", "--fix", target], { cwd: tmp, encoding: "utf8" });
    assert.equal(cfgKeep.status, 0);
    const updated = fs.readFileSync(target, "utf8");
    assert.ok(updated.includes("текст -- с «кавычками» за 2020–2026"));
    assert.ok(updated.includes('{width="200px"}'));
    assert.ok(updated.includes("| Колонка   | Значение |"));

    // Защита многострочных JSX-тегов, многострочных HTML-комментариев, дюйма, смежных кавычек и счёт/счетов
    const mdxJsx = '<Card\n  items={["Первый -- тест", "второй"]}\n/>\n';
    assert.equal(fixTypography(mdxJsx, { path: "page.mdx", yoMode: "ignore" }).text, mdxJsx);
    const multiComment = 'Живой текст <!-- "коммент" -- тест\nпродолжение --> и "цитата".\n';
    assert.equal(
      fixTypography(multiComment, { path: "c.md", yoMode: "ignore" }).text,
      'Живой текст <!-- "коммент" -- тест\nпродолжение --> и «цитата».\n',
    );
    assert.equal(
      fixTypography('""Тест" — слово". Он сказал: "Монитор 27" стоит дорого". **"Привет"** — сказал он.', { yoMode: "ignore" }).text,
      '«„Тест“ — слово». Он сказал: «Монитор 27" стоит дорого». **«Привет»** — сказал он.',
    );
    assert.equal(
      fixTypography("На счету два отчета, оплата счетов за 10-15 файлов.", { yoMode: "require" }).text,
      "На счету два отчёта, оплата счетов за 10–15 файлов.",
    );
    assert.equal(
      checkText("На счету два отчета, оплата счетов.", { path: "s.md", rules: CORE_RULES, yoMode: "require" }).some((f) => f.match.includes("счет")),
      false,
    );
    const htmlMd = '<div\n  data-msg="Текст -- внутри"\n>\n<picture\n  alt="Текст -- внутри"\n/>\n"Снаружи" -- текст.\n</div>\nИ в "Москве", и в `коде`.\n';
    assert.equal(
      fixTypography(htmlMd, { path: "h.md", nbsp: true, yoMode: "ignore" }).text,
      '<div\n  data-msg="Текст -- внутри"\n>\n<picture\n  alt="Текст -- внутри"\n/>\n«Снаружи»\u00a0— текст.\n</div>\nИ\u00a0в\u00a0«Москве», и\u00a0в\u00a0`коде`.\n',
    );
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

  // Редупликативные идиомы, точный пассив (без ложных существительных) и наречия в цепочках род. падежа
  const idiomRes = analyzeText("Коллеги поддерживают друг друга и доверяют друг другу.");
  assert.deepEqual(idiomRes.tautologies, []);

  const nounsWithByl = analyzeText("Был план, был результат, был клиент, была причина, были тесты, были факты.");
  assert.equal(nounsWithByl.passive_constructions, 0);

  const realPassive = analyzeText("Статья написана редактором. Заявки обрабатываются автоматически. Документ проверен.");
  assert.equal(realPassive.passive_constructions, 3);

  const advGen = analyzeText("Авторы публикации вчера дома нашли ошибку.");
  assert.equal(advGen.genitive_chains, 0);

  const activeDecausative = analyzeText(
    "Сервер запускается за 2 секунды. Настройки сохраняются в папке, ошибки удаляются из очереди, текст хранится в Git.",
  );
  assert.equal(activeDecausative.passive_constructions, 0);

  const agentivePassive = analyzeText(
    "База индексируется движком, доступ блокируется системой, статья переводится редактором.",
  );
  assert.equal(agentivePassive.passive_constructions, 3);

  const instrActive = analyzeText(
    "Разработчик занимается проверкой кода и пользуется редактором. Скрипт общается с сервером голосом.",
  );
  assert.equal(instrActive.passive_constructions, 0);

  const moreRealPassives = analyzeText(
    "Задача решена, данные выгружены, ошибка устранена, политика введена. Статья была переведена и отредактирована, отчет будет опубликован завтра.",
  );
  assert.equal(moreRealPassives.passive_constructions, 7);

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

test("checkers handle yo surnames, Milchin comma lists, docs headings, phantom source exceptions, no md-* syntax checks, checkStars safety, --quote-tags, and new grammar rules", () => {
  const surnameHits = checkText("Соловьёв приехал вовремя.", { path: "s.md", rules: CORE_RULES, yoMode: "mixed" });
  assert.equal(surnameHits.some((f) => f.rule_id === "typo-yo-mixed"), false);

  const commaList = "Основные этапы:\n- сбор данных,\n- очистка таблиц,\n- проверка отчета.\n";
  const commaHits = checkText(commaList, { path: "list.md", rules: CORE_RULES, profile: "docs" });
  assert.equal(commaHits.some((f) => f.rule_id === "typo-list-period"), false);

  const docsIntro = "## Введение\n\nМы провели два аудита. Исследования показывают ускорение на 15%.\n";
  const docsHits = checkText(docsIntro, { path: "doc.md", rules: ALL_RULES, profile: "docs" });
  assert.equal(docsHits.some((f) => f.rule_id === "slop-generic-heading"), false);
  assert.equal(docsHits.some((f) => f.rule_id === "slop-phantom-source"), false);

  const artHits = checkText(docsIntro, { path: "art.md", rules: ALL_RULES, profile: "article" });
  assert.ok(artHits.some((f) => f.rule_id === "slop-generic-heading"));

  // Проверка синтаксиса структуры Markdown (заголовки, якоря, дубли URL) отключена — этим занимается markdownlint
  const mdSyntaxSample =
    "# Заголовок\n\n### Пропущенный уровень\n\n#### Вложенный\n\n## [Ссылка в заголовке](https://example.org)\n\n" +
    "Смотрите [раздел](#net-takogo-yakorya), [первую](https://example.org), [вторую](https://example.org) и [третью](https://example.org) ссылки.\n";
  const mdHits = checkText(mdSyntaxSample, { path: "syntax-md.md", rules: CORE_RULES, profile: "article" });
  for (const rid of ["md-heading-jump", "md-empty-parent-heading", "md-link-in-heading", "md-broken-local-anchor", "md-duplicate-url"]) {
    assert.equal(mdHits.some((f) => f.rule_id === rid), false, `Правило синтаксиса ${rid} не должно срабатывать`);
  }

  // Безопасность checkStars на glob-масках, ячейках таблиц и сносках (*, ** у скобок и запятых) + сохранность отлова битого **
  assert.deepEqual(
    checkText(
      "Тариф бесплатный* для команд, но доплаты** есть. Тариф (базовый*) и (старший**) описаны ниже. " +
      "Тариф бесплатный*, а доплаты** есть. Укажите путь src/**/*.mjs и см. и т.д.*.\n\n| Поле | Значение |\n| --- | --- |\n| Пароль | ** |\n",
      {
        path: "stars-safe.md",
        rules: CORE_RULES,
        profile: "article",
        checkMdStars: true,
      },
    ),
    [],
  );
  for (const brokenStarSample of [
    "**незакрытый жирный текст.",
    "Текст **незакрытый жирный.",
    "Текст **жирный *внутри* текст**.",
  ]) {
    assert.ok(
      checkText(brokenStarSample, { path: "broken-star.md", rules: CORE_RULES, checkMdStars: true }).some(
        (f) => f.rule_id === "md-broken-stars",
      ),
      `Ожидался md-broken-stars для: ${brokenStarSample}`,
    );
  }

  // Точность anti-slop-детектора: ноль ложных срабатываний на чистой и конкретной техречи и отлов обобщений LLM-слопа
  const cleanCore =
    "Однако, по моим наблюдениям, сервер упал. Однако, по правде говоря, лог уцелел. Однако, без сомнения, зрелые процессы тестирования сложились после сбоя. " +
    "Однако, по всей вероятности, сбой вызвала ошибка кодировки. " +
    "В 2026 году, несмотря на кризис, продажи выросли. В 2026 году, получив грант, команда переписала ядро. " +
    "В 2026 году, как и ожидалось, запрос ускорился. " +
    "Согласно исследованию ВЦИОМ за март 2026 года, доля команд выросла на 12%. " +
    "Эксперты Роскомнадзора отмечают рост запросов. Рабочая схема метро висит в переходе. " +
    "Скрипт экономит ресурсы CPU, минимизирует риски повторной индексации и налаживает коммуникацию между отделами разработки и поддержки. " +
    "Причина проста: неправильная схема репликации ломает сборку индекса.\n";
  assert.deepEqual(checkText(cleanCore, { path: "clean-core.md", rules: ALL_RULES, profile: "article" }), []);

  const llmSlop2026 = [
    "Внедрение единой базы знаний становится не просто трендом, а жизненной необходимостью. Подводя черту, можно с уверенностью сказать: будущее за теми, кто работает системно и осознанно.",
    "Безусловно, каждый проект уникален. Во-первых, нужна база. Во-вторых, важна скорость. И наконец, это дает результат.",
    "В эпоху стремительной цифровизации скорость принятия решений определяет успех бизнеса. Это не о технологиях — это о людях. Пора перестать тушить пожары и строить систему, которая работает на вас, а не вы на нее.",
    "Что это значит для вас? Все просто. Вы получаете инструмент, который экономит ресурсы, минимизирует риски и открывает новые горизонты.",
    "Неудивительно, что все больше команд меняют стек. Причина проста: цена выросла. В результате выигрывают те, кто строит процессы заранее.",
    "Сегодня рынок меняется быстрее, чем когда-либо прежде. Важно не просто внедрять модные фичи, а выстраивать культуру постоянных улучшений. В конечном счете выигрывает тот, кто слышит своих клиентов.",
    "В современном мире компании сталкиваются с беспрецедентными вызовами. Чтобы оставаться конкурентоспособными, необходимо переосмыслить подход к работе с данными. Давайте разберемся, как сделать это правильно.",
    "Это не про софт, а про мышление. Технология — лишь инструмент, который усиливает зрелые процессы. Если внутри бардак, автоматизация лишь ускорит хаос.",
    "Секрет успеха кроется в деталях. Команда перестает бороться со следствиями и начинает управлять причинами. И это кардинально меняет правила игры на длинной дистанции.",
    "Многие до сих пор работают по старинке, теряя время на рутину. Однако мир уже ушел вперед: грамотная настройка конвейера освобождает руки для действительно важных задач.",
    "В стремительно меняющемся цифровом ландшафте традиционные методы управления знаниями больше не справляются. Наш сервис превращает разрозненные заметки в единый источник правды и выводит продуктивность команды на принципиально новый уровень.",
    "Автоматизация давно перестала быть роскошью — сегодня это базовый стандарт выживания для любого бизнеса. Но почему одни компании получают кратный рост, а другие лишь плодят новые сущности? Ответ лежит на поверхности: дело в системности.",
    "Нейросети не заменят специалистов, но специалисты с нейросетями заменят тех, кто игнорирует прогресс. Главный сдвиг происходит не в коде, а в голове: пора перестать бояться новых технологий и начать использовать их как рычаг для масштабирования.",
    "Поделюсь наблюдением из практики последних месяцев. Большинство команд пытается чинить симптомы вместо корня проблемы. Пока вы тратите силы на бесконечные согласования, конкуренты уже забирают рынок за счет скорости.",
    "Этот кейс наглядно демонстрирует: грамотно выстроенная архитектура процессов способна творить чудеса. Когда каждый участник понимает свою зону ответственности, результаты не заставляют себя ждать.",
    "Забудьте о хаосе в таблицах и потерянных правках навсегда. Мы объединили передовые алгоритмы и интуитивный интерфейс, чтобы ваша команда могла сосредоточиться на том, что действительно имеет значение.",
    "Правильная организация документации — это фундамент устойчивого развития любого IT-продукта. Грамотный подход к структурированию базы знаний позволяет минимизировать издержки, повысить вовлеченность новичков и заложить основу для дальнейшего роста.",
    "Методология формирования единого информационного пространства помогает подразделениям адаптировать взаимодействие и поддерживать актуальность корпоративных регламентов без необходимости постоянного ручного контроля руководства.",
    "Качественная контент-стратегия строится вокруг потребностей аудитории и согласованности всех каналов коммуникации. Единая редакционная политика задает понятные стандарты публикации, укрепляет доверие читателей и повышает отдачу от каждого материала без увеличения нагрузки на команду.",
    "Цифровая трансформация перестала быть опцией для избранных — теперь она определяет жизнеспособность компании. Выигрышную позицию занимают организации, способные быстро перестраивать внутренние регламенты и превращать накопленную экспертизу в управляемый актив.",
    "Частая иллюзия растущих команд звучит соблазнительно: стоит купить модный трекер, и порядок появится сам собой. На самом деле софт лишь подсвечивает уже существующие разрывы в договоренностях. Порядок начинается там, где появляется личная ответственность за актуальность регламента.",
    "Создавайте документацию, к которой сотрудники возвращаются с удовольствием. Наш сервис берет на себя рутинную синхронизацию разделов и освобождает инженеров от бесконечных созвонов по уточнению деталей, чтобы вы запускали фичи в разы увереннее.",
    "Повышение качества внутренней коммуникации напрямую сказывается на скорости адаптации новых сотрудников. Четкое распределение ролей и регулярное обновление справочных материалов создают предсказуемую рабочую среду, снижая вероятность дублирования усилий между смежными группами.",
    "Комплексная модернизация корпоративного портала стала точкой отсчета для нового этапа масштабирования. Обновленная инфраструктура знаний объединила распределенные филиалы в едином контуре и обеспечила быстрый доступ к проверенным регламентам на всех уровнях управления.",
  ];
  for (const para of llmSlop2026) {
    assert.ok(
      checkText(para, { path: "llm.md", rules: ALL_RULES, profile: "article" }).length >= 1,
      `Ожидалось срабатывание на LLM-слоп: ${para}`,
    );
  }

  // TSX template literal: ${...} не склеивает соседние слова в ложные ошибки грамматики
  assert.deepEqual(
    checkText("export const msg = `Система позволяет оплатить ${item} за подписку.`;\n", { path: "T.tsx", rules: CORE_RULES }),
    [],
  );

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
  // В базовом core грамматика и орфография не проверяются (вынесено в --packs grammar)
  assert.deepEqual(checkText(gramBad, { path: "g.md", rules: CORE_RULES, profile: "article" }), []);
  const gramHits = checkText(gramBad, { path: "g.md", rules: ALL_RULES, profile: "article" });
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

  // Image/link attribute suffixes {width=... height=...} and -- nominal predicates
  const attrsList = [
    "1. Откройте раздел настроек в меню. ![](./menu.webp){width=2000px height=1250px}",
    "2. Подробнее читайте [в руководстве](https://example.org/docs){target=_blank}.",
    "3. Пункт без точки перед картинкой ![](./missing.png){width=1200px}",
    "",
    "Цель -- скорость. Результат -- ноль сбоев.",
  ].join("\n");
  const attrsHits = checkText(attrsList, { path: "attrs.md", rules: ALL_RULES, profile: "docs", listsMode: "sentences" });
  assert.deepEqual(
    attrsHits.map((f) => [f.line, f.rule_id]),
    [[3, "typo-list-period"]],
  );
  assert.equal(
    checkText("Цель -- скорость. Результат -- ноль сбоев.\n", { path: "dd.md", rules: ALL_RULES, profile: "article" }).some(
      (f) => f.rule_id === "slop-nominal-fragments",
    ),
    false,
  );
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
    assert.equal(res.config.lists, "ignore");

    const yoProper = path.join(tmp, "proper.md");
    fs.writeFileSync(yoProper, "Фёдор написал статью про счету без ё в тексте.\n", "utf8");
    const yoProperRes = initConfigFromCorpus({ corpusPath: yoProper });
    assert.equal(yoProperRes.telemetry.yo_words, 0);
    assert.equal(yoProperRes.config.yo, "mixed");

    const fixStdinErr = spawnSync(process.execPath, [BIN, "check", "--fix", "-"], {
      input: 'Текст\u200bс опечаткой и "кавычкой".\n',
      encoding: "utf8",
    });
    assert.equal(fixStdinErr.status, 0);

    const fixStdinBlocked = spawnSync(process.execPath, [BIN, "check", "--fix", "-"], {
      input: 'Текст рaбота и "кавычка".\n',
      encoding: "utf8",
    });
    assert.equal(fixStdinBlocked.status, 1);
    assert.ok(fixStdinBlocked.stdout.includes("«кавычка»"));
    assert.match(fixStdinBlocked.stderr, /artifact-mixed-script/);

    const ddCorpus = path.join(tmp, "dd.md");
    fs.writeFileSync(
      ddCorpus,
      [
        "Первый шаг -- запуск сборки.",
        "Второй шаг -- проверка ссылок.",
        "Третий шаг -- публикация результата.",
        "- Откройте настройки. ![](./s.png){width=800px}",
        "- Сохраните файл. ![](./s2.png){width=800px}",
        "- Запустите проверку. ![](./s3.png){width=800px}",
      ].join("\n"),
      "utf8",
    );
    const ddRes = initConfigFromCorpus({ corpusPath: ddCorpus, profile: "docs" });
    assert.equal(ddRes.config.keep_double_dash, true);
    assert.equal(ddRes.config.lists, "sentences");
    assert.equal(ddRes.telemetry.list_items_without_period, 0);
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

test("score separates technical defects from slop, --categories filters built-ins, abstract-paragraph handles JSON/TSX/suffixes, and contrast pairs hold", () => {
  // 1. Mixed-script typo under --categories neuroslop produces 0 findings and exit 0
  const catOnly = spawnSync(process.execPath, [BIN, "check", "--categories", "neuroslop", "--format", "json", "-"], {
    input: "Экспoрт\n",
    encoding: "utf8",
  });
  assert.equal(catOnly.status, 0);
  const catJson = JSON.parse(catOnly.stdout);
  assert.equal(catJson.errors, 0);
  assert.equal(catJson.warnings, 0);
  assert.equal(catJson.score.value, 0);

  // 2. Mixed-script typo in full check exits 1 with ERROR, keeps slop value 0, and never claims «0/100 (нет сигналов)»
  const fullArt = spawnSync(process.execPath, [BIN, "check", "--format", "text", "-"], {
    input: "Экспoрт\n",
    encoding: "utf8",
  });
  assert.equal(fullArt.status, 1);
  assert.match(fullArt.stdout, /artifact-mixed-script/);
  assert.match(fullArt.stdout, /Мест для проверки: 1 \(артефакты: 1\)/);
  assert.match(fullArt.stdout, /механика слопа: 0 совпадений/);
  assert.match(fullArt.stdout, /смысл и факты не проверены/);
  assert.equal(fullArt.stdout.includes("0/100 (нет сигналов)"), false);

  // 3. Single slop WARN in a short line never prints «чисто»
  const oneWarn = spawnSync(process.execPath, [BIN, "check", "--format", "score", "-"], {
    input: "На практике команда проверяет заявки вручную.\n",
    encoding: "utf8",
  });
  assert.equal(oneWarn.status, 0);
  assert.equal(oneWarn.stdout.trim(), "12/100 (единичные сигналы)");

  // 4. Contrast pairs: literal/technical contexts stay clean, pure promo fluff triggers
  const cleanSamples = [
    "Установите новый уровень доступа для гостя.",
    "Экосистема озера восстанавливалась три года.",
    "Мы перенесли 47 статей. До пятницы проверим ссылки.",
    "Честно, я трижды забыла сохранить черновик.",
    "Откройте «Настройки» и выберите «Экспорт».",
    "При удалении подразделения система отменяет согласование заявок этого подразделения и отправляет уведомление руководителю. Для восстановления согласования создайте копию заявки и выберите другое подразделение.",
  ];
  for (const sample of cleanSamples) {
    assert.deepEqual(
      checkText(sample, { path: "clean.md", profile: "docs", rules: ALL_RULES }),
      [],
      `Expected no findings on clean text: ${sample}`,
    );
  }

  const slopSamples = [
    "Наш сервис помогает бизнесу расти, а командам работать эффективнее.",
    "Без лишних усилий вы сможете сосредоточиться на том, что действительно важно.",
    "Откройте для себя мир безграничных возможностей.",
    "Теперь работать вместе стало ещё удобнее.",
    "Журнал аудита действий становится незаменимым помощником при разборе задач.",
  ];
  for (const sample of slopSamples) {
    assert.ok(
      checkText(sample, { path: "bad.md", profile: "article", rules: CORE_RULES }).length >= 1,
      `Expected core rule hit on: ${sample}`,
    );
  }

  // 5. slop-abstract-paragraph works across Markdown, JSON, TSX, survives trivial suffixes, and never merges adjacent TSX buttons
  const abstractPara =
    "Корпоративный сервис согласования заявок упорядочивает движение внутренних документов и укрепляет исполнительскую дисциплину в распределенных филиалах. Четкое разделение этапов рассмотрения сокращает издержки сопровождения и повышает предсказуемость сроков выполнения поручений.";
  for (const [fPath, src] of [
    ["a.md", `${abstractPara} Версия 2.`],
    ["a.md", `${abstractPara} Подробнее на сайте.`],
    ["a.json", JSON.stringify({ title: `${abstractPara} Версия 2.` })],
    ["a.tsx", `<p>${abstractPara} Подробнее на сайте.</p>`],
  ]) {
    assert.ok(
      checkText(src, { path: fPath, profile: "landing", rules: ALL_RULES }).some((f) => f.rule_id === "slop-abstract-paragraph"),
      `Expected slop-abstract-paragraph for ${fPath}: ${src.slice(0, 60)}`,
    );
  }
  const sameLineButtons =
    'export const Bar = () => (<div><button>Современное управление</button><button>Эффективное согласование</button><button>Регулярное обновление</button><button>Комплексное формирование</button><button>Централизованное подтверждение</button><button>Последовательная организация</button><button>Качественное сопровождение</button><button>Системное администрирование</button></div>);\n';
  assert.deepEqual(checkText(sameLineButtons, { path: "Bar.tsx", profile: "landing", rules: ALL_RULES }), []);

  // 6. MDX export line with inline JSX component is checked
  const mdxExport = 'export const Card = () => <Card title="Открывает новые горизонты"/>;\n';
  assert.ok(
    checkText(mdxExport, { path: "card.mdx", profile: "landing", rules: CORE_RULES }).some((f) => f.rule_id === "slop-empty-buzzwords"),
  );
});

test("default CLI runs full slop packs, emits two-stage model handoff hotspots, and avoids data-URI / mid-sentence punctuation FPs", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "antislop-handoff-"));
  try {
    // 1. Default check includes taste & marketing without --packs; --packs core restricts to core only
    const tasteFile = path.join(tmp, "taste.md");
    fs.writeFileSync(tasteFile, "Под капотом у модуля лежит очередь, но это экономит время и бюджет.\n", "utf8");
    const defRes = spawnSync(process.execPath, [BIN, "check", "--format", "json", tasteFile], { encoding: "utf8" });
    assert.equal(defRes.status, 0);
    const defJson = JSON.parse(defRes.stdout);
    assert.ok(defJson.findings.some((f) => f.rule_id === "slop-cliche-metaphor"));
    assert.ok(defJson.findings.some((f) => f.rule_id === "bur-promo-cliches"));
    assert.ok(defJson.coverage && defJson.coverage.mode === "mechanics_only");
    assert.ok(defJson.coverage.packs.includes("taste"));

    const coreRes = spawnSync(process.execPath, [BIN, "check", "--packs", "core", "--format", "json", tasteFile], { encoding: "utf8" });
    assert.equal(coreRes.status, 0);
    const coreJson = JSON.parse(coreRes.stdout);
    assert.equal(coreJson.findings.some((f) => f.rule_id === "slop-cliche-metaphor"), false);
    assert.deepEqual(coreJson.coverage.packs, ["core"]);

    // 2. Clean text with numbers, table, and long sentence >= 32 words triggers honest 0-match status + handoff coordinates
    const cleanRich = path.join(tmp, "clean-case.md");
    const longLine =
      "Команда поддержки ежедневно проверяет десятки заявок от корпоративных заказчиков и переносит типовые ответы в отдельный справочник с версионированием через репозиторий, чтобы инженеры быстрее находили ограничения тарифов и правила развертывания новых модулей на собственных серверах без ручной пересборки конфигураций.";
    fs.writeFileSync(
      cleanRich,
      [
        "# Разбор процесса",
        "",
        "Отдел поддержки сократил время ответа до 20 секунд. Тариф для 5 редакторов бесплатный.",
        "",
        "| Вариант | Лимит | Цена |",
        "| --- | --- | --- |",
        "| Базовый | 5 редакторов | 0 руб. |",
        "",
        longLine,
        "",
        '<img src="data:image/webp;base64,UklGRh4AAABXRUJQ;ABCD" alt="Схема" />',
        "",
      ].join("\n"),
      "utf8",
    );
    const textRes = spawnSync(process.execPath, [BIN, "check", "--semicolon", "error", cleanRich], { encoding: "utf8" });
    assert.equal(textRes.status, 0, textRes.stdout);
    assert.match(textRes.stdout, /механика слопа: 0 совпадений/);
    assert.match(textRes.stdout, /смысл и факты не проверены/);
    assert.match(textRes.stdout, /На допроверку модели/);
    assert.match(textRes.stdout, /длинные фразы/);
    assert.match(textRes.stdout, /таблицы: 1/);
    assert.match(textRes.stdout, /цифры\/цены\/даты:/);
    assert.equal(textRes.stdout.includes("typo-semicolon"), false);

    // 3. No-handoff hides text handoff block
    const noHand = spawnSync(process.execPath, [BIN, "check", "--no-handoff", cleanRich], { encoding: "utf8" });
    assert.equal(noHand.stdout.includes("На допроверку модели"), false);

    // 4. Multi-file check automatically populates series_repeats in handoff without failing strict on non-series run
    const s1 = path.join(tmp, "post-1.md");
    const s2 = path.join(tmp, "post-2.md");
    fs.writeFileSync(s1, "Первый тест системы прошел за пять минут. Ищите детали в отчете.\n", "utf8");
    fs.writeFileSync(s2, "Первый тест сборки занял восемь минут. Ищите детали в отчете.\n", "utf8");
    const multiJson = JSON.parse(spawnSync(process.execPath, [BIN, "check", "--format", "json", s1, s2], { encoding: "utf8" }).stdout);
    assert.ok(multiJson.handoff?.hotspots?.series_repeats?.repeated_openers?.length >= 1);
    assert.ok(multiJson.handoff?.hotspots?.series_repeats?.repeated_closers?.length >= 1);

    // 5. Audit fixes: mid-sentence year enumeration in grammar pack, expertise cliche, and empty adjective in docs
    const midYear = "Пилот в конце 2024 года, переезд в 2025 году, запуск портала в 2026 году.\n";
    assert.deepEqual(
      checkText(midYear, { path: "enum.md", profile: "article", rules: ALL_RULES }),
      [],
    );
    const expertiseHit = checkText("Отдел перенес свою экспертизу в обучение и шаблоны.\n", {
      path: "case.md",
      profile: "article",
      rules: CORE_RULES,
    });
    assert.ok(expertiseHit.some((f) => f.rule_id === "bur-promo-cliches"));
    const docsAdj = checkText("Редактор стал удобным инструментом для команды.\n", {
      path: "docs.md",
      profile: "docs",
      rules: CORE_RULES,
    });
    assert.ok(docsAdj.some((f) => f.rule_id === "bur-empty-adjectives"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
