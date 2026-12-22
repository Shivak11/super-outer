import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { adviceFor, testChanges } from "../src/gearbox/advice.mjs";
import { buildBrief, classifyOutcome, consult, consultantChanges, fallbackAnswer, makeCopy, normaliseRequest, removeCopy, reserveBudget, runChild, runUsage, MAX_CONSULTS, MAX_REVIEW_RUNS } from "../src/gearbox/consult.mjs";
import { baseRef } from "../src/gearbox/advice.mjs";
import { environmentHint, fingerprint, normaliseMessage, parseFailures, trajectory } from "../src/gearbox/fingerprint.mjs";
import { observe, toolCalls } from "../src/gearbox/observe.mjs";
import { readRun, recordRun, runTests } from "../src/gearbox/runner.mjs";
import { acquireLock, gearboxMode } from "../src/gearbox/store.mjs";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOOK = path.join(ROOT, "hooks", "super-outer-hook.mjs");

const freshEnv = (extra = {}) => {
  const base = tempDir("so-gearbox-");
  return isolatedEnv({ SUPER_OUTER_DATA_DIR: path.join(base, "data"), SUPER_OUTER_CONFIG_DIR: path.join(base, "config"), SUPER_OUTER_CLIENT: "claude", ...extra });
};

const repo = () => {
  const dir = fs.realpathSync(tempDir("so-gearbox-repo-"));
  const g = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { stdio: "pipe" });
  g("init", "-q");
  fs.mkdirSync(path.join(dir, "tests"));
  fs.writeFileSync(path.join(dir, "app.js"), "export const add = (a, b) => a + b;\n");
  fs.writeFileSync(path.join(dir, "tests", "app.test.js"), "test('adds', () => {});\n");
  g("add", "-A");
  g("commit", "-qm", "init");
  return { dir, g };
};

const sink = () => {
  let text = "";
  const stream = new Writable({ write(chunk, _e, cb) { text += chunk; cb(); } });
  return { stream, text: () => text };
};

const PYTEST = "FAILED tests/test_api.py::test_status - AssertionError: expected 200, got 500 at 0x7ffee1234abc after 12ms\n";

test("fingerprints ignore volatile detail but keep meaningful numbers", () => {
  const [a] = parseFailures(PYTEST);
  const [b] = parseFailures(PYTEST.replace("0x7ffee1234abc", "0x10a0b0c0d").replace("12ms", "340ms"));
  const [c] = parseFailures(PYTEST.replace("got 500", "got 404"));
  assert.equal(a.test, "tests/test_api.py::test_status");
  assert.equal(a.type, "AssertionError");
  assert.equal(fingerprint(a), fingerprint(b));
  assert.notEqual(fingerprint(a), fingerprint(c));
  assert.match(normaliseMessage("/private/var/folders/xy/T/tmp123/file.js:10:5 took 3.2s"), /^<tmp>:<line> took <dur>$/);
});

test("parses the common runners", () => {
  const cases = {
    "--- FAIL: TestParse (0.00s)\n    parse_test.go:12: expected 3": "TestParse",
    "test parser::tests::bad ... FAILED": "parser::tests::bad",
    "not ok 2 - rejects empty input\n  ---\n  error: 'Expected values to be strictly equal'\n  ...": "rejects empty input",
    "  ● Cart › removes an item\n\n    expect(received).toBe(expected)": "Cart › removes an item",
    "✖ saves the draft (4.1ms)\n  AssertionError [ERR_ASSERTION]: boom": "saves the draft",
  };
  for (const [output, id] of Object.entries(cases)) assert.equal(parseFailures(output)[0]?.test, id, output);
  assert.equal(parseFailures("✖ failing tests:")[0], undefined);
});

test("trajectory never counts incomplete evidence as progress", () => {
  const previous = { exit_code: 1, complete: true, fingerprints: ["a", "b"] };
  assert.equal(trajectory({ exitCode: 1, fingerprints: ["a", "b"], complete: true, previous }), "repeated");
  assert.equal(trajectory({ exitCode: 1, fingerprints: ["a"], complete: true, previous }), "improved");
  assert.equal(trajectory({ exitCode: 1, fingerprints: ["a"], complete: false, previous }), "unknown");
  assert.equal(trajectory({ exitCode: 1, fingerprints: ["a", "c"], complete: true, previous }), "changed");
  assert.equal(trajectory({ exitCode: 0, fingerprints: [], complete: true, previous }), "fixed");
  assert.equal(trajectory({ exitCode: 1, fingerprints: ["a"], complete: true, previous: null }), "first");
});

test("the same failure three times gives one line of advice naming the other agent", () => {
  const env = freshEnv();
  const { dir } = repo();
  const runs = [1, 2, 3].map(() => recordRun({ root: dir, command: "pytest -q", exitCode: 1, output: PYTEST, env }));
  assert.deepEqual(runs.map((r) => r.trajectory), ["first", "repeated", "repeated"]);
  assert.equal(runs[1].advice, null);
  assert.match(runs[2].advice, /3 runs in a row.*test_status.*Codex.*super-outer consult/);
  const fromCodex = adviceFor({ ...runs[2] }, { mode: "auto", host: "codex" });
  assert.match(fromCodex, /from Claude/);
  assert.match(adviceFor(runs[2], { mode: "consult", host: "claude" }), /Ask the owner/);
  assert.doesNotMatch(adviceFor(runs[2], { mode: "solo", host: "claude" }), /consult/);
  assert.equal(adviceFor(runs[2], { mode: "off" }), null);
});

test("an environment failure is named as the machine, not the code", () => {
  const env = freshEnv();
  const { dir } = repo();
  const run = recordRun({ root: dir, command: "npm test", exitCode: 127, output: "sh: vitest: command not found\n", env });
  assert.equal(environmentHint("connect ECONNREFUSED 127.0.0.1:5432"), "ECONNREFUSED");
  assert.match(run.advice, /failed on the machine/);
});

test("going green after deleting or skipping tests is named", () => {
  const env = freshEnv();
  const { dir } = repo();
  recordRun({ root: dir, command: "npm test", exitCode: 1, output: PYTEST, env });
  fs.writeFileSync(path.join(dir, "tests", "app.test.js"), "test.skip('adds', () => {});\n");
  assert.deepEqual(testChanges(dir), ["added a skip or only marker in tests/app.test.js"]);
  fs.rmSync(path.join(dir, "tests", "app.test.js"));
  const run = recordRun({ root: dir, command: "npm test", exitCode: 0, output: "ok", env });
  assert.equal(run.trajectory, "fixed");
  assert.match(run.advice, /deleted the test file tests\/app.test.js/);
});

test("the runner keeps the real exit code and prints markers at both ends", async () => {
  const env = freshEnv();
  const { dir } = repo();
  const out = sink();
  const err = sink();
  const code = await runTests([`printf '${PYTEST.trim()}\\n'; exit 3`], { cwd: dir, env, stdout: out.stream, stderr: err.stream });
  assert.equal(code, 3);
  const text = out.text();
  const id = text.match(/super-outer-test run=(\S+) started/)[1];
  assert.match(text, new RegExp(`super-outer-test run=${id} exit=3 failed=1 trajectory=first`));
  assert.equal(readRun(dir, id, env).exit_code, 3);
});

const truncatedPayloads = (id) => ({
  // Codex 0.169: a shortened output string, no exit code.
  codex: { hook_event_name: "PostToolUse", session_id: "s1", tool_name: "shell", tool_input: { command: "super-outer test -- pytest" }, tool_response: `super-outer-test run=${id} started\nFAILED tests/...[output truncated]` },
  // Claude Code: a tool-specific object.
  claude: { hook_event_name: "PostToolUse", session_id: "s2", tool_name: "Bash", tool_input: { command: "super-outer test -- pytest" }, tool_response: { stdout: `super-outer-test run=${id} started\n... (truncated)`, stderr: "", interrupted: false } },
});

test("the observer recovers the advice when the end of the output was cut off, for both hosts", () => {
  const env = freshEnv();
  const { dir } = repo();
  let run;
  for (let i = 0; i < 3; i += 1) run = recordRun({ root: dir, command: "pytest", exitCode: 1, output: PYTEST, env });
  for (const payload of Object.values(truncatedPayloads(run.id))) {
    assert.match(observe(payload, { root: dir, env }), /3 runs in a row/);
  }
  const complete = { tool_input: { command: "super-outer test -- pytest" }, tool_response: `super-outer-test run=${run.id} started\n...\nsuper-outer-test run=${run.id} exit=1 failed=1 trajectory=repeated\n` };
  assert.equal(observe(complete, { root: dir, env }), null, "silent when the agent already saw the end");
  assert.equal(observe(Object.values(truncatedPayloads(run.id))[0], { root: dir, env: { ...env, SUPER_OUTER_GEARBOX: "off" } }), null);
});

test("a plain test command gets a one-time nudge per session", () => {
  const env = freshEnv();
  const { dir } = repo();
  const payload = { session_id: "nudge", tool_input: { command: "npm test" }, tool_response: { stdout: "1 failing" } };
  assert.match(observe(payload, { root: dir, env }), /super-outer test --/);
  assert.equal(observe(payload, { root: dir, env }), null);
  assert.deepEqual(toolCalls({ tool_calls: [{ tool_input: { command: ["go", "test"] }, tool_response: "x" }] })[0].command, "go test");
});

test("the hook adds the recovered advice as context on PostToolUse", () => {
  const env = freshEnv();
  const { dir } = repo();
  let run;
  for (let i = 0; i < 3; i += 1) run = recordRun({ root: dir, command: "pytest", exitCode: 1, output: PYTEST, env });
  for (const [client, payload] of Object.entries(truncatedPayloads(run.id))) {
    const result = spawnSync(process.execPath, [HOOK, "PostToolUse"], { input: JSON.stringify({ ...payload, cwd: dir }), env: { ...env, SUPER_OUTER_CLIENT: client }, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.hookSpecificOutput.hookEventName, "PostToolUse");
    assert.match(parsed.hookSpecificOutput.additionalContext, /3 runs in a row/);
  }
  const silent = spawnSync(process.execPath, [HOOK, "PostToolUse"], { input: JSON.stringify({ ...truncatedPayloads(run.id).codex, cwd: dir }), env: { ...env, SUPER_OUTER_CONSULT_DEPTH: "1" }, encoding: "utf8" });
  assert.equal(silent.stdout.trim(), "", "a consultant's own hook stays quiet");
});

test("mode comes from the environment, then the config file, then auto", () => {
  const env = freshEnv();
  assert.equal(gearboxMode(env), "auto");
  fs.mkdirSync(env.SUPER_OUTER_CONFIG_DIR, { recursive: true });
  fs.writeFileSync(path.join(env.SUPER_OUTER_CONFIG_DIR, "gearbox.json"), JSON.stringify({ mode: "solo" }));
  assert.equal(gearboxMode(env), "solo");
  assert.equal(gearboxMode({ ...env, SUPER_OUTER_GEARBOX: "consult" }), "consult");
});

test("consultation requests are checked and given defaults", () => {
  const request = normaliseRequest({ purpose: "diagnose", question: "why?" }, { host: "claude" });
  assert.equal(request.to, "codex");
  assert.equal(request.stage, "A");
  assert.equal(request.effort, "high");
  assert.equal(normaliseRequest({ purpose: "review", question: "q" }, { host: "codex" }).to, "claude");
  assert.throws(() => normaliseRequest({ purpose: "implement", question: "q" }, { host: "claude" }), /purpose/);
  assert.throws(() => normaliseRequest({ to: "claude", purpose: "review", question: "q", effort: "ultra" }, { host: "codex" }), /Claude accepts/);
  assert.equal(normaliseRequest({ to: "codex", purpose: "review", question: "q", effort: "ultra" }, { host: "claude" }).effort, "ultra");
  assert.equal(normaliseRequest({ purpose: "review", question: "q", hypotheses: "it is the cache" }, { host: "claude" }).hypotheses, "", "stage A never carries hypotheses");
});

test("stage A briefs leave out the owner agent's hypotheses; stage B includes them", () => {
  const base = { root: "/r", copy: "/c", answerFile: "/c/a.md", failures: [], diffStat: "" };
  const a = buildBrief(normaliseRequest({ purpose: "diagnose", question: "q", hypotheses: "SECRET-HYPOTHESIS" }, { host: "claude" }), base);
  const b = buildBrief(normaliseRequest({ purpose: "diagnose", question: "q", stage: "B", hypotheses: "SECRET-HYPOTHESIS" }, { host: "claude" }), base);
  assert.doesNotMatch(a, /SECRET-HYPOTHESIS/);
  assert.match(b, /SECRET-HYPOTHESIS/);
  assert.match(a, /Write your complete answer.*\/c\/a\.md/);
});

// 21 December 2026: the user cabinet's test plan is written by the other agent with purpose `plan`, and a
// cabinet run on the other agent runs against the target its brief names, staging included.
test("a plan consultation writes the plan and changes no code; a consulted cabinet runs on the target its brief names", () => {
  const base = { root: "/r", copy: "/c", answerFile: "/c/a.md", failures: [], diffStat: "" };
  const plan = buildBrief(normaliseRequest({ purpose: "plan", question: "Write the cabinet's test plan." }, { host: "claude" }), base);
  assert.match(plan, /## Your job\nWrite the plan the question asks for/);
  assert.match(plan, /Do not review the change for bugs and do not change code/);
  assert.match(plan, /Write your complete answer.*\/c\/a\.md/);
  const cabinet = buildBrief(normaliseRequest({ purpose: "cabinet", question: "Run the cabinet." }, { host: "claude", reviewRun: true }), { ...base, answerFile: "/c/answer.json" });
  assert.match(cabinet, /against the target the brief names \(the staging the owner named for this run, or else a local copy started from this checkout\)/);
  assert.doesNotMatch(cabinet, /against that local copy only/);
});

test("budget: at most three consultations per task, reserved atomically", () => {
  const env = freshEnv();
  const { dir } = repo();
  const request = normaliseRequest({ purpose: "review", question: "q", timeout_s: 60 }, { host: "claude" });
  for (let i = 0; i < MAX_CONSULTS; i += 1) assert.equal(reserveBudget(dir, request, env).refused, null);
  assert.match(reserveBudget(dir, request, env).refused, /limit/);
});

test("a lock from a crashed process is taken over", () => {
  const env = freshEnv();
  const lockDir = path.join(env.SUPER_OUTER_DATA_DIR, "gearbox", "locks", "x");
  fs.mkdirSync(lockDir, { recursive: true });
  fs.writeFileSync(path.join(lockDir, "owner.json"), JSON.stringify({ pid: 999999, at: Date.now() }));
  const release = acquireLock("x", { env, waitMs: 0 });
  assert.ok(release);
  assert.equal(acquireLock("x", { env, waitMs: 0 }), null, "a live lock is respected");
  release();
});

test("the copy carries the owner's uncommitted work, and the consultant's writes stay in the copy", () => {
  const env = freshEnv();
  const { dir } = repo();
  fs.writeFileSync(path.join(dir, "app.js"), "export const add = (a, b) => a - b; // owner's edit\n");
  fs.writeFileSync(path.join(dir, "notes.md"), "untracked owner note\n");
  const { copy, snapshot } = makeCopy(dir, "t1", env);
  assert.match(fs.readFileSync(path.join(copy, "app.js"), "utf8"), /owner's edit/);
  assert.equal(fs.readFileSync(path.join(copy, "notes.md"), "utf8"), "untracked owner note\n");
  fs.writeFileSync(path.join(copy, "mockup.html"), "<h1>idea</h1>");
  fs.mkdirSync(path.join(copy, ".super-outer-consult"));
  fs.writeFileSync(path.join(copy, ".super-outer-consult", "answer.md"), "x");
  assert.deepEqual(consultantChanges(copy, snapshot), ["mockup.html"]);
  assert.equal(fs.existsSync(path.join(dir, "mockup.html")), false);
  assert.match(execFileSync("git", ["-C", dir, "status", "--short"], { encoding: "utf8" }), /M app.js/);
  removeCopy(dir, copy);
  assert.equal(fs.existsSync(copy), false);
});

test("a consultation reads the answer file even when a Stop hook replaced the last message", async () => {
  const env = freshEnv();
  const { dir } = repo();
  let seen;
  const fakeRunner = async ({ file, args, cwd, env: childEnv }) => {
    seen = { file, args, cwd, depth: childEnv.SUPER_OUTER_CONSULT_DEPTH };
    const answerFile = args.join(" ").match(/Write your answer to (\S+\.md)/)[1];
    fs.writeFileSync(answerFile, "Root cause: subtraction in add().\n");
    fs.writeFileSync(path.join(cwd, "fix-proposal.js"), "// proposal\n");
    return { exitCode: 0, stdout: JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Wiki disposition: no action needed" } }), stderr: "", timedOut: false };
  };
  const result = await consult({ purpose: "diagnose", question: "Why does add fail?" }, { cwd: dir, env, runner: fakeRunner });
  assert.equal(result.outcome, "ok");
  assert.equal(result.answer, "Root cause: subtraction in add().");
  assert.equal(result.answer_source, "answer_file");
  assert.equal(seen.file, "codex");
  assert.ok(seen.args.includes("workspace-write"));
  assert.equal(seen.depth, "1");
  assert.deepEqual(result.changed_files, ["fix-proposal.js"]);
  assert.ok(fs.existsSync(result.copy), "a copy with changes is kept for the owner agent");
  assert.equal(fs.existsSync(path.join(dir, "fix-proposal.js")), false);
  removeCopy(dir, result.copy);
});

test("consultations refuse recursion, a busy repository and solo mode", async () => {
  const { dir } = repo();
  const nested = await consult({ purpose: "review", question: "q" }, { cwd: dir, env: freshEnv({ SUPER_OUTER_CONSULT_DEPTH: "1" }) });
  assert.equal(nested.outcome, "refused");
  const solo = await consult({ purpose: "review", question: "q" }, { cwd: dir, env: freshEnv({ SUPER_OUTER_GEARBOX: "solo" }) });
  assert.match(solo.reason, /solo/);
  const env = freshEnv();
  const release = acquireLock(`consult-${(await import("../src/gearbox/store.mjs")).repoKey(dir)}`, { env });
  const busy = await consult({ purpose: "review", question: "q" }, { cwd: dir, env, runner: async () => assert.fail("must not run") });
  assert.match(busy.reason, /already running/);
  release();
});

test("outcomes and fallback answers are read from each host's output", () => {
  assert.equal(classifyOutcome({ exitCode: 1, timedOut: false, stderr: "You've hit your usage limit", stdout: "", answer: "" }), "rate_limited");
  assert.equal(classifyOutcome({ exitCode: 1, timedOut: false, stderr: "Not logged in. Please run /login", stdout: "", answer: "" }), "auth");
  assert.equal(classifyOutcome({ exitCode: 0, timedOut: true, stderr: "", stdout: "", answer: "" }), "timeout");
  assert.equal(classifyOutcome({ exitCode: 0, timedOut: false, stderr: "", stdout: "", answer: "" }), "invalid_output");
  assert.equal(fallbackAnswer("claude", '{"type":"result","result":"Looks fine."}'), "Looks fine.");
  assert.equal(fallbackAnswer("codex", '{"type":"item.completed","item":{"type":"agent_message","text":"A"}}\n{"type":"turn.completed"}'), "A");
});

test("the gearbox skill follows Anthropic's and OpenAI's skill rules", () => {
  const skill = fs.readFileSync(path.join(ROOT, "skills", "gearbox", "SKILL.md"), "utf8");
  const front = skill.match(/^---\n([\s\S]*?)\n---\n/)[1];
  const name = front.match(/^name: (.+)$/m)[1];
  const description = front.match(/^description: (.+)$/m)[1];
  assert.match(name, /^[a-z0-9-]{1,64}$/);
  assert.ok(!/anthropic|claude/.test(name));
  assert.ok(description.length <= 1024, `description is ${description.length} characters`);
  assert.doesNotMatch(description, /<[^>]+>/, "no XML tags or angle brackets");
  assert.match(description.slice(0, 120), /stuck/, "the key use case comes first");
  assert.ok(skill.split("\n").length < 500);
  // References are one level deep, and each one the skill names exists.
  const links = [...skill.matchAll(/\]\((references\/[^)]+)\)/g)].map((m) => m[1]);
  assert.deepEqual(links, ["references/consult.md"]);
  const reference = fs.readFileSync(path.join(ROOT, "skills", "gearbox", links[0]), "utf8");
  assert.doesNotMatch(reference, /\]\((?!https?:)[^)]+\.md\)/, "the reference links no further files");
  assert.match(reference, /^## Contents$/m);
});

test("repeated-failure advice names the gearbox skill file at the moment it is needed", async () => {
  const { GEARBOX_SKILL } = await import("../src/gearbox/advice.mjs");
  assert.ok(fs.existsSync(GEARBOX_SKILL));
  const env = freshEnv();
  const { dir } = repo();
  let run;
  for (let i = 0; i < 3; i += 1) run = recordRun({ root: dir, command: "pytest", exitCode: 1, output: PYTEST, env });
  assert.ok(run.advice.endsWith(`How: ${GEARBOX_SKILL}`));
});

// Regression tests for the independent review of 3 December 2026.

test("review 1: Claude's failed-call event gets the same recovery", () => {
  const env = freshEnv();
  const { dir } = repo();
  let run;
  for (let i = 0; i < 3; i += 1) run = recordRun({ root: dir, command: "pytest", exitCode: 1, output: PYTEST, env });
  const payload = { hook_event_name: "PostToolUseFailure", session_id: "f1", cwd: dir, tool_name: "Bash", tool_input: { command: "super-outer test -- pytest" }, error: `Exit code 1\nsuper-outer-test run=${run.id} started\n... (truncated)` };
  const result = spawnSync(process.execPath, [HOOK, "PostToolUseFailure"], { input: JSON.stringify(payload), env: { ...env, SUPER_OUTER_CLIENT: "claude" }, encoding: "utf8" });
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.hookSpecificOutput.hookEventName, "PostToolUseFailure");
  assert.match(parsed.hookSpecificOutput.additionalContext, /3 runs in a row/);
});

test("review 2: whatever the consultant left running ends with it", async () => {
  const dir = tempDir("so-gearbox-child-");
  const pidFile = path.join(dir, "pid");
  const result = await runChild({ file: "sh", args: ["-c", `sleep 300 > /dev/null 2>&1 & echo $! > "${pidFile}"`], cwd: dir, env: process.env, timeoutMs: 10_000 });
  assert.equal(result.exitCode, 0);
  const pid = Number(fs.readFileSync(pidFile, "utf8"));
  await new Promise((resolve) => setTimeout(resolve, 400));
  let alive = true;
  try { process.kill(pid, 0); } catch { alive = false; }
  if (alive) process.kill(pid, "SIGKILL");
  assert.equal(alive, false, "the background process was left running");
});

test("review 3: a short request cannot take a long consultation's lock", () => {
  const env = freshEnv();
  const lockDir = path.join(env.SUPER_OUTER_DATA_DIR, "gearbox", "locks", "long");
  fs.mkdirSync(lockDir, { recursive: true });
  fs.writeFileSync(path.join(lockDir, "owner.json"), JSON.stringify({ pid: process.pid, at: Date.now() - 4 * 60_000, lease_ms: 17 * 60_000, token: "theirs" }));
  assert.equal(acquireLock("long", { env, waitMs: 0, leaseMs: 60_000 }), null);
  fs.writeFileSync(path.join(lockDir, "owner.json"), JSON.stringify({ pid: process.pid, at: Date.now() - 18 * 60_000, lease_ms: 17 * 60_000, token: "theirs" }));
  const release = acquireLock("long", { env, waitMs: 0 });
  assert.ok(release, "an expired lease is taken over");
  const owner = JSON.parse(fs.readFileSync(path.join(lockDir, "owner.json"), "utf8"));
  fs.writeFileSync(path.join(lockDir, "owner.json"), JSON.stringify({ ...owner, token: "someone-else" }));
  release();
  assert.ok(fs.existsSync(lockDir), "release leaves a lock it no longer holds");
});

test("review 4: a failed setup gives the reservation back", async () => {
  const env = freshEnv();
  const { dir } = repo();
  for (let i = 0; i < MAX_CONSULTS + 1; i += 1) {
    const result = await consult({ purpose: "review", question: "q", timeout_s: 60 }, { cwd: dir, env, copier: () => { throw new Error("snapshot failed"); }, runner: async () => assert.fail("must not run") });
    assert.equal(result.outcome, "failed");
  }
  assert.equal(reserveBudget(dir, normaliseRequest({ purpose: "review", question: "q", timeout_s: 60 }, { host: "claude" }), env).refused, null);
});

test("review 5: each task record gets its own consultation allowance", () => {
  const env = freshEnv();
  const { dir } = repo();
  const taskFile = path.join(dir, ".engineering", "super-outer", "current-task.json");
  fs.mkdirSync(path.dirname(taskFile), { recursive: true });
  const request = normaliseRequest({ purpose: "review", question: "q", timeout_s: 60 }, { host: "claude" });
  fs.writeFileSync(taskFile, JSON.stringify({ task_id: "task-a" }));
  for (let i = 0; i < MAX_CONSULTS; i += 1) reserveBudget(dir, request, env);
  assert.match(reserveBudget(dir, request, env).refused, /limit/);
  fs.writeFileSync(taskFile, JSON.stringify({ task_id: "task-b" }));
  assert.equal(reserveBudget(dir, request, env).refused, null);
});

test("review 6: committed test deletions and skips are measured from the task's base", () => {
  const { dir, g } = repo();
  const base = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  fs.mkdirSync(path.join(dir, ".engineering", "super-outer"), { recursive: true });
  // Task records write the base as "ref@sha".
  fs.writeFileSync(path.join(dir, ".engineering", "super-outer", "current-task.json"), JSON.stringify({ task_id: "t", base: `main@${base}` }));
  fs.writeFileSync(path.join(dir, "tests", "more.test.js"), "test.only('x', () => {});\n");
  fs.rmSync(path.join(dir, "tests", "app.test.js"));
  g("add", "-A");
  g("commit", "-qm", "green at last");
  assert.equal(baseRef(dir), base);
  assert.deepEqual(testChanges(dir, baseRef(dir)).sort(), ["added a skip or only marker in tests/more.test.js", "deleted the test file tests/app.test.js"]);
});

test("review 7: different Rust failures are different", () => {
  const cargo = (got) => `test api::status ... FAILED\n\nfailures:\n\n---- api::status stdout ----\nthread 'api::status' panicked at src/api.rs:10:5:\nassertion \`left == right\` failed\n  left: ${got}\n right: 200\nnote: run with \`RUST_BACKTRACE=1\` environment variable to display a backtrace\n\nfailures:\n    api::status\n`;
  const [a] = parseFailures(cargo(500));
  const [b] = parseFailures(cargo(404));
  assert.match(a.message, /left: 500/);
  assert.notEqual(fingerprint(a), fingerprint(b));
  assert.equal(trajectory({ exitCode: 1, fingerprints: ["x"], complete: true, previous: { exit_code: 1, complete: true, fingerprints: ["x"] }, comparable: false }), "unknown");
});

test("review 8: runs in different folders or sessions are not compared", () => {
  const env = freshEnv();
  const { dir } = repo();
  fs.mkdirSync(path.join(dir, "web"));
  fs.mkdirSync(path.join(dir, "api"));
  recordRun({ root: dir, cwd: path.join(dir, "api"), command: "npm test", exitCode: 1, output: PYTEST, env });
  assert.equal(recordRun({ root: dir, cwd: path.join(dir, "web"), command: "npm test", exitCode: 0, output: "ok", env }).trajectory, "passed");
  assert.equal(recordRun({ root: dir, cwd: path.join(dir, "api"), command: "npm test", exitCode: 1, output: PYTEST, env }).trajectory, "repeated");
  assert.equal(recordRun({ root: dir, cwd: path.join(dir, "api"), command: "npm test", exitCode: 1, output: PYTEST, env: { ...env, CODEX_THREAD_ID: "another-session" } }).trajectory, "first");
});

test("review 9: a missing answer file is never filled from the last message", async () => {
  const env = freshEnv();
  const { dir } = repo();
  const runner = async () => ({ exitCode: 0, stdout: JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Wiki disposition: no action needed" } }), stderr: "", timedOut: false });
  const result = await consult({ purpose: "diagnose", question: "q" }, { cwd: dir, env, runner });
  assert.equal(result.outcome, "invalid_output");
  assert.equal(result.answer, null);
  assert.equal(result.last_message_unverified, "Wiki disposition: no action needed");
});

test("re-review: a background process holding the output does not keep a consultation open", async () => {
  const dir = tempDir("so-gearbox-child-");
  const pidFile = path.join(dir, "pid");
  const started = Date.now();
  const result = await runChild({ file: "sh", args: ["-c", `sleep 300 & echo $! > "${pidFile}"; echo done`], cwd: dir, env: process.env, timeoutMs: 20_000 });
  assert.equal(result.timedOut, false);
  assert.equal(result.exitCode, 0);
  assert.ok(Date.now() - started < 8000, "it finished soon after the consultant ended");
  const pid = Number(fs.readFileSync(pidFile, "utf8"));
  await new Promise((resolve) => setTimeout(resolve, 300));
  let alive = true;
  try { process.kill(pid, 0); } catch { alive = false; }
  if (alive) process.kill(pid, "SIGKILL");
  assert.equal(alive, false);
});

test("re-review: Rust's changing thread number does not make a repeat look new", () => {
  const cargo = (thread) => `test api::status ... FAILED\n\n---- api::status stdout ----\nthread 'api::status' (${thread}) panicked at src/api.rs:10:5:\nassertion failed\n  left: 500\n right: 200\n\nfailures:\n`;
  assert.equal(fingerprint(parseFailures(cargo(12345))[0]), fingerprint(parseFailures(cargo(12346))[0]));
});

test("a breaker or cabinet run reaches the other agent only through review run, and counts apart from consultations", () => {
  assert.throws(() => normaliseRequest({ purpose: "cabinet", question: "q" }, { host: "claude" }), /review plan/);
  const request = normaliseRequest({ purpose: "cabinet", question: "q", stage: "B", hypotheses: "h" }, { host: "claude", reviewRun: true });
  assert.equal(request.stage, "A", "a review run is always independent");
  assert.equal(request.timeout_s, 2700);
  const env = freshEnv();
  const { dir } = repo();
  for (let i = 0; i < MAX_REVIEW_RUNS; i += 1) assert.equal(reserveBudget(dir, request, env).refused, null);
  assert.match(reserveBudget(dir, request, env).refused, /cabinet runs/);
  assert.equal(reserveBudget(dir, normaliseRequest({ purpose: "review", question: "q", timeout_s: 60 }, { host: "claude" }), env).refused, null, "consultations keep their own allowance");
});

test("a review run on Codex opens the sandbox's network, reads answer.json and keeps the report after the copy goes", async () => {
  const env = freshEnv();
  const { dir } = repo();
  let seen;
  const childRunner = async ({ file, args, cwd }) => {
    seen = { file, args };
    const answerFile = args.join(" ").match(/Write your answer to (\S+answer\.json)/)[1];
    fs.mkdirSync(path.join(path.dirname(answerFile), "report"), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(answerFile), "report", "report.md"), "# Report\n");
    fs.writeFileSync(answerFile, JSON.stringify({ completed: true, earlier: [], new_findings: [] }));
    void cwd;
    return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
  };
  const reportTo = path.join(env.SUPER_OUTER_DATA_DIR, "reviews", "reports", "L-test");
  const result = await consult({ to: "codex", purpose: "cabinet", question: "brief", owner_asked: true }, { cwd: dir, env, runner: childRunner, reviewRun: true, reportTo });
  assert.equal(result.outcome, "ok");
  assert.ok(seen.args.includes("sandbox_workspace_write.network_access=true"));
  assert.deepEqual(JSON.parse(result.answer), { completed: true, earlier: [], new_findings: [] });
  assert.equal(fs.readFileSync(path.join(result.report_dir, "report.md"), "utf8"), "# Report\n");
  assert.equal(result.copy, null, "the throwaway copy is gone");
});

test("a run's own output says which models it used and what it cost; nothing is guessed", () => {
  const claude = runUsage("claude", `${JSON.stringify({ type: "result", total_cost_usd: 0.42, modelUsage: { "claude-opus-5-5": {}, "claude-haiku-5-5": {} } })}\n`);
  assert.deepEqual(claude, { models: ["claude-opus-5-5", "claude-haiku-5-5"], cost: { usd: 0.42, source: "reported" } });
  const codex = runUsage("codex", [JSON.stringify({ type: "turn.completed", usage: { input_tokens: 100, output_tokens: 20, cached_input_tokens: 5 } }), "not json"].join("\n"));
  assert.deepEqual(codex.cost, { usd: null, tokens: { input: 100, output: 20, cached_input: 5 }, source: "unknown" });
  assert.deepEqual(runUsage("codex", ""), { models: [], cost: { usd: null, source: "unknown" } });
});
