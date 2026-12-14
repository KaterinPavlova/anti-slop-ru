// @ts-check
export {
  CODE_EXTS,
  ConfigError,
  DEFAULT_CLI_PACKS,
  PROFILES,
  SKIP_DIRS,
  SUPPORTED_EXTS,
  findConfig,
  globMatch,
  isIgnoredPath,
  parseConfigSettings,
  validateConfigData,
} from "./config/schema.mjs";
export { checkStars, checkText } from "./engine/checkers.mjs";
export { fixTypography } from "./engine/fix.mjs";
export { buildHandoff } from "./engine/handoff.mjs";
export { initConfigFromCorpus } from "./engine/init.mjs";
export { DEFAULT_RULES_DIR, REPO_ROOT, compileRuleItems, discoverPacks, loadRules, pyRegexToJs, validateRegexSafety } from "./engine/regex.mjs";
export { computeSlopScore, countApproxWords } from "./engine/score.mjs";
export { analyzeSeries, analyzeText, compareFidelity, compareFromGit, compareShapes, extractProseText } from "./engine/shape.mjs";
export { buildRegex, extractCandidatePhrase, extractPairsFromDiff, proposeRule, scanCorpus, teachFromGit, testPatternOnExamples } from "./engine/propose.mjs";
export {
  CONNECTOR_CATALOG,
  connectTool,
  normalizeIntegrations,
  probeEnvironment,
  recommendConnectors,
  runIntegrationsAsync,
} from "./integrations/index.mjs";
export { parseFrontmatterWithLists } from "./extractors/frontmatter.mjs";
export { buildIgnoreMap, iterProseLines, maskInlineQuotes, replaceInlineCodeSpans, stripNonProseSpans } from "./extractors/markdown.mjs";
export { evaluatePostWriteHook, extractHookTargets } from "./hooks/post-write.mjs";
export { detectHarnesses, installToolkit, parseJsonc, runDoctor } from "./install/index.mjs";
export { formatReport } from "./reporters/index.mjs";
