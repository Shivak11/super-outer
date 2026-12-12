/**
 * Integration (DESIGN.md §14.4 step 6): the five builders' modules working
 * together, with the real hosts, doctor, install, self-update, ledger,
 * report-env, check-copy and CLI code. Only the outside world is fake: the
 * GitHub world and cache clone (B2's fakes), the host CLIs (fake-host-cli,
 * which edits the host files of a throwaway home in the §3.4.1 formats) and
 * the probes that would start a real host. Temp homes only; no network.
 *
 *   I-A  install through the fake host CLI, then the real doctor reads it (exit 0),
 *        in the environment's own home and in another home (its own receipt)
 *   I-B  D1–D4 planted after a real kit install: the doctor fails with the named code
 *   I-C  self-update S1–S3 end to end through bin/kit.mjs
 *   I-D  kit manifest --write, then check-copy (0); one byte planted (1)
 *   I-E  a blocked trigger arm reaches the real ledger and report-env
 *   I-G  the real doctor and the real compareInstalled against the fake GitHub: equal, behind, ahead
 */
process.env.HARNESS_KIT_TEST = "1";

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { main } from "../bin/kit.mjs";
import { runDoctor } from "../lib/doctor.mjs";
import { compareInstalled, gitCacheDir } from "../lib/git-compare.mjs";
import { install, readReceipt } from "../lib/install.mjs";
import { readLedger } from "../lib/ledger.mjs";
import { listEnvReports } from "../lib/report-env.mjs";
import { runTriggerTest } from "../lib/trigger.mjs";
import { pluginDataDir, readJsonl } from "../lib/util.mjs";
import { createFakeWorld } from "./helpers/fake-github.mjs";
import { createFakeGit } from "./helpers/fake-git.mjs";
import { createFakeHostCli, createFakeLedger, writeFiles } from "./helpers/fake-host-cli.mjs";
import { cleanup, diffTrees, makeTempDir, makeTempHome, snapshotTree } from "./helpers/tmp.mjs";
import { exampleConfig, repoFiles, standardWorld } from "./fixtures/install/rig.mjs";

after(cleanup);

const KIT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const FAKE_BIN = Object.freeze({ claude: "/fake/bin/claude", codex: "/fake/bin/codex" });
const trap = (name) => () => { throw new Error(`the ${name} probe was called, but this test did not expect it`); };

const sink = () => {
  let text = "";
  return { write: (chunk) => { text += chunk; return true; }, get text() { return text; } };
};

/** bin/kit.mjs in-process, with captured output. */
async function kit(argv, { env, probes, cwd } = {}) {
  const stdout = sink();
  const stderr = sink();
  const code = await main(argv, { env, probes, stdout, stderr, cwd });
  return { code, stdout: stdout.text, stderr: stderr.text };
}

/**
 * The doctor's probes: the real doctor and the real hosts module, with every
 * probe that would start a host or reach GitHub replaced. The start probe
 * proves only what it can see on disk: every expected root exists and holds
 * every required skill.
 */
function doctorProbes(home) {
  return {
    findExecutable: (name) => FAKE_BIN[name] ?? null,
    hostVersion: () => "9.9.9",
    codexInventory: async () => ({ ran: true, hooks: [] }),
    nativeStart: async ({ expectedRoots = [], requiredSkills = [] }) => {
      const missing = expectedRoots.filter((root) => !requiredSkills.every((skill) => fs.existsSync(path.join(root, "skills", String(skill).split(":").pop(), "SKILL.md"))));
      return { attempted: true, passed: expectedRoots.length > 0 && missing.length === 0, reason: missing.length ? `missing in ${missing.join(", ")}` : null, evidence: {} };
    },
    livePrompt: trap("livePrompt"),
    compareWithGitHub: trap("compareWithGitHub"),
    selfUpdate: trap("selfUpdate"),
    binaryVersion: () => null,
    readNotices: () => [],
    envReports: () => [],
    managedSettingsDirectory: () => path.join(home, "no-managed-settings"),
    registerPlugin: () => true,
  };
}

/** The example plugin's config, placed as kit.config.json in a temp repo so the CLI loads it as a plugin would. */
function placeConfig(config) {
  const repo = makeTempDir("kit-integration-repo-");
  const file = path.join(repo, "kit.config.json");
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  return file;
}

/** A world, a throwaway home, the fakes and an install() wired to the real hosts and doctor modules. */
function setup({ world: givenWorld, config: givenConfig } = {}) {
  const config = givenConfig ?? exampleConfig();
  const built = givenWorld ? { world: givenWorld } : standardWorld(config);
  const tmp = makeTempHome();
  const cli = createFakeHostCli();
  const git = createFakeGit(built.world);
  const installProbes = (home) => ({
    github: built.world.github(), git, hostCli: cli.run, findExecutable: (name) => FAKE_BIN[name] ?? null, lockWaitMs: 100,
    doctor: (options) => runDoctor({ ...options, probes: doctorProbes(home) }),
  });
  const installAt = (ref, { home = tmp.home } = {}) => install({ config, machine: {}, ref, home, env: tmp.env, probes: installProbes(home) });
  const doctorCli = (home, extra = []) => kit(["doctor", "--config", placeConfig(config), "--home", home, "--no-self-update", "--offline", "--json", ...extra], { env: tmp.env, probes: { doctor: doctorProbes(home) } });
  return { config, tmp, cli, git, installProbes, installAt, doctorCli, ...built };
}

const hostOf = (report, host) => report.hosts.find((entry) => entry.host === host);
const codesOf = (report, host) => hostOf(report, host).findings.map((finding) => finding.code);
const loadedRoot = (report, host) => {
  const roots = hostOf(report, host).plugin?.roots ?? [];
  return (roots.find((root) => root.role === "loaded") ?? roots[0])?.path;
};
const parse = (result) => {
  try { return JSON.parse(result.stdout); } catch { throw new Error(`not JSON (exit ${result.code}): ${result.stdout.slice(0, 400)} ${result.stderr.slice(0, 400)}`); }
};

test("I-A: an install through the fake host CLIs is read back by the real doctor: exit 0, the receipt's digest matches in both hosts", async () => {
  const s = setup();
  const installed = await s.installAt(s.v2);
  assert.equal(installed.outcome, "installed", installed.reason);
  assert.equal(installed.exit_code, 0);
  assert.equal(installed.report.outcome, "ok", "the real doctor ran as the check after install");
  assert.equal(readReceipt({ config: s.config, env: s.tmp.env }).commit, s.v2);

  const result = await s.doctorCli(s.tmp.home);
  const report = parse(result);
  assert.equal(result.code, 0, report.summary);
  assert.equal(report.outcome, "ok");
  assert.match(report.summary, /no fault found/);
  for (const host of ["claude", "codex"]) {
    const entry = hostOf(report, host);
    assert.equal(entry.present, true, host);
    assert.deepEqual(entry.findings.filter((finding) => finding.severity === "fault"), [], host);
    assert.equal(entry.plugin?.digest?.checked, true, `${host}: the doctor compared the loaded copy with the kit receipt`);
    assert.equal(entry.plugin?.digest?.matches, true, host);
  }
});

test("I-F: kit install --home <fresh throwaway> resolves every path against that home: nothing lands under the caller's HOME, and the host profiles are made first", async () => {
  const s = setup();
  // The caller's home stands in for the owner's real home; its data and config folders follow HOME, as on the owner's machine.
  const caller = makeTempHome({ prefix: "harness-kit-caller-" });
  const env = { ...caller.env };
  delete env.HARNESS_KIT_DATA_HOME;
  delete env.HARNESS_KIT_CONFIG_HOME;
  // A fresh throwaway home with no .claude or .codex yet, as on a new CI runner.
  const trial = makeTempHome({ prefix: "harness-kit-fresh-", profiles: false });
  const repo = makeTempDir("kit-integration-build-");
  writeFiles(repo, repoFiles({ version: "3.0.0" }));
  const callerBefore = snapshotTree(caller.home);
  const result = await kit(
    ["install", "--config", placeConfig(s.config), "--local-build", repo, "--home", trial.home, "--json"],
    { env, probes: { install: s.installProbes(trial.home) } },
  );
  assert.deepEqual(diffTrees(callerBefore, snapshotTree(caller.home)), [], "nothing was written under the caller's HOME");
  const out = parse(result);
  assert.equal(result.code, 0, `${out.reason ?? ""} ${result.stderr}`);
  assert.equal(out.outcome, "installed");
  assert.ok(out.stage_dir.startsWith(trial.home + path.sep), `the stage folder ${out.stage_dir} is inside the throwaway home`);
  for (const profile of [".claude", ".codex"]) assert.ok(fs.statSync(path.join(trial.home, profile)).isDirectory(), `${profile} was made in the throwaway home`);
  for (const call of s.cli.calls) assert.ok(call.profile.startsWith(trial.home + path.sep), `${call.host} ran in ${call.profile}`);
});

test("I-F: kit install --ref <commit> --home <throwaway> keeps the stage, receipt, cache clone and CI ledger line in that home", async () => {
  const s = setup();
  const caller = makeTempHome({ prefix: "harness-kit-caller-" });
  const env = { ...caller.env };
  delete env.HARNESS_KIT_DATA_HOME;
  delete env.HARNESS_KIT_CONFIG_HOME;
  const trial = makeTempHome({ prefix: "harness-kit-fresh-", profiles: false });
  const ledger = createFakeLedger();
  const callerBefore = snapshotTree(caller.home);
  const result = await kit(
    ["install", "--config", placeConfig(s.config), "--ref", s.v2, "--home", trial.home, "--json"],
    { env, probes: { install: { ...s.installProbes(trial.home), ledger } } },
  );
  assert.deepEqual(diffTrees(callerBefore, snapshotTree(caller.home)), [], "nothing was written under the caller's HOME");
  const out = parse(result);
  assert.equal(result.code, 0, `${out.reason ?? ""} ${result.stderr}`);
  assert.ok(out.stage_dir.startsWith(trial.home + path.sep), out.stage_dir);
  assert.ok(out.receipt_file.startsWith(trial.home + path.sep), out.receipt_file);
  assert.equal(ledger.lines.length, 1, "one CI ledger line");
  const ledgerDir = pluginDataDir(s.config.ledger.name, ledger.envs[0]);
  assert.ok(ledgerDir.startsWith(trial.home + path.sep), `the CI ledger line goes to ${ledgerDir}, inside the throwaway home`);
  assert.ok(gitCacheDir({ config: s.config, env, home: trial.home }).startsWith(trial.home + path.sep), "the cache clone for that home is inside it");
  assert.equal(gitCacheDir({ config: s.config, env, home: caller.home }), path.join(caller.home, ".local", "share", "harness-kit", "cache", `${s.config.plugin.id}.git`), "the caller's own home keeps its cache clone");
});

test("I-A: an install into another home keeps its own receipt, and the doctor run alone with --home reads that one", async () => {
  const s = setup();
  const other = makeTempHome({ prefix: "kit-integration-other-" }).home;
  const installed = await s.installAt(s.v2, { home: other });
  assert.equal(installed.outcome, "installed", installed.reason);
  assert.equal(readReceipt({ config: s.config, env: s.tmp.env }), null, "this machine's own home has no receipt");
  assert.equal(readReceipt({ config: s.config, env: s.tmp.env, home: other }).commit, s.v2);

  const report = parse(await s.doctorCli(other));
  assert.equal(report.exit_code, 0, report.summary);
  for (const host of ["claude", "codex"]) {
    assert.equal(hostOf(report, host).plugin?.digest?.checked, true, `${host}: before integration the doctor read the environment home's (missing) receipt here`);
  }
});

const PLANTS = [
  {
    id: "D1", what: "the loaded copy is deleted in both hosts", code: "install-folder-missing",
    plant: ({ report }) => { for (const host of ["claude", "codex"]) fs.rmSync(loadedRoot(report, host), { recursive: true, force: true }); },
  },
  {
    id: "D2", what: "one byte of an installed SKILL.md changes, the receipt unchanged", code: "payload-digest-mismatch",
    plant: ({ report }) => {
      for (const host of ["claude", "codex"]) {
        const file = path.join(loadedRoot(report, host), "skills", "one", "SKILL.md");
        const bytes = fs.readFileSync(file);
        bytes[bytes.length - 2] ^= 1;
        fs.writeFileSync(file, bytes);
      }
    },
  },
  {
    id: "D3", what: "a required skill folder is removed from the loaded copy", code: "required-skill-missing",
    plant: ({ report }) => { for (const host of ["claude", "codex"]) fs.rmSync(path.join(loadedRoot(report, host), "skills", "one"), { recursive: true, force: true }); },
  },
];

for (const { id, what, code, plant } of PLANTS) {
  test(`I-B ${id}: after a real kit install, ${what}: the doctor fails with ${code} in both hosts (exit 1)`, async () => {
    const s = setup();
    assert.equal((await s.installAt(s.v2)).outcome, "installed");
    const healthy = parse(await s.doctorCli(s.tmp.home));
    assert.equal(healthy.exit_code, 0, healthy.summary);
    plant({ report: healthy, s });
    const result = await s.doctorCli(s.tmp.home);
    const report = parse(result);
    assert.equal(result.code, 1, report.summary);
    assert.equal(report.outcome, "failed");
    for (const host of ["claude", "codex"]) assert.ok(codesOf(report, host).includes(code), `${host}: ${codesOf(report, host).join(", ")}`);
    assert.doesNotMatch(result.stdout, /no fault found/, "a failed run never says no fault found");
  });
}

test("I-B D4: after a real kit install, a moved skill's old name in a standalone folder fails with standalone-copy naming the path", async () => {
  const s = setup();
  assert.equal((await s.installAt(s.v2)).outcome, "installed");
  const moves = JSON.parse(fs.readFileSync(path.join(KIT, "tests", "fixtures", "doctor", "moves.json"), "utf8"));
  for (const entry of moves.entries) {
    if (entry.target?.plugin === "demo") entry.target.plugin = "example";
    if (entry.source?.plugin === "demo") entry.source.plugin = "example";
  }
  const variants = [
    { label: "a folder in ~/.agents/skills", make: () => { const dir = path.join(s.tmp.home, ".agents", "skills", "old-gamma"); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "SKILL.md"), "---\nname: old-gamma\n---\n"); return dir; } },
    { label: "a dangling link in ~/.claude/skills", make: () => { const dir = path.join(s.tmp.claudeProfile, "skills"); fs.mkdirSync(dir, { recursive: true }); fs.symlinkSync(path.join(s.tmp.home, "gone"), path.join(dir, "gamma")); return path.join(dir, "gamma"); } },
  ];
  for (const variant of variants) {
    const planted = variant.make();
    const report = await runDoctor({ config: s.config, machine: {}, home: s.tmp.home, env: s.tmp.env, moves, selfUpdate: false, offline: true, probes: doctorProbes(s.tmp.home) });
    assert.equal(report.exit_code, 1, `${variant.label}: ${report.summary}`);
    const found = report.plugin_checks.filter((finding) => finding.code === "standalone-copy");
    assert.ok(found.some((finding) => finding.path === planted), `${variant.label}: ${JSON.stringify(found.map((finding) => finding.path))}`);
    fs.rmSync(planted, { recursive: true, force: true });
  }
});

/** A self-update run through bin/kit.mjs with the fakes as its probes. */
const selfUpdateCli = (s, mode) => kit(
  ["self-update", "--config", placeConfig(s.config), "--home", s.tmp.home, mode === "live" ? "--live" : "--report-only", "--force", "--json"],
  { env: s.tmp.env, probes: { "self-update": s.installProbes(s.tmp.home) } },
);
const snap = (s) => ({ claude: snapshotTree(s.tmp.claudeProfile), codex: snapshotTree(s.tmp.codexHome), receipt: readReceipt({ config: s.config, env: s.tmp.env }) });
const assertUnchanged = (before, after) => {
  assert.deepEqual(diffTrees(before.claude, after.claude), [], "Claude Code profile changed");
  assert.deepEqual(diffTrees(before.codex, after.codex), [], "Codex profile changed");
  assert.deepEqual(after.receipt, before.receipt, "the receipt changed");
};

test("I-C S1: GitHub newer: report-only through the CLI changes nothing (exit 0); live installs the newer commit (exit 0)", async () => {
  const s = setup();
  assert.equal((await s.installAt(s.v1)).outcome, "installed");
  const before = snap(s);
  const reportOnly = await selfUpdateCli(s, "report-only");
  assert.equal(reportOnly.code, 0, reportOnly.stderr || reportOnly.stdout);
  const [entry] = parse(reportOnly).entries;
  assert.deepEqual([entry.relation, entry.decision], ["behind", "would-install"]);
  assertUnchanged(before, snap(s));

  const live = await selfUpdateCli(s, "live");
  assert.equal(live.code, 0, live.stderr || live.stdout);
  const [installed] = parse(live).entries;
  assert.deepEqual([installed.relation, installed.decision, installed.outcome], ["behind", "install", "installed"]);
  assert.equal(readReceipt({ config: s.config, env: s.tmp.env }).commit, s.v2);
  assert.equal(readReceipt({ config: s.config, env: s.tmp.env }).by, "self-update");
  // The real doctor checked the self-update install and found the new copy whole.
  const report = parse(await s.doctorCli(s.tmp.home));
  assert.equal(report.exit_code, 0, report.summary);
});

test("I-C S2: installed copy equal to the newest passed commit: keep, nothing changes (exit 0)", async () => {
  const s = setup();
  assert.equal((await s.installAt(s.v2)).outcome, "installed");
  const before = snap(s);
  const result = await selfUpdateCli(s, "live");
  assert.equal(result.code, 0, result.stderr || result.stdout);
  assert.deepEqual([parse(result).entries[0].relation, parse(result).entries[0].decision], ["equal", "keep"]);
  assertUnchanged(before, snap(s));
});

test("I-C S3: diverged: change nothing, tell the owner, exit 1", async () => {
  const config = exampleConfig();
  const world = createFakeWorld({ repo: config.github.repo, requiredJobs: config.ci.required_jobs, workflowPath: config.ci.workflow_path });
  const v1 = world.commit({ files: repoFiles({ version: "1.0.0" }) });
  world.passCI(v1);
  const local = world.commit({ files: repoFiles({ version: "1.1.0", marker: " local" }), parent: v1, branch: "feature" });
  world.passCI(local);
  const remote = world.commit({ files: repoFiles({ version: "1.2.0" }), parent: v1 });
  world.passCI(remote);
  const s = setup({ world, config });
  assert.equal((await s.installAt(local)).outcome, "installed");
  const before = snap(s);
  const result = await selfUpdateCli(s, "live");
  assert.equal(result.code, 1, result.stderr || result.stdout);
  const value = parse(result);
  assert.deepEqual([value.entries[0].relation, value.entries[0].decision], ["diverged", "change-nothing"]);
  assert.ok(value.notices.length >= 1, "the owner is told");
  assertUnchanged(before, snap(s));
});

test("I-G DOCTOR-GITHUB-SHAPE: the doctor hands the installed commit to the real compareInstalled, so equal, behind and ahead come out right", async () => {
  const s = setup();
  const installed = await s.installAt(s.v2);
  assert.equal(installed.outcome, "installed", installed.reason);
  // The doctor's default compare probe calls compareInstalled with the doctor's own arguments; only GitHub is fake.
  const doctorOnline = () => runDoctor({
    config: s.config, machine: {}, home: s.tmp.home, project: s.tmp.home, env: s.tmp.env, mode: "static", selfUpdate: false, offline: false,
    probes: { ...doctorProbes(s.tmp.home), compareWithGitHub: (args) => compareInstalled({ ...args, probes: { github: s.world.github(), git: s.git } }) },
  });

  const equal = await doctorOnline();
  assert.equal(equal.exit_code, 0, equal.summary);
  assert.deepEqual([equal.github.relation, equal.github.installed_commit, equal.github.installed_source, equal.github.target_commit], ["equal", s.v2, "receipt", s.v2]);
  assert.match(equal.summary, /The installed copy matches GitHub main/);
  assert.ok(!equal.plugin_checks.some((entry) => entry.code === "github-unknown"), "never 'matches no recent commit' for the newest passed commit");

  // GitHub moves on: a newer commit passes its checks.
  const v3 = s.world.commit({ files: repoFiles({ version: "1.2.0" }), message: "v3" });
  s.world.passCI(v3);
  const behind = await doctorOnline();
  assert.deepEqual([behind.github.relation, behind.github.installed_commit, behind.github.target_commit], ["behind", s.v2, v3]);
  assert.ok(behind.plugin_checks.some((entry) => entry.code === "github-behind"));

  // The installed commit is newer than anything that passed: v3 and v2 are re-run and fail, so v1 is the newest passed.
  s.world.failCI(v3);
  s.world.failCI(s.v2);
  const ahead = await doctorOnline();
  assert.deepEqual([ahead.github.relation, ahead.github.installed_commit, ahead.github.target_commit], ["ahead", s.v2, s.v1]);
  assert.ok(ahead.plugin_checks.some((entry) => entry.code === "github-ahead"));
});

test("I-D: kit manifest --write then check-copy exits 0; one planted byte makes check-copy exit 1 naming the file", async () => {
  const repo = makeTempDir("kit-integration-copy-");
  const kitDir = path.join(repo, "harness-kit");
  fs.cpSync(KIT, kitDir, { recursive: true, filter: (source) => path.basename(source) !== "manifest.json" && path.basename(source) !== ".DS_Store" });
  const config = exampleConfig((c) => { c.kit = { role: "upstream", upstream: c.kit.upstream }; });
  fs.writeFileSync(path.join(repo, "kit.config.json"), `${JSON.stringify(config, null, 2)}\n`);
  const git = (...args) => spawnSync("git", args, { cwd: repo, encoding: "utf8", env: { PATH: process.env.PATH, HOME: repo, GIT_CONFIG_NOSYSTEM: "1" } });
  assert.equal(git("init", "-q").status, 0);
  assert.equal(git("add", "-A").status, 0);
  const env = makeTempHome().env;

  const written = await kit(["manifest", "--write", "--config", path.join(repo, "kit.config.json"), "--kit-dir", kitDir], { env, cwd: repo });
  assert.equal(written.code, 0, written.stderr);
  const good = await kit(["check-copy", "--kit-dir", kitDir], { env, cwd: repo });
  assert.equal(good.code, 0, good.stdout + good.stderr);
  assert.match(good.stdout, /identical to its manifest/);

  const target = path.join(kitDir, "lib", "util.mjs");
  const bytes = fs.readFileSync(target);
  bytes[0] ^= 1;
  fs.writeFileSync(target, bytes);
  const bad = await kit(["check-copy", "--kit-dir", kitDir, "--json"], { env, cwd: repo });
  assert.equal(bad.code, 1);
  const problems = JSON.parse(bad.stdout).local.problems;
  assert.deepEqual(problems.map((problem) => [problem.code, problem.path]), [["changed", "lib/util.mjs"]]);
});

test("I-E: a trigger arm the environment blocks writes an environment report and a ledger line naming it, through the real modules", async () => {
  const tmp = makeTempHome();
  const pluginDir = makeTempDir("kit-integration-plugin-");
  fs.mkdirSync(path.join(pluginDir, "skills", "one"), { recursive: true });
  fs.writeFileSync(path.join(pluginDir, "skills", "one", "SKILL.md"), "---\nname: one\ndescription: invented\n---\n");
  const corpus = path.join(makeTempDir("kit-integration-corpus-"), "corpus.jsonl");
  fs.writeFileSync(corpus, `${JSON.stringify({ schema: "harness-kit/trigger-case@1", id: "tc-int-001", prompt: "An invented prompt.", kind: "invented", expect: { plugin: "example", skill: "one" }, forbid: [], labels_confirmed: true })}\n`);
  const env = { ...tmp.env };
  delete env.ANTHROPIC_API_KEY;
  const run = await runTriggerTest({
    corpus, hosts: ["claude"], plugins: [{ id: "example", dir: pluginDir }], env, out: makeTempDir("kit-integration-out-"),
    probes: { findExecutable: (name) => FAKE_BIN[name] ?? null },
  });
  assert.equal(run.exit_code, 1);
  const lines = readLedger({ name: "harness-kit", env }).lines.filter((line) => line.kind === "trigger");
  assert.equal(lines.length, 1);
  assert.equal(lines[0].outcome, "environment-blocked");
  const open = listEnvReports({ plugin: "harness-kit", env });
  assert.equal(open.length, 1);
  assert.deepEqual(lines[0].env_reports, [open[0].fingerprint]);
  assert.equal(open[0].subject, "ANTHROPIC_API_KEY", "the key's name only");
  assert.equal(readJsonl(path.join(pluginDataDir("harness-kit", env), "env", "reports.jsonl")).entries.length, 1);
});
