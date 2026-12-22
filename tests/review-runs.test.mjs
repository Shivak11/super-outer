// Breaker and cabinet runs: who runs them, on which model, over which part of
// the product, and what the review ledger keeps. Every agent here is a fake
// child process or an injected function: no test calls a model.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import test from "node:test";

import { assertValid } from "../harness-kit/lib/schema.mjs";
import {
  CLAUDE_SEATS, MAX_DELTAS, SURFACES_FILE, buildDeltaInput, checkHistory, effectiveTier, isClaudeLimitError, kitPresent,
  ladderStep, loadKit, normaliseAnswer, planReview, previousFindings, readMachineSetting, readSurfaceMap, recordEscaped,
  recordReview, renderBrief, requestRunnerWords, resolveRunner, reviewCommand, runReview, seatPlan, toEnvReport, ledgerView,
} from "../src/review-runs.mjs";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

const KIT = kitPresent();
const NEEDS_KIT = KIT ? false : "needs the harness kit's ledger, delta and report-env modules, which arrive with the kit";
const SHA = (digit) => String(digit).repeat(40);

const freshEnv = (extra = {}) => {
  const base = fs.realpathSync(tempDir("so-review-"));
  return isolatedEnv({
    SUPER_OUTER_DATA_DIR: path.join(base, "data"),
    SUPER_OUTER_CONFIG_DIR: path.join(base, "config"),
    HARNESS_KIT_DATA_HOME: path.join(base, "kit-data"),
    HARNESS_KIT_CONFIG_HOME: path.join(base, "kit-config"),
    HARNESS_KIT_TEST: "1",
    CODEX_HOME: path.join(base, "codex-home"),
    SUPER_OUTER_CLIENT: "claude",
    ...extra,
  });
};

const MAP = {
  surfaces: [
    { id: "checkout", name: "Checkout", paths: ["src/checkout/**"], seats: ["careless-phone-user"], probes: ["double-pay"] },
    { id: "profile", name: "Profile", paths: ["src/profile/**"], seats: ["careful-teacher"], journeys: ["edit-profile"] },
  ],
  shared_core: ["src/lib/**"],
  ignore: ["docs/**"],
};

const repo = ({ map = MAP } = {}) => {
  const dir = fs.realpathSync(tempDir("so-review-repo-"));
  const g = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { stdio: "pipe", encoding: "utf8" });
  g("init", "-q");
  // The checkout button sits in a components folder: it only draws the page, so
  // it is not a protected path. A checkout file outside one is, and every plan
  // that collects it is T3 (see the protected-path floor test below).
  for (const [file, text] of [["src/checkout/components/Button.js", "a\n"], ["src/profile/Photo.js", "b\n"], ["src/lib/http.js", "c\n"], ["docs/notes.md", "d\n"]]) {
    fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  if (map) {
    fs.mkdirSync(path.join(dir, path.dirname(SURFACES_FILE)), { recursive: true });
    fs.writeFileSync(path.join(dir, SURFACES_FILE), JSON.stringify(map, null, 2));
  }
  g("add", "-A");
  g("commit", "-qm", "init");
  const change = (file, text = "changed\n") => {
    fs.appendFileSync(path.join(dir, file), text);
    g("add", "-A");
    g("commit", "-qm", `change ${file}`);
  };
  return { dir, g, change };
};

const sink = () => {
  let text = "";
  return { stream: new Writable({ write(chunk, _e, done) { text += chunk; done(); } }), text: () => text };
};

const ledgerLine = (extra) => assertValid("ledger-line", {
  schema: "harness-kit/ledger-line@1",
  id: "L-aaaaaa-00000001",
  at: "2026-12-01T10:00:00.000Z",
  project: "Owner/app",
  plugin: "super-outer",
  kind: "review",
  tier: "T2",
  check: "cabinet",
  model: "claude-opus-5-5",
  host: "claude",
  runner: "claude",
  base: SHA(1),
  head: SHA(1),
  outcome: "completed",
  findings: [],
  minutes: 5,
  cost: { usd: null, source: "unknown" },
  ci_minutes: null,
  ...extra,
});
const finding = (id, status, surface, extra = {}) => ({ id, title: `Finding ${id}`, severity: "important", real: true, p99: true, status, surface, ...extra });

// ---------------------------------------------------------------------------
// Choosing the runner.

test("auto runs on Claude by default and moves to Codex on the owner's words, his machine setting or Claude's limit", () => {
  const base = { host: "claude", tier: "T1" };
  assert.deepEqual([resolveRunner(base).runner, resolveRunner(base).via], ["claude", "this-session"]);
  for (const requestText of ["run the cabinet on codex", "Break the service with Codex please", "my Claude budget is low, run the breaker", "I'm low on Claude today", "save claude, run the cabinet"]) {
    const choice = resolveRunner({ ...base, requestText });
    assert.equal(choice.runner, "codex", requestText);
    assert.equal(choice.reason, "owner-words", requestText);
    assert.equal(choice.via, "consult", "Codex is reached through consult from a Claude session");
  }
  assert.equal(resolveRunner({ ...base, machine: { claude_budget: "low" } }).reason, "claude-low-setting");
  assert.equal(resolveRunner({ ...base, machine: { claude_budget: "low" } }).runner, "codex");
  for (const claudeError of ["API Error: 429 {\"type\":\"rate_limit_error\"}", "Claude AI usage limit reached|1765400000", "You've hit your limit · resets 3pm", "Your credit balance is too low to access the Anthropic API"]) {
    assert.equal(resolveRunner({ ...base, claudeError }).runner, "codex", claudeError);
  }
  assert.equal(resolveRunner({ ...base, claudeError: "zsh: command not found: agent-browser" }).runner, "claude", "a broken tool is not a reason to change model");
});

test("a runner the owner named is never switched, and his words beat his standing setting", () => {
  const low = { claude_budget: "low" };
  assert.deepEqual(resolveRunner({ requested: "claude", host: "claude", machine: low, claudeError: "429 rate_limit_error" }), { runner: "claude", reason: "asked", via: "this-session", host: "claude" });
  assert.equal(resolveRunner({ host: "claude", machine: low, requestText: "run the cabinet on claude" }).runner, "claude");
  assert.equal(resolveRunner({ requested: "codex", host: "codex" }).via, "this-session");
  assert.throws(() => resolveRunner({ requested: "gemini" }), /runner must be/);
});

test("the owner's words are read with their negation and in order", () => {
  assert.equal(requestRunnerWords("don't run it on codex this time").runner, "claude");
  assert.equal(requestRunnerWords("in Claude Code, run the cabinet on codex").runner, "codex", "naming the host is not an ask");
  assert.equal(requestRunnerWords("I'm in codex, run the breaker on claude").runner, "claude", "the later ask wins");
  assert.equal(requestRunnerWords("run the cabinet").runner, null);
  assert.equal(requestRunnerWords("claude is not low").runner, null);
});

test("saying where something was made is not asking for a runner", () => {
  for (const said of [
    "run the cabinet on the signup flow I built in codex yesterday",
    "break the export I made with codex last week",
    "test the page I wrote using codex",
    "run the breaker on the screen codex built",
    "run the cabinet on the flow written by claude",
    "the login I built with claude keeps failing, run the cabinet",
  ]) assert.equal(requestRunnerWords(said).runner, null, said);
  for (const [said, runner] of [
    ["run the cabinet in codex", "codex"],
    ["break it with codex", "codex"],
    ["run the cabinet on the checkout page with codex", "codex"],
    ["test the login page using codex", "codex"],
    ["run it in claude this time", "claude"],
    ["run the cabinet on codex", "codex"],
    ["use codex for the breaker", "codex"],
    ["I built it in codex, now run the cabinet on claude", "claude"],
  ]) assert.equal(requestRunnerWords(said).runner, runner, said);
});

test("a Codex session stays on Codex, and a T3 run goes to the other agent's model", () => {
  assert.deepEqual([resolveRunner({ host: "codex", tier: "T1" }).runner, resolveRunner({ host: "codex", tier: "T1" }).via], ["codex", "this-session"]);
  assert.equal(resolveRunner({ host: "claude", tier: "T3" }).runner, "codex");
  assert.equal(resolveRunner({ host: "claude", tier: "T3" }).reason, "ladder-T3");
  assert.equal(resolveRunner({ host: "codex", tier: "T3" }).runner, "claude");
  assert.equal(resolveRunner({ host: "codex", tier: "T3", machine: { claude_budget: "low" } }).runner, "codex", "Claude being low wins over independence");
  assert.equal(resolveRunner({ host: "local", tier: "T1" }).via, "consult", "from a plain terminal every run goes through consult");
});

test("Claude's rate and usage limits are told apart from crashes, outages and sign-in failures", () => {
  for (const text of ["rate_limit_error", "HTTP 429 Too Many Requests", "usage limit reached", "weekly limit reached", "quota exceeded"]) assert.ok(isClaudeLimitError(text), text);
  for (const text of ["overloaded_error (529)", "spawn claude ENOENT", "401 authentication_error", "Error: tests failed", ""]) assert.ok(!isClaudeLimitError(text), text);
});

test("the machine config's one-line setting is read, and a broken file is ignored with its reason", () => {
  const env = freshEnv();
  const file = path.join(env.HARNESS_KIT_CONFIG_HOME, "harness-kit", "machine.json");
  assert.equal(readMachineSetting({ env }).claude_budget, "ok", "no file means ok");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ schema_version: "1.0.0", claude_budget: "low" }));
  assert.equal(readMachineSetting({ env }).claude_budget, "low");
  fs.writeFileSync(file, JSON.stringify({ claude_budget: "very low" }));
  const off = readMachineSetting({ env });
  assert.equal(off.claude_budget, "ok");
  assert.ok(off.problem);
  fs.writeFileSync(file, "{ not json");
  assert.ok(readMachineSetting({ env }).problem);
});

// ---------------------------------------------------------------------------
// Models by tier and the ladder.

test("seats run on Sonnet 5.5 for T0-T1 and Opus 5.5 for T2-T3; Codex seats use Codex's own model", () => {
  const env = freshEnv();
  assert.equal(seatPlan({ runner: "claude", tier: "T0", env }).model, CLAUDE_SEATS.reading.model);
  assert.equal(seatPlan({ runner: "claude", tier: "T1", env }).alias, "sonnet");
  assert.equal(seatPlan({ runner: "claude", tier: "T2", env }).model, CLAUDE_SEATS.deep.model);
  assert.equal(seatPlan({ runner: "claude", tier: "T3", env }).alias, "opus");
  assert.equal(seatPlan({ runner: "codex", tier: "T1", env }).model, null, "no Codex model is pinned");
  fs.mkdirSync(env.CODEX_HOME, { recursive: true });
  fs.writeFileSync(path.join(env.CODEX_HOME, "config.toml"), 'model = "codex-test-model"\n[profiles.x]\nmodel = "other"\n');
  const codex = seatPlan({ runner: "codex", tier: "T3", env });
  assert.equal(codex.model, "codex-test-model");
  assert.equal(codex.effort, "high");
  for (const tier of ["T0", "T1", "T2", "T3"]) assert.doesNotMatch(JSON.stringify(seatPlan({ runner: "claude", tier, env })), /haiku/i);
});

test("a protected path is always T3; the ladder calls for nothing at T0 and a full run on the other model at T3", () => {
  assert.equal(effectiveTier({ tier: "T0", protectedPath: true }), "T3");
  assert.equal(effectiveTier({}), "T2");
  assert.throws(() => effectiveTier({ tier: "T9" }), /tier/);
  assert.equal(ladderStep("T0").runs, false);
  assert.equal(ladderStep("T1").scope, "delta");
  assert.deepEqual([ladderStep("T3").scope, ladderStep("T3").other_model], ["full", true]);
});

// ---------------------------------------------------------------------------
// The ledger's history and the delta input (pure, kit formats).

test("the history keeps each finding's real status through carried runs, counts follow-up runs and brings back a miss found later", () => {
  const full = ledgerLine({ id: "L-aaaaaa-00000001", findings: [finding("F-aaaaaaaaaa", "new", "checkout"), finding("F-bbbbbbbbbb", "new", "profile")] });
  const delta1 = ledgerLine({ id: "L-aaaaaa-00000002", kind: "delta-review", head: SHA(2), base: SHA(1), findings: [finding("F-aaaaaaaaaa", "fixed", "checkout"), finding("F-bbbbbbbbbb", "carried", "profile")], delta: { of: full.id, mode: "delta", full_reason: null, deltas_since_full: 1 } });
  const blocked = ledgerLine({ id: "L-aaaaaa-00000003", kind: "delta-review", outcome: "environment-blocked", env_reports: ["E-0123456789abcdef"], findings: [], delta: { of: delta1.id, mode: "delta", full_reason: null, deltas_since_full: 1 } });
  const escaped = ledgerLine({ id: "L-aaaaaa-00000004", kind: "grade", findings: [finding("F-cccccccccc", "open", "checkout", { escaped: true })], note: "escaped: missed by L-aaaaaa-00000002 and found later" });
  const other = ledgerLine({ id: "L-aaaaaa-00000005", check: "breaker", findings: [finding("F-dddddddddd", "new", null)] });
  const history = checkHistory([full, delta1, blocked, escaped, other], { project: "Owner/app", check: "cabinet" });
  assert.equal(history.last.id, delta1.id, "a blocked run is never what the next run builds on");
  assert.equal(history.deltas_since_full, 1);
  assert.equal(history.last_full.id, full.id);
  const previous = previousFindings(history);
  assert.deepEqual(previous.map((f) => [f.id, f.status]), [["F-aaaaaaaaaa", "fixed"], ["F-bbbbbbbbbb", "new"], ["F-cccccccccc", "open"]]);
  assert.ok(history.findings.get("F-cccccccccc").escaped);
  assert.ok(!history.findings.has("F-dddddddddd"), "the breaker's findings stay with the breaker");
});

test("the delta input uses the kit's format: the last run's head as base, its findings, the diff, the map and three follow-ups", () => {
  const last = ledgerLine({ head: SHA(3), findings: [finding("F-aaaaaaaaaa", "open", "checkout")] });
  const history = checkHistory([last], { project: "Owner/app", check: "cabinet" });
  const input = buildDeltaInput({ project: "Owner/app", check: "cabinet", tier: "T1", head: SHA(4), history, diffFiles: [{ path: "src/checkout/components/Button.js", status: "M" }], surfaceMap: MAP });
  assert.equal(input.base, SHA(3));
  assert.equal(input.previous.ledger_line, last.id);
  assert.equal(input.policy.max_deltas, MAX_DELTAS);
  assert.equal(MAX_DELTAS, 3);
  assert.ok(input.ignore.includes(".engineering/**"), "Super-outer's own records never select a surface");
  const first = buildDeltaInput({ project: "Owner/app", check: "cabinet", tier: "T1", head: SHA(4), history: checkHistory([], { project: "Owner/app", check: "cabinet" }), surfaceMap: null });
  assert.equal(first.previous, null);
  assert.equal(first.surfaces.length, 1, "without a map the input still has the shape the kit needs");
});

test("a surface map that breaks its shape is reported, not half-read", () => {
  const { dir } = repo({ map: { surfaces: [{ id: "Bad Id", name: "x", paths: ["/abs/**"] }] } });
  const read = readSurfaceMap(dir);
  assert.equal(read.map, null);
  assert.ok(read.problem);
  const good = readSurfaceMap(repo().dir);
  assert.deepEqual(good.map.surfaces.map((s) => s.id), ["checkout", "profile"]);
});

test("the brief names the seats' model, what to test, what to re-check, and keeps machine problems out of findings", () => {
  const plan = {
    check: "cabinet",
    root: "/tmp/app",
    seats: seatPlan({ runner: "claude", tier: "T1", env: freshEnv() }),
    surface_map: { present: true },
    previous: null,
    input: { project: "Owner/app", tier: "T1", surfaces: MAP.surfaces },
    plan: {
      mode: "delta",
      full_reason: null,
      carried: ["F-bbbbbbbbbb"],
      brief: { surfaces: [{ id: "checkout", name: "Checkout", seats: ["careless-phone-user"], probes: [], journeys: [], because: ["src/checkout/components/Button.js"] }], recheck: [{ id: "F-aaaaaaaaaa", title: "Checkout button hidden", surface: "checkout", status: "open" }] },
    },
  };
  const brief = renderBrief(plan);
  assert.ok(brief.includes("careless-phone-user") && brief.includes("F-aaaaaaaaaa"));
  assert.ok(!brief.includes("F-bbbbbbbbbb"), "a carried finding is not handed to the runner");
  assert.ok(brief.includes("Sonnet 5.5"));
  assert.ok(brief.includes("/tmp/app/.engineering/super-outer/cabinet/test-plan.md") && /takes the journeys in its Covers column/.test(brief), "a consulted cabinet is pointed at the saved test plan");
  const example = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(brief)[1]);
  assert.deepEqual(Object.keys(example).sort(), ["completed", "earlier", "env_reports", "minutes", "model", "new_findings", "report"]);
});

test("answers keep to their shape, and an environment problem becomes a kit environment report", () => {
  const problems = [];
  const answer = normaliseAnswer({ model: "x", earlier: [], new_findings: [], env_reports: [], stray: 1, report: "relative/report.md" }, problems);
  assert.equal(answer.completed, true);
  assert.equal(answer.report, null);
  assert.equal(problems.length, 2);
  assert.throws(() => normaliseAnswer([]), /one JSON object/);
  const plan = { check: "cabinet", project: "Owner/app" };
  const { report } = toEnvReport({ kind: "missing-binary", subject: "agent-browser", detail: "The seat could not open the page.", severity: "blocking", seat: "Asha", evidence: { exit_code: 127, token: "x" } }, { plan, runner: "codex", lineId: "L-aaaaaa-00000001" });
  assertValid("env-report", report);
  assert.deepEqual(Object.keys(report.evidence), ["exit_code"]);
  assert.equal(toEnvReport({ kind: "weird", subject: "x", detail: "a broken thing happened" }, { plan, runner: "claude" }).report.kind, "other");
  assert.ok(toEnvReport({ kind: "auth", subject: "x", detail: "no" }, { plan, runner: "claude" }).problem, "a report too thin to act on is skipped with a reason");
});

// ---------------------------------------------------------------------------
// End to end on the kit's ledger (fake runners; no model calls).

const plan = (env, dir, options) => planReview({ cwd: dir, env, kit: options.kit, ...options });

test("a follow-up cabinet run tests only the touched surface, re-checks its findings and carries the rest", { skip: NEEDS_KIT }, async () => {
  const kit = await loadKit();
  const env = freshEnv();
  const { dir, change } = repo();
  const first = await plan(env, dir, { kit, check: "cabinet", tier: "T2" });
  assert.equal(first.plan.mode, "full-required");
  assert.equal(first.plan.full_reason, "no-previous");
  assert.equal(first.runner.via, "this-session");
  const one = recordReview({ plan: first, kit, env, answer: { model: "claude-opus-5-5", earlier: [], new_findings: [
    { title: "Checkout button hidden on a phone", severity: "important", surface: "checkout", real: true, p99: true },
    { title: "Photo upload fails without a message", severity: "important", surface: "profile", real: true, p99: false },
  ] } });
  assert.equal(one.outcome, "completed");
  const [checkoutId, profileId] = one.new_findings.map((f) => f.id);

  change("src/checkout/components/Button.js");
  const second = await plan(env, dir, { kit, check: "cabinet", tier: "T1" });
  assert.equal(second.plan.mode, "delta");
  assert.deepEqual(second.plan.touched_surfaces.map((s) => s.id), ["checkout"]);
  assert.deepEqual(second.plan.recheck, [checkoutId]);
  assert.deepEqual(second.plan.carried, [profileId]);
  assert.equal(second.seats.alias, "sonnet", "a T1 follow-up reads on Sonnet");
  const brief = fs.readFileSync(second.brief_file, "utf8");
  assert.ok(brief.includes("careless-phone-user") && !brief.includes("careful-teacher"), "only the touched surface's seats are run");

  const two = recordReview({ plan: second, kit, env, answer: { earlier: [{ id: checkoutId, status: "fixed", evidence: "careless-phone-user re-ran checkout at 390px; the button shows" }, { id: profileId, status: "fixed", evidence: "claimed without testing" }], new_findings: [] } });
  assert.equal(two.kind, "delta-review");
  assert.deepEqual(two.carried, [profileId]);
  assert.ok(two.problems.some((p) => p.includes(profileId)), "a carried finding cannot be claimed fixed");
  const view = ledgerView({ cwd: dir, env, kit, check: "cabinet" });
  const statuses = Object.fromEntries(view.checks[0].findings.map((f) => [f.id, f.status]));
  assert.deepEqual(statuses, { [checkoutId]: "fixed", [profileId]: "new" });
  assert.equal(view.checks[0].deltas_since_full, 1);
});

test("a plan applies the protected-path floor to the files it collects, says the tier it was given beside it, and --protected only raises", { skip: NEEDS_KIT }, async () => {
  const kit = await loadKit();
  const env = freshEnv();
  const { dir } = repo();
  // Uncommitted changes to a safety hook and to the sign-in session code.
  fs.mkdirSync(path.join(dir, "hooks"), { recursive: true });
  fs.writeFileSync(path.join(dir, "hooks", "hooks.json"), "{}\n");
  fs.mkdirSync(path.join(dir, "src", "auth"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "auth", "session.ts"), "export const ttl = 1;\n");
  for (const tier of ["T0", "T1", "T2"]) {
    const p = await plan(env, dir, { kit, check: "breaker", tier });
    assert.equal(p.tier, "T3", `given ${tier}`);
    assert.equal(p.tier_given, tier);
    assert.equal(p.floor, "T3");
    assert.deepEqual(p.protected_paths, [{ path: "hooks/hooks.json", domain: "safety_hook" }, { path: "src/auth/session.ts", domain: "authentication" }]);
    assert.deepEqual([p.ladder.runs, p.ladder.scope, p.ladder.other_model], [true, "full", true]);
    assert.equal(p.runner.reason, "ladder-T3", "a protected change goes to the other agent's model");
    assert.equal(p.input.tier, "T3", "the delta input is planned at the floor's tier");
  }
  const out = sink();
  const err = sink();
  assert.equal(await reviewCommand(["plan", "--check", "breaker", "--tier", "T0"], { cwd: dir, env, stdout: out.stream, stderr: err.stream, kit }), 0, err.text());
  const summary = JSON.parse(out.text());
  assert.deepEqual([summary.tier, summary.tier_given, summary.floor], ["T3", "T0", "T3"]);
  assert.deepEqual(summary.protected_paths.map((hit) => hit.path), ["hooks/hooks.json", "src/auth/session.ts"]);

  // With nothing protected among its files, the given tier stands; --protected raises it and never lowers.
  const clean = repo();
  const given = await plan(env, clean.dir, { kit, check: "breaker", tier: "T1" });
  assert.deepEqual([given.tier, given.tier_given, given.floor, given.protected_paths], ["T1", "T1", null, []]);
  assert.equal((await plan(env, clean.dir, { kit, check: "breaker", tier: "T1", protectedPath: true })).tier, "T3");
  assert.equal((await plan(env, clean.dir, { kit, check: "breaker", tier: "T3", protectedPath: true })).tier, "T3");
});

// The verifier's repro of 11 Dec: the same protected change, committed on a
// feature branch with a clean tree and no earlier run, planned at T0 with no
// breaker, while `super-outer ladder` on the same tree said T3 --protected.
// With no earlier run to diff from, a plan reads the branch from where it left
// the main branch, as the ladder does.
test("with no earlier run, a plan reads the protected floor from the branch's commits, as the ladder does", { skip: NEEDS_KIT }, async () => {
  const kit = await loadKit();
  const env = freshEnv();
  const { dir, g } = repo();
  g("checkout", "-qb", "feature/session");
  fs.mkdirSync(path.join(dir, "hooks"), { recursive: true });
  fs.writeFileSync(path.join(dir, "hooks", "hooks.json"), "{}\n");
  fs.mkdirSync(path.join(dir, "src", "auth"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "auth", "session.ts"), "export const ttl = 1;\n");
  g("add", "-A");
  g("commit", "-qm", "session change");
  assert.equal(g("status", "--porcelain").trim(), "", "the tree is clean");
  const { ladderCommand } = await import("../src/review-ladder-command.mjs");
  const ladder = await ladderCommand({ has: () => false, get: (name) => (name === "root" ? dir : undefined) }, dir);
  assert.equal(ladder.review_plan_flags, "--tier T3 --protected");

  const p = await plan(env, dir, { kit, check: "breaker", tier: "T0" });
  assert.deepEqual([p.tier, p.tier_given, p.floor], ["T3", "T0", "T3"]);
  assert.deepEqual(p.protected_paths, [{ path: "hooks/hooks.json", domain: "safety_hook" }, { path: "src/auth/session.ts", domain: "authentication" }]);
  assert.deepEqual([p.ladder.runs, p.ladder.other_model], [true, true]);

  // On the main branch itself nothing is ahead of it, so the given tier stands.
  const clean = repo();
  const onMain = await plan(env, clean.dir, { kit, check: "breaker", tier: "T0" });
  assert.deepEqual([onMain.tier, onMain.floor, onMain.protected_paths], ["T0", null, []]);

  // Moving the sign-in session code out of its folder is a protected change
  // too: the ladder's diff reads the old path, and so does the plan.
  fs.mkdirSync(path.join(clean.dir, "src", "auth"), { recursive: true });
  fs.writeFileSync(path.join(clean.dir, "src", "auth", "session.ts"), "export const ttl = 1;\n");
  clean.g("add", "-A");
  clean.g("commit", "-qm", "session");
  clean.g("checkout", "-qb", "feature/move");
  clean.g("mv", "src/auth/session.ts", "src/lib/ttl.ts");
  clean.g("commit", "-qm", "move session");
  const moved = await plan(env, clean.dir, { kit, check: "breaker", tier: "T0" });
  assert.deepEqual([moved.tier, moved.protected_paths], ["T3", [{ path: "src/auth/session.ts", domain: "authentication" }]]);
});

test("a fix not yet committed still selects its surface", { skip: NEEDS_KIT }, async () => {
  const kit = await loadKit();
  const env = freshEnv();
  const { dir } = repo();
  recordReview({ plan: await plan(env, dir, { kit, check: "cabinet", tier: "T2" }), kit, env, answer: { earlier: [], new_findings: [] } });
  fs.appendFileSync(path.join(dir, "src/profile/Photo.js"), "uncommitted fix\n");
  fs.writeFileSync(path.join(dir, "src/profile/New.js"), "new file\n");
  const next = await plan(env, dir, { kit, check: "cabinet", tier: "T1" });
  assert.equal(next.plan.mode, "delta");
  assert.deepEqual(next.plan.touched_surfaces.map((s) => s.id), ["profile"]);
});

test("touching shared code, changing the surface map, or a fourth follow-up makes the next run full", { skip: NEEDS_KIT }, async () => {
  const kit = await loadKit();
  const env = freshEnv();
  const { dir, change } = repo();
  const record = (p) => recordReview({ plan: p, kit, env, answer: { earlier: p.plan.recheck.map((id) => ({ id, status: "open", evidence: "re-ran it; still there" })), new_findings: [] } });
  record(await plan(env, dir, { kit, check: "breaker", tier: "T1" }));
  for (let round = 1; round <= MAX_DELTAS; round += 1) {
    change("src/checkout/components/Button.js");
    const next = await plan(env, dir, { kit, check: "breaker", tier: "T1" });
    assert.equal(next.plan.mode, "delta", `follow-up ${round}`);
    assert.equal(next.fix_rounds.used, round - 1);
    record(next);
  }
  change("src/checkout/components/Button.js");
  assert.equal((await plan(env, dir, { kit, check: "breaker", tier: "T1" })).plan.full_reason, "delta-limit");
  const fresh = repo();
  record(await plan(env, fresh.dir, { kit, check: "breaker", tier: "T1" }));
  fresh.change("src/lib/http.js");
  const shared = await plan(env, fresh.dir, { kit, check: "breaker", tier: "T1" });
  assert.equal(shared.plan.full_reason, "shared-core-touched");
  record(shared);
  fresh.change(SURFACES_FILE, " ");
  assert.equal((await plan(env, fresh.dir, { kit, check: "breaker", tier: "T1" })).plan.full_reason, "surfaces-map-changed");
  assert.equal((await plan(env, fresh.dir, { kit, check: "breaker", tier: "T3" })).plan.full_reason, "tier-T3");
});

test("a cabinet on Codex runs in a throwaway copy, and the ledger names the runner and the model", { skip: NEEDS_KIT }, async () => {
  const kit = await loadKit();
  const env = freshEnv();
  const { dir } = repo();
  const p = await plan(env, dir, { kit, check: "cabinet", tier: "T2", requestText: "run the cabinet on codex" });
  assert.equal(p.runner.runner, "codex");
  assert.equal(p.runner.via, "consult");
  let seen;
  const childRunner = async ({ file, args }) => {
    seen = { file, args };
    const answerFile = args.join(" ").match(/Write your answer to (\S+answer\.json)/)[1];
    fs.mkdirSync(path.join(path.dirname(answerFile), "report"), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(answerFile), "report", "report.md"), "# Cabinet report\n");
    fs.writeFileSync(answerFile, JSON.stringify({ model: "codex-self-reported", earlier: [], new_findings: [{ title: "Quiz timer resets on refresh", severity: "important", surface: "profile", real: true, p99: true }] }));
    return { exitCode: 0, stdout: `${JSON.stringify({ type: "turn.completed", usage: { input_tokens: 10, output_tokens: 5 } })}\n`, stderr: "", timedOut: false };
  };
  const out = sink();
  const err = sink();
  const code = await reviewCommand(["run", "--plan", p.plan_file], { cwd: dir, env, stdout: out.stream, stderr: err.stream, kit, childRunner });
  assert.equal(code, 0, err.text());
  const result = JSON.parse(out.text());
  assert.equal(seen.file, "codex");
  assert.equal(result.runner, "codex");
  assert.equal(result.model, "codex-self-reported");
  assert.match(result.said, /Codex/);
  assert.match(result.said, /codex-self-reported/);
  assert.equal(fs.readFileSync(result.report, "utf8"), "# Cabinet report\n");
  const [line] = kit.ledger.readLedger({ name: "super-outer", env }).lines;
  assert.deepEqual([line.runner, line.host, line.model], ["codex", "claude", "codex-self-reported"]);
  assert.equal(line.refs.report, result.report);
});

test("under auto, Claude's usage limit moves the run to Codex once, and the report says so", { skip: NEEDS_KIT }, async () => {
  const kit = await loadKit();
  const env = freshEnv({ SUPER_OUTER_CLIENT: "" });
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  delete env.CODEX_THREAD_ID;
  const { dir } = repo();
  const p = await plan(env, dir, { kit, check: "breaker", tier: "T1", host: "local" });
  assert.deepEqual([p.runner.runner, p.runner.via], ["claude", "consult"]);
  const calls = [];
  const childRunner = async ({ file, args }) => {
    calls.push(file);
    if (file === "claude") return { exitCode: 1, stdout: "", stderr: "Claude AI usage limit reached|1765400000", timedOut: false };
    const answerFile = args.join(" ").match(/Write your answer to (\S+answer\.json)/)[1];
    fs.writeFileSync(answerFile, JSON.stringify({ model: "codex-model", earlier: [], new_findings: [] }));
    return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
  };
  const result = await runReview({ plan: p, env, kit, childRunner });
  assert.deepEqual(calls, ["claude", "codex"]);
  assert.deepEqual(result.switched, { from: "claude", to: "codex", because: "Claude returned a rate or usage limit." });
  assert.equal(result.runner, "codex");
  const named = await plan(env, dir, { kit, check: "breaker", tier: "T1", host: "local", runner: "claude" });
  calls.length = 0;
  const stayed = await runReview({ plan: named, env, kit, childRunner });
  assert.deepEqual(calls, ["claude"], "a runner the owner named is not switched");
  assert.equal(stayed.outcome, "environment-blocked");
  assert.equal(stayed.env_reports[0].kind, "quota");
});

test("a T3 run whose Codex is out of usage moves to Claude in a fresh session, records that the other-agent rule was waived, and never blames the computer", { skip: NEEDS_KIT }, async () => {
  const kit = await loadKit();
  const env = freshEnv();
  const { dir } = repo();
  const p = await plan(env, dir, { kit, check: "cabinet", tier: "T3", protectedPath: true, requestText: "add a password reset flow" });
  assert.deepEqual([p.runner.runner, p.runner.reason, p.runner.via], ["codex", "ladder-T3", "consult"]);
  const calls = [];
  const childRunner = async ({ file, args }) => {
    calls.push(file);
    if (file === "codex") return { exitCode: 1, stdout: "", stderr: "You've hit your usage limit. Upgrade to Pro or try again at 9:00 PM.", timedOut: false };
    const answerFile = args.join(" ").match(/Write your answer to (\S+answer\.json)/)[1];
    fs.writeFileSync(answerFile, JSON.stringify({ model: "claude-opus-5-5", earlier: [], new_findings: [] }));
    return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
  };
  const result = await runReview({ plan: p, env, kit, childRunner });
  assert.deepEqual(calls, ["codex", "claude"], "the run moved to a fresh Claude session");
  assert.equal(result.outcome, "completed");
  assert.equal(result.runner, "claude");
  assert.deepEqual(result.switched, { from: "codex", to: "claude", because: "Codex ran out of usage.", waived: "other-agent" });
  assert.match(result.said, /Codex ran out of usage/);
  assert.match(result.said, /waived/);
  assert.doesNotMatch(result.said, /problem with this computer/);
  const line = kit.ledger.readLedger({ name: "super-outer", env }).lines.at(-1);
  assert.equal(line.runner, "claude");
  assert.match(line.note, /other agent's model was waived/);

  // A runner the owner named is not moved: the message says Codex ran out of usage and what to do next.
  const named = await plan(env, dir, { kit, check: "cabinet", tier: "T3", protectedPath: true, runner: "codex" });
  calls.length = 0;
  const stayed = await runReview({ plan: named, env, kit, childRunner });
  assert.deepEqual(calls, ["codex"]);
  assert.equal(stayed.outcome, "environment-blocked");
  assert.equal(stayed.env_reports[0].kind, "quota");
  assert.match(stayed.said, /Codex ran out of usage/);
  assert.match(stayed.said, /--runner claude/);
  assert.doesNotMatch(stayed.said, /problem with this computer/);

  // Both out: Codex ran out, the run moved to Claude, and Claude ran out too.
  // The line must not send the owner back to Codex, which has just run out.
  // A fresh project: this one has used its runs on the other agent.
  const fresh = freshEnv();
  const both = await plan(fresh, repo().dir, { kit, check: "cabinet", tier: "T3", protectedPath: true });
  calls.length = 0;
  const bothOut = async ({ file }) => {
    calls.push(file);
    return file === "codex"
      ? { exitCode: 1, stdout: "", stderr: "You've hit your usage limit. Upgrade to Pro or try again at 9:00 PM.", timedOut: false }
      : { exitCode: 1, stdout: "", stderr: "Claude AI usage limit reached|1765400000", timedOut: false };
  };
  const neither = await runReview({ plan: both, env: fresh, kit, childRunner: bothOut });
  assert.deepEqual(calls, ["codex", "claude"]);
  assert.equal(neither.outcome, "environment-blocked");
  assert.match(neither.said, /Claude ran out of usage/);
  assert.match(neither.said, /Codex/, "the line says Codex ran out as well");
  assert.doesNotMatch(neither.said, /--runner/, "neither agent can run it now");
  assert.doesNotMatch(neither.said, /problem with this computer/);
});

test("a run the machine stopped is environment-blocked, kept apart from product problems, and never the base for the next run", { skip: NEEDS_KIT }, async () => {
  const kit = await loadKit();
  const env = freshEnv();
  const { dir, change } = repo();
  const first = await plan(env, dir, { kit, check: "cabinet", tier: "T2" });
  const done = recordReview({ plan: first, kit, env, answer: { earlier: [], new_findings: [{ title: "Save button does nothing", severity: "important", surface: "checkout", real: true, p99: true }] } });
  change("src/checkout/components/Button.js");
  const second = await plan(env, dir, { kit, check: "cabinet", tier: "T1" });
  const blocked = recordReview({ plan: second, kit, env, answer: { completed: false, earlier: [], new_findings: [], env_reports: [{ kind: "missing-binary", subject: "agent-browser", detail: "No seat could open the app: agent-browser is not installed.", severity: "blocking", seat: "Asha" }] } });
  assert.equal(blocked.outcome, "environment-blocked");
  assert.equal(blocked.new_findings.length, 0);
  assert.equal(blocked.env_reports[0].subject, "agent-browser");
  const open = kit.reportEnv.listEnvReports({ plugin: "super-outer", env });
  assert.equal(open.length, 1);
  const lines = kit.ledger.readLedger({ name: "super-outer", env }).lines;
  assert.ok(lines.at(-1).env_reports.includes(open[0].fingerprint));
  assert.ok(lines.at(-1).findings.every((f) => f.title !== "agent-browser"), "the machine problem is not a product finding");
  const third = await plan(env, dir, { kit, check: "cabinet", tier: "T1" });
  assert.equal(third.previous.ledger_line, done.ledger_line, "the next run builds on the last completed run");
  await assert.rejects(
    async () => recordReview({ plan: third, kit, env, answer: { earlier: third.plan.recheck.map((id) => ({ id, status: "open", evidence: "re-ran; still broken" })), new_findings: [{ title: "agent-browser missing", severity: "important", surface: "checkout", real: true, p99: true, kind: "missing-binary" }] } }),
    /could not be merged/,
    "a machine problem dressed as a finding is refused",
  );
  assert.equal(kit.ledger.readLedger({ name: "super-outer", env }).lines.at(-1).outcome, "failed");
});

test("Codex missing from the machine is an environment problem, not a product finding", { skip: NEEDS_KIT }, async () => {
  const kit = await loadKit();
  const env = freshEnv();
  const { dir } = repo();
  const p = await plan(env, dir, { kit, check: "breaker", tier: "T1", runner: "codex" });
  const childRunner = async () => ({ exitCode: 127, stdout: "", stderr: "spawn codex ENOENT", timedOut: false });
  const result = await runReview({ plan: p, env, kit, childRunner });
  assert.equal(result.outcome, "environment-blocked");
  assert.equal(result.env_reports[0].kind, "missing-binary");
  assert.equal(result.new_findings.length, 0);
});

test("a problem a run missed is recorded as escaped and comes back as an open finding", { skip: NEEDS_KIT }, async () => {
  const kit = await loadKit();
  const env = freshEnv();
  const { dir, change } = repo();
  const first = await plan(env, dir, { kit, check: "cabinet", tier: "T2" });
  const run = recordReview({ plan: first, kit, env, answer: { earlier: [], new_findings: [] } });
  const escaped = recordEscaped({ cwd: dir, env, kit, check: "cabinet", title: "Staff could see a student's answers", surface: "profile" });
  assert.equal(escaped.missed_by, run.ledger_line);
  change("src/profile/Photo.js");
  const next = await plan(env, dir, { kit, check: "cabinet", tier: "T1" });
  assert.deepEqual(next.plan.recheck, [escaped.finding], "the next run on that surface re-checks the miss");
  const view = ledgerView({ cwd: dir, env, kit, check: "cabinet" }).checks[0];
  assert.equal(view.findings[0].escaped, true);
  assert.equal(view.findings[0].status, "open");
  assert.throws(() => recordEscaped({ cwd: repo().dir, env, kit, check: "cabinet", title: "anything" }), /no completed cabinet run/i);
});

test("the review command refuses unclear requests with a usage exit, and a plan for this session is not handed away", { skip: NEEDS_KIT }, async () => {
  const kit = await loadKit();
  const env = freshEnv();
  const { dir } = repo();
  const run = async (argv) => {
    const out = sink();
    const err = sink();
    const code = await reviewCommand(argv, { cwd: dir, env, stdout: out.stream, stderr: err.stream, kit });
    return { code, out: out.text(), err: err.text() };
  };
  assert.equal((await run(["plan"])).code, 2);
  assert.equal((await run(["plan", "--check", "cabinet", "--runner", "gemini"])).code, 2);
  assert.equal((await run(["frobnicate"])).code, 2);
  const planned = await run(["plan", "--check", "cabinet", "--tier", "T0"]);
  assert.equal(planned.code, 0, planned.err);
  const summary = JSON.parse(planned.out);
  assert.equal(summary.ladder.runs, false);
  const handed = await run(["run", "--plan", summary.plan_file]);
  assert.equal(handed.code, 2, "a plan for this session runs here");
  const nested = await reviewCommand(["plan", "--check", "cabinet"], { cwd: dir, env: { ...env, SUPER_OUTER_CONSULT_DEPTH: "1" }, stdout: sink().stream, stderr: sink().stream, kit });
  assert.equal(nested, 1, "a delegated reviewer plans no run of its own");
});

// ---------------------------------------------------------------------------
// From the last Codex walk: what the owner asked reaches the brief, and a
// Codex run uses the model and effort the machine config names.

const machineConfig = (env, value) => {
  const file = path.join(env.HARNESS_KIT_CONFIG_HOME, "harness-kit", "machine.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ schema_version: "1.0.0", ...value }));
};

test("the owner's words from --request or --request-file reach the brief the runner follows", { skip: NEEDS_KIT }, async () => {
  const kit = await loadKit();
  const env = freshEnv();
  const { dir } = repo();
  const asked = "Run the cabinet on the new quiz flow: students on slow phones, and a teacher who sets the timer.";
  const fromText = await plan(env, dir, { kit, check: "cabinet", tier: "T2", requestText: asked });
  const brief = fs.readFileSync(fromText.brief_file, "utf8");
  assert.match(brief, /^## What the owner asked$/m);
  assert.ok(brief.includes(asked), brief);

  const requestFile = path.join(dir, "ask.txt");
  fs.writeFileSync(requestFile, "Break the booking service the way a careless phone user would. Key: sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789abcdefghij\n");
  const out = sink();
  const err = sink();
  const code = await reviewCommand(["plan", "--check", "breaker", "--tier", "T1", "--request-file", requestFile], { cwd: dir, env, stdout: out.stream, stderr: err.stream, kit });
  assert.equal(code, 0, err.text());
  const fromFile = fs.readFileSync(JSON.parse(out.text()).brief_file, "utf8");
  assert.match(fromFile, /careless phone user/);
  assert.doesNotMatch(fromFile, /sk-ant-api03-abcdefghij/, "a key in the owner's words is not copied into the brief");

  const none = await plan(env, dir, { kit, check: "cabinet", tier: "T2" });
  assert.doesNotMatch(fs.readFileSync(none.brief_file, "utf8"), /What the owner asked/, "no request, no empty section");
});

test("a Codex run is started with the machine config's model and effort, and the ledger line records both", { skip: NEEDS_KIT }, async () => {
  const kit = await loadKit();
  const env = freshEnv();
  machineConfig(env, { runners: { codex: { model: "codex-machine-model", effort: "xhigh" } } });
  const seats = seatPlan({ runner: "codex", tier: "T1", env });
  assert.deepEqual([seats.model, seats.effort, seats.source], ["codex-machine-model", "xhigh", "machine-config"]);
  const { dir } = repo();
  const p = await plan(env, dir, { kit, check: "breaker", tier: "T1", runner: "codex" });
  assert.match(fs.readFileSync(p.brief_file, "utf8"), /codex-machine-model at xhigh effort/);
  let seen;
  const childRunner = async ({ file, args }) => {
    seen = { file, args };
    const answerFile = args.join(" ").match(/Write your answer to (\S+answer\.json)/)?.[1] ?? args.join(" ").match(/to this file: (\S+answer\.json)/)[1];
    fs.writeFileSync(answerFile, JSON.stringify({ model: "something-else", earlier: [], new_findings: [] }));
    return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
  };
  const result = await runReview({ plan: p, env, kit, childRunner });
  assert.equal(seen.file, "codex");
  const at = (flag) => seen.args.indexOf(flag);
  assert.equal(seen.args[at("-m") + 1], "codex-machine-model", seen.args.join(" "));
  assert.ok(seen.args.includes("model_reasoning_effort=xhigh"), seen.args.join(" "));
  assert.equal(result.model, "codex-machine-model", "the model Codex was started on, not the answer's own claim");
  const line = kit.ledger.readLedger({ name: "super-outer", env }).lines.at(-1);
  assert.equal(line.model, "codex-machine-model");
  assert.match(line.note, /xhigh effort/);
  assertValid("ledger-line", line);

  // Only the effort set: the tier's model choice stays Codex's own, the effort is the machine's.
  const second = freshEnv();
  machineConfig(second, { runners: { codex: { effort: "low" } } });
  const effortOnly = seatPlan({ runner: "codex", tier: "T3", env: second });
  assert.deepEqual([effortOnly.model, effortOnly.effort], [null, "low"]);
  // Nothing set: Codex's own model, effort by tier, as before.
  const plain = seatPlan({ runner: "codex", tier: "T3", env: freshEnv() });
  assert.deepEqual([plain.model, plain.effort, plain.source], [null, "high", "tier"]);
});
