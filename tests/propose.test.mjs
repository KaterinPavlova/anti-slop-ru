import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { DEFAULT_RULES_DIR, buildRegex, initConfigFromCorpus, testPatternOnExamples } from "../src/index.mjs";
import { guessCategory } from "../src/engine/propose.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CLI = path.join(ROOT, "bin", "anti-slop-ru.mjs");

test("propose auto-extracts phrase, applies to .antislop.json, and avoids duplicates", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "antislop-prop-"));
  try {
    const cfg = path.join(tmp, ".antislop.json");
    const corpusDoc = path.join(tmp, "clean.md");
    fs.writeFileSync(corpusDoc, "Команда обновляет документы каждую неделю.\n", "utf8");

    const proc = spawnSync(
      process.execPath,
      [
        CLI, "propose",
        "--bad", "Отчет собирается на регулярной основе.",
        "--good", "Отчет собирается каждую пятницу.",
        "--corpus", corpusDoc,
        "--scope", "project",
        "--config", cfg,
        "--apply",
        "--format", "json",
      ],
      { encoding: "utf8" },
    );
    assert.equal(proc.status, 0, proc.stderr);
    const res = JSON.parse(proc.stdout);
    assert.equal(res.status, "ready");
    assert.equal(res.applied, true);
    assert.deepEqual(res.corpus_hits, []);
    assert.equal(res.validation.matches_bad, true);
    assert.equal(res.validation.skips_good, true);

    const draft = path.join(tmp, "draft.md");
    fs.writeFileSync(draft, "Скрипт запускаем на регулярной основе.\n", "utf8");
    const lintRes = spawnSync(process.execPath, [CLI, "check", "--format", "json", draft], { encoding: "utf8" });
    assert.equal(lintRes.status, 0);
    assert.ok(JSON.parse(lintRes.stdout).findings.some((f) => f.rule_id === res.rule.id));

    // Duplicate rule detection
    const dupRes = spawnSync(
      process.execPath,
      [
        CLI, "propose",
        "--bad", "На практике команды делают так.",
        "--good", "Команды делают так.",
        "--phrase", "на практике",
        "--config", cfg,
        "--format", "json",
      ],
      { encoding: "utf8" },
    );
    assert.equal(dupRes.status, 0);
    assert.equal(JSON.parse(dupRes.stdout).status, "already_covered");

    // Full rewrite -> prose_guideline
    const proseRes = spawnSync(
      process.execPath,
      [
        CLI, "propose",
        "--bad", "Мы добавили интеграцию для ускорения работы отдела.",
        "--good", "Менеджеры видят заявки из формы через две секунды после отправки.",
        "--format", "json",
      ],
      { encoding: "utf8" },
    );
    assert.equal(proseRes.status, 0);
    assert.equal(JSON.parse(proseRes.stdout).status, "prose_guideline");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("propose builds safe regexes without invalid escapes and supports --diff and --from-git", () => {
  const pat = buildRegex("бизнес-ценность", { stem: false });
  assert.ok(!pat.includes("\\-"));

  const patAlmost = buildRegex("почти", { stem: true });
  const [badOk, goodOk] = testPatternOnExamples(patAlmost, ["Почти готово."], ["Почта пришла."]);
  assert.ok(badOk && goodOk);

  assert.equal(guessCategory("под ключ"), "marketing");
  assert.equal(guessCategory("осуществлять контроль"), "infostyle");
  assert.equal(guessCategory("тихо падает"), "calques");
  const [adjBad, adjGood] = testPatternOnExamples(buildRegex("штатный режим", { stem: true }), ["Сервис работает в штатном режиме."], ["Штаб переехал."]);
  assert.ok(adjBad && adjGood);
  const [liveBad, liveGood] = testPatternOnExamples(buildRegex("живой пример", { stem: true }), ["Посмотрите живые примеры в статье."], ["Животное ушло."]);
  assert.ok(liveBad && liveGood);

  const sampleInit = initConfigFromCorpus({ corpusPath: path.join(ROOT, "examples", "sample.md") });
  assert.equal(sampleInit.config.yo, "forbid");
  assert.equal(sampleInit.config.semicolon, "ignore");

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "antislop-prop-git-"));
  try {
    const repo = path.join(tmp, "repo");
    const other = path.join(tmp, "other");
    fs.mkdirSync(repo);
    fs.mkdirSync(other);
    spawnSync("git", ["init"], { cwd: repo });
    spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    spawnSync("git", ["config", "user.name", "Tester"], { cwd: repo });
    const article = path.join(repo, "post.md");
    fs.writeFileSync(article, "Сервис стабильно работает в штатном режиме.\n", "utf8");
    spawnSync("git", ["add", "post.md"], { cwd: repo });
    spawnSync("git", ["commit", "-m", "init"], { cwd: repo });
    fs.writeFileSync(article, "Сервис работает с перебоями.\n", "utf8");

    const tsxCorpus = path.join(repo, "Hero.tsx");
    fs.writeFileSync(tsxCorpus, "// в штатном режиме внутри комментария\nexport const Msg = 'Чистый интерфейс.';\n", "utf8");

    const gitProc = spawnSync(
      process.execPath,
      [CLI, "propose", "--from-git", article, "--phrase", "в штатном режиме", "--corpus", tsxCorpus, "--format", "json"],
      { cwd: other, encoding: "utf8" },
    );
    assert.equal(gitProc.status, 0, gitProc.stderr);
    const gitPayload = JSON.parse(gitProc.stdout);
    assert.equal(gitPayload.status, "ready");
    assert.deepEqual(gitPayload.corpus_hits, []);

    const rulesCopy = path.join(tmp, "rules");
    fs.cpSync(DEFAULT_RULES_DIR, rulesCopy, { recursive: true });
    const diffText = "--- a/article.md\n+++ b/article.md\n@@ -1 +1 @@\n-Наша команда имеет богатый опыт внедрения.\n+Мы внедрили систему в 14 компаниях.\n";
    const diffProc = spawnSync(
      process.execPath,
      [CLI, "propose", "--diff", "-", "--phrase", "богатый опыт", "--category", "bureaucracy", "--scope", "global", "--rules-dir", rulesCopy, "--apply", "--format", "json"],
      { input: diffText, encoding: "utf8" },
    );
    assert.equal(diffProc.status, 0, diffProc.stderr);
    const diffPayload = JSON.parse(diffProc.stdout);
    assert.equal(diffPayload.applied, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("init --from calibrates .antislop.json from clean corpus without skipping rules/ or tests/ user dirs", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "antislop-init-"));
  try {
    const docsDir = path.join(tmp, "corpus");
    const userTestsDir = path.join(docsDir, "tests");
    fs.mkdirSync(userTestsDir, { recursive: true });

    fs.writeFileSync(
      path.join(docsDir, "one.md"),
      "Ещё один отчёт готов; система работает.\n- первый пункт\n- второй пункт\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(userTestsDir, "two.md"),
      "Вперёд и только вперёд.\n- третий пункт\n- четвёртый пункт\n",
      "utf8",
    );

    const cfgPath = path.join(tmp, ".antislop.json");
    const dryRes = spawnSync(
      process.execPath,
      [CLI, "init", "--from", docsDir, "--out", cfgPath, "--format", "json"],
      { encoding: "utf8" },
    );
    assert.equal(dryRes.status, 0, dryRes.stderr);
    assert.equal(fs.existsSync(cfgPath), false);

    const initRes = spawnSync(
      process.execPath,
      [CLI, "init", "--from", docsDir, "--out", cfgPath, "--write", "--format", "json"],
      { encoding: "utf8" },
    );
    assert.equal(initRes.status, 0, initRes.stderr);
    const payload = JSON.parse(initRes.stdout);
    assert.equal(payload.analyzed_files, 2);
    assert.equal(payload.config.yo, "require");
    assert.equal(payload.config.semicolon, "ignore");
    assert.equal(payload.config.lists, "no-period");
    assert.ok(fs.existsSync(cfgPath));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
