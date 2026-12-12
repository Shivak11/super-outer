/**
 * lib/ledger.mjs (DESIGN.md §3.9, §7.1) and the planted-fault tests L1–L4
 * (§13). Temporary homes only; GitHub is a fake object; nothing touches the
 * network or the real home.
 */
process.env.HARNESS_KIT_TEST = "1"; // a call that forgets `env` must be refused, never write into the real home

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  appendLine, ciLine, deltaBasis, deltasSinceFull, lastRun, ledgerPath, newFindingId, newLineId, readLedger, summarize, validateLine,
} from "../lib/ledger.mjs";
import { loadSchema, validate } from "../lib/schema.mjs";
import { cleanup, makeTempHome, snapshotTree } from "./helpers/tmp.mjs";

after(cleanup);

const LEDGER_MODULE = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "lib", "ledger.mjs");
const modeOf = (target) => fs.statSync(target).mode & 0o777;
const HEAD = "a".repeat(40);

const finding = (over = {}) => ({
  id: "F-0123456789", title: "Saved draft does not reopen after restart", severity: "important", real: true, p99: true, status: "new", surface: "resume-task", ...over,
});
const line = (over = {}) => ({
  project: "Owner/example-app", kind: "review", tier: "T2", check: "breaker", model: "claude-sonnet-5-5", host: "claude", runner: "claude",
  base: null, head: HEAD, outcome: "completed", findings: [finding()], minutes: 3.5, cost: { usd: 0.42, source: "reported" }, ci_minutes: null, ...over,
});
let clock = Date.parse("2026-12-11T09:00:00.000Z");
const tick = () => { clock += 60_000; return new Date(clock); };

test("ledgerPath is <data>/<name>/reviews/ledger.jsonl; <NAME>_DATA_DIR wins; a bad name is a usage error", () => {
  const temp = makeTempHome();
  assert.equal(ledgerPath({ name: "super-outer", env: temp.env }), path.join(temp.dataHome, "super-outer", "reviews", "ledger.jsonl"));
  assert.equal(ledgerPath({ name: "harness-kit", env: temp.env }), path.join(temp.dataHome, "harness-kit", "reviews", "ledger.jsonl"));
  const own = path.join(temp.home, "so-data");
  assert.equal(ledgerPath({ name: "super-outer", env: { ...temp.env, SUPER_OUTER_DATA_DIR: own } }), path.join(own, "reviews", "ledger.jsonl"));
  assert.throws(() => ledgerPath({ name: "../x", env: temp.env }), (error) => error.code === "bad-plugin-id" && error.exit === 2);
});

test("newLineId matches the ledger line id pattern and reads the injected clock", () => {
  const pattern = new RegExp(loadSchema("ledger-line").$defs.lineId.pattern);
  const id = newLineId();
  assert.match(id, pattern);
  const fixed = newLineId({ now: () => Date.parse("2026-12-11T09:30:00.000Z") });
  assert.match(fixed, pattern);
  assert.equal(fixed.split("-")[1], Date.parse("2026-12-11T09:30:00.000Z").toString(36));
  assert.notEqual(newLineId(), newLineId(), "8 random hex digits keep two ids in one millisecond apart");
});

test("L1: unknown severity, finding without id, relative refs path and an extra property are refused (exit 1); the file is unchanged", () => {
  const temp = makeTempHome();
  const first = appendLine({ name: "example", line: line(), env: temp.env, now: tick });
  assert.deepEqual(validateLine(first), []);
  const before = snapshotTree(temp.dataHome);
  const planted = {
    "unknown severity": line({ findings: [finding({ severity: "critical" })] }),
    "finding without id": line({ findings: [(({ id, ...rest }) => rest)(finding())] }),
    "relative refs path": line({ refs: { report: "reviews/reports/r1.md" } }),
    "extra property": line({ reviewer_mood: "tired" }),
  };
  const expectedError = {
    "unknown severity": /critical/,
    "finding without id": /"id"/,
    "relative refs path": /refs\.report/,
    "extra property": /reviewer_mood/,
  };
  for (const [name, broken] of Object.entries(planted)) {
    assert.ok(validateLine({ schema: "harness-kit/ledger-line@1", id: newLineId(), at: new Date(clock).toISOString(), ...broken }).length > 0, `${name}: validateLine accepted it`);
    assert.throws(() => appendLine({ name: "example", line: broken, env: temp.env, now: tick }), (error) => {
      assert.equal(error.code, "schema-invalid", name);
      assert.equal(error.exit, 1, name);
      assert.ok(error.errors.some((message) => expectedError[name].test(message)), `${name}: ${error.errors.join(" | ")}`);
      return true;
    });
  }
  assert.deepEqual(snapshotTree(temp.dataHome), before, "a refused line leaves the ledger byte-identical");
  assert.equal(readLedger({ name: "example", env: temp.env }).lines.length, 1);
  assert.throws(() => appendLine({ name: "example", line: "not an object", env: temp.env }), (error) => error.exit === 1);
});

test("L2: 20 child processes append at once: 20 parseable lines, file 0600, folder 0700", async () => {
  const temp = makeTempHome();
  // Each line is about 30 KB (150 findings), so a writer that split its write would interleave.
  const findings = Array.from({ length: 150 }, (_, index) => finding({
    id: `F-${crypto.createHash("sha256").update(String(index)).digest("hex").slice(0, 10)}`,
    title: `Planted finding number ${index} with a title long enough to make the line large ${"x".repeat(60)}`,
  }));
  const script = "const { appendLine } = await import(process.env.KIT_LEDGER_MODULE); appendLine({ name: 'example', line: JSON.parse(process.env.KIT_LINE), env: process.env });";
  const children = Array.from({ length: 20 }, (_, index) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...temp.env, KIT_LEDGER_MODULE: LEDGER_MODULE, KIT_LINE: JSON.stringify(line({ findings, note: `child ${index}` })) },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`child ${index} exited ${code}: ${stderr}`))));
  }));
  await Promise.all(children);
  const { lines, bad_lines } = readLedger({ name: "example", env: temp.env });
  assert.deepEqual(bad_lines, []);
  assert.equal(lines.length, 20);
  assert.equal(new Set(lines.map((entry) => entry.note)).size, 20);
  assert.equal(new Set(lines.map((entry) => entry.id)).size, 20);
  assert.ok(lines.every((entry) => entry.findings.length === 150));
  const file = ledgerPath({ name: "example", env: temp.env });
  assert.equal(fs.readFileSync(file, "utf8").split("\n").filter(Boolean).length, 20);
  assert.equal(modeOf(file), 0o600);
  assert.equal(modeOf(path.dirname(file)), 0o700);
  assert.equal(modeOf(path.dirname(path.dirname(file))), 0o700);
});

test("appendLine tightens a ledger file and folder that something else made too open", () => {
  const temp = makeTempHome();
  const file = ledgerPath({ name: "example", env: temp.env });
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o755 });
  fs.chmodSync(path.dirname(file), 0o755);
  fs.writeFileSync(file, "", { mode: 0o644 });
  fs.chmodSync(file, 0o644);
  appendLine({ name: "example", line: line(), env: temp.env });
  assert.equal(modeOf(file), 0o600);
  assert.equal(modeOf(path.dirname(file)), 0o700);
});

test("L3: newFindingId is stable, ignores case and punctuation, and changes with check, surface or seed", () => {
  const base = { check: "cabinet", surface: "checkout", title: "Pay button hidden under the keyboard on phones", seed: "Owner/example-shop|1111111111111111111111111111111111111111" };
  const id = newFindingId(base);
  assert.match(id, /^F-[a-f0-9]{10}$/);
  assert.equal(newFindingId(base), id, "same inputs twice, same id");
  for (const variant of ["PAY BUTTON hidden under the keyboard on phones!", "Pay button: hidden, under the keyboard (on phones).", "  Pay   button hidden under the keyboard on phones  ", "“Pay button” hidden under the keyboard — on phones"]) {
    assert.equal(newFindingId({ ...base, title: variant }), id, `title variant ${JSON.stringify(variant)}`);
  }
  assert.notEqual(newFindingId({ ...base, check: "breaker" }), id);
  assert.notEqual(newFindingId({ ...base, surface: "profile" }), id);
  assert.notEqual(newFindingId({ ...base, surface: null }), id);
  assert.notEqual(newFindingId({ ...base, seed: "Owner/other-shop|1111111111111111111111111111111111111111" }), id);
  assert.notEqual(newFindingId({ ...base, title: "Pay button hidden under the keyboard on tablets" }), id);
  // Known answers, computed independently (Python hashlib) from "check|surface|normalized title|seed".
  const seed = "Owner/example-shop|2222222222222222222222222222222222222222";
  assert.equal(newFindingId({ check: "cabinet", surface: "checkout", title: "Total flickers to zero while the discount loads", seed }), "F-430e25a70a");
  assert.equal(newFindingId({ check: "cabinet", surface: "search", title: "Search box loses focus after the first result loads", seed }), "F-406b2c5864");
  assert.throws(() => newFindingId({ surface: "x", title: "A title" }), (error) => error.exit === 2);
  assert.throws(() => newFindingId({ check: "cabinet", title: "?!" }), (error) => error.exit === 2);
});

// A fake of git-compare.createGitHub(): answers the routes given, records every route asked.
function fakeGitHub(routes) {
  const asked = [];
  return {
    asked,
    async get(route) {
      asked.push(route);
      if (!(route in routes)) throw Object.assign(new Error(`unexpected route ${route}`), { code: "github-not-found" });
      return structuredClone(routes[route]);
    },
  };
}

const CI_CONFIG = Object.freeze({
  plugin: { id: "example" },
  github: { repo: "Owner/example" },
  ci: {
    workflow_path: ".github/workflows/ci.yml",
    workflow_name: "CI",
    lanes: {
      required: { budget_minutes: 5, jobs: ["Required"] },
      release: { budget_minutes: 15, jobs: ["Release (macos-latest)", "Release (ubuntu-latest)"] },
      nightly: { cron: "17 21 * * *" },
    },
  },
});
const SHA = "c".repeat(40);
const at = (minute) => new Date(Date.parse("2026-12-11T08:00:00Z") + minute * 60_000).toISOString();
const run = (over = {}) => ({
  id: 9001, run_number: 42, run_attempt: 2, head_sha: SHA, path: ".github/workflows/ci.yml@refs/heads/main", event: "push",
  status: "completed", conclusion: "success", created_at: at(0), repository: { full_name: "Owner/example" }, ...over,
});
const jobs = (macMinutes) => ({
  total_count: 3,
  jobs: [
    { name: "Required", started_at: at(0), completed_at: at(4.2), conclusion: "success", labels: ["ubuntu-latest"] },
    { name: "Release (macos-latest)", started_at: at(5), completed_at: at(5 + macMinutes), conclusion: "success", labels: ["macos-latest"] },
    { name: "Release (ubuntu-latest)", started_at: at(5), completed_at: at(14.3), conclusion: "success", labels: ["ubuntu-latest"] },
  ],
});

test("L4: ciLine from a fake macOS + Ubuntu jobs list: ci_minutes is the sum, over_budget against the lane budgets", async () => {
  const runs = {
    total_count: 4,
    workflow_runs: [
      run({ id: 9000, run_number: 41 }),
      run(),
      run({ id: 9100, run_number: 99, path: ".github/workflows/docs.yml@refs/heads/main" }),
      run({ id: 9200, run_number: 98, repository: { full_name: "Fork/example" } }),
    ],
  };
  const jobsRoute = "repos/Owner/example/actions/runs/9001/attempts/2/jobs?per_page=100";
  const over = fakeGitHub({ [`repos/Owner/example/actions/runs?head_sha=${SHA}&per_page=100`]: runs, [jobsRoute]: jobs(16.5) });
  const overLine = await ciLine({ config: CI_CONFIG, github: over, sha: SHA, now: () => new Date("2026-12-11T09:00:00Z") });
  assert.deepEqual(validateLine(overLine), []);
  assert.equal(overLine.kind, "ci");
  assert.equal(overLine.ci_minutes, 30, "4.2 + 16.5 + 9.3");
  assert.deepEqual(overLine.ci.jobs, [
    { name: "Required", minutes: 4.2, os: "linux", conclusion: "success" },
    { name: "Release (macos-latest)", minutes: 16.5, os: "macos", conclusion: "success" },
    { name: "Release (ubuntu-latest)", minutes: 9.3, os: "linux", conclusion: "success" },
  ]);
  assert.equal(overLine.ci.over_budget, true, "the macOS release job ran 16.5 of 15 minutes");
  assert.equal(overLine.ci.lane, "mixed", "required and release jobs in one run");
  assert.equal(overLine.ci.run_id, 9001, "the newest run of ci.yml in this repo, not docs.yml or a fork");
  assert.equal(overLine.ci.run_attempt, 2);
  assert.equal(overLine.head, SHA);
  assert.equal(overLine.minutes, 21.5, "wall clock from the first start to the last finish");
  assert.equal(overLine.check, "ci-mixed");
  assert.equal(overLine.plugin, "example");
  assert.deepEqual(over.asked, [`repos/Owner/example/actions/runs?head_sha=${SHA}&per_page=100`, jobsRoute]);

  const under = fakeGitHub({ "repos/Owner/example/actions/runs/9001": run(), [jobsRoute]: jobs(12) });
  const underLine = await ciLine({ config: CI_CONFIG, github: under, runId: 9001 });
  assert.equal(underLine.ci_minutes, 25.5, "4.2 + 12 + 9.3");
  assert.equal(underLine.ci.over_budget, false);

  const requiredOnly = fakeGitHub({
    "repos/Owner/example/actions/runs/9001": run({ event: "pull_request" }),
    [jobsRoute]: { total_count: 1, jobs: [{ name: "Required", started_at: at(0), completed_at: at(6), conclusion: "failure", runner_name: "GitHub Actions 3", labels: ["ubuntu-latest"] }] },
  });
  const requiredLine = await ciLine({ config: CI_CONFIG, github: requiredOnly, runId: 9001 });
  assert.equal(requiredLine.ci.lane, "required");
  assert.equal(requiredLine.check, "ci-required");
  assert.equal(requiredLine.ci.over_budget, true, "6 of 5 minutes");
  assert.equal(requiredLine.outcome, "completed", "a failed test run still ran to its end");

  const temp = makeTempHome();
  assert.equal(appendLine({ name: "example", line: overLine, env: temp.env }).id, overLine.id);
  assert.equal(readLedger({ name: "example", env: temp.env, filter: { kind: "ci" } }).lines[0].ci_minutes, 30);
});

test("ciLine refuses an unfinished run, a missing run and a malformed request", async () => {
  const pending = fakeGitHub({ "repos/Owner/example/actions/runs/9001": run({ status: "in_progress", conclusion: null }) });
  await assert.rejects(ciLine({ config: CI_CONFIG, github: pending, runId: 9001 }), (error) => error.code === "ci-run-not-finished" && error.exit === 1);
  const none = fakeGitHub({ [`repos/Owner/example/actions/runs?head_sha=${SHA}&per_page=100`]: { total_count: 0, workflow_runs: [] } });
  await assert.rejects(ciLine({ config: CI_CONFIG, github: none, sha: SHA }), (error) => error.code === "no-run" && error.exit === 1);
  const mismatch = fakeGitHub({ "repos/Owner/example/actions/runs/9001": run() });
  await assert.rejects(ciLine({ config: CI_CONFIG, github: mismatch, runId: 9001, sha: "d".repeat(40) }), (error) => error.code === "run-sha-mismatch");
  await assert.rejects(ciLine({ config: CI_CONFIG, github: none }), (error) => error.exit === 2);
  await assert.rejects(ciLine({ config: CI_CONFIG, github: none, sha: "HEAD" }), (error) => error.code === "bad-sha" && error.exit === 2);
  await assert.rejects(ciLine({ config: CI_CONFIG, sha: SHA }), (error) => error.exit === 2);
  await assert.rejects(ciLine({ github: none, sha: SHA }), (error) => error.exit === 2);
  const scheduled = fakeGitHub({
    "repos/Owner/example/actions/runs/9001": run({ event: "schedule", conclusion: "cancelled" }),
    "repos/Owner/example/actions/runs/9001/attempts/2/jobs?per_page=100": { total_count: 1, jobs: [{ name: "Nightly (drift)", started_at: at(0), completed_at: at(31), conclusion: "cancelled" }] },
  });
  const nightly = await ciLine({ config: CI_CONFIG, github: scheduled, runId: 9001 });
  assert.equal(nightly.ci.lane, "nightly");
  assert.equal(nightly.ci.over_budget, false, "the nightly lane has no budget");
  assert.equal(nightly.outcome, "aborted");
  assert.equal(nightly.ci.jobs[0].os, "unknown");
});

test("validateLine: rules the schema cannot say", () => {
  const example = loadSchema("ledger-line").examples[0];
  assert.deepEqual(validateLine(example), []);
  const full = (over) => ({ ...example, ...over });
  assert.match(validateLine(full({ findings: [example.findings[0], example.findings[0]] })).join(), /appears twice/);
  assert.match(validateLine(full({ kind: "ci" })).join(), /ci block/);
  assert.match(validateLine(full({ kind: "trigger" })).join(), /trigger block/);
  const { delta, ...withoutDelta } = example;
  assert.ok(delta);
  assert.match(validateLine(withoutDelta).join(), /delta block/);
  assert.match(validateLine(full({ outcome: "environment-blocked" })).join(), /env_reports/);
  assert.deepEqual(validateLine(full({ outcome: "environment-blocked", env_reports: ["E-0123456789abcdef"] })), []);
  assert.match(validateLine(full({ findings: [{ ...example.findings[0], title: "Leaked sk-ant-api03-abcdefghijklmnop in the log" }] })).join(), /secret/);
  assert.match(validateLine(full({ note: "token ghp_abcdefghijklmnopqrstuvwxyz0123" })).join(), /secret/);
  assert.deepEqual(validateLine(full({ findings: [{ ...example.findings[0], title: "Export of src/components/checkout/PaymentButtonForMobile fails" }] })), [], "a long path is not a secret");
  assert.ok(validateLine(null).length > 0);
});

test("readLedger filters by project, check, kind and since; unparseable and invalid lines are counted, never returned", () => {
  const temp = makeTempHome();
  assert.deepEqual(readLedger({ name: "example", env: temp.env }), { lines: [], bad_lines: [] }, "no ledger yet");
  appendLine({ name: "example", line: line({ at: "2026-12-01T10:00:00.000Z" }), env: temp.env });
  appendLine({ name: "example", line: line({ check: "cabinet", at: "2026-12-05T10:00:00.000Z" }), env: temp.env });
  const file = ledgerPath({ name: "example", env: temp.env });
  fs.appendFileSync(file, "{ not json\n");
  fs.appendFileSync(file, `${JSON.stringify({ schema: "harness-kit/ledger-line@1", hand_edited: true })}\n`);
  appendLine({ name: "example", line: line({ project: "Owner/other", kind: "grade", at: "2026-12-09T10:00:00.000Z" }), env: temp.env });
  const all = readLedger({ name: "example", env: temp.env });
  assert.equal(all.lines.length, 3);
  assert.deepEqual(all.bad_lines, [3, 4]);
  assert.equal(readLedger({ name: "example", env: temp.env, filter: { project: "Owner/example-app" } }).lines.length, 2);
  assert.equal(readLedger({ name: "example", env: temp.env, filter: { check: "cabinet" } }).lines.length, 1);
  assert.equal(readLedger({ name: "example", env: temp.env, filter: { kind: "grade" } }).lines.length, 1);
  assert.equal(readLedger({ name: "example", env: temp.env, filter: { since: "2026-12-05" } }).lines.length, 2);
  assert.equal(readLedger({ name: "example", env: temp.env, filter: { since: new Date("2026-12-06T00:00:00Z") } }).lines.length, 1);
  assert.throws(() => readLedger({ name: "example", env: temp.env, filter: { since: "last tuesday-ish" } }), (error) => error.code === "bad-since" && error.exit === 2);
});

test("lastRun and deltasSinceFull: deltas after the last full run; grade lines and runs that did not complete are skipped", () => {
  const temp = makeTempHome();
  const write = (over) => appendLine({ name: "example", line: line({ check: "cabinet", ...over }), env: temp.env, now: tick });
  assert.equal(lastRun({ name: "example", env: temp.env, project: "Owner/example-app", check: "cabinet" }), null);
  assert.deepEqual(deltasSinceFull({ name: "example", env: temp.env, project: "Owner/example-app", check: "cabinet" }), { count: 0, last_full: null });
  const delta = (n, over = {}) => ({ kind: "delta-review", delta: { of: null, mode: "delta", full_reason: null, deltas_since_full: n }, ...over });
  write(delta(1));
  const full = write({ kind: "review" });
  write(delta(1));
  write(delta(2, { outcome: "environment-blocked", env_reports: ["E-0123456789abcdef"] }));
  write(delta(2, { outcome: "aborted" }));
  const second = write(delta(2));
  write({ kind: "grade", note: "escaped finding found later" });
  write(delta(1, { project: "Owner/other" }));
  write({ kind: "review", check: "breaker" });
  const counted = deltasSinceFull({ name: "example", env: temp.env, project: "Owner/example-app", check: "cabinet" });
  assert.equal(counted.count, 2, "two completed deltas after the full run");
  assert.equal(counted.last_full.id, full.id);
  assert.equal(lastRun({ name: "example", env: temp.env, project: "Owner/example-app", check: "cabinet" }).id, second.id);
  const fallback = write(delta(0, { delta: { of: second.id, mode: "full", full_reason: "delta-limit", deltas_since_full: 0 } }));
  assert.deepEqual(deltasSinceFull({ name: "example", env: temp.env, project: "Owner/example-app", check: "cabinet" }), { count: 0, last_full: fallback });
  const other = makeTempHome();
  appendLine({ name: "example", line: line({ check: "cabinet", ...delta(1) }), env: other.env });
  appendLine({ name: "example", line: line({ check: "cabinet", ...delta(2) }), env: other.env });
  assert.deepEqual(deltasSinceFull({ name: "example", env: other.env, project: "Owner/example-app", check: "cabinet" }), { count: 2, last_full: null });
});

test("deltaBasis: base, previous and history from the ledger; a carried finding gets back its last status that was not carried", () => {
  const temp = makeTempHome();
  const basis = (over = {}) => deltaBasis({ name: "example", env: temp.env, project: "Owner/example-app", check: "cabinet", ...over });
  assert.deepEqual(basis(), { previous: null, history: { deltas_since_full: 0, last_full: null } }, "no run yet: no base, no previous");
  for (const bad of [{ project: "" }, { project: undefined }, { check: "" }, { check: 7 }]) {
    assert.throws(() => basis(bad), (error) => error.exit === 2, JSON.stringify(bad));
  }
  const write = (over) => appendLine({ name: "example", line: line({ check: "cabinet", ...over }), env: temp.env, now: tick });
  const delta = (n) => ({ kind: "delta-review", delta: { of: null, mode: "delta", full_reason: null, deltas_since_full: n } });
  const A = "F-aaaaaaaaaa";
  const B = "F-bbbbbbbbbb";
  const C = "F-cccccccccc";
  const D = "F-dddddddddd";
  const full = write({ kind: "review", head: "1".repeat(40), findings: [
    finding({ id: A, status: "new", surface: "profile", real: null }),
    finding({ id: B, status: "new", surface: "checkout" }),
    finding({ id: C, status: "new", surface: "search", severity: "nit" }),
  ] });
  write({ ...delta(1), head: "2".repeat(40), findings: [
    finding({ id: A, status: "fixed", surface: "profile", real: null }),
    finding({ id: B, status: "carried", surface: "checkout" }),
    finding({ id: C, status: "partly-fixed", surface: "search", severity: "nit" }),
  ] });
  // A grade line corrects A's judgement; a run the environment blocked says nothing about status.
  write({ kind: "grade", head: null, findings: [finding({ id: A, status: "fixed", surface: "profile", real: true, p99: false, severity: "nit" })], note: "graded later" });
  write({ ...delta(2), head: "9".repeat(40), outcome: "environment-blocked", env_reports: ["E-0123456789abcdef"], findings: [finding({ id: A, status: "open", surface: "profile" })] });
  write({ ...delta(2), head: "3".repeat(40), findings: [
    finding({ id: A, status: "carried", surface: "profile", real: null }),
    finding({ id: B, status: "carried", surface: "checkout" }),
    finding({ id: C, status: "carried", surface: "search", severity: "nit" }),
    finding({ id: D, status: "carried", surface: "search" }),
  ] });
  const got = basis();
  assert.equal(got.base, "3".repeat(40), "base is the head of the last completed run");
  assert.deepEqual(got.history, { deltas_since_full: 2, last_full: full.id });
  assert.equal(got.history.deltas_since_full, deltasSinceFull({ name: "example", env: temp.env, project: "Owner/example-app", check: "cabinet" }).count);
  assert.equal(got.previous.ledger_line, lastRun({ name: "example", env: temp.env, project: "Owner/example-app", check: "cabinet" }).id);
  const byId = Object.fromEntries(got.previous.findings.map((entry) => [entry.id, entry]));
  assert.equal(byId[A].status, "fixed", "carried after fixed is still fixed (the blocked run's open does not count)");
  assert.equal(byId[B].status, "new", "carried twice goes back to the full run's status");
  assert.equal(byId[C].status, "partly-fixed");
  assert.equal(byId[D].status, "carried", "no earlier status in the ledger: it stays carried, for mergeDelta to name");
  assert.deepEqual([byId[A].real, byId[A].p99, byId[A].severity], [true, false, "nit"], "the grade line's judgement wins");
  assert.deepEqual(Object.keys(byId[A]).sort(), ["id", "p99", "real", "severity", "status", "surface", "title"], "only delta-input fields");
  // The basis drops into a delta input and passes its schema.
  const surfaces = ["profile", "checkout", "search"].map((id) => ({ id, name: id, paths: [`src/${id}/**`] }));
  const input = { schema: "harness-kit/delta-input@1", project: "Owner/example-app", check: "cabinet", tier: "T1", head: "4".repeat(40), base_is_ancestor: true, diff: { files: [] }, surfaces, shared_core: [], ignore: [], policy: { max_deltas: 3 }, ...got };
  assert.deepEqual(validate(loadSchema("delta-input"), input), []);
  // A last run that names no head gives no base: the caller must supply one or the input is refused.
  write({ kind: "review", head: null, findings: [] });
  assert.equal("base" in basis(), false);
  assert.deepEqual(basis().history, { deltas_since_full: 0, last_full: lastRun({ name: "example", env: temp.env, project: "Owner/example-app", check: "cabinet" }).id });
});

test("summarize: per check and tier; carried findings are not counted again; grade lines update the judgement but are not runs", () => {
  const f = (id, over = {}) => finding({ id, ...over });
  const lines = [
    line({ check: "cabinet", tier: "T2", minutes: 10, cost: { usd: 1.25, source: "reported" }, findings: [f("F-000000000a"), f("F-000000000b", { real: null, p99: false, severity: "nit" })] }),
    line({ check: "cabinet", tier: "T1", kind: "delta-review", minutes: 2.25, cost: { usd: null, source: "unknown" }, findings: [f("F-000000000a", { status: "fixed" }), f("F-000000000b", { status: "carried", real: null, p99: false, severity: "nit" }), f("F-000000000c", { real: false, p99: false })] }),
    line({ check: "cabinet", tier: "T2", minutes: 5, cost: { usd: 0.5, source: "reported" }, findings: [f("F-000000000a", { status: "open" })] }),
    line({ kind: "grade", check: "answer-key-replay", tier: null, minutes: 0, findings: [f("F-000000000b", { status: "open", real: true, p99: true, severity: "nit", escaped: true })] }),
    line({ check: "breaker", tier: "T3", minutes: 7, cost: { usd: null, source: "unknown" }, findings: [] }),
  ];
  assert.deepEqual(summarize({ lines }), [
    { check: "breaker", tier: "T3", runs: 1, findings: 0, real: 0, p99: 0, important: 0, minutes: 7, cost_usd: null },
    { check: "cabinet", tier: "T1", runs: 1, findings: 2, real: 1, p99: 1, important: 2, minutes: 2.3, cost_usd: null },
    { check: "cabinet", tier: "T2", runs: 2, findings: 2, real: 2, p99: 2, important: 1, minutes: 15, cost_usd: 1.75 },
  ]);
  assert.deepEqual(summarize({ lines: [] }), []);
});

test("appendLine refuses the real home while HARNESS_KIT_TEST=1", () => {
  const probe = path.join(os.homedir(), `.harness-kit-guard-probe-${crypto.randomBytes(6).toString("hex")}`);
  try {
    assert.throws(
      () => appendLine({ name: "example", line: line(), env: { HOME: os.homedir(), HARNESS_KIT_TEST: "1", EXAMPLE_DATA_DIR: probe } }),
      (error) => error.code === "real-home-refused" && error.exit === 2,
    );
    const redirected = ["HARNESS_KIT_DATA_HOME", "XDG_DATA_HOME", "EXAMPLE_DATA_DIR"].some((name) => process.env[name]);
    if (!redirected) {
      assert.throws(() => appendLine({ name: "example", line: line() }), (error) => error.code === "real-home-refused", "the default env is refused too");
    }
    assert.equal(fs.existsSync(probe), false, "nothing was written");
  } finally {
    fs.rmSync(probe, { recursive: true, force: true });
  }
});
