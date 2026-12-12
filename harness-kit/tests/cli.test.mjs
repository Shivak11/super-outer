/**
 * bin/kit.mjs (DESIGN.md §12; planted faults CLI1 and CLI2 in §13).
 *
 * Other builders' modules are replaced by fakes through the injected module
 * map, matching the signatures in DESIGN.md §3; their own tests prove what
 * they do. These tests prove the CLI checks arguments before loading
 * anything, routes each command to the designed function with the designed
 * arguments, and keeps working when a module is missing. Temp homes only.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { COMMANDS, MODULE_NAMES, main, parseArgs, usageText } from "../bin/kit.mjs";
import { writeManifest } from "../lib/check-copy.mjs";
import { SchemaError } from "../lib/schema.mjs";
import { splitCommand } from "../lib/util.mjs";
import { cleanup, makeTempDir, makeTempHome } from "./helpers/tmp.mjs";

after(cleanup);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KIT = path.dirname(HERE);
const BIN = path.join(KIT, "bin", "kit.mjs");
const FIXTURES = path.join(HERE, "fixtures", "configs");

const sink = () => {
  let text = "";
  return { write: (chunk) => { text += chunk; return true; }, get text() { return text; } };
};

/** Runs main() in-process with captured output. */
async function kit(argv, { env, modules, probes, stdin = "", cwd } = {}) {
  const stdout = sink();
  const stderr = sink();
  const code = await main(argv, { env: env ?? makeTempHome().env, modules, probes, stdin, stdout, stderr, cwd });
  return { code, stdout: stdout.text, stderr: stderr.text };
}

/** A draft config placed in a temp repo at its plugin root. */
function placeDraft(name, change) {
  const raw = JSON.parse(fs.readFileSync(path.join(FIXTURES, `${name}.kit.config.json`), "utf8"));
  change?.(raw);
  const repo = makeTempDir(`kit-cli-${name}-`);
  const root = raw.plugin.plugin_root === "." ? repo : path.join(repo, raw.plugin.plugin_root);
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, "kit.config.json");
  fs.writeFileSync(file, `${JSON.stringify(raw, null, 2)}\n`);
  return { repo, root, file, raw };
}

/** A loader that fails exactly as a missing lib/<name>.mjs does. */
const missingModule = () => import(pathToFileURL(path.join(makeTempDir("kit-missing-"), "lib", "absent.mjs")).href);

/** Every module replaced by a loader that records the load and then fails: a usage error must load none. */
function trapModules() {
  const loaded = [];
  const modules = Object.fromEntries(MODULE_NAMES.map((name) => [name, () => { loaded.push(name); return missingModule(); }]));
  return { loaded, modules };
}

/** Records every call to the named functions; each answers with `answers[name](args)`. */
function fakeModule(answers) {
  const calls = [];
  const mod = {};
  for (const [name, answer] of Object.entries(answers)) {
    if (typeof answer !== "function") { mod[name] = answer; continue; }
    mod[name] = (...args) => { calls.push({ name, args }); return answer(...args); };
  }
  return { calls, mod, last: (name) => calls.filter((call) => call.name === name).at(-1)?.args };
}

test("CLI1 every command's usage error exits 2 before any module loads", async () => {
  const { env } = makeTempHome();
  const cases = [
    [[], null],
    [["nope"], null],
    [["--bogus"], null],
    [["doctor", "--bogus"], "doctor"],
    [["doctor", "--starts", "--live"], "doctor"],
    [["doctor", "--hosts", "cursor"], "doctor"],
    [["doctor", "--hosts", "claude,claude"], "doctor"],
    [["doctor", "--json=yes"], "doctor"],
    [["doctor", "extra"], "doctor"],
    [["install"], "install"],
    [["install", "--ref"], "install"],
    [["install", "--ref", "--hosts", "claude"], "install"],
    [["install", "--ref", "main", "--check", "fast"], "install"],
    [["install", "--ref", "main", "--local-build", "."], "install"],
    [["install", "--local-build", "."], "install"],
    [["install", "rollback", "--ref", "main"], "install"],
    [["self-update", "--report-only", "--live"], "self-update"],
    [["self-update", "--all", "--plugin", "shva"], "self-update"],
    [["self-update", "--plugin", "Not An Id"], "self-update"],
    [["self-update", "--trigger", "cron"], "self-update"],
    [["self-update", "schedule", "--hour", "25"], "self-update"],
    [["self-update", "schedule", "--print", "--write", "x.plist"], "self-update"],
    [["self-update", "notices", "--ack", "N-1", "--ack-all"], "self-update"],
    [["ledger"], "ledger"],
    [["ledger", "rewrite"], "ledger"],
    [["ledger", "ci"], "ledger"],
    [["ledger", "ci", "--sha", "a", "--run", "1"], "ledger"],
    [["ledger", "list", "--since", "the day before"], "ledger"],
    [["delta"], "delta"],
    [["delta", "merge"], "delta"],
    [["delta", "plan", "--plan", "x"], "delta"],
    [["report-env", "resolve"], "report-env"],
    [["report-env", "resolve", "not-a-fingerprint"], "report-env"],
    [["report-env", "something"], "report-env"],
    [["trigger-test", "--corpus", "c.jsonl", "--public"], "trigger-test"],
    [["trigger-test", "--gate-min-pass", "2"], "trigger-test"],
    [["trigger-test", "--max-cases", "1.5"], "trigger-test"],
    [["trigger-test", "--plugins", "=dir"], "trigger-test"],
    [["trigger-test", "--codex-auth", "token"], "trigger-test"],
    [["trigger-test", "validate-corpus", "--public", "--corpus", "c.jsonl"], "trigger-test"],
    [["trigger-test", "validate-corpus", "--plugins", "=dir"], "trigger-test"],
    [["check-copy", "--upstream", "maybe"], "check-copy"],
    [["check-copy", "--upstream=maybe"], "check-copy"],
    [["check-copy", "--kit-dir"], "check-copy"],
    [["manifest"], "manifest"],
    [["manifest", "--write=yes"], "manifest"],
    [["ci-plan", "--run", "fast"], "ci-plan"],
    [["ci-plan", "--base"], "ci-plan"],
    [["ci-plan", "--head", "a", "--head", "b"], "ci-plan"],
    [["ci-plan", "--__proto__", "x"], "ci-plan"],
    [["ci-plan", "--run", "release", "--json"], "ci-plan"],
    [["ci-plan", "--json", "--run", "required", "--base", "a", "--head", "b"], "ci-plan"],
    [["host-versions", "--npm=yes"], "host-versions"],
    [["host-versions", "extra"], "host-versions"],
    [["taste"], "taste"],
    [["taste", "forget"], "taste"],
    [["taste", "harvest", "--all", "--plugin", "shva"], "taste"],
    [["taste", "harvest", "--since", "last week"], "taste"],
    [["taste", "report", "--split", "test"], "taste"],
    [["taste", "import", "cases.jsonl"], "taste"],
    [["taste", "import", "--format", "labelled"], "taste"],
    [["taste", "import", "--from-backup", "--format", "routing"], "taste"],
    [["taste", "cycle"], "taste"],
    [["taste", "cycle", "--outcome", "maybe"], "taste"],
  ];
  const covered = new Set();
  for (const [argv, command] of cases) {
    const { loaded, modules } = trapModules();
    const result = await kit(argv, { env, modules });
    assert.equal(result.code, 2, `${JSON.stringify(argv)} -> ${result.code}: ${result.stderr}`);
    assert.deepEqual(loaded, [], `${JSON.stringify(argv)} loaded no module`);
    assert.match(result.stderr, /^kit: /, JSON.stringify(argv));
    assert.match(result.stderr, /Usage: node <kit>\/bin\/kit\.mjs|node <kit>\/bin\/kit\.mjs /, `${JSON.stringify(argv)} prints usage`);
    assert.equal(result.stdout, "");
    if (command) covered.add(command);
  }
  assert.deepEqual([...covered].sort(), [...COMMANDS].sort(), "every command has a usage-error case");
});

test("--help, per command and overall, prints usage and exits 0 with no module loaded", async () => {
  for (const argv of [["--help"], ["help"], ["help", "doctor"], ...COMMANDS.map((command) => [command, "--help"]), ["ledger", "list", "--help"]]) {
    const { loaded, modules } = trapModules();
    const result = await kit(argv, { modules });
    assert.equal(result.code, 0, JSON.stringify(argv));
    assert.deepEqual(loaded, []);
    assert.match(result.stdout, /node <kit>\/bin\/kit\.mjs/);
  }
  for (const command of COMMANDS) assert.match(usageText(command), new RegExp(`node <kit>/bin/kit\\.mjs ${command}`));
  assert.match(usageText(), /Exit codes: 0 ok, 1 failed, 2 usage, 3 installed and waiting for the Codex \/hooks review, 4 no host found\./);
});

test("CLI2 a missing module is a plain error and exit 1 for that command; other commands still work", async () => {
  const { env } = makeTempHome();
  const { file } = placeDraft("super-writer");
  const ledger = fakeModule({ readLedger: () => ({ lines: [{ at: "2026-12-11T00:00:00Z", kind: "review", check: "breaker", project: "p", findings: [{}] }], bad_lines: [] }) });
  const modules = { doctor: missingModule, install: missingModule, ledger: ledger.mod };

  const broken = await kit(["doctor", "--config", file], { env, modules });
  assert.equal(broken.code, 1);
  assert.match(broken.stderr, /^kit doctor: kit doctor cannot run yet: lib\/doctor\.mjs is not in this kit copy \(.*\)\. Other commands still work\.\n$/);
  assert.doesNotMatch(broken.stderr, /\n\s+at /, "no stack trace");
  assert.equal((await kit(["install", "--ref", "main", "--config", file], { env, modules })).code, 1);

  const kitDir = makeTempDir("kit-cli2-kit-");
  fs.writeFileSync(path.join(kitDir, "VERSION"), "1.0.0\n");
  fs.writeFileSync(path.join(kitDir, "a.mjs"), "a\n");
  writeManifest({ kitDir, config: { kit: { role: "upstream" } } });
  const copy = await kit(["check-copy", "--kit-dir", kitDir], { env, modules });
  assert.equal(copy.code, 0, copy.stderr);
  const list = await kit(["ledger", "list", "--config", file], { env, modules });
  assert.equal(list.code, 0, list.stderr);
  assert.match(list.stdout, /breaker {2}p {2}1 finding/);

  const incomplete = await kit(["ledger", "summary", "--config", file], { env, modules: { ledger: { readLedger: () => ({ lines: [] }) } } });
  assert.equal(incomplete.code, 1);
  assert.match(incomplete.stderr, /lib\/ledger\.mjs has no summarize\(\) yet\. Other commands still work\./);
});

test("doctor hands doctorCommand its own argv, the loaded config and machine, and the plugin's extra checks", async () => {
  const { env, home } = makeTempHome();
  const { file, root } = placeDraft("super-design");
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "kit-checks.mjs"), "export async function doctorChecks() { return { findings: [], details: { marker: 'extra' } }; }\n");
  const doctor = fakeModule({ doctorCommand: async () => 3 });
  const result = await kit(["doctor", "--config", file, "--starts", "--hosts", "codex", "--home", home, "--json"], { env, modules: { doctor: doctor.mod } });
  assert.equal(result.code, 3);
  const [argv, options] = doctor.last("doctorCommand");
  assert.deepEqual(argv, ["--starts", "--hosts", "codex", "--home", home, "--json"]);
  assert.equal(options.config.plugin.id, "super-design");
  assert.equal(options.config._pluginRoot, root);
  assert.deepEqual(options.machine.hosts, ["codex"]);
  assert.equal(options.machine.owner_display_name, "owner");
  assert.deepEqual((await options.extraChecks({})).details, { marker: "extra" });
  assert.equal(options.env, env);

  fs.rmSync(path.join(root, "src", "kit-checks.mjs"));
  const missing = await kit(["doctor", "--config", file], { env, modules: { doctor: doctor.mod } });
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /extra doctor checks \(src\/kit-checks\.mjs\) are missing/);
});

test("doctor falls back to runDoctor when doctorCommand is absent, and exits with exitCodeFor", async () => {
  const { env, home } = makeTempHome();
  const { file } = placeDraft("shva");
  const report = { summary: "shva doctor: 1 problem(s), so shva would not work fully. First: x", exit_code: 1 };
  const doctor = fakeModule({ runDoctor: async () => report, formatDoctorReport: (value) => value.summary, exitCodeFor: (value) => value.exit_code });
  const project = makeTempDir("kit-project-");
  const result = await kit(["doctor", "--config", file, "--live", "--no-self-update", "--offline", "--home", home, "--project", project], { env, modules: { doctor: doctor.mod } });
  assert.equal(result.code, 1);
  assert.equal(result.stdout, `${report.summary}\n`);
  const [args] = doctor.last("runDoctor");
  assert.equal(args.mode, "live");
  assert.equal(args.selfUpdate, false);
  assert.equal(args.offline, true);
  assert.equal(args.home, home);
  assert.equal(args.project, project);
  assert.equal(args.config.plugin.id, "shva");
  assert.equal(args.extraChecks, undefined);
});

test("install routes --ref, --check and --hosts; --local-build refuses the real home with exit 2 and never calls install", async () => {
  const { env, home } = makeTempHome();
  const { file } = placeDraft("super-writer");
  const install = fakeModule({ install: async () => ({ outcome: "pending-review", exit_code: 3 }), rollback: async () => ({ rolledBack: false, reason: "no earlier install record" }) });
  const modules = { install: install.mod };
  const pending = await kit(["install", "--config", file, "--ref", "main", "--check", "static", "--hosts", "claude", "--home", home], { env, modules });
  assert.equal(pending.code, 3);
  const [args] = install.last("install");
  assert.equal(args.ref, "main");
  assert.equal(args.check, "static");
  assert.equal(args.localBuild, null);
  assert.equal(args.home, home);
  assert.deepEqual(args.machine.hosts, ["claude"]);
  assert.equal(args.config.plugin.id, "super-writer");

  const throwaway = path.join(makeTempDir("kit-runner-"), "home");
  const local = await kit(["install", "--config", file, "--local-build", ".", "--home", throwaway, "--json"], { env, modules, cwd: path.dirname(file) });
  assert.equal(local.code, 3);
  assert.deepEqual(install.last("install")[0].localBuild, { dir: path.dirname(file) });
  assert.deepEqual(JSON.parse(local.stdout), { outcome: "pending-review", exit_code: 3 });

  const before = install.calls.length;
  const { HARNESS_KIT_TEST, ...plainEnv } = env;
  assert.equal(HARNESS_KIT_TEST, "1");
  const real = await kit(["install", "--config", file, "--local-build", ".", "--home", os.homedir()], { env: plainEnv, modules });
  assert.equal(real.code, 2, real.stderr);
  assert.match(real.stderr, /never the real home/);
  const guarded = await kit(["install", "--config", file, "--ref", "main", "--home", os.homedir()], { env, modules });
  assert.equal(guarded.code, 2, "HARNESS_KIT_TEST=1 refuses the real home for every install");
  assert.equal(install.calls.length, before, "install was never called");

  const rollback = await kit(["install", "rollback", "--config", file, "--home", home], { env, modules });
  assert.equal(rollback.code, 1);
  assert.match(rollback.stdout, /Nothing was rolled back: no earlier install record/);
});

test("self-update routes mode, trigger and force; --all reads the registry; schedule and notices delegate", async () => {
  const { env, home, dataHome } = makeTempHome();
  const current = placeDraft("shva");
  const other = placeDraft("super-writer");
  const registry = path.join(dataHome, "harness-kit", "registry.json");
  fs.mkdirSync(path.dirname(registry), { recursive: true });
  fs.writeFileSync(registry, JSON.stringify({ plugins: {
    shva: { config_file: current.file, kit_dir: "x", kit_version: "1.0.0", updated_at: "2026-12-11T00:00:00Z" },
    "super-writer": { config_file: other.file, kit_dir: "x", kit_version: "1.0.0", updated_at: "2026-12-11T00:00:00Z" },
  } }));
  const selfUpdate = fakeModule({
    registryPath: () => registry,
    selfUpdate: async ({ configs }) => ({ mode: "report-only", entries: configs.map((config) => ({ plugin: config.plugin.id, decision: "would-install", message: "newer" })), notices: [], exit_code: 0 }),
    scheduleCommand: async () => 0,
    readNotices: () => [{ id: "N-1", at: "2026-12-11T07:30:00Z", plugin: "shva", message: "switched today" }],
    acknowledgeNotices: () => undefined,
    appendNotice: ({ plugin, message }) => ({ id: "N-2", plugin, message }),
  });
  const modules = { "self-update": selfUpdate.mod };

  const one = await kit(["self-update", "--config", current.file, "--report-only", "--trigger", "doctor", "--force", "--home", home], { env, modules });
  assert.equal(one.code, 0, one.stderr);
  let [args] = selfUpdate.last("selfUpdate");
  assert.deepEqual(args.configs.map((config) => config.plugin.id), ["shva"]);
  assert.equal(args.machine.self_update.mode, "report-only");
  assert.equal(args.trigger, "doctor");
  assert.equal(args.force, true);
  assert.equal(args.home, home);
  assert.match(one.stdout, /shva: would-install\. newer/);

  const all = await kit(["self-update", "--config", current.file, "--all", "--live"], { env, modules });
  assert.equal(all.code, 0, all.stderr);
  [args] = selfUpdate.last("selfUpdate");
  assert.deepEqual(args.configs.map((config) => config.plugin.id), ["shva", "super-writer"]);
  assert.equal(args.machine.self_update.mode, "live");
  assert.equal(args.trigger, "manual");
  assert.equal(selfUpdate.last("appendNotice"), undefined, "every registered config loaded, so no notice");

  const launcher = await kit(["self-update", "--all", "--trigger", "schedule"], { env, modules, cwd: makeTempDir("kit-launch-") });
  assert.equal(launcher.code, 0, `no config next to the kit is fine for --all: ${launcher.stderr}`);
  const onlyOne = await kit(["self-update", "--plugin", "super-writer"], { env, modules });
  assert.equal(onlyOne.code, 0, onlyOne.stderr);
  assert.deepEqual(selfUpdate.last("selfUpdate")[0].configs.map((config) => config.plugin.id), ["super-writer"]);
  assert.equal((await kit(["self-update", "--plugin", "unknown-plugin"], { env, modules })).code, 1);

  assert.equal((await kit(["self-update", "schedule", "--hour", "6", "--minute", "5"], { env, modules })).code, 0);
  const [schedule] = selfUpdate.last("scheduleCommand");
  assert.equal(schedule.print, true);
  assert.equal(schedule.write, undefined);
  assert.equal(schedule.hour, 6);
  assert.equal(schedule.minute, 5);
  const notices = await kit(["self-update", "notices"], { env, modules });
  assert.match(notices.stdout, /N-1 {2}2026-12-11T07:30:00Z {2}shva: switched today/);
  assert.equal((await kit(["self-update", "notices", "--ack-all"], { env, modules })).code, 0);
  assert.deepEqual(selfUpdate.last("acknowledgeNotices")[0], { env, all: true });
  await kit(["self-update", "notices", "--ack", "N-1"], { env, modules });
  assert.deepEqual(selfUpdate.last("acknowledgeNotices")[0], { env, ids: ["N-1"] });
});

test("self-update --all: a registered plugin whose config cannot be loaded gets an owner notice and exit 1, never a silent skip", async () => {
  const { env, home, dataHome } = makeTempHome();
  const current = placeDraft("shva");
  const goneFile = path.join(makeTempDir("kit-gone-"), "kit.config.json");
  const registry = path.join(dataHome, "harness-kit", "registry.json");
  fs.mkdirSync(path.dirname(registry), { recursive: true });
  fs.writeFileSync(registry, JSON.stringify({ plugins: {
    shva: { config_file: current.file, kit_dir: "x", kit_version: "1.0.0", updated_at: "2026-12-11T00:00:00Z" },
    gone: { config_file: goneFile, kit_dir: "x", kit_version: "1.0.0", updated_at: "2026-12-11T00:00:00Z" },
  } }));
  let exitCode = 0;
  const answers = {
    registryPath: () => registry,
    selfUpdate: async ({ configs }) => ({ mode: "live", entries: configs.map((config) => ({ plugin: config.plugin.id, decision: "keep", message: "up to date" })), notices: [], exit_code: exitCode }),
    appendNotice: ({ plugin, message }) => ({ id: "N-9", plugin, message }),
  };
  const selfUpdate = fakeModule(answers);
  const modules = { "self-update": selfUpdate.mod };

  const all = await kit(["self-update", "--config", current.file, "--all", "--trigger", "schedule", "--home", home], { env, modules });
  assert.equal(all.code, 1, all.stdout + all.stderr);
  assert.deepEqual(selfUpdate.last("selfUpdate")[0].configs.map((config) => config.plugin.id), ["shva"], "the loadable plugin is still checked");
  const [notice] = selfUpdate.last("appendNotice");
  assert.equal(notice.plugin, "gone");
  assert.equal(notice.env, env);
  assert.match(notice.message, /^gone: self-update checked nothing, because its registered config cannot be loaded \(No kit config at /);
  assert.ok(notice.message.includes(goneFile));
  assert.match(all.stdout, /shva: keep\. up to date\n {2}gone: self-update checked nothing/);

  const json = await kit(["self-update", "--config", current.file, "--all", "--json", "--home", home], { env, modules });
  assert.equal(json.code, 1);
  const parsed = JSON.parse(json.stdout);
  assert.equal(parsed.exit_code, 1);
  assert.deepEqual(parsed.skipped.map((entry) => [entry.plugin, entry.config_file]), [["gone", goneFile]]);
  assert.equal(parsed.notices.length, 1);

  exitCode = 3;
  assert.equal((await kit(["self-update", "--config", current.file, "--all", "--home", home], { env, modules })).code, 1, "a skipped plugin outranks pending review");

  const runs = selfUpdate.calls.filter((call) => call.name === "selfUpdate").length;
  const onlyGone = await kit(["self-update", "--plugin", "gone"], { env, modules });
  assert.equal(onlyGone.code, 1);
  assert.match(onlyGone.stdout, /gone: self-update checked nothing/);
  assert.doesNotMatch(onlyGone.stderr, /No registered plugin/);
  assert.equal(selfUpdate.calls.filter((call) => call.name === "selfUpdate").length, runs, "nothing to check, so selfUpdate is not called");

  // A self-update module without appendNotice, or one whose write fails, still shows the line and exits 1.
  const { appendNotice, ...withoutNotice } = answers;
  assert.equal(typeof appendNotice, "function");
  const older = await kit(["self-update", "--config", current.file, "--all", "--home", home], { env, modules: { "self-update": fakeModule(withoutNotice).mod } });
  assert.equal(older.code, 1);
  assert.match(older.stdout, /gone: self-update checked nothing/);
  const failing = fakeModule({ ...withoutNotice, appendNotice: () => { throw new Error("EACCES: notices.jsonl"); } });
  const failed = await kit(["self-update", "--config", current.file, "--all", "--home", home], { env, modules: { "self-update": failing.mod } });
  assert.equal(failed.code, 1);
  assert.match(failed.stdout, /gone: self-update checked nothing/);
  assert.match(failed.stderr, /The notice for gone could not be recorded: EACCES/);
});

test("ledger: append reads --input or stdin, bad JSON is usage (2), a schema failure is 1; list filters; ci builds the line", async () => {
  const { env } = makeTempHome();
  const { file, raw } = placeDraft("super-outer");
  const ledger = fakeModule({
    appendLine: ({ line }) => {
      if (line.findings?.[0]?.severity === "critical") throw new SchemaError("ledger-line", ["$.findings[0].severity: must be one of ..."]);
      return { ...line, id: "L-test-00000001" };
    },
    readLedger: () => ({ lines: [], bad_lines: [3] }),
    ciLine: async ({ sha }) => ({ kind: "ci", head: sha, ci_minutes: 7.5 }),
  });
  const modules = { ledger: ledger.mod };
  const input = path.join(makeTempDir("kit-ledger-"), "line.json");
  fs.writeFileSync(input, JSON.stringify({ check: "breaker", findings: [] }));
  const appended = await kit(["ledger", "append", "--config", file, "--input", input], { env, modules });
  assert.equal(appended.code, 0, appended.stderr);
  assert.equal(appended.stdout, "Ledger line L-test-00000001 written.\n");
  assert.equal(ledger.last("appendLine")[0].name, raw.ledger.name);
  assert.equal(ledger.last("appendLine")[0].env, env);
  assert.equal((await kit(["ledger", "append", "--config", file], { env, modules, stdin: JSON.stringify({ check: "x" }) })).code, 0);
  assert.equal((await kit(["ledger", "append", "--config", file], { env, modules, stdin: "{ nope" })).code, 2);
  assert.equal((await kit(["ledger", "append", "--config", file], { env, modules, stdin: "" })).code, 2);
  const invalid = await kit(["ledger", "append", "--config", file], { env, modules, stdin: JSON.stringify({ findings: [{ severity: "critical" }] }) });
  assert.equal(invalid.code, 1);
  assert.match(invalid.stderr, /does not match its schema[\s\S]*severity/);

  const listed = await kit(["ledger", "list", "--config", file, "--project", "p", "--kind", "ci", "--since", "2026-12-01"], { env, modules });
  assert.equal(listed.code, 0);
  assert.deepEqual(ledger.last("readLedger")[0].filter, { project: "p", kind: "ci", since: "2026-12-01" });
  assert.match(listed.stderr, /1 ledger line could not be read \(line 3\)/);

  const github = { get: async () => { throw new Error("no network in tests"); } };
  const ci = await kit(["ledger", "ci", "--config", file, "--sha", "abc1234"], { env, modules, probes: { github } });
  assert.equal(ci.code, 0, ci.stderr);
  const [ciArgs] = ledger.last("ciLine");
  assert.equal(ciArgs.github, github);
  assert.equal(ciArgs.sha, "abc1234");
  assert.equal(ciArgs.config.plugin.id, "super-outer");
  assert.match(ci.stdout, /CI line L-test-00000001 written: 7\.5 CI minutes\./);
});

test("delta: plan output carries its input; merge reads it back, strips the reviewer's run, and --append writes the ledger line", async () => {
  const { env } = makeTempHome();
  const { file } = placeDraft("super-writer");
  const deltaInput = { schema: "harness-kit/delta-input@1", project: "p", check: "breaker" };
  const delta = fakeModule({
    planDelta: () => ({ mode: "delta", full_reason: null, touched_surfaces: [{ id: "review" }], recheck: ["F-0000000001"], carried: [] }),
    mergeDelta: ({ reviewer }) => ({ earlier: reviewer.earlier, new_findings: [] }),
    toLedgerLine: ({ run }) => ({ kind: "review", runner: run.runner, plugin: run.plugin }),
  });
  const ledger = fakeModule({ appendLine: ({ line }) => ({ ...line, id: "L-delta-00000001" }) });
  const modules = { delta: delta.mod, ledger: ledger.mod };
  const planned = await kit(["delta", "plan", "--json"], { env, modules, stdin: JSON.stringify(deltaInput) });
  assert.equal(planned.code, 0, planned.stderr);
  const plan = JSON.parse(planned.stdout);
  assert.deepEqual(plan.input, deltaInput);
  assert.equal(plan.mode, "delta");
  const planFile = path.join(makeTempDir("kit-delta-"), "plan.json");
  fs.writeFileSync(planFile, planned.stdout);
  const plain = await kit(["delta", "plan"], { env, modules, stdin: JSON.stringify(deltaInput) });
  assert.match(plain.stdout, /Delta plan: delta\.\nTouched surfaces: review\.\nRe-check: F-0000000001\. Carried: none\./);

  const answer = { earlier: [{ id: "F-0000000001", status: "fixed", evidence: "re-ran" }], new_findings: [], run: { runner: "codex", minutes: 4 } };
  const merged = await kit(["delta", "merge", "--plan", planFile, "--append", "--config", file], { env, modules, stdin: JSON.stringify(answer) });
  assert.equal(merged.code, 0, merged.stderr);
  const [mergeArgs] = delta.last("mergeDelta");
  assert.deepEqual(mergeArgs.input, deltaInput);
  assert.equal(mergeArgs.plan.input, undefined);
  assert.equal(mergeArgs.plan.mode, "delta");
  assert.deepEqual(Object.keys(mergeArgs.reviewer), ["earlier", "new_findings"]);
  assert.deepEqual(delta.last("toLedgerLine")[0].run, { plugin: "super-writer", runner: "codex", minutes: 4 });
  assert.equal(ledger.last("appendLine")[0].name, "super-writer");
  assert.match(merged.stdout, /ledger line L-delta-00000001 written/);

  const withoutInput = path.join(path.dirname(planFile), "bare.json");
  fs.writeFileSync(withoutInput, JSON.stringify({ mode: "delta" }));
  assert.equal((await kit(["delta", "merge", "--plan", withoutInput], { env, modules, stdin: JSON.stringify(answer) })).code, 2);
  assert.equal((await kit(["delta", "merge", "--plan", planFile], { env, modules, stdin: "[1,2]" })).code, 2);
});

test("report-env records from stdin, lists open or all, and resolve exits 1 for an unknown fingerprint", async () => {
  const { env } = makeTempHome();
  const { file } = placeDraft("super-design");
  const reports = fakeModule({
    recordEnvReport: ({ report }) => ({ ...report, fingerprint: "E-0123456789abcdef" }),
    listEnvReports: () => [{ fingerprint: "E-0123456789abcdef", kind: "binary-missing", subject: "agent-browser", detail: "not on PATH" }],
    resolveEnvReport: ({ fingerprint }) => fingerprint === "E-0123456789abcdef",
  });
  const modules = { "report-env": reports.mod };
  const recorded = await kit(["report-env", "--config", file], { env, modules, stdin: JSON.stringify({ kind: "binary-missing", subject: "agent-browser" }) });
  assert.equal(recorded.code, 0, recorded.stderr);
  assert.equal(reports.last("recordEnvReport")[0].plugin, "super-design");
  assert.match(recorded.stdout, /Environment report E-0123456789abcdef recorded\./);
  await kit(["report-env", "list", "--all", "--config", file], { env, modules });
  assert.equal(reports.last("listEnvReports")[0].open, false);
  await kit(["report-env", "list", "--config", file], { env, modules });
  assert.equal(reports.last("listEnvReports")[0].open, true);
  assert.equal((await kit(["report-env", "resolve", "E-0123456789abcdef", "--note", "installed", "--config", file], { env, modules })).code, 0);
  assert.equal(reports.last("resolveEnvReport")[0].note, "installed");
  assert.equal((await kit(["report-env", "resolve", "E-ffffffffffffffff", "--config", file], { env, modules })).code, 1);
});

test("trigger-test: --public reads the repo's public corpus; hosts, plugins, budget, gate and Codex auth reach runTriggerTest; its exit code is kept", async () => {
  const { env } = makeTempHome();
  const { file, root, repo } = placeDraft("shva");
  const trigger = fakeModule({
    DEFAULT_GATE: Object.freeze({ min_pass_rate: 0.9, max_takeovers: 0, max_error_rate: 0.05, min_errors_allowed: 2 }),
    loadCorpus: ({ file: corpus }) => ({ cases: [{ id: "c1" }], problems: corpus.endsWith("bad.jsonl") ? ["line 2: duplicate id"] : [], counts: {} }),
    corpusPath: () => "/private-corpus-should-not-be-used.jsonl",
    runTriggerTest: async () => ({ summary: { gate_met: false, gate_problems: ["Codex: not run (Codex was not found)."] }, results: [], exit_code: 4 }),
  });
  const modules = { trigger: trigger.mod };
  const result = await kit([
    "trigger-test", "--config", file, "--public", "--hosts", "codex", "--plugins", "self", "--budget-usd", "3", "--gate-min-pass", "0.95",
    "--codex-auth", "none", "--max-cases", "5", "--concurrency", "2", "--with-owner-instructions",
  ], { env, modules });
  assert.equal(result.code, 4);
  assert.equal(trigger.last("loadCorpus")[0].file, path.join(repo, "evals", "trigger", "public-corpus.jsonl"));
  const [args] = trigger.last("runTriggerTest");
  assert.deepEqual(args.hosts, ["codex"]);
  assert.deepEqual(args.plugins, [{ id: "shva", dir: root }]);
  assert.deepEqual(args.budget, { budget_usd: 3, per_case_usd: 0.25, codex_max_cases: 150, max_cases: 5 });
  assert.deepEqual(args.gate, { min_pass_rate: 0.95, max_takeovers: 0, max_error_rate: 0.05, min_errors_allowed: 2 });
  assert.equal(args.machine.trigger.codex_auth, "none");
  assert.equal(args.concurrency, 2);
  assert.equal(args.ownerInstructions, true);
  assert.equal(args.onlyLoaded, true);
  assert.equal(Object.hasOwn(args, "withOwnerInstructions"), false);
  assert.match(result.stdout, /a report only/);

  const pairs = await kit(["trigger-test", "--config", file, "--plugins", "shva=./a,super-design=/abs/b", "--corpus", "c.jsonl"], { env, modules, cwd: repo });
  assert.equal(pairs.code, 4);
  assert.deepEqual(trigger.last("runTriggerTest")[0].plugins, [{ id: "shva", dir: path.join(repo, "a") }, { id: "super-design", dir: "/abs/b" }]);
  assert.equal(trigger.last("loadCorpus")[0].file, path.join(repo, "c.jsonl"));
  assert.equal(trigger.last("runTriggerTest")[0].onlyLoaded, false);
  assert.equal(trigger.last("runTriggerTest")[0].ownerInstructions, false);
  assert.match(pairs.stdout, /Trigger test: gate not met\.\n {2}Codex: not run \(Codex was not found\)\./);

  assert.equal((await kit(["trigger-test", "validate-corpus", "--config", file, "--corpus", "good.jsonl"], { env, modules, cwd: repo })).code, 0);
  const bad = await kit(["trigger-test", "validate-corpus", "--config", file, "--corpus", "bad.jsonl"], { env, modules, cwd: repo });
  assert.equal(bad.code, 1);
  assert.match(bad.stdout, /1 problem\.\n {2}line 2: duplicate id/);
});

test("trigger-test --home: the trials are made under that folder; the real home is refused before anything runs", async () => {
  const { env } = makeTempHome();
  const { file, repo } = placeDraft("shva");
  const trigger = fakeModule({
    DEFAULT_GATE: Object.freeze({ min_pass_rate: 0.9, max_takeovers: 0, max_error_rate: 0.05, min_errors_allowed: 2 }),
    loadCorpus: () => ({ cases: [{ id: "c1" }], problems: [], counts: {} }),
    corpusPath: () => "/private-corpus-should-not-be-used.jsonl",
    runTriggerTest: async () => ({ summary: { gate_met: true, gate_problems: [] }, results: [], exit_code: 0 }),
  });
  const modules = { trigger: trigger.mod };
  const trials = makeTempDir("kit-cli-trials-");
  const placed = await kit(["trigger-test", "--config", file, "--corpus", "c.jsonl", "--home", trials], { env, modules, cwd: repo });
  assert.equal(placed.code, 0, placed.stderr);
  assert.equal(trigger.last("runTriggerTest")[0].trialDir, trials);
  const relative = await kit(["trigger-test", "--config", file, "--corpus", "c.jsonl", "--home", "trials-here"], { env, modules, cwd: repo });
  assert.equal(relative.code, 0, relative.stderr);
  assert.equal(trigger.last("runTriggerTest")[0].trialDir, path.join(repo, "trials-here"));
  const without = await kit(["trigger-test", "--config", file, "--corpus", "c.jsonl"], { env, modules, cwd: repo });
  assert.equal(without.code, 0);
  assert.equal(trigger.last("runTriggerTest")[0].trialDir, undefined);

  const runs = trigger.calls.filter((call) => call.name === "runTriggerTest").length;
  const real = await kit(["trigger-test", "--config", file, "--corpus", "c.jsonl", "--home", os.userInfo().homedir], { env, modules, cwd: repo });
  assert.equal(real.code, 2);
  assert.match(real.stderr, /never the real home/);
  assert.equal(trigger.calls.filter((call) => call.name === "runTriggerTest").length, runs, "nothing ran");
});

test("ci-plan: --print shows the plan without running anything; --run hands the lane to runLane with the repo root", async () => {
  const { env } = makeTempHome();
  const { file, repo } = placeDraft("shva");
  const calls = [];
  const run = (command, args) => { calls.push([command, ...args]); return command === "git" ? { status: 128, stdout: "" } : { status: 0 }; };
  const printed = await kit(["ci-plan", "--config", file, "--base", "", "--head", "HEAD", "--print", "--json"], { env, probes: { run } });
  assert.equal(printed.code, 0, printed.stderr);
  const plan = JSON.parse(printed.stdout);
  assert.equal(plan.selection.all, true);
  assert.equal(plan.selection.reason, "no-diff");
  assert.ok(calls.every(([command]) => command === "git"), "printing runs no test");

  const lane = fakeModule({ runLane: async () => 1 });
  const ran = await kit(["ci-plan", "--config", file, "--base", "abc", "--head", "def", "--run", "required"], { env, modules: { "ci-plan": lane.mod }, probes: { run } });
  assert.equal(ran.code, 1);
  const [args] = lane.last("runLane");
  assert.equal(args.lane, "required");
  assert.equal(args.root, repo);
  assert.equal(args.base, "abc");
  assert.equal(args.head, "def");
  assert.equal(args.run, run);
  const release = await kit(["ci-plan", "--config", file, "--run", "release", "--print"], { env, modules: { "ci-plan": lane.mod } });
  assert.equal(release.stdout, "Release lane runs: node --test tests/*.test.mjs shva/harness-kit/tests/*.test.mjs\n");
  const releaseJson = await kit(["ci-plan", "--config", file, "--run", "release", "--print", "--json"], { env, modules: { "ci-plan": lane.mod } });
  assert.deepEqual(JSON.parse(releaseJson.stdout), { lane: "release", command: "node --test tests/*.test.mjs shva/harness-kit/tests/*.test.mjs" }, "--print --json is one JSON object");
  const calls0 = lane.calls.length;
  const refused = await kit(["ci-plan", "--config", file, "--run", "release", "--json"], { env, modules: { "ci-plan": lane.mod } });
  assert.equal(refused.code, 2);
  assert.match(refused.stderr, /--json cannot be used with --run/);
  assert.equal(refused.stdout, "", "nothing but JSON could ever reach stdout under --json, so nothing does");
  assert.equal(lane.calls.length, calls0, "no lane ran");
});

test("templates/ci.yml: every kit call parses with the CLI, and the job names match the configs' required jobs and lanes", () => {
  const text = fs.readFileSync(path.join(KIT, "templates", "ci.yml"), "utf8");
  const calls = [...text.matchAll(/node "\$KIT" ([^\n#>)]+)/g)].map((match) => match[1].trim());
  assert.ok(calls.length >= 8, `found ${calls.length} kit calls`);
  const commandsUsed = new Set();
  for (const call of calls) {
    const argv = splitCommand(call
      .replaceAll("\"$KIT_CONFIG\"", "kit.config.json")
      .replaceAll("\"$BASE_SHA\"", "\"\"")
      .replaceAll("\"$HEAD_SHA\"", "0123abc")
      .replaceAll("\"$RUNNER_TEMP/home\"", "/tmp/runner/home"));
    const parsed = parseArgs(argv);
    assert.equal(parsed.help, false, call);
    commandsUsed.add(parsed.command);
  }
  assert.deepEqual([...commandsUsed].sort(), ["check-copy", "ci-plan", "host-versions", "install", "trigger-test"]);
  // C-3: the host CLIs come from ci/host-versions.json at run time, the one place a repo pins them; the template holds no copy.
  assert.doesNotMatch(text, /<pinned>|claude-code@\d|codex@\d/, "no host version is written into the template");
  const hostInstalls = text.split("\n").map((line, index, lines) => ({ line, before: lines[index - 1] ?? "" }))
    .filter(({ line }) => /npm install --global/.test(line) && !/@latest/.test(line));
  assert.ok(hostInstalls.length >= 2, hostInstalls.map(({ line }) => line).join("\n"));
  for (const { line, before } of hostInstalls) {
    // The pins are assigned first, so a missing or loose pin file fails the step (bash -e) and npm never runs with no package named.
    assert.match(before.trim(), /^pins="\$\(node "\$KIT" host-versions --config "\$KIT_CONFIG" --npm\)"$/, before);
    assert.equal(line.trim(), "npm install --global $pins");
  }
  assert.match(text, /--upstream required/);
  assert.match(text, /--base "\$BASE_SHA" --head "\$HEAD_SHA" --run required/);

  const names = new Set();
  for (const [, name] of text.matchAll(/^ {4}name: (.+)$/gm)) {
    const matrix = /^(.*)\$\{\{ matrix\.os \}\}(.*)$/.exec(name);
    if (matrix) for (const os of ["macos-latest", "ubuntu-latest"]) names.add(`${matrix[1]}${os}${matrix[2]}`);
    else names.add(name);
  }
  for (const draft of ["shva", "super-design", "super-writer"]) {
    const raw = JSON.parse(fs.readFileSync(path.join(FIXTURES, `${draft}.kit.config.json`), "utf8"));
    for (const job of [...raw.ci.required_jobs, ...raw.ci.lanes.required.jobs, ...raw.ci.lanes.release.jobs]) {
      assert.ok(names.has(job), `${draft}: job ${job} is in the template (${[...names].join(", ")})`);
    }
    assert.ok(text.includes(`cron: "${raw.ci.lanes.nightly.cron}"`), `${draft}: nightly cron matches`);
  }
  assert.doesNotMatch(text, /uses: [^\s]+@v\d/, "actions are pinned by commit");
});

test("the real entry point: node bin/kit.mjs runs, loads modules from lib/, and exits with the command's code", () => {
  const { env } = makeTempHome();
  const kitDir = makeTempDir("kit-bin-");
  fs.writeFileSync(path.join(kitDir, "VERSION"), "1.0.0\n");
  fs.mkdirSync(path.join(kitDir, "lib"));
  fs.writeFileSync(path.join(kitDir, "lib", "a.mjs"), "export const a = 1;\n");
  writeManifest({ kitDir, config: { kit: { role: "upstream" } } });
  const run = (...argv) => spawnSync(process.execPath, [BIN, ...argv], { env, encoding: "utf8", input: "" });
  const ok = run("check-copy", "--kit-dir", kitDir);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /identical to its manifest/);
  fs.appendFileSync(path.join(kitDir, "lib", "a.mjs"), " ");
  const planted = run("check-copy", "--kit-dir", kitDir, "--json");
  assert.equal(planted.status, 1);
  assert.deepEqual(JSON.parse(planted.stdout).local.problems.map((problem) => `${problem.code} ${problem.path}`), ["changed lib/a.mjs"]);
  assert.equal(run("no-such-command").status, 2);
  assert.equal(run("--help").status, 0);
  const missingConfig = run("ci-plan", "--config", path.join(kitDir, "absent.json"));
  assert.equal(missingConfig.status, 2);
  assert.match(missingConfig.stderr, /^kit ci-plan: No kit config at /);
});
