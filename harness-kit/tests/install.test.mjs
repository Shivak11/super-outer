/**
 * lib/install.mjs (DESIGN.md §3.7, §5.1–§5.3; planted faults I1–I11 and the
 * install lock). Fakes only: a temporary home, the fake GitHub world, a fake
 * cache clone, fake host CLIs that edit the host files in that home, a fake
 * doctor and ledger. "Snapshot" is tmp.snapshotTree over the throwaway home.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";

import { payloadDigestOfDir } from "../lib/git-compare.mjs";
import {
  install, installDataDir, installedState, interruptedRecords, readReceipt, receiptPath, recoverInterrupted, rollback, writeMarketplaceManifests,
} from "../lib/install.mjs";
import { assertValid } from "../lib/schema.mjs";
import { readNotices, registryPath, selfUpdate } from "../lib/self-update.mjs";
import { acquireLock, pluginDataDir, readJson } from "../lib/util.mjs";
import { createFakeHostCli, profileContract, seedLegacy, writeFiles } from "./helpers/fake-host-cli.mjs";
import { cleanup, diffTrees, makeTempDir, makeTempHome, snapshotTree } from "./helpers/tmp.mjs";
import { exampleConfig, makeRig, payloadFiles, repoFiles, runCrashChild, standardWorld } from "./fixtures/install/rig.mjs";

after(cleanup);

function setup({ patch, hooks = false, failOn, codexInventory, gitOptions, doctorThrows, world: givenWorld } = {}) {
  const config = exampleConfig((c) => { if (hooks) c.hooks.codex = true; patch?.(c); });
  const built = givenWorld ? { world: givenWorld } : standardWorld(config);
  const tmp = makeTempHome();
  const rig = makeRig({ world: built.world, failOn, codexInventory, gitOptions, doctorThrows });
  const run = (options = {}) => install({ config, machine: {}, ref: "main", home: tmp.home, env: tmp.env, probes: rig.probes, ...options });
  return { config, tmp, ...built, ...rig, run };
}

// Host files compared by what undo promises (registrations, sources, enabled state, every other byte), not by the hosts' own timestamps.
const profiles = (tmp) => ({ claude: profileContract(tmp.claudeProfile), codex: profileContract(tmp.codexHome) });
const knownMarketplaces = (tmp) => readJson(path.join(tmp.claudeProfile, "plugins", "known_marketplaces.json"), {});
const codexConfig = (tmp) => fs.readFileSync(path.join(tmp.codexHome, "config.toml"), "utf8");
const digestOf = (dir, config) => payloadDigestOfDir({ dir, ...config.install.payload }).digest;

test("the invented example config is a valid kit config", () => {
  assertValid("kit-config", exampleConfig());
  assertValid("kit-config", exampleConfig((c) => { c.hooks.codex = true; c.ci.status = "planned"; }));
});

/** I1 */
for (const [label, plant, code] of [
  ["a required job failed", (world, sha) => world.failCI(sha, "Required", "failure"), "failed-job"],
  ["a required job was skipped", (world, sha) => world.failCI(sha, "Release (macos-latest)", "skipped"), "skipped-job"],
  ["a required job is missing", (world, sha) => world.addRun(sha, { jobs: [{ name: "Required", conclusion: "success" }, { name: "Release (ubuntu-latest)", conclusion: "success" }] }), "missing-job"],
  ["a required job is from an older attempt", (world, sha) => world.addRun(sha, {
    attempt: 2, jobs: [{ name: "Required", conclusion: "success", run_attempt: 1 }, { name: "Release (macos-latest)", conclusion: "success" }, { name: "Release (ubuntu-latest)", conclusion: "success" }],
  }), "stale-attempt"],
]) {
  test(`I1: refused when ${label} (${code}); the home is unchanged`, async () => {
    const s = setup();
    const sha = s.world.commit({ files: repoFiles({ version: "2.0.0" }), message: "bad" });
    plant(s.world, sha);
    const before = snapshotTree(s.tmp.home);
    const result = await s.run();
    assert.equal(result.outcome, "refused");
    assert.equal(result.exit_code, 1);
    assert.equal(result.code, code);
    assert.deepEqual(diffTrees(before, snapshotTree(s.tmp.home)), []);
    assert.equal(s.cli.calls.length, 0, "no host command ran");
  });
}

/** I2 */
for (const [label, options, code] of [
  ["the run came from another workflow file", { path: ".github/workflows/other.yml@refs/heads/main" }, "wrong-workflow"],
  ["the run came from a fork", { head_repository: "Someone/example-fork" }, "wrong-repository"],
  ["the run was a pull_request event", { event: "pull_request" }, "wrong-event"],
]) {
  test(`I2: refused when ${label} (${code})`, async () => {
    const s = setup();
    const sha = s.world.commit({ files: repoFiles({ version: "2.0.0" }), message: "other" });
    s.world.addRun(sha, options);
    const before = snapshotTree(s.tmp.home);
    const result = await s.run();
    assert.deepEqual([result.outcome, result.exit_code, result.code], ["refused", 1, code]);
    assert.deepEqual(diffTrees(before, snapshotTree(s.tmp.home)), []);
  });
}

test("I3: refused while ci.status is planned (ci-planned), before GitHub is asked anything", async () => {
  const s = setup({ patch: (c) => { c.ci.status = "planned"; } });
  const before = snapshotTree(s.tmp.home);
  const result = await s.run();
  assert.deepEqual([result.outcome, result.exit_code, result.code], ["refused", 1, "ci-planned"]);
  assert.deepEqual(s.world.calls, []);
  assert.deepEqual(diffTrees(before, snapshotTree(s.tmp.home)), []);
});

test("I4: refused when the branch moves between the check and the fetch (ref-moved)", async () => {
  const s = setup({
    gitOptions: {
      onFetch: () => { s.world.commit({ files: repoFiles({ version: "9.0.0" }), message: "moved" }); },
    },
  });
  const before = snapshotTree(s.tmp.home);
  const result = await s.run();
  assert.deepEqual([result.outcome, result.exit_code, result.code], ["refused", 1, "ref-moved"]);
  assert.deepEqual(diffTrees(before, snapshotTree(s.tmp.home)), []);
  assert.equal(s.cli.calls.length, 0);
});

test("I5: refused when the fetched tree is not the proved commit (payload-mismatch); the home is unchanged", async () => {
  const s = setup({ gitOptions: { archiveFrom: () => s.v1 } });
  const before = snapshotTree(s.tmp.home);
  const result = await s.run();
  assert.deepEqual([result.outcome, result.exit_code, result.code], ["refused", 1, "payload-mismatch"]);
  assert.deepEqual(diffTrees(before, snapshotTree(s.tmp.home)), []);
  assert.equal(s.cli.calls.length, 0);
});

test("I6: claude plugin install fails after the marketplace switch: rolled back, exit 1, host files as before (bar the hosts' timestamps), record ROLLED_BACK", async () => {
  const s = setup();
  const first = await s.run({ ref: s.v1 });
  assert.equal(first.outcome, "installed", first.reason);
  const receiptBytes = fs.readFileSync(receiptPath({ config: s.config, env: s.tmp.env }));
  const before = profiles(s.tmp);
  // Plant: the next `claude plugin install` exits 1.
  const s2 = { ...s, rig: makeRig({ world: s.world, failOn: [{ host: "claude", args: ["plugin", "install"], times: 1 }] }) };
  const result = await install({ config: s.config, machine: {}, ref: "main", home: s.tmp.home, env: s.tmp.env, probes: s2.rig.probes });
  assert.equal(result.outcome, "rolled-back");
  assert.equal(result.exit_code, 1);
  assert.equal(result.code, "host-cli-failed");
  assert.equal(result.undo.restored, true);
  const switched = s2.rig.cli.calls.findIndex((call) => call.host === "claude" && call.args.slice(0, 3).join(" ") === "plugin marketplace add");
  const failedAt = s2.rig.cli.calls.findIndex((call) => call.host === "claude" && call.args.slice(0, 2).join(" ") === "plugin install");
  assert.ok(switched >= 0 && switched < failedAt, "the install failed after the marketplace switch");
  assert.deepEqual(diffTrees(before.claude, profiles(s.tmp).claude), []);
  assert.deepEqual(diffTrees(before.codex, profiles(s.tmp).codex), []);
  assert.equal(readJson(result.transaction).status, "ROLLED_BACK");
  assert.deepEqual(fs.readFileSync(receiptPath({ config: s.config, env: s.tmp.env })), receiptBytes, "the previous receipt stays");
});

test("I7: an install stopped after its record is STARTED is undone by the next install, which then installs", async () => {
  const s = setup();
  const first = await s.run({ ref: s.v1 });
  assert.equal(first.outcome, "installed", first.reason);
  const afterV1 = profiles(s.tmp);
  // A child process starts installing v2 and dies at Codex's `plugin add`, after Claude Code was switched.
  const child = runCrashChild({ tmp: s.tmp, ref: s.v2, crash: { host: "codex", args: ["plugin", "add"] } });
  assert.equal(child.status, 70, child.stderr);
  assert.ok(fs.readdirSync(child.tmpDir).some((name) => name.startsWith("harness-kit-install-")), "the crashed install left its scratch in the child's own temp folder, which cleanup() removes");
  const records = fs.readdirSync(path.join(pluginDataDir("example", s.tmp.env), "install", "records")).map((id) => readJson(path.join(pluginDataDir("example", s.tmp.env), "install", "records", id, "record.json")));
  const started = records.filter((record) => record.status === "STARTED");
  assert.equal(started.length, 1, "the crash left one STARTED record");
  assert.notDeepEqual(profiles(s.tmp).claude, afterV1.claude, "Claude Code was half switched");

  const rig = makeRig({ world: s.world });
  const result = await install({ config: s.config, machine: {}, ref: s.v2, home: s.tmp.home, env: s.tmp.env, probes: rig.probes });
  assert.equal(result.recovered.length, 1);
  assert.equal(result.recovered[0].id, started[0].id);
  assert.equal(result.recovered[0].restored, true);
  assert.equal(readJson(started[0].file).status, "ROLLED_BACK");
  // The undo ran first: it re-added v1's stage folder before v2's was added.
  const adds = rig.cli.calls.filter((call) => call.args[1] === "marketplace" && call.args[2] === "add").map((call) => `${call.host}:${path.basename(call.args[3])}`);
  assert.ok(adds[0].endsWith(`1.0.0-${s.v1.slice(0, 12)}`), adds.join(", "));
  assert.equal(result.outcome, "installed", result.reason);
  assert.equal(readReceipt({ config: s.config, env: s.tmp.env }).commit, s.v2);
});

test("I8: success writes a schema-valid receipt, updates the registry and appends a ci ledger line; with Codex hooks modified it ends pending review (exit 3)", async () => {
  const s = setup();
  const result = await s.run();
  assert.equal(result.outcome, "installed", result.reason);
  assert.equal(result.exit_code, 0);
  const receipt = readReceipt({ config: s.config, env: s.tmp.env });
  assertValid("install-receipt", receipt);
  assert.equal(receipt.commit, s.v2);
  assert.equal(receipt.status, "installed");
  assert.equal(receipt.doctor.outcome, "ok");
  assert.equal(receipt.ci.run_attempt, 1);
  assert.deepEqual(receipt.hosts.map((host) => [host.host, host.outcome, host.level]), [["claude", "ok", "starts"], ["codex", "ok", "starts"]]);
  assert.equal(receipt.payload.digest, digestOf(receipt.hosts[0].loaded_root, s.config));
  assert.equal(receipt.payload.digest, digestOf(receipt.hosts[1].loaded_root, s.config));
  assert.ok(!fs.existsSync(path.join(receipt.hosts[0].loaded_root, "tests")), "excluded files are not installed");
  const registry = readJson(registryPath(s.tmp.env));
  assert.equal(registry.plugins.example.kit_version, "1.0.0");
  assert.equal(registry.plugins.example.config_file, path.join(receipt.marketplace.dir, "plugins", "example", "kit.config.json"));
  assert.deepEqual(s.ledger.lines, [{ name: "example", line: { kind: "ci", head: s.v2, run_id: receipt.ci.run_id } }]);
  assert.equal(s.doctor.calls.length, 1);
  assert.deepEqual(s.doctor.calls[0], { mode: "starts", hosts: ["claude", "codex"], selfUpdate: false, offline: true, home: s.tmp.home });
  const state = await installedState({ config: s.config, home: s.tmp.home, env: s.tmp.env, probes: s.probes });
  assert.deepEqual(state.hosts.map((host) => [host.host, host.commit, host.commit_source]), [["claude", s.v2, "receipt"], ["codex", s.v2, "receipt"]]);

  const p = setup({ hooks: true, codexInventory: "modified" });
  const pending = await p.run();
  assert.equal(pending.outcome, "pending-review");
  assert.equal(pending.exit_code, 3);
  const pendingReceipt = readReceipt({ config: p.config, env: p.tmp.env });
  assertValid("install-receipt", pendingReceipt);
  assert.equal(pendingReceipt.status, "pending-review");
  assert.equal(pendingReceipt.hosts.find((host) => host.host === "codex").outcome, "pending-review");
  assert.match(pendingReceipt.next_steps[0], /\/hooks/);
  assert.match(pendingReceipt.next_steps[0], /That step stays yours/);
});

test("I9: install rollback after a success puts back the previous source, digest and receipt", async () => {
  const s = setup();
  assert.equal((await s.run({ ref: s.v1 })).outcome, "installed");
  const v1Receipt = fs.readFileSync(receiptPath({ config: s.config, env: s.tmp.env }));
  const v1Profiles = profiles(s.tmp);
  const v1Stage = readReceipt({ config: s.config, env: s.tmp.env }).marketplace.dir;
  const v1Digest = readReceipt({ config: s.config, env: s.tmp.env }).payload.digest;
  assert.equal((await s.run({ ref: s.v2 })).outcome, "installed");
  assert.notEqual(knownMarketplaces(s.tmp).example.source.path, v1Stage);

  const result = await rollback({ config: s.config, home: s.tmp.home, env: s.tmp.env, probes: s.probes });
  assert.equal(result.rolledBack, true, result.reason);
  assert.equal(knownMarketplaces(s.tmp).example.source.path, v1Stage);
  assert.match(codexConfig(s.tmp), new RegExp(`source = "${v1Stage.replaceAll("/", "\\/")}"`));
  const state = await installedState({ config: s.config, home: s.tmp.home, env: s.tmp.env, probes: s.probes });
  assert.deepEqual(state.hosts.map((host) => host.digest), [v1Digest, v1Digest]);
  assert.deepEqual(fs.readFileSync(receiptPath({ config: s.config, env: s.tmp.env })), v1Receipt, "the previous receipt is restored byte for byte");
  assert.deepEqual(diffTrees(v1Profiles.claude, profiles(s.tmp).claude), []);
  assert.deepEqual(diffTrees(v1Profiles.codex, profiles(s.tmp).codex), []);
});

test("I10: --local-build into the real home is refused with exit 2 and nothing written", async () => {
  const s = setup();
  const repo = makeTempDir();
  writeFiles(repo, repoFiles({ version: "3.0.0" }));
  const before = snapshotTree(s.tmp.home);
  const result = await s.run({ ref: undefined, localBuild: { dir: repo }, probes: { ...s.probes, realHomes: [s.tmp.home] } });
  assert.deepEqual([result.outcome, result.exit_code, result.code], ["refused", 2, "local-build-real-home"]);
  assert.deepEqual(diffTrees(before, snapshotTree(s.tmp.home)), []);
  assert.equal(s.cli.calls.length, 0);
  const noHome = await install({ config: s.config, localBuild: { dir: repo }, env: s.tmp.env, probes: s.probes });
  assert.deepEqual([noHome.exit_code, noHome.code], [2, "local-build-needs-home"]);
});

test("a local build installs a working tree into a throwaway home, with no receipt", async () => {
  const s = setup();
  const repo = makeTempDir();
  writeFiles(repo, repoFiles({ version: "3.0.0" }));
  const result = await s.run({ ref: undefined, localBuild: { dir: repo } });
  assert.equal(result.outcome, "installed", result.reason);
  assert.equal(readReceipt({ config: s.config, env: s.tmp.env }), null);
  const state = await installedState({ config: s.config, home: s.tmp.home, env: s.tmp.env, probes: s.probes });
  assert.deepEqual(state.hosts.map((host) => host.version), ["3.0.0", "3.0.0"]);
  assert.deepEqual(s.world.calls, [], "a local build never asks GitHub");
});

test("I11: the first install over a legacy directory marketplace snapshots it, and undo re-adds the snapshot", async () => {
  const s = setup({ failOn: [{ host: "codex", args: ["plugin", "add"], times: 1 }] });
  const legacy = path.join(s.tmp.home, "legacy", "example-marketplace");
  const files = payloadFiles({ version: "0.9.0", marker: " legacy" });
  seedLegacy({ kind: "directory", dir: legacy, config: s.config, files, version: "0.9.0", home: s.tmp.home, cli: createFakeHostCli(), hosts: s.hosts, writeManifests: writeMarketplaceManifests });
  const legacyDigest = digestOf(path.join(legacy, "plugins", "example"), s.config);
  const result = await s.run();
  assert.equal(result.outcome, "rolled-back");
  const record = readJson(result.transaction);
  const snapshot = record.hosts[0].source_before.snapshot;
  assert.match(path.basename(snapshot), new RegExp(`^previous-0\\.9\\.0-${legacyDigest.slice(0, 12)}$`));
  assert.equal(digestOf(path.join(snapshot, "plugins", "example"), s.config), legacyDigest);
  assert.equal(knownMarketplaces(s.tmp).example.source.path, snapshot, "Claude Code now loads the snapshot");
  assert.match(codexConfig(s.tmp), new RegExp(`source = "${snapshot.replaceAll("/", "\\/")}"`));
  const state = await installedState({ config: s.config, home: s.tmp.home, env: s.tmp.env, probes: s.probes });
  assert.deepEqual(state.hosts.map((host) => host.digest), [legacyDigest, legacyDigest]);
  assert.equal(readReceipt({ config: s.config, env: s.tmp.env }), null);
});

test("I11: the first install over a GitHub marketplace snapshots it; undo re-adds the snapshot, never the GitHub head", async () => {
  const s = setup({ failOn: [{ host: "codex", args: ["plugin", "add"], times: 1 }] });
  const files = payloadFiles({ version: "0.8.0", marker: " from github" });
  seedLegacy({ kind: "github", config: s.config, files, version: "0.8.0", home: s.tmp.home, cli: s.cli, hosts: s.hosts, writeManifests: writeMarketplaceManifests });
  const legacyRoot = path.join(s.tmp.claudeProfile, "plugins", "cache", "example", "example", "0.8.0");
  const legacyDigest = digestOf(legacyRoot, s.config);
  const result = await s.run();
  assert.equal(result.outcome, "rolled-back");
  assert.equal(result.undo.restored, true, result.undo.problems.join(" "));
  const record = readJson(result.transaction);
  assert.deepEqual(record.hosts.map((host) => host.source_before.kind), ["github", "git"]);
  const snapshot = record.hosts[0].source_before.snapshot;
  assert.equal(record.hosts[1].source_before.snapshot, snapshot, "both hosts held the same copy, so one snapshot");
  const added = s.cli.calls.filter((call) => call.args[2] === "add" && call.args[1] === "marketplace").map((call) => call.args[3]);
  assert.ok(added.every((source) => path.isAbsolute(source) && !source.includes("github.com") && source !== s.config.github.repo), added.join(", "));
  assert.ok(added.includes(snapshot));
  const state = await installedState({ config: s.config, home: s.tmp.home, env: s.tmp.env, probes: s.probes });
  assert.deepEqual(state.hosts.map((host) => host.digest), [legacyDigest, legacyDigest]);
});

test("the install lock: a held lock refuses a second install (install-locked) and changes nothing", async () => {
  const s = setup();
  const release = acquireLock(path.join(pluginDataDir("example", s.tmp.env), "install", "lock"));
  try {
    const before = snapshotTree(s.tmp.home);
    const result = await s.run();
    assert.deepEqual([result.outcome, result.exit_code, result.code], ["refused", 1, "install-locked"]);
    assert.deepEqual(diffTrees(before, snapshotTree(s.tmp.home)), []);
    assert.equal(s.cli.calls.length, 0);
  } finally {
    release();
  }
});

test("the install lock: two installs at once, one installs and the other is refused", async () => {
  const s = setup();
  const results = await Promise.all([s.run({ ref: s.v2 }), s.run({ ref: s.v2 })]);
  const outcomes = results.map((result) => result.code ?? result.outcome).sort();
  assert.deepEqual(outcomes, ["install-locked", "installed"]);
});

test("no host in use exits 4; a host in use without its command is refused before any change", async () => {
  const s = setup();
  fs.rmSync(s.tmp.claudeProfile, { recursive: true });
  fs.rmSync(s.tmp.codexHome, { recursive: true });
  const rig = makeRig({ world: s.world, executables: { claude: null, codex: null } });
  const none = await install({ config: s.config, ref: "main", home: s.tmp.home, env: s.tmp.env, probes: rig.probes });
  assert.deepEqual([none.outcome, none.exit_code], ["no-host", 4]);
  const missing = await install({ config: s.config, machine: { hosts: ["claude"] }, ref: "main", home: s.tmp.home, env: s.tmp.env, probes: rig.probes });
  assert.deepEqual([missing.outcome, missing.exit_code, missing.code], ["refused", 1, "host-cli-missing"]);
});

test("a failing check after install rolls back; a check that cannot run leaves the install unproved (exit 1)", async () => {
  const s = setup();
  assert.equal((await s.run({ ref: s.v1 })).outcome, "installed");
  const v1Profiles = profiles(s.tmp);
  const badDoctor = async () => ({ outcome: "failed", exit_code: 1, hosts: [], summary: "planted fault" });
  const failed = await s.run({ ref: s.v2, probes: { ...s.probes, doctor: badDoctor } });
  assert.deepEqual([failed.outcome, failed.exit_code, failed.code], ["rolled-back", 1, "check-failed"]);
  assert.deepEqual(diffTrees(v1Profiles.claude, profiles(s.tmp).claude), []);
  assert.equal(readReceipt({ config: s.config, env: s.tmp.env }).commit, s.v1);
  const unproved = await s.run({ ref: s.v2, probes: { ...s.probes, doctor: async () => { throw new Error("doctor module missing"); } } });
  assert.deepEqual([unproved.outcome, unproved.exit_code], ["installed-unproved", 1]);
  assert.equal(readReceipt({ config: s.config, env: s.tmp.env }).status, "installed-unproved");
});

/** A doctor report in the real doctor's shape: `faults` and `warnings` as [code, message, blocks?]. */
const doctorReport = ({ faults = [], warnings = [], display = "Example" }) => {
  const make = (severity) => ([code, message, blocks]) => ({ code, severity, message, ...(blocks ? { blocks } : {}), host: "claude" });
  const findings = [...faults.map(make("fault")), ...warnings.map(make("warning"))];
  const failed = faults.length > 0;
  return {
    outcome: failed ? "failed" : "ok", exit_code: failed ? 1 : 0,
    hosts: [{ host: "claude", outcome: failed ? "failed" : "ok", level: failed ? null : "enabled", findings }, { host: "codex", outcome: "ok", level: "enabled", findings: [] }],
    plugin_checks: [],
    summary: failed ? `${display} doctor: ${faults.length} problem${faults.length === 1 ? "" : "s"}, so ${display} would not work fully. First: ${faults[0][1]}` : `${display} doctor: no fault found.`,
  };
};

test("SD-ROLLBACK: faults of this machine only (a blocked workflow, a missing tool or outside skill) keep the install: exit 1, the doctor's first line and the not_used hint", async () => {
  const s = setup();
  assert.equal((await s.run({ ref: s.v1 })).outcome, "installed");
  const machineOnly = async () => doctorReport({
    faults: [
      ["skill-blocked", "make-teaser can't run: the outside skill voice-lab is missing in Claude Code. Install it, or mark make-teaser as not used on this machine.", ["make-teaser"]],
      ["skill-blocked", "build-deck can't run: poppler is not installed. Install it, or mark build-deck as not used on this machine.", ["build-deck"]],
      ["binary-missing", "Example uses the magick command (images), but it was not found on PATH."],
    ],
    warnings: [["outside-skill-missing", "Claude Code: the outside skill voice-lab was not found in a standalone skill folder or an installed plugin (narration)"]],
  });
  const kept = await s.run({ ref: s.v2, probes: { ...s.probes, doctor: machineOnly } });
  assert.deepEqual([kept.outcome, kept.exit_code], ["installed-with-problems", 1], kept.reason);
  assert.equal(kept.undo, undefined, "nothing was undone");
  assert.match(kept.reason, /Example doctor: 3 problems, so Example would not work fully\. First: make-teaser can't run/);
  assert.match(kept.reason, /not_used/);
  assert.match(kept.reason, /make-teaser, build-deck/);
  assert.ok(kept.reason.includes(path.join(s.tmp.env.HARNESS_KIT_CONFIG_HOME, "harness-kit", "machine.json")), kept.reason);
  assert.doesNotMatch(kept.reason, /previous copy/);
  const receipt = readReceipt({ config: s.config, env: s.tmp.env });
  assert.equal(receipt.commit, s.v2, "the new copy stays installed");
  assert.equal(receipt.status, "installed");
  assert.deepEqual([receipt.doctor.outcome, receipt.doctor.exit_code], ["failed", 1]);
  assert.equal(receipt.hosts.find((entry) => entry.host === "claude").outcome, "failed");
  assert.ok(receipt.next_steps.some((step) => /not_used/.test(step)));
  assert.equal(readJson(kept.transaction).status, "COMPLETED");
  assert.deepEqual(kept.next_steps, receipt.next_steps);
});

test("SD-ROLLBACK: an install-integrity fault still undoes the install, even beside faults of the machine, and says which one", async () => {
  const s = setup();
  assert.equal((await s.run({ ref: s.v1 })).outcome, "installed");
  for (const code of ["not-installed", "install-folder-missing", "manifest-unreadable", "version-mismatch", "required-skill-missing", "payload-digest-mismatch", "duplicate-registration", "plugin-disabled", "native-start-failed"]) {
    const mixed = async () => doctorReport({ faults: [
      ["skill-blocked", "build-deck can't run: poppler is not installed. Install it, or mark build-deck as not used on this machine.", ["build-deck"]],
      [code, `Claude Code: planted ${code} for Example.`],
    ] });
    const result = await s.run({ ref: s.v2, probes: { ...s.probes, doctor: mixed } });
    assert.deepEqual([result.outcome, result.exit_code, result.code], ["rolled-back", 1, "check-failed"], code);
    assert.match(result.reason, new RegExp(`planted ${code}`), code);
    assert.equal(readReceipt({ config: s.config, env: s.tmp.env }).commit, s.v1, `${code}: the previous copy is back`);
  }
  // Any other fault (a hook switched off by policy, an old standalone copy) is the machine's: the install stays.
  const other = await s.run({ ref: s.v2, probes: { ...s.probes, doctor: async () => doctorReport({ faults: [["standalone-copy", "An old copy of one is still at ~/.claude/skills/one."]] }) } });
  assert.deepEqual([other.outcome, other.exit_code], ["installed-with-problems", 1]);
  assert.doesNotMatch(other.reason, /not_used/, "no workflow to mark: no hint");
  // Codex hooks still waiting for review keep their line beside the machine's problems.
  const waiting = async () => {
    const report = doctorReport({ faults: [["standalone-copy", "An old copy of one is still at ~/.claude/skills/one."]] });
    report.hosts[1].outcome = "pending-review";
    return report;
  };
  const pending = await s.run({ ref: s.v1, probes: { ...s.probes, doctor: waiting } });
  assert.equal(pending.outcome, "installed-with-problems");
  assert.ok(pending.next_steps.some((step) => /type \/hooks/.test(step)), pending.next_steps.join(" | "));
});

test("SD-ROLLBACK: a first install that fails its check is removed again, and never says a previous copy was put back", async () => {
  const s = setup();
  const failing = async () => doctorReport({ faults: [["required-skill-missing", "Claude Code: the required skill one is missing from the installed copy."]] });
  const first = await s.run({ ref: s.v2, probes: { ...s.probes, doctor: failing } });
  assert.deepEqual([first.outcome, first.exit_code, first.undo.restored], ["rolled-back", 1, true]);
  assert.doesNotMatch(first.reason, /previous copy/);
  assert.match(first.reason, /there was no copy before/);
  assert.equal(readReceipt({ config: s.config, env: s.tmp.env }), null);
});

test("SD-ROLLBACK: self-update reports a kept install with problems as installed, exit 1, with the doctor's line", async () => {
  const s = setup();
  assert.equal((await s.run({ ref: s.v1 })).outcome, "installed");
  const machineOnly = async () => doctorReport({ faults: [["skill-blocked", "build-deck can't run: poppler is not installed. Install it, or mark build-deck as not used on this machine.", ["build-deck"]]] });
  const result = await selfUpdate({
    configs: [s.config], machine: { self_update: { mode: "live" } }, home: s.tmp.home, env: s.tmp.env, trigger: "manual", force: true,
    probes: { ...s.probes, doctor: machineOnly },
  });
  const [entry] = result.entries;
  assert.equal(entry.decision, "install");
  assert.deepEqual([entry.outcome, entry.exit_code], ["installed", 1]);
  assert.match(entry.message, /is installed from GitHub/);
  assert.match(entry.message, /build-deck can't run/);
  assert.equal(result.exit_code, 1);
  assert.equal(readReceipt({ config: s.config, env: s.tmp.env }).commit, s.v2);
});

test("the doctor sees the new receipt during the check (a provisional receipt is written first)", async () => {
  const s = setup();
  assert.equal((await s.run({ ref: s.v1 })).outcome, "installed");
  const second = await s.run({ ref: s.v2 });
  assert.equal(second.outcome, "installed", second.reason);
  assert.equal(readReceipt({ config: s.config, env: s.tmp.env }).previous.commit, s.v1);
});

// ---------------------------------------------------------------------------
// Review fixes B2-1, B2-2, B2-N3, B2-N4

const stageRootOf = (tmp) => path.join(tmp.home, ".local", "share", "example", "marketplaces");

for (const [label, sharedData] of [["the data folder comes from HOME", false], ["the data folder is set explicitly, so it is shared", true]]) {
  test(`B2-1: a local build into a throwaway home leaves the real home's receipt, records and profiles as they were (${label})`, async () => {
    const s = setup();
    const env = { ...s.tmp.env };
    if (!sharedData) delete env.HARNESS_KIT_DATA_HOME;
    const realRun = (ref) => install({ config: s.config, machine: {}, ref, home: s.tmp.home, env, probes: s.probes });
    assert.equal((await realRun(s.v1)).outcome, "installed");
    assert.equal((await realRun(s.v2)).outcome, "installed");
    const realReceipt = fs.readFileSync(receiptPath({ config: s.config, env }));
    const realBefore = snapshotTree(s.tmp.home);

    const trial = makeTempHome({ prefix: "harness-kit-trial-" });
    const repo = makeTempDir();
    writeFiles(repo, repoFiles({ version: "3.0.0" }));
    const result = await install({ config: s.config, machine: {}, home: trial.home, env, probes: s.probes, localBuild: { dir: repo } });
    assert.equal(result.outcome, "installed", result.reason);
    const trialState = await installedState({ config: s.config, home: trial.home, env, probes: s.probes });
    assert.deepEqual(trialState.hosts.map((host) => host.version), ["3.0.0", "3.0.0"]);

    const trialData = installDataDir({ config: s.config, env, home: trial.home });
    const changes = diffTrees(realBefore, snapshotTree(s.tmp.home));
    if (sharedData) {
      assert.ok(trialData.startsWith(path.join(s.tmp.home, ".local", "share", "example", "homes") + path.sep), trialData);
      assert.ok(changes.every((change) => change.startsWith("added .local/share/example/homes")), changes.join(", "));
    } else {
      assert.ok(trialData.startsWith(trial.home + path.sep), trialData);
      assert.deepEqual(changes, [], "nothing under the real home changed");
    }
    assert.deepEqual(fs.readFileSync(receiptPath({ config: s.config, env })), realReceipt, "the real receipt is byte-identical");
    const back = await rollback({ config: s.config, home: s.tmp.home, env, probes: s.probes });
    assert.equal(back.rolledBack, true, back.reason);
    assert.equal(readReceipt({ config: s.config, env }).commit, s.v1);
  });
}

test("B2-1: an install into a throwaway home that crashed is never undone against the real home; only that home's recovery undoes it", async () => {
  const s = setup();
  assert.equal((await s.run({ ref: s.v1 })).outcome, "installed");
  const realBefore = profiles(s.tmp);
  const realReceipt = fs.readFileSync(receiptPath({ config: s.config, env: s.tmp.env }));
  const trial = makeTempHome({ prefix: "harness-kit-trial-" });
  const repo = makeTempDir();
  writeFiles(repo, repoFiles({ version: "3.0.0" }));
  // A local-build trial into the throwaway home, with the real home's environment, dies at Codex's `plugin add`.
  const child = runCrashChild({ tmp: s.tmp, home: trial.home, localBuild: repo, crash: { host: "codex", args: ["plugin", "add"] } });
  assert.equal(child.status, 70, child.stderr);
  assert.ok(fs.readdirSync(child.tmpDir).some((name) => name.startsWith("harness-kit-install-")), "the crashed install left its scratch in the child's own temp folder, which cleanup() removes");
  assert.deepEqual(interruptedRecords({ config: s.config, env: s.tmp.env }), [], "the real home has no interrupted install");
  const trialRecords = interruptedRecords({ config: s.config, env: s.tmp.env, home: trial.home });
  assert.equal(trialRecords.length, 1);
  assert.equal(trialRecords[0].home, trial.home);

  // The real home's daily self-update (report-only, so it installs nothing itself) leaves the real install alone.
  const rig = makeRig({ world: s.world });
  const daily = await selfUpdate({ configs: [s.config], machine: { self_update: { mode: "report-only" } }, home: s.tmp.home, env: s.tmp.env, probes: rig.probes });
  assert.deepEqual([daily.entries[0].relation, daily.entries[0].decision, daily.entries[0].installed.commit], ["behind", "would-install", s.v1]);
  assert.deepEqual(rig.cli.calls, [], "no host command ran against the real home");
  assert.deepEqual(diffTrees(realBefore.claude, profiles(s.tmp).claude), []);
  assert.deepEqual(diffTrees(realBefore.codex, profiles(s.tmp).codex), []);
  assert.deepEqual(fs.readFileSync(receiptPath({ config: s.config, env: s.tmp.env })), realReceipt);
  assert.equal(readJson(trialRecords[0].file).status, "STARTED", "the trial's record is left for the trial home");

  // The trial home's own recovery undoes it, in the trial's profiles only.
  const recovered = await recoverInterrupted({ config: s.config, home: trial.home, env: s.tmp.env, probes: rig.probes });
  assert.equal(recovered.recovered.length, 1);
  assert.equal(recovered.recovered[0].restored, true, recovered.recovered[0].problems.join(" "));
  assert.ok(rig.cli.calls.length > 0);
  for (const call of rig.cli.calls) {
    assert.ok(call.profile.startsWith(trial.home + path.sep), `${call.host} ${call.args.join(" ")} ran in ${call.profile}`);
    assert.equal(call.home, trial.home);
  }
  const trialState = await installedState({ config: s.config, home: trial.home, env: s.tmp.env, probes: rig.probes });
  assert.deepEqual(trialState.hosts.map((host) => host.registered), [0, 0]);
  assert.deepEqual(diffTrees(realBefore.claude, profiles(s.tmp).claude), []);
});

test("B2-1: a STARTED record that names another home, or no home, is skipped and never undone here", async () => {
  const s = setup();
  const first = await s.run({ ref: s.v1 });
  assert.equal(first.outcome, "installed");
  const records = path.join(installDataDir({ config: s.config, env: s.tmp.env, home: s.tmp.home }), "install", "records");
  const real = readJson(first.transaction);
  for (const [id, home] of [["X-other-home", makeTempDir("harness-kit-elsewhere-")], ["X-no-home", null]]) {
    const copy = { ...real, id, status: "STARTED", file: path.join(records, id, "record.json") };
    if (home) copy.home = home; else delete copy.home;
    fs.mkdirSync(path.dirname(copy.file), { recursive: true });
    fs.writeFileSync(copy.file, `${JSON.stringify(copy, null, 2)}\n`);
  }
  const before = profiles(s.tmp);
  const rig = makeRig({ world: s.world });
  const result = await recoverInterrupted({ config: s.config, home: s.tmp.home, env: s.tmp.env, probes: rig.probes });
  assert.deepEqual(result.recovered, []);
  assert.deepEqual(result.skipped.map((entry) => entry.id).sort(), ["X-no-home", "X-other-home"]);
  assert.deepEqual(rig.cli.calls, [], "no host command ran");
  assert.deepEqual(diffTrees(before.claude, profiles(s.tmp).claude), []);
  assert.deepEqual(diffTrees(before.codex, profiles(s.tmp).codex), []);
  const next = await install({ config: s.config, machine: {}, ref: s.v2, home: s.tmp.home, env: s.tmp.env, probes: rig.probes });
  assert.equal(next.outcome, "installed", next.reason);
  assert.deepEqual(next.recovered, []);
});

test("B2-2: only one step back is kept: a second rollback finds the older copy gone, refuses (previous-copy-gone, exit 1) and changes nothing", async () => {
  const s = setup();
  const v3 = s.world.commit({ files: repoFiles({ version: "1.2.0" }), message: "v3" });
  s.world.passCI(v3);
  for (const ref of [s.v1, s.v2, v3]) assert.equal((await s.run({ ref })).outcome, "installed");
  assert.equal(fs.existsSync(path.join(stageRootOf(s.tmp), `1.0.0-${s.v1.slice(0, 12)}`)), false, "the v1 stage folder was pruned");
  const first = await rollback({ config: s.config, home: s.tmp.home, env: s.tmp.env, probes: s.probes });
  assert.deepEqual([first.rolledBack, first.exit_code], [true, 0], first.reason);
  assert.equal(readReceipt({ config: s.config, env: s.tmp.env }).commit, s.v2);

  const before = snapshotTree(s.tmp.home);
  const rig = makeRig({ world: s.world });
  const second = await rollback({ config: s.config, home: s.tmp.home, env: s.tmp.env, probes: rig.probes });
  assert.deepEqual([second.rolledBack, second.exit_code, second.code], [false, 1, "previous-copy-gone"]);
  assert.match(second.reason, /Nothing was changed/);
  assert.deepEqual(rig.cli.calls, [], "no host command ran");
  assert.deepEqual(diffTrees(before, snapshotTree(s.tmp.home)), [], "profiles, receipt, records and stages are unchanged");
  const state = await installedState({ config: s.config, home: s.tmp.home, env: s.tmp.env, probes: s.probes });
  assert.deepEqual(state.hosts.map((host) => [host.registered, host.commit]), [[1, s.v2], [1, s.v2]], "v2 still loads in both hosts");
});

test("B2-2: a rollback whose undo cannot be confirmed keeps the current receipt, marks the record ROLLBACK_INCOMPLETE and tells the owner; a retry then completes", async () => {
  const s = setup();
  assert.equal((await s.run({ ref: s.v1 })).outcome, "installed");
  const v1Receipt = fs.readFileSync(receiptPath({ config: s.config, env: s.tmp.env }));
  assert.equal((await s.run({ ref: s.v2 })).outcome, "installed");
  const v2Receipt = fs.readFileSync(receiptPath({ config: s.config, env: s.tmp.env }));
  const failing = makeRig({ world: s.world, failOn: [{ host: "codex", args: ["plugin", "add"] }] });
  const result = await rollback({ config: s.config, home: s.tmp.home, env: s.tmp.env, probes: failing.probes });
  assert.deepEqual([result.rolledBack, result.exit_code, result.code], [false, 1, "rollback-incomplete"]);
  assert.deepEqual(fs.readFileSync(receiptPath({ config: s.config, env: s.tmp.env })), v2Receipt, "the receipt is not swapped for v1's");
  assert.equal(readJson(readReceipt({ config: s.config, env: s.tmp.env }).transaction.record).status, "ROLLBACK_INCOMPLETE");
  const notices = readNotices({ env: s.tmp.env });
  assert.equal(notices.length, 1);
  assert.match(notices[0].message, /could not be fully undone/);
  const retry = await rollback({ config: s.config, home: s.tmp.home, env: s.tmp.env, probes: s.probes });
  assert.equal(retry.rolledBack, true, retry.reason);
  assert.deepEqual(fs.readFileSync(receiptPath({ config: s.config, env: s.tmp.env })), v1Receipt);
});

test("B2-1: a GitHub install into a throwaway home keeps its receipt there and leaves the self-update registry alone", async () => {
  const s = setup();
  const env = { ...s.tmp.env };
  delete env.HARNESS_KIT_DATA_HOME;
  const trial = makeTempHome({ prefix: "harness-kit-trial-" });
  const result = await install({ config: s.config, machine: {}, ref: s.v2, home: trial.home, env, probes: s.probes });
  assert.equal(result.outcome, "installed", result.reason);
  assert.ok(result.receipt_file.startsWith(trial.home + path.sep), result.receipt_file);
  assert.equal(readReceipt({ config: s.config, env }), null, "the real home has no receipt");
  assert.equal(readReceipt({ config: s.config, env, home: trial.home }).commit, s.v2);
  assert.equal(fs.existsSync(registryPath(env)), false, "the registry was not written");
  assert.ok(result.warnings.some((warning) => /self-update registry was not changed/.test(warning)));
  assert.equal(s.doctor.calls.length, 1, "the check ran and saw the trial's own receipt");
});

test("B2-N3: the real-home guard sees through letter case on a case-insensitive disk", async (t) => {
  const s = setup();
  const variant = path.join(path.dirname(s.tmp.home), path.basename(s.tmp.home).toUpperCase());
  if (variant === s.tmp.home || !fs.existsSync(variant)) { t.skip("this disk is case-sensitive"); return; }
  const repo = makeTempDir();
  writeFiles(repo, repoFiles({ version: "3.0.0" }));
  const before = snapshotTree(s.tmp.home);
  const result = await s.run({ ref: undefined, home: variant, localBuild: { dir: repo }, probes: { ...s.probes, realHomes: [s.tmp.home] } });
  assert.deepEqual([result.outcome, result.exit_code, result.code], ["refused", 2, "local-build-real-home"]);
  assert.deepEqual(diffTrees(before, snapshotTree(s.tmp.home)), []);
  assert.equal(s.cli.calls.length, 0);
});

test("B2-N4: rollback puts the previous receipt back through a temporary file and a rename, never by writing over it in place", async () => {
  const s = setup();
  assert.equal((await s.run({ ref: s.v1 })).outcome, "installed");
  assert.equal((await s.run({ ref: s.v2 })).outcome, "installed");
  const file = receiptPath({ config: s.config, env: s.tmp.env });
  const before = fs.statSync(file).ino;
  assert.equal((await rollback({ config: s.config, home: s.tmp.home, env: s.tmp.env, probes: s.probes })).rolledBack, true);
  assert.notEqual(fs.statSync(file).ino, before, "a rename gives the receipt a new inode");
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((name) => name.includes(".tmp-")), [], "no temporary file is left");
});

test("an install whose undo cannot be completed says so (never \"the previous copy was put back\") and leaves a notice", async () => {
  const s = setup();
  assert.equal((await s.run({ ref: s.v1 })).outcome, "installed");
  const rig = makeRig({ world: s.world, failOn: [{ host: "codex", args: ["plugin", "add"], times: 2 }] });
  const result = await install({ config: s.config, machine: {}, ref: s.v2, home: s.tmp.home, env: s.tmp.env, probes: rig.probes });
  assert.deepEqual([result.outcome, result.exit_code, result.undo.restored], ["rolled-back", 1, false]);
  assert.match(result.reason, /could not be fully put back/);
  assert.doesNotMatch(result.reason, /so the previous copy was put back/);
  assert.equal(readJson(result.transaction).status, "ROLLBACK_INCOMPLETE");
  assert.equal(readNotices({ env: s.tmp.env }).length, 1);
});
