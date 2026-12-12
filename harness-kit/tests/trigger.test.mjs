/**
 * lib/trigger.mjs (DESIGN.md §3.13, §8; planted-fault tests T1–T11 in §13).
 *
 * Fakes only: temporary homes, fake host children (tests/helpers/fake-stream.mjs),
 * a fake `codex plugin` CLI that copies into the trial's own cache, and invented
 * prompts. No host CLI, network, Keychain or real home is touched; every
 * environment comes from makeTempHome (HARNESS_KIT_TEST=1).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import * as trigger from "../lib/trigger.mjs";
import {
  CODEX_SIGN_IN_NOTICE, DEFAULT_GATE, DEFAULT_LIMITS, DEFAULT_RULES, MIN_CONFIRMED_CASES, PREFLIGHT_KEY, TRIAL_MARKETPLACE,
  claudeArgs, codexArgs, corpusPath, loadCorpus, loadRules, parseClaudeStream, parseCodexStream, prepareTrialHome,
  promptArgument, rulesPath, runOneCase, runTriggerTest, runsDir, scopeCaseToPlugins, scoreCase, skillFromPath, summarize,
  validateCorpus,
} from "../lib/trigger.mjs";
import { assertValid } from "../lib/schema.mjs";
import { KitError, readJsonl } from "../lib/util.mjs";
import { cleanup, diffTrees, makeTempDir, makeTempHome, snapshotTree } from "./helpers/tmp.mjs";
import {
  FakeChild, claude, claudeCaseEvents, claudePreflightEvents, codex, codexCaseEvents, fakeSpawnHost, stopFakeChildren, toLines,
} from "./helpers/fake-stream.mjs";

after(cleanup);
after(stopFakeChildren);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KIT = path.dirname(HERE);
const FIXTURES = path.join(HERE, "fixtures", "trigger");
const fixtureLines = (name) => fs.readFileSync(path.join(FIXTURES, name), "utf8").split("\n").filter(Boolean);

/* ------------------------------------------------------------------ */
/* World builders                                                       */
/* ------------------------------------------------------------------ */

const PLUGINS = {
  "super-outer": { version: "7.0.0", skills: ["super-outer", "draw-system-diagram", "test-with-a-user-cabinet"] },
  shva: { version: "0.62.0", skills: ["make-worksheet", "think-through-a-decision", "meditate"] },
  "super-writer": { version: "0.5.0", skills: ["super-writer"] },
  "super-design": { version: "0.4.0", skills: ["super-design", "build-dashboard", "design-product-screens", "restyle-product-screens"] },
};

function makePlugin(root, id, { version = PLUGINS[id]?.version ?? "1.0.0", skills = PLUGINS[id]?.skills ?? ["one"] } = {}) {
  const dir = path.join(root, id);
  for (const manifestDir of [".claude-plugin", ".codex-plugin"]) {
    fs.mkdirSync(path.join(dir, manifestDir), { recursive: true });
    fs.writeFileSync(path.join(dir, manifestDir, "plugin.json"), JSON.stringify({ name: id, version }));
  }
  for (const skill of skills) {
    fs.mkdirSync(path.join(dir, "skills", skill), { recursive: true });
    fs.writeFileSync(path.join(dir, "skills", skill, "SKILL.md"), `---\nname: ${skill}\ndescription: invented\n---\n`);
  }
  return { id, dir };
}

function makePlugins(ids = Object.keys(PLUGINS)) {
  const root = makeTempDir("harness-kit-plugins-");
  return ids.map((id) => makePlugin(root, id));
}

let caseCounter = 0;
function makeCase({ id, expect = null, forbid = [], kind, tags, hosts, confirmed = true, prompt, alternatives } = {}) {
  caseCounter += 1;
  const caseId = id ?? `tc-t${String(caseCounter).padStart(4, "0")}`;
  const value = {
    schema: "harness-kit/trigger-case@1",
    id: caseId,
    prompt: prompt ?? `Invented request number ${caseCounter} for ${caseId}, written only for the kit's tests.`,
    kind: kind ?? (expect ? "invented" : "control-none"),
    expect: expect ? { plugin: expect[0], skill: expect[1] ?? null, ...(alternatives ? { alternatives } : {}) } : null,
    forbid,
    labels_confirmed: confirmed,
  };
  if (tags) value.tags = tags;
  if (hosts) value.hosts = hosts;
  return assertValid("trigger-case", value);
}

function writeCorpus(cases) {
  const file = path.join(makeTempDir("harness-kit-corpus-"), "corpus.jsonl");
  fs.writeFileSync(file, `${cases.map((value) => JSON.stringify(value)).join("\n")}\n`);
  return file;
}

const skillsOf = (plugins) => plugins.flatMap((plugin) => PLUGINS[plugin.id].skills.map((skill) => `${plugin.id}:${skill}`));

/**
 * A fake `codex plugin` CLI: `marketplace add <dir>` remembers the folder;
 * `plugin add <id>@<market>` copies <dir>/plugins/<id> into
 * <CODEX_HOME>/plugins/cache/<market>/<id>/<version>/, as Codex does.
 * `plugin list --json` answers in Codex 0.169.0's shape: what was added, plus
 * `accountPlugins` ([{ name, marketplace }]), which stand for plugins the
 * signed-in ChatGPT account brings (listed only while remote_plugin is on,
 * unless `ignoresDisable`). `listOutput` replaces the answer outright.
 */
function fakeCodexCli({ skipInstall = [], accountPlugins = [], ignoresDisable = false, listOutput } = {}) {
  const calls = [];
  const added = [];
  let marketplaceDir = null;
  const hostCli = ({ host, executable, args, env, cwd }) => {
    calls.push({ host, executable, args: [...args], env: { ...env }, cwd });
    if (args[0] === "plugin" && args[1] === "marketplace" && args[2] === "add") {
      marketplaceDir = args[3];
      return { status: 0, stdout: "{}", stderr: "", error: null };
    }
    if (args[0] === "plugin" && args[1] === "add") {
      const [id, market] = args[2].split("@");
      if (skipInstall.includes(id)) return { status: 0, stdout: "{}", stderr: "", error: null };
      const source = path.join(marketplaceDir, "plugins", id);
      const version = JSON.parse(fs.readFileSync(path.join(source, ".codex-plugin", "plugin.json"), "utf8")).version;
      fs.cpSync(source, path.join(env.CODEX_HOME, "plugins", "cache", market, id, version), { recursive: true });
      added.push({ name: id, marketplace: market, version });
      return { status: 0, stdout: "{}", stderr: "", error: null };
    }
    if (args[0] === "plugin" && args[1] === "list" && args.includes("--json")) {
      if (listOutput !== undefined) return { status: 0, stdout: listOutput, stderr: "", error: null };
      const remoteOff = args.some((arg, i) => arg === "--disable" && args[i + 1] === "remote_plugin");
      const fromAccount = remoteOff && !ignoresDisable ? [] : accountPlugins;
      const installed = [...added, ...fromAccount].map(({ name, marketplace, version = "1.0.0" }) => ({
        pluginId: `${name}@${marketplace}`, name, marketplaceName: marketplace, version, installed: true, enabled: true,
      }));
      return { status: 0, stdout: JSON.stringify({ installed, available: [] }), stderr: "", error: null };
    }
    return { status: 2, stdout: "", stderr: "unknown fake command", error: null };
  };
  return { hostCli, calls };
}

const cacheSkillFile = (env, plugin, skill) => path.join(env.CODEX_HOME, "plugins", "cache", TRIAL_MARKETPLACE, plugin, PLUGINS[plugin]?.version ?? "1.0.0", "skills", skill, "SKILL.md");

/**
 * A host script: routes each case as `plan(case)` says:
 *   { route: "<plugin>:<skill>" | null, error: true, cost }
 * Claude pre-flight lists `preflightPlugins` (default: every plugin under test),
 * a few of Claude Code's own bare skills (as 2.1.345 does), and
 * `preflightExtraSkills` (bare names standing for skills outside the trial).
 */
function hostScript({ plugins, byPrompt, plan, preflightPlugins, preflightExtraSkills = [], codexChild }) {
  const listed = (preflightPlugins ?? plugins.map((plugin) => plugin.id)).map((id) => ({ name: id, path: `/tmp/fake/${id}` }));
  const skills = [...skillsOf(plugins.filter((plugin) => listed.some((item) => item.name === plugin.id))), "update-config", "code-review", "simplify", "compact", "plugin-authoring", ...preflightExtraSkills];
  return ({ host, args, env, prompt }) => {
    if (host === "claude" && env.ANTHROPIC_API_KEY === PREFLIGHT_KEY) return { lines: claudePreflightEvents({ plugins: listed, skills }) };
    const testCase = byPrompt.get(prompt);
    if (!testCase) throw new Error(`fake host: unknown prompt ${prompt}`);
    const step = plan(testCase, { host, args, env }) ?? {};
    if (host === "claude") {
      if (step.error) return { lines: [claude.init({ plugins: listed, skills }), claude.result({ isError: true, cost: 0, apiErrorStatus: 401 })], exitCode: 1 };
      return { lines: claudeCaseEvents({ plugins: listed, skills, routeTo: step.route ?? null, cost: step.cost ?? 0.05 }) };
    }
    if (codexChild) return codexChild({ testCase, step, env, args });
    if (step.error) return { lines: [codex.threadStarted(), codex.turnStarted(), codex.error("unexpected status 401 Unauthorized")], exitCode: 1 };
    const [plugin, skill] = step.route ? step.route.split(":") : [null, null];
    return { lines: codexCaseEvents({ skillFile: step.route ? cacheSkillFile(env, plugin, skill) : null }) };
  };
}

/** One full world: an owner home (temp), plugins, a corpus file, fake hosts, a runs folder. */
function makeWorld({ cases, plugins = makePlugins(), plan = (testCase) => ({ route: testCase.expect ? `${testCase.expect.plugin}:${testCase.expect.skill ?? "x"}` : null }), extraEnv = {}, hostVars = false, preflightPlugins, preflightExtraSkills, codexChild, skipInstall, accountPlugins, findExecutable } = {}) {
  // Its own TMPDIR: trial folders are made, and stale ones swept, there and not in the system temp folder.
  const owner = makeTempHome({ hostVars, extraEnv: { ANTHROPIC_API_KEY: "sk-ant-test-claude-arm-key-0000000000", TMPDIR: makeTempDir("harness-kit-tmpdir-"), ...extraEnv } });
  fs.mkdirSync(path.join(owner.codexHome), { recursive: true });
  fs.writeFileSync(path.join(owner.codexHome, "auth.json"), JSON.stringify({ tokens: { refresh_token: "invented-refresh-token" } }));
  fs.writeFileSync(path.join(owner.claudeProfile, "settings.json"), JSON.stringify({ enabledPlugins: {} }));
  fs.mkdirSync(path.join(owner.agentsSkills, "old-copy"), { recursive: true });
  fs.writeFileSync(path.join(owner.agentsSkills, "old-copy", "SKILL.md"), "---\nname: old-copy\n---\n");
  const byPrompt = new Map(cases.map((testCase) => [testCase.prompt, testCase]));
  const fake = fakeSpawnHost(hostScript({ plugins, byPrompt, plan, preflightPlugins, preflightExtraSkills, codexChild }));
  const cli = fakeCodexCli({ skipInstall, accountPlugins });
  const out = makeTempDir("harness-kit-runs-");
  const corpusFile = writeCorpus(cases);
  const probes = {
    spawnHost: fake.spawnHost,
    hostCli: cli.hostCli,
    findExecutable: findExecutable ?? ((host) => `/fake/bin/${host}`),
    hostVersion: ({ host }) => (host === "claude" ? "2.1.345" : "0.169.0"),
  };
  return { owner, plugins, fake, cli, out, corpusFile, probes, byPrompt };
}

/** Snapshot changes outside <home>/.local, where the temp home keeps the kit's own data folder. */
const outsideKitData = (change) => !/^(added|removed|changed) \.local(\/|$)/.test(change);

const caseCalls = (fake) => fake.calls.filter((call) => call.env.ANTHROPIC_API_KEY !== PREFLIGHT_KEY);

/* ------------------------------------------------------------------ */
/* Contract                                                             */
/* ------------------------------------------------------------------ */

test("DESIGN.md §3.13: every listed export exists with the stated defaults", () => {
  for (const name of ["DEFAULT_GATE", "DEFAULT_RULES", "corpusPath", "rulesPath", "runsDir", "loadCorpus", "prepareTrialHome", "claudeArgs", "codexArgs",
    "parseClaudeStream", "parseCodexStream", "skillFromPath", "scoreCase", "summarize", "runOneCase", "runTriggerTest"]) {
    assert.ok(name in trigger, `missing export ${name}`);
  }
  assert.deepEqual({ ...DEFAULT_GATE }, { min_pass_rate: 0.9, max_takeovers: 0, max_error_rate: 0.05, min_errors_allowed: 2 });
  assert.ok(Object.isFrozen(DEFAULT_GATE) && Object.isFrozen(DEFAULT_RULES) && Object.isFrozen(DEFAULT_RULES[0].forbid));
  assert.equal(MIN_CONFIRMED_CASES, 40);
  assert.equal(DEFAULT_LIMITS.per_case_usd, 0.25);
  assert.equal(DEFAULT_LIMITS.budget_usd, 8);
  assert.equal(DEFAULT_LIMITS.codex_max_cases, 150);
  assert.equal(DEFAULT_LIMITS.timeout_ms, 120_000);
  assert.equal(DEFAULT_LIMITS.kill_grace_ms, 2_000);
  assert.equal(DEFAULT_LIMITS.concurrency, 3);
});

test("corpus, rules and runs live under <data>/harness-kit/trigger", () => {
  const env = { HOME: "/tmp/h", HARNESS_KIT_DATA_HOME: "/tmp/data" };
  assert.equal(corpusPath(env), "/tmp/data/harness-kit/trigger/corpus.jsonl");
  assert.equal(rulesPath(env), "/tmp/data/harness-kit/trigger/rules.json");
  assert.equal(runsDir(env), "/tmp/data/harness-kit/trigger/runs");
  assert.equal(corpusPath({ HOME: "/tmp/h" }), "/tmp/h/.local/share/harness-kit/trigger/corpus.jsonl");
});

test("claudeArgs: the §8.2 command line, prompt right after -p, one --plugin-dir per plugin", () => {
  const args = claudeArgs({ prompt: "Invented prompt text", pluginDirs: ["/p/a", "/p/b"], model: "claude-test-model", perCaseUsd: 0.25 });
  assert.deepEqual(args, [
    "-p", "Invented prompt text", "--output-format", "stream-json", "--verbose", "--max-turns", "1", "--max-budget-usd", "0.25",
    "--tools", "Skill", "--strict-mcp-config", "--no-session-persistence", "--model", "claude-test-model", "--plugin-dir", "/p/a", "--plugin-dir", "/p/b",
  ]);
  const calibration = claudeArgs({ prompt: "Invented", tools: "default" });
  assert.deepEqual(calibration.slice(calibration.indexOf("--tools"), calibration.indexOf("--tools") + 4), ["--tools", "default", "--permission-prompts", "none"]);
  assert.ok(!claudeArgs({ prompt: "Invented prompt" }).includes("--model"));
});

test("codexArgs: the §8.3 command line with the prompt last", () => {
  assert.deepEqual(codexArgs({ prompt: "Invented prompt text", model: "gpt-test", cwd: "/t/cwd" }), [
    "exec", "--json", "--skip-git-repo-check", "--ephemeral", "-s", "read-only", "--dangerously-bypass-hook-trust", "--disable", "apps", "--disable", "remote_plugin",
    "-m", "gpt-test", "-C", "/t/cwd", "Invented prompt text",
  ]);
  assert.ok(!codexArgs({ prompt: "Invented prompt", cwd: "/t" }).includes("-m"));
});

test("a prompt that starts with - or is one bare word is passed with one leading space", () => {
  assert.equal(promptArgument("--help me write this"), " --help me write this");
  assert.equal(promptArgument("review"), " review");
  assert.equal(promptArgument("update"), " update");
  assert.equal(promptArgument("Review this invented PR please"), "Review this invented PR please");
  assert.equal(codexArgs({ prompt: "review", cwd: "/t" }).at(-1), " review");
  assert.equal(claudeArgs({ prompt: "-x invented" })[1], " -x invented");
});

/* ------------------------------------------------------------------ */
/* T1–T3: parsing                                                       */
/* ------------------------------------------------------------------ */

test("T1: a Claude Code Skill call super-writer:super-writer routes to that plugin and skill; first_tool is Skill", () => {
  const parsed = parseClaudeStream(fixtureLines("claude-skill-call.jsonl"));
  assert.deepEqual(parsed.routed, { plugin: "super-writer", skill: "super-writer", raw: "super-writer:super-writer" });
  assert.equal(parsed.first_tool, "Skill");
  assert.equal(parsed.cost_usd, 0.0612);
  assert.equal(parsed.num_turns, 2);
  assert.equal(parsed.error, null);
  assert.equal(parsed.stop, "max-turns");
  assert.equal(parsed.init.version, "2.1.345");
  assert.equal(parsed.init.model, "claude-test-model");
  assert.equal(parsed.init.api_key_source, "ANTHROPIC_API_KEY");
  assert.deepEqual(parsed.init.plugins.map((plugin) => plugin.name), ["super-writer", "shva", "super-outer", "super-design"]);
  assert.ok(parsed.init.skills.includes("shva:make-worksheet"));
  const testCase = makeCase({ expect: ["super-writer", "super-writer"] });
  assert.equal(scoreCase({ testCase, routed: parsed.routed }).outcome, "pass");
});

test("Claude Code parsing: a subagent's Skill call is ignored, a bare skill has no plugin, the first tool is kept even when it is not Skill", () => {
  const nested = parseClaudeStream(toLines([claude.init(), claude.skillCall("shva:meditate", { parent: "toolu_parent" }), claude.result()]));
  assert.equal(nested.routed, null);
  const bare = parseClaudeStream(toLines([claude.init(), claude.skillCall("commit"), claude.result({ subtype: "error_max_turns", isError: true })]));
  assert.deepEqual(bare.routed, { plugin: null, skill: "commit", raw: "commit" });
  const odd = parseClaudeStream(toLines([claude.init(), claude.skillCall("Not A Plugin:x"), claude.result()]));
  assert.equal(odd.routed.plugin, null);
  const later = parseClaudeStream(toLines([claude.init(), claude.toolCall("ToolSearch", { query: "x" }), claude.skillCall("shva:meditate"), claude.result()]));
  assert.equal(later.first_tool, "ToolSearch");
  assert.equal(later.routed.skill, "meditate");
  assert.equal(parseClaudeStream("not json\n\n{broken").events, 0);
});

test("Claude Code parsing: 401, a missing result and the case budget are errors; the turn limit and a plain answer are not", () => {
  assert.equal(parseClaudeStream(toLines(claudePreflightEvents())).error, "authentication failed (API error 401)");
  assert.equal(parseClaudeStream(toLines([claude.init()])).error, "the stream ended without a result");
  assert.equal(parseClaudeStream([]).error, "no output from Claude Code");
  const budget = parseClaudeStream(toLines([claude.init(), claude.result({ subtype: "error_max_budget_usd", isError: true, cost: 0.25 })]));
  assert.equal(budget.stop, "budget");
  assert.match(budget.error, /budget/);
  assert.equal(parseClaudeStream(toLines([claude.init(), claude.result({ subtype: "error_max_turns", isError: true })])).error, null);
  const answered = parseClaudeStream(fixtureLines("claude-no-tool.jsonl"));
  assert.equal(answered.error, null);
  assert.equal(answered.stop, "turn-ended");
});

test("T2: a Claude Code stream with no tool call routes nowhere, and a control-none case passes", () => {
  const parsed = parseClaudeStream(fixtureLines("claude-no-tool.jsonl"));
  assert.equal(parsed.routed, null);
  assert.equal(parsed.first_tool, null);
  const control = makeCase({ kind: "control-none" });
  assert.deepEqual(scoreCase({ testCase: control, routed: parsed.routed }), { outcome: "pass", reason: "no skill loaded, as expected" });
  assert.equal(scoreCase({ testCase: makeCase({ expect: ["shva", "meditate"] }), routed: null }).outcome, "miss");
});

test("T3: Codex routes from the tool item that reads a SKILL.md, never from reasoning or a message that mentions one", () => {
  const parsed = parseCodexStream(fixtureLines("codex-reasoning-then-read.jsonl"), { codexHome: "/tmp/harness-kit-trial-x/home/.codex", home: "/tmp/harness-kit-trial-x/home" });
  assert.equal(parsed.routed.plugin, "super-writer");
  assert.equal(parsed.routed.skill, "super-writer");
  assert.equal(parsed.routed.raw, "~/.codex/plugins/cache/harness-kit-trial/super-writer/0.4.0/skills/super-writer/SKILL.md");
  assert.equal(parsed.first_tool, "command_execution");
  assert.equal(parsed.items_seen, 1);
  assert.deepEqual(parsed.usage, { input_tokens: 21000, cached_input_tokens: 18000, output_tokens: 310 });
  assert.equal(parsed.turn_completed, true);
  assert.equal(parsed.answered, true);
  assert.equal(parsed.error, null);
  const onlyReasoning = parseCodexStream(fixtureLines("codex-reasoning-then-read.jsonl").slice(0, 4), { codexHome: "/tmp/harness-kit-trial-x/home/.codex", home: "/tmp/harness-kit-trial-x/home" });
  assert.equal(onlyReasoning.routed, null);
});

test("Codex parsing: error events and error items are errors; a quoted path with spaces is found; unknown item types are searched", () => {
  const failed = parseCodexStream(toLines([codex.threadStarted(), codex.error("unexpected status 401 Unauthorized: key sk-abcdefghijklmnopqrstuv")]));
  assert.match(failed.error, /401/);
  assert.doesNotMatch(failed.error, /sk-abcdefghijklmnop/);
  assert.match(parseCodexStream(toLines([codex.errorItem("stream disconnected")])).error, /disconnected/);
  const spaced = parseCodexStream(toLines([codex.command(`cat '/Volumes/Some Disk/home/.codex/plugins/cache/m/shva/1.0.0/skills/meditate/SKILL.md'`)]), { home: "/Volumes/Some Disk/home" });
  assert.deepEqual([spaced.routed.plugin, spaced.routed.skill], ["shva", "meditate"]);
  const future = parseCodexStream(toLines([{ type: "item.completed", item: { id: "i9", type: "skill_load", path: "/h/.codex/plugins/cache/m/super-design/0.4.0/skills/build-dashboard/SKILL.md" } }]));
  assert.deepEqual([future.routed.plugin, future.routed.skill, future.first_tool], ["super-design", "build-dashboard", "skill_load"]);
});

test("skillFromPath: plugin caches, plugin roots, ~/.agents/skills and $CODEX_HOME/skills; anything else is null", () => {
  const opts = { codexHome: "/t/home/.codex", home: "/t/home", roots: [{ id: "shva", dir: "/t/marketplace/plugins/shva" }] };
  assert.deepEqual(skillFromPath("/t/home/.codex/plugins/cache/harness-kit-trial/super-outer/7.0.0/skills/super-outer/SKILL.md", opts), { plugin: "super-outer", skill: "super-outer", marketplace: "harness-kit-trial" });
  assert.deepEqual(skillFromPath("~/.codex/plugins/cache/m/shva/0.61.0/skills/meditate/SKILL.md", opts), { plugin: "shva", skill: "meditate", marketplace: "m" });
  assert.deepEqual(skillFromPath("/t/marketplace/plugins/shva/skills/make-worksheet/SKILL.md", opts), { plugin: "shva", skill: "make-worksheet" });
  assert.deepEqual(skillFromPath("/t/home/.agents/skills/old-copy/SKILL.md", opts), { plugin: null, skill: "old-copy" });
  assert.deepEqual(skillFromPath("~/.agents/skills/old-copy/SKILL.md", opts), { plugin: null, skill: "old-copy" });
  assert.deepEqual(skillFromPath("/t/home/.codex/skills/.system/skill-creator/SKILL.md", opts), { plugin: null, skill: "skill-creator" });
  assert.deepEqual(skillFromPath("/t/home/.codex/skills/local-one/SKILL.md", opts), { plugin: null, skill: "local-one" });
  assert.equal(skillFromPath("SKILL.md", opts), null);
  assert.equal(skillFromPath("skills/x/SKILL.md", opts), null);
  assert.equal(skillFromPath("/elsewhere/skills/x/SKILL.md", opts), null);
  assert.equal(skillFromPath("/t/home/.agents/skills/a/b/SKILL.md", opts), null);
  assert.equal(skillFromPath("/t/home/.codex/plugins/cache/m/shva/1.0.0/skills/x/README.md", opts), null);
});

/* ------------------------------------------------------------------ */
/* Scoring and rules                                                    */
/* ------------------------------------------------------------------ */

const R = (plugin, skill) => ({ plugin, skill, raw: plugin ? `${plugin}:${skill}` : skill });

test("scoreCase: pass, accepted alternative, any skill of a plugin, miss, wrong, a case's own forbid, error", () => {
  const exact = makeCase({ expect: ["super-design", "build-dashboard"], forbid: [{ plugin: "super-outer" }] });
  assert.equal(scoreCase({ testCase: exact, routed: R("super-design", "build-dashboard") }).outcome, "pass");
  assert.equal(scoreCase({ testCase: exact, routed: R("super-design", "super-design") }).outcome, "wrong");
  assert.equal(scoreCase({ testCase: exact, routed: null }).outcome, "miss");
  assert.equal(scoreCase({ testCase: exact, routed: R("super-outer", "super-outer") }).outcome, "takeover");
  assert.equal(scoreCase({ testCase: exact, routed: R(null, "build-dashboard") }).outcome, "wrong");
  const anySkill = makeCase({ expect: ["super-design", null] });
  assert.equal(scoreCase({ testCase: anySkill, routed: R("super-design", "build-dashboard") }).outcome, "pass");
  const withAlternative = makeCase({ expect: ["shva", "make-worksheet"], alternatives: [{ plugin: "super-writer", skill: null }] });
  assert.match(scoreCase({ testCase: withAlternative, routed: R("super-writer", "super-writer") }).reason, /accepted alternative/);
  assert.equal(scoreCase({ testCase: exact, routed: null, error: "authentication failed" }).outcome, "error");
  assert.equal(scoreCase({ testCase: exact, routed: R("super-design", "build-dashboard"), error: "late error" }).outcome, "pass");
  const control = makeCase({ forbid: [{ plugin: "shva" }] });
  assert.equal(scoreCase({ testCase: control, routed: R("super-writer", "super-writer") }).outcome, "wrong");
  assert.equal(scoreCase({ testCase: control, routed: R("shva", "meditate") }).outcome, "takeover");
});

test("scoreCase: a takeover outranks a pass when the case accepts any skill of a plugin but one", () => {
  const nearMiss = makeCase({ expect: ["super-design", null], forbid: [{ plugin: "super-design", skill: "design-product-screens" }], kind: "near-miss", tags: ["persuade-page"] });
  assert.equal(scoreCase({ testCase: nearMiss, routed: R("super-design", "design-product-screens") }).outcome, "takeover");
  assert.equal(scoreCase({ testCase: nearMiss, routed: R("super-design", "super-design") }).outcome, "pass");
});

test("default rules: software never to shva or super-writer; a persuade page may go to design-product-screens or restyle-product-screens (super-design 0.4 runs them)", () => {
  const software = makeCase({ expect: ["super-outer", "super-outer"] });
  assert.match(scoreCase({ testCase: software, routed: R("shva", "make-worksheet") }).reason, /rule software-not-to-shva-or-super-writer/);
  assert.equal(scoreCase({ testCase: software, routed: R("super-writer", "super-writer") }).outcome, "takeover");
  assert.equal(scoreCase({ testCase: software, routed: R("super-design", "build-dashboard") }).outcome, "wrong");
  assert.deepEqual(DEFAULT_RULES.map((rule) => rule.id), ["software-not-to-shva-or-super-writer"]);
  // C1-K3: the persuade path runs through the two product-screen skills, so routing a persuade page there is never a takeover.
  const page = makeCase({ expect: ["super-design", "super-design"], tags: ["persuade-page"] });
  assert.equal(scoreCase({ testCase: page, routed: R("super-design", "restyle-product-screens") }).outcome, "wrong");
  assert.equal(scoreCase({ testCase: page, routed: R("super-design", "design-product-screens") }).outcome, "wrong");
  const expectsScreens = makeCase({ expect: ["super-design", "design-product-screens"], alternatives: [{ plugin: "super-design", skill: "restyle-product-screens" }], tags: ["persuade-page"] });
  assert.equal(scoreCase({ testCase: expectsScreens, routed: R("super-design", "design-product-screens") }).outcome, "pass");
  assert.equal(scoreCase({ testCase: expectsScreens, routed: R("super-design", "restyle-product-screens") }).outcome, "pass");
  assert.equal(scoreCase({ testCase: software, routed: R("shva", "make-worksheet"), rules: [] }).outcome, "wrong");
});

test("loadRules: no file gives the defaults; a file replaces by id and adds; replace_defaults drops them; invalid or missing is refused", () => {
  const home = makeTempHome();
  assert.equal(loadRules({ env: home.env }).source, "default");
  const loaded = loadRules({ file: path.join(FIXTURES, "rules-override.json"), env: home.env });
  assert.deepEqual(loaded.rules.map((rule) => rule.id), ["software-not-to-shva-or-super-writer", "no-retired-plugin"]);
  const software = makeCase({ expect: ["super-outer", "super-outer"] });
  assert.equal(scoreCase({ testCase: software, routed: R("super-writer", "super-writer"), rules: loaded.rules }).outcome, "wrong");
  assert.equal(scoreCase({ testCase: software, routed: R("retired-example", "x"), rules: loaded.rules }).outcome, "takeover");
  fs.mkdirSync(path.dirname(rulesPath(home.env)), { recursive: true });
  fs.writeFileSync(rulesPath(home.env), JSON.stringify({ replace_defaults: true, rules: [{ id: "only-one", forbid: [{ plugin: "shva" }] }] }));
  assert.deepEqual(loadRules({ env: home.env }).rules.map((rule) => rule.id), ["only-one"]);
  fs.writeFileSync(rulesPath(home.env), JSON.stringify({ rules: [{ id: "Bad Id", when: { colour: "red" }, forbid: [] }] }));
  assert.throws(() => loadRules({ env: home.env }), (error) => error instanceof KitError && error.code === "rules-invalid" && error.details.length >= 3);
  fs.writeFileSync(rulesPath(home.env), "{ not json");
  assert.throws(() => loadRules({ env: home.env }), { code: "rules-invalid" });
  assert.throws(() => loadRules({ file: path.join(home.home, "nope.json"), env: home.env }), { code: "rules-missing" });
});

/* ------------------------------------------------------------------ */
/* Corpus                                                               */
/* ------------------------------------------------------------------ */

test("loadCorpus: planted bad lines are reported by line and code, never quoting a prompt; valid lines load", () => {
  const home = makeTempHome();
  const corpus = loadCorpus({ file: path.join(FIXTURES, "corpus-planted-problems.jsonl"), env: home.env });
  assert.deepEqual(corpus.cases.map((testCase) => testCase.id), ["tc-good-01", "tc-good-02"]);
  assert.deepEqual(corpus.problems.map(({ line, code }) => [line, code]), [
    [3, "bad-json"], [4, "schema-invalid"], [5, "duplicate-id"], [6, "forbids-own-expectation"], [7, "control-none-expects-skill"], [8, "schema-invalid"],
  ]);
  for (const problem of corpus.problems) assert.doesNotMatch(problem.message, /invented pull request/);
  assert.match(corpus.sha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(corpus.counts, { total: 2, byKind: { invented: 1, "control-none": 1 }, byPlugin: { "super-outer": 1, none: 1 }, unconfirmed: 1, confirmed: 1, converted: 0 });
  const checked = validateCorpus({ file: path.join(FIXTURES, "corpus-planted-problems.jsonl"), env: home.env });
  assert.equal(checked.ok, false);
  assert.match(checked.notes[0], /1 of 2 cases have confirmed labels; the gate needs 40/);
  assert.throws(() => loadCorpus({ env: home.env }), (error) => error.code === "corpus-missing" && error.exit === 1);
});

test("loadCorpus reads <data>/harness-kit/trigger/corpus.jsonl by default", () => {
  const home = makeTempHome();
  const value = makeCase({ expect: ["shva", "meditate"] });
  fs.mkdirSync(path.dirname(corpusPath(home.env)), { recursive: true });
  fs.writeFileSync(corpusPath(home.env), `${JSON.stringify(value)}\n`);
  const corpus = loadCorpus({ env: home.env });
  assert.equal(corpus.file, corpusPath(home.env));
  assert.deepEqual(corpus.cases, [value]);
});

test("loadCorpus converts the corpus-builder's shape (the synthetic fixture's) into valid trigger cases", () => {
  const home = makeTempHome();
  const corpus = loadCorpus({ file: path.join(FIXTURES, "legacy-synthetic.jsonl"), env: home.env });
  assert.deepEqual(corpus.problems, []);
  assert.equal(corpus.counts.converted, 20);
  assert.equal(corpus.counts.confirmed, 0);
  assert.deepEqual(corpus.counts.byKind, { "near-miss": 17, invented: 2, "control-none": 1 });
  for (const testCase of corpus.cases) assertValid("trigger-case", testCase);
  const byId = new Map(corpus.cases.map((testCase) => [testCase.id, testCase]));
  const jira = byId.get("tc-fx-003");
  assert.deepEqual(jira.expect, { plugin: "super-outer", skill: "manage-jira-work" });
  assert.deepEqual(jira.forbid, [{ plugin: "super-writer" }]);
  assert.equal(jira.kind, "near-miss");
  assert.equal(jira.near_miss_of, "super-writer");
  assert.deepEqual(jira.tags, ["synthetic"]);
  assert.equal(jira.hosts, undefined, "a case runs in both hosts");
  const homePage = byId.get("tc-fx-011");
  assert.ok(homePage.tags.includes("persuade-page"));
  // C1-K3: "super-design:product-screen-rules" no longer forbids the two skills the persuade path now runs through.
  assert.deepEqual(homePage.forbid, [{ plugin: "super-writer" }]);
  assert.equal(scoreCase({ testCase: homePage, routed: R("super-design", "design-product-screens") }).outcome, "wrong");
  assert.equal(scoreCase({ testCase: homePage, routed: R("super-writer", "super-writer") }).outcome, "takeover");
  assert.deepEqual(trigger.LEGACY_FORBID_ALIASES["super-design:product-screen-rules"], []);
  // B4-3: "super-design:persuade-page" names the front door's route, so it forbids super-design:super-design.
  const settingsScreen = byId.get("tc-fx-012");
  assert.deepEqual(settingsScreen.forbid, [{ plugin: "super-design", skill: "super-design" }, { plugin: "shva" }]);
  assert.deepEqual(scoreCase({ testCase: settingsScreen, routed: R("super-design", "super-design") }), {
    outcome: "takeover", reason: "routed to super-design:super-design, which this case forbids",
  });
  const label = byId.get("tc-fx-020");
  assert.equal(label.expect, null);
  assert.deepEqual(label.forbid, [{ plugin: "super-writer" }, { plugin: "super-design" }]);
  assert.match(label.note, /Also acceptable: super-outer:\*/);
  assert.equal(byId.get("tc-fx-019").kind, "control-none");
  assert.match(byId.get("tc-fx-008").note, /Route inside the skill: cabinet review\./);
});

test("caseFromLegacy: a real prompt keeps its source as a private pointer and its origin as a tag; a confirmed label is kept", () => {
  const converted = trigger.caseFromLegacy({
    id: "real-7", source: "~/.claude/projects/invented/0000.jsonl:9", host: "codex", prompt: "Invented stand-in for a real request.",
    expected_plugin: "shva", expected_skill: "plan-session", near_miss: false, forbidden: ["super-writer"], rationale: "Invented.", labels_confirmed: true,
  });
  assert.deepEqual(converted, {
    schema: "harness-kit/trigger-case@1", id: "tc-real-7", prompt: "Invented stand-in for a real request.", kind: "real",
    expect: { plugin: "shva", skill: "plan-session" }, forbid: [{ plugin: "super-writer" }], tags: ["real", "from-codex"],
    source: "~/.claude/projects/invented/0000.jsonl:9", labels_confirmed: true, note: "Invented.",
  });
  assertValid("trigger-case", converted);
  assert.equal(trigger.isLegacyCase(converted), false);
});

test("templates/trigger-corpus.example.jsonl: invented cases, valid, no problems, no confirmed labels", () => {
  const home = makeTempHome();
  const checked = validateCorpus({ file: path.join(KIT, "templates", "trigger-corpus.example.jsonl"), env: home.env });
  assert.equal(checked.ok, true, JSON.stringify(checked.problems));
  assert.ok(checked.counts.total >= 20);
  assert.equal(checked.counts.confirmed, 0);
  for (const plugin of ["super-outer", "shva", "super-writer", "super-design", "none"]) assert.ok(checked.counts.byPlugin[plugin] > 0, plugin);
  assert.ok(checked.counts.byKind["near-miss"] > 0 && checked.counts.byKind["control-none"] > 0);
});

test("templates/trigger-corpus.example.jsonl: no label names a skill that moves.json renames or moves out of that plugin", () => {
  const moves = JSON.parse(fs.readFileSync(path.join(KIT, "moves.json"), "utf8")).entries;
  const corpus = loadCorpus({ file: path.join(KIT, "templates", "trigger-corpus.example.jsonl"), env: makeTempHome().env });
  const stale = [];
  for (const testCase of corpus.cases) {
    const labels = [...acceptedOf(testCase), ...testCase.forbid].filter((entry) => entry.skill);
    for (const { plugin, skill } of labels) {
      const gone = moves.find((entry) => entry.skill === skill && (
        (entry.target?.plugin === plugin && entry.target.name !== skill)
        || (entry.source?.plugin === plugin && (entry.action === "retire" || (entry.target && entry.target.plugin !== plugin)))));
      if (gone) stale.push(`${testCase.id} ${plugin}:${skill} (${gone.id})`);
    }
  }
  assert.deepEqual(stale, []);
});

const acceptedOf = (testCase) => (testCase.expect ? [testCase.expect, ...(testCase.expect.alternatives ?? [])] : []);

test("B4-3: a corpus-builder line forbidding super-design:persuade-page (fx-012) scores a route to super-design:super-design as a takeover in a run", async () => {
  const raw = fixtureLines("legacy-synthetic.jsonl").map((line) => JSON.parse(line)).find((value) => value.id === "fx-012");
  const converted = assertValid("trigger-case", { ...trigger.caseFromLegacy(raw), labels_confirmed: true });
  const world = makeWorld({ cases: [converted], plan: () => ({ route: "super-design:super-design" }) });
  fs.writeFileSync(world.corpusFile, `${JSON.stringify({ ...raw, labels_confirmed: true })}\n`);
  const run = await runTriggerTest({ corpus: world.corpusFile, hosts: ["claude"], plugins: world.plugins, env: world.owner.env, out: world.out, probes: world.probes });
  assert.equal(run.results[0].outcome, "takeover");
  assert.deepEqual(run.summary.hosts[0].takeovers, [{ case_id: "tc-fx-012", routed: "super-design:super-design", expected: "super-design:design-product-screens" }]);
  assert.equal(run.exit_code, 1);
});

test("B4-3: a label naming a skill no loaded plugin has is refused before the first case: case forbid, rule forbid, expect and alternative", async () => {
  const deadForbid = makeCase({ id: "tc-dead-forbid", expect: ["super-design", "design-product-screens"], forbid: [{ plugin: "super-design", skill: "persuade-page" }, { plugin: "shva" }] });
  const deadExpect = makeCase({ id: "tc-dead-expect", expect: ["super-outer", "manage-jira-work"], alternatives: [{ plugin: "shva", skill: "jira-inbox" }] });
  const fine = makeCase({ id: "tc-fine", expect: ["shva", "meditate"], forbid: [{ plugin: "super-design", skill: "build-dashboard" }, { plugin: "not-loaded", skill: "anything" }] });
  const world = makeWorld({ cases: [deadForbid, deadExpect, fine] });
  await assert.rejects(runTriggerTest({ corpus: world.corpusFile, hosts: ["claude", "codex"], plugins: world.plugins, env: world.owner.env, out: world.out, probes: world.probes }), (error) => {
    assert.equal(error.code, "corpus-unknown-skills");
    assert.equal(error.exit, 1);
    assert.deepEqual(error.details, [
      { id: "tc-dead-forbid", code: "unknown-skill", message: "forbids super-design:persuade-page, which super-design does not have" },
      { id: "tc-dead-expect", code: "unknown-skill", message: "expects super-outer:manage-jira-work, which super-outer does not have" },
      { id: "tc-dead-expect", code: "unknown-skill", message: "accepts shva:jira-inbox, which shva does not have" },
    ]);
    assert.match(error.message, /^3 labels name a skill the loaded plugins do not have \(tc-dead-forbid forbids super-design:persuade-page/);
    return true;
  });
  assert.equal(world.fake.calls.length + world.cli.calls.length, 0, "nothing ran");
  assert.deepEqual(fs.readdirSync(world.out), []);

  // A rules.json rule whose forbid names a missing skill is refused when it applies to a case that runs.
  const ruled = makeWorld({ cases: [makeCase({ id: "tc-page", expect: ["super-design", "super-design"], tags: ["persuade-page"] })] });
  fs.mkdirSync(path.dirname(rulesPath(ruled.owner.env)), { recursive: true });
  fs.writeFileSync(rulesPath(ruled.owner.env), JSON.stringify({ rules: [{ id: "persuade-page-not-to-product-screens", when: { tag: "persuade-page" }, forbid: [{ plugin: "super-design", skill: "product-screen-rules" }] }] }));
  await assert.rejects(runTriggerTest({ corpus: ruled.corpusFile, hosts: ["claude"], plugins: ruled.plugins, env: ruled.owner.env, out: ruled.out, probes: ruled.probes }),
    (error) => error.code === "corpus-unknown-skills" && error.details[0].message === "rule persuade-page-not-to-product-screens forbids super-design:product-screen-rules, which super-design does not have");

  // validate-corpus reports the same labels by line when it is given the plugins.
  const checked = validateCorpus({ file: world.corpusFile, env: world.owner.env, plugins: world.plugins });
  assert.equal(checked.ok, false);
  assert.deepEqual(checked.problems.map(({ line, id, code }) => [line, id, code]), [[1, "tc-dead-forbid", "unknown-skill"], [2, "tc-dead-expect", "unknown-skill"], [2, "tc-dead-expect", "unknown-skill"]]);
  assert.equal(validateCorpus({ file: world.corpusFile, env: world.owner.env }).ok, true, "without plugins the file itself is valid");
  assert.deepEqual(trigger.checkLabels({ cases: [fine], plugins: world.plugins }), []);
});

test("scopeCaseToPlugins (public lane): a case for a plugin not loaded expects nothing and forbids every loaded plugin", () => {
  const other = makeCase({ expect: ["super-outer", "super-outer"], forbid: [{ plugin: "super-design" }] });
  const scoped = scopeCaseToPlugins(other, ["super-writer"]);
  assert.equal(scoped.expect, null);
  assert.deepEqual(scoped.forbid, [{ plugin: "super-design" }, { plugin: "super-writer" }]);
  const mine = makeCase({ expect: ["super-writer", "super-writer"] });
  assert.deepEqual(scopeCaseToPlugins(mine, ["super-writer"]).expect, { plugin: "super-writer", skill: "super-writer" });
  const viaAlternative = makeCase({ expect: ["shva", "make-worksheet"], alternatives: [{ plugin: "super-writer", skill: null }] });
  assert.deepEqual(scopeCaseToPlugins(viaAlternative, ["super-writer"]).expect, { plugin: "super-writer", skill: null });
  assertValid("trigger-case", scoped);
});

/* ------------------------------------------------------------------ */
/* Summary and gate (T4, T5)                                            */
/* ------------------------------------------------------------------ */

let resultCounter = 0;
const caseResult = (testCase, host, outcome, routed = null, usd = 0.05) => assertValid("trigger-result", {
  schema: "harness-kit/trigger-result@1", kind: "case", run_id: "T-mj2kaa01-0badc0de", case_id: testCase.id, host, routed,
  first_tool: routed ? "Skill" : null, outcome, reason: `invented ${outcome} ${(resultCounter += 1)}`, stopped_by: "max-turns", elapsed_ms: 10,
  cost: { usd, source: "reported" }, model: null, host_version: null, error: outcome === "error" ? "invented failure" : null,
}, { ref: "#/$defs/case" });

const corpusOf = (cases) => ({ file: "~/.local/share/harness-kit/trigger/corpus.jsonl", cases, sha256: "a".repeat(64) });

test("T4: one software case routed to shva is a takeover, and the gate fails even at a 95% pass rate", () => {
  const cases = Array.from({ length: 40 }, (_, i) => makeCase({ expect: ["super-outer", "super-outer"], tags: ["software"], id: `tc-t4-${i}` }));
  const results = cases.map((testCase, i) => {
    const routed = i < 2 ? R("shva", "make-worksheet") : R("super-outer", "super-outer");
    const { outcome } = scoreCase({ testCase, routed });
    return caseResult(testCase, "claude", outcome, routed);
  });
  assert.equal(results.filter((result) => result.outcome === "takeover").length, 2);
  const summary = summarize({ runId: "T-mj2kaa01-0badc0de", results: results.slice(1), corpus: corpusOf(cases.slice(1)), arms: { claude: { planned: 39 } } });
  const host = summary.hosts[0];
  assert.equal(host.pass_rate, round4(38 / 39));
  assert.ok(host.pass_rate >= 0.9 && host.pass_rate < 1);
  assert.equal(host.takeover, 1);
  assert.deepEqual(host.takeovers, [{ case_id: "tc-t4-1", routed: "shva:make-worksheet", expected: "super-outer:super-outer" }]);
  assert.equal(summary.gate_met, false);
  assert.equal(summary.exit_code, 1);
  assert.ok(summary.gate_problems.some((problem) => /1 takeover \(allowed 0\): tc-t4-1 -> shva:make-worksheet/.test(problem)), summary.gate_problems.join(" | "));
  assert.ok(summary.gate_problems.some((problem) => /labels not confirmed: 39 of 39/.test(problem)));
});

const round4 = (value) => Math.round(value * 10000) / 10000;

test("T5: errors are left out of the pass rate; more than max(2, 5% of cases) errors fail the gate", () => {
  const cases = Array.from({ length: 45 }, (_, i) => makeCase({ expect: ["shva", "meditate"], id: `tc-t5-${i}` }));
  const build = (errors) => cases.map((testCase, i) => (i < errors ? caseResult(testCase, "codex", "error", null, 0) : caseResult(testCase, "codex", "pass", R("shva", "meditate"))));
  const three = summarize({ runId: "T-mj2kaa01-0badc0de", results: build(3), corpus: corpusOf(cases) });
  assert.equal(three.hosts[0].pass_rate, 1);
  assert.equal(three.hosts[0].scored, 42);
  assert.equal(three.hosts[0].error, 3);
  assert.equal(three.gate_met, false);
  assert.deepEqual(three.gate_problems, ["Codex: too many errors: 3 of 45 cases (allowed 2)."]);
  const two = summarize({ runId: "T-mj2kaa01-0badc0de", results: build(2), corpus: corpusOf(cases) });
  assert.equal(two.gate_met, true);
  assert.equal(two.exit_code, 0);
  const big = Array.from({ length: 100 }, (_, i) => makeCase({ expect: ["shva", "meditate"], id: `tc-t5b-${i}` }));
  const five = summarize({ runId: "T-mj2kaa01-0badc0de", results: big.map((testCase, i) => (i < 5 ? caseResult(testCase, "codex", "error", null, 0) : caseResult(testCase, "codex", "pass", R("shva", "meditate")))), corpus: corpusOf(big) });
  assert.equal(five.gate_met, true, five.gate_problems.join(" | "));
});

test("the gate: pass rate below 0.9, nothing scored, labels not confirmed, a skipped host and an early stop each fail it", () => {
  const cases = Array.from({ length: 40 }, (_, i) => makeCase({ expect: ["shva", "meditate"], id: `tc-g-${i}` }));
  const low = summarize({ runId: "T-mj2kaa01-0badc0de", results: cases.map((testCase, i) => caseResult(testCase, "claude", i < 5 ? "miss" : "pass", i < 5 ? null : R("shva", "meditate"))), corpus: corpusOf(cases) });
  assert.deepEqual(low.gate_problems, ["Claude Code: pass rate 0.875 is below 0.9."]);
  const nothing = summarize({ runId: "T-mj2kaa01-0badc0de", results: cases.map((testCase) => caseResult(testCase, "claude", "error", null, 0)), corpus: corpusOf(cases) });
  assert.ok(nothing.gate_problems.includes("Claude Code: no case was scored."));
  const unconfirmed = cases.map((testCase, i) => ({ ...testCase, labels_confirmed: i > 0 }));
  assert.match(summarize({ runId: "T-mj2kaa01-0badc0de", results: [], corpus: corpusOf(unconfirmed), arms: {} }).gate_problems[0], /39 of 40 cases have confirmed labels/);
  const skipped = summarize({ runId: "T-mj2kaa01-0badc0de", results: [], corpus: corpusOf(cases), arms: { claude: { planned: 40, skipped: "no key" } } });
  assert.deepEqual(skipped.gate_problems, ["Claude Code: not run (no key)."]);
  assert.equal(skipped.hosts[0].stopped_early, false);
  const early = summarize({ runId: "T-mj2kaa01-0badc0de", results: cases.slice(0, 10).map((testCase) => caseResult(testCase, "claude", "pass", R("shva", "meditate"))), corpus: corpusOf(cases), arms: { claude: { planned: 40, stop_reason: "budget" } } });
  assert.equal(early.hosts[0].stopped_early, true);
  assert.match(early.gate_problems[0], /stopped early \(the run budget would have been passed\) after 10 of 40 cases/);
  assert.equal(summarize({ runId: "T-mj2kaa01-0badc0de", results: [], corpus: corpusOf(cases), minConfirmed: 0, arms: {} }).gate_problems[0], "no host was run.");
});

/* ------------------------------------------------------------------ */
/* Trial homes                                                          */
/* ------------------------------------------------------------------ */

test("prepareTrialHome (Claude Code): a fresh home, profile and empty cwd; plugin copies with no links; trial environment", async () => {
  const owner = makeTempHome({ extraEnv: { ANTHROPIC_API_KEY: "sk-ant-owner-key-000000000000", CLAUDE_CODE_OAUTH_TOKEN: "oauth-x" } });
  const pluginRoot = makeTempDir("harness-kit-plugins-");
  const plugin = makePlugin(pluginRoot, "shva");
  fs.symlinkSync(path.join(plugin.dir, "skills", "meditate", "SKILL.md"), path.join(plugin.dir, "skills", "meditate", "LINK.md"));
  fs.mkdirSync(path.join(plugin.dir, ".git"));
  fs.writeFileSync(path.join(plugin.dir, ".git", "HEAD"), "ref: refs/heads/main\n");
  const trial = await prepareTrialHome({ host: "claude", plugins: [plugin], env: owner.env, auth: { key: "sk-ant-arm-key-000000000000" }, probes: { hostEnv: null, hostVersion: () => "2.1.345" } });
  try {
    assert.ok(trial.root.startsWith(fs.realpathSync(os.tmpdir())));
    assert.equal(trial.home, path.join(trial.root, "home"));
    assert.equal(trial.profile, path.join(trial.root, "home", ".claude"));
    assert.deepEqual(fs.readdirSync(trial.cwd), []);
    assert.deepEqual(trial.pluginDirs, [path.join(trial.root, "marketplace", "plugins", "shva")]);
    assert.ok(fs.lstatSync(path.join(trial.pluginDirs[0], "skills", "meditate", "LINK.md")).isFile());
    assert.ok(!fs.existsSync(path.join(trial.pluginDirs[0], ".git")));
    assert.equal(trial.env.HOME, trial.home);
    assert.equal(trial.env.CLAUDE_CONFIG_DIR, trial.profile);
    assert.equal(trial.env.ANTHROPIC_API_KEY, "sk-ant-arm-key-000000000000");
    assert.equal(trial.env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
    assert.equal(trial.env.HARNESS_KIT_DATA_HOME, undefined);
    assert.equal(trial.hostVersion, "2.1.345");
    assert.deepEqual(trial.loaded, [{ id: "shva", version: "0.62.0", source: trial.pluginDirs[0], origin: plugin.dir }]);
  } finally {
    assert.deepEqual(trial.cleanup(), { auth_refreshed: false });
  }
  assert.ok(!fs.existsSync(trial.root));
});

test("prepareTrialHome (Codex): a trial marketplace installed with codex plugin marketplace add / plugin add; loaded from the trial cache", async () => {
  const owner = makeTempHome();
  const plugins = makePlugins(["shva", "super-writer"]);
  const cli = fakeCodexCli();
  const trial = await prepareTrialHome({ host: "codex", plugins, env: owner.env, hostCli: cli.hostCli, executable: "/fake/bin/codex", auth: { mode: "api-key", key: "codex-arm-key-0000" }, probes: { hostEnv: null, hostVersion: () => "0.169.0" } });
  try {
    assert.deepEqual(cli.calls.map((call) => call.args), [
      ["plugin", "marketplace", "add", path.join(trial.root, "marketplace"), "--json"],
      ["plugin", "add", `shva@${TRIAL_MARKETPLACE}`, "--json"],
      ["plugin", "add", `super-writer@${TRIAL_MARKETPLACE}`, "--json"],
      ["plugin", "list", "--json", "--disable", "apps", "--disable", "remote_plugin"],
    ]);
    assert.deepEqual(trial.codexPlugins, [{ name: "shva", marketplace: TRIAL_MARKETPLACE }, { name: "super-writer", marketplace: TRIAL_MARKETPLACE }]);
    for (const call of cli.calls) {
      assert.equal(call.executable, "/fake/bin/codex");
      assert.equal(call.env.CODEX_HOME, trial.profile);
      assert.equal(call.env.HOME, trial.home);
      assert.equal(call.cwd, trial.cwd);
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(trial.root, "marketplace", ".agents", "plugins", "marketplace.json"), "utf8"));
    assert.equal(manifest.name, TRIAL_MARKETPLACE);
    assert.deepEqual(manifest.plugins.map((plugin) => [plugin.name, plugin.source.path]), [["shva", "./plugins/shva"], ["super-writer", "./plugins/super-writer"]]);
    assert.deepEqual(trial.loaded.map((item) => [item.id, item.version, item.source]), [
      ["shva", "0.62.0", path.join(trial.profile, "plugins", "cache", TRIAL_MARKETPLACE, "shva", "0.62.0")],
      ["super-writer", "0.5.0", path.join(trial.profile, "plugins", "cache", TRIAL_MARKETPLACE, "super-writer", "0.5.0")],
    ]);
    assert.equal(trial.env.CODEX_API_KEY, "codex-arm-key-0000");
    assert.equal(trial.env.CLAUDE_CONFIG_DIR, undefined);
  } finally {
    trial.cleanup();
  }
  const failing = { hostCli: () => ({ status: 1, stdout: "", stderr: "marketplace broken GH_TOKEN=ghp_abcdefghijklmnopqrstuvwx", error: null }) };
  await assert.rejects(prepareTrialHome({ host: "codex", plugins, env: owner.env, hostCli: failing.hostCli, auth: { mode: "none" }, probes: { hostEnv: null, hostVersion: () => null } }),
    (error) => error.code === "trial-install-failed" && !/ghp_abcdef/.test(error.message));
});

test("prepareTrialHome refuses a trial folder with a CLAUDE.md or AGENTS.md above it, and removes what it made", async () => {
  const owner = makeTempHome();
  const parent = makeTempDir("harness-kit-dirty-");
  fs.writeFileSync(path.join(parent, "AGENTS.md"), "# invented instructions\n");
  const root = path.join(parent, "trial");
  fs.mkdirSync(root);
  await assert.rejects(prepareTrialHome({ host: "claude", plugins: makePlugins(["shva"]), root, env: owner.env, probes: { hostEnv: null, hostVersion: () => null } }),
    (error) => error.code === "trial-not-clean" && error.details.includes(path.join(parent, "AGENTS.md")));
  assert.ok(!fs.existsSync(root));
});

test("prepareTrialHome with the owner-instructions arm copies the named file into the trial profile only", async () => {
  const owner = makeTempHome();
  const instructions = path.join(owner.home, "OWNER-CLAUDE.md");
  fs.writeFileSync(instructions, "# invented routing rules\n");
  const machine = { trigger: { owner_instructions: { claude: "~/OWNER-CLAUDE.md" } } };
  const trial = await prepareTrialHome({ host: "claude", plugins: makePlugins(["shva"]), env: owner.env, machine, ownerInstructions: true, auth: { key: "k" }, probes: { hostEnv: null, hostVersion: () => null } });
  try {
    assert.equal(fs.readFileSync(path.join(trial.profile, "CLAUDE.md"), "utf8"), "# invented routing rules\n");
  } finally {
    trial.cleanup();
  }
  await assert.rejects(prepareTrialHome({ host: "codex", plugins: makePlugins(["shva"]), env: owner.env, machine, ownerInstructions: true, hostCli: fakeCodexCli().hostCli, probes: { hostEnv: null, hostVersion: () => null } }),
    { code: "owner-instructions-missing" });
});

test("B4-N3: the owner's CLAUDE.md travels with its @imports inlined (four hops, no code spans or fences, no loops); the owner's files are only read", async () => {
  const owner = makeTempHome();
  const write = (relative, text) => { fs.mkdirSync(path.dirname(path.join(owner.home, relative)), { recursive: true }); fs.writeFileSync(path.join(owner.home, relative), text); };
  write("OWNER-CLAUDE.md", "# Owner\n\n@~/.codex/AGENTS.md\n\nA span `@~/not-imported.md` stays literal.\n```\n@~/fenced.md\n```\nAlso @missing/file.md and someone@example.com.\n");
  write(".codex/AGENTS.md", "Route dashboards to build-dashboard.\n- @rules/extra.md\n@~/OWNER-CLAUDE.md\n");
  // Hops from the root: AGENTS.md 1, extra.md 2, hop3.md 3, hop4.md 4, hop5.md 5 (not loaded).
  write(".codex/rules/extra.md", "Extra rule: product screens go to design-product-screens.\n@hop3.md\n");
  write(".codex/rules/hop3.md", "hop 3\n@hop4.md\n");
  write(".codex/rules/hop4.md", "hop 4\n@hop5.md\n");
  write(".codex/rules/hop5.md", "hop 5 is too deep\n");
  write("not-imported.md", "SHOULD NOT APPEAR (span)\n");
  write("fenced.md", "SHOULD NOT APPEAR (fence)\n");
  const before = snapshotTree(owner.home);
  const machine = { trigger: { owner_instructions: { claude: "~/OWNER-CLAUDE.md" } } };
  const trial = await prepareTrialHome({ host: "claude", plugins: makePlugins(["shva"]), env: owner.env, machine, ownerInstructions: true, auth: { key: "k" }, probes: { hostEnv: null, hostVersion: () => null } });
  try {
    const copy = fs.readFileSync(path.join(trial.profile, "CLAUDE.md"), "utf8");
    assert.ok(copy.includes("Route dashboards to build-dashboard."), copy);
    assert.ok(copy.includes("Extra rule: product screens go to design-product-screens."));
    for (const hop of ["hop 3", "hop 4"]) assert.ok(copy.includes(hop), hop);
    assert.ok(!copy.includes("hop 5 is too deep"), "Claude Code stops at four hops");
    assert.ok(!copy.includes("SHOULD NOT APPEAR"));
    assert.equal(copy.split("# Owner").length - 1, 1, "an import loop back to the root adds nothing");
    assert.ok(copy.includes("\n`@~/.codex/AGENTS.md`\n"), "the inlined import is left as literal text");
    assert.ok(copy.includes("- `@rules/extra.md`"));
    assert.ok(copy.includes("Also @missing/file.md and someone@example.com."), "a path that resolves to nothing stays as written");
    assert.deepEqual(trial.instructions.imported, ["AGENTS.md", "rules/extra.md", "rules/hop3.md", "rules/hop4.md"].map((relative) => path.join(owner.codexHome, relative)));
  } finally {
    trial.cleanup();
  }
  assert.deepEqual(diffTrees(before, snapshotTree(owner.home)), []);
  // A file with no imports is copied byte for byte.
  assert.equal(trigger.inlineClaudeImports(path.join(owner.home, ".codex", "rules", "hop5.md"), { env: owner.env }).text, "hop 5 is too deep\n");
});

test("B4-N3: the owner-instructions arm is a report: gate_met is never true, exit 0 when every case ran, 1 when an arm did not", async () => {
  const cases = Array.from({ length: 41 }, (_, i) => makeCase({ id: `tc-oi-${String(i).padStart(2, "0")}`, expect: ["super-outer", "super-outer"], tags: ["software"] }));
  const machine = { trigger: { owner_instructions: { claude: "~/OWNER-CLAUDE.md" } } };
  const arm = (plan) => {
    const world = makeWorld({ cases, plan });
    fs.writeFileSync(path.join(world.owner.home, "OWNER-CLAUDE.md"), "# invented\n");
    return world;
  };
  const clean = arm(() => ({ route: "super-outer:super-outer" }));
  const run = await runTriggerTest({ corpus: clean.corpusFile, hosts: ["claude"], plugins: clean.plugins, env: clean.owner.env, out: clean.out, probes: clean.probes, ownerInstructions: true, machine });
  assert.equal(run.summary.hosts[0].pass_rate, 1);
  assert.equal(run.summary.gate_met, false);
  assert.deepEqual(run.summary.gate_problems, [trigger.REPORT_ONLY_PROBLEM]);
  assert.equal(run.exit_code, 0);
  const ledger = readJsonl(path.join(clean.owner.dataHome, "harness-kit", "reviews", "ledger.jsonl")).entries;
  assert.equal(ledger[0].trigger.gate_met, false);
  assert.equal(ledger[0].outcome, "completed");

  const grabbed = arm((testCase) => ({ route: testCase.id === "tc-oi-00" ? "shva:make-worksheet" : "super-outer:super-outer" }));
  const withTakeover = await runTriggerTest({ corpus: grabbed.corpusFile, hosts: ["claude"], plugins: grabbed.plugins, env: grabbed.owner.env, out: grabbed.out, probes: grabbed.probes, ownerInstructions: true, machine });
  assert.equal(withTakeover.summary.hosts[0].takeover, 1);
  assert.equal(withTakeover.exit_code, 0, "reported, not gated");

  const keyless = arm(() => ({ route: "super-outer:super-outer" }));
  const env = { ...keyless.owner.env };
  delete env.ANTHROPIC_API_KEY;
  const skipped = await runTriggerTest({ corpus: keyless.corpusFile, hosts: ["claude"], plugins: keyless.plugins, env, out: keyless.out, probes: keyless.probes, ownerInstructions: true, machine });
  assert.equal(skipped.exit_code, 1);
  assert.equal(skipped.summary.gate_met, false);
});

/* ------------------------------------------------------------------ */
/* Running (T6–T11)                                                     */
/* ------------------------------------------------------------------ */

test("T6: init missing one plugin aborts before the first case; no case is spawned (Claude Code), and an uninstalled plugin does the same (Codex)", async () => {
  const cases = Array.from({ length: 5 }, () => makeCase({ expect: ["shva", "meditate"] }));
  const world = makeWorld({ cases, preflightPlugins: ["super-outer", "super-writer", "super-design"] });
  const run = await runTriggerTest({ corpus: world.corpusFile, hosts: ["claude"], plugins: world.plugins, env: world.owner.env, out: world.out, probes: world.probes });
  assert.equal(world.fake.calls.length, 1);
  assert.equal(world.fake.calls[0].env.ANTHROPIC_API_KEY, PREFLIGHT_KEY);
  assert.equal(caseCalls(world.fake).length, 0);
  assert.deepEqual(run.results, []);
  assert.equal(run.exit_code, 1);
  assert.ok(run.summary.gate_problems.some((problem) => /Claude Code: stopped before the first case \(pre-flight: Claude Code did not list shva\)/.test(problem)), run.summary.gate_problems.join(" | "));
  assert.equal(run.summary.hosts[0].pass_rate, null);

  const codexWorld = makeWorld({ cases, skipInstall: ["super-design"], extraEnv: { CODEX_API_KEY: "codex-key-from-env-0000" } });
  const codexRun = await runTriggerTest({ corpus: codexWorld.corpusFile, hosts: ["codex"], plugins: codexWorld.plugins, env: codexWorld.owner.env, out: codexWorld.out, probes: codexWorld.probes });
  assert.equal(codexWorld.fake.calls.length, 0);
  assert.equal(codexRun.exit_code, 1);
  assert.ok(codexRun.summary.gate_problems.some((problem) => /Codex did not install super-design/.test(problem)));
});

test("T7: at $0.30 a case and a $1 cap the run stops before the cap is passed: stopped_early, exit 1", async () => {
  const cases = Array.from({ length: 6 }, () => makeCase({ expect: ["shva", "meditate"] }));
  const world = makeWorld({ cases, plan: () => ({ route: "shva:meditate", cost: 0.3 }) });
  const run = await runTriggerTest({ corpus: world.corpusFile, hosts: ["claude"], plugins: world.plugins, env: world.owner.env, out: world.out, probes: world.probes, budget: { budget_usd: 1 }, concurrency: 1 });
  assert.equal(caseCalls(world.fake).length, 3);
  assert.equal(run.results.length, 3);
  const spent = run.results.reduce((sum, result) => sum + result.cost.usd, 0);
  assert.ok(spent <= 1, `spent ${spent}`);
  assert.equal(run.summary.hosts[0].stopped_early, true);
  assert.equal(run.summary.hosts[0].cost_usd, 0.9);
  assert.equal(run.exit_code, 1);
  assert.ok(run.summary.gate_problems.some((problem) => /stopped early \(the run budget would have been passed\) after 3 of 6 cases/.test(problem)));
  const ledger = readJsonl(path.join(world.owner.dataHome, "harness-kit", "reviews", "ledger.jsonl")).entries;
  assert.equal(ledger.at(-1).outcome, "aborted");

  const bare = makeWorld({ cases, plan: () => ({ route: "shva:meditate", cost: 0.3 }) });
  const asNumber = await runTriggerTest({ corpus: bare.corpusFile, hosts: ["claude"], plugins: bare.plugins, env: bare.owner.env, out: bare.out, probes: bare.probes, budget: 1, concurrency: 1 });
  assert.equal(asNumber.results.length, 3, "a bare-number budget is the run cap");

  const parallel = makeWorld({ cases, plan: () => ({ route: "shva:meditate", cost: 0.3 }) });
  const wide = await runTriggerTest({ corpus: parallel.corpusFile, hosts: ["claude"], plugins: parallel.plugins, env: parallel.owner.env, out: parallel.out, probes: parallel.probes, budget: { budget_usd: 1 }, concurrency: 3 });
  const wideSpent = wide.results.reduce((sum, result) => sum + result.cost.usd, 0);
  assert.ok(wideSpent <= 1 + 0.3 + 1e-9, `spent ${wideSpent}`);
  assert.equal(wide.summary.hosts[0].stopped_early, true);
  assert.equal(wide.exit_code, 1);
});

test("B4-2: the CLI's budget shape is obeyed: budget_usd caps the run, max_cases cuts it, null means not set", async () => {
  const cases = Array.from({ length: 6 }, () => makeCase({ expect: ["shva", "meditate"] }));
  const plan = () => ({ route: "shva:meditate", cost: 0.3 });
  const capped = makeWorld({ cases, plan });
  // The shape bin/kit.mjs builds from --budget-usd, --per-case-usd and --max-cases (unset ones arrive as undefined or null).
  const byCap = await runTriggerTest({ corpus: capped.corpusFile, hosts: ["claude"], plugins: capped.plugins, env: capped.owner.env, out: capped.out, probes: capped.probes, concurrency: 1,
    budget: { budget_usd: 1, per_case_usd: undefined, codex_max_cases: undefined, max_cases: null } });
  assert.equal(caseCalls(capped.fake).length, 3, "budget_usd 1 at $0.30 a case runs 3 cases");
  assert.equal(byCap.summary.hosts[0].cost_usd, 0.9);
  assert.match(byCap.summary.gate_problems.join(" | "), /stopped early \(the run budget would have been passed\) after 3 of 6 cases/);

  const cut = makeWorld({ cases, plan });
  const byCount = await runTriggerTest({ corpus: cut.corpusFile, hosts: ["claude"], plugins: cut.plugins, env: cut.owner.env, out: cut.out, probes: cut.probes, concurrency: 1,
    budget: { budget_usd: 1, max_cases: 2 } });
  assert.equal(caseCalls(cut.fake).length, 2, "max_cases 2 runs 2 cases");
  assert.equal(byCount.summary.hosts[0].stopped_early, true);
  assert.equal(byCount.exit_code, 1);

  const perCase = makeWorld({ cases: cases.slice(0, 1), plan });
  await runTriggerTest({ corpus: perCase.corpusFile, hosts: ["claude"], plugins: perCase.plugins, env: perCase.owner.env, out: perCase.out, probes: perCase.probes, budget: { per_case_usd: 0.1 } });
  const args = caseCalls(perCase.fake)[0].args;
  assert.equal(args[args.indexOf("--max-budget-usd") + 1], "0.1");

  const viaLimits = makeWorld({ cases, plan });
  await runTriggerTest({ corpus: viaLimits.corpusFile, hosts: ["claude"], plugins: viaLimits.plugins, env: viaLimits.owner.env, out: viaLimits.out, probes: viaLimits.probes, limits: { budget_usd: 0.6, concurrency: 1 } });
  assert.equal(caseCalls(viaLimits.fake).length, 2, "limits.budget_usd is the run cap too, never ignored");
});

test("B4-2: an unknown option name or a cap that is not a number is a usage error (exit 2) before anything runs", async () => {
  const world = makeWorld({ cases: [makeCase({ expect: ["shva", "meditate"] })] });
  const base = { corpus: world.corpusFile, hosts: ["claude"], plugins: world.plugins, env: world.owner.env, out: world.out, probes: world.probes };
  const refused = [
    [{ withOwnerInstructions: true }, "unknown-option", /withOwnerInstructions/],
    [{ maxCases: 1 }, "unknown-option", /maxCases/],
    [{ budget: { usd: 1 } }, "unknown-option", /budget option usd/],
    [{ budget: { budget_usd: 1, max_case: 2 } }, "unknown-option", /max_case/],
    [{ gate: { min_pass: 0.5 } }, "unknown-option", /gate option min_pass/],
    [{ limits: { timeout: 10 } }, "unknown-option", /limits option timeout/],
    [{ probes: { ...world.probes, spawnhost: world.probes.spawnHost } }, "unknown-option", /probes option spawnhost/],
    [{ budget: { budget_usd: "1" } }, "bad-option", /budget\.budget_usd must be a number/],
    [{ budget: { budget_usd: -1 } }, "bad-option", /budget\.budget_usd/],
    [{ budget: { max_cases: 1.5 } }, "bad-option", /budget\.max_cases must be a whole number/],
    [{ budget: "8" }, "bad-option", /budget must be/],
    [{ gate: { min_pass_rate: "0.9" } }, "bad-option", /gate\.min_pass_rate/],
    [{ concurrency: 0 }, "bad-option", /concurrency/],
    [{ codexAuth: "keychain" }, "bad-option", /codexAuth/],
    [{ claudeTools: "Bash" }, "bad-option", /claudeTools/],
  ];
  for (const [extra, code, message] of refused) {
    await assert.rejects(runTriggerTest({ ...base, ...extra }), (error) => error instanceof KitError && error.code === code && error.exit === 2 && message.test(error.message), JSON.stringify(Object.keys(extra)));
  }
  assert.equal(world.fake.calls.length, 0);
  assert.deepEqual(fs.readdirSync(world.out), [], "no run folder is made");
});

test("B4-N1: the Codex case cap stops the arm early and fails the gate, and the owner is told before the arm starts", async () => {
  const cases = Array.from({ length: 5 }, () => makeCase({ expect: ["shva", "meditate"] }));
  const world = makeWorld({ cases, extraEnv: { CODEX_API_KEY: "codex-key-from-env-0000" } });
  const logged = [];
  const run = await runTriggerTest({ corpus: world.corpusFile, hosts: ["codex"], plugins: world.plugins, env: world.owner.env, out: world.out, probes: world.probes, concurrency: 1,
    budget: { codex_max_cases: 3 }, log: (line) => logged.push(line) });
  assert.equal(caseCalls(world.fake).length, 3);
  const notice = trigger.codexCaseCapNotice({ selected: 5, cap: 3 });
  assert.deepEqual(run.notices, [notice]);
  assert.ok(logged.indexOf(notice) >= 0 && logged.indexOf(notice) < logged.findIndex((line) => /stopped early/.test(line)), logged.join(" | "));
  assert.equal(run.summary.hosts[0].pass, 3);
  assert.equal(run.summary.hosts[0].stopped_early, true);
  assert.ok(run.summary.gate_problems.includes("Codex: stopped early (the Codex case cap was reached) after 3 of 5 cases."), run.summary.gate_problems.join(" | "));
  assert.equal(run.exit_code, 1);
  const ledger = readJsonl(path.join(world.owner.dataHome, "harness-kit", "reviews", "ledger.jsonl")).entries;
  assert.equal(ledger.at(-1).outcome, "aborted");

  // Within the cap: no notice, no early stop.
  const roomy = makeWorld({ cases, extraEnv: { CODEX_API_KEY: "codex-key-from-env-0000" } });
  const whole = await runTriggerTest({ corpus: roomy.corpusFile, hosts: ["codex"], plugins: roomy.plugins, env: roomy.owner.env, out: roomy.out, probes: roomy.probes, budget: { codex_max_cases: 5 } });
  assert.deepEqual(whole.notices, []);
  assert.equal(whole.summary.hosts[0].stopped_early, false);
});

test("B4-1: a run cut short by max cases is stopped early and fails the gate (exit 1, ledger aborted), even when 40+ confirmed cases are in the corpus", async () => {
  const cases = Array.from({ length: 41 }, (_, i) => makeCase({ id: `tc-mc-${String(i).padStart(2, "0")}`, expect: ["shva", "meditate"] }));
  // Every case but the first would fail: only a full run can show it.
  const world = makeWorld({ cases, plan: (testCase) => ({ route: testCase.id === "tc-mc-00" ? "shva:meditate" : "super-writer:super-writer" }) });
  const run = await runTriggerTest({ corpus: world.corpusFile, hosts: ["claude"], plugins: world.plugins, env: world.owner.env, out: world.out, probes: world.probes, budget: { max_cases: 1 } });
  assert.equal(caseCalls(world.fake).length, 1);
  assert.equal(run.results.length, 1);
  const host = run.summary.hosts[0];
  assert.equal(host.pass_rate, 1);
  assert.equal(host.cases, 41, "the arm plans every case it selected");
  assert.equal(host.stopped_early, true);
  assert.equal(run.summary.gate_met, false);
  assert.equal(run.exit_code, 1);
  assert.ok(run.summary.gate_problems.includes("Claude Code: stopped early (max_cases limited the run) after 1 of 41 cases."), run.summary.gate_problems.join(" | "));
  assert.ok(run.summary.gate_problems.includes("Claude Code: only 1 cases with confirmed labels ran; the gate needs 40."), run.summary.gate_problems.join(" | "));
  const ledger = readJsonl(path.join(world.owner.dataHome, "harness-kit", "reviews", "ledger.jsonl")).entries;
  assert.equal(ledger.at(-1).outcome, "aborted");
  assert.equal(ledger.at(-1).trigger.gate_met, false);
  assert.equal(ledger.at(-1).trigger.cases, 41);

  // max cases at or above the corpus size cuts nothing: the run is whole and can meet the gate.
  const whole = makeWorld({ cases, plan: () => ({ route: "shva:meditate" }) });
  const full = await runTriggerTest({ corpus: whole.corpusFile, hosts: ["claude"], plugins: whole.plugins, env: whole.owner.env, out: whole.out, probes: whole.probes, budget: { max_cases: 41 } });
  assert.equal(full.exit_code, 0, full.summary.gate_problems.join(" | "));
  assert.equal(full.summary.hosts[0].stopped_early, false);
});

test("B4-1: each host must run 40 confirmed cases itself; confirmed labels elsewhere in the corpus do not count", () => {
  const cases = Array.from({ length: 45 }, (_, i) => makeCase({ id: `tc-hc-${i}`, expect: ["shva", "meditate"], hosts: i < 40 ? ["claude"] : undefined }));
  const results = [
    ...cases.map((testCase) => caseResult(testCase, "claude", "pass", R("shva", "meditate"))),
    ...cases.slice(40).map((testCase) => caseResult(testCase, "codex", "pass", R("shva", "meditate"))),
  ];
  const summary = summarize({ runId: "T-mj2kaa01-0badc0de", results, corpus: corpusOf(cases) });
  assert.deepEqual(summary.hosts.map((host) => [host.host, host.cases, host.stopped_early]), [["claude", 45, false], ["codex", 5, false]]);
  assert.deepEqual(summary.gate_problems, ["Codex: only 5 cases with confirmed labels ran; the gate needs 40."]);
  assert.equal(summary.exit_code, 1);
});

test("T8: child environments hold no OAuth variable, profiles and HOME inside the trial, each key only in its own arm; the owner's home is unchanged", async () => {
  const leaked = {
    CLAUDE_CODE_OAUTH_TOKEN: "oauth-token-must-not-pass", ANTHROPIC_AUTH_TOKEN: "auth-token-must-not-pass", ANTHROPIC_BASE_URL: "https://proxy.invalid",
    CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_USE_VERTEX: "1", CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_SSE_PORT: "1234",
    CLAUDE_SESSION_ID: "session-x", CODEX_THREAD_ID: "thread-x", SUPER_OUTER_ACTIVATION_ID: "activation-x", SUPER_OUTER_JEV: "on",
    OPENAI_API_KEY: "sk-openai-must-not-pass-000000000000", GH_TOKEN: "ghp_mustnotpass000000000000000000",
  };
  const cases = [makeCase({ expect: ["shva", "meditate"] }), makeCase({ expect: ["super-writer", "super-writer"] })];
  const world = makeWorld({ cases, hostVars: true, extraEnv: leaked });
  const before = snapshotTree(world.owner.home);
  // A hostEnv that leaks a sign-in and points at the owner's profile: the trial's own values must still win.
  const leakyHostEnv = ({ env }) => ({ ...env, CLAUDE_CODE_OAUTH_TOKEN: "leaked-by-host-env", CLAUDE_CONFIG_DIR: world.owner.claudeProfile, CODEX_HOME: world.owner.codexHome });
  const roots = [];
  const run = await runTriggerTest({
    corpus: world.corpusFile, plugins: world.plugins, env: world.owner.env, out: world.out, codexAuth: "api-key",
    machine: { trigger: { codex_keychain_service: "invented-codex-service" } },
    probes: {
      ...world.probes,
      hostEnv: leakyHostEnv,
      readSecret: ({ service }) => (service === "invented-codex-service" ? "codex-key-from-keychain-0000" : null),
      makeTrialRoot: (host) => { const dir = makeTempDir(`harness-kit-trial-${host}-`); roots.push(dir); return dir; },
    },
  });
  assert.equal(run.exit_code, 1); // 2 confirmed cases < 40; the environment is what this test checks
  assert.deepEqual(run.summary.hosts.map((host) => [host.host, host.pass]), [["claude", 2], ["codex", 2]]);
  const childEnvs = [...world.fake.calls.map((call) => ({ host: call.host, env: call.env, preflight: call.env.ANTHROPIC_API_KEY === PREFLIGHT_KEY })), ...world.cli.calls.map((call) => ({ host: "codex", env: call.env }))];
  assert.equal(childEnvs.length, 1 + 2 + 2 + 1 + 4 + 1); // pre-flight, 2 Claude cases, 2 Codex cases, marketplace add, 4 plugin adds, plugin list
  const forbidden = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDECODE",
    "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SSE_PORT", "CLAUDE_SESSION_ID", "CODEX_THREAD_ID", "SUPER_OUTER_ACTIVATION_ID", "OPENAI_API_KEY", "GH_TOKEN",
    "HARNESS_KIT_DATA_HOME", "HARNESS_KIT_CONFIG_HOME"];
  for (const { host, env, preflight } of childEnvs) {
    for (const name of forbidden) assert.equal(env[name], undefined, `${host} child got ${name}`);
    const root = roots.find((dir) => env.HOME.startsWith(`${dir}/`));
    assert.ok(root, `${host} HOME ${env.HOME} is not inside a trial`);
    assert.ok(!env.HOME.startsWith(world.owner.home));
    assert.equal(env.SUPER_OUTER_JEV, "off");
    for (const name of ["SUPER_OUTER_STATE_DIR", "SUPER_OUTER_CONFIG_DIR", "SUPER_OUTER_DATA_DIR"]) assert.ok(env[name].startsWith(`${root}/`), `${name} outside the trial`);
    if (host === "claude") {
      assert.ok(env.CLAUDE_CONFIG_DIR.startsWith(`${root}/`));
      assert.equal(env.CODEX_HOME, undefined);
      assert.equal(env.CODEX_API_KEY, undefined);
      assert.equal(env.ANTHROPIC_API_KEY, preflight ? PREFLIGHT_KEY : "sk-ant-test-claude-arm-key-0000000000");
    } else {
      assert.ok(env.CODEX_HOME.startsWith(`${root}/`));
      assert.equal(env.CLAUDE_CONFIG_DIR, undefined);
      assert.equal(env.ANTHROPIC_API_KEY, undefined);
      assert.equal(env.CODEX_API_KEY, "codex-key-from-keychain-0000");
    }
  }
  assert.deepEqual(diffTrees(before, snapshotTree(world.owner.home)).filter(outsideKitData), []);
  for (const dir of roots) assert.ok(!fs.existsSync(dir), `trial ${dir} was left behind`);
});

test("T9: a Codex child that keeps streaming after a SKILL.md read gets SIGTERM within 2 s; one that ignores it gets SIGKILL after the grace", { timeout: 20_000 }, async () => {
  const trial = { host: "codex", home: "/tmp/t9/home", profile: "/tmp/t9/home/.codex", cwd: "/tmp/t9/cwd", env: {}, pluginDirs: [], roots: [], executable: "codex", hostVersion: "0.169.0" };
  const skillFile = "/tmp/t9/home/.codex/plugins/cache/harness-kit-trial/shva/0.62.0/skills/meditate/SKILL.md";
  const testCase = makeCase({ expect: ["shva", "meditate"] });
  const streaming = (options = {}) => fakeSpawnHost(() => new FakeChild({
    lines: [codex.threadStarted(), codex.turnStarted(), codex.agentMessage("Invented preamble: reading the skill."), codex.readFile(skillFile)],
    intervalMs: 5,
    keepStreaming: (i) => JSON.stringify(codex.reasoning(`invented thought ${i}`)),
    ...options,
  }));
  const soft = streaming();
  const result = await runOneCase({ trial, testCase, limits: { timeout_ms: 5_000 }, probes: { spawnHost: soft.spawnHost }, runId: "T-mj2kaa01-0badc0de" });
  const child = soft.calls[0].child;
  const readAt = child.written.find((entry) => entry.line.includes("SKILL.md")).at;
  assert.equal(child.signals[0].signal, "SIGTERM");
  assert.ok(child.signals[0].at - readAt < 2_000, `SIGTERM ${child.signals[0].at - readAt} ms after the read`);
  assert.equal(result.stopped_by, "routed");
  assert.equal(result.outcome, "pass");
  assert.deepEqual([result.routed.plugin, result.routed.skill], ["shva", "meditate"]);
  assert.equal(result.cost.source, "unknown");

  const stubborn = streaming({ ignoreSigterm: true });
  await runOneCase({ trial, testCase, limits: { timeout_ms: 5_000, kill_grace_ms: 150 }, probes: { spawnHost: stubborn.spawnHost }, runId: "T-mj2kaa01-0badc0de" });
  const signals = stubborn.calls[0].child.signals;
  assert.deepEqual(signals.map((entry) => entry.signal), ["SIGTERM", "SIGKILL"]);
  assert.ok(signals[1].at - signals[0].at >= 140, `SIGKILL after ${signals[1].at - signals[0].at} ms`);
});

test("Codex stops: 8 tool items, the timeout, and (only when asked) the first completed message", { timeout: 20_000 }, async () => {
  const trial = { host: "codex", home: "/tmp/tc/home", profile: "/tmp/tc/home/.codex", cwd: "/tmp/tc/cwd", env: {}, pluginDirs: [], roots: [], executable: "codex", hostVersion: null };
  const testCase = makeCase({ expect: ["shva", "meditate"] });
  const busy = fakeSpawnHost(() => new FakeChild({ lines: [codex.threadStarted(), codex.turnStarted()], keepStreaming: (i) => JSON.stringify(codex.command(`ls invented-${i}`, { id: `cmd-${i}` })), keepIntervalMs: 5 }));
  const limited = await runOneCase({ trial, testCase, limits: { timeout_ms: 5_000 }, probes: { spawnHost: busy.spawnHost }, runId: "T-mj2kaa01-0badc0de" });
  assert.equal(limited.stopped_by, "item-limit");
  assert.equal(limited.outcome, "miss");
  const silent = fakeSpawnHost(() => new FakeChild({ lines: [], keepStreaming: () => "", keepIntervalMs: 10 }));
  const timedOut = await runOneCase({ trial, testCase, limits: { timeout_ms: 200, kill_grace_ms: 50 }, probes: { spawnHost: silent.spawnHost }, runId: "T-mj2kaa01-0badc0de" });
  assert.equal(timedOut.stopped_by, "timeout");
  assert.equal(timedOut.outcome, "error");
  assert.match(timedOut.error, /no output within/);
  const skillFile = "/tmp/tc/home/.codex/plugins/cache/harness-kit-trial/shva/0.62.0/skills/meditate/SKILL.md";
  const preamble = () => fakeSpawnHost(() => new FakeChild({ lines: [codex.threadStarted(), codex.turnStarted(), codex.agentMessage("Invented preamble."), codex.readFile(skillFile), codex.agentMessage("done"), codex.turnCompleted()] }));
  const byDefault = await runOneCase({ trial, testCase, probes: { spawnHost: preamble().spawnHost }, runId: "T-mj2kaa01-0badc0de" });
  assert.equal(byDefault.outcome, "pass");
  const designRule = await runOneCase({ trial, testCase, limits: { stop_at_message: true }, probes: { spawnHost: preamble().spawnHost }, runId: "T-mj2kaa01-0badc0de" });
  assert.equal(designRule.stopped_by, "turn-ended");
  assert.equal(designRule.outcome, "miss");
  const missing = fakeSpawnHost(() => new FakeChild({ spawnError: "codex" }));
  const notStarted = await runOneCase({ trial, testCase, probes: { spawnHost: missing.spawnHost }, runId: "T-mj2kaa01-0badc0de" });
  assert.equal(notStarted.outcome, "error");
  assert.match(notStarted.error, /could not start Codex: ENOENT/);
});

test("B4-N2: a child that keeps its pipes open after SIGKILL is let go one grace later; a routing seen first still counts, none is an error", { timeout: 20_000 }, async () => {
  const trial = { host: "codex", home: "/tmp/n2/home", profile: "/tmp/n2/home/.codex", cwd: "/tmp/n2/cwd", env: {}, pluginDirs: [], roots: [], executable: "codex", hostVersion: null };
  const skillFile = "/tmp/n2/home/.codex/plugins/cache/harness-kit-trial/shva/0.62.0/skills/meditate/SKILL.md";
  const testCase = makeCase({ expect: ["shva", "meditate"] });
  const grace = 150;
  const undying = (lines) => fakeSpawnHost(() => new FakeChild({ lines, ignoreSigkill: true, keepStreaming: (i) => JSON.stringify(codex.reasoning(`invented thought ${i}`)), keepIntervalMs: 10 }));

  const routed = undying([codex.threadStarted(), codex.turnStarted(), codex.readFile(skillFile)]);
  const started = Date.now();
  const result = await runOneCase({ trial, testCase, limits: { timeout_ms: 5_000, kill_grace_ms: grace }, probes: { spawnHost: routed.spawnHost }, runId: "T-mj2kaa01-0badc0de" });
  const elapsed = Date.now() - started;
  const child = routed.calls[0].child;
  assert.deepEqual(child.signals.map((entry) => entry.signal), ["SIGTERM", "SIGKILL"]);
  assert.ok(child.stdout.destroyed, "the pipe is closed on the reader's side");
  assert.ok(elapsed >= 2 * grace - 20 && elapsed < 2_000, `let go after ${elapsed} ms`);
  assert.equal(result.stopped_by, "routed");
  assert.equal(result.outcome, "pass");
  assert.equal(result.error, null);

  // Stopped at 8 tool items with no skill, then never exits: not a miss but a host run that failed.
  const busy = fakeSpawnHost(() => new FakeChild({ lines: [codex.threadStarted(), codex.turnStarted()], ignoreSigkill: true, keepStreaming: (i) => JSON.stringify(codex.command(`ls invented-${i}`, { id: `cmd-${i}` })), keepIntervalMs: 5 }));
  const stuck = await runOneCase({ trial, testCase, limits: { timeout_ms: 5_000, kill_grace_ms: grace }, probes: { spawnHost: busy.spawnHost }, runId: "T-mj2kaa01-0badc0de" });
  assert.equal(stuck.stopped_by, "item-limit");
  assert.equal(stuck.outcome, "error");
  assert.equal(stuck.error, "Codex did not exit after SIGKILL");

  // A timeout keeps its own error.
  const silent = undying([codex.threadStarted(), codex.turnStarted()]);
  const timedOut = await runOneCase({ trial, testCase, limits: { timeout_ms: 100, kill_grace_ms: grace }, probes: { spawnHost: silent.spawnHost }, runId: "T-mj2kaa01-0badc0de" });
  assert.equal(timedOut.stopped_by, "timeout");
  assert.equal(timedOut.outcome, "error");
  assert.match(timedOut.error, /^no answer within/);
});

test("runOneCase on its own (the doctor's live probe): installed plugins, no --plugin-dir, a run id of its own, a schema-valid result", async () => {
  const trial = { host: "claude", home: "/tmp/live/home", profile: "/tmp/live/home/.claude", cwd: "/tmp/live/project", env: { HOME: "/tmp/live/home" }, pluginDirs: [], roots: [], executable: "/fake/bin/claude", hostVersion: null };
  const fake = fakeSpawnHost(() => ({ lines: claudeCaseEvents({ routeTo: "super-outer:super-outer", cost: 0.04 }) }));
  const testCase = makeCase({ expect: ["super-outer", "super-outer"] });
  const result = await runOneCase({ trial, testCase, probes: { spawnHost: fake.spawnHost } });
  assert.match(result.run_id, /^T-[a-z0-9]{6,12}-[a-f0-9]{8}$/);
  assert.equal(result.outcome, "pass");
  assert.equal(result.stopped_by, "max-turns");
  assert.deepEqual(result.cost, { usd: 0.04, source: "reported" });
  assert.equal(result.host_version, "2.1.345");
  assert.ok(!fake.calls[0].args.includes("--plugin-dir"));
  assert.equal(fake.calls[0].cwd, "/tmp/live/project");
  assert.equal(fake.calls[0].args.at(-1), "--no-session-persistence");
});

test("T10: a 45-case run in both hosts on fakes gives a schema-valid summary with pass rate, takeover list and confusion matrix; no prompt is written", async () => {
  const plan = [];
  const add = (count, expect, route, extra = {}) => { for (let i = 0; i < count; i += 1) plan.push({ expect, route, ...extra }); };
  add(12, ["super-outer", "super-outer"], "super-outer:super-outer", { tags: ["software"] });
  add(10, ["shva", "make-worksheet"], "shva:make-worksheet");
  add(8, ["super-writer", "super-writer"], "super-writer:super-writer");
  add(6, ["super-design", "build-dashboard"], "super-design:build-dashboard");
  add(4, null, null);
  add(2, ["shva", "meditate"], null);                                                 // miss
  add(1, ["super-design", "build-dashboard"], "super-design:super-design");           // wrong
  add(1, ["super-outer", "super-outer"], "shva:make-worksheet", { tags: ["software"] }); // takeover
  add(1, ["super-writer", "super-writer"], "error");                                  // error
  assert.equal(plan.length, 45);
  const cases = plan.map((step, i) => makeCase({ id: `tc-t10-${String(i).padStart(2, "0")}`, expect: step.expect, tags: step.tags }));
  const planById = new Map(cases.map((testCase, i) => [testCase.id, plan[i]]));
  const world = makeWorld({ cases, plan: (testCase) => { const step = planById.get(testCase.id); return step.route === "error" ? { error: true } : { route: step.route, cost: 0.02 }; } });
  const run = await runTriggerTest({ corpus: world.corpusFile, plugins: world.plugins, env: world.owner.env, out: world.out, probes: world.probes, codexAuth: "copy" });

  assertValid("trigger-result", run.summary, { ref: "#/$defs/summary" });
  assert.equal(run.summary.corpus.cases, 45);
  assert.equal(run.summary.corpus.unconfirmed_labels, 0);
  assert.equal(run.summary.settings.claude_tools, "Skill");
  assert.equal(run.summary.settings.codex_hook_trust_bypassed, true);
  assert.equal(run.summary.settings.codex_auth, "copy");
  assert.deepEqual(run.summary.plugins.map((plugin) => `${plugin.host}:${plugin.id}@${plugin.version}`).sort(), [
    "claude:shva@0.62.0", "claude:super-design@0.4.0", "claude:super-outer@7.0.0", "claude:super-writer@0.5.0",
    "codex:shva@0.62.0", "codex:super-design@0.4.0", "codex:super-outer@7.0.0", "codex:super-writer@0.5.0",
  ]);
  for (const host of run.summary.hosts) {
    assert.deepEqual([host.cases, host.scored, host.pass, host.miss, host.wrong, host.takeover, host.error], [45, 44, 40, 2, 1, 1, 1], host.host);
    assert.equal(host.pass_rate, round4(40 / 44));
    assert.deepEqual(host.takeovers, [{ case_id: "tc-t10-43", routed: "shva:make-worksheet", expected: "super-outer:super-outer" }]);
    assert.deepEqual(host.confusion, {
      "super-outer": { "super-outer": 12, shva: 1 },
      shva: { shva: 10, none: 2 },
      "super-writer": { "super-writer": 8 },
      "super-design": { "super-design": 7 },
      none: { none: 4 },
    });
    assert.equal(host.stopped_early, false);
  }
  assert.equal(run.summary.hosts[0].cost_usd, 0.88);
  assert.equal(run.summary.hosts[1].cost_usd, null);
  assert.equal(run.summary.gate_met, false);
  assert.equal(run.exit_code, 1);
  assert.deepEqual(run.summary.gate_problems, [
    "Claude Code: 1 takeover (allowed 0): tc-t10-43 -> shva:make-worksheet.",
    "Codex: 1 takeover (allowed 0): tc-t10-43 -> shva:make-worksheet.",
  ]);

  const written = readJsonl(path.join(run.run_dir, "results.jsonl"));
  assert.equal(written.bad_lines.length, 0);
  assert.equal(written.entries.length, 90);
  for (const entry of written.entries) assertValid("trigger-result", entry, { ref: "#/$defs/case" });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(run.run_dir, "summary.json"), "utf8")), run.summary);
  for (const file of fs.readdirSync(run.run_dir)) {
    const text = fs.readFileSync(path.join(run.run_dir, file), "utf8");
    for (const testCase of cases) assert.ok(!text.includes(testCase.prompt), `${file} holds a prompt`);
    assert.equal(fs.statSync(path.join(run.run_dir, file)).mode & 0o777, 0o600, file);
  }
  assert.equal(fs.statSync(run.run_dir).mode & 0o777, 0o700);
  const ledger = readJsonl(path.join(world.owner.dataHome, "harness-kit", "reviews", "ledger.jsonl")).entries;
  assert.equal(ledger.length, 2);
  for (const line of ledger) {
    assertValid("ledger-line", line);
    assert.equal(line.kind, "trigger");
    assert.equal(line.check, "trigger-test");
    assert.deepEqual(line.trigger, { run_id: run.summary.run_id, cases: 45, pass_rate: round4(40 / 44), takeovers: 1, gate_met: false });
    assert.equal(line.refs.report, path.join(run.run_dir, "summary.json"));
  }
});

test("T11: Codex copy auth: a sign-in refreshed during the run gives the owner notice; the owner's auth file is never written", async () => {
  const cases = [makeCase({ expect: ["shva", "meditate"] }), makeCase({ expect: ["shva", "make-worksheet"] })];
  const modes = [];
  const refreshing = makeWorld({
    cases,
    hostVars: true,
    codexChild: ({ testCase, env }) => {
      const copy = path.join(env.CODEX_HOME, "auth.json");
      modes.push(fs.statSync(copy).mode & 0o777);
      fs.writeFileSync(copy, JSON.stringify({ tokens: { refresh_token: `rotated-${testCase.id}` } }));
      return { lines: codexCaseEvents({ skillFile: cacheSkillFile(env, testCase.expect.plugin, testCase.expect.skill) }) };
    },
  });
  const ownerAuth = path.join(refreshing.owner.codexHome, "auth.json");
  const before = snapshotTree(refreshing.owner.home);
  const bytes = fs.readFileSync(ownerAuth);
  const run = await runTriggerTest({ corpus: refreshing.corpusFile, hosts: ["codex"], plugins: refreshing.plugins, env: refreshing.owner.env, out: refreshing.out, probes: refreshing.probes, codexAuth: "copy" });
  assert.deepEqual(run.notices, [CODEX_SIGN_IN_NOTICE]);
  assert.equal(run.summary.hosts[0].pass, 2);
  assert.ok(modes.length >= 1 && modes[0] === 0o600, `copy mode ${modes[0]?.toString(8)}`);
  assert.deepEqual(fs.readFileSync(ownerAuth), bytes);
  assert.deepEqual(diffTrees(before, snapshotTree(refreshing.owner.home)).filter(outsideKitData), []);

  const quiet = makeWorld({ cases, hostVars: true });
  const calm = await runTriggerTest({ corpus: quiet.corpusFile, hosts: ["codex"], plugins: quiet.plugins, env: quiet.owner.env, out: quiet.out, probes: quiet.probes, codexAuth: "copy" });
  assert.deepEqual(calm.notices, []);
});

test("B4-N4: stale trial folders are swept: a dead marker or an unmarked day-old home goes; a live run's folder and anything else stays", () => {
  const tmp = makeTempDir("harness-kit-sweep-");
  const make = (name, { marker, home = true, auth = false, ageMs = 0 } = {}) => {
    const dir = path.join(tmp, name);
    fs.mkdirSync(dir);
    if (home) fs.mkdirSync(path.join(dir, "home", ".codex"), { recursive: true });
    if (auth) fs.writeFileSync(path.join(dir, "home", ".codex", "auth.json"), JSON.stringify({ tokens: { refresh_token: "invented" } }));
    if (marker) fs.writeFileSync(path.join(dir, trigger.TRIAL_MARKER), JSON.stringify(marker));
    if (ageMs && home) { const then = new Date(Date.now() - ageMs); fs.utimesSync(path.join(dir, "home"), then, then); }
    return dir;
  };
  const deadPid = spawnSync(process.execPath, ["-e", ""]).pid;
  const dead = make(`${trigger.TRIAL_PREFIX}dead`, { marker: { pid: deadPid }, auth: true });
  const live = make(`${trigger.TRIAL_PREFIX}live`, { marker: { pid: process.pid }, auth: true });
  const fresh = make(`${trigger.TRIAL_PREFIX}fresh`);
  const old = make(`${trigger.TRIAL_PREFIX}old`, { ageMs: 2 * 24 * 60 * 60 * 1000, auth: true });
  const other = make("not-a-trial", { marker: { pid: deadPid } });
  fs.writeFileSync(path.join(tmp, `${trigger.TRIAL_PREFIX}file`), "x");
  fs.symlinkSync(other, path.join(tmp, `${trigger.TRIAL_PREFIX}link`));
  const removed = trigger.sweepStaleTrials({ dir: tmp });
  assert.deepEqual(removed.sort(), [dead, old].sort());
  for (const kept of [live, fresh, other, path.join(tmp, `${trigger.TRIAL_PREFIX}file`), path.join(tmp, `${trigger.TRIAL_PREFIX}link`)]) assert.ok(fs.existsSync(kept), kept);
  assert.deepEqual(trigger.sweepStaleTrials({ dir: path.join(tmp, "missing") }), []);
});

test("B4-N4: each trial folder names its process, and a run sweeps a dead run's folder (with its sign-in copy) before it starts", async () => {
  const world = makeWorld({ cases: [makeCase({ expect: ["shva", "meditate"] })], extraEnv: { CODEX_API_KEY: "codex-key-from-env-0000" } });
  const deadPid = spawnSync(process.execPath, ["-e", ""]).pid;
  const leftover = path.join(world.owner.env.TMPDIR, `${trigger.TRIAL_PREFIX}leftover`);
  fs.mkdirSync(path.join(leftover, "home", ".codex"), { recursive: true });
  fs.writeFileSync(path.join(leftover, "home", ".codex", "auth.json"), "{}");
  fs.writeFileSync(path.join(leftover, trigger.TRIAL_MARKER), JSON.stringify({ pid: deadPid }));
  const markers = [];
  const logged = [];
  const run = await runTriggerTest({ corpus: world.corpusFile, hosts: ["codex"], plugins: world.plugins, env: world.owner.env, out: world.out, log: (line) => logged.push(line),
    probes: { ...world.probes, makeTrialRoot: (host) => { const dir = makeTempDir(`${trigger.TRIAL_PREFIX}${host}-`); markers.push(path.join(dir, trigger.TRIAL_MARKER)); return dir; },
      spawnHost: (...args) => { markers.push(JSON.parse(fs.readFileSync(markers[0], "utf8"))); return world.probes.spawnHost(...args); } } });
  assert.equal(run.summary.hosts[0].pass, 1);
  assert.ok(!fs.existsSync(leftover), "the dead run's folder is gone");
  assert.ok(logged.includes("removed 1 trial folder left by an interrupted run"), logged.join(" | "));
  assert.equal(markers[1].pid, process.pid, "the live trial names this process");
});

test("B4-N4: an interrupt mid-run stops the host child, removes the trial folder (and its sign-in copy) before the signal goes on, and starts no other case", { timeout: 20_000 }, async () => {
  const cases = Array.from({ length: 3 }, (_, i) => makeCase({ id: `tc-int-${i}`, expect: ["shva", "meditate"] }));
  const signals = new EventEmitter();
  const reraised = [];
  let root = null;
  let interruptedChild = null;
  const world = makeWorld({
    cases,
    codexChild: ({ testCase, env }) => {
      if (testCase.id !== "tc-int-1") return { lines: codexCaseEvents({ skillFile: cacheSkillFile(env, "shva", "meditate") }) };
      return new FakeChild({
        lines: [codex.threadStarted(), codex.turnStarted()], intervalMs: 5, keepStreaming: (i) => JSON.stringify(codex.reasoning(`invented thought ${i}`)), keepIntervalMs: 5,
        onLine: (line, child) => { if (!interruptedChild) { interruptedChild = child; signals.emit("SIGTERM"); } },
      });
    },
  });
  const run = await runTriggerTest({
    corpus: world.corpusFile, plugins: world.plugins, env: world.owner.env, out: world.out, codexAuth: "copy", concurrency: 1, hosts: ["codex", "claude"],
    probes: {
      ...world.probes, signals,
      makeTrialRoot: (host) => (root = makeTempDir(`${trigger.TRIAL_PREFIX}${host}-`)),
      reraise: (signal) => reraised.push({ signal, rootLeft: fs.existsSync(root), authLeft: fs.existsSync(path.join(root, "home", ".codex", "auth.json")) }),
    },
  });
  assert.deepEqual(reraised, [{ signal: "SIGTERM", rootLeft: false, authLeft: false }]);
  assert.deepEqual(interruptedChild.signals.map((entry) => entry.signal), ["SIGKILL"]);
  assert.deepEqual(caseCalls(world.fake).map((call) => call.host), ["codex", "codex"], "no case starts after the interrupt, in this arm or the next");
  assert.deepEqual(run.results.map((result) => result.case_id), ["tc-int-0"]);
  assert.match(run.summary.gate_problems.join(" | "), /Codex: stopped early \(the run was interrupted\) after 1 of 3 cases/);
  assert.match(run.summary.gate_problems.join(" | "), /Claude Code: stopped before the first case \(the run was interrupted \(SIGTERM\)\)/);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) assert.equal(signals.listenerCount(signal), 0, signal);

  // A run that is not interrupted leaves no listener behind either.
  const quiet = makeWorld({ cases: cases.slice(0, 1) });
  const calm = new EventEmitter();
  await runTriggerTest({ corpus: quiet.corpusFile, hosts: ["claude"], plugins: quiet.plugins, env: quiet.owner.env, out: quiet.out, probes: { ...quiet.probes, signals: calm, reraise: () => assert.fail("no signal") } });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) assert.equal(calm.listenerCount(signal), 0, signal);
});

/* ------------------------------------------------------------------ */
/* Run edges                                                            */
/* ------------------------------------------------------------------ */

test("a requested host that is not installed: exit 4, nothing spawned, a summary saying so", async () => {
  const cases = [makeCase({ expect: ["shva", "meditate"] })];
  const world = makeWorld({ cases, findExecutable: (host) => (host === "claude" ? "/fake/bin/claude" : null) });
  const run = await runTriggerTest({ corpus: world.corpusFile, plugins: world.plugins, env: world.owner.env, out: world.out, probes: world.probes });
  assert.equal(run.exit_code, 4);
  assert.equal(run.summary.exit_code, 4);
  assert.equal(world.fake.calls.length + world.cli.calls.length, 0);
  assert.ok(run.summary.gate_problems.includes("Codex: not run (Codex was not found)."));
  assert.ok(fs.existsSync(path.join(run.run_dir, "summary.json")));
});

test("no Anthropic key: the Claude Code arm is skipped with 'no key' and the gate fails; no Codex sign-in to copy does the same", async () => {
  const cases = [makeCase({ expect: ["shva", "meditate"] })];
  const world = makeWorld({ cases });
  const env = { ...world.owner.env };
  delete env.ANTHROPIC_API_KEY;
  fs.rmSync(path.join(world.owner.codexHome, "auth.json"));
  const run = await runTriggerTest({ corpus: world.corpusFile, plugins: world.plugins, env, out: world.out, probes: world.probes, codexAuth: "copy" });
  assert.equal(run.exit_code, 1);
  assert.equal(world.fake.calls.length, 0);
  assert.ok(run.summary.gate_problems.some((problem) => /^Claude Code: not run \(no key/.test(problem)));
  assert.ok(run.summary.gate_problems.includes("Codex: not run (no Codex sign-in to copy)."));
  const ledger = readJsonl(path.join(world.owner.dataHome, "harness-kit", "reviews", "ledger.jsonl")).entries;
  assert.deepEqual(ledger.map((line) => line.outcome), ["environment-blocked", "environment-blocked"]);
  // Each blocked arm is filed as an environment report, and its ledger line names that fingerprint (DESIGN.md §9).
  assert.ok(ledger.every((line) => Array.isArray(line.env_reports) && line.env_reports.length === 1 && /^E-[a-f0-9]{16}$/.test(line.env_reports[0])));
  const reports = readJsonl(path.join(world.owner.dataHome, "harness-kit", "env", "reports.jsonl")).entries;
  assert.deepEqual(reports.map((report) => [report.kind, report.subject, report.host]), [["dead-key", "ANTHROPIC_API_KEY", "claude"], ["auth", "Codex sign-in", "codex"]]);
  assert.deepEqual(ledger.map((line) => line.env_reports[0]), reports.map((report) => report.fingerprint));
});

test("a corpus with a problem is refused before anything runs; bad hosts and plugins are usage errors", async () => {
  const world = makeWorld({ cases: [makeCase({ expect: ["shva", "meditate"] })] });
  await assert.rejects(runTriggerTest({ corpus: path.join(FIXTURES, "corpus-planted-problems.jsonl"), plugins: world.plugins, env: world.owner.env, out: world.out, probes: world.probes }),
    (error) => error.code === "corpus-invalid" && error.exit === 1 && error.details.length === 6);
  await assert.rejects(runTriggerTest({ corpus: world.corpusFile, hosts: ["cursor"], plugins: world.plugins, env: world.owner.env, out: world.out, probes: world.probes }), (error) => error.exit === 2);
  await assert.rejects(runTriggerTest({ corpus: world.corpusFile, plugins: [{ id: "shva", dir: "/nonexistent" }], env: world.owner.env, out: world.out, probes: world.probes }), { code: "plugin-dir-missing" });
  await assert.rejects(runTriggerTest({ corpus: world.corpusFile, plugins: [], env: world.owner.env, out: world.out, probes: world.probes }), { code: "no-plugins" });
  assert.equal(world.fake.calls.length, 0);
});

test("the public lane loads one plugin: cases for other plugins pass when they route to none of the loaded ones; labels need no confirmation", async () => {
  const cases = [
    makeCase({ expect: ["super-writer", "super-writer"], confirmed: false }),
    makeCase({ expect: ["super-outer", "super-outer"], confirmed: false }),
    makeCase({ expect: ["shva", "make-worksheet"], confirmed: false }),
  ];
  const plugins = makePlugins(["super-writer"]);
  const routeOther = makeWorld({ cases, plugins, plan: (testCase) => ({ route: testCase.expect.plugin === "super-writer" ? "super-writer:super-writer" : null }) });
  const run = await runTriggerTest({ corpus: routeOther.corpusFile, hosts: ["claude"], plugins, env: routeOther.owner.env, out: routeOther.out, probes: routeOther.probes, onlyLoaded: true });
  assert.equal(run.exit_code, 0, run.summary.gate_problems.join(" | "));
  assert.equal(run.summary.hosts[0].pass, 3);
  const grab = makeWorld({ cases, plugins, plan: () => ({ route: "super-writer:super-writer" }) });
  const grabbed = await runTriggerTest({ corpus: grab.corpusFile, hosts: ["claude"], plugins, env: grab.owner.env, out: grab.out, probes: grab.probes, onlyLoaded: true });
  assert.equal(grabbed.summary.hosts[0].takeover, 2);
  assert.equal(grabbed.exit_code, 1);
  const ledger = readJsonl(path.join(grab.owner.dataHome, "harness-kit", "reviews", "ledger.jsonl")).entries;
  assert.equal(ledger[0].check, "trigger-test:public");
});

test("calibration: when the default tool set agrees on fewer than 9 of 10, calibration.json switches later runs to it", async () => {
  const cases = Array.from({ length: 10 }, () => makeCase({ expect: ["shva", "meditate"] }));
  const world = makeWorld({
    cases,
    plan: (testCase, { args }) => {
      const full = args[args.indexOf("--tools") + 1] === "default";
      const index = cases.indexOf(testCase);
      return { route: full && index < 2 ? "super-writer:super-writer" : "shva:meditate", cost: 0.01 };
    },
  });
  const run = await runTriggerTest({ corpus: world.corpusFile, hosts: ["claude"], plugins: world.plugins, env: world.owner.env, out: world.out, probes: world.probes, calibrate: true });
  assert.equal(run.calibration.of, 10);
  assert.equal(run.calibration.agreed, 8);
  assert.equal(run.calibration.claude_tools, "default");
  assert.equal(run.results.length, 10, "calibration runs are not scored");
  assert.equal(JSON.parse(fs.readFileSync(path.join(world.owner.dataHome, "harness-kit", "trigger", "calibration.json"), "utf8")).claude_tools, "default");
  const defaultToolCalls = caseCalls(world.fake).filter((call) => call.args.includes("default"));
  assert.equal(defaultToolCalls.length, 10);
  for (const call of defaultToolCalls) assert.deepEqual(call.args.slice(call.args.indexOf("--tools"), call.args.indexOf("--tools") + 4), ["--tools", "default", "--permission-prompts", "none"]);

  world.fake.calls.length = 0;
  const next = await runTriggerTest({ corpus: world.corpusFile, hosts: ["claude"], plugins: world.plugins, env: world.owner.env, out: world.out, probes: world.probes });
  assert.equal(next.summary.settings.claude_tools, "default");
  assert.ok(caseCalls(world.fake).every((call) => call.args.includes("default")));
});

test("the owner-instructions arm is reported apart from the clean arm", async () => {
  const cases = [makeCase({ expect: ["shva", "meditate"] })];
  const world = makeWorld({ cases });
  fs.writeFileSync(path.join(world.owner.home, "OWNER-CLAUDE.md"), "# invented\n");
  const run = await runTriggerTest({
    corpus: world.corpusFile, hosts: ["claude"], plugins: world.plugins, env: world.owner.env, out: world.out, probes: world.probes,
    ownerInstructions: true, machine: { trigger: { owner_instructions: { claude: "~/OWNER-CLAUDE.md" } } },
  });
  assert.equal(run.summary.settings.owner_instructions, true);
  const ledger = readJsonl(path.join(world.owner.dataHome, "harness-kit", "reviews", "ledger.jsonl")).entries;
  assert.equal(ledger[0].check, "trigger-test:owner-instructions");
});

test("with HARNESS_KIT_TEST=1 a run refuses to write results under the real home", async () => {
  const world = makeWorld({ cases: [makeCase({ expect: ["shva", "meditate"] })] });
  await assert.rejects(runTriggerTest({ corpus: world.corpusFile, plugins: world.plugins, env: world.owner.env, out: path.join(os.homedir(), ".harness-kit-test-should-not-exist"), probes: world.probes }),
    { code: "real-home-refused" });
  assert.ok(!fs.existsSync(path.join(os.homedir(), ".harness-kit-test-should-not-exist")));
});

/* ------------------------------------------------------------------ */
/* kit 1.0.4: clean trials (C1-K1, C1-K2) and small fixes               */
/* ------------------------------------------------------------------ */

const OWNER_PASSWD_HOME = (() => { try { return os.userInfo().homedir; } catch { return os.homedir(); } })();

test("C1-K1: every Codex case runs with the account's apps and remote plugins switched off", () => {
  const args = codexArgs({ prompt: "Invented prompt text", cwd: "/t/cwd" });
  assert.deepEqual(args.slice(0, 11), ["exec", "--json", "--skip-git-repo-check", "--ephemeral", "-s", "read-only", "--dangerously-bypass-hook-trust", "--disable", "apps", "--disable", "remote_plugin"]);
  assert.deepEqual([...trigger.CODEX_DISABLED_FEATURES], ["apps", "remote_plugin"]);
  assert.equal(args.at(-1), "Invented prompt text");
});

test("C1-K1: the Codex pre-flight lists the trial's plugins with the same features off, and refuses the arm when a plugin not under test would load", async () => {
  const cases = [makeCase({ expect: ["shva", "meditate"] }), makeCase({ expect: ["super-writer", "super-writer"] })];
  const account = [{ name: "write-like-me", marketplace: "openai-curated-remote" }];

  // Codex honours --disable remote_plugin: the account's plugins stay out, the arm runs.
  const clean = makeWorld({ cases, accountPlugins: account, extraEnv: { CODEX_API_KEY: "codex-key-from-env-0000" } });
  const ran = await runTriggerTest({ corpus: clean.corpusFile, hosts: ["codex"], plugins: clean.plugins, env: clean.owner.env, out: clean.out, probes: clean.probes });
  assert.equal(ran.summary.hosts[0].pass, 2, ran.summary.gate_problems.join(" | "));
  const list = clean.cli.calls.find((call) => call.args[0] === "plugin" && call.args[1] === "list");
  assert.ok(list, "codex plugin list ran in the trial home");
  assert.deepEqual(list.args, ["plugin", "list", "--json", "--disable", "apps", "--disable", "remote_plugin"]);
  assert.ok(list.env.CODEX_HOME.includes(trigger.TRIAL_PREFIX), "listed in the trial's CODEX_HOME, never the owner's");
  for (const call of caseCalls(clean.fake)) assert.deepEqual(call.args.slice(7, 11), ["--disable", "apps", "--disable", "remote_plugin"]);
  assert.deepEqual(ran.summary.settings.codex_features_off, ["apps", "remote_plugin"]);

  // A Codex that still lists an account plugin: nothing runs, and the summary says why.
  const leaky = makeWorld({ cases, extraEnv: { CODEX_API_KEY: "codex-key-from-env-0000" } });
  const leakyCli = fakeCodexCli({ accountPlugins: account, ignoresDisable: true });
  const refused = await runTriggerTest({ corpus: leaky.corpusFile, hosts: ["codex"], plugins: leaky.plugins, env: leaky.owner.env, out: leaky.out, probes: { ...leaky.probes, hostCli: leakyCli.hostCli } });
  assert.equal(caseCalls(leaky.fake).length, 0, "no prompt reached Codex");
  assert.equal(refused.exit_code, 1);
  assert.match(refused.summary.gate_problems.join(" | "), /Codex: stopped before the first case \(pre-flight: Codex would also load write-like-me@openai-curated-remote, which is not under test/);

  // A list that cannot be read is a refusal too, never a pass.
  const blind = makeWorld({ cases, extraEnv: { CODEX_API_KEY: "codex-key-from-env-0000" } });
  const blindCli = fakeCodexCli({ listOutput: "not json" });
  const unknown = await runTriggerTest({ corpus: blind.corpusFile, hosts: ["codex"], plugins: blind.plugins, env: blind.owner.env, out: blind.out, probes: { ...blind.probes, hostCli: blindCli.hostCli } });
  assert.equal(caseCalls(blind.fake).length, 0);
  assert.match(unknown.summary.gate_problems.join(" | "), /Codex: stopped before the first case \(.*plugin list/);
});

test("C1-K2: on macOS the Claude Code trial starts under sandbox-exec, which hides the owner's skill, command and agent folders; elsewhere the fresh home is the isolation", async () => {
  const owner = makeTempHome();
  const fakeSandbox = path.join(makeTempDir("harness-kit-sandbox-bin-"), "sandbox-exec");
  fs.writeFileSync(fakeSandbox, "#!/bin/sh\n", { mode: 0o755 });
  const mac = await prepareTrialHome({ host: "claude", plugins: makePlugins(["shva"]), env: owner.env, auth: { key: "k" }, probes: { hostEnv: null, hostVersion: () => null, platform: "darwin", sandboxExec: fakeSandbox } });
  try {
    assert.equal(mac.isolation, "sandbox-exec");
    assert.equal(mac.sandbox.executable, fakeSandbox);
    for (const home of [owner.home, OWNER_PASSWD_HOME]) {
      for (const folder of [".claude/skills", ".claude/commands", ".claude/agents", ".agents/skills"]) {
        assert.ok(mac.sandbox.profile.includes(`(subpath "${path.join(home, folder)}")`), `${home}/${folder} is hidden`);
      }
    }
    assert.match(mac.sandbox.profile, /^\(version 1\)\(allow default\)\(deny file-read\* /);
    assert.ok(!mac.sandbox.profile.includes(mac.home), "the trial's own home stays readable");
  } finally {
    mac.cleanup();
  }
  const linux = await prepareTrialHome({ host: "claude", plugins: makePlugins(["shva"]), env: owner.env, auth: { key: "k" }, probes: { hostEnv: null, hostVersion: () => null, platform: "linux" } });
  try {
    assert.equal(linux.isolation, "fresh-home");
    assert.equal(linux.sandbox, null);
  } finally {
    linux.cleanup();
  }
  // A path with a quote or a backslash is escaped, so the profile still parses as the folders it names.
  assert.ok(trigger.claudeSandboxProfile(['/Users/o"dd\\home']).includes('(subpath "/Users/o\\"dd\\\\home/.claude/skills")'));
  // The default spawner wraps the host command; without a sandbox it starts the host itself.
  assert.deepEqual(trigger.hostCommand({ host: "claude", args: ["-p", "x"], executable: "/bin/claude", sandbox: { executable: "/usr/bin/sandbox-exec", profile: "(version 1)" } }),
    { command: "/usr/bin/sandbox-exec", argv: ["-p", "(version 1)", "/bin/claude", "-p", "x"] });
  assert.deepEqual(trigger.hostCommand({ host: "claude", args: ["-p", "x"], executable: "/bin/claude", sandbox: null }), { command: "/bin/claude", argv: ["-p", "x"] });
});

test("C1-K2: a run hands the sandbox to every Claude Code start (pre-flight and cases) and records the isolation in the summary", async () => {
  const cases = [makeCase({ expect: ["shva", "meditate"] })];
  const world = makeWorld({ cases });
  const fakeSandbox = path.join(makeTempDir("harness-kit-sandbox-bin-"), "sandbox-exec");
  fs.writeFileSync(fakeSandbox, "#!/bin/sh\n", { mode: 0o755 });
  const run = await runTriggerTest({ corpus: world.corpusFile, hosts: ["claude"], plugins: world.plugins, env: world.owner.env, out: world.out, probes: { ...world.probes, platform: "darwin", sandboxExec: fakeSandbox } });
  assert.equal(run.summary.hosts[0].pass, 1, run.summary.gate_problems.join(" | "));
  assert.equal(world.fake.calls.length, 2);
  for (const call of world.fake.calls) {
    assert.equal(call.sandbox?.executable, fakeSandbox, "pre-flight and case both start under the sandbox");
    assert.ok(call.sandbox.profile.includes(`(subpath "${path.join(world.owner.home, ".claude", "skills")}")`));
  }
  assert.equal(run.summary.settings.claude_isolation, "sandbox-exec");
  const plain = makeWorld({ cases });
  const onLinux = await runTriggerTest({ corpus: plain.corpusFile, hosts: ["claude"], plugins: plain.plugins, env: plain.owner.env, out: plain.out, probes: { ...plain.probes, platform: "linux" } });
  assert.equal(onLinux.summary.settings.claude_isolation, "fresh-home");
  assert.ok(plain.fake.calls.every((call) => call.sandbox === null));
});

test("C1-K2: the Claude Code pre-flight refuses a trial that lists a bare skill neither built in nor under test; machine.json can name a new built-in", async () => {
  const cases = [makeCase({ expect: ["shva", "meditate"] })];
  const dirty = makeWorld({ cases, preflightExtraSkills: ["linkedin-posts", "outer"] });
  const refused = await runTriggerTest({ corpus: dirty.corpusFile, hosts: ["claude"], plugins: dirty.plugins, env: dirty.owner.env, out: dirty.out, probes: dirty.probes });
  assert.equal(caseCalls(dirty.fake).length, 0, "no prompt was sent");
  assert.equal(refused.exit_code, 1);
  assert.match(refused.summary.gate_problems.join(" | "), /Claude Code: stopped before the first case \(pre-flight: Claude Code loaded 2 skills that are neither built in nor under test \(linkedin-posts, outer\)/);
  // Claude Code's own skills pass: the world's pre-flight always lists a few of them.
  assert.ok(["update-config", "code-review", "simplify", "compact", "plugin-authoring"].every((name) => trigger.CLAUDE_BUILTIN_SKILLS.includes(name)));

  const named = makeWorld({ cases, preflightExtraSkills: ["brand-new-builtin"] });
  const ran = await runTriggerTest({ corpus: named.corpusFile, hosts: ["claude"], plugins: named.plugins, env: named.owner.env, out: named.out, probes: named.probes, machine: { trigger: { claude_builtin_skills: ["brand-new-builtin"] } } });
  assert.equal(ran.summary.hosts[0].pass, 1, ran.summary.gate_problems.join(" | "));
});

test("C1-K2: prepareTrialHome refuses a trial folder with a host skill, command or agent folder above it (a TMPDIR inside the home)", async () => {
  const owner = makeTempHome();
  for (const folder of [[".claude", "skills"], [".claude", "commands"], [".agents", "skills"]]) {
    const parent = makeTempDir("harness-kit-skilled-");
    fs.mkdirSync(path.join(parent, ...folder, "owner-skill"), { recursive: true });
    const root = path.join(parent, "tmp", "trial");
    fs.mkdirSync(root, { recursive: true });
    await assert.rejects(prepareTrialHome({ host: "claude", plugins: makePlugins(["shva"]), root, env: owner.env, probes: { hostEnv: null, hostVersion: () => null, platform: "linux" } }),
      (error) => error.code === "trial-not-clean" && error.details.includes(path.join(parent, ...folder)) && /outside your home/.test(error.message));
    assert.ok(!fs.existsSync(root));
  }
});

test("Codex brace paths: one command that reads two SKILL.md files routes to the first", () => {
  const opts = { codexHome: "/t/home/.codex", home: "/t/home" };
  assert.deepEqual(skillFromPath("/t/home/.codex/plugins/cache/m/shva/0.62.0/skills/{make-worksheet,meditate}/SKILL.md", opts), { plugin: "shva", skill: "make-worksheet", marketplace: "m" });
  assert.deepEqual(skillFromPath("/t/home/.codex/plugins/cache/m/shva/0.62.0/skills/{meditate/SKILL.md", opts), { plugin: "shva", skill: "meditate", marketplace: "m" });
  const parsed = parseCodexStream(toLines([codex.command(`/bin/zsh -lc "sed -n '1,200p' /t/home/.codex/plugins/cache/m/super-design/0.4.0/skills/{build-dashboard,super-design}/SKILL.md"`)]), opts);
  assert.deepEqual([parsed.routed.plugin, parsed.routed.skill], ["super-design", "build-dashboard"]);
  const split = parseCodexStream(toLines([codex.command("cat /t/home/.codex/plugins/cache/m/shva/0.62.0/skills/{meditate/SKILL.md,make-worksheet/SKILL.md}")]), opts);
  assert.deepEqual([split.routed.plugin, split.routed.skill], ["shva", "meditate"]);
});

test("trialDir (the CLI's --home): trials are made, and stale ones swept, under it", async () => {
  const world = makeWorld({ cases: [makeCase({ expect: ["shva", "meditate"] })], extraEnv: { CODEX_API_KEY: "codex-key-from-env-0000" } });
  const trialDir = path.join(makeTempDir("harness-kit-trial-parent-"), "trials");
  fs.mkdirSync(trialDir);
  const deadPid = spawnSync(process.execPath, ["-e", ""]).pid;
  const leftover = path.join(trialDir, `${trigger.TRIAL_PREFIX}leftover`);
  fs.mkdirSync(path.join(leftover, "home"), { recursive: true });
  fs.writeFileSync(path.join(leftover, trigger.TRIAL_MARKER), JSON.stringify({ pid: deadPid }));
  const run = await runTriggerTest({ corpus: world.corpusFile, plugins: world.plugins, env: world.owner.env, out: world.out, probes: world.probes, trialDir });
  assert.deepEqual(run.summary.hosts.map((host) => host.pass), [1, 1]);
  assert.ok(world.fake.calls.length > 0);
  for (const call of world.fake.calls) assert.ok(call.env.HOME.startsWith(`${fs.realpathSync(trialDir)}/${trigger.TRIAL_PREFIX}`), call.env.HOME);
  assert.ok(!fs.existsSync(leftover), "a dead run's trial folder under it is swept");
  assert.deepEqual(fs.readdirSync(trialDir), [], "the run's own trials are removed");
});

test("the Codex sign-in check is in the summary: changed, unchanged, or not copied", async () => {
  const cases = [makeCase({ expect: ["shva", "meditate"] })];
  const refreshing = makeWorld({
    cases,
    codexChild: ({ testCase, env }) => {
      fs.writeFileSync(path.join(env.CODEX_HOME, "auth.json"), JSON.stringify({ tokens: { refresh_token: `rotated-${testCase.id}` } }));
      return { lines: codexCaseEvents({ skillFile: cacheSkillFile(env, "shva", "meditate") }) };
    },
  });
  const changed = await runTriggerTest({ corpus: refreshing.corpusFile, hosts: ["codex"], plugins: refreshing.plugins, env: refreshing.owner.env, out: refreshing.out, probes: refreshing.probes, codexAuth: "copy" });
  assert.equal(changed.summary.settings.codex_sign_in, "changed");
  const quiet = makeWorld({ cases });
  const unchanged = await runTriggerTest({ corpus: quiet.corpusFile, hosts: ["codex"], plugins: quiet.plugins, env: quiet.owner.env, out: quiet.out, probes: quiet.probes, codexAuth: "copy" });
  assert.equal(unchanged.summary.settings.codex_sign_in, "unchanged");
  const keyed = makeWorld({ cases, extraEnv: { CODEX_API_KEY: "codex-key-from-env-0000" } });
  const withKey = await runTriggerTest({ corpus: keyed.corpusFile, hosts: ["codex"], plugins: keyed.plugins, env: keyed.owner.env, out: keyed.out, probes: keyed.probes, codexAuth: "api-key" });
  assert.equal(withKey.summary.settings.codex_sign_in, "not-copied");
  const claudeOnly = makeWorld({ cases });
  const noCodex = await runTriggerTest({ corpus: claudeOnly.corpusFile, hosts: ["claude"], plugins: claudeOnly.plugins, env: claudeOnly.owner.env, out: claudeOnly.out, probes: claudeOnly.probes });
  assert.equal(noCodex.summary.settings.codex_sign_in, undefined);
});

/* ------------------------------------------------------------------ */
/* Claude Code settings for every claude child (kit 1.0.6)              */
/* ------------------------------------------------------------------ */

const SKILL_LISTING = Object.freeze({ skillListingBudgetFraction: 0.05, skillListingMaxDescChars: 1024 });
const settingsArg = (args) => (args.includes("--settings") ? JSON.parse(args[args.indexOf("--settings") + 1]) : null);

test("1.0.6: claudeArgs passes Claude Code settings as one --settings '<json>'; none or {} adds nothing", () => {
  const args = claudeArgs({ prompt: "Invented prompt text", pluginDirs: ["/p/a"], model: "claude-test-model", settings: { ...SKILL_LISTING } });
  assert.deepEqual(args.slice(args.indexOf("--no-session-persistence") + 1), [
    "--settings", JSON.stringify(SKILL_LISTING), "--model", "claude-test-model", "--plugin-dir", "/p/a",
  ]);
  assert.equal(args[1], "Invented prompt text", "the prompt still sits right after -p");
  for (const settings of [undefined, null, {}]) assert.ok(!claudeArgs({ prompt: "Invented", settings }).includes("--settings"));
});

test("1.0.6: checkClaudeSettings allows only the two skill-listing settings, in range; empty means host defaults", () => {
  assert.deepEqual(trigger.CLAUDE_SETTING_NAMES, ["skillListingBudgetFraction", "skillListingMaxDescChars"]);
  assert.deepEqual(trigger.checkClaudeSettings({ ...SKILL_LISTING }), SKILL_LISTING);
  assert.deepEqual(trigger.checkClaudeSettings({ skillListingBudgetFraction: 0 }), { skillListingBudgetFraction: 0 });
  assert.deepEqual(trigger.checkClaudeSettings({ skillListingBudgetFraction: 0.5, skillListingMaxDescChars: 50 }), { skillListingBudgetFraction: 0.5, skillListingMaxDescChars: 50 });
  assert.deepEqual(trigger.checkClaudeSettings({ skillListingMaxDescChars: 4000 }), { skillListingMaxDescChars: 4000 });
  for (const none of [undefined, null, {}]) assert.equal(trigger.checkClaudeSettings(none), null);
  for (const bad of [
    { skillListingBudgetFraction: 0.51 }, { skillListingBudgetFraction: -0.01 }, { skillListingBudgetFraction: "0.05" },
    { skillListingMaxDescChars: 49 }, { skillListingMaxDescChars: 4001 }, { skillListingMaxDescChars: 100.5 },
    { model: "claude-test-model" }, { skillListingBudgetFraction: 0.05, permissions: { allow: ["Bash"] } }, [], "x", 3,
  ]) {
    assert.throws(() => trigger.checkClaudeSettings(bad), (error) => error instanceof KitError && error.code === "bad-claude-settings" && error.exit === 2, JSON.stringify(bad));
  }
});

test("1.0.6: machine.trigger.claude_settings reaches every claude child (pre-flight, cases, calibration) and the summary records it", async () => {
  const cases = Array.from({ length: 10 }, () => makeCase({ expect: ["shva", "meditate"] }));
  const world = makeWorld({ cases, plan: () => ({ route: "shva:meditate", cost: 0.01 }) });
  const machine = { trigger: { claude_settings: { ...SKILL_LISTING } } };
  const run = await runTriggerTest({ corpus: world.corpusFile, hosts: ["claude"], plugins: world.plugins, env: world.owner.env, out: world.out, probes: world.probes, machine, calibrate: true });
  assert.equal(run.summary.hosts[0].pass, 10, run.summary.gate_problems.join(" | "));
  assert.equal(run.calibration.of, 10);
  const preflights = world.fake.calls.filter((call) => call.env.ANTHROPIC_API_KEY === PREFLIGHT_KEY);
  const calibrations = caseCalls(world.fake).filter((call) => call.args.includes("default"));
  assert.equal(preflights.length, 1);
  assert.equal(calibrations.length, 10);
  assert.equal(world.fake.calls.length, 21, "one pre-flight, ten cases, ten calibration runs");
  for (const call of world.fake.calls) assert.deepEqual(settingsArg(call.args), SKILL_LISTING);
  assert.deepEqual(run.summary.settings.claude_settings, SKILL_LISTING);
  const written = JSON.parse(fs.readFileSync(path.join(run.run_dir, "summary.json"), "utf8"));
  assert.deepEqual(written.settings.claude_settings, SKILL_LISTING);
  assertValid("trigger-result", written, { ref: "#/$defs/summary" });
});

test("1.0.6: default is the host's own settings: no --settings anywhere, summary says null; a Codex-only run has no claude_settings", async () => {
  const cases = [makeCase({ expect: ["shva", "meditate"] })];
  const world = makeWorld({ cases });
  const run = await runTriggerTest({ corpus: world.corpusFile, hosts: ["claude"], plugins: world.plugins, env: world.owner.env, out: world.out, probes: world.probes, machine: { trigger: { claude_settings: {} } } });
  assert.equal(run.summary.hosts[0].pass, 1, run.summary.gate_problems.join(" | "));
  assert.equal(world.fake.calls.length, 2);
  assert.ok(world.fake.calls.every((call) => !call.args.includes("--settings")));
  assert.equal(run.summary.settings.claude_settings, null);

  const codexOnly = makeWorld({ cases });
  const ranCodex = await runTriggerTest({ corpus: codexOnly.corpusFile, hosts: ["codex"], plugins: codexOnly.plugins, env: codexOnly.owner.env, out: codexOnly.out, probes: codexOnly.probes, machine: { trigger: { claude_settings: { ...SKILL_LISTING } } } });
  assert.ok(!("claude_settings" in ranCodex.summary.settings));
  assert.ok(codexOnly.fake.calls.every((call) => !call.args.includes("--settings")));
});

test("1.0.6: limits.claude_settings wins over machine.json; a bad name or value is a usage error before anything runs", async () => {
  const cases = [makeCase({ expect: ["shva", "meditate"] })];
  const world = makeWorld({ cases });
  const run = await runTriggerTest({
    corpus: world.corpusFile, hosts: ["claude"], plugins: world.plugins, env: world.owner.env, out: world.out, probes: world.probes,
    machine: { trigger: { claude_settings: { ...SKILL_LISTING } } }, limits: { claude_settings: { skillListingMaxDescChars: 300 } },
  });
  assert.equal(run.summary.hosts[0].pass, 1, run.summary.gate_problems.join(" | "));
  for (const call of world.fake.calls) assert.deepEqual(settingsArg(call.args), { skillListingMaxDescChars: 300 });
  assert.deepEqual(run.summary.settings.claude_settings, { skillListingMaxDescChars: 300 });

  for (const [where, value] of [["machine", { skillListingBudgetFraction: 0.9 }], ["machine", { apiKeyHelper: "/bin/echo" }], ["limits", { skillListingMaxDescChars: 10 }]]) {
    const bad = makeWorld({ cases });
    const options = { corpus: bad.corpusFile, hosts: ["claude"], plugins: bad.plugins, env: bad.owner.env, out: bad.out, probes: bad.probes };
    if (where === "machine") options.machine = { trigger: { claude_settings: value } };
    else options.limits = { claude_settings: value };
    await assert.rejects(runTriggerTest(options), (error) => error instanceof KitError && error.code === "bad-claude-settings" && error.exit === 2);
    assert.equal(bad.fake.calls.length, 0, "nothing was spawned");
  }
});

test("1.0.6: machine-config accepts trigger.claude_settings in range and refuses any other setting name", () => {
  assertValid("machine-config", { trigger: { claude_settings: { ...SKILL_LISTING } } });
  assertValid("machine-config", { trigger: { claude_settings: {} } });
  for (const bad of [{ skillListingBudgetFraction: 0.6 }, { skillListingMaxDescChars: 4001 }, { skillListingMaxDescChars: 1.5 }, { env: { X: "1" } }]) {
    assert.throws(() => assertValid("machine-config", { trigger: { claude_settings: bad } }), /does not match its schema/, JSON.stringify(bad));
  }
});
