/**
 * lib/report-env.mjs (DESIGN.md §3.11, §9) and the planted-fault tests E1–E3
 * (§13). Temporary homes only. The secrets below are invented strings shaped
 * like real tokens, never real ones.
 */
process.env.HARNESS_KIT_TEST = "1";

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { mergeDelta, toLedgerLine } from "../lib/delta.mjs";
import { appendLine, validateLine } from "../lib/ledger.mjs";
import {
  ENV_KINDS, blockedSkills, envDir, fingerprint, listEnvReports, recordEnvReport, resolveEnvReport,
} from "../lib/report-env.mjs";
import { loadSchema, validate } from "../lib/schema.mjs";
import { cleanup, makeTempHome, snapshotTree } from "./helpers/tmp.mjs";

after(cleanup);

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "delta");
const REPORT_ENV_MODULE = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "lib", "report-env.mjs");
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
const modeOf = (target) => fs.statSync(target).mode & 0o777;

const report = (over = {}) => ({
  schema: "harness-kit/env-report@1",
  kind: "missing-binary",
  subject: "agent-browser",
  detail: "The cabinet seat could not open the page: agent-browser is not on PATH.",
  severity: "blocking",
  host: "claude",
  reporter: { plugin: "super-outer", skill: "test-with-a-user-cabinet", check: "cabinet", seat: "careless-phone-user" },
  blocks: ["test-with-a-user-cabinet"],
  evidence: { command: "agent-browser --session seat-1 open http://localhost:5173", exit_code: 127, stderr_head: "zsh: command not found: agent-browser" },
  fix: "Install agent-browser, then run the cabinet again.",
  ...over,
});
let clock = Date.parse("2026-12-11T09:00:00.000Z");
const tick = () => { clock += 1000; return new Date(clock); };

test("ENV_KINDS is the schema's kind list and cannot change", () => {
  assert.deepEqual([...ENV_KINDS], loadSchema("env-report").properties.kind.enum);
  assert.ok(Object.isFrozen(ENV_KINDS));
});

test("fingerprint is E- + 16 hex of sha256(kind|subject|host): detail and time do not change it; kind, subject or host do", () => {
  const fp = fingerprint(report());
  assert.equal(fp, `E-${crypto.createHash("sha256").update("missing-binary|agent-browser|claude").digest("hex").slice(0, 16)}`);
  assert.match(fp, /^E-[a-f0-9]{16}$/);
  assert.equal(fingerprint(report({ detail: "Another wording of the same problem.", at: "2026-12-12T00:00:00Z" })), fp);
  assert.equal(fingerprint(report({ subject: "  agent-browser " })), fp, "the subject is trimmed as it is stored");
  assert.notEqual(fingerprint(report({ host: "codex" })), fp);
  assert.notEqual(fingerprint(report({ subject: "playwright" })), fp);
  assert.notEqual(fingerprint(report({ kind: "tool-crash" })), fp);
  assert.throws(() => fingerprint(null), (error) => error.exit === 2);
});

test("E1: stderr holding an sk-ant- key and GH_TOKEN=... is stored redacted, in the log and in the open set", () => {
  const temp = makeTempHome();
  const antKey = `sk-ant-api03-${"Q".repeat(12)}${"r7".repeat(20)}`;
  const ghToken = `ghp_${"A1b2".repeat(9)}`;
  const stored = recordEnvReport({
    plugin: "super-outer",
    env: temp.env,
    now: tick,
    report: report({
      kind: "dead-key",
      subject: "ANTHROPIC_API_KEY",
      detail: `The trial run was refused; the key ${antKey} was rejected.`,
      evidence: {
        command: `ANTHROPIC_API_KEY=${antKey} GH_TOKEN=${ghToken} claude -p "probe"`,
        exit_code: 1,
        stderr_head: `error: invalid x-api-key ${antKey}\nGH_TOKEN=${ghToken}\nAuthorization: Bearer abcdefghijklmnopqrstuvwxyz012345`,
      },
    }),
  });
  for (const text of [JSON.stringify(stored), ...["reports.jsonl", "open.json"].map((file) => fs.readFileSync(path.join(envDir({ plugin: "super-outer", env: temp.env }), file), "utf8"))]) {
    assert.ok(!text.includes(antKey.slice(0, 20)), "the Anthropic key never reaches the disk");
    assert.ok(!text.includes(ghToken), "the GitHub token never reaches the disk");
    assert.ok(!text.includes("abcdefghijklmnopqrstuvwxyz012345"), "the bearer token never reaches the disk");
    assert.ok(text.includes("[redacted]"));
    assert.ok(text.includes("ANTHROPIC_API_KEY"), "the key NAME stays");
  }
  assert.match(stored.evidence.stderr_head, /GH_TOKEN=\[redacted\]/);
  assert.match(stored.evidence.command, /ANTHROPIC_API_KEY=\[redacted\]/);
  assert.equal(stored.subject, "ANTHROPIC_API_KEY");
  assert.deepEqual(validate(loadSchema("env-report"), stored), []);
  // A long path keeps its meaning: it is redacted one segment at a time.
  const pathReport = recordEnvReport({ plugin: "super-outer", env: temp.env, now: tick, report: report({ kind: "missing-file", subject: "/Users/owner/dev/plugin-overhaul/super-outer/harness-kit/templates/ci.yml", evidence: { path: "/Users/owner/dev/plugin-overhaul/super-outer/harness-kit/templates/ci.yml" } }) });
  assert.equal(pathReport.subject, "/Users/owner/dev/plugin-overhaul/super-outer/harness-kit/templates/ci.yml");
  // Machine excerpts are cut to the schema's length after redaction.
  const long = recordEnvReport({ plugin: "super-outer", env: temp.env, now: tick, report: report({ evidence: { stderr_head: "e".repeat(30).concat(" ", "x ".repeat(400)), command: "c ".repeat(400) } }) });
  assert.ok([...long.evidence.stderr_head].length <= 400);
  assert.ok([...long.evidence.command].length <= 300);
});

test("E1: fix, blocks and the reporter's seat are redacted too, in the log and in the open set", () => {
  const temp = makeTempHome();
  const slackToken = `xoxb-${"7".repeat(12)}-${"Zq".repeat(8)}`;
  const ghToken = `ghp_${"Kd9".repeat(10)}`;
  const openaiKey = `sk-proj-${"Ab3".repeat(8)}`;
  const stored = recordEnvReport({
    plugin: "super-outer",
    env: temp.env,
    now: tick,
    report: report({
      fix: `Export GH_TOKEN=${ghToken} again, or paste ${slackToken} into the bot settings.`,
      blocks: [`notify-${slackToken}`, "test-with-a-user-cabinet"],
      reporter: { plugin: "super-outer", check: "cabinet", seat: `seat with key ${openaiKey}` },
    }),
  });
  const dir = envDir({ plugin: "super-outer", env: temp.env });
  for (const text of [JSON.stringify(stored), ...["reports.jsonl", "open.json"].map((file) => fs.readFileSync(path.join(dir, file), "utf8"))]) {
    for (const secret of [slackToken, ghToken, openaiKey]) assert.ok(!text.includes(secret), `${secret.slice(0, 8)}... never reaches the disk`);
  }
  assert.match(stored.fix, /GH_TOKEN=\[redacted\]/);
  assert.deepEqual(stored.blocks, ["notify-[redacted]", "test-with-a-user-cabinet"]);
  assert.equal(stored.reporter.seat, "seat with key [redacted]");
});

test("E1: a secret that holds '/' is redacted in subject, project and evidence.path; long ordinary paths keep their words", () => {
  const temp = makeTempHome();
  const awsSecret = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"; // AWS's documented example key, not a real one
  // Built at run time, so the package's credential scan finds no key-shaped text in this file.
  const awsKeyId = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
  const stored = recordEnvReport({
    plugin: "super-outer",
    env: temp.env,
    now: tick,
    report: report({
      kind: "auth",
      subject: `s3://example-bucket/${awsSecret}`,
      project: `cfg/AUTH=${"q".repeat(6)}/${"z".repeat(6)}/app`,
      evidence: { path: `/tmp/${awsKeyId}/${awsSecret}`, exit_code: 1 },
    }),
  });
  const dir = envDir({ plugin: "super-outer", env: temp.env });
  for (const text of [JSON.stringify(stored), ...["reports.jsonl", "open.json"].map((file) => fs.readFileSync(path.join(dir, file), "utf8"))]) {
    for (const piece of awsSecret.split("/").filter((part) => part !== "K7MDENG")) assert.ok(!text.includes(piece), `${piece} never reaches the disk`);
    assert.ok(!text.includes("zzzzzz"), "a secret value that holds '/' is redacted whole, not up to the first '/'");
  }
  assert.equal(stored.subject, "s3://example-bucket/[redacted]");
  assert.equal(stored.evidence.path, `/tmp/${awsKeyId}/[redacted]`);
  assert.equal(stored.project, "cfg/AUTH=[redacted]");
  assert.equal(stored.fingerprint, fingerprint(report({ kind: "auth", subject: `s3://example-bucket/${awsSecret}` })), "the fingerprint reads the subject as it is stored");
  // Long ordinary paths, camelCase and ACRONYM words included, are kept whole.
  for (const kept of [
    "/Users/owner/Library/Application_Support/Code/User/globalStorage/state.vscdb",
    "/Users/owner/dev/plugin-overhaul/super-outer/harness-kit/tests/fixtures/delta/dl1-input.json",
    "~/dev/app/src/components/CheckoutPaymentButtonContainer/useXMLHttpRequest.ts",
    "/opt/homebrew/Cellar/node/25.2.1/lib/node_modules/npm/node_modules/@npmcli/arborist",
  ]) {
    const entry = recordEnvReport({ plugin: "super-outer", env: temp.env, now: tick, report: report({ kind: "missing-file", subject: kept, evidence: { path: kept } }) });
    assert.equal(entry.subject, kept);
    assert.equal(entry.evidence.path, kept);
  }
});

test("redaction never makes a report that fits as sent too long; text too long as sent is still refused", () => {
  const temp = makeTempHome();
  // Exactly `max` characters as sent; "AUTH=on" grows by 8 when redacted. Words, so no long-run rule applies.
  const grows = (max) => `${"x ".repeat(max).slice(0, max - 8)} AUTH=on`;
  const stored = recordEnvReport({
    plugin: "super-outer",
    env: temp.env,
    now: tick,
    report: report({
      subject: grows(200),
      detail: grows(500),
      fix: grows(300),
      project: grows(120),
      blocks: [grows(80), `${grows(80).slice(0, -2)}no`],
      reporter: { plugin: "super-outer", seat: grows(80) },
      evidence: { path: grows(400) },
    }),
  });
  assert.equal([...stored.subject].length, 200);
  assert.equal([...stored.detail].length, 500);
  assert.equal([...stored.fix].length, 300);
  assert.equal([...stored.project].length, 120);
  assert.equal([...stored.reporter.seat].length, 80);
  assert.equal([...stored.evidence.path].length, 400);
  assert.equal(stored.blocks.length, 1, "two items that redact to the same text are kept once");
  assert.ok(stored.blocks.every((item) => [...item].length <= 80));
  assert.ok(!JSON.stringify(stored).includes("AUTH=on"));
  // The reporter's own length is still the schema's: too long as sent is refused.
  assert.throws(() => recordEnvReport({ plugin: "super-outer", env: temp.env, report: report({ detail: "x ".repeat(251).trim() }) }), (error) => error.code === "schema-invalid" && error.exit === 1);
});

test("E2: 24 processes filing the same problem at once: every filing is in the log and counted once in open.json", async () => {
  const temp = makeTempHome();
  const count = 24;
  const go = path.join(temp.home, "go");
  // Each child loads the module, says ready, then waits for the go file so the filings collide.
  const script = [
    "import fs from 'node:fs';",
    "const { recordEnvReport } = await import(process.env.KIT_REPORT_ENV_MODULE);",
    "process.stdout.write('ready\\n');",
    "while (!fs.existsSync(process.env.KIT_GO)) await new Promise((resolve) => setTimeout(resolve, 2));",
    "recordEnvReport({ plugin: 'super-outer', report: JSON.parse(process.env.KIT_REPORT), env: process.env });",
  ].join("\n");
  let ready = 0;
  let allReady;
  const readyAll = new Promise((resolve) => { allReady = resolve; });
  const children = Array.from({ length: count }, (_, index) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...temp.env, KIT_REPORT_ENV_MODULE: pathToFileURL(REPORT_ENV_MODULE).href, KIT_GO: go, KIT_REPORT: JSON.stringify(report({ detail: `Seat ${index}: agent-browser is not on PATH.` })) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stdout.on("data", () => { ready += 1; if (ready === count) allReady(); });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`child ${index} exited ${code}: ${stderr}`))));
  }));
  await readyAll;
  fs.writeFileSync(go, "");
  await Promise.all(children);
  const dir = envDir({ plugin: "super-outer", env: temp.env });
  const logged = fs.readFileSync(path.join(dir, "reports.jsonl"), "utf8").split("\n").filter(Boolean);
  const open = JSON.parse(fs.readFileSync(path.join(dir, "open.json"), "utf8"));
  const fp = fingerprint(report());
  assert.equal(logged.length, count);
  assert.deepEqual(Object.keys(open), [fp]);
  assert.equal(open[fp].count, count, "no filing was lost between reading and writing open.json");
  assert.equal(fs.existsSync(path.join(dir, "lock")), false, "the lock is released");
});

test("E2: the same problem reported 3 times is one open entry with count 3; resolving closes it", () => {
  const temp = makeTempHome();
  const dir = envDir({ plugin: "super-outer", env: temp.env });
  const filed = [
    recordEnvReport({ plugin: "super-outer", env: temp.env, now: tick, report: report() }),
    recordEnvReport({ plugin: "super-outer", env: temp.env, now: tick, report: report({ detail: "Second seat: agent-browser still missing." }) }),
    recordEnvReport({ env: temp.env, now: tick, report: report({ reporter: { plugin: "super-outer", check: "breaker" }, severity: "degraded" }) }),
  ];
  const fp = filed[0].fingerprint;
  assert.ok(filed.every((entry) => entry.fingerprint === fp));
  assert.equal(new Set(filed.map((entry) => entry.id)).size, 3);
  const open = JSON.parse(fs.readFileSync(path.join(dir, "open.json"), "utf8"));
  assert.deepEqual(Object.keys(open), [fp]);
  assert.equal(open[fp].count, 3);
  assert.equal(open[fp].first_seen, filed[0].at);
  assert.equal(open[fp].last_seen, filed[2].at);
  assert.equal(open[fp].report.id, filed[2].id, "the open entry holds the latest report");
  const listed = listEnvReports({ plugin: "super-outer", env: temp.env });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].status, "open");
  assert.equal(fs.readFileSync(path.join(dir, "reports.jsonl"), "utf8").split("\n").filter(Boolean).length, 3, "every filing is kept in the log");

  const other = recordEnvReport({ plugin: "super-outer", env: temp.env, now: tick, report: report({ host: "codex" }) });
  assert.equal(listEnvReports({ plugin: "super-outer", env: temp.env }).length, 2, "another host is another problem");

  assert.equal(resolveEnvReport({ plugin: "super-outer", fingerprint: fp, env: temp.env, now: tick, note: "Installed agent-browser 0.9 with token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123" }), true);
  assert.deepEqual(listEnvReports({ plugin: "super-outer", env: temp.env }).map((entry) => entry.fingerprint), [other.fingerprint]);
  assert.equal(resolveEnvReport({ plugin: "super-outer", fingerprint: fp, env: temp.env, now: tick }), false, "already closed");
  const history = listEnvReports({ plugin: "super-outer", env: temp.env, open: false });
  assert.deepEqual(history.map((entry) => entry.status), ["resolved", "resolved", "resolved", "open"]);
  const resolution = fs.readFileSync(path.join(dir, "resolved.jsonl"), "utf8");
  assert.ok(!resolution.includes("ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123"), "the note is redacted");
  assert.match(resolution, /"count":3/);

  // The same problem after it was resolved opens a new episode.
  recordEnvReport({ plugin: "super-outer", env: temp.env, now: tick, report: report() });
  const reopened = JSON.parse(fs.readFileSync(path.join(dir, "open.json"), "utf8"))[fp];
  assert.equal(reopened.count, 1);
  assert.equal(modeOf(path.join(dir, "reports.jsonl")), 0o600);
  assert.equal(modeOf(path.join(dir, "open.json")), 0o600);
  assert.equal(modeOf(path.join(dir, "resolved.jsonl")), 0o600);
  assert.equal(modeOf(dir), 0o700);
  assert.throws(() => resolveEnvReport({ plugin: "super-outer", fingerprint: "E-123", env: temp.env }), (error) => error.code === "bad-fingerprint" && error.exit === 2);
});

test("a damaged open.json is rebuilt from the logs", () => {
  const temp = makeTempHome();
  const dir = envDir({ plugin: "shva", env: temp.env });
  const first = recordEnvReport({ plugin: "shva", env: temp.env, now: tick, report: report({ reporter: { plugin: "shva" }, subject: "whisper-cli" }) });
  recordEnvReport({ plugin: "shva", env: temp.env, now: tick, report: report({ reporter: { plugin: "shva" }, subject: "whisper-cli" }) });
  const second = recordEnvReport({ plugin: "shva", env: temp.env, now: tick, report: report({ reporter: { plugin: "shva" }, subject: "magick" }) });
  resolveEnvReport({ plugin: "shva", fingerprint: second.fingerprint, env: temp.env, now: tick });
  fs.writeFileSync(path.join(dir, "open.json"), "{ damaged");
  const listed = listEnvReports({ plugin: "shva", env: temp.env });
  assert.deepEqual(listed.map((entry) => entry.fingerprint), [first.fingerprint]);
  recordEnvReport({ plugin: "shva", env: temp.env, now: tick, report: report({ reporter: { plugin: "shva" }, subject: "whisper-cli" }) });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "open.json"), "utf8"))[first.fingerprint].count, 3, "rebuilt, then counted on");
});

test("recordEnvReport refuses a report that breaks the schema (exit 1) and writes nothing", () => {
  const temp = makeTempHome();
  const before = snapshotTree(temp.dataHome);
  for (const broken of [
    report({ kind: "gremlins" }),
    report({ severity: "fatal" }),
    report({ detail: "no" }),
    report({ api_key_value: "x" }),
    (({ reporter, ...rest }) => rest)(report()),
    "not a report",
  ]) {
    assert.throws(() => recordEnvReport({ plugin: "super-outer", env: temp.env, report: broken }), (error) => error.code === "schema-invalid" && error.exit === 1);
  }
  assert.deepEqual(snapshotTree(temp.dataHome), before);
  assert.deepEqual(listEnvReports({ plugin: "super-outer", env: temp.env }), []);
  assert.deepEqual(listEnvReports({ plugin: "super-outer", env: temp.env, open: false }), []);
});

test("blockedSkills lists each skill an unresolved report stopped, once per fingerprint", () => {
  const a = { ...report(), fingerprint: fingerprint(report()), status: "open" };
  const b = { ...report({ subject: "playwright", blocks: ["test-with-a-user-cabinet", "break-the-service"] }), status: "open" };
  const resolved = { ...report({ subject: "magick", blocks: ["make-worksheet"] }), status: "resolved" };
  assert.deepEqual(blockedSkills([a, a, b, resolved, null]), [
    { skill: "test-with-a-user-cabinet", fingerprint: a.fingerprint },
    { skill: "test-with-a-user-cabinet", fingerprint: fingerprint(b) },
    { skill: "break-the-service", fingerprint: fingerprint(b) },
  ]);
  assert.deepEqual(blockedSkills([]), []);
  assert.deepEqual(blockedSkills(), []);
});

// A small seeded generator, so the property run is the same every time.
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("E3: property: no env report ever appears in a ledger line's findings or a delta output", () => {
  const temp = makeTempHome();
  const random = seeded(20261211);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const input = fixture("dl1-input.json");
  const cleanAnswer = fixture("dl1-reviewer.json");
  // Fields only an env report has (a re-check's `evidence` is a line of text, an env report's is an object).
  const ENV_ONLY_KEYS = ["kind", "subject", "detail", "reporter", "blocks", "fix", "fingerprint", "schema", "host", "at"];
  const findingsOf = (output) => [...output.earlier, ...output.carried, ...output.new_findings, ...output.off_surface];
  let refused = 0;
  for (let round = 0; round < 150; round += 1) {
    const stored = recordEnvReport({
      plugin: "super-outer",
      env: temp.env,
      now: tick,
      report: report({
        kind: pick(ENV_KINDS),
        subject: pick(["agent-browser", "OPENROUTER_API_KEY", "/tmp/cabinet/seat-2.log", "localhost:5173", "codex"]),
        host: pick(["claude", "codex", "ci", "local", "other"]),
        severity: pick(["blocking", "degraded"]),
        detail: `Round ${round}: ${pick(["the browser would not start", "the key was refused", "the disk filled up", "the tool printed nothing"])}.`,
      }),
    });

    // 1. A ledger line that carries the report as a finding is refused.
    const asFinding = { ...stored, id: "F-0123456789", title: stored.detail.slice(0, 150), real: null, p99: null, surface: null };
    const line = { schema: "harness-kit/ledger-line@1", id: "L-mj2k8x1a-3f9c0b1e", at: stored.at, project: "Owner/example-shop", kind: "review", tier: "T1", check: "cabinet", model: null, host: "claude", runner: "claude", base: null, head: null, outcome: "completed", minutes: 1, cost: { usd: null, source: "unknown" }, ci_minutes: null };
    for (const smuggled of [stored, asFinding]) {
      assert.ok(validateLine({ ...line, findings: [smuggled] }).length > 0, `round ${round}: a ledger line took an env report as a finding`);
      assert.throws(() => appendLine({ name: "super-outer", env: temp.env, line: { ...line, findings: [smuggled] } }), (error) => error.code === "schema-invalid");
    }

    // 2. A reviewer answer that smuggles the report in is refused, never converted into a finding.
    const answer = structuredClone(cleanAnswer);
    const variant = round % 3;
    if (variant === 0) answer.new_findings.push(structuredClone(stored));
    if (variant === 1) answer.new_findings.push({ title: `Seat blocked: ${stored.subject}`.slice(0, 150), severity: "important", surface: "checkout", kind: stored.kind, subject: stored.subject, fingerprint: stored.fingerprint });
    if (variant === 2) answer.earlier[0] = { ...answer.earlier[0], kind: stored.kind, subject: stored.subject, detail: stored.detail };
    assert.throws(() => mergeDelta({ input, reviewer: answer }), (error) => error.code === "delta-invalid" && error.exit === 1, `round ${round} variant ${variant}`);
    refused += 1;

    // 3. A clean answer from a run the environment blocked: the fingerprint goes only to env_reports.
    const output = mergeDelta({ input, reviewer: structuredClone(cleanAnswer) });
    const blocked = toLedgerLine({ input, output, run: { model: null, host: stored.host === "ci" ? "ci" : "claude", runner: "claude", minutes: 1, outcome: "environment-blocked", env_reports: [stored.fingerprint] } });
    for (const finding of [...findingsOf(output), ...blocked.findings]) {
      for (const key of ENV_ONLY_KEYS) assert.ok(!(key in finding), `round ${round}: a finding carries env field ${key}`);
      assert.ok(finding.evidence === undefined || typeof finding.evidence === "string", `round ${round}: a finding carries env evidence`);
    }
    assert.ok(!JSON.stringify(output).includes(stored.fingerprint), `round ${round}: the delta output names an env report`);
    assert.ok(!JSON.stringify(blocked.findings).includes(stored.fingerprint));
    assert.ok(!JSON.stringify(output).includes(stored.detail));
    assert.deepEqual(blocked.env_reports, [stored.fingerprint]);
    assert.deepEqual(validateLine(blocked), []);
  }
  assert.equal(refused, 150);
  assert.ok(listEnvReports({ plugin: "super-outer", env: temp.env }).length >= 5, "the reports themselves stay in the env store");
});

test("recordEnvReport and resolveEnvReport refuse the real home while HARNESS_KIT_TEST=1", () => {
  const redirected = ["HARNESS_KIT_DATA_HOME", "XDG_DATA_HOME", "SUPER_OUTER_DATA_DIR"].some((name) => process.env[name]);
  if (redirected) return;
  assert.throws(() => recordEnvReport({ plugin: "super-outer", report: report() }), (error) => error.code === "real-home-refused" && error.exit === 2);
  assert.throws(() => resolveEnvReport({ plugin: "super-outer", fingerprint: "E-0123456789abcdef" }), (error) => error.code === "real-home-refused");
});
