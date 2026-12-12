import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { main as agreementMain, agreement, wilson } from "../skills/eval-design/scripts/judge-agreement.mjs";
import { SETUP_NEEDS, main as checkCliMain, missingActions } from "../skills/eval-design/scripts/check-langfuse-cli.mjs";
import { embedJson, fillTemplate, main as fillMain } from "../skills/eval-design/scripts/fill-dashboard.mjs";
import { escapeHtml, langfuseApi, maskValue, profileText, runScript } from "../skills/eval-design/scripts/langfuse-common.mjs";
import { main as runMain } from "../skills/eval-design/scripts/langfuse-run.mjs";
import { main as passRateMain, passRates } from "../skills/eval-design/scripts/pass-rate.mjs";
import { main as sampleMain, maskSample } from "../skills/eval-design/scripts/sample-traces.mjs";
import { main as scoreMain, scoreId } from "../skills/eval-design/scripts/score-traces.mjs";
import { splitRows } from "../skills/eval-design/scripts/split-sets.mjs";
import { tempDir as cleanedTempDir } from "./helpers/temp-dir.mjs";

// 6.10.0: the eval-design scripts. Every Langfuse call goes to a fake CLI,
// every profile lives in a temporary home folder, and no test reaches the
// network or the real ~/.config.
const tempDir = (label) => fs.realpathSync(cleanedTempDir(`eval-design-${label}-`));
const write = (file, rows) => { fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n")); return file; };

const call = async (main, argv, deps = {}) => {
  let stdout = "";
  let stderr = "";
  const code = await runScript(main, { argv, stdout: { write: (text) => { stdout += text; } }, stderr: { write: (text) => { stderr += text; } }, deps });
  return { code, stdout, stderr, all: stdout + stderr };
};

const KEYS = {
  chat: { projectId: "proj-chat", projectName: "Demo Chat Agent", publicKey: "pk-lf-chat0000-0000", secretKey: "sk-lf-chat0000-0000" },
  voice: { projectId: "proj-voice", projectName: "Demo Voice Notes", publicKey: "pk-lf-voice000-0000", secretKey: "sk-lf-voice000-0000" },
};

/** A home folder holding two saved profiles. */
const homeWithProfiles = () => {
  const home = tempDir("home");
  const dir = path.join(home, ".config", "langfuse");
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, keys] of Object.entries(KEYS)) {
    fs.writeFileSync(path.join(dir, `${name}.env`), profileText({ ...keys, host: "https://cloud.langfuse.com" }), { mode: 0o600 });
  }
  return home;
};

/** The real Langfuse CLI's command list, trimmed to names, paths and option names. */
const CLI_SCHEMA = JSON.parse(fs.readFileSync(new URL("./fixtures/eval-design/langfuse-cli-schema.json", import.meta.url), "utf8"));
const schemaAction = (resource, action) => CLI_SCHEMA.resources.find((entry) => entry.name === resource)?.actions.find((entry) => entry.name === action);
const GLOBAL_OPTIONS = ["json", "body-json", "body-file", "curl"];

/**
 * A fake Langfuse CLI. The project the keys open is looked up from the public
 * key in the child environment, exactly as Langfuse would. It offers only the
 * commands and options of the real CLI's command list, and answers the trace
 * commands Langfuse removed on 16 November 2026 the way the real CLI does.
 *
 * `pageSize` makes a page shorter than the limit asked for, `emptyPages`
 * returns that many empty pages that still carry a cursor before each full
 * one, and `rootsPerTrace` gives each trace that many root observations.
 */
const fakeCli = ({ traces = () => [], total = Infinity, pageSize = Infinity, emptyPages = 0, rootsPerTrace = 1, metricsCount = 0, projects = { "pk-lf-chat0000-0000": { id: "proj-chat", name: "Demo Chat Agent" }, "pk-lf-voice000-0000": { id: "proj-voice", name: "Demo Voice Notes" }, "pk-lf-third00-0000": { id: "proj-third", name: "Someone Else" } } } = {}) => {
  const calls = [];
  const queries = [];
  let served = 0;
  let empties = 0;
  const run = ({ args, env }) => {
    calls.push({ args, env });
    const reply = (body) => ({ status: 0, stdout: JSON.stringify({ status: 200, headers: {}, body }), stderr: "" });
    const [, resource, action] = args;
    if (/^(?:traces|sessions)$|^legacy-/.test(resource) && (action === "list" || action === "get")) {
      return { status: 1, stdout: "", stderr: `Cannot call deprecated API operation legacy-${resource.replace(/^legacy-/, "")} ${action} (GET /api/public/${resource.replace(/^legacy-/, "")}). This endpoint was removed on November 16, 2026. In Langfuse v4, read span and trace data via GET /api/public/v2/observations?fromStartTime=<from>&toStartTime=<to>` };
    }
    const offered = schemaAction(resource, action);
    if (!offered) return { status: 1, stdout: "", stderr: `Unknown action ${resource} ${action}` };
    const allowed = new Set([...offered.parameters, ...offered.bodyFields, ...GLOBAL_OPTIONS]);
    const unknown = args.slice(3).filter((arg) => arg.startsWith("--")).map((arg) => arg.slice(2).split("=")[0]).filter((name) => !allowed.has(name));
    if (unknown.length) return { status: 1, stdout: "", stderr: `error: unknown option '--${unknown[0]}'` };
    if (resource === "projects" && action === "list") return reply({ data: [projects[env.LANGFUSE_PUBLIC_KEY]].filter(Boolean) });
    if (resource === "observations" && action === "list") {
      if (empties < emptyPages && served < total * rootsPerTrace) {
        empties += 1;
        return reply({ data: [], meta: { cursor: `c${served}` } });
      }
      empties = 0;
      const limit = Number(args[args.indexOf("--limit") + 1]);
      const count = Math.max(0, Math.min(limit, pageSize, total * rootsPerTrace - served));
      const data = Array.from({ length: count }, (_, index) => {
        const position = served + index;
        const row = traces(Math.floor(position / rootsPerTrace));
        return rootsPerTrace === 1 ? row : { ...row, id: `${row.id}-root-${position % rootsPerTrace}` };
      });
      served += count;
      return reply({ data, meta: { cursor: served < total * rootsPerTrace ? `c${served}` : null } });
    }
    if (resource === "metrics" && action === "get") {
      queries.push(JSON.parse(args[args.indexOf("--query") + 1]));
      return reply({ data: [{ count_count: String(metricsCount) }] });
    }
    if (resource === "scores" && action === "create") return reply({ id: JSON.parse(args[args.indexOf("--body-json") + 1]).id });
    return { status: 5, stdout: "", stderr: `unexpected ${args.join(" ")}` };
  };
  return { run, calls, queries, served: () => served };
};

const syntheticTrace = (index) => ({
  id: `obs-${index}`,
  traceId: `trace-${index}`,
  name: ["chat-reply", "voice-note", "nudge"][index % 3],
  startTime: new Date(Date.UTC(2026, 11, 7 - (index % 5), 10)).toISOString(),
  userId: `user-${index % 40}`,
  input: `Learner ${index} asks: mail me at learner${index}@example.com or call +91 98765 43210`,
  output: index === 1 ? "<script>alert('x')</script> ok" : `Reply ${index} with token Bearer abcdefghijklmnop1234`,
  metadata: { feature: ["chat", "voice", "nudge"][index % 3], email: `learner${index}@example.com` },
});

// Judge agreement

const labelRows = ({ failures, successes, type = "ignored-question" }) => [
  ...Array.from({ length: failures }, (_, index) => ({ id: `f${index}`, failure_type: type, label: "fail", user: `u-f${index}` })),
  ...Array.from({ length: successes }, (_, index) => ({ id: `s${index}`, failure_type: type, label: "pass", user: `u-s${index}` })),
];
const verdictRows = ({ failures, successes, missFailures = 0, failSuccesses = 0, type = "ignored-question" }) => [
  ...Array.from({ length: failures }, (_, index) => ({ id: `f${index}`, failure_type: type, verdict: index < missFailures ? "pass" : "fail" })),
  ...Array.from({ length: successes }, (_, index) => ({ id: `s${index}`, failure_type: type, verdict: index < failSuccesses ? "fail" : "pass" })),
];

test("judge-agreement: 100 labels with only 4 failures is not yet calibrated, and no rate is shown alone", async () => {
  const dir = tempDir("judge");
  const labels = write(path.join(dir, "labels.jsonl"), labelRows({ failures: 4, successes: 96 }));
  const verdicts = write(path.join(dir, "verdicts.jsonl"), verdictRows({ failures: 4, successes: 96 }));
  const result = await call(agreementMain, ["--labels", labels, "--verdicts", verdicts]);
  assert.equal(result.code, 1);
  assert.match(result.stdout, /ignored-question: not yet calibrated/);
  assert.match(result.stdout, /16 more labelled failures/);
  for (const line of result.stdout.split("\n").filter((entry) => /\d+%/.test(entry) && !/Still needs/.test(entry))) {
    assert.match(line, /\d+ of \d+/, `a rate comes with its count: ${line}`);
    assert.match(line, /likely range \d+ to \d+%/, `a rate comes with its range: ${line}`);
  }
});

test("judge-agreement: unreadable and 'not enough information' replies are counted apart and leave the rates unchanged", () => {
  const labels = labelRows({ failures: 30, successes: 80 });
  const verdicts = verdictRows({ failures: 30, successes: 80, missFailures: 3, failSuccesses: 4 });
  const [before] = agreement({ labels, verdicts });
  assert.equal(before.calibrated, true);
  const extraLabels = [
    ...Array.from({ length: 4 }, (_, index) => ({ id: `x${index}`, failure_type: "ignored-question", label: index % 2 ? "fail" : "pass" })),
    ...Array.from({ length: 3 }, (_, index) => ({ id: `y${index}`, failure_type: "ignored-question", label: "fail" })),
  ];
  const extraVerdicts = [
    ...Array.from({ length: 4 }, (_, index) => ({ id: `x${index}`, failure_type: "ignored-question", verdict: "not enough information" })),
    { id: "y0", failure_type: "ignored-question", verdict: "PASS!!" },
    { id: "y1", failure_type: "ignored-question", verdict: null },
  ];
  const [after] = agreement({ labels: [...labels, ...extraLabels], verdicts: [...verdicts, ...extraVerdicts] });
  assert.equal(after.unknown, 4);
  assert.equal(after.unreadable, 3, "a reply that cannot be read, a null and a missing verdict are unreadable");
  assert.equal(after.caught_rate, before.caught_rate);
  assert.equal(after.passed_rate, before.passed_rate);
  assert.equal(after.caught_of, before.caught_of);
});

test("judge-agreement: a judge above the bar on enough labels is calibrated; too many unknowns is not", async () => {
  const dir = tempDir("judge-ok");
  const labels = write(path.join(dir, "labels.jsonl"), labelRows({ failures: 25, successes: 80 }));
  const verdicts = write(path.join(dir, "verdicts.jsonl"), verdictRows({ failures: 25, successes: 80, missFailures: 2, failSuccesses: 3 }));
  const good = await call(agreementMain, ["--labels", labels, "--verdicts", verdicts]);
  assert.equal(good.code, 0, good.all);
  assert.match(good.stdout, /ignored-question: calibrated/);
  const unsure = verdictRows({ failures: 25, successes: 80 }).map((row, index) => (index % 8 === 0 ? { ...row, verdict: "unknown" } : row));
  const [result] = agreement({ labels: labelRows({ failures: 25, successes: 80 }), verdicts: unsure });
  assert.equal(result.calibrated, false);
  assert.ok(result.needs.some((need) => /not enough information/.test(need)));
});

test("judge-agreement: a user in both the tuning and held-back labels stops the report", async () => {
  const dir = tempDir("judge-split");
  const labels = write(path.join(dir, "labels.jsonl"), labelRows({ failures: 25, successes: 80 }));
  const verdicts = write(path.join(dir, "verdicts.jsonl"), verdictRows({ failures: 25, successes: 80 }));
  const tuning = write(path.join(dir, "tuning.jsonl"), [{ id: "t1", failure_type: "ignored-question", label: "fail", user: "u-f3" }]);
  const result = await call(agreementMain, ["--labels", labels, "--verdicts", verdicts, "--tuning", tuning]);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /appear in both the tuning labels and the held-back labels/);
});

test("judge-agreement: one failure repeated 20 times and one success repeated 80 times is refused, not calibrated", async () => {
  const dir = tempDir("judge-dupes");
  const labels = write(path.join(dir, "labels.jsonl"), [
    ...Array.from({ length: 20 }, () => ({ id: "f0", failure_type: "ignored-question", label: "fail", user: "u-1" })),
    ...Array.from({ length: 80 }, () => ({ id: "s0", failure_type: "ignored-question", label: "pass", user: "u-2" })),
  ]);
  const verdicts = write(path.join(dir, "verdicts.jsonl"), [
    { id: "f0", failure_type: "ignored-question", verdict: "fail" },
    { id: "s0", failure_type: "ignored-question", verdict: "pass" },
  ]);
  const result = await call(agreementMain, ["--labels", labels, "--verdicts", verdicts]);
  assert.equal(result.code, 2, result.all);
  assert.match(result.stderr, /more than once/);
  assert.doesNotMatch(result.all, /calibrated/);

  const unique = labelRows({ failures: 25, successes: 80 });
  assert.throws(() => agreement({ labels: [...unique, { ...unique[0], label: "pass" }], verdicts: verdictRows({ failures: 25, successes: 80 }) }), /two different labels/);
  const verdictsTwice = [...verdictRows({ failures: 25, successes: 80 }), { id: "f0", failure_type: "ignored-question", verdict: "fail" }];
  assert.throws(() => agreement({ labels: unique, verdicts: verdictsTwice }), /verdict .*more than once/);
  const conflicting = [...verdictRows({ failures: 25, successes: 80 }), { id: "f0", failure_type: "ignored-question", verdict: "pass" }];
  assert.throws(() => agreement({ labels: unique, verdicts: conflicting }), /two different verdicts/);
});

test("judge-agreement: the range is a Wilson interval", () => {
  const [low, high] = wilson(8, 10);
  assert.ok(low > 0.44 && low < 0.5 && high > 0.94 && high < 0.97, `${low} ${high}`);
  assert.deepEqual(wilson(0, 0), [0, 1]);
});

test("split-sets: repeat users never land in both sets, and the split is stable", () => {
  const rows = Array.from({ length: 300 }, (_, index) => ({ id: `r${index}`, user: `user-${index % 37}` }));
  const first = splitRows(rows);
  const second = splitRows([...rows].reverse());
  const users = (set) => new Set(set.map((row) => row.user));
  const shared = [...users(first.tuning)].filter((user) => users(first.heldBack).has(user));
  assert.deepEqual(shared, []);
  assert.ok(first.tuning.length > 0 && first.heldBack.length > 0);
  assert.deepEqual(users(first.heldBack), users(second.heldBack));
});

test("split-sets: users joined through a shared conversation stay on one side, and no user or conversation is split", () => {
  const rows = [];
  for (let group = 0; group < 60; group += 1) {
    rows.push({ id: `${group}-1`, user: `u${group}a`, conversation: `c${group}` });
    rows.push({ id: `${group}-2`, user: `u${group}b`, conversation: `c${group}` });
    rows.push({ id: `${group}-3`, user: `u${group}a`, sessionId: `c${group}x` });
  }
  const check = ({ tuning, heldBack }) => {
    const ids = (set, field) => new Set(set.map((row) => row[field] ?? row.sessionId).filter(Boolean));
    for (const field of ["user", "conversation"]) {
      const held = ids(heldBack, field);
      assert.deepEqual([...ids(tuning, field)].filter((value) => held.has(value)), [], `no ${field} is on both sides`);
    }
    assert.ok(tuning.length > 0 && heldBack.length > 0);
  };
  const first = splitRows(rows);
  check(first);
  const second = splitRows([...rows].reverse());
  assert.deepEqual(first.heldBack.map((row) => row.id).sort(), second.heldBack.map((row) => row.id).sort(), "the split does not depend on row order");
  const sameText = splitRows([{ id: "a", user: "x1" }, { id: "b", conversation: "x1" }]);
  assert.equal(sameText.tuning.length + sameText.heldBack.length, 2);
});

test("judge-agreement: a conversation in both sets stops the report even when the users differ", async () => {
  const dir = tempDir("judge-conversation");
  const labels = write(path.join(dir, "labels.jsonl"), labelRows({ failures: 25, successes: 80 }).map((row, index) => ({ ...row, conversation: `conv-${index}` })));
  const verdicts = write(path.join(dir, "verdicts.jsonl"), verdictRows({ failures: 25, successes: 80 }));
  const tuning = write(path.join(dir, "tuning.jsonl"), [{ id: "t1", failure_type: "ignored-question", label: "fail", user: "someone-else", conversation: "conv-7" }]);
  const result = await call(agreementMain, ["--labels", labels, "--verdicts", verdicts, "--tuning", tuning]);
  assert.equal(result.code, 2, result.all);
  assert.match(result.stderr, /appear in both the tuning labels and the held-back labels/);
});

test("pass-rate: 'passed every time' and 'passed at least once' are reported per case", async () => {
  const runs = [
    ...[true, true, true].map((passed) => ({ case: "reply-cites-moodle", passed })),
    ...[true, false, true].map((passed) => ({ case: "unprompted-nudge-tone", passed })),
    ...[true].map((passed) => ({ case: "single-run", passed })),
  ];
  const results = passRates(runs);
  const byCase = Object.fromEntries(results.map((result) => [result.case, result]));
  assert.equal(byCase["reply-cites-moodle"].every_time, true);
  assert.equal(byCase["unprompted-nudge-tone"].every_time, false);
  assert.equal(byCase["unprompted-nudge-tone"].at_least_once, true);
  assert.equal(byCase["single-run"].enough_runs, false);
  const dir = tempDir("pass");
  const file = write(path.join(dir, "runs.jsonl"), runs.filter((run) => run.case !== "single-run"));
  const one = await call(passRateMain, ["--runs", file]);
  assert.equal(one.code, 1);
  assert.match(one.stdout, /1 of 2 cases passed every time/);
  const several = await call(passRateMain, ["--runs", file, "--users-get", "several"]);
  assert.equal(several.code, 0);
  assert.match(several.stdout, /2 of 2 cases passed at least once/);
});

// Sampling

test("sample-traces: only the named profile's keys reach Langfuse, even with a third project's keys in the shell", async () => {
  const home = homeWithProfiles();
  const out = path.join(tempDir("out"), "sample.json");
  const cli = fakeCli({ traces: syntheticTrace, total: 30 });
  const shell = { PATH: process.env.PATH, LANGFUSE_PUBLIC_KEY: "pk-lf-third00-0000", LANGFUSE_SECRET_KEY: "sk-lf-third00-0000", LANGFUSE_HOST: "https://elsewhere.example.net", LANGFUSE_BASE_URL: "https://elsewhere.example.net" };
  const result = await call(sampleMain, ["--profile", "voice", "--expect-project", "proj-voice", "--out", out, "--cap", "10"], { run: cli.run, env: shell, home });
  assert.equal(result.code, 0, result.all);
  assert.ok(cli.calls.length > 1);
  for (const { env, args } of cli.calls) {
    assert.equal(env.LANGFUSE_PUBLIC_KEY, KEYS.voice.publicKey);
    assert.equal(env.LANGFUSE_SECRET_KEY, KEYS.voice.secretKey);
    assert.equal(env.LANGFUSE_HOST, "https://cloud.langfuse.com");
    assert.ok(!args.some((arg) => /pk-lf-|sk-lf-/.test(arg)), "keys never travel as arguments");
  }
  assert.match(result.stdout, /Demo Voice Notes/);
  assert.doesNotMatch(result.all, /pk-lf-|sk-lf-/);
});

test("sample-traces: keys that open a different project from the plan file's read nothing", async () => {
  const home = homeWithProfiles();
  const out = path.join(tempDir("out"), "sample.json");
  const cli = fakeCli({ traces: syntheticTrace, total: 30 });
  const result = await call(sampleMain, ["--profile", "chat", "--expect-project", "proj-voice", "--out", out], { run: cli.run, env: {}, home });
  assert.equal(result.code, 3);
  assert.match(result.stderr, /Demo Chat Agent/);
  assert.deepEqual(cli.calls.map((entry) => entry.args[1]), ["projects"], "no trace was read");
  assert.equal(fs.existsSync(out), false);
});

test("sample-traces: a project with 200,000 traces is sampled within the cap, spread across features", async () => {
  const home = homeWithProfiles();
  const out = path.join(tempDir("out"), "sample.json");
  const cli = fakeCli({ traces: syntheticTrace, total: 200_000 });
  const result = await call(sampleMain, ["--profile", "chat", "--expect-project", "proj-chat", "--out", out, "--cap", "100"], { run: cli.run, env: {}, home });
  assert.equal(result.code, 0, result.all);
  assert.ok(cli.served() <= 500, `fetched ${cli.served()}`);
  const document = JSON.parse(fs.readFileSync(out, "utf8"));
  assert.equal(document.sample.length, 100);
  assert.equal(document.cap, 100);
  assert.equal(document.pool, 500);
  assert.equal(document.day_boundary, "UTC");
  assert.deepEqual(Object.keys(document.features).sort(), ["chat-reply", "nudge", "voice-note"]);
  for (const count of Object.values(document.features)) assert.ok(count >= 33, JSON.stringify(document.features));
  assert.equal(fs.statSync(out).mode & 0o777, 0o600);
});

test("sample-traces: seeded emails, phone numbers and tokens never reach the file", async () => {
  const home = homeWithProfiles();
  const out = path.join(tempDir("out"), "sample.json");
  const cli = fakeCli({ traces: syntheticTrace, total: 12 });
  const result = await call(sampleMain, ["--profile", "chat", "--expect-project", "proj-chat", "--out", out], { run: cli.run, env: {}, home });
  assert.equal(result.code, 0, result.all);
  const text = fs.readFileSync(out, "utf8");
  assert.doesNotMatch(text, /@example\.com/);
  assert.doesNotMatch(text, /98765 43210/);
  assert.doesNotMatch(text, /abcdefghijklmnop1234/);
  assert.match(text, /trace-3/, "trace ids survive masking so the sample links back");
  assert.match(text, /\[email\]/);
});

test("sample-traces: a new batch never repeats a trace from earlier samples, and can continue where the last one stopped", async () => {
  const home = homeWithProfiles();
  const dir = tempDir("batches");
  const first = path.join(dir, "sample-1.json");
  const one = await call(sampleMain, ["--profile", "chat", "--expect-project", "proj-chat", "--out", first, "--cap", "10"], { run: fakeCli({ traces: syntheticTrace, total: 30 }).run, env: {}, home });
  assert.equal(one.code, 0, one.all);
  const idsOf = (file) => JSON.parse(fs.readFileSync(file, "utf8")).sample.map((row) => row.traceId);
  const firstIds = new Set(idsOf(first));
  assert.equal(firstIds.size, 10);

  const second = path.join(dir, "sample-2.json");
  const two = await call(sampleMain, ["--profile", "chat", "--expect-project", "proj-chat", "--out", second, "--cap", "10", "--exclude", first], { run: fakeCli({ traces: syntheticTrace, total: 30 }).run, env: {}, home });
  assert.equal(two.code, 0, two.all);
  assert.deepEqual(idsOf(second).filter((id) => firstIds.has(id)), [], "no trace from the first sample is repeated");
  assert.equal(idsOf(second).length, 10, "the excluded traces do not shorten the batch");

  const listed = path.join(dir, "already.txt");
  fs.writeFileSync(listed, `${[...firstIds, ...idsOf(second)].join("\n")}\n`);
  const third = path.join(dir, "sample-3.json");
  const three = await call(sampleMain, ["--profile", "chat", "--expect-project", "proj-chat", "--out", third, "--cap", "10", "--exclude", listed], { run: fakeCli({ traces: syntheticTrace, total: 30 }).run, env: {}, home });
  assert.equal(three.code, 0, three.all);
  assert.deepEqual(idsOf(third).filter((id) => firstIds.has(id) || idsOf(second).includes(id)), [], "a plain list of trace ids is excluded too");

  const big = path.join(dir, "big-1.json");
  await call(sampleMain, ["--profile", "chat", "--expect-project", "proj-chat", "--out", big, "--cap", "10"], { run: fakeCli({ traces: syntheticTrace, total: 200_000 }).run, env: {}, home });
  const bigDocument = JSON.parse(fs.readFileSync(big, "utf8"));
  assert.equal(bigDocument.next_cursor, "c50");
  const cli = fakeCli({ traces: syntheticTrace, total: 200_000 });
  const next = await call(sampleMain, ["--profile", "chat", "--expect-project", "proj-chat", "--out", path.join(dir, "big-2.json"), "--cap", "10", "--continue", big], { run: cli.run, env: {}, home });
  assert.equal(next.code, 0, next.all);
  const firstRead = cli.calls.find(({ args }) => args[1] === "observations").args;
  assert.equal(firstRead[firstRead.indexOf("--cursor") + 1], "c50", "the next batch starts where the last one stopped");
  assert.equal(firstRead[firstRead.indexOf("--from-start-time") + 1], bigDocument.from, "with the same time window");
});

test("sample-traces: short pages and 900 already-sampled traces still give a full batch", async () => {
  const home = homeWithProfiles();
  const dir = tempDir("short-pages");
  const excluded = path.join(dir, "already.txt");
  fs.writeFileSync(excluded, `${Array.from({ length: 900 }, (_, index) => `trace-${index}`).join("\n")}\n`);
  const out = path.join(dir, "sample.json");
  const cli = fakeCli({ traces: syntheticTrace, total: 1000, pageSize: 10 });
  const result = await call(sampleMain, ["--profile", "chat", "--expect-project", "proj-chat", "--out", out, "--cap", "10", "--exclude", excluded], { run: cli.run, env: {}, home });
  assert.equal(result.code, 0, result.all);
  const document = JSON.parse(fs.readFileSync(out, "utf8"));
  assert.equal(document.sample.length, 10, `kept ${document.sample.length} after ${document.requests} requests`);
  assert.equal(document.stopped_because, "filled");
  assert.ok(document.sample.every((row) => Number(row.traceId.slice(6)) >= 900), "no excluded trace is kept");
});

test("sample-traces: empty pages that still carry a cursor are read past, and several root observations of one trace count once", async () => {
  const home = homeWithProfiles();
  const dir = tempDir("empty-pages");
  const empty = path.join(dir, "empty.json");
  const withEmpties = await call(sampleMain, ["--profile", "chat", "--expect-project", "proj-chat", "--out", empty, "--cap", "10"], { run: fakeCli({ traces: syntheticTrace, total: 30, emptyPages: 5 }).run, env: {}, home });
  assert.equal(withEmpties.code, 0, withEmpties.all);
  assert.equal(JSON.parse(fs.readFileSync(empty, "utf8")).sample.length, 10);

  const roots = path.join(dir, "roots.json");
  const cli = fakeCli({ traces: syntheticTrace, total: 30, rootsPerTrace: 3, pageSize: 7 });
  const grouped = await call(sampleMain, ["--profile", "chat", "--expect-project", "proj-chat", "--out", roots, "--cap", "10", "--pool", "20"], { run: cli.run, env: {}, home });
  assert.equal(grouped.code, 0, grouped.all);
  const document = JSON.parse(fs.readFileSync(roots, "utf8"));
  const ids = document.sample.map((row) => row.traceId);
  assert.equal(ids.length, 10);
  assert.equal(new Set(ids).size, 10, "each trace appears once");
  assert.equal(document.fetched, 20, "the pool counts traces, not root observations");
  assert.equal(new Set(document.sampled_trace_ids).size, 10);
});

test("sample-traces: a run that used up its request budget says so, apart from a window with no more traces", async () => {
  const home = homeWithProfiles();
  const dir = tempDir("budget");
  const endless = path.join(dir, "endless.json");
  const cli = fakeCli({ traces: syntheticTrace, total: 30, emptyPages: 1_000_000 });
  const stuck = await call(sampleMain, ["--profile", "chat", "--expect-project", "proj-chat", "--out", endless, "--cap", "10"], { run: cli.run, env: {}, home });
  assert.equal(stuck.code, 0, stuck.all);
  const document = JSON.parse(fs.readFileSync(endless, "utf8"));
  assert.equal(document.stopped_because, "budget-exhausted");
  assert.ok(document.next_cursor, "the cursor is kept so the next batch can continue");
  assert.ok(cli.calls.length < 200, `${cli.calls.length} requests`);
  assert.match(stuck.stdout, /request budget/);
  assert.match(stuck.stdout, /--continue/);

  const small = path.join(dir, "small.json");
  const done = await call(sampleMain, ["--profile", "chat", "--expect-project", "proj-chat", "--out", small, "--cap", "10"], { run: fakeCli({ traces: syntheticTrace, total: 5 }).run, env: {}, home });
  assert.equal(done.code, 0, done.all);
  const finished = JSON.parse(fs.readFileSync(small, "utf8"));
  assert.equal(finished.stopped_because, "no-more-traces");
  assert.equal(finished.sample.length, 5);
  assert.match(done.stdout, /no more traces/);
  assert.doesNotMatch(done.stdout, /request budget/);

  const guide = fs.readFileSync("skills/eval-design/references/failure-labelling.md", "utf8").replace(/\s+/g, " ");
  assert.match(guide, /budget-exhausted/);
  assert.match(guide, /does not count as a batch that adds no new failure type/);
});

test("sample-traces: data with an email field that masking left unchanged is never written", () => {
  const records = [{ id: "a", email: "someone@example.com" }];
  assert.throws(() => maskSample(records, (record) => record), /masking replaced nothing/);
  assert.equal(maskSample(records).masked[0].email, "[masked]");
  const tally = { count: 0, emailFields: 0 };
  maskValue({ note: "token sk-lf-abc123 and eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig" }, tally);
  assert.equal(tally.count, 2);
});

test("masking: identifier fields lose phone numbers and tokens but keep a stable pseudonym, and trace ids survive", () => {
  const tally = { count: 0, emailFields: 0, salt: "synthetic-salt" };
  const traceId = "0123456789abcdef0123456789abcdef";
  const masked = maskValue([
    { userId: "+91 98765 43210", sessionId: "Bearer abcdefghijklmnop1234", traceId, id: "obs-1", metadata: { "learner@example.com": "seen" } },
    { userId: "+91 98765 43210", sessionId: "conv-7", traceId: "fedcba0123456789fedcba0123456789" },
  ], tally);
  const text = JSON.stringify(masked);
  assert.doesNotMatch(text, /98765|abcdefghijklmnop|@example\.com/);
  assert.match(masked[0].userId, /^pseudonym-[0-9a-f]{12}$/);
  assert.equal(masked[0].userId, masked[1].userId, "the same person keeps one pseudonym, so grouping still works");
  assert.match(masked[0].sessionId, /^pseudonym-[0-9a-f]{12}$/);
  assert.notEqual(masked[0].sessionId, masked[0].userId);
  assert.equal(masked[0].traceId, traceId, "a 32-character trace id is not mistaken for a token");
  assert.match(masked[1].sessionId, /^pseudonym-[0-9a-f]{12}$/, "a session id is pseudonymised even when it holds nothing personal");
  assert.equal(masked[0].id, "obs-1");
  const otherRun = maskValue({ userId: "+91 98765 43210" }, { count: 0, emailFields: 0, salt: "another-salt" });
  assert.notEqual(otherRun.userId, masked[0].userId, "the pseudonym depends on the salt");
});

test("masking: a phone number in a nested id field, a numeric user id and a numeric phone number never survive", () => {
  const tally = { count: 0, emailFields: 0, salt: "synthetic-salt" };
  const traceId = "0123456789abcdef0123456789abcdef";
  const masked = maskValue({
    id: "obs-1",
    traceId,
    startTime: "2026-12-07T10:00:00.000Z",
    metadata: {
      customer: { id: "+91 98765 43210", plan: "free" },
      userId: 919876543210,
      contact: 919876543210,
      account: { ID: 919876543211 },
      members: [{ user: { id: "+91 98765 43212" } }, { USER_ID: 919876543213 }],
      traceId: "+91 98765 43214",
      note: "key sk-lf-abc123 and Bearer abcdefghijklmnop1234",
      durationMs: 1234,
    },
  }, tally);
  const text = JSON.stringify(masked);
  assert.doesNotMatch(text, /98765|9198765432|abcdefghijklmnop|sk-lf-/, text);
  assert.equal(masked.traceId, traceId, "the trace id at the top of a record survives");
  assert.equal(masked.id, "obs-1");
  assert.equal(masked.startTime, "2026-12-07T10:00:00.000Z");
  assert.match(masked.metadata.userId, /^pseudonym-[0-9a-f]{12}$/);
  assert.match(masked.metadata.customer.id, /^pseudonym-[0-9a-f]{12}$/);
  assert.match(masked.metadata.account.ID, /^pseudonym-[0-9a-f]{12}$/);
  assert.match(masked.metadata.members[0].user.id, /^pseudonym-[0-9a-f]{12}$/);
  assert.match(masked.metadata.members[1].USER_ID, /^pseudonym-[0-9a-f]{12}$/);
  assert.equal(masked.metadata.contact, "[phone]");
  assert.equal(masked.metadata.durationMs, 1234, "small numbers stay numbers");
  assert.equal(masked.metadata.customer.plan, "free");
  assert.match(masked.metadata.note, /\[token\].*\[token\]/, "keys and bearer tokens are still masked");
  const again = maskValue({ metadata: { userId: "919876543210" } }, { count: 0, emailFields: 0, salt: "synthetic-salt" });
  assert.equal(again.metadata.userId, masked.metadata.userId, "a number and the same digits as text get the same pseudonym");
});

test("masking: dotted and prefixed user and session keys get distinct pseudonyms, and a field merely named user keeps its text", () => {
  const tally = { count: 0, emailFields: 0, salt: "synthetic-salt" };
  const keys = ["langfuse.user.id", "user.id", "enduser.id", "langfuse_session_id", "end_user_id", "session.id", "langfuse.session.id", "userId"];
  const hex = (index) => createHash("sha256").update(`person${index}`).digest("hex").slice(0, 32);
  const records = [0, 1].map((person) => ({ metadata: Object.fromEntries(keys.map((key, index) => [key, hex(person * 100 + index)])) }));
  const masked = maskValue(records, tally);
  for (const key of keys) {
    assert.match(masked[0].metadata[key], /^pseudonym-[0-9a-f]{12}$/, key);
    assert.notEqual(masked[0].metadata[key], masked[1].metadata[key], `${key}: two people never share one pseudonym`);
  }
  const phones = maskValue([{ metadata: { "user.id": "+91 98765 43210" } }, { metadata: { "user.id": "+91 98765 43211" } }], tally);
  assert.notEqual(phones[0].metadata["user.id"], phones[1].metadata["user.id"]);

  const text = maskValue({
    input: { user: "When does the next quiz open? Mail me at learner@example.com", conversation: ["Hello there", "What is due on Friday?"] },
    metadata: { user: "+91 98765 43210", session: "c0ffee00c0ffee00c0ffee00c0ffee00", customer: "learner@example.com" },
  }, tally);
  assert.equal(text.input.user, "When does the next quiz open? Mail me at [email]");
  assert.deepEqual(text.input.conversation, ["Hello there", "What is due on Friday?"]);
  assert.match(text.metadata.user, /^pseudonym-/, "a bare user field holding only a phone number still groups by person");
  assert.match(text.metadata.session, /^pseudonym-/);
  assert.match(text.metadata.customer, /^pseudonym-/);
});

test("sample-traces: 100 users with distinct 32-character hex ids keep 100 distinct pseudonyms, and the split can separate them", async () => {
  const home = homeWithProfiles();
  const out = path.join(tempDir("hex-users"), "sample.json");
  const hex = (prefix, index) => createHash("sha256").update(`${prefix}${index}`).digest("hex").slice(0, 32);
  const trace = (index) => ({ ...syntheticTrace(index), traceId: hex("trace", index), userId: hex("user", index), sessionId: hex("session", index) });
  const result = await call(sampleMain, ["--profile", "chat", "--expect-project", "proj-chat", "--out", out, "--cap", "100", "--pool", "100"], { run: fakeCli({ traces: trace, total: 100 }).run, env: {}, home });
  assert.equal(result.code, 0, result.all);
  const document = JSON.parse(fs.readFileSync(out, "utf8"));
  const users = document.sample.map((row) => row.userId);
  assert.equal(users.length, 100);
  assert.ok(users.every((user) => /^pseudonym-[0-9a-f]{12}$/.test(user)), users.slice(0, 3).join(", "));
  assert.equal(new Set(users).size, 100, "no two users share a pseudonym");
  assert.equal(new Set(document.sample.map((row) => row.sessionId)).size, 100);
  assert.ok(document.sample.every((row) => /^[0-9a-f]{32}$/.test(row.traceId)), "trace ids still link back to Langfuse");
  const { tuning, heldBack } = splitRows(document.sample.map((row) => ({ id: row.traceId, user: row.userId, conversation: row.sessionId })));
  assert.ok(tuning.length >= 20 && heldBack.length >= 20, `split ${tuning.length} / ${heldBack.length}`);
});

test("sample-traces: feature names, user ids and session ids are masked everywhere in the file, with pseudonyms kept across batches", async () => {
  const home = homeWithProfiles();
  const dir = tempDir("masked-ids");
  const trace = (index) => ({
    ...syntheticTrace(index),
    name: `learner${index % 2}@example.com`,
    userId: `+91 98765 4321${index % 3}`,
    sessionId: `Bearer sessiontoken000${index % 4}abcdef`,
  });
  const first = path.join(dir, "sample-1.json");
  const second = path.join(dir, "sample-2.json");
  for (const out of [first, second]) {
    const result = await call(sampleMain, ["--profile", "chat", "--expect-project", "proj-chat", "--out", out, "--cap", "12"], { run: fakeCli({ traces: trace, total: 12 }).run, env: {}, home });
    assert.equal(result.code, 0, result.all);
    const text = fs.readFileSync(out, "utf8");
    assert.doesNotMatch(text, /@example\.com|98765|sessiontoken/);
    const document = JSON.parse(text);
    assert.ok(Object.keys(document.features).every((feature) => !feature.includes("@")), JSON.stringify(document.features));
    assert.equal(Object.values(document.features).reduce((sum, count) => sum + count, 0), 12);
  }
  const usersOf = (file) => JSON.parse(fs.readFileSync(file, "utf8")).sample.map((row) => `${row.traceId}=${row.userId}`).sort();
  assert.deepEqual(usersOf(first), usersOf(second), "a person has the same pseudonym in every batch from this folder");
  assert.equal(new Set(usersOf(first).map((entry) => entry.split("=")[1])).size, 3);
});

test("dashboard text from a trace is escaped and cannot run as code", () => {
  assert.equal(escapeHtml("<script>alert('x')</script>"), "&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;");
  assert.equal(escapeHtml('"><img src=x onerror=alert(1)>'), "&quot;&gt;&lt;img src=x onerror=alert(1)&gt;");
});

// Scoring

const checksFixture = [
  { name: "chat.reply-not-empty", check: (trace) => (trace.name === "chat-reply" ? { value: Boolean(trace.output), comment: "reply present" } : null) },
  { name: "chat.no-email-in-reply", check: (trace) => !/@/.test(String(trace.output)) },
];

test("score-traces: writes one score per check and trace, with ids that do not change between runs", async () => {
  const home = homeWithProfiles();
  const cli = fakeCli({ traces: syntheticTrace, total: 6 });
  const argv = ["--profile", "chat", "--expect-project", "proj-chat", "--checks", "fixture.mjs"];
  const first = await call(scoreMain, argv, { run: cli.run, env: {}, home, loadChecks: async () => checksFixture });
  assert.equal(first.code, 0, first.all);
  assert.match(first.stdout, /Writing scores to the Langfuse project "Demo Chat Agent"/);
  const writes = (calls) => calls.filter((entry) => entry.args[1] === "scores").map((entry) => JSON.parse(entry.args[entry.args.indexOf("--body-json") + 1]));
  const firstScores = writes(cli.calls);
  assert.equal(firstScores.length, 2 + 6, "two chat replies for the first check, six for the second");
  assert.ok(firstScores.every((score) => score.dataType === "BOOLEAN" && (score.value === 0 || score.value === 1)));
  assert.equal(firstScores[0].id, scoreId("chat.reply-not-empty", "obs-0"));
  const again = fakeCli({ traces: syntheticTrace, total: 6 });
  await call(scoreMain, argv, { run: again.run, env: {}, home, loadChecks: async () => checksFixture });
  assert.deepEqual(writes(again.calls).map((score) => score.id), firstScores.map((score) => score.id));
});

test("score-traces: the wrong project and a dry run write nothing", async () => {
  const home = homeWithProfiles();
  const cli = fakeCli({ traces: syntheticTrace, total: 6 });
  const wrong = await call(scoreMain, ["--profile", "voice", "--expect-project", "proj-chat", "--checks", "f.mjs"], { run: cli.run, env: {}, home, loadChecks: async () => checksFixture });
  assert.equal(wrong.code, 3);
  assert.equal(cli.calls.filter((entry) => entry.args[1] !== "projects").length, 0);
  const dry = await call(scoreMain, ["--profile", "chat", "--expect-project", "proj-chat", "--checks", "f.mjs", "--dry-run"], { run: cli.run, env: {}, home, loadChecks: async () => checksFixture });
  assert.equal(dry.code, 0, dry.all);
  assert.equal(cli.calls.filter((entry) => entry.args[1] === "scores").length, 0);
  assert.match(dry.stdout, /would be written/);
});

test("check-langfuse-cli: a CLI without the evaluators resource stops the setup with a plain message", async () => {
  const schema = { apiVersion: "4.0.0", resources: [{ name: "projects", actions: [{ name: "list" }] }, { name: "evaluation-rules", actions: [{ name: "create" }] }] };
  const calls = [];
  const run = ({ args, env }) => { calls.push({ args, env }); return { status: 0, stdout: JSON.stringify(schema), stderr: "" }; };
  const result = await call(checkCliMain, [], { run, env: { LANGFUSE_SECRET_KEY: "sk-lf-should-not-pass" } });
  assert.equal(result.code, 1);
  assert.match(result.stdout, /has no .*evaluators\.create/);
  assert.match(result.stdout, /Nothing was created/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].env.LANGFUSE_SECRET_KEY, undefined, "the schema read carries no key");
});

test("check-langfuse-cli: the current Langfuse CLI offers everything the setup needs, read through the v2 trace endpoints", async () => {
  assert.deepEqual(missingActions(CLI_SCHEMA, SETUP_NEEDS), []);
  for (const need of ["observations.list", "metrics.get", "experiment-items.list"]) assert.ok(SETUP_NEEDS.includes(need), need);
  assert.ok(!SETUP_NEEDS.some((need) => /^(?:traces|sessions|legacy-)/.test(need)), "no removed trace command is needed");
  const run = () => ({ status: 0, stdout: JSON.stringify(CLI_SCHEMA), stderr: "" });
  const result = await call(checkCliMain, [], { run, env: {} });
  assert.equal(result.code, 0, result.all);
});

test("check-langfuse-cli: a CLI that offers only the legacy trace, observation and metrics commands is refused", async () => {
  const legacy = (name, action, path, alias) => ({ name, actions: [{ name: action, method: "GET", path, deprecated: true, aliases: [{ resource: alias, action, source: "path" }] }] });
  const schema = {
    apiVersion: "4.35.0",
    resources: [
      ...CLI_SCHEMA.resources.filter((resource) => !["observations", "metrics"].includes(resource.name)),
      legacy("legacy-traces", "list", "/api/public/traces", "traces"),
      legacy("legacy-observations", "list", "/api/public/observations", "observations"),
      legacy("legacy-metrics", "get", "/api/public/metrics", "metrics"),
    ],
  };
  assert.deepEqual(missingActions(schema, SETUP_NEEDS).sort(), ["metrics.get", "observations.list"]);
  const undeprecatedAlias = { resources: [{ name: "observations", actions: [{ name: "list", method: "GET", path: "/api/public/observations", deprecated: false, aliases: [] }] }] };
  assert.deepEqual(missingActions(undeprecatedAlias, ["observations.list"]), ["observations.list"], "the v1 path does not count even when it is not marked deprecated");
  const run = () => ({ status: 0, stdout: JSON.stringify(schema), stderr: "" });
  const result = await call(checkCliMain, [], { run, env: {} });
  assert.equal(result.code, 1);
  assert.match(result.stdout, /observations\.list/);
  assert.match(result.stdout, /16 November 2026/);
});

test("eval-design: every Langfuse command the skill names exists on the current CLI, with options it accepts, and none is a removed one", () => {
  const root = "skills/eval-design";
  const files = [];
  const walk = (dir) => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) { const full = path.join(dir, entry.name); if (entry.isDirectory()) walk(full); else if (/\.(?:md|mjs|json)$/.test(entry.name)) files.push(full); } };
  walk(root);
  assert.ok(files.length >= 15, `searched ${files.length} files`);
  const resources = new Set(CLI_SCHEMA.resources.map((resource) => resource.name));
  const found = [];
  for (const file of files) {
    const body = fs.readFileSync(file, "utf8").replace(/\s*\\?\n\s*/g, " ");
    for (const match of body.matchAll(/(?:`|-- )((?:legacy-)?[a-z][a-z0-9-]*) ([a-z][a-z-]*)((?: --?[a-z][a-z0-9-]*(?:[ =](?:'[^']*'|"[^"]*"|<[^>]*>|[^\s`-][^\s`]*))?)*)/g)) {
      const [, resource, action, rest] = match;
      if (!resources.has(resource) && !/^(?:traces|sessions|legacy-)/.test(resource)) continue;
      found.push(`${resource} ${action}`);
      const offered = schemaAction(resource, action);
      assert.ok(offered, `${path.relative(root, file)} names "${resource} ${action}", which the current Langfuse CLI does not offer`);
      assert.ok(!offered.deprecated && !/^\/api\/public\/(?:traces|observations|sessions|metrics|scores)(?:\/|$)/.test(offered.method === "GET" ? offered.path : ""), `${resource} ${action} reads a removed endpoint`);
      const allowed = new Set([...offered.parameters, ...offered.bodyFields, ...GLOBAL_OPTIONS]);
      // Written as two pieces, "--enabled false" is refused, and a bare "--enabled" switches a rule on.
      assert.ok(!/--[a-z][a-z0-9-]* (?:true|false)\b/.test(rest), `${path.relative(root, file)}: "${resource} ${action}" writes a switch value as its own word; write --name=false`);
      for (const option of rest.matchAll(/--([a-z][a-z0-9-]*)/g)) {
        assert.ok(allowed.has(option[1]), `${path.relative(root, file)}: "${resource} ${action}" has no --${option[1]} option`);
      }
    }
    // Commands the scripts build as argument lists, such as ["observations", "list", ...].
    for (const match of body.matchAll(/\[\s*"((?:legacy-)?[a-z][a-z0-9-]*)",\s*"([a-z][a-z-]*)"((?:,\s*(?:"[^"]*"|[^,\]]+))*)\]/g)) {
      const [, resource, action, rest] = match;
      if (!resources.has(resource) && !/^(?:traces|sessions|legacy-)/.test(resource)) continue;
      found.push(`${resource} ${action}`);
      const offered = schemaAction(resource, action);
      assert.ok(offered && !offered.deprecated, `${path.relative(root, file)} builds "${resource} ${action}", which the current Langfuse CLI does not offer`);
      const allowed = new Set([...offered.parameters, ...offered.bodyFields, ...GLOBAL_OPTIONS]);
      for (const option of rest.matchAll(/"--([a-z][a-z0-9-]*)(?:=[^"]*)?"/g)) {
        assert.ok(allowed.has(option[1]), `${path.relative(root, file)}: "${resource} ${action}" has no --${option[1]} option`);
      }
      // The CLI reads a true/false switch only as --name=true; a separate "true" is a stray argument and the call fails.
      assert.ok(!/,\s*"(?:true|false)"/.test(rest), `${path.relative(root, file)}: "${resource} ${action}" passes a switch value as its own argument; write --name=true`);
    }
  }
  for (const expected of ["observations list", "metrics get", "scores create", "experiment-items list", "evaluation-rules create"]) {
    assert.ok(found.includes(expected), `the search found ${expected} (found: ${found.join(", ")})`);
  }
});

test("count-traces: the daily volume comes from the v2 metrics count of root observations over seven days", async () => {
  const { main: countMain } = await import("../skills/eval-design/scripts/count-traces.mjs");
  const home = homeWithProfiles();
  const cli = fakeCli({ metricsCount: 7_000 });
  const now = () => new Date("2026-12-08T00:00:00.000Z");
  const result = await call(countMain, ["--profile", "chat", "--expect-project", "proj-chat", "--environment", "production"], { run: cli.run, env: {}, home, now });
  assert.equal(result.code, 0, result.all);
  assert.match(result.stdout, /1,000 traces a day/);
  assert.ok(!cli.calls.some(({ args }) => /^(?:traces|legacy-)/.test(args[1])), "no removed trace command was called");
  assert.equal(cli.queries.length, 1);
  const [query] = cli.queries;
  assert.equal(query.view, "observations");
  assert.deepEqual(query.metrics, [{ measure: "count", aggregation: "count" }]);
  assert.deepEqual(query.filters.find((filter) => filter.column === "isRootObservation"), { column: "isRootObservation", operator: "=", value: true, type: "boolean" });
  assert.deepEqual(query.filters.find((filter) => filter.column === "environment"), { column: "environment", operator: "=", value: "production", type: "string" });
  assert.equal(query.fromTimestamp, "2026-12-01T00:00:00.000Z");
  assert.equal(query.toTimestamp, "2026-12-08T00:00:00.000Z");
  const wrong = await call(countMain, ["--profile", "chat", "--expect-project", "proj-voice"], { run: fakeCli({ metricsCount: 7 }).run, env: {}, home, now });
  assert.equal(wrong.code, 3);
  const unreadable = await call(countMain, ["--profile", "chat", "--expect-project", "proj-chat"], { run: ({ args, env }) => (args[1] === "metrics" ? { status: 0, stdout: JSON.stringify({ status: 200, body: { data: [{ a: 1, b: 2 }] } }), stderr: "" } : fakeCli().run({ args, env })), env: {}, home, now });
  assert.equal(unreadable.code, 4, unreadable.all);
});

// The generic runner

test("langfuse-run: uses only the profile's keys, names the project before a change, and prints no key", async () => {
  const home = homeWithProfiles();
  const cli = fakeCli();
  const runs = [];
  const run = (input) => {
    runs.push(input);
    if (input.args[1] === "evaluators") return { status: 0, stdout: JSON.stringify({ status: 200, headers: {}, body: { id: "ev-1" } }), stderr: "" };
    return cli.run(input);
  };
  const shell = { LANGFUSE_PUBLIC_KEY: "pk-lf-third00-0000", LANGFUSE_SECRET_KEY: "sk-lf-third00-0000", PATH: process.env.PATH };
  const result = await call(runMain, ["--profile", "chat", "--expect-project", "proj-chat", "--", "evaluators", "create", "--body-json", "{}"], { run, env: shell, home });
  assert.equal(result.code, 0, result.all);
  assert.match(result.stdout, /Changing the Langfuse project "Demo Chat Agent" \(proj-chat\): evaluators create/);
  assert.ok(runs.every(({ env }) => env.LANGFUSE_PUBLIC_KEY === "pk-lf-chat0000-0000"), "the shell's keys never reach the CLI");
  assert.doesNotMatch(result.all, /(?:pk|sk)-lf-/);
});

test("langfuse-run: a read names no change, and keys opening another project stop it before the command runs", async () => {
  const home = homeWithProfiles();
  const cli = fakeCli();
  const read = await call(runMain, ["--profile", "chat", "--expect-project", "proj-chat", "--", "projects", "list"], { run: cli.run, env: {}, home });
  assert.equal(read.code, 0, read.all);
  assert.doesNotMatch(read.stdout, /Changing/);
  const wrong = fakeCli();
  const result = await call(runMain, ["--profile", "voice", "--expect-project", "proj-chat", "--", "evaluators", "create", "--body-json", "{}"], { run: wrong.run, env: {}, home });
  assert.equal(result.code, 3);
  assert.match(result.all, /Nothing was read or written/);
  assert.ok(wrong.calls.every(({ args }) => args[1] === "projects"), "only the project check ran");
});

test("langfuse-run: refuses key, address and env-file options and a missing command", async () => {
  const home = homeWithProfiles();
  for (const flag of ["--public-key", "--secret-key", "--host", "--env"]) {
    const cli = fakeCli();
    const result = await call(runMain, ["--profile", "chat", "--expect-project", "proj-chat", "--", "evaluators", "list", flag, "x"], { run: cli.run, env: {}, home });
    assert.equal(result.code, 2, flag);
    assert.equal(cli.calls.length, 0, `${flag} runs nothing`);
  }
  const missing = await call(runMain, ["--profile", "chat", "--expect-project", "proj-chat"], { run: fakeCli().run, env: {}, home });
  assert.equal(missing.code, 2);
});

test("langfuse-run: the inline form of every address, key and profile option is refused before anything runs", async () => {
  const home = homeWithProfiles();
  const refused = [
    "--host=https://elsewhere.example.net", "--env=other.env", "--public-key=x", "--secret-key=x",
    "--base-url=https://elsewhere.example.net", "--base-url", "--profile=other", "--profile", "--show-secrets", "--HOST=https://x",
  ];
  for (const option of refused) {
    const cli = fakeCli();
    const result = await call(runMain, ["--profile", "chat", "--expect-project", "proj-chat", "--", "evaluators", "list", option, "x"], { run: cli.run, env: {}, home });
    assert.equal(result.code, 2, option);
    assert.equal(cli.calls.length, 0, `${option} runs nothing`);
  }
  const profile = { name: "chat", publicKey: KEYS.chat.publicKey, secretKey: KEYS.chat.secretKey, host: "https://cloud.langfuse.com" };
  const direct = fakeCli();
  assert.throws(() => langfuseApi({ profile, args: ["observations", "list", "--host=https://elsewhere.example.net"], run: direct.run, env: {} }), /refused/);
  assert.equal(direct.calls.length, 0, "the shared runner refuses too, before the CLI starts");
  const allowed = fakeCli({ traces: syntheticTrace, total: 2 });
  langfuseApi({ profile, args: ["observations", "list", "--environment", "production", "--limit", "2"], run: allowed.run, env: {} });
  assert.equal(allowed.calls.length, 1, "--environment is not mistaken for --env");
});

test("sample-traces and fill-dashboard: an existing file becomes private, and a linked file is never written through", async () => {
  const home = homeWithProfiles();
  const dir = tempDir("private");
  const out = path.join(dir, "sample.json");
  fs.writeFileSync(out, "old", { mode: 0o644 });
  fs.chmodSync(out, 0o644);
  const sampled = await call(sampleMain, ["--profile", "chat", "--expect-project", "proj-chat", "--out", out, "--cap", "5"], { run: fakeCli({ traces: syntheticTrace, total: 10 }).run, env: {}, home });
  assert.equal(sampled.code, 0, sampled.all);
  assert.equal(fs.statSync(out).mode & 0o777, 0o600, "an existing sample file is made private");

  const elsewhere = path.join(tempDir("elsewhere"), "shared.json");
  fs.writeFileSync(elsewhere, "untouched", { mode: 0o644 });
  const linked = path.join(dir, "linked.json");
  fs.symlinkSync(elsewhere, linked);
  const refused = await call(sampleMain, ["--profile", "chat", "--expect-project", "proj-chat", "--out", linked, "--cap", "5"], { run: fakeCli({ traces: syntheticTrace, total: 10 }).run, env: {}, home });
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr, /link/);
  assert.equal(fs.readFileSync(elsewhere, "utf8"), "untouched");
  assert.equal(fs.lstatSync(linked).isSymbolicLink(), true);

  const data = path.join(dir, "data.json");
  fs.writeFileSync(data, JSON.stringify({ features: [] }));
  const page = path.join(dir, "dashboard.html");
  fs.writeFileSync(page, "old", { mode: 0o644 });
  fs.chmodSync(page, 0o644);
  const filled = await call(fillMain, ["--data", data, "--out", page]);
  assert.equal(filled.code, 0, filled.all);
  assert.equal(fs.statSync(page).mode & 0o777, 0o600, "an existing dashboard file is made private");
  const linkedPage = path.join(dir, "linked.html");
  fs.symlinkSync(elsewhere, linkedPage);
  const refusedPage = await call(fillMain, ["--data", data, "--out", linkedPage]);
  assert.notEqual(refusedPage.code, 0);
  assert.equal(fs.readFileSync(elsewhere, "utf8"), "untouched");
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name.endsWith(".tmp")), [], "no temporary file is left behind");
});

// Dashboard filling

test("fill-dashboard: trace text cannot close the data block, and the page uses no innerHTML", async () => {
  const hostile = { features: [{ name: "</script><script>alert(1)</script>", note: "a & b \u2028 <!--" }] };
  const embedded = embedJson(hostile);
  assert.doesNotMatch(embedded, /</);
  assert.deepEqual(JSON.parse(embedded), hostile);
  const template = fs.readFileSync(new URL("../skills/eval-design/assets/dashboard-template.html", import.meta.url), "utf8");
  const filled = fillTemplate(template, hostile);
  assert.equal(filled.match(/<\/script>/gi).length, template.match(/<\/script>/gi).length, "no extra script end tag");
  assert.doesNotMatch(filled, /alert\(1\)<\/script>/);
  assert.doesNotMatch(template, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.match(template, /Content-Security-Policy/);
  assert.throws(() => fillTemplate("<html></html>", {}), /no data block/);

  const dir = tempDir("dash");
  const data = path.join(dir, "data.json");
  fs.writeFileSync(data, JSON.stringify(hostile));
  const out = path.join(dir, "dashboard.html");
  const result = await call(fillMain, ["--data", data, "--out", out]);
  assert.equal(result.code, 0, result.all);
  assert.equal(fs.statSync(out).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(out, "utf8"), filled);
});
