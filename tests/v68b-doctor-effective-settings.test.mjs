/**
 * Doctor after review round 1, findings 12 and 13.
 *
 * Doctor used to clear a profile whose hooks would never fire: it checked that
 * the plugin was switched on and ran the hook file itself, and never read the
 * setting that turns every hook off. Run by the installer with an explicit
 * home, it also ignored a CLAUDE_CONFIG_DIR or CODEX_HOME that pointed the
 * host somewhere else. In live mode, a host error after the quiet hook fired
 * counted as a passing typo control. And during an upgrade it took the
 * expected version from the previous receipt.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { DOCTOR_EXIT, formatDoctorReport, liveHostPrompt, runDoctor } from "../src/doctor.mjs";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { claudePaths, codexInventory, codexPaths, fakeHostHome, PLUGIN_ID, VERSION } from "./helpers/fake-host-home.mjs";

// A doctor check with an explicit home reports a CLAUDE_CONFIG_DIR or CODEX_HOME that points elsewhere as a fault.
// These tests name throwaway homes, so the two variables are cleared here; a shell that sets them must not change the result.
delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.CODEX_HOME;

const findExecutable = (name) => (name === "node" ? process.execPath : null);
const realTemp = (name) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `so-${name}-`)));
const emptyPolicy = realTemp("no-managed-settings");
const doctor = (setup, options = {}) => runDoctor({
  home: setup.home,
  project: setup.project,
  env: isolatedEnv(),
  findExecutable,
  managedSettingsDirectory: emptyPolicy,
  probes: { codexInventory: async () => codexInventory(setup.home) },
  ...options,
});
const hostOf = (report, name) => report.hosts.find((host) => host.host === name);
const codes = (report, name) => hostOf(report, name).findings.map((finding) => finding.code);
const messages = (report, name) => hostOf(report, name).findings.map((finding) => finding.message).join("\n");
const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};
const editJson = (file, change) => {
  const value = JSON.parse(fs.readFileSync(file, "utf8"));
  change(value);
  writeJson(file, value);
};

const levels = [
  ["the project's shared settings", (setup) => path.join(setup.project, ".claude", "settings.json")],
  ["the project's local settings", (setup) => path.join(setup.project, ".claude", "settings.local.json")],
  ["the user's settings", (setup) => claudePaths(setup.home).settings],
];
for (const [label, fileOf] of levels) {
  test(`hooks switched off in ${label} are a fault, not "configured", even with the plugin switched on`, async () => {
    const setup = fakeHostHome({ hosts: ["claude"] });
    const file = fileOf(setup);
    if (fs.existsSync(file)) editJson(file, (settings) => { settings.disableAllHooks = true; });
    else writeJson(file, { disableAllHooks: true });
    const report = await doctor(setup);
    assert.equal(report.exit_code, DOCTOR_EXIT.failed, formatDoctorReport(report));
    const claude = hostOf(report, "claude");
    assert.ok(codes(report, "claude").includes("hooks-disabled"));
    assert.equal(claude.plugin.enabled, true, "the plugin itself is still switched on");
    assert.notEqual(claude.level, "configured");
    assert.match(messages(report, "claude"), /disableAllHooks/);
    assert.ok(messages(report, "claude").includes(file), "the line names the file to change");
    assert.match(formatDoctorReport(report), /would never run|never run/);
  });
}

test("the value left after Claude Code's own precedence decides: a later level that says false wins, one that says true wins too", async () => {
  // The user file says off and the project says on: hooks run.
  const on = fakeHostHome({ hosts: ["claude"] });
  editJson(claudePaths(on.home).settings, (settings) => { settings.disableAllHooks = true; });
  writeJson(path.join(on.project, ".claude", "settings.json"), { disableAllHooks: false });
  const onReport = await doctor(on);
  assert.equal(onReport.exit_code, DOCTOR_EXIT.ok, formatDoctorReport(onReport));
  assert.equal(hostOf(onReport, "claude").settings.disable_all_hooks.value, false);
  // The project says on and the local file says off: hooks do not run.
  const off = fakeHostHome({ hosts: ["claude"] });
  writeJson(path.join(off.project, ".claude", "settings.json"), { disableAllHooks: false });
  writeJson(path.join(off.project, ".claude", "settings.local.json"), { disableAllHooks: true });
  const offReport = await doctor(off);
  assert.equal(offReport.exit_code, DOCTOR_EXIT.failed);
  assert.equal(hostOf(offReport, "claude").settings.disable_all_hooks.file, path.join(off.project, ".claude", "settings.local.json"));
});

test("inside a git repository the local settings file at the repository root is read, and wins over one left in a subfolder", async () => {
  const setup = fakeHostHome({ hosts: ["claude"] });
  const repository = path.join(setup.home, "work", "repo");
  const project = path.join(repository, "packages", "app");
  fs.mkdirSync(path.join(repository, ".git"), { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  writeJson(path.join(repository, ".claude", "settings.local.json"), { disableAllHooks: true });
  writeJson(path.join(project, ".claude", "settings.local.json"), { disableAllHooks: false });
  const report = await doctor(setup, { project });
  assert.equal(report.exit_code, DOCTOR_EXIT.failed, formatDoctorReport(report));
  assert.ok(messages(report, "claude").includes(path.join(repository, ".claude", "settings.local.json")));
});

test("a managed policy that switches hooks off, or allows only managed hooks, is a fault that names the policy file", async () => {
  const policy = realTemp("managed-settings");
  const setup = fakeHostHome({ hosts: ["claude"] });
  writeJson(path.join(setup.project, ".claude", "settings.json"), { disableAllHooks: false });
  writeJson(path.join(policy, "managed-settings.json"), { disableAllHooks: true });
  const off = await doctor(setup, { managedSettingsDirectory: policy });
  assert.equal(off.exit_code, DOCTOR_EXIT.failed, "nothing in the person's own files overrides a managed value");
  assert.ok(codes(off, "claude").includes("hooks-disabled"));
  assert.ok(messages(off, "claude").includes(path.join(policy, "managed-settings.json")));
  assert.match(messages(off, "claude"), /administrator/);

  // A drop-in file is merged after managed-settings.json, in alphabetical order, and a later value replaces an earlier one.
  writeJson(path.join(policy, "managed-settings.d", "20-hooks.json"), { disableAllHooks: false, allowManagedHooksOnly: true });
  const only = await doctor(setup, { managedSettingsDirectory: policy });
  assert.equal(only.exit_code, DOCTOR_EXIT.failed);
  assert.deepEqual(codes(only, "claude"), ["hooks-blocked-by-policy"]);
  assert.match(messages(only, "claude"), /allowManagedHooksOnly/);
  assert.ok(messages(only, "claude").includes(path.join(policy, "managed-settings.d", "20-hooks.json")));

  // A plugin the policy itself force-enables is exempt.
  writeJson(path.join(policy, "managed-settings.d", "30-plugins.json"), { enabledPlugins: { [PLUGIN_ID]: true } });
  const exempt = await doctor(setup, { managedSettingsDirectory: policy });
  assert.equal(exempt.exit_code, DOCTOR_EXIT.ok, formatDoctorReport(exempt));

  // A policy file that cannot be read is said so; doctor does not guess that it allows hooks.
  fs.writeFileSync(path.join(policy, "managed-settings.d", "40-broken.json"), "{ not json");
  const broken = await doctor(setup, { managedSettingsDirectory: policy });
  assert.equal(broken.exit_code, DOCTOR_EXIT.failed);
  assert.ok(codes(broken, "claude").includes("managed-settings-unreadable"));
});

test("with no setting anywhere, hooks are on and the report says which files were read", async () => {
  const setup = fakeHostHome({ hosts: ["claude"] });
  const report = await doctor(setup);
  assert.equal(report.exit_code, DOCTOR_EXIT.ok, formatDoctorReport(report));
  const settings = hostOf(report, "claude").settings;
  assert.equal(settings.disable_all_hooks.value, false);
  assert.equal(settings.disable_all_hooks.file, null);
  assert.ok(settings.files_read.includes(claudePaths(setup.home).settings));
  assert.equal(settings.managed_directory, emptyPolicy);
});

for (const [host, variable, folder] of [["claude", "CLAUDE_CONFIG_DIR", ".claude"], ["codex", "CODEX_HOME", ".codex"]]) {
  test(`with an explicit home, a ${variable} that points elsewhere is said plainly and ${host} is not cleared`, async () => {
    const setup = fakeHostHome();
    const elsewhere = realTemp("other-profile");
    const report = await doctor(setup, { env: isolatedEnv({ [variable]: elsewhere }) });
    assert.equal(report.exit_code, DOCTOR_EXIT.failed, formatDoctorReport(report));
    const entry = hostOf(report, host);
    assert.ok(codes(report, host).includes("profile-elsewhere"));
    assert.equal(entry.profile, path.join(setup.home, folder), "the profile that was checked is named");
    assert.deepEqual(entry.profile_in_use, { variable, path: elsewhere });
    assert.match(messages(report, host), new RegExp(variable));
    assert.ok(messages(report, host).includes(elsewhere));
    assert.ok(messages(report, host).includes(path.join(setup.home, folder)));
    assert.equal(entry.level, null, "nothing is claimed for a profile that was not the one in use");
    // The other host is judged on its own.
    assert.equal(hostOf(report, host === "claude" ? "codex" : "claude").outcome, "ok");
  });

  test(`a ${variable} that names the same profile as the explicit home changes nothing, and with no explicit home it chooses the profile`, async () => {
    const setup = fakeHostHome();
    const same = await doctor(setup, { env: isolatedEnv({ [variable]: path.join(setup.home, folder) }) });
    assert.equal(same.exit_code, DOCTOR_EXIT.ok, formatDoctorReport(same));
    assert.equal(hostOf(same, host).profile_in_use, null);
    // No explicit home: the variable is the profile the host uses, so that is the one checked.
    const moved = realTemp("moved-home");
    fs.cpSync(path.join(setup.home, folder), path.join(moved, "profile"), { recursive: true });
    const empty = fakeHostHome({ hosts: [] });
    const chosen = await runDoctor({
      project: empty.project, env: isolatedEnv({ HOME: empty.home, [variable]: path.join(moved, "profile") }), findExecutable, hosts: [host], managedSettingsDirectory: emptyPolicy,
      probes: { codexInventory: async () => codexInventory(setup.home) },
    });
    assert.equal(hostOf(chosen, host).profile, path.join(moved, "profile"));
    assert.equal(hostOf(chosen, host).profile_source, variable);
  });
}

const liveProbes = (setup, typo) => ({
  codexInventory: async () => codexInventory(setup.home),
  nativeStart: async () => ({ attempted: true, passed: true, evidence: {} }),
  livePrompt: async () => ({ attempted: true, material: { receipt_returned: true }, typo }),
});

test("--live: a typo control whose host run failed after the quiet hook fired is not a pass", async () => {
  const setup = fakeHostHome({ hosts: ["claude"] });
  const failed = await doctor(setup, { mode: "live", probes: liveProbes(setup, { quiet: true, completed: false, exit_code: 1, failure: "API Error: 529 overloaded" }) });
  assert.equal(failed.exit_code, DOCTOR_EXIT.failed, formatDoctorReport(failed));
  assert.ok(codes(failed, "claude").includes("live-typo-failed"));
  assert.match(messages(failed, "claude"), /529 overloaded/);
  assert.notEqual(hostOf(failed, "claude").level, "running");
  assert.equal(hostOf(failed, "claude").level, "starts", "the weaker evidence keeps its own name");
  // A probe that does not say the control completed proves nothing either.
  const silent = await doctor(setup, { mode: "live", probes: liveProbes(setup, { quiet: true }) });
  assert.equal(silent.exit_code, DOCTOR_EXIT.failed);
  const passed = await doctor(setup, { mode: "live", probes: liveProbes(setup, { quiet: true, completed: true, exit_code: 0 }) });
  assert.equal(passed.exit_code, DOCTOR_EXIT.ok, formatDoctorReport(passed));
  assert.equal(hostOf(passed, "claude").level, "running");
});

test("the live probe itself marks a typo turn that ended in a host error as not completed", async () => {
  // A stand-in host: it runs the "hook" (writes the probe line the real hook writes), answers a
  // material prompt with the receipt, and fails after the quiet hook on the typo prompt when told to.
  const bin = realTemp("fake-live-host");
  const host = path.join(bin, "claude");
  fs.writeFileSync(host, `#!${process.execPath}
const fs = require("node:fs");
const prompt = process.argv[process.argv.indexOf("-p") + 1] || "";
const material = prompt.startsWith("Plan a new app");
const line = (phase) => fs.appendFileSync(process.env.SUPER_OUTER_HOOK_PROBE_FILE, JSON.stringify({ activation_id: process.env.SUPER_OUTER_ACTIVATION_ID, event: "UserPromptSubmit", phase }) + "\\n");
if (material) line("routed");
line("completed");
if (material) { process.stdout.write(process.env.SUPER_OUTER_ROUTE_RECEIPT + "\\n"); process.exit(0); }
if (process.env.FAKE_TYPO_FAILS === "1") { process.stderr.write("API Error: 529 overloaded\\n"); process.exit(1); }
process.stdout.write("We receive the mail.\\n");
`, { mode: 0o755 });
  const project = realTemp("live-project");
  const healthy = await liveHostPrompt({ host: "claude", executable: host, profile: realTemp("live-profile"), project, env: isolatedEnv() });
  assert.equal(healthy.attempted, true);
  assert.equal(healthy.material.receipt_returned, true);
  assert.deepEqual([healthy.typo.quiet, healthy.typo.completed], [true, true]);
  const broken = await liveHostPrompt({ host: "claude", executable: host, profile: realTemp("live-profile"), project, env: isolatedEnv({ FAKE_TYPO_FAILS: "1" }) });
  assert.equal(broken.typo.quiet, true, "the hook did run quietly");
  assert.equal(broken.typo.completed, false, "but the turn did not complete");
  assert.match(broken.typo.failure, /529 overloaded/);
});

test("a caller that names the version being installed is believed over an earlier receipt, so an upgraded Cursor is not called wrong", async () => {
  const setup = fakeHostHome({ hosts: ["cursor"] });
  writeJson(path.join(setup.home, ".super-outer", "install-receipt.json"), { schema_version: "1.0.0", version: "6.7.0", payload_digest: "0".repeat(64) });
  // On its own, doctor trusts the receipt: Cursor runs a different version from the one recorded as installed.
  const stale = await doctor(setup);
  assert.ok(codes(stale, "cursor").includes("version-mismatch"));
  // During an install the candidate's version is given beside its digest.
  const upgrade = await doctor(setup, { expectedVersion: VERSION, expectedDigest: "0".repeat(64) });
  assert.equal(upgrade.exit_code, DOCTOR_EXIT.ok, formatDoctorReport(upgrade));
  assert.deepEqual(upgrade.expected.version, VERSION);
  // And a Cursor left on the old version is still caught.
  editJson(path.join(setup.home, ".super-outer", "cursor-runtime", "install-receipt.json"), (receipt) => { receipt.version = "6.7.0"; });
  const left = await doctor(setup, { expectedVersion: VERSION });
  assert.ok(codes(left, "cursor").includes("version-mismatch"));
  assert.match(messages(left, "cursor"), new RegExp(`still runs Super-outer 6\\.7\\.0, but ${VERSION.replaceAll(".", "\\.")}`));
});

test("Codex's own switch is still read from what Codex lists: a hook Codex reports as off is a fault", async () => {
  const setup = fakeHostHome({ hosts: ["codex"] });
  const inventory = codexInventory(setup.home, { change: (hook) => ({ ...hook, enabled: false }) });
  const report = await doctor(setup, { probes: { codexInventory: async () => inventory } });
  assert.equal(report.exit_code, DOCTOR_EXIT.failed);
  assert.ok(codes(report, "codex").includes("hook-disabled"));
  assert.ok(fs.existsSync(codexPaths(setup.home).config));
});
