#!/usr/bin/env node
// @ts-check
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_RULES_DIR,
  checkText,
  computeSlopScore,
  countApproxWords,
  loadRules,
} from "../src/index.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORPUS_PATH = path.join(HERE, "digital-corpus.json");

const GATES = {
  maxCleanFpCore: 0,
  maxCleanFpAll: 0,
  minCoreRecallPct: 50,
  minDevRecallPct: 85,
  minHoldoutRecallPct: 65,
  minHoldoutExplicitPct: 90,
  minHoldoutModeratePct: 30,
  minHoldoutSmoothPct: 85,
  minFormatParitySmoothPct: 90,
};

/**
 * Вычисляет процент с округлением до десятых.
 * @param {number} num
 * @param {number} den
 * @returns {number}
 */
function pct(num, den) {
  return den === 0 ? 0 : Math.round((num / den) * 1000) / 10;
}

/**
 * Группирует бинарные попадания по значению поля элемента корпуса.
 * @param {Array<Record<string, any>>} items
 * @param {(item: Record<string, any>) => boolean} isDetected
 * @param {string} field
 */
function groupRecall(items, isDetected, field) {
  /** @type {Record<string, { detected: number, total: number, recallPct: number }>} */
  const groups = {};
  for (const item of items) {
    const key = String(item[field] || "unknown");
    if (!groups[key]) groups[key] = { detected: 0, total: 0, recallPct: 0 };
    groups[key].total += 1;
    if (isDetected(item)) groups[key].detected += 1;
  }
  for (const bucket of Object.values(groups)) {
    bucket.recallPct = pct(bucket.detected, bucket.total);
  }
  return groups;
}

/**
 * Прогоняет один набор правил на конкретном срезе (`dev`, `holdout` или `all`).
 * @param {Array<Record<string, any>>} slopItems
 * @param {Array<Record<string, any>>} cleanItems
 * @param {Array<Record<string, any>>} rules
 */
function evaluateSplit(slopItems, cleanItems, rules) {
  /** @type {Set<string>} */
  const detectedSlop = new Set();
  /** @type {Array<{ id: string, genre: string, tier: string, profile: string }>} */
  const missedSlop = [];

  for (const item of slopItems) {
    const findings = checkText(item.text, { path: `${item.id}.md`, rules, profile: item.profile });
    if (findings.length > 0) {
      detectedSlop.add(item.id);
    } else {
      missedSlop.push({ id: item.id, genre: item.genre, tier: item.tier, profile: item.profile });
    }
  }

  /** @type {Array<{ id: string, genre: string, rules: string[], score: number }>} */
  const cleanFp = [];
  for (const item of cleanItems) {
    const findings = checkText(item.text, { path: `${item.id}.md`, rules, profile: item.profile });
    if (findings.length > 0) {
      const score = computeSlopScore(findings, countApproxWords(item.text)).value;
      cleanFp.push({
        id: item.id,
        genre: item.genre,
        rules: findings.map((f) => f.rule_id),
        score,
      });
    }
  }

  const isHit = (/** @type {Record<string, any>} */ item) => detectedSlop.has(item.id);

  return {
    slop: {
      detected: detectedSlop.size,
      total: slopItems.length,
      recallPct: pct(detectedSlop.size, slopItems.length),
      byTier: groupRecall(slopItems, isHit, "tier"),
      byGenre: groupRecall(slopItems, isHit, "genre"),
      missed: missedSlop,
    },
    clean: {
      fpCount: cleanFp.length,
      total: cleanItems.length,
      fpPct: pct(cleanFp.length, cleanItems.length),
      failures: cleanFp,
    },
  };
}

/**
 * Оценивает корпус цифровых текстов (`core` и `--packs all` без `grammar`) на `dev` и `holdout`.
 */
export function runCorpusEval() {
  const corpus = JSON.parse(fs.readFileSync(CORPUS_PATH, "utf8"));
  const slopAll = Array.isArray(corpus.slop) ? corpus.slop : [];
  const cleanAll = Array.isArray(corpus.clean) ? corpus.clean : [];

  const coreRules = loadRules(DEFAULT_RULES_DIR);
  const allAntislopRules = loadRules(DEFAULT_RULES_DIR, null, new Set(["all"])).filter(
    (r) => r.pack !== "grammar",
  );

  const modes = {
    core: coreRules,
    all_antislop: allAntislopRules,
  };

  const t0 = performance.now();
  /** @type {Record<string, any>} */
  const results = {};

  for (const [modeName, rules] of Object.entries(modes)) {
    const devSlop = slopAll.filter((x) => x.split === "dev");
    const devClean = cleanAll.filter((x) => x.split === "dev");
    const holdoutSlop = slopAll.filter((x) => x.split === "holdout");
    const holdoutClean = cleanAll.filter((x) => x.split === "holdout");

    results[modeName] = {
      dev: evaluateSplit(devSlop, devClean, rules),
      holdout: evaluateSplit(holdoutSlop, holdoutClean, rules),
      all: evaluateSplit(slopAll, cleanAll, rules),
    };
  }

  const durationMs = Math.round((performance.now() - t0) * 10) / 10;
  const allSplit = results.all_antislop;
  const holdoutExplicitPct = allSplit.holdout.slop.byTier.explicit?.recallPct ?? 0;
  const holdoutModeratePct = allSplit.holdout.slop.byTier.moderate?.recallPct ?? 0;
  const holdoutSmoothPct = allSplit.holdout.slop.byTier.smooth?.recallPct ?? 0;

  const holdoutSmooth = slopAll.filter((x) => x.split === "holdout" && x.tier === "smooth");
  const formatParity = {};
  for (const ext of ["md", "json", "tsx"]) {
    const checkFmt = (suffix) => {
      const hits = holdoutSmooth.filter((item) => {
        const txt = `${item.text}${suffix}`;
        const src = ext === "json" ? JSON.stringify({ title: txt }) : ext === "tsx" ? `<p>${txt}</p>` : txt;
        return checkText(src, { path: `${item.id}.${ext}`, rules: allAntislopRules, profile: item.profile }).length > 0;
      }).length;
      return pct(hits, holdoutSmooth.length);
    };
    formatParity[ext] = {
      basePct: checkFmt(""),
      withVersionSuffixPct: checkFmt(" Версия 2."),
      withMoreSuffixPct: checkFmt(" Подробнее на сайте."),
    };
  }
  const formatParityOk = Object.values(formatParity).every(
    (m) =>
      m.basePct >= GATES.minFormatParitySmoothPct &&
      m.withVersionSuffixPct >= GATES.minFormatParitySmoothPct &&
      m.withMoreSuffixPct >= GATES.minFormatParitySmoothPct,
  );

  const ok =
    results.core.all.clean.fpCount <= GATES.maxCleanFpCore &&
    allSplit.all.clean.fpCount <= GATES.maxCleanFpAll &&
    results.core.all.slop.recallPct >= GATES.minCoreRecallPct &&
    allSplit.dev.slop.recallPct >= GATES.minDevRecallPct &&
    allSplit.holdout.slop.recallPct >= GATES.minHoldoutRecallPct &&
    holdoutExplicitPct >= GATES.minHoldoutExplicitPct &&
    holdoutModeratePct >= GATES.minHoldoutModeratePct &&
    holdoutSmoothPct >= GATES.minHoldoutSmoothPct &&
    formatParityOk;

  return {
    ok,
    durationMs,
    corpus: {
      slopTotal: slopAll.length,
      cleanTotal: cleanAll.length,
    },
    gates: GATES,
    formatParity,
    modes: results,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url).endsWith(process.argv[1].replace(/^.*[/\\]/, ""))) {
  const rep = runCorpusEval();
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(rep, null, 2));
  } else {
    const allM = rep.modes.all_antislop;
    const coreM = rep.modes.core;
    console.log(
      `corpus-eval: dev=${allM.dev.slop.detected}/${allM.dev.slop.total} (${allM.dev.slop.recallPct}%), ` +
      `holdout=${allM.holdout.slop.detected}/${allM.holdout.slop.total} (${allM.holdout.slop.recallPct}%, ` +
      `explicit=${allM.holdout.slop.byTier.explicit.detected}/${allM.holdout.slop.byTier.explicit.total}, ` +
      `smooth=${allM.holdout.slop.byTier.smooth.detected}/${allM.holdout.slop.byTier.smooth.total}), ` +
      `core=${coreM.all.slop.detected}/${coreM.all.slop.total} (${coreM.all.slop.recallPct}%), ` +
      `cleanFP=${allM.all.clean.fpCount}/${allM.all.clean.total}, time=${rep.durationMs}ms`,
    );
    if (!rep.ok) console.log(JSON.stringify(rep, null, 2));
  }
  assert.equal(rep.ok, true, "Corpus eval gates failed");
}
