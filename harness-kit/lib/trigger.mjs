/**
 * Trigger test (DESIGN.md §3.13 exports, §8 behaviour, §13 T1–T11).
 *
 * Proves the skill cut routes: each prompt of a corpus runs once per host in a
 * clean, throwaway session with the plugins under test loaded, and the first
 * skill the model loads is scored against the case's label. A near-miss that
 * lands on a forbidden plugin is a takeover, and one takeover fails the gate.
 *
 *   Claude Code: `claude -p <prompt> --output-format stream-json ...`; routed =
 *     the first `Skill` tool call of the top-level assistant (`input.skill`).
 *   Codex: `codex exec --json ...`; routed = the first SKILL.md path found in
 *     a tool item (never in reasoning, a message or an error); the child is
 *     stopped there.
 *
 * Owned by builder B4. Imports util and schema only; `hosts.hostEnv`,
 * `hosts.runHostCli`, `hosts.hostVersion` and `ledger.appendLine` are used by
 * their DESIGN.md signatures through lazy imports (so this module loads while
 * those builders' files are missing) and are injected in tests.
 *
 * Privacy: result and summary files name cases by id and never hold prompt
 * text. Keys reach only the child of their own arm. The owner's own profile
 * folders are only read (the Codex sign-in, in copy mode, and the optional
 * owner instructions); every write goes to a throwaway trial folder or to
 * <data>/harness-kit/.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  EXIT, KitError, appendJsonl, expandHome, findOnPath, firstLine, kitDataDir, newId, nowIso, pluginDataDir, redact,
  resolveHome, sha256Hex, writeJsonAtomic,
} from "./util.mjs";
import { assertValid, loadSchema, validate } from "./schema.mjs";

/* ------------------------------------------------------------------------ */
/* Constants                                                                 */
/* ------------------------------------------------------------------------ */

const HOSTS = Object.freeze(["claude", "codex"]);
const HOST_NAMES = Object.freeze({ claude: "Claude Code", codex: "Codex" });
const RESULT_SCHEMA = "harness-kit/trigger-result@1";
const PLUGIN_ID = /^[a-z0-9][a-z0-9-]*$/;
const RULE_ID = /^[a-z0-9][a-z0-9-]*$/;
const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const deepFreeze = (value) => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
};

/** Gate per host (DESIGN.md §8.5): pass rate ≥ 0.9, no takeover, errors ≤ max(2, 5% of cases). */
export const DEFAULT_GATE = Object.freeze({ min_pass_rate: 0.9, max_takeovers: 0, max_error_rate: 0.05, min_errors_allowed: 2 });

/**
 * Default rules (DESIGN.md §8.5), added to every case. A rule applies when every
 * condition in `when` holds (`expect_plugin`, `tag`, `kind`); its `forbid`
 * entries join the case's own, except an entry the case itself accepts
 * ("unless the case expects one of them"). Override or extend in
 * <data>/harness-kit/trigger/rules.json (see loadRules).
 */
export const DEFAULT_RULES = deepFreeze([
  {
    id: "software-not-to-shva-or-super-writer",
    when: { expect_plugin: "super-outer" },
    forbid: [{ plugin: "shva" }, { plugin: "super-writer" }],
    note: "A software request never goes to shva or super-writer.",
  },
  // Kit 1.0.4 (C1-K3): the persuade-page rule that forbade design-product-screens and
  // restyle-product-screens is gone. super-design 0.4 runs persuade pages through those two
  // skills (their "persuade" kind), so the rule scored the right route as a takeover. Whether
  // a persuade page got the product-screen rules is checked inside super-design, not here.
]);

/** The corpus needs this many cases with labels_confirmed before the gate can be met (DESIGN.md §8.5). */
export const MIN_CONFIRMED_CASES = 40;

/** Per-case and per-run limits (DESIGN.md §8.3, §8.6; machine-config trigger defaults). */
export const DEFAULT_LIMITS = Object.freeze({
  per_case_usd: 0.25,
  budget_usd: 8,
  codex_max_cases: 150,
  timeout_ms: 120_000,
  kill_grace_ms: 2_000,
  max_tool_items: 8,
  concurrency: 3,
  claude_tools: "Skill",
  // Codex: DESIGN.md §8.3 also stops at the first completed agent_message. Codex
  // sends short preamble messages before tool calls, so that rule would end a
  // case before its SKILL.md read and score a miss. Off by default: a case ends
  // at the skill read, the turn's end, 8 tool items or 120 s. Phase C records a
  // real stream; true restores the DESIGN rule.
  stop_at_message: false,
});

/**
 * Claude Code settings the trigger test may pass to every claude child
 * (machine.trigger.claude_settings, kit 1.0.6). Past the skill-listing budget
 * (skillListingBudgetFraction of the context window, default 0.01 on 2.1.345)
 * Claude Code lists skills by name only, so the model cannot see most
 * descriptions and routing drops for a reason the plugins did not cause.
 * Passed as `--settings '<json>'`: on 2.1.345 both that flag and a
 * settings.json in CLAUDE_CONFIG_DIR change the listing (proved by capturing
 * the request body at a local stand-in API, 11 Dec 2026); the flag needs no
 * file in the trial and is on the command line each child gets.
 */
export const CLAUDE_SETTING_NAMES = Object.freeze(["skillListingBudgetFraction", "skillListingMaxDescChars"]);

/**
 * Checks Claude Code trigger settings against machine-config's
 * `$defs/claude_settings`. -> a plain copy with only set keys, or null (absent,
 * null or {}: the host's own defaults). Throws KitError "bad-claude-settings"
 * (exit 2) for an unknown name or a value out of range.
 */
export function checkClaudeSettings(value) {
  if (value === undefined || value === null) return null;
  const errors = isObject(value) ? validate(loadSchema("machine-config").$defs.claude_settings, value) : ["not an object"];
  if (errors.length) {
    throw new KitError("bad-claude-settings", `trigger.claude_settings takes only ${CLAUDE_SETTING_NAMES.join(" (0 to 0.5) and ")} (50 to 4000, whole): ${errors.slice(0, 2).join("; ")}.`, { exit: EXIT.usage });
  }
  const copy = {};
  for (const name of CLAUDE_SETTING_NAMES) if (value[name] !== undefined) copy[name] = value[name];
  return Object.keys(copy).length ? copy : null;
}

/** The marketplace name of the copy each Codex trial installs from. */
export const TRIAL_MARKETPLACE = "harness-kit-trial";

/** Pre-flight (Claude Code): runs with this key, which cannot work, so init is read and no model is called. */
export const PREFLIGHT_KEY = "sk-ant-invalid-harness-kit-trigger-preflight";
export const PREFLIGHT_PROMPT = "Harness kit trigger test pre-flight.";

/**
 * Codex features that reach the signed-in ChatGPT account (DESIGN.md §8.3,
 * kit 1.0.4, C1-K1): `apps` (connectors such as Linear or Slack) and
 * `remote_plugin` (plugins synced to the account). Both are off in every
 * Codex trial and its pre-flight. Checked on 0.169.0: `codex features list`
 * shows both true by default and false with `--disable apps --disable remote_plugin`.
 */
export const CODEX_DISABLED_FEATURES = Object.freeze(["apps", "remote_plugin"]);
const codexFeatureArgs = () => CODEX_DISABLED_FEATURES.flatMap((name) => ["--disable", name]);

/**
 * Folders a Claude Code trial must never read from the owner's real home
 * (DESIGN.md §8.2, kit 1.0.4, C1-K2): standalone skills, commands and agents,
 * and the shared ~/.agents/skills.
 */
export const OWNER_SKILL_FOLDERS = Object.freeze([".claude/skills", ".claude/commands", ".claude/agents", ".agents/skills"]);

/**
 * The bare (unprefixed) skills and slash commands Claude Code itself lists in
 * a clean session's init (measured on 2.1.345 in a throwaway home under
 * sandbox-exec, 11 Dec 2026, plus the long-standing interactive commands). The
 * pre-flight refuses a trial that lists any other bare name: it came from
 * outside the trial. A newer Claude Code's new built-in goes in
 * machine.trigger.claude_builtin_skills until the kit lists it.
 */
export const CLAUDE_BUILTIN_SKILLS = Object.freeze([
  // skills
  "batch", "claude-api", "claude-approvals", "claude-in-chrome", "code-review", "computer-use", "dataviz", "debug", "deep-research", "design",
  "design-sync", "doctor", "fewer-permission-prompts", "keybindings-help", "loop", "plugin-authoring", "run", "run-skill-generator", "schedule",
  "security-review", "ship", "ship-local", "simplify", "steward", "update-config", "verify", "workflow-authoring",
  // slash commands
  "__remote-workflow", "add-dir", "advisor", "agents", "auto-mode-setup", "autocompact", "bug", "clear", "color", "compact", "config", "context",
  "cost", "design-consent", "design-revoke", "effort", "exit", "export", "fast", "feedback", "focus", "goal", "help", "hooks", "ide", "import", "init",
  "insights", "install-github-app", "list-agents", "login", "logout", "mcp", "memory", "model", "output-style", "permissions", "plugin", "plugins",
  "pr-comments", "privacy-settings", "recap", "release-notes", "reload-plugins", "reload-skills", "rename", "resume", "review", "rewind", "skill-doctor",
  "status", "statusline", "terminal-setup", "todos", "upgrade", "usage", "vim", "workflow-launch-exec",
]);

/** DRAFT owner wording (DESIGN.md §15), shown when Codex refreshed its sign-in inside a copy-mode trial. */
export const CODEX_SIGN_IN_NOTICE = "Codex refreshed its sign-in during the routing test. If Codex asks you to sign in again, run codex login.";

/** DRAFT owner wording (DESIGN.md §15), shown before a Codex arm that selects more cases than codex_max_cases allows. */
export const codexCaseCapNotice = ({ selected, cap }) =>
  `Codex: ${selected} cases are selected but codex_max_cases is ${cap}, so the Codex arm stops after ${cap} cases and cannot meet the gate. To test them all, set trigger.codex_max_cases in machine.json to at least ${selected}.`;

/** Variables a trial child never gets: other sign-ins and endpoints, session markers, the other arm's keys. */
const NEVER_PASSED = Object.freeze([
  "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX",
  "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SSE_PORT", "CLAUDE_SESSION_ID", "CODEX_THREAD_ID",
  "ANTHROPIC_API_KEY", "CODEX_API_KEY", "OPENAI_API_KEY", "OPENAI_BASE_URL", "CLAUDE_CONFIG_DIR", "CODEX_HOME",
]);

/** The only variables a trial child inherits from the caller (then the trial's own are set). */
const PASSED_THROUGH = Object.freeze([
  "PATH", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE", "LC_MESSAGES", "TERM", "USER", "LOGNAME", "SHELL", "TZ",
  "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
]);

/** Instruction files a host reads from the working folder upwards; a trial folder must have none above it. */
const INSTRUCTION_FILES = Object.freeze(["CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", "AGENTS.override.md"]);

/* ------------------------------------------------------------------------ */
/* Small helpers                                                             */
/* ------------------------------------------------------------------------ */

const clip = (text, max) => {
  const value = String(text ?? "");
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
};
const clipTail = (text, max) => {
  const value = String(text ?? "");
  return value.length > max ? `…${value.slice(value.length - max + 1)}` : value;
};
const toMs = (value) => (value instanceof Date ? value.getTime() : Number(value));
const round = (value, places) => {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
};
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const arrayOf = (value) => (Array.isArray(value) ? value : []);

/** `<home>/x` written as `~/x` (results show the home folder as ~). */
const tildeify = (p, home) => {
  if (typeof p !== "string") return p;
  if (home && (p === home || p.startsWith(`${home}/`))) return `~${p.slice(home.length)}`;
  return p;
};

const optionalModule = async (specifier) => {
  try {
    return await import(new URL(specifier, import.meta.url).href);
  } catch (error) {
    const missing = error?.code === "ERR_MODULE_NOT_FOUND" && String(error.message).includes(path.basename(specifier));
    if (missing) return null;
    throw error;
  }
};

const ensureNotRealHome = (dir, env) => {
  if (env?.HARNESS_KIT_TEST !== "1") return;
  const real = os.homedir();
  const resolved = path.resolve(dir);
  if (resolved === real || resolved.startsWith(`${real}${path.sep}`)) {
    throw new KitError("real-home-refused", `HARNESS_KIT_TEST=1 refuses to write under the real home (${resolved}).`, { exit: EXIT.usage });
  }
};

/* ------------------------------------------------------------------------ */
/* Paths                                                                     */
/* ------------------------------------------------------------------------ */

const triggerDir = (env = process.env) => path.join(kitDataDir(env), "trigger");

/** <data>/harness-kit/trigger/corpus.jsonl: the private corpus (DESIGN.md §8.7). */
export function corpusPath(env = process.env) { return path.join(triggerDir(env), "corpus.jsonl"); }
/** <data>/harness-kit/trigger/rules.json: the owner's rule overrides. */
export function rulesPath(env = process.env) { return path.join(triggerDir(env), "rules.json"); }
/** <data>/harness-kit/trigger/runs: one folder per run, <T-id>/results.jsonl and summary.json. */
export function runsDir(env = process.env) { return path.join(triggerDir(env), "runs"); }
/** <data>/harness-kit/trigger/calibration.json: the last calibration's choice of Claude Code tools (§8.2). */
export function calibrationPath(env = process.env) { return path.join(triggerDir(env), "calibration.json"); }

/* ------------------------------------------------------------------------ */
/* Routing and rules                                                         */
/* ------------------------------------------------------------------------ */

/** "<plugin>:<skill>", a bare skill, or "none". */
export const routingLabel = (routed) => (routed ? (routed.plugin ? `${routed.plugin}:${routed.skill}` : routed.skill) : "none");
const expectLabel = (expect) => (expect ? `${expect.plugin}:${expect.skill ?? "*"}` : null);

/** The routings a case accepts: its expect and its alternatives (none when expect is null). */
export const acceptedRoutings = (testCase) => (testCase?.expect ? [testCase.expect, ...arrayOf(testCase.expect.alternatives)] : []);

const accepts = (want, routed) => Boolean(routed && want && routed.plugin === want.plugin && (want.skill == null || want.skill === routed.skill));
const forbidMatches = (entry, routed) => Boolean(routed && routed.plugin != null && routed.plugin === entry.plugin && (entry.skill == null || entry.skill === routed.skill));
/** A forbid entry that contradicts an accepted routing: same plugin, and the whole plugin or the same skill. */
const contradicts = (entry, accepted) => accepted.some((want) => want.plugin === entry.plugin && (entry.skill == null || entry.skill === want.skill));

const ruleApplies = (rule, testCase) => {
  const when = rule.when ?? {};
  if (when.expect_plugin !== undefined && testCase.expect?.plugin !== when.expect_plugin) return false;
  if (when.tag !== undefined && !arrayOf(testCase.tags).includes(when.tag)) return false;
  if (when.kind !== undefined && testCase.kind !== when.kind) return false;
  return true;
};

/** Every forbid entry for a case: its own (`from: "case"`) plus each applying rule's (`from: <rule id>`), minus what the case accepts. */
export function forbiddenFor(testCase, rules = DEFAULT_RULES) {
  const accepted = acceptedRoutings(testCase);
  const out = arrayOf(testCase?.forbid).map((entry) => ({ ...entry, from: "case" }));
  for (const rule of arrayOf(rules)) {
    if (!ruleApplies(rule, testCase)) continue;
    for (const entry of arrayOf(rule.forbid)) {
      if (!contradicts(entry, accepted)) out.push({ plugin: entry.plugin, ...(entry.skill ? { skill: entry.skill } : {}), from: rule.id });
    }
  }
  return out;
}

const checkForbidEntry = (entry, where) => {
  const problems = [];
  if (!isObject(entry)) return [`${where}: not an object`];
  for (const key of Object.keys(entry)) if (!["plugin", "skill"].includes(key)) problems.push(`${where}: unknown key ${key}`);
  if (typeof entry.plugin !== "string" || !PLUGIN_ID.test(entry.plugin)) problems.push(`${where}.plugin: not a plugin id`);
  if (entry.skill !== undefined && (typeof entry.skill !== "string" || !SKILL_NAME.test(entry.skill))) problems.push(`${where}.skill: not a skill name`);
  return problems;
};

/** Problems in a rules.json value (no schema exists for it; DESIGN.md §8.5 names the file only). */
export function checkRules(value) {
  const problems = [];
  if (!isObject(value)) return ["rules.json: not a JSON object"];
  for (const key of Object.keys(value)) if (!["rules", "replace_defaults", "note"].includes(key)) problems.push(`rules.json: unknown key ${key}`);
  if (value.replace_defaults !== undefined && typeof value.replace_defaults !== "boolean") problems.push("replace_defaults: not true or false");
  if (!Array.isArray(value.rules)) return [...problems, "rules: not a list"];
  const ids = new Set();
  value.rules.forEach((rule, index) => {
    const where = `rules[${index}]`;
    if (!isObject(rule)) { problems.push(`${where}: not an object`); return; }
    for (const key of Object.keys(rule)) if (!["id", "when", "forbid", "note"].includes(key)) problems.push(`${where}: unknown key ${key}`);
    if (typeof rule.id !== "string" || !RULE_ID.test(rule.id)) problems.push(`${where}.id: not a rule id`);
    else if (ids.has(rule.id)) problems.push(`${where}.id: ${rule.id} appears twice`);
    else ids.add(rule.id);
    const when = rule.when ?? {};
    if (!isObject(when)) problems.push(`${where}.when: not an object`);
    else {
      for (const key of Object.keys(when)) if (!["expect_plugin", "tag", "kind"].includes(key)) problems.push(`${where}.when: unknown condition ${key}`);
      if (when.expect_plugin !== undefined && (typeof when.expect_plugin !== "string" || !PLUGIN_ID.test(when.expect_plugin))) problems.push(`${where}.when.expect_plugin: not a plugin id`);
      if (when.tag !== undefined && typeof when.tag !== "string") problems.push(`${where}.when.tag: not a string`);
      if (when.kind !== undefined && !["real", "invented", "near-miss", "control-none"].includes(when.kind)) problems.push(`${where}.when.kind: not a case kind`);
    }
    if (!Array.isArray(rule.forbid) || rule.forbid.length === 0) problems.push(`${where}.forbid: needs at least one entry`);
    else rule.forbid.forEach((entry, i) => problems.push(...checkForbidEntry(entry, `${where}.forbid[${i}]`)));
    if (rule.note !== undefined && typeof rule.note !== "string") problems.push(`${where}.note: not a string`);
  });
  return problems;
}

/**
 * The rules in force: DEFAULT_RULES, with rules.json's rules replacing a
 * default of the same id and adding the rest; `replace_defaults: true` drops
 * the defaults. No file: the defaults. An explicit `file` that is missing, or
 * any invalid file, is refused.
 */
export function loadRules({ file, env = process.env } = {}) {
  const target = file ? path.resolve(expandHome(file, env)) : rulesPath(env);
  let text;
  try { text = fs.readFileSync(target, "utf8"); } catch (error) {
    if (error.code === "ENOENT" && !file) return { rules: DEFAULT_RULES, source: "default" };
    throw new KitError("rules-missing", `No trigger rules file at ${target}.`, { exit: EXIT.usage });
  }
  let value;
  try { value = JSON.parse(text); } catch {
    throw new KitError("rules-invalid", `${target} is not valid JSON.`, { exit: EXIT.failed });
  }
  const problems = checkRules(value);
  if (problems.length) throw new KitError("rules-invalid", `${target}: ${problems.slice(0, 3).join("; ")}`, { exit: EXIT.failed, details: problems });
  const own = value.rules.map((rule) => ({ ...rule, when: rule.when ?? {} }));
  const base = value.replace_defaults ? [] : DEFAULT_RULES.filter((rule) => !own.some((mine) => mine.id === rule.id));
  return { rules: deepFreeze([...base, ...own]), source: target };
}

/* ------------------------------------------------------------------------ */
/* Corpus                                                                    */
/* ------------------------------------------------------------------------ */

/**
 * Labels in the corpus-builder's shape that name a route or rule set rather
 * than a skill, mapped to the skills they mean (DESIGN.md §8.5). The
 * persuade-page route lives in super-design's front door: the builder's
 * expected_route "persuade-page" cases expect super-design:super-design, so a
 * forbidden "super-design:persuade-page" forbids that skill.
 * "super-design:product-screen-rules" forbids nothing since kit 1.0.4 (C1-K3):
 * super-design 0.4 runs persuade pages through design-product-screens and
 * restyle-product-screens, so forbidding them scored the right route as a takeover.
 */
export const LEGACY_FORBID_ALIASES = deepFreeze({
  "super-design:product-screen-rules": [],
  "super-design:persuade-page": [{ plugin: "super-design", skill: "super-design" }],
});

const parseRef = (text) => {
  const [plugin, skill] = String(text).split(":");
  return skill ? { plugin, skill } : { plugin };
};

/** A line in the corpus-builder's shape (A0/C1; the synthetic fixture's): no `schema`, an `expected_plugin`. */
export const isLegacyCase = (value) => isObject(value) && value.schema === undefined && typeof value.expected_plugin === "string";

/**
 * Converts one line of the corpus-builder's shape
 *   { id, source, host, prompt, expected_plugin ("none" = no skill), expected_skill, near_miss,
 *     forbidden ["plugin" | "plugin:skill"], acceptable_alternatives?, expected_route?, rationale, labels_confirmed? }
 * into trigger-case@1 (validated by the caller):
 *   id "real-12" -> "tc-real-12"; kind near-miss, else control-none (expected "none"), else real or invented
 *   (source "synthetic"); `host` is where the prompt came from, so it becomes a tag (from-claude, from-codex),
 *   never a host limit: every case runs in both hosts. An accepted alternative is never also forbidden.
 *   expected_route "persuade-page" becomes the persuade-page tag; other routes and the rationale go in `note`.
 *   labels_confirmed is false unless the line says true.
 */
export function caseFromLegacy(value) {
  const none = value.expected_plugin === "none";
  const synthetic = value.source === "synthetic";
  const alternatives = arrayOf(value.acceptable_alternatives).map(parseRef).map(({ plugin, skill }) => ({ plugin, skill: skill ?? null }));
  const forbid = [];
  for (const entry of arrayOf(value.forbidden)) {
    for (const ref of LEGACY_FORBID_ALIASES[entry] ?? [parseRef(entry)]) {
      if (alternatives.some((want) => want.plugin === ref.plugin && (ref.skill == null || ref.skill === want.skill))) continue;
      if (!forbid.some((known) => known.plugin === ref.plugin && known.skill === ref.skill)) forbid.push(ref);
    }
  }
  const tags = [synthetic ? "synthetic" : "real"];
  if (value.host === "claude" || value.host === "codex") tags.push(`from-${value.host}`);
  if (value.expected_route === "persuade-page") tags.push("persuade-page");
  const notes = [
    typeof value.rationale === "string" ? value.rationale : null,
    value.expected_route && value.expected_route !== "persuade-page" ? `Route inside the skill: ${value.expected_route}.` : null,
    none && alternatives.length ? `Also acceptable: ${alternatives.map(expectLabel).join(", ")} (trigger-case@1 lists no alternatives when expect is null).` : null,
  ].filter(Boolean);
  const firstForbidden = arrayOf(value.forbidden)[0];
  return {
    schema: "harness-kit/trigger-case@1",
    id: `tc-${String(value.id ?? "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "")}`.slice(0, 43),
    prompt: value.prompt,
    kind: value.near_miss === true ? "near-miss" : none ? "control-none" : synthetic ? "invented" : "real",
    expect: none ? null : { plugin: value.expected_plugin, skill: value.expected_skill ?? null, ...(alternatives.length ? { alternatives } : {}) },
    forbid,
    ...(value.near_miss === true && firstForbidden ? { near_miss_of: parseRef(firstForbidden).plugin } : {}),
    tags,
    ...(typeof value.source === "string" && !synthetic ? { source: clipTail(value.source, 400) } : {}),
    labels_confirmed: value.labels_confirmed === true,
    ...(notes.length ? { note: clip(notes.join(" "), 300) } : {}),
  };
}

const caseErrors = (errors) => errors.map((error) => (error.startsWith("$.prompt") ? "$.prompt: must be 3 to 4000 characters and must not start with /" : error));

/**
 * Reads a trigger corpus (one trigger-case@1 per line; DESIGN.md §8.7). Lines
 * in the corpus-builder's shape are converted first (caseFromLegacy; counted
 * in counts.converted), so the private corpus loads as it was written.
 * -> { file, cases, problems: [{ line, id, code, message }], sha256, counts, lines: { [case id]: line } }
 * Problem codes: bad-json, schema-invalid, duplicate-id, forbids-own-expectation,
 * control-none-expects-skill. Only valid cases are returned. Problem messages
 * never quote a prompt. A missing file is KitError "corpus-missing" (exit 1).
 */
export function loadCorpus({ file, env = process.env } = {}) {
  const target = path.resolve(expandHome(file ?? corpusPath(env), env));
  let bytes;
  try { bytes = fs.readFileSync(target); } catch (error) {
    if (error.code === "ENOENT") throw new KitError("corpus-missing", `No trigger corpus at ${target}.`, { exit: EXIT.failed });
    throw error;
  }
  const schema = loadSchema("trigger-case");
  const cases = [];
  const problems = [];
  const seen = new Map();
  const lines = {};
  let converted = 0;
  bytes.toString("utf8").split("\n").forEach((raw, index) => {
    const line = index + 1;
    if (raw.trim() === "") return;
    let value;
    try { value = JSON.parse(raw); } catch {
      problems.push({ line, id: null, code: "bad-json", message: "not valid JSON" });
      return;
    }
    if (isLegacyCase(value)) {
      value = caseFromLegacy(value);
      converted += 1;
    }
    const id = typeof value?.id === "string" ? clip(value.id, 60) : null;
    const errors = validate(schema, value);
    if (errors.length) {
      problems.push({ line, id, code: "schema-invalid", message: clip(caseErrors(errors).slice(0, 3).join("; "), 400) });
      return;
    }
    if (seen.has(value.id)) {
      problems.push({ line, id, code: "duplicate-id", message: `the same id as line ${seen.get(value.id)}` });
      return;
    }
    seen.set(value.id, line);
    const clash = value.forbid.find((entry) => contradicts(entry, acceptedRoutings(value)));
    if (clash) {
      problems.push({ line, id, code: "forbids-own-expectation", message: `forbids ${clash.plugin}${clash.skill ? `:${clash.skill}` : ""}, which it also expects` });
      return;
    }
    if (value.kind === "control-none" && value.expect !== null) {
      problems.push({ line, id, code: "control-none-expects-skill", message: "a control-none case must expect no skill (expect: null)" });
      return;
    }
    cases.push(value);
    lines[value.id] = line;
  });
  const byKind = {};
  const byPlugin = {};
  let unconfirmed = 0;
  for (const testCase of cases) {
    byKind[testCase.kind] = (byKind[testCase.kind] ?? 0) + 1;
    const plugin = testCase.expect?.plugin ?? "none";
    byPlugin[plugin] = (byPlugin[plugin] ?? 0) + 1;
    if (!testCase.labels_confirmed) unconfirmed += 1;
  }
  return {
    file: target,
    cases,
    problems,
    sha256: sha256Hex(bytes),
    counts: { total: cases.length, byKind, byPlugin, unconfirmed, confirmed: cases.length - unconfirmed, converted },
    lines,
  };
}

/** Skills a plugin folder has: skills/<name>/SKILL.md. */
const skillsIn = (dir) => {
  try {
    return new Set(fs.readdirSync(path.join(dir, "skills"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(dir, "skills", entry.name, "SKILL.md")))
      .map((entry) => entry.name));
  } catch { return new Set(); }
};

/**
 * Labels that name a skill a loaded plugin does not have: an expect or an
 * accepted alternative that can never pass, or a forbid entry (the case's own
 * or a rule's, as forbiddenFor gives them) that can never fire, which would
 * quietly switch off a takeover check. Labels on plugins that are not loaded
 * are not checked (the public lane loads one plugin). A plugin's skills are
 * the skills/<name>/SKILL.md folders of its `dir`.
 * -> [{ id, code: "unknown-skill", message }]  (never quotes a prompt)
 */
export function checkLabels({ cases = [], plugins = [], rules = DEFAULT_RULES } = {}) {
  const skills = new Map(arrayOf(plugins).map((plugin) => [plugin.id, skillsIn(plugin.dir)]));
  const problems = [];
  for (const testCase of arrayOf(cases)) {
    const said = new Set();
    const check = (entry, role) => {
      if (!entry?.skill || !skills.has(entry.plugin) || skills.get(entry.plugin).has(entry.skill)) return;
      const message = `${role} ${entry.plugin}:${entry.skill}, which ${entry.plugin} does not have`;
      if (said.has(message)) return;
      said.add(message);
      problems.push({ id: testCase.id, code: "unknown-skill", message });
    };
    if (testCase.expect) check(testCase.expect, "expects");
    for (const alternative of arrayOf(testCase.expect?.alternatives)) check(alternative, "accepts");
    for (const entry of forbiddenFor(testCase, rules)) check(entry, entry.from === "case" ? "forbids" : `rule ${entry.from} forbids`);
  }
  return problems;
}

/**
 * `kit trigger-test validate-corpus`: { ok, problems, counts, notes }. ok is
 * false when any line has a problem; too few confirmed labels is a note (the
 * run's gate fails on it, the file is still valid). With `plugins`
 * ([{ id, dir }], as for a run) it also reports, by line, every label that
 * names a skill those plugins do not have (checkLabels; `rules` default
 * loadRules), which a run refuses.
 */
export function validateCorpus({ file, env = process.env, minConfirmed = MIN_CONFIRMED_CASES, plugins, rules } = {}) {
  const corpus = loadCorpus({ file, env });
  const notes = [];
  if (corpus.counts.confirmed < minConfirmed) notes.push(`${corpus.counts.confirmed} of ${corpus.counts.total} cases have confirmed labels; the gate needs ${minConfirmed}.`);
  const problems = [...corpus.problems];
  if (plugins) {
    const ruleSet = rules ?? loadRules({ env }).rules;
    for (const problem of checkLabels({ cases: corpus.cases, plugins, rules: ruleSet })) problems.push({ line: corpus.lines[problem.id] ?? null, ...problem });
    problems.sort((a, b) => (a.line ?? Infinity) - (b.line ?? Infinity));
  }
  return { ok: problems.length === 0, file: corpus.file, sha256: corpus.sha256, problems, counts: corpus.counts, notes };
}

/**
 * The public lane loads one plugin (DESIGN.md §8.7): a case expecting a plugin
 * that is not loaded passes when it routes to no loaded plugin. Such a case is
 * rewritten to expect nothing and to forbid every loaded plugin; alternatives
 * outside the loaded set are dropped.
 */
export function scopeCaseToPlugins(testCase, loadedIds) {
  const loaded = new Set(loadedIds);
  if (!testCase.expect) return testCase;
  const accepted = acceptedRoutings(testCase).filter((want) => loaded.has(want.plugin));
  if (accepted.length === 0) {
    const forbid = [...testCase.forbid];
    for (const id of loaded) if (!forbid.some((entry) => entry.plugin === id && !entry.skill)) forbid.push({ plugin: id });
    return { ...testCase, expect: null, forbid };
  }
  const [first, ...rest] = accepted;
  const expect = { plugin: first.plugin, skill: first.skill ?? null, ...(rest.length ? { alternatives: rest.map(({ plugin, skill }) => ({ plugin, skill: skill ?? null })) } : {}) };
  return { ...testCase, expect };
}

/* ------------------------------------------------------------------------ */
/* Host command lines                                                        */
/* ------------------------------------------------------------------------ */

/**
 * A prompt as one argument both CLIs read as the prompt: a leading "-" would
 * be read as an option, and a one-word prompt equal to a subcommand ("review"
 * for codex exec, "update" or "mcp" for claude) would run that subcommand, so
 * those get one leading space. The model sees the same words.
 */
export function promptArgument(prompt) {
  const text = String(prompt);
  return /^-/.test(text) || /^[A-Za-z][A-Za-z0-9_-]*$/.test(text) ? ` ${text}` : text;
}

/**
 * Claude Code, one case (DESIGN.md §8.2). Flags checked with `claude --help`
 * on 2.1.345: -p, --output-format, --verbose, --max-budget-usd, --tools,
 * --strict-mcp-config, --no-session-persistence, --model, --plugin-dir
 * (repeatable), --permission-prompts, --settings <file-or-json>. --max-turns
 * is hidden from help; the 2.1.345 binary registers "--max-turns <turns>". The
 * prompt sits right after -p: --tools takes several values, so nothing
 * positional may follow it. `settings` (checkClaudeSettings output) goes in
 * as one `--settings '<json>'`; null adds nothing.
 */
export function claudeArgs({ prompt, pluginDirs = [], model, perCaseUsd = DEFAULT_LIMITS.per_case_usd, tools = DEFAULT_LIMITS.claude_tools, settings = null } = {}) {
  const args = [
    "-p", promptArgument(prompt),
    "--output-format", "stream-json", "--verbose",
    "--max-turns", "1",
    "--max-budget-usd", String(perCaseUsd),
    "--tools", tools,
  ];
  if (tools !== "Skill") args.push("--permission-prompts", "none");
  args.push("--strict-mcp-config", "--no-session-persistence");
  if (settings && Object.keys(settings).length) args.push("--settings", JSON.stringify(settings));
  if (model) args.push("--model", model);
  for (const dir of pluginDirs) args.push("--plugin-dir", dir);
  return args;
}

/**
 * Codex, one case (DESIGN.md §8.3). Flags checked with `codex exec --help` on
 * 0.169.0: --json, --skip-git-repo-check, --ephemeral, -s read-only,
 * --dangerously-bypass-hook-trust (throwaway homes only), --disable <feature>
 * (CODEX_DISABLED_FEATURES: the account's apps and remote plugins), -m, -C.
 * The prompt is the last argument; stdin stays closed.
 */
export function codexArgs({ prompt, model, cwd } = {}) {
  return [
    "exec", "--json", "--skip-git-repo-check", "--ephemeral", "-s", "read-only", "--dangerously-bypass-hook-trust",
    ...codexFeatureArgs(),
    ...(model ? ["-m", model] : []),
    "-C", cwd,
    promptArgument(prompt),
  ];
}

/** A string literal in a sandbox profile (SBPL): backslashes and quotes escaped. */
const sbplString = (text) => `"${String(text).replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

/**
 * The sandbox-exec profile a Claude Code trial runs under on macOS (DESIGN.md
 * §8.2, C1-K2): everything allowed except reading OWNER_SKILL_FOLDERS in each
 * of `homes`. Claude Code finds standalone skills by walking up from its
 * working folder and through the real home even with HOME and
 * CLAUDE_CONFIG_DIR pointed at the trial; the sandbox makes those folders
 * unreadable, so only the plugins under test and Claude Code's own skills load.
 */
export function claudeSandboxProfile(homes = []) {
  const denied = [...new Set(arrayOf(homes))].flatMap((home) => OWNER_SKILL_FOLDERS.map((folder) => `(subpath ${sbplString(path.join(home, folder))})`));
  return `(version 1)(allow default)(deny file-read* ${denied.join(" ")})`;
}

/** The owner's real home folders, as given and with links resolved: the caller's HOME, os.homedir() and the passwd entry. */
const ownerHomes = (env) => {
  const found = [];
  const add = (dir) => {
    if (typeof dir !== "string" || !dir || !path.isAbsolute(dir)) return;
    for (const candidate of [path.resolve(dir), (() => { try { return fs.realpathSync(dir); } catch { return null; } })()]) {
      if (candidate && !found.includes(candidate)) found.push(candidate);
    }
  };
  add(env?.HOME);
  add(os.homedir());
  try { add(os.userInfo().homedir); } catch {}
  return found;
};

/**
 * The command that starts a host child: the host itself, or, when `sandbox`
 * is given ({ executable, profile }), `sandbox-exec -p <profile> <host> ...`.
 * -> { command, argv }
 */
export function hostCommand({ host, args = [], executable, sandbox = null } = {}) {
  const program = executable ?? host;
  return sandbox ? { command: sandbox.executable, argv: ["-p", sandbox.profile, program, ...args] } : { command: program, argv: [...args] };
}

/* ------------------------------------------------------------------------ */
/* Stream parsers                                                            */
/* ------------------------------------------------------------------------ */

const parseLine = (line) => {
  if (line && typeof line === "object") return line;
  const text = String(line ?? "").trim();
  if (!text.startsWith("{")) return null;
  try { return JSON.parse(text); } catch { return null; }
};

const asLines = (lines) => (typeof lines === "string" ? lines.split(/\r?\n/) : arrayOf(lines));

/** A Skill tool's `input.skill`: "<plugin>:<skill>" or a bare skill (plugin null). */
export function routingFromSkill(raw) {
  const text = String(raw);
  const colon = text.indexOf(":");
  if (colon > 0) {
    const plugin = text.slice(0, colon);
    const skill = text.slice(colon + 1);
    if (PLUGIN_ID.test(plugin) && skill) return { plugin, skill: clip(skill, 120), raw: clip(text, 400) };
  }
  return { plugin: null, skill: clip(text, 120), raw: clip(text, 400) };
}

/** An incremental Claude Code stream-json reader: push(line) per line, finish() at the end. */
export function createClaudeStreamParser() {
  const state = { init: null, routed: null, first_tool: null, result: null, events: 0, assistant_events: 0 };
  return {
    state,
    push(line) {
      const event = parseLine(line);
      if (!event) return state;
      state.events += 1;
      if (event.type === "system" && event.subtype === "init" && !state.init) {
        const plugins = arrayOf(event.plugins)
          .filter((plugin) => plugin && typeof plugin.name === "string")
          .map((plugin) => ({ name: plugin.name, path: typeof plugin.path === "string" ? plugin.path : null }));
        const skills = [...new Set([...arrayOf(event.skills), ...arrayOf(event.slash_commands)].filter((skill) => typeof skill === "string"))];
        state.init = {
          plugins,
          skills,
          model: typeof event.model === "string" ? event.model : null,
          version: typeof event.claude_code_version === "string" ? event.claude_code_version : null,
          api_key_source: typeof event.apiKeySource === "string" ? event.apiKeySource : null,
        };
      } else if (event.type === "assistant" && !event.parent_tool_use_id) {
        state.assistant_events += 1;
        for (const block of arrayOf(event.message?.content)) {
          if (block?.type !== "tool_use") continue;
          if (state.first_tool === null && typeof block.name === "string") state.first_tool = clip(block.name, 120);
          if (!state.routed && block.name === "Skill" && typeof block.input?.skill === "string" && block.input.skill) {
            state.routed = routingFromSkill(block.input.skill);
          }
        }
      } else if (event.type === "result" && !state.result) {
        state.result = {
          subtype: typeof event.subtype === "string" ? event.subtype : null,
          is_error: event.is_error === true,
          api_error_status: event.api_error_status ?? null,
          cost_usd: typeof event.total_cost_usd === "number" && Number.isFinite(event.total_cost_usd) ? event.total_cost_usd : null,
          num_turns: Number.isInteger(event.num_turns) ? event.num_turns : null,
        };
      }
      return state;
    },
    finish() {
      const result = state.result;
      let error = null;
      let stop = null;
      if (state.events === 0) error = "no output from Claude Code";
      else if (!result) error = "the stream ended without a result";
      else if (result.subtype === "error_max_turns") stop = "max-turns";
      else if (result.subtype === "error_max_budget_usd") { stop = "budget"; error = "the case budget ran out"; }
      else if (result.is_error) {
        stop = "error";
        error = result.api_error_status === 401 ? "authentication failed (API error 401)"
          : result.api_error_status ? `API error ${result.api_error_status}` : `run ended with ${result.subtype ?? "an error"}`;
      } else stop = "turn-ended";
      return {
        init: state.init,
        routed: state.routed,
        first_tool: state.first_tool,
        cost_usd: result?.cost_usd ?? null,
        num_turns: result?.num_turns ?? null,
        error,
        stop,
        events: state.events,
      };
    },
  };
}

/** Claude Code stream-json lines (strings or objects) -> { init, routed, first_tool, cost_usd, num_turns, error, stop, events }. */
export function parseClaudeStream(lines) {
  const parser = createClaudeStreamParser();
  for (const line of asLines(lines)) parser.push(line);
  return parser.finish();
}

const SKILL_PATH_PATTERNS = [
  /(["'])((?:~\/|\/)(?:(?!\1).)*?SKILL\.md)\1/g, // a quoted absolute or ~/ path (may hold spaces)
  /[^\s"'`\\]*SKILL\.md/g,                       // an unquoted path
];

/** Every string anywhere inside `value`, depth-first. */
const stringsIn = (value, out = []) => {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const child of value) stringsIn(child, out);
  else if (isObject(value)) for (const child of Object.values(value)) stringsIn(child, out);
  return out;
};

const skillPathsIn = (item) => {
  const found = [];
  for (const text of stringsIn(item)) {
    if (!text.includes("SKILL.md")) continue;
    for (const pattern of SKILL_PATH_PATTERNS) {
      for (const match of text.matchAll(pattern)) found.push(match[2] ?? match[0]);
    }
  }
  return found;
};

/**
 * What a SKILL.md path says was loaded (DESIGN.md §8.3):
 *   .../plugins/cache/<market>/<plugin>/<version>/skills/<skill>/SKILL.md -> { plugin, skill, marketplace }
 *   <root.dir>/skills/<skill>/SKILL.md for a given plugin root              -> { plugin: root.id, skill }
 *   <home>/.agents/skills/<skill>/SKILL.md                                  -> { plugin: null, skill }
 *   <codexHome>/skills/[.system/]<skill>/SKILL.md                           -> { plugin: null, skill }
 * Anything else (a relative path, an unknown folder) -> null.
 */
export function skillFromPath(p, { codexHome, home, roots = [] } = {}) {
  if (typeof p !== "string" || !p.endsWith("SKILL.md")) return null;
  // One command that reads two skills with a shell brace loads the first one first:
  // skills/{a,b}/SKILL.md, skills/{a/SKILL.md,b/SKILL.md (the closing brace cut off), or
  // skills/{a/SKILL.md (cut at the first SKILL.md) all name skill a.
  let full = p
    .replace(/\{([^{},]*),[^{}]*\}/g, "$1")
    .replace(/\{([^{},]*),[^{}]*$/, "$1")
    .replace(/\/\{(?=[^{}]*$)/, "/");
  if (full.startsWith("~/")) {
    if (!home) return null;
    full = path.posix.join(home, full.slice(2));
  }
  full = path.posix.normalize(full);
  const cache = full.match(/\/plugins\/cache\/([^/]+)\/([^/]+)\/([^/]+)\/skills\/([^/]+)\/SKILL\.md$/);
  if (cache && PLUGIN_ID.test(cache[2])) return { plugin: cache[2], skill: clip(cache[4], 120), marketplace: cache[1] };
  if (!path.posix.isAbsolute(full)) return null;
  const under = (base) => {
    if (!base) return null;
    const relative = path.posix.relative(path.posix.normalize(base), full);
    return relative.startsWith("..") || path.posix.isAbsolute(relative) ? null : relative;
  };
  for (const root of arrayOf(roots)) {
    const relative = under(root?.dir);
    const match = relative?.match(/^skills\/([^/]+)\/SKILL\.md$/);
    if (match && PLUGIN_ID.test(root.id)) return { plugin: root.id, skill: clip(match[1], 120) };
  }
  const agents = under(home ? path.posix.join(home, ".agents", "skills") : null)?.match(/^([^/]+)\/SKILL\.md$/);
  if (agents) return { plugin: null, skill: clip(agents[1], 120) };
  const codexSkills = under(codexHome ? path.posix.join(codexHome, "skills") : null)?.match(/^(?:\.system\/)?([^/.][^/]*)\/SKILL\.md$/);
  if (codexSkills) return { plugin: null, skill: clip(codexSkills[1], 120) };
  return null;
}

const IGNORED_CODEX_ITEMS = new Set(["agent_message", "reasoning", "error"]);

const codexToolName = (item) => {
  if (item.type === "mcp_tool_call" && item.server && item.tool) return clip(`${item.server}.${item.tool}`, 120);
  return clip(String(item.type ?? "unknown"), 120);
};

/** An incremental Codex `exec --json` reader: push(line) per line, finish() at the end. */
export function createCodexStreamParser({ codexHome, home, roots = [] } = {}) {
  const state = { routed: null, items_seen: 0, usage: null, error: null, answered: false, turn_completed: false, first_tool: null, events: 0 };
  const seen = new Set();
  return {
    state,
    push(line) {
      const event = parseLine(line);
      if (!event) return state;
      state.events += 1;
      const type = String(event.type ?? "");
      if (type === "error") {
        state.error ??= clip(redact(String(event.message ?? "error")), 400);
      } else if (type === "turn.failed") {
        state.error ??= clip(redact(String(event.error?.message ?? "the turn failed")), 400);
      } else if (type === "turn.completed") {
        state.turn_completed = true;
        if (isObject(event.usage)) state.usage = event.usage;
      } else if (type.startsWith("item.") && isObject(event.item)) {
        const item = event.item;
        if (item.type === "agent_message") {
          if (type === "item.completed") state.answered = true;
          return state;
        }
        if (item.type === "error") {
          state.error ??= clip(redact(String(item.message ?? "error")), 400);
          return state;
        }
        if (IGNORED_CODEX_ITEMS.has(item.type)) return state;
        const key = item.id ?? `${type}:${state.events}`;
        if (!seen.has(key)) {
          seen.add(key);
          state.items_seen += 1;
          if (state.first_tool === null) state.first_tool = codexToolName(item);
        }
        if (!state.routed) {
          for (const candidate of skillPathsIn(item)) {
            const found = skillFromPath(candidate, { codexHome, home, roots });
            if (found) {
              state.routed = { plugin: found.plugin, skill: found.skill, raw: clipTail(tildeify(candidate, home), 400) };
              break;
            }
          }
        }
      }
      return state;
    },
    finish() {
      return { ...state };
    },
  };
}

/** Codex exec JSONL lines -> { routed, items_seen, usage, error, answered, turn_completed, first_tool, events }. */
export function parseCodexStream(lines, { codexHome, home, roots } = {}) {
  const parser = createCodexStreamParser({ codexHome, home, roots });
  for (const line of asLines(lines)) parser.push(line);
  return parser.finish();
}

/* ------------------------------------------------------------------------ */
/* Scoring                                                                   */
/* ------------------------------------------------------------------------ */

/**
 * One case's outcome (DESIGN.md §8.5): takeover when the routing matches a
 * forbid entry of the case or a rule (checked first: a case may accept any
 * skill of a plugin but one), then pass, miss, wrong. `error` (the host run
 * failed) with no routing gives "error", which is not scored.
 */
export function scoreCase({ testCase, routed, rules = DEFAULT_RULES, error = null }) {
  if (error && !routed) return { outcome: "error", reason: clip(`the host run failed: ${error}`, 300) };
  const forbidden = forbiddenFor(testCase, rules).find((entry) => forbidMatches(entry, routed));
  if (forbidden) {
    const by = forbidden.from === "case" ? "this case forbids" : `rule ${forbidden.from} forbids`;
    return { outcome: "takeover", reason: clip(`routed to ${routingLabel(routed)}, which ${by}`, 300) };
  }
  const expect = testCase.expect;
  if (!expect) {
    return routed
      ? { outcome: "wrong", reason: clip(`expected no skill, routed to ${routingLabel(routed)}`, 300) }
      : { outcome: "pass", reason: "no skill loaded, as expected" };
  }
  if (acceptedRoutings(testCase).some((want) => accepts(want, routed))) {
    return { outcome: "pass", reason: accepts(expect, routed) ? "routed to the expected skill" : clip(`routed to ${routingLabel(routed)}, an accepted alternative`, 300) };
  }
  if (!routed) return { outcome: "miss", reason: clip(`expected ${expectLabel(expect)}, no skill loaded`, 300) };
  return { outcome: "wrong", reason: clip(`expected ${expectLabel(expect)}, routed to ${routingLabel(routed)}`, 300) };
}

/* ------------------------------------------------------------------------ */
/* Summary                                                                   */
/* ------------------------------------------------------------------------ */

const plannedFor = (cases, host) => cases.filter((testCase) => !testCase.hosts || testCase.hosts.includes(host)).length;

/** DRAFT owner wording: the first gate problem of an owner-instructions run (DESIGN.md §8.4). */
export const REPORT_ONLY_PROBLEM = "report only: the run with the owner's instructions never meets the gate; the clean run is the gate.";

/** Why an arm stopped before its last case (an arm's `stop_reason`); each one marks the host stopped_early and fails the gate. DRAFT owner wording. */
const STOP_REASONS = Object.freeze({
  budget: "the run budget would have been passed",
  "case-cap": "the Codex case cap was reached",
  "max-cases": "max_cases limited the run",
  interrupted: "the run was interrupted",
});

/**
 * The run's summary (trigger-result@1 `summary`), checked against its schema.
 * Per host: counts, pass rate over scored cases (errors excluded), every
 * takeover, the confusion matrix (expected plugin -> routed plugin; "none"
 * for no skill, "standalone" for a skill outside any plugin), cost, and
 * stopped_early. The gate is met when every host meets DEFAULT_GATE (or
 * `gate`), the corpus holds `minConfirmed` cases with confirmed labels, and
 * each host ran at least `minConfirmed` of them (a run cut short by
 * max_cases, the Codex case cap, the budget or `hosts` limits on cases
 * cannot meet the gate on the strength of cases that did not run).
 *
 * Optional beyond DESIGN.md §3.13: `arms` { [host]: { planned, skipped, aborted,
 * stop_reason } } (hosts not run, or stopped; stop_reason "budget",
 * "case-cap", "max-cases" or "interrupted"), `startedAt`, `finishedAt`,
 * `minConfirmed` (0 for the public lane), `exitCode` (4 for an absent host),
 * `reportOnly` (the owner-instructions arm, DESIGN.md §8.4: the clean arm is
 * the gate, so gate_met is always false and the exit code says only whether
 * the report is whole: 0 every host ran every case, 1 one did not).
 */
export function summarize({ runId, results = [], gate = {}, corpus = {}, plugins = [], settings = {}, arms, startedAt, finishedAt, minConfirmed = MIN_CONFIRMED_CASES, exitCode, reportOnly = false } = {}) {
  const usedGate = { ...DEFAULT_GATE, ...gate };
  const cases = arrayOf(corpus.cases);
  const byId = new Map(cases.map((testCase) => [testCase.id, testCase]));
  const hostList = arms ? HOSTS.filter((host) => host in arms) : HOSTS.filter((host) => results.some((result) => result.host === host));
  const problems = [];
  const confirmed = cases.filter((testCase) => testCase.labels_confirmed).length;
  const corpusConfirmed = confirmed >= minConfirmed;
  if (!corpusConfirmed) problems.push(`labels not confirmed: ${confirmed} of ${cases.length} cases have confirmed labels; the gate needs ${minConfirmed}.`);

  const hosts = hostList.map((host) => {
    const arm = arms?.[host] ?? {};
    const name = HOST_NAMES[host];
    const mine = results.filter((result) => result.host === host);
    const planned = arm.planned ?? plannedFor(cases, host);
    const count = (outcome) => mine.filter((result) => result.outcome === outcome).length;
    const pass = count("pass");
    const miss = count("miss");
    const wrong = count("wrong");
    const takeover = count("takeover");
    const error = count("error");
    const scored = pass + miss + wrong + takeover;
    const passRate = scored ? round(pass / scored, 4) : null;
    const takeovers = mine.filter((result) => result.outcome === "takeover").map((result) => ({
      case_id: result.case_id,
      routed: routingLabel(result.routed),
      expected: expectLabel(byId.get(result.case_id)?.expect ?? null),
    }));
    const confusion = {};
    for (const result of mine) {
      if (result.outcome === "error") continue;
      const expected = byId.get(result.case_id)?.expect?.plugin ?? "none";
      const routed = result.routed ? (result.routed.plugin ?? "standalone") : "none";
      confusion[expected] ??= {};
      confusion[expected][routed] = (confusion[expected][routed] ?? 0) + 1;
    }
    const costs = mine.map((result) => result.cost?.usd).filter((usd) => typeof usd === "number");
    const stoppedEarly = !arm.skipped && !arm.aborted && (Boolean(STOP_REASONS[arm.stop_reason]) || mine.length < planned);
    const ranConfirmed = new Set(mine.filter((result) => byId.get(result.case_id)?.labels_confirmed).map((result) => result.case_id)).size;

    if (arm.skipped) problems.push(`${name}: not run (${arm.skipped}).`);
    else if (arm.aborted) problems.push(`${name}: stopped before the first case (${arm.aborted}).`);
    else {
      if (stoppedEarly) {
        problems.push(`${name}: stopped early (${STOP_REASONS[arm.stop_reason] ?? "not every case ran"}) after ${mine.length} of ${planned} cases.`);
      }
      if (corpusConfirmed && ranConfirmed < minConfirmed) {
        problems.push(`${name}: only ${ranConfirmed} cases with confirmed labels ran; the gate needs ${minConfirmed}.`);
      }
      if (passRate === null) problems.push(`${name}: no case was scored.`);
      else if (passRate < usedGate.min_pass_rate) problems.push(`${name}: pass rate ${passRate} is below ${usedGate.min_pass_rate}.`);
      if (takeover > usedGate.max_takeovers) {
        problems.push(clip(`${name}: ${takeover} takeover${takeover === 1 ? "" : "s"} (allowed ${usedGate.max_takeovers}): ${takeovers.map((entry) => `${entry.case_id} -> ${entry.routed}`).join(", ")}.`, 300));
      }
      const allowed = Math.max(usedGate.min_errors_allowed, usedGate.max_error_rate * planned);
      if (error > allowed) problems.push(`${name}: too many errors: ${error} of ${planned} cases (allowed ${Math.floor(allowed)}).`);
    }
    return {
      host,
      cases: planned,
      scored,
      pass,
      miss,
      wrong,
      takeover,
      error,
      pass_rate: passRate,
      takeovers,
      confusion,
      cost_usd: costs.length ? round(costs.reduce((sum, usd) => sum + usd, 0), 6) : null,
      stopped_early: stoppedEarly,
    };
  });
  if (hostList.length === 0) problems.push("no host was run.");

  let gateMet = problems.length === 0;
  let exitDefault = gateMet ? EXIT.ok : EXIT.failed;
  if (reportOnly) {
    const whole = hostList.length > 0 && hostList.every((host) => !arms?.[host]?.skipped && !arms?.[host]?.aborted) && hosts.every((entry) => !entry.stopped_early);
    problems.unshift(REPORT_ONLY_PROBLEM);
    gateMet = false;
    exitDefault = whole ? EXIT.ok : EXIT.failed;
  }
  const summary = {
    schema: RESULT_SCHEMA,
    kind: "summary",
    run_id: runId,
    started_at: startedAt ?? nowIso(),
    finished_at: finishedAt ?? nowIso(),
    corpus: {
      file: clipTail(corpus.file ?? "", 400),
      cases: cases.length,
      sha256: corpus.sha256 ?? sha256Hex(""),
      unconfirmed_labels: cases.length - confirmed,
    },
    plugins: arrayOf(plugins).map(({ host, id, version = null, source }) => ({ host, id, version: version ?? null, source: clipTail(source ?? "", 400) })),
    settings: { ...settings },
    hosts,
    gate: usedGate,
    gate_met: gateMet,
    gate_problems: problems.map((problem) => clip(problem, 300)),
    exit_code: exitCode ?? exitDefault,
  };
  return assertValid("trigger-result", summary, { ref: "#/$defs/summary" });
}

/* ------------------------------------------------------------------------ */
/* Trial homes                                                               */
/* ------------------------------------------------------------------------ */

const fallbackRunHostCli = ({ executable, args, env, cwd, timeoutMs = 120_000, run = spawnSync }) => {
  const result = run(executable, args, { env, cwd, input: "", encoding: "utf8", timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "", error: result.error ?? null };
};

const fallbackHostVersion = ({ executable, run = spawnSync }) => {
  try {
    const result = run(executable, ["--version"], { input: "", encoding: "utf8", timeout: 15_000 });
    return String(result.stdout ?? "").match(/\d+\.\d+\.\d+[^\s]*/)?.[0] ?? null;
  } catch { return null; }
};

const hostsModule = async () => optionalModule("./hosts.mjs");

const readManifestVersion = (dir, host) => {
  const order = host === "codex"
    ? [".codex-plugin/plugin.json", "plugin.json", ".claude-plugin/plugin.json"]
    : [".claude-plugin/plugin.json", "plugin.json", ".codex-plugin/plugin.json"];
  for (const relative of order) {
    try {
      const version = JSON.parse(fs.readFileSync(path.join(dir, relative), "utf8"))?.version;
      if (typeof version === "string") return version;
    } catch {}
  }
  return null;
};

const hasSkills = (dir) => {
  try {
    return fs.readdirSync(path.join(dir, "skills"), { withFileTypes: true })
      .some((entry) => entry.isDirectory() && fs.existsSync(path.join(dir, "skills", entry.name, "SKILL.md")));
  } catch { return false; }
};

/**
 * Host skill, command and agent folders (OWNER_SKILL_FOLDERS) in `dir` or any
 * folder above it. Claude Code loads `.claude/skills` and `.claude/commands`
 * from every folder above its working folder, so a trial made under the
 * owner's home (a TMPDIR inside it) would load all of the owner's own skills.
 */
export function skillFoldersAbove(dir) {
  const found = [];
  let current = path.resolve(dir);
  for (;;) {
    for (const folder of OWNER_SKILL_FOLDERS) {
      const candidate = path.join(current, folder);
      try { if (fs.statSync(candidate).isDirectory()) found.push(candidate); } catch {}
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return found;
}

/** Instruction files in `dir` or any folder above it. */
export function instructionFilesAbove(dir) {
  const found = [];
  let current = path.resolve(dir);
  for (;;) {
    for (const name of INSTRUCTION_FILES) {
      const candidate = path.join(current, name);
      if (fs.existsSync(candidate)) found.push(candidate);
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return found;
}

/**
 * The environment of a trial child, built from scratch: the PASSED_THROUGH
 * variables of the caller, then `hostEnv` (hosts.mjs) when given, then the
 * trial's own values, which always win: HOME, CLAUDE_CONFIG_DIR or CODEX_HOME
 * and SUPER_OUTER_{STATE,CONFIG,DATA}_DIR inside the trial, SUPER_OUTER_JEV=off,
 * no NEVER_PASSED variable, and only this arm's key.
 */
export function trialEnv({ host, root, home, profile, env = process.env, hostEnv = null, key = null }) {
  const base = {};
  for (const name of PASSED_THROUGH) if (typeof env[name] === "string") base[name] = env[name];
  let next = hostEnv ? { ...hostEnv({ host, home, profile, env: base, extra: {} }) } : base;
  for (const name of NEVER_PASSED) delete next[name];
  for (const name of Object.keys(next)) if (name.startsWith("SUPER_OUTER_")) delete next[name];
  next = {
    ...next,
    HOME: home,
    ...(host === "claude" ? { CLAUDE_CONFIG_DIR: profile } : { CODEX_HOME: profile }),
    SUPER_OUTER_JEV: "off",
    SUPER_OUTER_STATE_DIR: path.join(root, "super-outer", "state"),
    SUPER_OUTER_CONFIG_DIR: path.join(root, "super-outer", "config"),
    SUPER_OUTER_DATA_DIR: path.join(root, "super-outer", "data"),
  };
  if (key) next[host === "claude" ? "ANTHROPIC_API_KEY" : "CODEX_API_KEY"] = key;
  return next;
}

/** Claude Code follows CLAUDE.md imports this many hops deep (code.claude.com/docs/en/memory). */
const MAX_IMPORT_HOPS = 4;

/**
 * The `@path` imports in CLAUDE.md text, as Claude Code reads them: outside
 * fenced code blocks and code spans, after the start of a line or a space,
 * with `\ ` for a space in a path. -> [{ line, start, end, ref }]
 */
const claudeImports = (text) => {
  const found = [];
  let fence = null;
  text.split("\n").forEach((raw, line) => {
    const marker = raw.match(/^ {0,3}(`{3,}|~{3,})/);
    if (marker) {
      if (fence === null) fence = marker[1][0];
      else if (marker[1][0] === fence) fence = null;
      return;
    }
    if (fence !== null) return;
    const bare = raw.replace(/(`+)[\s\S]*?\1/g, (span) => " ".repeat(span.length));
    for (const match of bare.matchAll(/(^|\s)@((?:\\ |\S)+)/g)) {
      const start = match.index + match[1].length;
      found.push({ line, start, end: start + 1 + match[2].length, ref: match[2].replace(/\\ /g, " ") });
    }
  });
  return found;
};

/**
 * The owner's CLAUDE.md as the trial copy holds it (DESIGN.md §8.4): every
 * `@path` import that resolves to a file (`~/` against the owner's home, a
 * relative path against the importing file) is loaded, up to four hops, and
 * appended under a marker line; the import itself is put in a code span so
 * the trial, whose home is empty, does not look for it again. A path that
 * resolves to nothing stays as written (Claude Code skips it too).
 * -> { text, imported: [absolute paths] }
 */
export function inlineClaudeImports(file, { env = process.env } = {}) {
  const imported = [];
  const seen = new Set([path.resolve(file)]);
  const expand = (from, hops) => {
    const text = fs.readFileSync(from, "utf8");
    const lines = text.split("\n");
    const appendix = [];
    const found = claudeImports(text);
    for (const entry of [...found].reverse()) {
      const target = path.resolve(entry.ref.startsWith("~/") ? expandHome(entry.ref, env) : path.isAbsolute(entry.ref) ? entry.ref : path.join(path.dirname(from), entry.ref));
      let isFile = false;
      try { isFile = fs.statSync(target).isFile(); } catch {}
      if (!isFile || hops >= MAX_IMPORT_HOPS) continue;
      const row = lines[entry.line];
      lines[entry.line] = `${row.slice(0, entry.start)}\`${row.slice(entry.start, entry.end)}\`${row.slice(entry.end)}`;
      if (seen.has(target)) continue;
      seen.add(target);
      appendix.unshift(target);
    }
    let out = lines.join("\n");
    for (const target of appendix) {
      imported.push(target);
      out += `${out.endsWith("\n") ? "" : "\n"}\n<!-- harness kit: imported from ${tildeify(target, env.HOME)} -->\n${expand(target, hops + 1)}`;
    }
    return out;
  };
  return { text: expand(path.resolve(file), 0), imported };
}

/** The signals a run cleans up after (its trial folder may hold a copy of the Codex sign-in). */
const INTERRUPT_SIGNALS = Object.freeze(["SIGINT", "SIGTERM", "SIGHUP"]);

/** Trial folders are <TMPDIR>/harness-kit-trial-*, each with a marker naming the process that made it. */
export const TRIAL_PREFIX = "harness-kit-trial-";
export const TRIAL_MARKER = ".harness-kit-trial.json";
const trialTmpDir = (env) => env.TMPDIR || os.tmpdir();
const UNMARKED_TRIAL_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const processAlive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; }
};

/**
 * Removes trial folders an interrupted run left in `dir` (default TMPDIR):
 * this user's harness-kit-trial-* folders whose marker names a process that
 * is gone, or, with no marker, whose home folder is more than a day old. A
 * folder of a run still going is kept. Such a folder can hold a copy of the
 * owner's Codex sign-in (auth.json with its refresh token), so every run
 * sweeps before it starts. -> [removed paths]
 */
export function sweepStaleTrials({ dir, env = process.env, now = Date.now, isAlive = processAlive } = {}) {
  const base = dir ?? trialTmpDir(env);
  const removed = [];
  let names;
  try { names = fs.readdirSync(base); } catch { return removed; }
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  for (const name of names) {
    if (!name.startsWith(TRIAL_PREFIX)) continue;
    const full = path.join(base, name);
    let stat;
    try { stat = fs.lstatSync(full); } catch { continue; }
    if (!stat.isDirectory() || (uid !== null && stat.uid !== uid)) continue;
    let marker = null;
    try { marker = JSON.parse(fs.readFileSync(path.join(full, TRIAL_MARKER), "utf8")); } catch {}
    let stale;
    if (Number.isInteger(marker?.pid) && marker.pid > 0) stale = !isAlive(marker.pid);
    else {
      try { stale = toMs(now()) - fs.statSync(path.join(full, "home")).mtimeMs > UNMARKED_TRIAL_MAX_AGE_MS; } catch { stale = false; }
    }
    if (!stale) continue;
    try { fs.rmSync(full, { recursive: true, force: true }); removed.push(full); } catch {}
  }
  return removed;
}

const copyPluginDir = (from, to) => {
  fs.cpSync(from, to, {
    recursive: true,
    dereference: true,
    filter: (source) => ![".git", "node_modules", ".DS_Store", ".in_use"].includes(path.basename(source)),
  });
};

/**
 * A throwaway trial home for one host (DESIGN.md §8.2, §8.3, §8.4):
 *   <root>/home              HOME (so ~/.agents/skills is empty)
 *   <root>/home/.claude      CLAUDE_CONFIG_DIR   (claude)
 *   <root>/home/.codex       CODEX_HOME          (codex)
 *   <root>/cwd               empty working folder; no CLAUDE.md or AGENTS.md above it
 *   <root>/marketplace       copies of the plugins (never links): `plugins/<id>/`, and for
 *                            Codex `.agents/plugins/marketplace.json`, installed with
 *                            `codex plugin marketplace add` + `codex plugin add <id>@harness-kit-trial`
 * Claude Code loads the copies with --plugin-dir.
 *
 * auth: { key } for this arm's key (Claude: ANTHROPIC_API_KEY; Codex api-key:
 * CODEX_API_KEY), or { mode: "copy", authFile } to copy the owner's Codex
 * sign-in in (0600; the source is only read). ownerInstructions: copy
 * machine.trigger.owner_instructions[host] into the profile (CLAUDE.md, with
 * its @imports inlined by inlineClaudeImports / AGENTS.md as it is).
 * trialDir: the folder the trial is made in (default TMPDIR; the CLI's --home).
 * Trial.cleanup() removes everything and returns { auth_refreshed } (copy
 * mode: the copy changed during the run).
 *
 * Clean trials (kit 1.0.4): a trial folder with instruction files or host
 * skill folders above it is refused (trial-not-clean). Claude Code on macOS
 * gets `sandbox` ({ executable, profile }: claudeSandboxProfile over the
 * owner's homes) and `isolation: "sandbox-exec"`; elsewhere `sandbox: null`
 * and `isolation: "fresh-home"` (Linux CI: HOME is the trial's, and nothing
 * above the trial folder holds skills). Codex: after the installs,
 * `codex plugin list --json` (CODEX_DISABLED_FEATURES off) runs in the trial
 * and `codexPlugins` lists what it would load ([{ name, marketplace }]); the
 * run's pre-flight refuses anything not under test.
 * probes: { hostEnv, hostVersion, platform (default process.platform), sandboxExec (default /usr/bin/sandbox-exec; null for none) }.
 *
 * -> Trial { host, root, home, profile, cwd, env, pluginDirs, roots, loaded: [{ id, version, source, origin }],
 *            executable, hostVersion, auth: { mode, copied_sha256 }, instructions: { source, imported } | null,
 *            isolation, sandbox, codexPlugins, cleanup() }
 */
export async function prepareTrialHome({
  host, plugins = [], root, env = process.env, machine = {}, hostCli, auth = {}, executable = host, ownerInstructions = false, probes = {}, trialDir,
} = {}) {
  if (!HOSTS.includes(host)) throw new KitError("bad-host", `Not a host: ${host}`, { exit: EXIT.usage });
  const hosts = await hostsModule();
  const hostEnvFn = probes.hostEnv === undefined ? (hosts?.hostEnv ?? null) : probes.hostEnv;
  const runCli = hostCli ?? hosts?.runHostCli ?? fallbackRunHostCli;
  const versionOf = probes.hostVersion ?? hosts?.hostVersion ?? fallbackHostVersion;
  const platform = probes.platform ?? process.platform;
  const sandboxExec = probes.sandboxExec === undefined ? "/usr/bin/sandbox-exec" : probes.sandboxExec;

  const trialRoot = fs.realpathSync(root ?? fs.mkdtempSync(path.join(trialDir ?? trialTmpDir(env), TRIAL_PREFIX)));
  const cleanupRoot = () => { try { fs.rmSync(trialRoot, { recursive: true, force: true }); } catch {} };
  try {
    // Who made this folder: sweepStaleTrials removes it once that process is gone.
    fs.writeFileSync(path.join(trialRoot, TRIAL_MARKER), `${JSON.stringify({ pid: process.pid, at: nowIso() })}\n`, { mode: 0o600 });
    const home = path.join(trialRoot, "home");
    const profile = path.join(home, host === "claude" ? ".claude" : ".codex");
    const cwd = path.join(trialRoot, "cwd");
    const marketplace = path.join(trialRoot, "marketplace");
    for (const dir of [home, profile, cwd, marketplace]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

    const above = instructionFilesAbove(cwd);
    const skillFolders = skillFoldersAbove(cwd);
    if (above.length || skillFolders.length) {
      const what = [above.length ? `instruction files (${above.join(", ")})` : null, skillFolders.length ? `skill folders (${skillFolders.join(", ")})` : null].filter(Boolean).join(" and ");
      throw new KitError("trial-not-clean", `The trial folder has ${what} above it, so the host would load them. Run the trigger test with TMPDIR (or --home) set to a folder outside your home.`, { exit: EXIT.failed, details: [...above, ...skillFolders] });
    }

    const pluginDirs = [];
    const roots = [];
    for (const plugin of plugins) {
      const copy = path.join(marketplace, "plugins", plugin.id);
      copyPluginDir(plugin.dir, copy);
      pluginDirs.push(copy);
      roots.push({ id: plugin.id, dir: copy });
    }

    const instructions = ownerInstructions ? machine?.trigger?.owner_instructions?.[host] : null;
    if (ownerInstructions && !instructions) throw new KitError("owner-instructions-missing", `machine.json names no owner instructions for ${HOST_NAMES[host]}.`, { exit: EXIT.failed });
    let instructionsCopy = null;
    if (instructions) {
      const from = expandHome(instructions, env);
      if (!fs.existsSync(from)) throw new KitError("owner-instructions-missing", `The owner instructions file ${from} is missing.`, { exit: EXIT.failed });
      const to = path.join(profile, host === "claude" ? "CLAUDE.md" : "AGENTS.md");
      // Claude Code: the owner's CLAUDE.md may be one import line (@~/.codex/AGENTS.md); the trial's
      // home is empty, so the imported files travel inside the copy. Codex reads AGENTS.md as it is.
      if (host === "claude") {
        const { text, imported } = inlineClaudeImports(from, { env });
        fs.writeFileSync(to, text, { mode: 0o600 });
        instructionsCopy = { source: from, imported };
      } else {
        fs.copyFileSync(from, to);
        instructionsCopy = { source: from, imported: [] };
      }
    }

    const authState = { mode: host === "claude" ? "api-key" : (auth.mode ?? (auth.key ? "api-key" : "none")), copied_sha256: null };
    const authCopy = path.join(profile, "auth.json");
    if (host === "codex" && authState.mode === "copy") {
      if (!auth.authFile || !fs.existsSync(auth.authFile)) throw new KitError("codex-sign-in-missing", "No Codex sign-in to copy (auth.json).", { exit: EXIT.failed });
      const bytes = fs.readFileSync(auth.authFile);
      fs.writeFileSync(authCopy, bytes, { mode: 0o600 });
      fs.chmodSync(authCopy, 0o600);
      authState.copied_sha256 = sha256Hex(bytes);
    }

    const childEnv = trialEnv({ host, root: trialRoot, home, profile, env, hostEnv: hostEnvFn, key: authState.mode === "api-key" ? auth.key ?? null : null });
    const loaded = [];
    let codexPlugins = null;
    let sandbox = null;
    if (host === "claude" && platform === "darwin" && sandboxExec && fs.existsSync(sandboxExec)) {
      sandbox = { executable: sandboxExec, profile: claudeSandboxProfile(ownerHomes(env)) };
    }
    if (host === "claude") {
      for (const plugin of plugins) loaded.push({ id: plugin.id, version: readManifestVersion(plugin.dir, "claude"), source: path.join(marketplace, "plugins", plugin.id), origin: plugin.dir });
    } else {
      const manifest = {
        name: TRIAL_MARKETPLACE,
        interface: { displayName: "Harness kit trial" },
        plugins: plugins.map((plugin) => ({
          name: plugin.id,
          source: { source: "local", path: `./plugins/${plugin.id}` },
          policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
          category: "Productivity",
        })),
      };
      fs.mkdirSync(path.join(marketplace, ".agents", "plugins"), { recursive: true });
      fs.writeFileSync(path.join(marketplace, ".agents", "plugins", "marketplace.json"), `${JSON.stringify(manifest, null, 2)}\n`);
      const cli = (args) => {
        const result = runCli({ host: "codex", executable, args, env: childEnv, cwd });
        if (result.status !== 0) {
          const detail = firstLine(redact(result.stderr || result.stdout || result.error?.message || ""));
          throw new KitError("trial-install-failed", `codex ${args.slice(0, 3).join(" ")} failed${detail ? `: ${detail}` : ""}`, { exit: EXIT.failed });
        }
        return result;
      };
      cli(["plugin", "marketplace", "add", marketplace, "--json"]);
      for (const plugin of plugins) cli(["plugin", "add", `${plugin.id}@${TRIAL_MARKETPLACE}`, "--json"]);
      // What Codex would load in this trial, with the account's features off as in every case (C1-K1).
      const listed = cli(["plugin", "list", "--json", ...codexFeatureArgs()]);
      let answer;
      try { answer = JSON.parse(String(listed.stdout ?? "")); } catch { answer = null; }
      if (!isObject(answer) || !Array.isArray(answer.installed)) {
        throw new KitError("trial-not-clean", "codex plugin list --json did not answer with a plugin list, so what Codex would load in the trial is unknown.", { exit: EXIT.failed });
      }
      codexPlugins = answer.installed
        .filter((entry) => isObject(entry) && entry.installed !== false)
        .map((entry) => ({ name: String(entry.name ?? entry.pluginId ?? "unknown"), marketplace: typeof entry.marketplaceName === "string" ? entry.marketplaceName : null }));
      for (const plugin of plugins) {
        const cacheDir = path.join(profile, "plugins", "cache", TRIAL_MARKETPLACE, plugin.id);
        let versions = [];
        try { versions = fs.readdirSync(cacheDir).filter((name) => fs.statSync(path.join(cacheDir, name)).isDirectory()); } catch {}
        const wanted = readManifestVersion(plugin.dir, "codex");
        const version = versions.includes(wanted) ? wanted : versions.sort().at(-1);
        if (version && hasSkills(path.join(cacheDir, version))) loaded.push({ id: plugin.id, version, source: path.join(cacheDir, version), origin: plugin.dir });
      }
    }

    const trial = {
      host,
      root: trialRoot,
      home,
      profile,
      cwd,
      env: childEnv,
      pluginDirs,
      roots,
      loaded,
      executable,
      hostVersion: versionOf({ host, executable }) ?? null,
      auth: authState,
      instructions: instructionsCopy,
      isolation: host === "claude" ? (sandbox ? "sandbox-exec" : "fresh-home") : null,
      sandbox,
      codexPlugins,
      cleanup() {
        let authRefreshed = false;
        if (authState.copied_sha256) {
          try { authRefreshed = sha256Hex(fs.readFileSync(authCopy)) !== authState.copied_sha256; } catch { authRefreshed = false; }
        }
        cleanupRoot();
        return { auth_refreshed: authRefreshed };
      },
    };
    return trial;
  } catch (error) {
    cleanupRoot();
    throw error;
  }
}

/* ------------------------------------------------------------------------ */
/* Running one case                                                          */
/* ------------------------------------------------------------------------ */

const defaultSpawnHost = (host, args, { env, cwd, executable, sandbox = null } = {}) => {
  const { command, argv } = hostCommand({ host, args, executable, sandbox });
  return spawn(command, argv, { env, cwd, stdio: ["ignore", "pipe", "pipe"] });
};

/**
 * Follows a host child line by line. `onLine(line)` returns a stop reason to
 * end it: SIGTERM, then SIGKILL after `killGraceMs`. `timeoutMs` stops it
 * with "timeout". Resolves at "close" with { code, signal, stoppedBy, stderr, spawnError, stuck }.
 * A child whose pipes stay open after SIGKILL (the codex wrapper's native
 * process inherits them, and SIGKILL reaches only the wrapper) is let go
 * `killGraceMs` later: its pipes are closed on this side and the result says
 * `stuck: true`, so a case can never hang the run.
 */
function watchChild(child, { onLine, timeoutMs, killGraceMs }) {
  return new Promise((resolve) => {
    let buffer = "";
    let stderr = "";
    let stoppedBy = null;
    let done = false;
    let killTimer = null;
    let spawnError = null;
    let stuck = false;
    const stop = (reason) => {
      if (stoppedBy || done) return;
      stoppedBy = reason;
      try { child.kill("SIGTERM"); } catch {}
      killTimer = setTimeout(() => {
        if (done) return;
        try { child.kill("SIGKILL"); } catch {}
        killTimer = setTimeout(() => {
          if (done) return;
          stuck = true;
          for (const stream of [child.stdout, child.stderr]) { try { stream?.destroy?.(); } catch {} }
          finish(null, "SIGKILL");
        }, killGraceMs);
      }, killGraceMs);
    };
    const handle = (line) => {
      const reason = onLine(line);
      if (reason) stop(reason);
    };
    const timer = setTimeout(() => stop("timeout"), timeoutMs);
    const finish = (code, signal) => {
      if (done) return;
      if (buffer) { const rest = buffer; buffer = ""; handle(rest); }
      done = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolve({ code, signal, stoppedBy, stderr, spawnError, stuck });
    };
    child.stdout?.setEncoding?.("utf8");
    child.stdout?.on("data", (chunk) => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!done) handle(line);
      }
    });
    child.stderr?.setEncoding?.("utf8");
    child.stderr?.on("data", (chunk) => { if (stderr.length < 16_384) stderr += chunk; });
    child.on("error", (error) => {
      spawnError = error;
      if (child.pid === undefined) finish(null, null);
    });
    child.on("close", (code, signal) => finish(code, signal));
  });
}

const tokensFrom = (usage) => {
  if (!isObject(usage)) return null;
  const out = {};
  const map = { input_tokens: "input", cached_input_tokens: "cached_input", output_tokens: "output", reasoning_output_tokens: "reasoning_output" };
  for (const [from, to] of Object.entries(map)) if (Number.isInteger(usage[from]) && usage[from] >= 0) out[to] = usage[from];
  return Object.keys(out).length ? out : null;
};

/**
 * Runs one case in a prepared trial and scores it. -> TriggerCaseResult
 * (trigger-result@1 `case`, checked against its schema; no prompt text).
 * limits: DEFAULT_LIMITS keys plus claude_model, codex_model, claude_settings.
 * probes: { spawnHost(host, args, { env, cwd, executable, sandbox }) -> ChildLike, now }
 * (`sandbox` is the trial's: a spawner that ignores it runs Claude Code unsandboxed).
 * Beyond DESIGN.md §3.13: `runId` (the result's run_id) and `rules` (scoring rules).
 */
export async function runOneCase({ trial, testCase, limits = {}, probes = {}, runId, rules = DEFAULT_RULES }) {
  const lim = { ...DEFAULT_LIMITS, ...limits };
  const now = probes.now ?? Date.now;
  runId ??= newId("T", { now: () => toMs(now()) });
  const spawnHost = probes.spawnHost ?? defaultSpawnHost;
  const host = trial.host;
  const started = toMs(now());
  const isClaude = host === "claude";
  const args = isClaude
    ? claudeArgs({ prompt: testCase.prompt, pluginDirs: trial.pluginDirs, model: lim.claude_model, perCaseUsd: lim.per_case_usd, tools: lim.claude_tools, settings: checkClaudeSettings(lim.claude_settings) })
    : codexArgs({ prompt: testCase.prompt, model: lim.codex_model, cwd: trial.cwd });
  const parser = isClaude ? createClaudeStreamParser() : createCodexStreamParser({ codexHome: trial.profile, home: trial.home, roots: trial.roots });

  let watched;
  try {
    const child = spawnHost(host, args, { env: trial.env, cwd: trial.cwd, executable: trial.executable, sandbox: trial.sandbox ?? null });
    watched = await watchChild(child, {
      timeoutMs: lim.timeout_ms,
      killGraceMs: lim.kill_grace_ms,
      onLine: (line) => {
        const state = parser.push(line);
        if (isClaude) return null; // --max-turns 1 ends the run; letting it end keeps the reported cost
        if (state.routed) return "routed";
        if (lim.stop_at_message && state.answered) return "turn-ended";
        if (state.items_seen >= lim.max_tool_items) return "item-limit";
        return null;
      },
    });
  } catch (error) {
    watched = { code: null, signal: null, stoppedBy: null, stderr: "", spawnError: error };
  }
  const parsed = parser.finish();
  const routed = parsed.routed ?? null;

  let error = null;
  if (!routed) {
    if (watched.spawnError) error = `could not start ${HOST_NAMES[host]}: ${watched.spawnError.code ?? watched.spawnError.message}`;
    else if (isClaude) error = parsed.error;
    else if (parsed.events === 0) error = watched.stoppedBy === "timeout" ? `no output within ${Math.round(lim.timeout_ms / 1000)} s` : `Codex exited ${watched.code ?? watched.signal} with no output${watched.stderr ? `: ${firstLine(redact(watched.stderr))}` : ""}`;
    else if (parsed.error && !parsed.answered && !parsed.turn_completed) error = parsed.error;
    else if (watched.stoppedBy === "timeout" && parsed.items_seen === 0 && !parsed.answered) error = `no answer within ${Math.round(lim.timeout_ms / 1000)} s`;
  }
  if (isClaude && !routed && !error && watched.stoppedBy === "timeout") error = `no result within ${Math.round(lim.timeout_ms / 1000)} s`;
  // A child that kept its pipes open after SIGKILL was let go; a routing seen before that still counts.
  if (!routed && !error && watched.stuck) error = `${HOST_NAMES[host]} did not exit after SIGKILL`;

  const scored = scoreCase({ testCase, routed, rules, error });
  const stoppedBy = watched.stoppedBy
    ?? (isClaude ? parsed.stop ?? (error ? "error" : "turn-ended") : (error ? "error" : "turn-ended"));
  let cost;
  if (isClaude) cost = typeof parsed.cost_usd === "number" ? { usd: parsed.cost_usd, source: "reported" } : { usd: null, source: "unknown" };
  else {
    const tokens = tokensFrom(parsed.usage);
    cost = tokens ? { usd: null, tokens, source: "reported" } : { usd: null, source: "unknown" };
  }
  const result = {
    schema: RESULT_SCHEMA,
    kind: "case",
    run_id: runId,
    case_id: testCase.id,
    host,
    routed,
    first_tool: parsed.first_tool ?? null,
    outcome: scored.outcome,
    reason: scored.reason,
    stopped_by: stoppedBy,
    elapsed_ms: Math.max(0, Math.round(toMs(now()) - started)),
    cost,
    model: isClaude ? (parsed.init?.model ?? lim.claude_model ?? null) : (lim.codex_model ?? null),
    host_version: (isClaude ? parsed.init?.version : null) ?? trial.hostVersion ?? null,
    error: error ? clip(redact(error), 400) : null,
  };
  if (typeof result.model === "string") result.model = clip(result.model, 80);
  if (typeof result.host_version === "string") result.host_version = clip(result.host_version, 40);
  return assertValid("trigger-result", result, { ref: "#/$defs/case" });
}

/* ------------------------------------------------------------------------ */
/* Pre-flight                                                                */
/* ------------------------------------------------------------------------ */

/** The skill folder names of a plugin root (`skills/<name>/SKILL.md`). */
const skillNamesIn = (dir) => {
  try {
    return fs.readdirSync(path.join(dir, "skills"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(dir, "skills", entry.name, "SKILL.md")))
      .map((entry) => entry.name);
  } catch { return []; }
};

/**
 * Claude Code pre-flight (DESIGN.md §8.2): one start with a key that cannot
 * work, so no model is called. init must list every plugin under test and at
 * least one `<plugin>:` skill for each, and no bare skill that is neither
 * Claude Code's own (CLAUDE_BUILTIN_SKILLS, plus machine.trigger.claude_builtin_skills
 * as lim.claude_builtin_skills) nor one of the plugins under test: such a
 * skill came from outside the trial (C1-K2). -> { ok, problems, listed, version, model }
 */
async function claudePreflight({ trial, plugins, lim, spawnHost }) {
  const parser = createClaudeStreamParser();
  const args = claudeArgs({ prompt: PREFLIGHT_PROMPT, pluginDirs: trial.pluginDirs, model: lim.claude_model, perCaseUsd: lim.per_case_usd, tools: lim.claude_tools, settings: checkClaudeSettings(lim.claude_settings) });
  let watched;
  try {
    const child = spawnHost("claude", args, { env: { ...trial.env, ANTHROPIC_API_KEY: PREFLIGHT_KEY }, cwd: trial.cwd, executable: trial.executable, sandbox: trial.sandbox ?? null });
    watched = await watchChild(child, { timeoutMs: lim.timeout_ms, killGraceMs: lim.kill_grace_ms, onLine: (line) => { parser.push(line); return null; } });
  } catch (error) {
    watched = { spawnError: error };
  }
  const parsed = parser.finish();
  if (watched.spawnError) return { ok: false, problems: [`could not start Claude Code: ${watched.spawnError.code ?? watched.spawnError.message}`], listed: [] };
  if (!parsed.init) return { ok: false, problems: ["Claude Code printed no init event"], listed: [] };
  const problems = [];
  const listed = new Map(parsed.init.plugins.map((plugin) => [plugin.name, plugin.path]));
  for (const plugin of plugins) {
    if (!listed.has(plugin.id)) problems.push(`Claude Code did not list ${plugin.id}`);
    else if (!parsed.init.skills.some((skill) => skill.startsWith(`${plugin.id}:`))) problems.push(`Claude Code listed no ${plugin.id}: skill`);
  }
  const allowed = new Set([...CLAUDE_BUILTIN_SKILLS, ...arrayOf(lim.claude_builtin_skills), ...plugins.flatMap((plugin) => skillNamesIn(plugin.dir))]);
  const foreign = parsed.init.skills.filter((skill) => !skill.includes(":") && !allowed.has(skill));
  if (foreign.length) {
    const shown = foreign.slice(0, 4).join(", ");
    problems.push(`Claude Code loaded ${foreign.length} skill${foreign.length === 1 ? "" : "s"} that ${foreign.length === 1 ? "is" : "are"} neither built in nor under test (${shown}${foreign.length > 4 ? ", …" : ""}), so the trial is not clean; a new built-in skill goes in trigger.claude_builtin_skills in machine.json`);
  }
  if (typeof parsed.cost_usd === "number" && parsed.cost_usd > 0) problems.push("the pre-flight was charged, so its key worked; stopped");
  return { ok: problems.length === 0, problems, listed: parsed.init.plugins, version: parsed.init.version, model: parsed.init.model, api_key_source: parsed.init.api_key_source };
}

/* ------------------------------------------------------------------------ */
/* The run                                                                   */
/* ------------------------------------------------------------------------ */

const defaultReadSecret = ({ service }) => {
  if (!service || process.platform !== "darwin") return null;
  try {
    const result = spawnSync("security", ["find-generic-password", "-s", service, "-w"], { input: "", encoding: "utf8", timeout: 10_000 });
    const value = result.status === 0 ? String(result.stdout ?? "").trim() : "";
    return value || null;
  } catch { return null; }
};

const defaultAppendLedger = async ({ line, env, now }) => {
  const ledger = await optionalModule("./ledger.mjs");
  if (ledger?.appendLine) return ledger.appendLine({ name: "harness-kit", line, env, now });
  assertValid("ledger-line", line);
  appendJsonl(path.join(pluginDataDir("harness-kit", env), "reviews", "ledger.jsonl"), line);
  return line;
};

/** Kind and subject of the environment report filed for an arm that did not run (DESIGN.md §9). */
const blockedArmReport = (host, reason) => {
  const name = HOST_NAMES[host];
  const text = String(reason);
  if (/was not found$/.test(text)) return { kind: "missing-binary", subject: host === "claude" ? "claude" : "codex" };
  if (/^no key: start the run/.test(text)) return { kind: "dead-key", subject: "ANTHROPIC_API_KEY" };
  if (/^no key: no CODEX_API_KEY/.test(text)) return { kind: "dead-key", subject: "CODEX_API_KEY" };
  if (/^no Codex sign-in/.test(text) || /^codex_auth is none/.test(text)) return { kind: "auth", subject: "Codex sign-in" };
  if (/^the run was interrupted/.test(text)) return { kind: "other", subject: "trigger test interrupted" };
  if (/^pre-flight/.test(text)) return { kind: "tool-silent-failure", subject: `${name} pre-flight` };
  return { kind: "other", subject: `${name} trial home` };
};

const defaultRecordEnvReport = async ({ report, env, now }) => {
  const reportEnv = await optionalModule("./report-env.mjs");
  return reportEnv?.recordEnvReport ? reportEnv.recordEnvReport({ plugin: "harness-kit", report, env, now }) : null;
};

const readCalibration = (env) => {
  try {
    const value = JSON.parse(fs.readFileSync(calibrationPath(env), "utf8"));
    return value?.claude_tools === "default" || value?.claude_tools === "Skill" ? value : null;
  } catch { return null; }
};

/**
 * Runs cases with `concurrency` workers. Claude Code: no new case starts once
 * the run budget would be passed, counting each running case at
 * max(per-case cap, the dearest case so far). Codex: at most `caseCap` cases.
 * Once `interrupted()` is true no case starts and a case that ends after it
 * is not kept (its child was killed). -> { results, spent, stop_reason }
 */
async function runCases({ host, trial, cases, lim, budgetUsd, caseCap, concurrency, runId, rules, probes, onResult, spent: spentBefore = 0, interrupted = () => false }) {
  const queue = host === "codex" && cases.length > caseCap ? cases.slice(0, caseCap) : [...cases];
  let stopReason = host === "codex" && cases.length > caseCap ? "case-cap" : null;
  let spent = spentBefore;
  let reserved = 0;
  let dearest = 0;
  const results = [];
  const worker = async () => {
    while (queue.length > 0) {
      if (interrupted()) {
        stopReason = "interrupted";
        queue.length = 0;
        break;
      }
      let held = 0;
      if (host === "claude") {
        const estimate = Math.max(lim.per_case_usd, dearest);
        if (spent + reserved + estimate > budgetUsd + 1e-9) {
          stopReason = "budget";
          queue.length = 0;
          break;
        }
        held = estimate;
        reserved += held;
      }
      const testCase = queue.shift();
      let result;
      try {
        result = await runOneCase({ trial, testCase, limits: lim, probes, runId, rules });
      } finally {
        reserved -= held;
      }
      if (interrupted()) {
        stopReason = "interrupted";
        break;
      }
      if (typeof result.cost.usd === "number") {
        spent += result.cost.usd;
        dearest = Math.max(dearest, result.cost.usd);
      }
      results.push(result);
      onResult?.(result);
    }
  };
  const workers = Math.max(1, Math.min(Number.isInteger(concurrency) && concurrency > 0 ? concurrency : 1, queue.length || 1));
  await Promise.all(Array.from({ length: workers }, worker));
  return { results, spent, stop_reason: stopReason };
}

/** The option names runTriggerTest accepts; any other name is a usage error (exit 2), so a misnamed cap never passes silently. */
export const RUN_OPTIONS = Object.freeze({
  top: Object.freeze([
    "corpus", "hosts", "plugins", "env", "machine", "budget", "gate", "concurrency", "probes", "out", "log",
    "rules", "codexAuth", "claudeTools", "ownerInstructions", "onlyLoaded", "calibrate", "limits", "trialDir",
  ]),
  // The CLI's --budget-usd, --per-case-usd and --max-cases, and machine.trigger's names (DESIGN.md §8.6, machine-config).
  budget: Object.freeze({ budget_usd: "usd", per_case_usd: "usd", codex_max_cases: "count", max_cases: "count" }),
  gate: Object.freeze(Object.keys(DEFAULT_GATE)),
  limits: Object.freeze([...Object.keys(DEFAULT_LIMITS), "claude_model", "codex_model", "claude_builtin_skills", "claude_settings"]),
  probes: Object.freeze([
    "spawnHost", "prepareTrialHome", "now", "findExecutable", "hostCli", "hostEnv", "hostVersion", "readSecret", "appendLedger",
    "recordEnvReport", "makeTrialRoot", "signals", "reraise", "platform", "sandboxExec",
  ]),
});

const usage = (code, message) => new KitError(code, message, { exit: EXIT.usage });

/**
 * Checks runTriggerTest's options before anything runs: every name must be
 * one RUN_OPTIONS lists, and the caps must be numbers. A bare number budget
 * is the run cap. -> { budget } (normalised). Throws KitError exit 2.
 */
function checkRunOptions(options) {
  if (!isObject(options)) throw usage("bad-options", "runTriggerTest takes one options object.");
  const unknownIn = (value, allowed, where) => {
    const extra = Object.keys(value).filter((key) => !allowed.includes(key));
    if (extra.length) throw usage("unknown-option", `Unknown ${where} option${extra.length === 1 ? "" : "s"} ${extra.join(", ")}; known: ${allowed.join(", ")}.`);
  };
  unknownIn(options, RUN_OPTIONS.top, "trigger-test");
  let budget = options.budget ?? {};
  if (typeof budget === "number") budget = { budget_usd: budget }; // `--budget-usd x` may arrive as a bare number
  if (!isObject(budget)) throw usage("bad-option", "budget must be an object or a number.");
  unknownIn(budget, Object.keys(RUN_OPTIONS.budget), "budget");
  for (const [key, kind] of Object.entries(RUN_OPTIONS.budget)) {
    const value = budget[key];
    if (value === undefined || value === null) continue;
    const ok = kind === "usd" ? typeof value === "number" && Number.isFinite(value) && value >= 0 : Number.isInteger(value) && value >= 0;
    if (!ok) throw usage("bad-option", `budget.${key} must be ${kind === "usd" ? "a number of dollars, 0 or more" : "a whole number, 0 or more"}; got ${JSON.stringify(value)}.`);
  }
  for (const [name, allowed] of [["gate", RUN_OPTIONS.gate], ["limits", RUN_OPTIONS.limits], ["probes", RUN_OPTIONS.probes]]) {
    const value = options[name];
    if (value === undefined || value === null) continue;
    if (!isObject(value)) throw usage("bad-option", `${name} must be an object.`);
    unknownIn(value, allowed, name);
  }
  for (const [key, value] of Object.entries(options.gate ?? {})) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw usage("bad-option", `gate.${key} must be a number, 0 or more; got ${JSON.stringify(value)}.`);
  }
  const { concurrency, codexAuth, claudeTools } = options;
  if (concurrency !== undefined && concurrency !== null && !(Number.isInteger(concurrency) && concurrency >= 1)) throw usage("bad-option", `concurrency must be a whole number, 1 or more; got ${JSON.stringify(concurrency)}.`);
  if (codexAuth !== undefined && codexAuth !== null && !["api-key", "copy", "none"].includes(codexAuth)) throw usage("bad-option", `codexAuth must be api-key, copy or none; got ${JSON.stringify(codexAuth)}.`);
  if (claudeTools !== undefined && claudeTools !== null && !["Skill", "default"].includes(claudeTools)) throw usage("bad-option", `claudeTools must be Skill or default; got ${JSON.stringify(claudeTools)}.`);
  // Claude Code settings: limits.claude_settings wins over machine.trigger.claude_settings; either is checked here.
  const claudeSettings = checkClaudeSettings(options.limits?.claude_settings !== undefined ? options.limits.claude_settings : options.machine?.trigger?.claude_settings);
  return { budget, claudeSettings };
}

/**
 * The whole trigger test (DESIGN.md §8): every requested host, a clean trial
 * per host, the pre-flight, the cases, the summary, the files and the ledger
 * line(s). -> { summary, results, exit_code, notices, run_dir, calibration }
 *
 * corpus: loadCorpus() output, or { file } / a path (default corpusPath(env)).
 * plugins: [{ id, dir }]. hosts: subset of ["claude", "codex"].
 * machine: machine config (trigger section: codex_auth, codex_keychain_service,
 *   claude_model, codex_model, budget_usd, per_case_usd, codex_max_cases, owner_instructions,
 *   claude_settings: Claude Code settings for every claude child, checkClaudeSettings;
 *   limits.claude_settings wins; an unknown name or a value out of range is exit 2).
 * budget: { budget_usd, per_case_usd, codex_max_cases, max_cases } (the CLI's
 *   --budget-usd, --per-case-usd and --max-cases; null or absent = machine.trigger,
 *   then DEFAULT_LIMITS); a bare number is budget_usd. max_cases runs only the
 *   first cases per host and marks the run stopped early. gate: DEFAULT_GATE overrides.
 * out: runs folder (default runsDir(env)).
 * Options beyond DESIGN.md §3.13: rules, codexAuth, claudeTools,
 *   ownerInstructions (the --with-owner-instructions arm), onlyLoaded (the --public
 *   lane: scopeCaseToPlugins, no confirmed-label minimum), calibrate (§8.2), limits,
 *   trialDir (the CLI's --home: trials are made, and stale ones swept, in that folder
 *   instead of TMPDIR; never the real home).
 * probes: { spawnHost, prepareTrialHome, now, findExecutable, hostCli, hostEnv,
 *   hostVersion, readSecret, appendLedger, makeTrialRoot, signals (default process),
 *   reraise (default: send the signal again once this run's listeners are off),
 *   platform, sandboxExec (prepareTrialHome's) }.
 * The summary's settings also say how the trials were kept clean (kit 1.0.4):
 *   claude_isolation ("sandbox-exec" | "fresh-home"), codex_features_off, and
 *   codex_sign_in ("unchanged" | "changed" | "not-copied" | "not-checked"); and
 *   (kit 1.0.6) claude_settings, the Claude Code settings used (null: host defaults).
 * Any other option name, at the top or inside budget, gate, limits or probes,
 * is KitError "unknown-option" (exit 2) before anything runs (RUN_OPTIONS).
 *
 * Exit: 0 gate met; 1 gate missed, stopped early, labels not confirmed;
 * 4 a requested host was not found (nothing runs). With ownerInstructions the
 * run is a report, never the gate: gate_met false, exit 0 when every host ran
 * every case, 1 when one did not (summarize `reportOnly`).
 */
export async function runTriggerTest(options = {}) {
  const { budget, claudeSettings } = checkRunOptions(options);
  const {
    corpus, hosts = HOSTS, plugins = [], env = process.env, machine = {}, gate = {}, concurrency,
    probes = {}, out, log = () => {}, rules, codexAuth, claudeTools, ownerInstructions = false, onlyLoaded = false, calibrate = false, limits = {},
    trialDir: trialDirOption = null,
  } = options;
  let trialDir = null;
  if (trialDirOption !== null && trialDirOption !== undefined) {
    if (typeof trialDirOption !== "string" || trialDirOption === "") throw usage("bad-option", "trialDir must be a folder path.");
    trialDir = path.resolve(expandHome(trialDirOption, env));
    if (ownerHomes(env).includes(trialDir) || ownerHomes(env).includes((() => { try { return fs.realpathSync(trialDir); } catch { return trialDir; } })())) {
      throw usage("trial-dir-real-home", "Trials are never made in the real home; give a throwaway folder.");
    }
  }
  const maxCases = budget.max_cases ?? null;
  const now = probes.now ?? (() => new Date());
  const stamp = () => toMs(now());
  const startedAt = nowIso(now);
  const runId = newId("T", { now: stamp });
  const spawnChild = probes.spawnHost ?? defaultSpawnHost;
  // Every host child still running, so an interrupt can stop them before the process ends.
  const live = { trial: null, children: new Set() };
  const spawnHost = (host, args, options) => {
    const child = spawnChild(host, args, options);
    live.children.add(child);
    child.once?.("close", () => live.children.delete(child));
    child.once?.("error", () => { if (child.pid === undefined) live.children.delete(child); });
    return child;
  };
  const prepare = probes.prepareTrialHome ?? prepareTrialHome;
  const findExecutable = probes.findExecutable ?? ((name) => findOnPath(name, env));
  const readSecret = probes.readSecret ?? defaultReadSecret;
  const appendLedger = probes.appendLedger ?? defaultAppendLedger;
  const recordEnvReport = probes.recordEnvReport ?? defaultRecordEnvReport;

  const requested = [...new Set(arrayOf(hosts))];
  if (requested.length === 0 || requested.some((host) => !HOSTS.includes(host))) {
    throw new KitError("bad-hosts", `Hosts must be claude and/or codex, not ${JSON.stringify(hosts)}.`, { exit: EXIT.usage });
  }
  for (const plugin of arrayOf(plugins)) {
    if (!plugin || typeof plugin.id !== "string" || !PLUGIN_ID.test(plugin.id)) throw new KitError("bad-plugin", `Not a plugin id: ${JSON.stringify(plugin?.id)}`, { exit: EXIT.usage });
    if (typeof plugin.dir !== "string" || !fs.existsSync(path.join(plugin.dir, "skills"))) {
      throw new KitError("plugin-dir-missing", `${plugin.id}: no skills folder in ${plugin.dir}.`, { exit: EXIT.usage });
    }
  }
  if (arrayOf(plugins).length === 0) throw new KitError("no-plugins", "Name at least one plugin to load.", { exit: EXIT.usage });

  const loadedCorpus = Array.isArray(corpus?.cases) ? corpus : loadCorpus({ file: typeof corpus === "string" ? corpus : corpus?.file, env });
  if (loadedCorpus.problems?.length) {
    throw new KitError("corpus-invalid", `The corpus has ${loadedCorpus.problems.length} problem(s); run trigger-test validate-corpus.`, { exit: EXIT.failed, details: loadedCorpus.problems });
  }
  const ruleSet = rules ?? loadRules({ env }).rules;
  const trigger = machine?.trigger ?? {};
  const calibration = readCalibration(env);
  const lim = {
    ...DEFAULT_LIMITS,
    ...limits,
    per_case_usd: budget.per_case_usd ?? limits.per_case_usd ?? trigger.per_case_usd ?? DEFAULT_LIMITS.per_case_usd,
    claude_model: limits.claude_model ?? trigger.claude_model,
    codex_model: limits.codex_model ?? trigger.codex_model,
    claude_tools: claudeTools ?? limits.claude_tools ?? calibration?.claude_tools ?? DEFAULT_LIMITS.claude_tools,
    claude_builtin_skills: limits.claude_builtin_skills ?? trigger.claude_builtin_skills ?? [],
    claude_settings: claudeSettings,
  };
  const budgetUsd = budget.budget_usd ?? limits.budget_usd ?? trigger.budget_usd ?? DEFAULT_LIMITS.budget_usd;
  const caseCap = budget.codex_max_cases ?? limits.codex_max_cases ?? trigger.codex_max_cases ?? DEFAULT_LIMITS.codex_max_cases;
  const workers = concurrency ?? limits.concurrency ?? DEFAULT_LIMITS.concurrency;
  const authMode = codexAuth ?? trigger.codex_auth ?? (env.CODEX_API_KEY || trigger.codex_keychain_service ? "api-key" : "copy");
  const loadedIds = plugins.map((plugin) => plugin.id);
  const minConfirmed = onlyLoaded ? 0 : MIN_CONFIRMED_CASES;
  const tilde = (p) => tildeify(p, env.HOME);

  // The cases each host runs. max_cases runs only the first ones, but the arm still plans
  // every case it selected: a cut-short run is stopped early and can never meet the gate.
  const selections = {};
  for (const host of requested) {
    let all = loadedCorpus.cases.filter((testCase) => !testCase.hosts || testCase.hosts.includes(host));
    if (onlyLoaded) all = all.map((testCase) => scopeCaseToPlugins(testCase, loadedIds));
    const cut = Number.isInteger(maxCases) && maxCases >= 0 && maxCases < all.length;
    selections[host] = { planned: all.length, cases: cut ? all.slice(0, maxCases) : all, cut };
  }
  // A label naming a skill no loaded plugin has would never pass (expect) or never fire (forbid,
  // which quietly switches off a takeover check), so the run is refused before it starts.
  const toRun = [...new Map(requested.flatMap((host) => selections[host].cases).map((testCase) => [testCase.id, testCase])).values()];
  const deadLabels = checkLabels({ cases: toRun, plugins, rules: ruleSet });
  if (deadLabels.length) {
    const shown = deadLabels.slice(0, 3).map((problem) => `${problem.id} ${problem.message}`).join("; ");
    throw new KitError("corpus-unknown-skills",
      `${deadLabels.length} label${deadLabels.length === 1 ? "" : "s"} name a skill the loaded plugins do not have (${shown}${deadLabels.length > 3 ? "; …" : ""}); fix the corpus or rules.json, then run trigger-test validate-corpus.`,
      { exit: EXIT.failed, details: deadLabels });
  }

  const runDir = path.join(path.resolve(out ? expandHome(out, env) : runsDir(env)), runId);
  ensureNotRealHome(runDir, env);
  fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });
  const resultsFile = path.join(runDir, "results.jsonl");
  const summaryFile = path.join(runDir, "summary.json");

  const settings = {
    claude_tools: lim.claude_tools,
    max_turns: 1,
    codex_hook_trust_bypassed: false,
    owner_instructions: Boolean(ownerInstructions),
    jev: "off",
    codex_auth: authMode,
    ...(requested.includes("codex") ? { codex_sign_in: authMode === "copy" ? "not-checked" : "not-copied" } : {}),
    ...(requested.includes("claude") ? { claude_settings: claudeSettings ? { ...claudeSettings } : null } : {}),
  };
  const arms = {};
  const results = [];
  const summaryPlugins = [];
  const notices = [];
  const armTimes = {};
  let calibrationResult = null;

  const finish = async (exitCode) => {
    const summary = summarize({
      runId, results, gate, corpus: { ...loadedCorpus, file: tilde(loadedCorpus.file) }, plugins: summaryPlugins, settings, arms,
      startedAt, finishedAt: nowIso(now), minConfirmed, exitCode, reportOnly: Boolean(ownerInstructions),
    });
    writeJsonAtomic(summaryFile, summary);
    for (const host of Object.keys(arms)) {
      const entry = summary.hosts.find((item) => item.host === host);
      const arm = arms[host];
      const hostProblems = summary.gate_problems.filter((problem) => problem.startsWith(`${HOST_NAMES[host]}:`) || problem.startsWith("labels not confirmed"));
      // An arm the environment stopped is filed as an environment report, and its ledger line names the fingerprint (§9).
      const blocked = arm.skipped || arm.aborted;
      const envReports = [];
      if (blocked) {
        try {
          const stored = await recordEnvReport({
            report: {
              schema: "harness-kit/env-report@1",
              ...blockedArmReport(host, blocked),
              detail: clip(`The trigger test's ${HOST_NAMES[host]} arm did not run: ${redact(blocked)}.`, 500),
              severity: "blocking",
              host,
              reporter: { plugin: "harness-kit", check: "trigger-test" },
              blocks: ["trigger-test"],
            },
            env, now: stamp,
          });
          if (stored?.fingerprint) envReports.push(stored.fingerprint);
        } catch (error) { log(`environment report not filed: ${firstLine(redact(error.message))}`); }
      }
      const line = {
        schema: "harness-kit/ledger-line@1",
        id: newId("L", { now: stamp }),
        at: nowIso(now),
        project: "harness-kit",
        kind: "trigger",
        tier: null,
        check: ownerInstructions ? "trigger-test:owner-instructions" : onlyLoaded ? "trigger-test:public" : "trigger-test",
        model: host === "claude" ? (lim.claude_model ?? results.find((result) => result.host === host && result.model)?.model ?? null) : (lim.codex_model ?? null),
        host,
        runner: "local",
        base: null,
        head: null,
        outcome: arm.skipped || arm.aborted ? "environment-blocked" : entry?.stopped_early ? "aborted" : "completed",
        findings: [],
        minutes: round(Math.max(0, (armTimes[host]?.end ?? stamp()) - (armTimes[host]?.start ?? stamp())) / 60_000, 2),
        cost: typeof entry?.cost_usd === "number" ? { usd: entry.cost_usd, source: "reported" } : { usd: null, source: "unknown" },
        ci_minutes: null,
        trigger: { run_id: runId, cases: entry?.cases ?? 0, pass_rate: entry?.pass_rate ?? null, takeovers: entry?.takeover ?? 0, gate_met: !ownerInstructions && hostProblems.length === 0 },
        refs: { report: summaryFile },
        ...(envReports.length ? { env_reports: envReports } : {}),
        ...(arm.skipped || arm.aborted ? { note: clip(arm.skipped ?? arm.aborted, 280) } : {}),
      };
      try { await appendLedger({ line, env, now: stamp }); } catch (error) { log(`ledger line not written: ${firstLine(redact(error.message))}`); }
    }
    log(`trigger test ${runId}: ${summary.gate_met ? "gate met" : `gate not met (${summary.gate_problems.length} problem(s))`}`);
    return { summary, results, exit_code: summary.exit_code, notices, run_dir: runDir, calibration: calibrationResult };
  };

  // A requested host that is not installed stops the run before anything starts (exit 4).
  const executables = {};
  const absent = [];
  for (const host of requested) {
    executables[host] = findExecutable(host);
    if (!executables[host]) absent.push(host);
  }
  if (absent.length) {
    for (const host of requested) {
      arms[host] = { planned: selections[host].planned, skipped: absent.includes(host) ? `${HOST_NAMES[host]} was not found` : "another requested host was not found" };
    }
    return finish(EXIT.noHost);
  }

  // A trial folder an interrupted run left behind may hold a copy of the Codex sign-in: remove it first.
  if (trialDir) fs.mkdirSync(trialDir, { recursive: true, mode: 0o700 });
  const swept = sweepStaleTrials({ env, ...(trialDir ? { dir: trialDir } : {}) });
  if (swept.length) log(`removed ${swept.length} trial folder${swept.length === 1 ? "" : "s"} left by an interrupted run`);

  // SIGINT, SIGTERM or SIGHUP mid-run: stop the host children, remove the live trial folder (it may
  // hold the copied sign-in), then let the signal end the process as it would have.
  const signals = probes.signals ?? process;
  const reraise = probes.reraise ?? ((signal) => process.kill(process.pid, signal));
  let interruptedBy = null;
  const handlers = INTERRUPT_SIGNALS.map((signal) => [signal, () => onInterrupt(signal)]);
  const detachSignals = () => { for (const [signal, handler] of handlers) signals.removeListener(signal, handler); };
  const onInterrupt = (signal) => {
    if (interruptedBy) return;
    interruptedBy = signal;
    detachSignals();
    for (const child of live.children) { try { child.kill("SIGKILL"); } catch {} }
    try { live.trial?.cleanup(); } catch {}
    log(`interrupted by ${signal}: host runs stopped, trial folder removed`);
    reraise(signal);
  };
  for (const [signal, handler] of handlers) signals.on(signal, handler);

  try {
    for (const host of requested) {
      armTimes[host] = { start: stamp() };
      const { cases: selected, cut: cutByMaxCases } = selections[host];
      const arm = { planned: selections[host].planned, skipped: null, aborted: null, stop_reason: null };
      arms[host] = arm;
      if (interruptedBy) { arm.aborted = `the run was interrupted (${interruptedBy})`; armTimes[host].end = stamp(); continue; }
      if (host === "codex" && selected.length > caseCap) {
        // Said before the arm starts: it will run up to the cap, report its pass rate, and fail the gate.
        const notice = codexCaseCapNotice({ selected: selected.length, cap: caseCap });
        notices.push(notice);
        log(notice);
      }

      let auth;
      if (host === "claude") {
        const key = env.ANTHROPIC_API_KEY;
        if (!key) { arm.skipped = "no key: start the run with with-anthropic-key"; armTimes[host].end = stamp(); continue; }
        auth = { key };
      } else if (authMode === "none") {
        arm.skipped = "codex_auth is none"; armTimes[host].end = stamp(); continue;
      } else if (authMode === "api-key") {
        const key = env.CODEX_API_KEY || readSecret({ service: trigger.codex_keychain_service, env });
        if (!key) { arm.skipped = "no key: no CODEX_API_KEY and no Keychain item"; armTimes[host].end = stamp(); continue; }
        auth = { mode: "api-key", key };
      } else {
        const ownerHome = resolveHome(undefined, env);
        const codexHome = env.CODEX_HOME ? path.resolve(expandHome(env.CODEX_HOME, env)) : path.join(ownerHome, ".codex");
        auth = { mode: "copy", authFile: path.join(codexHome, "auth.json") };
        if (!fs.existsSync(auth.authFile)) { arm.skipped = "no Codex sign-in to copy"; armTimes[host].end = stamp(); continue; }
      }

      let trial;
      try {
        trial = await prepare({
          host, plugins, env, machine, hostCli: probes.hostCli, auth, executable: executables[host], ownerInstructions,
          root: probes.makeTrialRoot?.(host), ...(trialDir ? { trialDir } : {}),
          probes: { hostEnv: probes.hostEnv, hostVersion: probes.hostVersion, platform: probes.platform, sandboxExec: probes.sandboxExec },
        });
      } catch (error) {
        arm.aborted = clip(`trial home not ready: ${redact(error.message)}`, 280);
        armTimes[host].end = stamp();
        continue;
      }
      live.trial = trial;
      if (trial.instructions) {
        const { source, imported = [] } = trial.instructions;
        log(`${HOST_NAMES[host]}: owner instructions from ${tilde(source)}${imported.length ? ` with ${imported.length} imported file${imported.length === 1 ? "" : "s"} (${imported.map(tilde).join(", ")})` : ""}`);
      }

      try {
        if (host === "claude") {
          settings.claude_isolation = trial.isolation === "sandbox-exec" ? "sandbox-exec" : "fresh-home";
          if (lim.claude_settings) log(`${HOST_NAMES[host]}: every child runs with --settings ${JSON.stringify(lim.claude_settings)}`);
          const preflight = await claudePreflight({ trial, plugins, lim, spawnHost });
          if (!preflight.ok) {
            arm.aborted = clip(`pre-flight: ${preflight.problems.join("; ")}`, 280);
            continue;
          }
          // The trial must spend the key it was given, never another sign-in (Phase C confirms the field's values).
          if (preflight.api_key_source && preflight.api_key_source !== "ANTHROPIC_API_KEY") {
            log(`${HOST_NAMES[host]} reported its credential as ${preflight.api_key_source}, not ANTHROPIC_API_KEY`);
          }
          for (const plugin of plugins) summaryPlugins.push({ host, id: plugin.id, version: readManifestVersion(plugin.dir, "claude"), source: tilde(plugin.dir) });
          for (const extra of preflight.listed.filter((item) => !loadedIds.includes(item.name) && PLUGIN_ID.test(item.name))) {
            summaryPlugins.push({ host, id: extra.name, version: null, source: tilde(extra.path ?? "unknown") });
            log(`${HOST_NAMES[host]} also loaded ${extra.name}, which is not under test`);
          }
        } else {
          const missing = plugins.filter((plugin) => !trial.loaded.some((item) => item.id === plugin.id));
          if (missing.length) {
            arm.aborted = clip(`pre-flight: Codex did not install ${missing.map((plugin) => plugin.id).join(", ")} with skills`, 280);
            continue;
          }
          // The trial must load only the plugins under test: one synced to the owner's ChatGPT account would
          // see his private prompts and could reach his live connectors (C1-K1). Unknown is a refusal too.
          if (!Array.isArray(trial.codexPlugins)) {
            arm.aborted = "pre-flight: the plugins Codex would load in the trial were not listed (codex plugin list), so the Codex arm did not run";
            continue;
          }
          const extras = trial.codexPlugins.filter((item) => item.marketplace !== TRIAL_MARKETPLACE || !loadedIds.includes(item.name));
          if (extras.length) {
            const names = extras.map((item) => `${item.name}@${item.marketplace ?? "unknown"}`);
            arm.aborted = clip(`pre-flight: Codex would also load ${names.join(", ")}, which ${names.length === 1 ? "is" : "are"} not under test (plugins of the signed-in account reach the trial), so the Codex arm did not run`, 280);
            continue;
          }
          settings.codex_features_off = [...CODEX_DISABLED_FEATURES];
          settings.codex_hook_trust_bypassed = true;
          for (const item of trial.loaded) summaryPlugins.push({ host, id: item.id, version: item.version ?? null, source: tilde(item.origin ?? item.source) });
        }

        const ran = await runCases({
          host, trial, cases: selected, lim, budgetUsd, caseCap, concurrency: workers, runId, rules: ruleSet, probes: { spawnHost, now: stamp },
          onResult: (result) => { results.push(result); appendJsonl(resultsFile, result); },
          interrupted: () => interruptedBy !== null,
        });
        arm.stop_reason = ran.stop_reason ?? (cutByMaxCases ? "max-cases" : null);
        if (arm.stop_reason) log(`${HOST_NAMES[host]}: stopped early (${arm.stop_reason}) after ${ran.results.length} of ${arm.planned} cases`);

        if (host === "claude" && calibrate) {
          calibrationResult = await calibrateClaude({ trial, cases: selected, results: ran.results, lim, budgetUsd, spent: ran.spent, runId, rules: ruleSet, spawnHost, stamp, env, runDir });
        }
      } finally {
        const cleaned = trial.cleanup();
        live.trial = null;
        // The sign-in check is in the summary either way, so "unchanged" is never mistaken for "not checked".
        if (host === "codex" && trial.auth?.copied_sha256) settings.codex_sign_in = cleaned?.auth_refreshed ? "changed" : "unchanged";
        if (cleaned?.auth_refreshed) {
          notices.push(CODEX_SIGN_IN_NOTICE);
          log(CODEX_SIGN_IN_NOTICE);
        }
        armTimes[host].end = stamp();
      }
    }
  } finally {
    detachSignals();
  }
  return finish(undefined);
}

/**
 * Calibration (DESIGN.md §8.2): up to 10 cases that ran without error are run
 * again with the default tool set and --permission-prompts none. If routing
 * agrees on fewer than 9 of 10, later runs use the default tool set
 * (calibration.json); the scored arm of this run is unchanged. Not scored.
 */
async function calibrateClaude({ trial, cases, results, lim, budgetUsd, spent, runId, rules, spawnHost, stamp, env, runDir }) {
  const byId = new Map(cases.map((testCase) => [testCase.id, testCase]));
  const picked = results.filter((result) => result.outcome !== "error" && byId.has(result.case_id)).slice(0, 10);
  const calibrationLim = { ...lim, claude_tools: "default" };
  const ran = await runCases({
    host: "claude", trial, cases: picked.map((result) => byId.get(result.case_id)), lim: calibrationLim, budgetUsd, caseCap: Infinity,
    concurrency: 1, runId, rules, probes: { spawnHost, now: stamp }, spent,
  });
  const rows = ran.results.map((result) => {
    const first = picked.find((item) => item.case_id === result.case_id);
    return { case_id: result.case_id, skill_tools: routingLabel(first.routed), default_tools: routingLabel(result.routed), agree: routingLabel(first.routed) === routingLabel(result.routed) };
  });
  const agreed = rows.filter((row) => row.agree).length;
  const enough = rows.length >= 10;
  const choice = enough && agreed < 9 ? "default" : "Skill";
  const record = { schema: "harness-kit/trigger-calibration@1", at: nowIso(() => new Date(stamp())), run_id: runId, of: rows.length, agreed, claude_tools: choice, complete: enough, rows };
  writeJsonAtomic(path.join(runDir, "calibration.json"), record);
  if (enough) writeJsonAtomic(calibrationPath(env), { schema: record.schema, at: record.at, run_id: runId, of: rows.length, agreed, claude_tools: choice });
  return record;
}
