/**
 * lib/self-update.mjs (owner decision 2; DESIGN.md §3.8, §5.4–§5.6; planted
 * faults S1–S12). Fakes only: temporary homes, the fake GitHub world and cache
 * clone, fake host CLIs and doctor. "Unchanged" compares snapshots of both host
 * profiles and the plugin's data folder (receipt, records, stage folders).
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { install, readReceipt, writeMarketplaceManifests } from "../lib/install.mjs";
import {
  REPORT_ONLY_DAYS, acknowledgeNotices, appendNotice, decide, effectiveMode, logPath, readNotices, readState, registeredConfigs,
  renderLaunchdPlist, scheduleCommand, selfUpdate, statePath, updateRegistry,
} from "../lib/self-update.mjs";
import { KitError, envForHome, kitDataDir, pluginDataDir, readJson, readJsonl } from "../lib/util.mjs";
import { createFakeWorld } from "./helpers/fake-github.mjs";
import { createFakeHostCli, profileContract, seedLegacy } from "./helpers/fake-host-cli.mjs";
import { cleanup, diffTrees, makeTempDir, makeTempHome, snapshotTree } from "./helpers/tmp.mjs";
import { exampleConfig, makeRig, payloadFiles, repoFiles, runCrashChild, standardWorld } from "./fixtures/install/rig.mjs";

after(cleanup);

const KIT_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const T0 = Date.parse("2026-12-12T02:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

function setup({ hooks = false, world: givenWorld, codexInventory } = {}) {
  const config = exampleConfig((c) => { if (hooks) c.hooks.codex = true; });
  const built = givenWorld ? { world: givenWorld } : standardWorld(config);
  const tmp = makeTempHome();
  const rig = makeRig({ world: built.world, codexInventory });
  const installAt = (ref) => install({ config, machine: {}, ref, home: tmp.home, env: tmp.env, probes: rig.probes });
  const run = ({ mode = "live", machine, probes = rig.probes, now = () => new Date(T0), ...rest } = {}) => selfUpdate({
    configs: [config], machine: machine ?? { machine: "test", self_update: { mode } }, home: tmp.home, env: tmp.env, trigger: "manual", probes, now, ...rest,
  });
  const snap = () => ({ claude: snapshotTree(tmp.claudeProfile), codex: snapshotTree(tmp.codexHome), plugin: snapshotTree(pluginDataDir("example", tmp.env)) });
  return { config, tmp, rig, installAt, run, snap, ...built };
}

const unchanged = (before, after) => {
  assert.deepEqual(diffTrees(before.claude, after.claude), [], "Claude Code profile changed");
  assert.deepEqual(diffTrees(before.codex, after.codex), [], "Codex profile changed");
  assert.deepEqual(diffTrees(before.plugin, after.plugin), [], "the plugin's data folder changed");
};

const branchWorld = (config) => createFakeWorld({ repo: config.github.repo, requiredJobs: config.ci.required_jobs, workflowPath: config.ci.workflow_path });

test("S1: GitHub newer: live installs the newest passed commit (exit 0)", async () => {
  const s = setup();
  assert.equal((await s.installAt(s.v1)).outcome, "installed");
  const result = await s.run({ mode: "live" });
  const [entry] = result.entries;
  assert.deepEqual([entry.relation, entry.decision, entry.outcome, entry.exit_code], ["behind", "install", "installed", 0]);
  assert.equal(entry.installed.commit, s.v1);
  assert.equal(entry.target.commit, s.v2);
  assert.equal(result.exit_code, 0);
  assert.equal(readReceipt({ config: s.config, env: s.tmp.env }).commit, s.v2);
  assert.equal(readReceipt({ config: s.config, env: s.tmp.env }).by, "self-update");
  assert.match(entry.message, /Example 1\.1\.0 is installed from GitHub \(commit [0-9a-f]{7}, checks passed\)\./);
});

test("S1: GitHub newer: report-only logs would-install, writes a notice and changes nothing (exit 0)", async () => {
  const s = setup();
  assert.equal((await s.installAt(s.v1)).outcome, "installed");
  const before = s.snap();
  const result = await s.run({ mode: "report-only" });
  unchanged(before, s.snap());
  const [entry] = result.entries;
  assert.deepEqual([entry.relation, entry.decision, entry.outcome, entry.exit_code, result.exit_code], ["behind", "would-install", "ok", 0, 0]);
  const log = readJsonl(logPath(s.tmp.env)).entries;
  assert.equal(log.length, 1);
  assert.equal(log[0].decision, "would-install");
  assert.equal(log[0].mode, "report-only");
  assert.match(readNotices({ env: s.tmp.env })[0].message, /report-only mode, so nothing was installed/);
});

test("S2: local same as the newest passed commit: keep, nothing changes", async () => {
  const s = setup();
  assert.equal((await s.installAt(s.v2)).outcome, "installed");
  const before = s.snap();
  const result = await s.run({ mode: "live" });
  unchanged(before, s.snap());
  assert.deepEqual([result.entries[0].relation, result.entries[0].decision, result.exit_code], ["equal", "keep", 0]);
});

test("S2: local ahead (the newest passed commit is an ancestor of the installed one): keep, nothing changes", async () => {
  const config = exampleConfig();
  const world = branchWorld(config);
  const v1 = world.commit({ files: repoFiles({ version: "1.0.0" }) });
  world.passCI(v1);
  const local = world.commit({ files: repoFiles({ version: "1.1.0-dev" }), parent: v1, branch: "feature" });
  world.passCI(local);
  const s = setup({ world });
  assert.equal((await s.installAt(local)).outcome, "installed");
  const before = s.snap();
  const result = await s.run({ mode: "live" });
  unchanged(before, s.snap());
  const [entry] = result.entries;
  assert.deepEqual([entry.relation, entry.decision, entry.exit_code, result.exit_code], ["ahead", "keep", 0, 0]);
  assert.equal(entry.target.commit, v1);
});

test("S3: diverged: change nothing, tell the owner (naming /hooks as the owner's step), exit 1", async () => {
  const config = exampleConfig((c) => { c.hooks.codex = true; });
  const world = branchWorld(config);
  const v1 = world.commit({ files: repoFiles({ version: "1.0.0" }) });
  world.passCI(v1);
  const local = world.commit({ files: repoFiles({ version: "1.1.0", marker: " local" }), parent: v1, branch: "feature" });
  world.passCI(local);
  const remote = world.commit({ files: repoFiles({ version: "1.2.0" }), parent: v1 });
  world.passCI(remote);
  const s = setup({ world, hooks: true });
  assert.equal((await s.installAt(local)).outcome, "installed");
  const before = s.snap();
  const result = await s.run({ mode: "live" });
  unchanged(before, s.snap());
  const [entry] = result.entries;
  assert.deepEqual([entry.relation, entry.decision, entry.exit_code, result.exit_code], ["diverged", "change-nothing", 1, 1]);
  const notices = readNotices({ env: s.tmp.env });
  assert.equal(notices.length, 1);
  assert.equal(notices[0].id, entry.notice_id);
  assert.match(notices[0].message, /have each moved on from a shared starting point\. Nothing was changed\. Say which one to keep\./);
  assert.match(notices[0].message, /\/hooks stays your step/);
  // A second run does not repeat the same open notice.
  await s.run({ mode: "live" });
  assert.equal(readNotices({ env: s.tmp.env }).length, 1);
});

test("S4: the newest commit's CI failed: the target is the older passed commit and skipped_newer lists the failed one", async () => {
  const s = setup();
  const v3 = s.world.commit({ files: repoFiles({ version: "1.2.0" }), message: "v3" });
  s.world.failCI(v3, "Release (ubuntu-latest)");
  assert.equal((await s.installAt(s.v1)).outcome, "installed");
  const result = await s.run({ mode: "report-only" });
  const [entry] = result.entries;
  assert.equal(entry.target.commit, s.v2);
  assert.deepEqual(entry.target.skipped_newer, [{ sha: v3, code: "failed-job" }]);
  assert.equal(entry.relation, "behind");
});

test("S5: no receipt and a digest that matches no commit: unknown, change nothing, a notice, exit 1", async () => {
  const s = setup();
  seedLegacy({
    kind: "directory", dir: path.join(s.tmp.home, "legacy"), config: s.config, files: payloadFiles({ version: "0.5.0", marker: " hand-made" }),
    version: "0.5.0", home: s.tmp.home, cli: createFakeHostCli(), hosts: s.rig.hosts, writeManifests: writeMarketplaceManifests,
  });
  const before = s.snap();
  const result = await s.run({ mode: "live" });
  unchanged(before, s.snap());
  const [entry] = result.entries;
  assert.deepEqual([entry.relation, entry.decision, entry.exit_code, entry.installed.source, result.exit_code], ["unknown", "change-nothing", 1, "unknown", 1]);
  assert.match(readNotices({ env: s.tmp.env })[0].message, /doesn't match any recent commit/);
});

test("S6: no receipt and a digest matching commit N-3: the relation is computed from that commit", async () => {
  const config = exampleConfig();
  const world = branchWorld(config);
  const shas = ["1.0.0", "1.0.1", "1.0.2", "1.0.3", "1.0.4"].map((version) => {
    const sha = world.commit({ files: repoFiles({ version }) });
    world.passCI(sha);
    return sha;
  });
  const s = setup({ world });
  seedLegacy({
    kind: "directory", dir: path.join(s.tmp.home, "legacy"), config, files: payloadFiles({ version: "1.0.1" }), version: "1.0.1",
    home: s.tmp.home, cli: createFakeHostCli(), hosts: s.rig.hosts, writeManifests: writeMarketplaceManifests,
  });
  const result = await s.run({ mode: "report-only" });
  const [entry] = result.entries;
  assert.equal(entry.installed.commit, shas[1]);
  assert.equal(entry.installed.source, "digest-match");
  assert.equal(entry.target.commit, shas[4]);
  assert.deepEqual([entry.relation, entry.decision], ["behind", "would-install"]);
});

test("S7: auto mode: the first run stores switch_at = +7 days; report-only before, live after; the switch notice appears exactly once", async () => {
  const s = setup();
  assert.equal((await s.installAt(s.v2)).outcome, "installed");
  const at = (ms) => () => new Date(ms);
  const first = await s.run({ machine: {}, now: at(T0) });
  const state = readState({ env: s.tmp.env });
  assert.equal(state.first_run_at, new Date(T0).toISOString());
  assert.equal(state.switch_at, new Date(T0 + REPORT_ONLY_DAYS * DAY).toISOString());
  assert.equal(first.mode, "report-only");
  assert.equal((await s.run({ machine: {}, now: at(T0 + 3 * DAY) })).mode, "report-only");
  const day8 = await s.run({ machine: {}, now: at(T0 + 8 * DAY) });
  assert.equal(day8.mode, "live");
  assert.equal(day8.notices.length, 1);
  assert.match(day8.notices[0], /switched from report-only to live today/);
  const later = await s.run({ machine: {}, now: at(T0 + 8 * DAY + 60 * 60 * 1000) });
  assert.equal(later.mode, "live");
  assert.deepEqual(later.notices, []);
  const switches = readNotices({ env: s.tmp.env, unacknowledged: false }).filter((notice) => notice.kind === "switch");
  assert.equal(switches.length, 1);
  assert.equal(readState({ env: s.tmp.env }).switch_at, state.switch_at, "the switch date is stored once and kept");
  acknowledgeNotices({ env: s.tmp.env, ids: [switches[0].id], now: at(T0 + 9 * DAY) });
  assert.equal(readState({ env: s.tmp.env }).told_switch_at, new Date(T0 + 9 * DAY).toISOString());
});

test("S8: GitHub unreachable: skip (offline), exit 0, a log entry", async () => {
  const s = setup();
  assert.equal((await s.installAt(s.v1)).outcome, "installed");
  s.world.offline = true;
  const before = s.snap();
  const result = await s.run({ mode: "live" });
  unchanged(before, s.snap());
  assert.deepEqual([result.entries[0].relation, result.entries[0].decision, result.exit_code], ["offline", "skip", 0]);
  assert.equal(readJsonl(logPath(s.tmp.env)).entries[0].relation, "offline");
});

test("S9: the self-update lock held by a live process: the run waits, then skips with a log entry", async () => {
  const s = setup();
  assert.equal((await s.installAt(s.v1)).outcome, "installed");
  const holder = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
  try {
    const lock = path.join(kitDataDir(s.tmp.env), "locks", "self-update");
    fs.mkdirSync(lock, { recursive: true });
    fs.writeFileSync(path.join(lock, "owner.json"), JSON.stringify({ pid: holder.pid, at: Date.now(), lease_ms: 600000, token: "held-by-test" }));
    const before = s.snap();
    const started = Date.now();
    const result = await s.run({ mode: "live", probes: { ...s.rig.probes, lockWaitMs: 300 } });
    const waited = Date.now() - started;
    assert.ok(waited >= 250, `waited ${waited} ms`);
    unchanged(before, s.snap());
    assert.equal(result.locked, true);
    assert.equal(result.exit_code, 0);
    assert.deepEqual([result.entries[0].decision, result.entries[0].relation], ["skip", "unknown"]);
    assert.match(readJsonl(logPath(s.tmp.env)).entries[0].message, /another self-update run is still going/);
    assert.ok(fs.existsSync(path.join(lock, "owner.json")), "the holder's lock is left alone");
  } finally {
    holder.kill("SIGKILL");
  }
});

test("S10: a live install of a plugin with Codex hooks left untrusted: exit 3, and the message names /hooks as the owner's step", async () => {
  const s = setup({ hooks: true });
  assert.equal((await s.installAt(s.v1)).outcome, "installed");
  const untrusted = makeRig({ world: s.world, codexInventory: "untrusted" });
  const result = await s.run({ mode: "live", probes: untrusted.probes });
  const [entry] = result.entries;
  assert.deepEqual([entry.decision, entry.outcome, entry.exit_code, result.exit_code], ["install", "pending-review", 3, 3]);
  assert.match(entry.message, /open Codex, type \/hooks, trust the Example entries, then start a new session\. That step stays yours\./);
  assert.equal(readReceipt({ config: s.config, env: s.tmp.env }).status, "pending-review");
});

test("S11: schedule --print gives the absolute node path, the launcher and the hour/minute; schedule never runs launchctl", () => {
  const tmp = makeTempHome();
  const spyDir = makeTempDir("harness-kit-spy-");
  const record = path.join(spyDir, "launchctl-called");
  fs.mkdirSync(path.join(spyDir, "bin"));
  fs.writeFileSync(path.join(spyDir, "bin", "launchctl"), `#!/bin/sh\necho "$@" >> "${record}"\n`, { mode: 0o755 });
  const plistFile = path.join(tmp.home, "out", "local.harness-kit.self-update.plist");
  const script = `
    import { scheduleCommand } from ${JSON.stringify(path.join(KIT_DIR, "lib", "self-update.mjs"))};
    const env = JSON.parse(process.argv[1]);
    const out = [];
    const stdout = { write: (text) => out.push(text) };
    const printed = await scheduleCommand({ print: true, env, machine: { self_update: { schedule: { hour: 6, minute: 45 } } }, stdout, probes: { execPath: "/opt/invented/node" } });
    const written = await scheduleCommand({ write: ${JSON.stringify(plistFile)}, env, hour: 5, minute: 5, stdout, probes: { uid: 501 } });
    process.stdout.write(JSON.stringify({ printed, written, out }));
  `;
  const childEnv = { ...tmp.env, PATH: `${path.join(spyDir, "bin")}:${process.env.PATH}` };
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script, JSON.stringify(tmp.env)], {
    encoding: "utf8", env: { ...childEnv, HOME: makeTempDir("harness-kit-child-home-") },
  });
  assert.equal(child.status, 0, child.stderr);
  const { printed, written, out } = JSON.parse(child.stdout);
  assert.deepEqual([printed, written], [0, 0]);
  const plist = out[0];
  const launcher = path.join(kitDataDir(tmp.env), "bin", "kit-launch.mjs");
  assert.match(plist, /<string>\/opt\/invented\/node<\/string>/);
  assert.ok(plist.includes(`<string>${launcher}</string>`));
  assert.match(plist, /<key>Hour<\/key>\s*<integer>6<\/integer>\s*<key>Minute<\/key>\s*<integer>45<\/integer>/);
  assert.match(plist, /<string>self-update<\/string>\s*<string>--all<\/string>\s*<string>--trigger<\/string>\s*<string>schedule<\/string>/);
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<false\/>/);
  assert.ok(plist.includes(`<string>${path.join(kitDataDir(tmp.env), "self-update")}/launchd.out.log</string>`));
  assert.ok(!plist.includes("{{"), "every placeholder is filled");
  assert.deepEqual(fs.readFileSync(launcher), fs.readFileSync(path.join(KIT_DIR, "templates", "kit-launch.mjs")), "the launcher is the template, byte for byte");
  assert.match(out[1], new RegExp(`launchctl bootstrap gui/501 ${plistFile.replaceAll("/", "\\/")}`));
  assert.match(fs.readFileSync(plistFile, "utf8"), /<integer>5<\/integer>/);
  assert.equal(fs.statSync(plistFile).mode & 0o777, 0o644);
  assert.equal(fs.existsSync(record), false, "launchctl was never started");
  if (process.platform === "darwin" && fs.existsSync("/usr/bin/plutil")) {
    const lint = spawnSync("/usr/bin/plutil", ["-lint", plistFile], { encoding: "utf8" });
    assert.equal(lint.status, 0, lint.stdout + lint.stderr);
  }
});

test("S11: renderLaunchdPlist refuses relative paths and impossible times; XML is escaped", () => {
  const base = { node: "/n", launcher: "/l", logDir: "/d", dataHome: "/h", home: "/home/invented" };
  assert.throws(() => renderLaunchdPlist({ ...base, node: "node" }), { code: "bad-path" });
  assert.throws(() => renderLaunchdPlist({ ...base, hour: 24 }), { code: "bad-hour" });
  assert.throws(() => renderLaunchdPlist({ ...base, minute: -1 }), { code: "bad-minute" });
  assert.match(renderLaunchdPlist({ ...base, launcher: "/a&b/<x>.mjs" }), /\/a&amp;b\/&lt;x&gt;\.mjs/);
  assert.match(renderLaunchdPlist(base), /<string>\/home\/invented\/\.local\/bin:\/opt\/homebrew\/bin:\/usr\/local\/bin:\/usr\/bin:\/bin<\/string>/);
});

test("S12: an interrupted install record is undone before the decision", async () => {
  const s = setup();
  assert.equal((await s.installAt(s.v1)).outcome, "installed");
  const afterV1 = { claude: profileContract(s.tmp.claudeProfile), codex: profileContract(s.tmp.codexHome) };
  const child = runCrashChild({ tmp: s.tmp, ref: s.v2, crash: { host: "codex", args: ["plugin", "add"] } });
  assert.equal(child.status, 70, child.stderr);
  assert.ok(fs.readdirSync(child.tmpDir).some((name) => name.startsWith("harness-kit-install-")), "the crashed install left its scratch in the child's own temp folder, which cleanup() removes");
  const recordsDir = path.join(pluginDataDir("example", s.tmp.env), "install", "records");
  const started = fs.readdirSync(recordsDir).map((id) => readJson(path.join(recordsDir, id, "record.json"))).filter((record) => record.status === "STARTED");
  assert.equal(started.length, 1);
  const result = await s.run({ mode: "report-only" });
  assert.equal(readJson(started[0].file).status, "ROLLED_BACK");
  assert.deepEqual(diffTrees(afterV1.claude, profileContract(s.tmp.claudeProfile)), []);
  assert.deepEqual(diffTrees(afterV1.codex, profileContract(s.tmp.codexHome)), []);
  const [entry] = result.entries;
  // Without the undo, Claude Code would hold v2 and Codex v1, and the run could only say "unknown".
  assert.deepEqual([entry.installed.commit, entry.relation, entry.decision], [s.v1, "behind", "would-install"]);
});

test("self-update never makes a first install; a planned CI or a plugin switched off is skipped", async () => {
  const s = setup();
  const result = await s.run({ mode: "live" });
  assert.deepEqual([result.entries[0].relation, result.entries[0].decision, result.exit_code], ["not-installed", "skip", 0]);
  assert.equal(result.entries[0].installed.source, "not-installed");
  assert.equal(readReceipt({ config: s.config, env: s.tmp.env }), null);
  const planned = await selfUpdate({ configs: [exampleConfig((c) => { c.ci.status = "planned"; })], machine: { self_update: { mode: "live" } }, home: s.tmp.home, env: s.tmp.env, probes: s.rig.probes });
  assert.equal(planned.entries[0].decision, "skip");
  const off = await selfUpdate({ configs: [s.config], machine: { self_update: { mode: "off" } }, home: s.tmp.home, env: s.tmp.env, probes: s.rig.probes });
  assert.deepEqual([off.mode, off.entries[0].decision, off.exit_code], ["off", "skip", 0]);
});

test("a doctor-triggered run checks a plugin at most every check_every_hours", async () => {
  const s = setup();
  assert.equal((await s.installAt(s.v2)).outcome, "installed");
  // Self-update has started on this machine (a doctor run never starts it, see C-1).
  fs.mkdirSync(path.dirname(statePath(s.tmp.env)), { recursive: true });
  fs.writeFileSync(statePath(s.tmp.env), JSON.stringify({ first_run_at: new Date(T0 - DAY).toISOString(), switch_at: new Date(T0 + 6 * DAY).toISOString() }));
  const first = await s.run({ mode: "live", trigger: "doctor" });
  assert.equal(first.entries.length, 1);
  const soon = await s.run({ mode: "live", trigger: "doctor", now: () => new Date(T0 + 60 * 60 * 1000) });
  assert.equal(soon.entries.length, 0);
  const forced = await s.run({ mode: "live", trigger: "doctor", force: true, now: () => new Date(T0 + 60 * 60 * 1000) });
  assert.equal(forced.entries.length, 1);
});

test("C-1: a doctor-triggered run on a machine where self-update has not started writes nothing and starts no clock", async () => {
  const s = setup();
  assert.equal((await s.installAt(s.v2)).outcome, "installed");
  const kitData = kitDataDir(s.tmp.env);
  const before = snapshotTree(kitData);
  const result = await s.run({ machine: {}, trigger: "doctor" });
  assert.deepEqual(result.entries, []);
  assert.equal(result.not_started, true);
  assert.match(result.reason, /not started/);
  assert.deepEqual(diffTrees(before, snapshotTree(kitData)), [], "no state, clock, log, lock or notice was written");
  assert.equal(fs.existsSync(statePath(s.tmp.env)), false);
  // A manual (or scheduled) run is what starts it.
  await s.run({ machine: {}, trigger: "manual" });
  assert.equal(readState({ env: s.tmp.env }).first_run_at, new Date(T0).toISOString());
});

test("C-1: a self-update run for another home keeps its state, clock, log and lock in that home, never the caller's", async () => {
  const s = setup();
  const env = { ...s.tmp.env };
  delete env.HARNESS_KIT_DATA_HOME;
  delete env.HARNESS_KIT_CONFIG_HOME;
  const trial = makeTempHome({ prefix: "harness-kit-trial-" });
  const before = snapshotTree(s.tmp.home);
  const result = await selfUpdate({ configs: [s.config], machine: {}, home: trial.home, env, trigger: "manual", probes: s.rig.probes, now: () => new Date(T0) });
  assert.equal(result.entries[0].relation, "not-installed");
  assert.deepEqual(diffTrees(before, snapshotTree(s.tmp.home)), [], "nothing was written under the caller's home");
  assert.equal(readState({ env: envForHome(trial.home, env) }).first_run_at, new Date(T0).toISOString(), "the trial home's clock started in the trial home");
});

test("decide follows the §5.4 table exactly", () => {
  const rows = [
    ["behind", "live", "install", false], ["behind", "report-only", "would-install", true],
    ["equal", "live", "keep", false], ["equal", "report-only", "keep", false],
    ["ahead", "live", "keep", false], ["ahead", "report-only", "keep", false],
    ["diverged", "live", "change-nothing", true], ["diverged", "report-only", "change-nothing", true],
    ["unknown", "live", "change-nothing", true], ["no-ci-pass", "report-only", "change-nothing", true],
    ["not-installed", "live", "skip", false], ["offline", "live", "skip", false], ["ci-planned", "live", "skip", false],
    ["behind", "off", "skip", false],
    ["offline", "live", "skip", true, "gh-account"], ["offline", "report-only", "skip", true, "gh-missing"],
    ["offline", "live", "skip", false, "github-unreachable"],
  ];
  for (const [relation, mode, decision, tell, cause] of rows) {
    const got = decide({ relation, mode, installed: { commit: null }, cause });
    assert.deepEqual([got.decision, got.tell_owner], [decision, tell], `${relation}/${mode}/${cause ?? "-"}`);
  }
});

test("effectiveMode: fixed modes win; auto is report-only until switch_at", () => {
  const now = () => new Date(T0);
  assert.equal(effectiveMode({ state: {}, machine: { self_update: { mode: "live" } }, now }).mode, "live");
  assert.equal(effectiveMode({ state: {}, machine: { self_update: { mode: "off" } }, now }).mode, "off");
  assert.equal(effectiveMode({ state: {}, machine: {}, now }).mode, "report-only");
  const switchAt = new Date(T0 + DAY).toISOString();
  assert.deepEqual(effectiveMode({ state: { switch_at: switchAt }, machine: {}, now }), { mode: "report-only", switch_at: switchAt, switched_today: false });
  assert.deepEqual(effectiveMode({ state: { switch_at: switchAt }, machine: {}, now: () => new Date(T0 + 2 * DAY) }), { mode: "live", switch_at: switchAt, switched_today: true });
  assert.equal(effectiveMode({ state: { switch_at: switchAt, switch_notice_at: switchAt }, machine: {}, now: () => new Date(T0 + 2 * DAY) }).switched_today, false);
});

test("notices are deduplicated while open and can be acknowledged", () => {
  const tmp = makeTempHome();
  const one = appendNotice({ env: tmp.env, plugin: "example", message: "Invented notice." });
  const again = appendNotice({ env: tmp.env, plugin: "example", message: "Invented notice." });
  assert.equal(again.id, one.id);
  assert.equal(readNotices({ env: tmp.env }).length, 1);
  assert.deepEqual(acknowledgeNotices({ env: tmp.env, all: true }), [one.id]);
  assert.equal(readNotices({ env: tmp.env }).length, 0);
  assert.equal(readNotices({ env: tmp.env, unacknowledged: false }).length, 1);
  const third = appendNotice({ env: tmp.env, plugin: "example", message: "Invented notice." });
  assert.notEqual(third.id, one.id, "an acknowledged notice can be raised again");
  assert.equal(fs.statSync(path.join(kitDataDir(tmp.env), "self-update", "notices.jsonl")).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(statePath(tmp.env)), false, "acknowledging ordinary notices does not touch the state");
});

test("the launcher runs bin/kit.mjs from the registered copy with the highest kit_version and passes its arguments on", () => {
  const tmp = makeTempHome();
  const out = path.join(tmp.home, "launched.json");
  const makeKit = (version) => {
    const dir = path.join(tmp.home, `kit-${version}`);
    fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
    fs.writeFileSync(path.join(dir, "bin", "kit.mjs"), `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(out)}, JSON.stringify({ version: ${JSON.stringify(version)}, args: process.argv.slice(2) })); process.exit(3);\n`);
    fs.writeFileSync(path.join(tmp.home, `config-${version}.json`), "{}\n");
    return dir;
  };
  updateRegistry({ env: tmp.env, plugin: "older", configFile: path.join(tmp.home, "config-1.0.0.json"), kitDir: makeKit("1.0.0"), kitVersion: "1.0.0" });
  updateRegistry({ env: tmp.env, plugin: "newer", configFile: path.join(tmp.home, "config-1.10.0.json"), kitDir: makeKit("1.10.0"), kitVersion: "1.10.0" });
  updateRegistry({ env: tmp.env, plugin: "gone", configFile: path.join(tmp.home, "missing.json"), kitDir: path.join(tmp.home, "kit-9.0.0"), kitVersion: "9.0.0" });
  assert.deepEqual(registeredConfigs({ env: tmp.env }).map((entry) => entry.plugin).sort(), ["newer", "older"]);
  const child = spawnSync(process.execPath, [path.join(KIT_DIR, "templates", "kit-launch.mjs"), "self-update", "--all", "--trigger", "schedule"], {
    encoding: "utf8", env: { PATH: process.env.PATH, HOME: tmp.home, HARNESS_KIT_DATA_HOME: tmp.dataHome },
  });
  assert.equal(child.status, 3, "the kit's exit code is passed through");
  assert.deepEqual(JSON.parse(fs.readFileSync(out, "utf8")), { version: "1.10.0", args: ["self-update", "--all", "--trigger", "schedule"] });
  const empty = makeTempHome();
  const none = spawnSync(process.execPath, [path.join(KIT_DIR, "templates", "kit-launch.mjs"), "self-update"], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: empty.home, HARNESS_KIT_DATA_HOME: empty.dataHome } });
  assert.equal(none.status, 0);
  assert.match(none.stdout, /nothing to update/);
});

// ---------------------------------------------------------------------------
// Review fix B2-3: each reason the installed copy cannot be compared gets its own message

const throwingGitHub = (code, message) => ({ async get() { throw new KitError(code, message); }, async getBinary() { throw new KitError(code, message); } });

for (const [code, message, pattern] of [
  ["gh-account", "gh has no signed-in account named Owner on github.com. Sign in with gh auth login.", /cannot reach GitHub as Owner: gh has no signed-in account by that name on this machine\. Sign in with gh auth login/],
  ["gh-missing", "The GitHub command gh was not found. Install it and sign in.", /the gh command is not installed on this machine\. Install gh and sign in as Owner with gh auth login/],
]) {
  test(`B2-3: ${code}: "cannot fetch" is skip-and-tell with its own message (not "matches no commit"), exit 1, and the log keeps the cause`, async () => {
    const s = setup();
    assert.equal((await s.installAt(s.v1)).outcome, "installed");
    const before = s.snap();
    const result = await s.run({ mode: "live", probes: { ...s.rig.probes, github: throwingGitHub(code, message) } });
    unchanged(before, s.snap());
    const [entry] = result.entries;
    assert.deepEqual([entry.relation, entry.decision, entry.outcome, entry.exit_code, result.exit_code], ["offline", "skip", "ok", 1, 1]);
    assert.match(entry.message, pattern);
    assert.doesNotMatch(entry.message, /doesn't match any recent commit/);
    assert.match(readJsonl(logPath(s.tmp.env)).entries[0].message, pattern, "the log line names the cause");
    const notices = readNotices({ env: s.tmp.env });
    assert.equal(notices.length, 1);
    assert.equal(notices[0].message, entry.message);
  });
}

test("B2-3: Claude Code and Codex holding different copies is said as such, not as \"matches no commit\"", async () => {
  const s = setup();
  assert.equal((await s.installAt(s.v1)).outcome, "installed");
  const codexOnly = await install({ config: s.config, machine: {}, ref: s.v2, home: s.tmp.home, env: s.tmp.env, hosts: ["codex"], probes: s.rig.probes });
  assert.equal(codexOnly.outcome, "installed", codexOnly.reason);
  const before = s.snap();
  const result = await s.run({ mode: "live" });
  unchanged(before, s.snap());
  const [entry] = result.entries;
  assert.deepEqual([entry.relation, entry.decision, entry.exit_code], ["unknown", "change-nothing", 1]);
  assert.match(entry.message, /Claude Code and Codex hold different copies \(Claude Code 1\.0\.0, Codex 1\.1\.0 \(commit [0-9a-f]{7}\)\)/);
  assert.doesNotMatch(entry.message, /doesn't match any recent commit/);
});

test("B2-3: an installed commit GitHub does not know is said as such", async () => {
  const config = exampleConfig();
  const world = branchWorld(config);
  const v1 = world.commit({ files: repoFiles({ version: "1.0.0" }) });
  world.passCI(v1);
  const local = world.commit({ files: repoFiles({ version: "1.0.1-local" }), parent: v1, branch: "feature" });
  world.passCI(local);
  const s = setup({ world });
  assert.equal((await s.installAt(local)).outcome, "installed");
  world.commits.delete(local);
  const result = await s.run({ mode: "live" });
  const [entry] = result.entries;
  assert.deepEqual([entry.relation, entry.decision, entry.exit_code], ["unknown", "change-nothing", 1]);
  assert.match(entry.message, new RegExp(`the installed commit ${local.slice(0, 7)} is not known to GitHub Owner/example`));
});

test("B2-N5: with github.compare \"git\" and no git probe, self-update lets the comparison use the plugin's cache clone", async () => {
  const s = setup();
  assert.equal((await s.installAt(s.v1)).outcome, "installed");
  const gitConfig = exampleConfig((c) => { c.github.compare = "git"; c.github.fetch = ["ssh"]; c.github.ssh_url = path.join(s.tmp.home, "no-such-remote.git"); });
  const { git, ...withoutGit } = s.rig.probes;
  void git;
  const result = await selfUpdate({ configs: [gitConfig], machine: { self_update: { mode: "report-only" } }, home: s.tmp.home, env: s.tmp.env, probes: withoutGit, now: () => new Date(T0) });
  assert.ok(fs.existsSync(path.join(kitDataDir(s.tmp.env), "cache", "example.git", "HEAD")), "the cache clone was made and asked");
  const [entry] = result.entries;
  assert.deepEqual([entry.relation, entry.decision], ["unknown", "change-nothing"]);
  assert.match(entry.message, /the local cache clone could not compare the installed commit/);
});
