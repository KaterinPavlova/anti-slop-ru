import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { DEFAULT_RULES_DIR, analyzeSeries, checkText, loadRules } from "../../src/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CASES_PATH = path.join(__dirname, "fixtures", "cases.json");

test("oracle behavior gate matches expected findings across all profiles", () => {
  const allRules = loadRules(DEFAULT_RULES_DIR, null, new Set(["all"]));
  const cases = JSON.parse(fs.readFileSync(CASES_PATH, "utf8"));
  assert.ok(cases.length >= 6);

  for (const c of cases) {
    const allowedPacks = new Set(["core", ...(c.packs || [])]);
    const rules = allRules.filter((r) => allowedPacks.has(r.pack || "core"));
    const actual = checkText(c.input, {
      path: c.path,
      rules,
      profile: c.profile,
      ...c.options,
    }).map((f) => ({ line: f.line, level: f.level, rule_id: f.rule_id }));

    assert.deepEqual(actual, c.expected, `Oracle mismatch in case "${c.name}": ${JSON.stringify(actual)}`);
  }
});

test("oracle series gate flags cloned openers and closers across posts", () => {
  const series = analyzeSeries([
    { path: "post1.md", text: "Знакомая история начинается в пятницу.\n\nА как у вас работает?\n" },
    { path: "post2.md", text: "Знакомая история снова повторяется.\n\nА как у вас устроено?\n" },
  ]);
  assert.equal(series.ok, false);
  assert.equal(series.repeated_openers[0].phrase, "знакомая история");
  assert.equal(series.repeated_closers[0].phrase, "а как у вас");

  const suffixSeries = analyzeSeries([
    { path: "a.md", text: "Первая заметка. Напишите в комментариях." },
    { path: "b.md", text: "Вторая заметка. Поделитесь в комментариях." },
  ]);
  assert.equal(suffixSeries.ok, false);
  assert.ok(suffixSeries.repeated_closers.some((c) => c.phrase.includes("комментариях")));
});
