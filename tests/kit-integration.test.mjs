/**
 * Super-outer on the harness kit (harness-kit/DESIGN.md §14.4 step 7): the
 * repository's kit.config.json, the super-outer-bundle install adapter, the
 * doctor's extra checks and the commands handed to the kit. Fakes and
 * throwaway folders only; nothing here reaches GitHub or a real host.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { loadConfig } from "../harness-kit/lib/config.mjs";
import { adapterFor } from "../harness-kit/lib/install.mjs";
import { createFakeWorld } from "../harness-kit/tests/helpers/fake-github.mjs";
import { ARTIFACT_NAME, INSTALL_EXIT, installFromGitHub, REQUIRED_JOBS } from "../scripts/install-from-github.mjs";
import { KIT_COMMANDS, runCli } from "../src/cli.mjs";
import { createSuperOuterBundleAdapter } from "../src/kit-install-adapter.mjs";
import { doctorChecks, KIT_OWN_CODES } from "../src/kit-checks.mjs";
import { doctorSaying } from "./helpers/fake-doctor.mjs";
import { fakeGh } from "./helpers/fake-gh.mjs";
import { fakeRecords, installFakeHosts, useFakeHosts } from "./helpers/fake-hosts.mjs";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { SCRATCH_COMMIT, scratchBundle, scratchFolder } from "./helpers/scratch-bundle.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const scratch = (name) => fs.realpathSync(tempDir(`so-kit-${name}-`));
const capture = () => {
  let text = "";
  return { write: (value) => { text += value; return true; }, get text() { return text; } };
};
const config = () => JSON.parse(JSON.stringify(loadConfig({ file: path.join(ROOT, "kit.config.json") })));

test("kit.config.json loads, names every skill this repository ships as required, and matches what the installer proves", () => {
  const loaded = loadConfig({ file: path.join(ROOT, "kit.config.json") });
  assert.equal(loaded.plugin.id, "super-outer");
  assert.equal(loaded.install.adapter, "super-outer-bundle");
  assert.equal(loaded.ci.artifact.name, ARTIFACT_NAME);
  assert.deepEqual([...loaded.ci.required_jobs].sort(), [...REQUIRED_JOBS].sort());
  const shipped = fs.readdirSync(path.join(ROOT, "skills")).filter((name) => fs.existsSync(path.join(ROOT, "skills", name, "SKILL.md"))).sort();
  assert.deepEqual([...loaded.skills.required].sort(), shipped);
  assert.ok(loaded.install.payload.exclude.includes("harness-kit/tests/**"), "the package ships the kit without its tests");
  assert.equal(fs.existsSync(path.join(ROOT, loaded.extra_checks)), true);
});

test("the super-outer-bundle adapter is registered when the Super-outer CLI loads the kit", () => {
  const adapter = adapterFor({ install: { adapter: "super-outer-bundle" } });
  assert.equal(adapter.id, "super-outer-bundle");
});

test("adapter resolve: the kit's CI verdict with the required jobs from kit.config.json; a passed commit resolves, a failed one is refused", async () => {
  const c = config();
  const world = createFakeWorld({ repo: c.github.repo, branch: c.github.branch, workflowPath: c.ci.workflow_path, requiredJobs: c.ci.required_jobs });
  const good = world.commit({ files: { "plugin.json": "{}\n" }, message: "good" });
  world.passCI(good);
  const adapter = createSuperOuterBundleAdapter({});
  const resolved = await adapter.resolve({ config: c, ref: "main", github: world.github() });
  assert.equal(resolved.commit, good);
  assert.equal(resolved.verdict.passed, true);
  const bad = world.commit({ files: { "plugin.json": "{\"v\":2}\n" }, message: "bad" });
  world.failCI(bad, c.ci.required_jobs[0], "failure");
  await assert.rejects(adapter.resolve({ config: c, ref: "main", github: world.github() }), (error) => error.code === "failed-job");
  // A config that names another artifact than the one the installer proves is refused before anything is asked.
  const other = config();
  other.ci.artifact.name = "something-else";
  await assert.rejects(adapter.resolve({ config: other, ref: "main", github: world.github() }), { code: "config-mismatch" });
});

test("adapter fetch, apply, undo and currentCommit delegate to Super-outer's installer and map its outcomes", async () => {
  const c = config();
  const commit = "a".repeat(40);
  const calls = [];
  const deps = {
    gh: { fake: true },
    fetchVerifiedBundle: (options) => { calls.push(["fetch", options.ref, options.repository]); return { ref: options.ref, commit, bundle: { manifest: { version: "7.0.0" } }, verified: {}, downloaded: "/nowhere" }; },
    extractVerifiedBundle: ({ destination }) => {
      const plugin = path.join(destination, "marketplace", "plugins", "super-outer");
      fs.mkdirSync(path.join(plugin, "skills", "super-outer"), { recursive: true });
      fs.writeFileSync(path.join(plugin, "skills", "super-outer", "SKILL.md"), "---\nname: super-outer\n---\n");
      fs.mkdirSync(path.join(plugin, "tests"), { recursive: true });
      fs.writeFileSync(path.join(plugin, "tests", "x.test.mjs"), "// excluded from the digest\n");
      return destination;
    },
    installFetchedBundle: async (options) => {
      calls.push(["install", options.home, options.live, options.components]);
      latestInstall = { id: "made-by-apply", status: "COMPLETED", undoable: true, previous: null };
      return { outcome: "installed", exit_code: 0, receipt: { commit } };
    },
    latestRecoveryRecord: () => latestInstall,
    rollbackGitHubInstall: async ({ home }) => { calls.push(["rollback", home]); return { rolledBack: true }; },
    runDoctor: async () => ({ outcome: "ok" }),
  };
  let latestInstall = null;
  const adapter = createSuperOuterBundleAdapter(deps);
  const fetched = await adapter.fetch({ config: c, commit, scratch: scratch("fetch") });
  assert.equal(fetched.version, "7.0.0");
  assert.match(fetched.digest, /^[a-f0-9]{64}$/);
  assert.equal(fetched.files, 1, "tests/** is outside the payload digest, as kit.config.json says");
  const home = scratch("home");
  const record = { hosts: [{ host: "claude" }, { host: "codex" }] };
  await adapter.apply({ config: c, home, env: isolatedEnv(), fetched, record, log: () => {}, persist: () => {} });
  assert.deepEqual(record.hosts.map((entry) => entry.applied), [true, true]);
  assert.deepEqual(calls.map((call) => call[0]), ["fetch", "install"]);
  assert.equal(calls[1][2], false, "the kit runs its own check after install, so the installer sends no live prompt");
  assert.equal(calls[1][3], undefined, "no choice of optional parts is passed, so the saved one is kept");
  assert.deepEqual(record.super_outer, { previous_install: null, install: "made-by-apply" }, "the record names the install this apply made");

  const failing = createSuperOuterBundleAdapter({ ...deps, installFetchedBundle: async () => ({ outcome: "rolled-back", reason: "the hook did not answer" }) });
  const failedRecord = { hosts: [{ host: "claude" }] };
  await assert.rejects(failing.apply({ config: c, home, env: isolatedEnv(), fetched, record: failedRecord, persist: () => {} }), (error) => error.code === "apply-failed" && /did not answer/.test(error.message));
  assert.equal(failedRecord.hosts[0].applied, false);

  assert.deepEqual(await adapter.undo({ home, record }), { restored: true, problems: [] });
  assert.deepEqual(calls.at(-1), ["rollback", home]);
  const stuck = createSuperOuterBundleAdapter({ ...deps, rollbackGitHubInstall: async () => ({ rolledBack: false, reason: "No verified install was found to roll back." }) });
  assert.deepEqual(await stuck.undo({ home, record }), { restored: false, problems: ["No verified install was found to roll back."] });
  // A transaction that names no install of its own undoes nothing.
  const before = calls.length;
  assert.equal((await adapter.undo({ home, record: { hosts: [] } })).untouched, true);
  assert.equal(calls.length, before, "nothing was rolled back");

  assert.equal(adapter.currentCommit({ home }), null);
  fs.mkdirSync(path.join(home, ".super-outer"), { recursive: true });
  fs.writeFileSync(path.join(home, ".super-outer", "install-receipt.json"), JSON.stringify({ provenance: "github-ci", commit }));
  assert.deepEqual(adapter.currentCommit({ home }), { commit, source: "receipt" });
});

// The verifier's edge of 11 Dec: the kit applied the commit already installed
// (no new record), then `npm run install:github` made a later install whose
// record names the same previous one. Undoing the kit's transaction took that
// later install for its own and rolled it back.
test("undoing a kit install that changed nothing leaves a later install made another way in place", async () => {
  const c = config();
  const commit = "b".repeat(40);
  const rollbacks = [];
  let latestInstall = { id: "working", status: "COMPLETED", undoable: true, previous: null };
  const adapter = createSuperOuterBundleAdapter({
    gh: { fake: true },
    fetchVerifiedBundle: () => ({ commit, bundle: { manifest: { version: "7.0.0" } }, verified: {}, downloaded: "/nowhere" }),
    extractVerifiedBundle: ({ destination }) => {
      fs.mkdirSync(path.join(destination, "marketplace", "plugins", "super-outer"), { recursive: true });
      return destination;
    },
    // The same commit is already installed: the installer changes nothing and makes no record.
    installFetchedBundle: async () => ({ outcome: "installed", exit_code: 0, receipt: { commit } }),
    latestRecoveryRecord: () => latestInstall,
    rollbackGitHubInstall: async ({ home }) => { rollbacks.push(home); return { rolledBack: true }; },
    runDoctor: async () => ({ outcome: "ok" }),
  });
  const home = scratch("home-noop");
  const fetched = await adapter.fetch({ config: c, commit, scratch: scratch("fetch-noop") });
  const record = { hosts: [{ host: "claude" }, { host: "codex" }] };
  await adapter.apply({ config: c, home, env: isolatedEnv(), fetched, record, log: () => {}, persist: () => {} });
  assert.deepEqual(record.super_outer, { previous_install: "working", install: null }, "this apply made no install");

  // Before anything else is installed, undoing it changes nothing and says so.
  assert.deepEqual(await adapter.undo({ home, record }), { restored: true, problems: [] });
  assert.deepEqual(rollbacks, []);

  // A later install made another way, whose record names the same previous one.
  latestInstall = { id: "later", status: "COMPLETED", undoable: true, previous: "working" };
  const undone = await adapter.undo({ home, record });
  assert.equal(undone.restored, false);
  assert.equal(undone.untouched, true);
  assert.equal(undone.code, "superseded");
  assert.match(undone.problems.join(" "), /later Super-outer install is now in charge/);
  assert.deepEqual(rollbacks, [], "the later install is not rolled back");

  // An apply that stopped before it could say what it made still undoes the install it left behind.
  const crashed = { hosts: [{ host: "claude", applied: "started" }], super_outer: { previous_install: "working", install: null } };
  assert.deepEqual(await adapter.undo({ home, record: crashed }), { restored: true, problems: [] });
  assert.deepEqual(rollbacks, [home]);
});

// ---------------------------------------------------------------------------
// The adapter with Super-outer's real installer, a real scratch bundle, stand-in
// hosts and a stand-in doctor: what `super-outer install --ref` and self-update do.

const RECEIPT = ".super-outer/install-receipt.json";
const readJsonFile = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

const arrangeRealInstall = async () => {
  const { artifact } = await scratchBundle();
  const home = scratchFolder("kit-adapter-home");
  const executables = installFakeHosts(scratchFolder("kit-adapter-hosts"));
  const restore = useFakeHosts(executables);
  const github = fakeGh({ commit: SCRATCH_COMMIT, artifactDirectory: artifact.directory });
  // The kit asks for the commit itself, not the branch.
  github.state.refs[SCRATCH_COMMIT] = SCRATCH_COMMIT;
  const doctor = doctorSaying({ claude: "running", codex: "running" });
  const adapter = createSuperOuterBundleAdapter({ gh: github.gh, runDoctor: doctor });
  const c = config();
  const savedChoice = () => readJsonFile(path.join(home, ".super-outer", "components.json")).components;
  const latest = () => readJsonFile(path.join(home, ".super-outer", "latest-github-install.json"));
  const install = (extra = {}) => installFromGitHub({ ref: github.ref, home, gh: github.gh, doctor, log: () => {}, ...extra });
  // One kit transaction's apply: the record is the one the kit keeps for it.
  const apply = async (record) => {
    const fetched = await adapter.fetch({ config: c, commit: SCRATCH_COMMIT, scratch: scratch("kit-fetch") });
    return adapter.apply({ config: c, home, env: isolatedEnv(), fetched, record, log: () => {}, persist: () => {} });
  };
  const failingHost = (host) => useFakeHosts(executables, { SUPER_OUTER_FAKE_FAIL_HOST: host });
  // The owner removes Super-outer from Claude Code: the same commit is no longer
  // what is installed, so the next install of it really changes the hosts. (The
  // private edition switches its status mod off here; the public package ships
  // no optional part.)
  const ownerRemovesClaudeCopy = () => {
    const file = path.join(home, ".claude", "plugins", "installed_plugins.json");
    const state = readJsonFile(file);
    state.records = state.records.filter((entry) => !String(entry.id || entry.pluginId).startsWith("super-outer@"));
    fs.writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
  };
  return { home, adapter, install, apply, failingHost, ownerRemovesClaudeCopy, savedChoice, latest, restore };
};
const kitRecord = () => ({ hosts: [{ host: "claude" }, { host: "codex" }] });

// The public package ships no optional part, so the saved choice is always
// none; this checks that the kit's path keeps it and installs only the core.
test("the kit's install path keeps the owner's saved choice and installs only the core", async () => {
  const { home, install, apply, savedChoice, restore } = await arrangeRealInstall();
  try {
    assert.equal((await install({ components: "none" })).exit_code, INSTALL_EXIT.ok);
    assert.deepEqual(savedChoice(), []);
    const claudeBefore = fakeRecords(home, "claude");
    // `super-outer install --ref` and every self-update go through the adapter with no choice of their own.
    await apply(kitRecord());
    assert.deepEqual(savedChoice(), [], "the saved choice is kept");
    assert.deepEqual(fakeRecords(home, "claude"), claudeBefore, "Claude Code holds the same install");
    assert.deepEqual(readJsonFile(path.join(home, RECEIPT)).components, []);
  } finally { restore(); }
});

test("undoing a failed kit install leaves the working install in place; undo touches only the install its own apply made", async () => {
  const { home, adapter, install, apply, failingHost, ownerRemovesClaudeCopy, savedChoice, latest, restore } = await arrangeRealInstall();
  try {
    // N: a working install, with its Claude Code copy removed since.
    assert.equal((await install({ components: "none" })).exit_code, INSTALL_EXIT.ok);
    ownerRemovesClaudeCopy();
    const working = readJsonFile(path.join(home, RECEIPT));
    const workingLatest = latest();
    const workingClaude = fakeRecords(home, "claude");
    const workingCodex = fakeRecords(home, "codex");

    // N+1 fails in Claude Code mid-install. Super-outer's installer puts N back itself; then the kit undoes its transaction.
    const failed = kitRecord();
    const restoreFailure = failingHost("claude");
    try { await assert.rejects(apply(failed), { code: "apply-failed" }); } finally { restoreFailure(); }
    const undone = await adapter.undo({ home, record: failed, log: () => {} });
    assert.equal(undone.restored, true, JSON.stringify(undone));
    assert.deepEqual(fakeRecords(home, "claude"), workingClaude, "Claude Code still has the working install");
    assert.deepEqual(fakeRecords(home, "codex"), workingCodex, "Codex still has the working install");
    assert.deepEqual(readJsonFile(path.join(home, RECEIPT)), working, "the working install's receipt is untouched");
    assert.deepEqual(latest(), workingLatest, "the working install's recovery record is still the latest, and still COMPLETED");
    assert.deepEqual(savedChoice(), []);

    // N+1 installs, then the kit's check after install fails: its undo puts N back, and only N+1 is undone.
    const checked = kitRecord();
    await apply(checked);
    assert.notEqual(latest().id, workingLatest.id, "the apply made a recovery record of its own");
    const undoneChecked = await adapter.undo({ home, record: checked, log: () => {} });
    assert.equal(undoneChecked.restored, true, JSON.stringify(undoneChecked));
    assert.equal(readJsonFile(path.join(home, RECEIPT)).record, working.record, "the receipt is the working install's again");
    assert.deepEqual(fakeRecords(home, "claude"), workingClaude);

    // An install the kit made, then a later install made another way: undoing the kit's transaction changes nothing.
    const earlier = kitRecord();
    await apply(earlier);
    ownerRemovesClaudeCopy();
    assert.equal((await install()).exit_code, INSTALL_EXIT.ok);
    assert.notEqual(latest().id, earlier.super_outer.install, "the later install made a record of its own");
    const later = readJsonFile(path.join(home, RECEIPT));
    const laterLatest = latest();
    const superseded = await adapter.undo({ home, record: earlier, log: () => {} });
    assert.equal(superseded.restored, false);
    assert.equal(superseded.untouched, true);
    assert.match(superseded.problems.join(" "), /later Super-outer install/);
    assert.deepEqual(readJsonFile(path.join(home, RECEIPT)), later, "the later install is left as it was");
    assert.deepEqual(latest(), laterLatest);
  } finally { restore(); }
});

test("doctorChecks runs the hook checks only for hosts in this run and drops findings the kit makes itself", async () => {
  const home = scratch("checks");
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  const ctx = {
    mode: "static", home, project: home, env: isolatedEnv({ PATH: path.dirname(process.execPath) }),
    hosts: {
      claude: { present: true, profile: path.join(home, ".claude"), executable: null, report: { outcome: "failed" } },
      codex: { present: false, profile: path.join(home, ".codex"), executable: null, report: { outcome: "not-used" } },
    },
    probes: { hookDoctor: { findExecutable: (name) => (name === "node" ? process.execPath : null), managedSettingsDirectory: path.join(home, "none") } },
  };
  const result = await doctorChecks(ctx);
  // Not installed is the kit's own finding (not-installed), so the hook checks add nothing for Claude Code here.
  assert.deepEqual(result.findings.filter((finding) => finding.host === "claude"), []);
  assert.ok(KIT_OWN_CODES.has("not-installed"));
  assert.deepEqual(result.details.hosts.map((entry) => entry.host), ["claude"]);
  assert.deepEqual(await doctorChecks({ ...ctx, hosts: { claude: { present: false }, codex: { present: false } } }), { findings: [], levels: {}, details: { hosts: [] } });
});

test("the kit commands are handed to the kit with this repository's config; ledger check stays Super-outer's", async () => {
  assert.deepEqual([...KIT_COMMANDS].sort(), ["check-copy", "delta", "doctor", "ledger", "report-env", "self-update", "trigger-test"]);
  const env = isolatedEnv({ PATH: path.dirname(process.execPath) });
  const out = capture();
  const err = capture();
  assert.equal(await runCli(["check-copy"], { stdout: out, stderr: err, env, cwd: ROOT }), 0, out.text + err.text);
  assert.match(out.text, /identical to its manifest/);
  const help = capture();
  assert.equal(await runCli(["trigger-test", "--help"], { stdout: help, stderr: capture(), env, cwd: ROOT }), 0);
  assert.match(help.text, /trigger-test validate-corpus/);
  const usage = capture();
  assert.equal(await runCli(["doctor", "--hosts", "cursor"], { stdout: capture(), stderr: usage, env, cwd: ROOT }), 2, "Cursor is no longer a host");
  const ledger = capture();
  assert.equal(await runCli(["ledger", "check", "--root", scratch("ledger")], { stdout: ledger, stderr: capture(), env, cwd: ROOT }), 0);
  assert.match(ledger.text, /deferral ledger/);
  // The review ledger's own subcommands go to the kit, with its data kept in the throwaway folders isolatedEnv names.
  const listed = capture();
  assert.equal(await runCli(["ledger", "list", "--json"], { stdout: listed, stderr: capture(), env, cwd: ROOT }), 0, listed.text);
});
