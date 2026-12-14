import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { DEFAULT_RULES_DIR, compileRuleItems, discoverPacks, loadRules, pyRegexToJs, validateRegexSafety } from "../src/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

test("all JSON rules validate schema, ReDoS safety, and match bad/good examples", () => {
  const files = fs.readdirSync(DEFAULT_RULES_DIR).filter((f) => f.endsWith(".json") && !f.endsWith(".schema.json")).sort();
  assert.equal(files.length, 9);
  const seenIds = new Set();

  for (const file of files) {
    const data = JSON.parse(fs.readFileSync(path.join(DEFAULT_RULES_DIR, file), "utf8"));
    assert.ok(data.category, `${file} missing category`);
    assert.ok(Array.isArray(data.rules), `${file} missing rules array`);

    for (const item of data.rules) {
      assert.ok(!seenIds.has(item.id), `duplicate rule id: ${item.id}`);
      seenIds.add(item.id);
      assert.ok(["WARN", "ERROR"].includes(item.severity), item.id);
      assert.ok(item.why, `${item.id} missing why`);
      assert.ok(item.replace_with, `${item.id} missing replace_with`);
      assert.equal(validateRegexSafety(item.pattern), null, `ReDoS risk in ${item.id}`);

      let flags = "";
      for (const fl of item.flags || ["IGNORECASE"]) {
        if (fl === "IGNORECASE" && !flags.includes("i")) flags += "i";
      }
      const rx = pyRegexToJs(item.pattern, flags);
      for (const bad of item.examples.bad) {
        assert.ok(rx.test(bad), `${item.id} must match bad: ${bad}`);
      }
      for (const good of item.examples.good) {
        assert.ok(!rx.test(good), `${item.id} must NOT match good: ${good}`);
      }
    }
  }
});

test("pyRegexToJs supports inline flags, Python escapes, and compileRuleItems validates inputs", () => {
  assert.ok(pyRegexToJs("(?i)\\bтест\\b").test("Тест"));
  assert.ok(pyRegexToJs("a\\-b\\&c\\#\\ ").test("a-b&c# "));
  assert.ok(pyRegexToJs("\\Wтест\\W").test(" тест!"));
  assert.ok(pyRegexToJs("[\\W]").test("!"));

  const rules = loadRules(DEFAULT_RULES_DIR);
  assert.ok(rules.length >= 25);
  const allRules = loadRules(DEFAULT_RULES_DIR, null, new Set(["all"]));
  assert.ok(allRules.length >= 45);
  const packs = discoverPacks(DEFAULT_RULES_DIR);
  assert.equal(packs.length, 9);
  assert.deepEqual(
    packs.filter((p) => !p.default).map((p) => p.pack).sort(),
    ["ai-tech", "grammar", "infostyle", "marketing", "taste"],
  );
  const withTech = loadRules(DEFAULT_RULES_DIR, null, new Set(["ai-tech"]));
  assert.ok(withTech.length > rules.length);
  const withMarketing = loadRules(DEFAULT_RULES_DIR, null, new Set(["marketing"]));
  assert.ok(withMarketing.some((r) => r.id === "bur-product-categories"));
  assert.equal(rules.some((r) => r.id === "bur-product-categories"), false);
  assert.throws(() => compileRuleItems([{ id: "bad", pattern: "тест", profiles: 123 }]));

  assert.notEqual(validateRegexSafety("(?:(?:a)+)+"), null);
  assert.notEqual(validateRegexSafety("(a|a)+"), null);
  assert.notEqual(validateRegexSafety("(.+)*"), null);
  assert.equal(validateRegexSafety("\\bтест(?:а|у)?\\b"), null);
});
