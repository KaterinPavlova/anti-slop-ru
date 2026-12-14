import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { analyzeSeries, analyzeText, compareFidelity } from "../src/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CLI = path.join(ROOT, "bin", "anti-slop-ru.mjs");

test("analyzeText ignores code and protects abbreviations", () => {
  const sample =
    "---\ntitle: Тест\n---\n" +
    "# Заголовок\n\n" +
    "Короткий факт. Но длинное объяснение, которое показывает сбой на стенде у И. И. Иванова, т. е. без кэша.\n" +
    "```python\nx = 1\n```\n";
  const m = analyzeText(sample, { path: "sample.md" });
  assert.equal(m.sentences, 2);
  assert.ok(m.p90_words > m.median_words);
  assert.ok(m.subord_per_sent > 0);
  const mBom = analyzeText("\ufeff" + sample, { path: "sample.md" });
  assert.equal(mBom.words, m.words);
  assert.equal(mBom.sentences, m.sentences);

  const abbrAndShort = analyzeText("Бывает. Работает. В 1995 г. и XX в. книга вышла в свет.", { path: "abbr.md" });
  assert.equal(abbrAndShort.sentences, 3);

  const heavy = analyzeText(
    "Проблема отсутствия автоматизации тестирования безопасности приложений проверяет проверку документации. Проверка прошла успешно.",
    { path: "heavy.md" },
  );
  assert.ok(typeof heavy.flesch_ru === "number" && heavy.flesch_ru >= 0 && heavy.flesch_ru <= 100);
  assert.ok(heavy.genitive_chains >= 1);
  assert.ok(heavy.tautologies.some((t) => t.stem === "провер"));
});

test("shape --compare detects flattening, fidelity shifts, and preserves lively edit", () => {
  const beforeText =
    "Честно, сначала я думал, что проблема только в одном парсере, который читал таблицы без заголовков.\n" +
    "Оказалось хуже.\n" +
    "Когда мы включили поток событий на настоящих документах, которые принесли редакторы после майских праздников, часть строк просто пропала.\n" +
    "Бывает и так.\n" +
    "Пришлось, как это обычно и выходит, отложить релиз и руками разобрать старые логи, потому что без них причина вообще не сходилась.\n" +
    "Кстати, в итоге баг нашелся за десять минут.\n";
  const flattenedText =
    "Сначала мы изучили работу парсера. Таблицы без заголовков вызывали ошибку. " +
    "Поток событий запустили на документах. Часть строк пропала. " +
    "Релиз перенесли. Инженеры проверили старые логи. Баг исправили за десять минут.\n";
  const preservedText =
    "Честно, я сперва думал, что сбоит только парсер таблиц без заголовков.\n" +
    "Оказалось хуже.\n" +
    "Когда мы пустили поток событий на документах редакторов после майских, часть строк просто пропала.\n" +
    "Бывает.\n" +
    "Пришлось, как обычно и бывает, отложить релиз и разобрать логи, потому что без них причина не сходилась.\n" +
    "Кстати, баг нашелся за десять минут.\n";

  const srcText =
    "Если на входе данные неполные, то система только сохраняет черновик и может предупредить тебя.\n" +
    "Сначала ты проверяешь файл, потом отправляешь отчет. «Вы можете уточнить детали у коллеги».\n";
  const driftedText =
    "Если на входе данные неполные. То система сохраняет черновик и всегда предупреждает вас, поэтому ошибки не возникают.\n" +
    "Сначала вы проверяете файл. Потом отправляете отчет из-за регламента.\n";
  const okSrcText =
    "Если на входе данные неполные, то сервис только сохраняет черновик и может предупредить тебя.\n" +
    "Сначала ты проверяешь файл, потом отправляешь отчет. «Вы можете уточнить детали у коллеги».\n";

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "antislop-shape-"));
  try {
    const pBefore = path.join(tmp, "before.md");
    const pFlat = path.join(tmp, "flat.md");
    const pOk = path.join(tmp, "ok.md");
    fs.writeFileSync(pBefore, beforeText, "utf8");
    fs.writeFileSync(pFlat, flattenedText, "utf8");
    fs.writeFileSync(pOk, preservedText, "utf8");

    const badProc = spawnSync(process.execPath, [CLI, "shape", "--compare", pBefore, pFlat, "--format", "json", "--strict"], { encoding: "utf8" });
    assert.equal(badProc.status, 1);
    const badJson = JSON.parse(badProc.stdout);
    assert.equal(badJson.verdict.flattened, true);
    assert.ok(badJson.verdict.reasons.length > 0);

    const okProc = spawnSync(process.execPath, [CLI, "shape", "--compare", pBefore, pOk, "--format", "json", "--strict"], { encoding: "utf8" });
    assert.equal(okProc.status, 0, okProc.stdout);
    const okJson = JSON.parse(okProc.stdout);
    assert.equal(okJson.verdict.flattened, false);
    assert.equal(okJson.verdict.fidelity_ok, true);

    const pSrc = path.join(tmp, "src.md");
    const pBad = path.join(tmp, "bad.md");
    const pSrcOk = path.join(tmp, "src_ok.md");
    fs.writeFileSync(pSrc, srcText, "utf8");
    fs.writeFileSync(pBad, driftedText, "utf8");
    fs.writeFileSync(pSrcOk, okSrcText, "utf8");

    const fidBad = spawnSync(process.execPath, [CLI, "shape", "--compare", pSrc, pBad, "--format", "json", "--strict"], { encoding: "utf8" });
    assert.equal(fidBad.status, 1);
    const verdict = JSON.parse(fidBad.stdout).verdict;
    assert.equal(verdict.fidelity_ok, false);
    assert.ok(verdict.fidelity.modality_missing.includes("только"));
    assert.ok(verdict.fidelity.modality_added.includes("всегда"));
    assert.ok(verdict.fidelity.causality_added.length > 0);
    assert.equal(verdict.fidelity.address_before, "informal");
    assert.equal(verdict.fidelity.address_after, "formal");
    assert.ok(verdict.fidelity.broken_pairs.includes("если … то"));
    assert.ok(verdict.fidelity.broken_pairs.includes("сначала … потом"));

    const fidOk = spawnSync(process.execPath, [CLI, "shape", "--compare", pSrc, pSrcOk, "--format", "json", "--strict"], { encoding: "utf8" });
    assert.equal(fidOk.status, 0);
    assert.equal(JSON.parse(fidOk.stdout).verdict.fidelity_ok, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("analyzeSeries detects cloned openers and closers across a series", () => {
  const rep = analyzeSeries([
    { path: "1.md", text: "Знакомая история начинается утром. Команды теряют заметки.\n\nА как у вас устроен процесс?\n" },
    { path: "2.md", text: "Знакомая история повторяется снова. Сервис падает без логов.\n\nА как у вас устроен поиск?\n" },
    { path: "3.md", text: "Вчера потеряли три часа на сверку. Регламент перенесли.\n\nГде именно рвется передача правок?\n" },
  ]);
  assert.equal(rep.ok, false);
  assert.equal(rep.repeated_openers.length, 1);
  assert.equal(rep.repeated_closers.length, 1);

  const suffixSeries = analyzeSeries(
    [
      { path: "a.md", text: "Первая заметка.\n\nНапишите в комментариях.\n\n--- comment позже" },
      { path: "b.md", text: "Вторая заметка.\n\nПоделитесь в комментариях.\n\n--- comment ответ" },
    ],
    { commentSeparator: "^[ \\t]*---[ \\t]*comment\\b" },
  );
  assert.equal(suffixSeries.ok, false);
  assert.ok(suffixSeries.repeated_closers.some((c) => c.phrase.includes("комментариях")));
});

test("compareFidelity aligns with editing-clarity and guards numbers and links", () => {
  const clarityBefore = "Команда имеет возможность обновить отчет, так как данные готовы. Система не только быстрая, но и точная.";
  const clarityAfter = "Команда может обновить отчет, потому что данные готовы. Система быстрая и точная.";
  const clarityRes = compareFidelity(clarityBefore, clarityAfter);
  assert.equal(clarityRes.ok, true, JSON.stringify(clarityRes.issues));

  const numBefore = "Сервис экономит 15% бюджета; см. [отчет](https://example.org/docs).";
  const numAfter = "Сервис экономит 40% бюджета; см. подробности на сайте.";
  const numRes = compareFidelity(numBefore, numAfter);
  assert.equal(numRes.ok, false);
  assert.ok(numRes.details.numbers_missing.includes("15%"));
  assert.ok(numRes.details.numbers_added.includes("40%"));
  assert.ok(numRes.details.links_missing.includes("https://example.org/docs"));

  // Editorial placeholders [уточнить: ...], [Автору: ...], and (вопрос автору: ...) do not fail compareFidelity
  const edBefore = "После запуска сборка отчетов ускорилась втрое: время сократилось с 6 часов до 4 часов.";
  const edAfterOk = "После запуска время сборки отчетов сократилось с 6 часов до 4 часов [уточнить цифру: в исходнике 6 / 4 = 1,5, а не втрое].";
  assert.equal(compareFidelity(edBefore, edAfterOk).ok, true);
  const edAuthorNote = "После запуска время сборки отчетов сократилось с 6 часов до 4 часов [Автору: не подтверждено «втрое» (6 / 4 = 1,5)].";
  assert.equal(compareFidelity(edBefore, edAuthorNote).ok, true);

  // JSX component blocks in .md files split cleanly into sentences instead of collapsing to 1 giant block
  const jsxMd = [
    "---",
    'title: "Тест"',
    "---",
    '<hero-banner title="Проверка регламентов" description="Редактор добавляет вопросы прямо в статью, а читатель отвечает на странице" />',
    "<card-grid>",
    '  <item title="Быстрый старт">Сотрудник читает статью и сразу отвечает на вопросы</item>',
    '  <item title="Отчеты по тестам">Руководитель видит статусы прохождения без ручного сбора</item>',
    "</card-grid>",
  ].join("\n");
  const jsxMetrics = analyzeText(jsxMd, { path: "landing.md" });
  assert.ok(jsxMetrics.sentences >= 5, `expected >= 5 sentences, got ${jsxMetrics.sentences}`);
  assert.ok(jsxMetrics.p90_words <= 25, `expected reasonable p90_words, got ${jsxMetrics.p90_words}`);
  assert.ok(jsxMetrics.flesch_ru > 0);

  // HTML <table> cells (inline and multiline) split into separate sentences without tag leakage
  const htmlTableMd = [
    "Короткое введение перед таблицей параметров. Вторая фраза поясняет формат.",
    "",
    '<table header="row">',
    "<colgroup><col width=\"200\"/><col width=\"300\"/></colgroup>",
    "<tr><td>Параметр</td><td>Значение</td><td>Описание</td></tr>",
    "<tr>",
    "  <td>",
    "",
    "    `PORT`",
    "",
    "  </td>",
    "  <td>",
    "",
    "    По умолчанию: `8080`",
    "",
    "  </td>",
    "  <td>",
    "",
    "    - Задает порт HTTP-сервера",
    "    - Применяется после перезапуска",
    "",
    "  </td>",
    "</tr>",
    "</table>",
    "",
    "Смотрите схему ![Схема](./diagram.png){width=1200px height=600px} ниже.",
  ].join("\n");
  const tblMetrics = analyzeText(htmlTableMd, { path: "table.md" });
  assert.ok(tblMetrics.sentences >= 7, `expected >= 7 sentences, got ${tblMetrics.sentences}`);
  assert.ok(tblMetrics.p90_words <= 15, `expected compact p90_words, got ${tblMetrics.p90_words}`);
  assert.ok(tblMetrics.flesch_ru > 30, `expected readable flesch_ru, got ${tblMetrics.flesch_ru}`);

  const tblChanged = htmlTableMd.replace("По умолчанию: `8080`", "До 5 попыток");
  const tblFid = compareFidelity(htmlTableMd, tblChanged);
  assert.equal(tblFid.ok, false);
  assert.ok(tblFid.details.numbers_added.includes("5"));

  // ASCII double-dash breaks genitive chains just like em-dash
  const ddChain = analyzeText("Срок согласования проекта -- проблема отдела снабжения.");
  assert.equal(ddChain.genitive_chains, 0);
});
