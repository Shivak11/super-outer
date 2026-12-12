import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { CODEX_REVIEW_LINE, DOCTOR_EXIT, formatDoctorReport, runDoctor } from "../src/doctor.mjs";
import { runCli } from "../src/cli.mjs";
import { digestPackageTree } from "../scripts/build-package.mjs";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { claudePaths, codexInventory, codexPaths, fakeHostHome, PLUGIN_ID, VERSION } from "./helpers/fake-host-home.mjs";

// A doctor check with an explicit home reports a CLAUDE_CONFIG_DIR or CODEX_HOME that points elsewhere as a fault.
// These tests name throwaway homes, so the two variables are cleared here; a shell that sets them must not change the result.
delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.CODEX_HOME;

// Only `node` is findable, so a host counts as present only when its folder
// exists in the throwaway home, and `super-outer` is never "on the PATH".
const findExecutable = (name) => (name === "node" ? process.execPath : null);

const doctor = (setup, { trust = "trusted", inventory, ...options } = {}) => runDoctor({
  home: setup.home,
  project: setup.project,
  env: isolatedEnv(),
  findExecutable,
  probes: { codexInventory: async () => inventory ?? codexInventory(setup.home, { trust }) },
  ...options,
});

const hostOf = (report, name) => report.hosts.find((host) => host.host === name);
const messages = (report, name) => hostOf(report, name).findings.map((finding) => finding.message).join("\n");
const editJson = (file, change) => {
  const value = JSON.parse(fs.readFileSync(file, "utf8"));
  change(value);
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};

test("a good setup passes, and each host is reported at the level this mode proved", async () => {
  const setup = fakeHostHome();
  const report = await doctor(setup);
  assert.equal(report.exit_code, DOCTOR_EXIT.ok, formatDoctorReport(report));
  assert.equal(report.outcome, "ok");
  assert.equal(hostOf(report, "claude").level, "configured");
  assert.equal(hostOf(report, "codex").level, "trusted");
  assert.equal(hostOf(report, "cursor"), undefined, "Cursor is no longer a host (7.0)");
  // The effective profile, target project, exact plugin and hook command are all named.
  assert.equal(report.project, setup.project);
  assert.equal(hostOf(report, "claude").profile, claudePaths(setup.home).profile);
  assert.equal(hostOf(report, "claude").plugin.id, PLUGIN_ID);
  const prompt = hostOf(report, "claude").hooks.find((hook) => hook.event === "UserPromptSubmit" && hook.root === claudePaths(setup.home).loaded);
  assert.equal(prompt.hook_file, path.join(claudePaths(setup.home).loaded, "hooks", "super-outer-hook.mjs"));
  assert.equal(prompt.argument, "UserPromptSubmit");
  assert.equal(prompt.runtime, "node");
  const codexPrompt = hostOf(report, "codex").hooks.find((hook) => hook.event === "UserPromptSubmit");
  assert.equal(codexPrompt.hook_file, path.join(codexPaths(setup.home).root, "hooks", "super-outer-hook.mjs"));
  assert.equal(codexPrompt.trust, "trusted");
  // The installed hook really answered: a material request routed, a typo stayed quiet.
  for (const host of ["claude", "codex"]) {
    const replay = hostOf(report, host).replay;
    assert.equal(replay.material.routed, true, host);
    assert.equal(replay.typo.routed, false, host);
    assert.ok(replay.material.elapsed_ms < replay.material.deadline_ms, host);
  }
  // Static checks never claim more than they proved.
  const text = formatDoctorReport(report);
  assert.match(text, /Claude Code: configured/);
  assert.match(text, /Codex: trusted/);
  assert.doesNotMatch(text, /: running/);
  assert.equal(hostOf(report, "claude").levels.running, "not-checked");
  assert.equal(hostOf(report, "claude").levels.starts, "not-checked");
});

test("a deleted hook file fails with a line that names the missing file", async () => {
  const setup = fakeHostHome();
  const hook = path.join(claudePaths(setup.home).loaded, "hooks", "super-outer-hook.mjs");
  fs.rmSync(hook);
  const report = await doctor(setup);
  assert.equal(report.exit_code, DOCTOR_EXIT.failed);
  assert.ok(hostOf(report, "claude").findings.some((finding) => finding.code === "hook-file-missing"));
  assert.match(messages(report, "claude"), /hook file is missing/i);
  assert.ok(messages(report, "claude").includes(hook));
  assert.equal(hostOf(report, "codex").outcome, "ok", "the other host is judged on its own");
});

test("a corrupted hook manifest fails with a line that says the hook list cannot be read", async () => {
  const setup = fakeHostHome();
  fs.writeFileSync(path.join(codexPaths(setup.home).root, "hooks", "hooks.json"), "{ this is not json");
  const report = await doctor(setup, { inventory: { ran: true, hooks: [] } });
  assert.equal(report.exit_code, DOCTOR_EXIT.failed);
  assert.ok(hostOf(report, "codex").findings.some((finding) => finding.code === "hook-manifest-unreadable"));
  assert.match(messages(report, "codex"), /hook list .*cannot be read/i);
});

test("a disabled plugin fails with a line that says it is switched off, in each host", async () => {
  const setup = fakeHostHome();
  editJson(claudePaths(setup.home).settings, (settings) => { settings.enabledPlugins[PLUGIN_ID] = false; });
  fs.writeFileSync(codexPaths(setup.home).config, fs.readFileSync(codexPaths(setup.home).config, "utf8").replace("enabled = true", "enabled = false"));
  const report = await doctor(setup, { inventory: { ran: true, hooks: [] } });
  assert.equal(report.exit_code, DOCTOR_EXIT.failed);
  for (const host of ["claude", "codex"]) {
    assert.ok(hostOf(report, host).findings.some((finding) => finding.code === "plugin-disabled"), host);
    assert.match(messages(report, host), /switched off/i, host);
  }
});

test("a hook that points at a missing runtime fails and names the runtime", async () => {
  const setup = fakeHostHome();
  for (const root of [claudePaths(setup.home).loaded, claudePaths(setup.home).cache]) {
    const file = path.join(root, "hooks", "hooks.json");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replaceAll('"node \\"', '"/opt/missing/node-99 \\"'));
  }
  const report = await doctor(setup);
  assert.equal(report.exit_code, DOCTOR_EXIT.failed);
  assert.ok(hostOf(report, "claude").findings.some((finding) => finding.code === "runtime-missing"));
  assert.match(messages(report, "claude"), /\/opt\/missing\/node-99/);
  assert.match(messages(report, "claude"), /does not exist|not found/i);
});

test("a duplicate registration fails and says the hooks would run twice", async () => {
  const setup = fakeHostHome();
  const other = "super-outer@another-marketplace";
  editJson(claudePaths(setup.home).settings, (settings) => { settings.enabledPlugins[other] = true; });
  editJson(path.join(claudePaths(setup.home).profile, "plugins", "installed_plugins.json"), (installed) => {
    installed.plugins[other] = [{ scope: "user", installPath: claudePaths(setup.home).cache, version: VERSION }];
  });
  const inventory = codexInventory(setup.home);
  inventory.hooks.push({ ...inventory.hooks[0], key: "super-outer@personal:hooks/hooks.json:pre_tool_use:0:0", pluginId: "super-outer@personal" });
  const report = await doctor(setup, { inventory });
  assert.equal(report.exit_code, DOCTOR_EXIT.failed);
  for (const host of ["claude", "codex"]) {
    assert.ok(hostOf(report, host).findings.some((finding) => finding.code === "duplicate-registration"), host);
    assert.match(messages(report, host), /registered (twice|\d+ times)/i, host);
  }
});

for (const status of ["modified", "untrusted"]) {
  test(`a Codex inventory marked "${status}" is "installed, pending your review", with the /hooks line and its own exit code`, async () => {
    const setup = fakeHostHome();
    const report = await doctor(setup, { trust: status });
    assert.equal(report.exit_code, DOCTOR_EXIT.pendingReview);
    assert.notEqual(DOCTOR_EXIT.pendingReview, DOCTOR_EXIT.failed);
    assert.notEqual(DOCTOR_EXIT.pendingReview, DOCTOR_EXIT.ok);
    assert.equal(report.outcome, "pending-review");
    const codex = hostOf(report, "codex");
    assert.equal(codex.outcome, "pending-review");
    assert.equal(codex.level, "configured", "installed and wired, but not trusted");
    assert.equal(codex.next_step, CODEX_REVIEW_LINE);
    assert.match(CODEX_REVIEW_LINE, /open Codex, type \/hooks, review and trust the Super-outer entries, (then )?start a new session/i);
    const text = formatDoctorReport(report);
    assert.match(text, /installed, pending your review/);
    assert.ok(text.includes(CODEX_REVIEW_LINE));
    assert.ok(text.includes(status), "the report says which state Codex reported");
    assert.equal(hostOf(report, "claude").outcome, "ok");
  });
}

test("a wrong command path fails even when Codex reports the hooks as trusted", async () => {
  const setup = fakeHostHome();
  const elsewhere = path.join(setup.home, "old-copy", "hooks", "super-outer-hook.mjs");
  fs.mkdirSync(path.dirname(elsewhere), { recursive: true });
  fs.writeFileSync(elsewhere, "process.stdout.write('{}');\n");
  const inventory = codexInventory(setup.home, {
    trust: "trusted",
    change: (hook) => hook.eventName === "userPromptSubmit" ? { ...hook, command: `node "${elsewhere}" UserPromptSubmit` } : hook,
  });
  const report = await doctor(setup, { inventory });
  assert.equal(report.exit_code, DOCTOR_EXIT.failed);
  assert.ok(hostOf(report, "codex").findings.some((finding) => finding.code === "wrong-command-path"));
  assert.match(messages(report, "codex"), /points at/i);
  assert.ok(messages(report, "codex").includes(elsewhere));
});

test("a hook registered with the wrong event argument fails", async () => {
  const setup = fakeHostHome();
  const inventory = codexInventory(setup.home, {
    change: (hook) => hook.eventName === "stop" ? { ...hook, command: hook.command.replace(/ Stop$/, " SessionStart") } : hook,
  });
  const report = await doctor(setup, { inventory });
  assert.equal(report.exit_code, DOCTOR_EXIT.failed);
  assert.ok(hostOf(report, "codex").findings.some((finding) => finding.code === "wrong-event-argument"));
});

test("no supported host fails clearly, with its own exit code", async () => {
  const setup = fakeHostHome({ hosts: [] });
  const report = await doctor(setup);
  assert.equal(report.outcome, "no-host");
  assert.equal(report.exit_code, DOCTOR_EXIT.noHost);
  assert.ok(![DOCTOR_EXIT.ok, DOCTOR_EXIT.failed, DOCTOR_EXIT.pendingReview].includes(DOCTOR_EXIT.noHost));
  assert.match(formatDoctorReport(report), /No supported host was found/);
  assert.match(formatDoctorReport(report), /Claude Code and Codex are both missing/);
});

test("a host that is present without Super-outer fails as not installed", async () => {
  const setup = fakeHostHome({ hosts: ["claude"] });
  fs.mkdirSync(codexPaths(setup.home).profile, { recursive: true });
  const report = await doctor(setup, { inventory: { ran: true, hooks: [] } });
  assert.equal(report.exit_code, DOCTOR_EXIT.failed);
  assert.ok(hostOf(report, "codex").findings.some((finding) => finding.code === "not-installed"));
  assert.match(messages(report, "codex"), /not installed/i);
});

test("an installed hook that stays silent on a material request fails", async () => {
  const setup = fakeHostHome({ hosts: ["codex"] });
  fs.writeFileSync(path.join(codexPaths(setup.home).root, "hooks", "super-outer-hook.mjs"), "process.stdout.write('{}');\n");
  const report = await doctor(setup);
  assert.equal(report.exit_code, DOCTOR_EXIT.failed);
  assert.ok(hostOf(report, "codex").findings.some((finding) => finding.code === "hook-silent-on-material"));
  assert.match(messages(report, "codex"), /no route line/i);
});

test("an installed hook that answers after the host's time limit fails", async () => {
  const setup = fakeHostHome({ hosts: ["codex"] });
  fs.writeFileSync(path.join(codexPaths(setup.home).root, "hooks", "super-outer-hook.mjs"), "setTimeout(() => process.stdout.write('{}'), 3000);\n");
  const inventory = codexInventory(setup.home, { change: (hook) => ({ ...hook, timeoutSec: 1 }) });
  const report = await doctor(setup, { inventory });
  assert.equal(report.exit_code, DOCTOR_EXIT.failed);
  assert.ok(hostOf(report, "codex").findings.some((finding) => finding.code === "hook-too-slow"));
  assert.match(messages(report, "codex"), /time limit|allows/i);
});

test("the installed tree is compared with the digest the install receipt names", async () => {
  const setup = fakeHostHome();
  const digest = digestPackageTree(codexPaths(setup.home).root);
  const receipt = path.join(setup.home, ".super-outer", "install-receipt.json");
  fs.writeFileSync(receipt, JSON.stringify({ schema_version: "1.0.0", version: VERSION, payload_digest: digest }));
  const good = await doctor(setup);
  assert.equal(good.exit_code, DOCTOR_EXIT.ok, formatDoctorReport(good));
  assert.equal(hostOf(good, "codex").digest.matches, true);
  assert.equal(good.expected.payload_digest, digest);
  fs.appendFileSync(path.join(codexPaths(setup.home).root, "src", "router.mjs"), "\n// edited after install\n");
  const changed = await doctor(setup);
  assert.equal(changed.exit_code, DOCTOR_EXIT.failed);
  assert.ok(hostOf(changed, "codex").findings.some((finding) => finding.code === "digest-mismatch"));
  assert.match(messages(changed, "codex"), /not the build that was installed/i);
  assert.equal(hostOf(changed, "claude").outcome, "ok");
});

test("without a receipt the digest is reported as not checked, never as matching", async () => {
  const setup = fakeHostHome({ hosts: ["codex"] });
  const report = await doctor(setup);
  assert.equal(hostOf(report, "codex").digest.checked, false);
  assert.equal(report.exit_code, DOCTOR_EXIT.ok);
});

test("--live claims \"running\" only when the material prompt returned the receipt and the typo stayed quiet", async () => {
  // Review round 1: the typo control must also complete, so each stand-in probe says it did.
  const setup = fakeHostHome();
  const calls = [];
  const livePrompt = (answer) => async ({ host }) => { calls.push(host); return answer(host); };
  const passed = await doctor(setup, {
    mode: "live",
    probes: {
      codexInventory: async () => codexInventory(setup.home),
      nativeStart: async () => ({ attempted: true, passed: true, evidence: ["fake start"] }),
      livePrompt: livePrompt(() => ({ attempted: true, material: { receipt_returned: true }, typo: { quiet: true, completed: true } })),
    },
  });
  assert.equal(passed.exit_code, DOCTOR_EXIT.ok, formatDoctorReport(passed));
  assert.deepEqual(calls.sort(), ["claude", "codex"]);
  for (const host of ["claude", "codex"]) assert.equal(hostOf(passed, host).level, "running");
  assert.match(formatDoctorReport(passed), /Claude Code: running/);

  const noisy = await doctor(setup, {
    mode: "live",
    probes: {
      codexInventory: async () => codexInventory(setup.home),
      nativeStart: async () => ({ attempted: true, passed: true, evidence: [] }),
      livePrompt: livePrompt((host) => ({ attempted: true, material: { receipt_returned: true }, typo: { quiet: host !== "codex", completed: true } })),
    },
  });
  assert.equal(noisy.exit_code, DOCTOR_EXIT.failed);
  assert.notEqual(hostOf(noisy, "codex").level, "running");
  assert.ok(hostOf(noisy, "codex").findings.some((finding) => finding.code === "live-typo-not-quiet"));
  assert.equal(hostOf(noisy, "claude").level, "running");

  const missing = await doctor(setup, {
    mode: "live",
    probes: {
      codexInventory: async () => codexInventory(setup.home),
      nativeStart: async () => ({ attempted: true, passed: true, evidence: [] }),
      livePrompt: livePrompt(() => ({ attempted: true, material: { receipt_returned: false }, typo: { quiet: true, completed: true } })),
    },
  });
  assert.equal(missing.exit_code, DOCTOR_EXIT.failed);
  assert.ok(hostOf(missing, "claude").findings.some((finding) => finding.code === "live-receipt-missing"));
  assert.equal(hostOf(missing, "claude").level, "starts", "the weaker evidence keeps its own name");
});

test("--live does not send a prompt to a host that is pending review or broken", async () => {
  const setup = fakeHostHome();
  const calls = [];
  const report = await doctor(setup, {
    mode: "live",
    trust: "modified",
    probes: {
      codexInventory: async () => codexInventory(setup.home, { trust: "modified" }),
      nativeStart: async () => ({ attempted: true, passed: true, evidence: [] }),
      livePrompt: async ({ host }) => { calls.push(host); return { attempted: true, material: { receipt_returned: true }, typo: { quiet: true, completed: true } }; },
    },
  });
  assert.deepEqual(calls, ["claude"]);
  assert.equal(report.exit_code, DOCTOR_EXIT.pendingReview);
});

test("--starts reports a native start by its own name and never as running", async () => {
  const setup = fakeHostHome({ hosts: ["claude"] });
  const report = await doctor(setup, {
    mode: "starts",
    probes: { nativeStart: async () => ({ attempted: true, passed: true, evidence: ["the host listed the plugin and ran SessionStart"] }) },
  });
  assert.equal(report.exit_code, DOCTOR_EXIT.ok);
  assert.equal(hostOf(report, "claude").level, "starts");
  assert.equal(hostOf(report, "claude").levels.running, "not-checked");
  const failed = await doctor(setup, {
    mode: "starts",
    probes: { nativeStart: async () => ({ attempted: true, passed: false, reason: "the host did not run the SessionStart hook" }) },
  });
  assert.equal(failed.exit_code, DOCTOR_EXIT.failed);
  assert.ok(hostOf(failed, "claude").findings.some((finding) => finding.code === "native-start-failed"));
});

test("the launcher path is printed when `super-outer` is not on the PATH", async () => {
  const setup = fakeHostHome({ hosts: ["claude"] });
  const report = await doctor(setup);
  const launcher = path.join(setup.home, ".super-outer", "bin", "super-outer");
  assert.equal(report.launcher.on_path, false);
  assert.equal(report.launcher.path, launcher);
  assert.ok(formatDoctorReport(report).includes(launcher));
  const onPath = await doctor(setup, { findExecutable: (name) => (name === "node" ? process.execPath : name === "super-outer" ? "/usr/local/bin/super-outer" : null) });
  assert.equal(onPath.launcher.on_path, true);
  assert.ok(!formatDoctorReport(onPath).includes("is not on your PATH"));
});

test("Cursor is no longer a host: a home with only a Cursor bridge left from 6.x has no supported host", async () => {
  const setup = fakeHostHome({ hosts: [] });
  fs.mkdirSync(path.join(setup.home, ".cursor", "hooks"), { recursive: true });
  fs.writeFileSync(path.join(setup.home, ".cursor", "hooks", "super-outer-bridge.mjs"), "// left by Super-outer 6.11\n");
  fs.writeFileSync(path.join(setup.home, ".cursor", "hooks.json"), JSON.stringify({ version: 1, hooks: { stop: [{ command: "node ./hooks/super-outer-bridge.mjs stop" }] } }));
  const report = await doctor(setup);
  assert.equal(report.outcome, "no-host", formatDoctorReport(report));
  assert.equal(report.exit_code, DOCTOR_EXIT.noHost);
  assert.equal(hostOf(report, "cursor"), undefined);
  assert.doesNotMatch(formatDoctorReport(report), /Cursor/);
});

test("`super-outer doctor` prints plain English first, keeps detail for --json, and returns the outcome's exit code", async () => {
  const setup = fakeHostHome({ hosts: ["claude"] });
  const capture = () => {
    let text = "";
    return { write: (value) => { text += value; }, get text() { return text; } };
  };
  // From 7.0 the command is the harness kit's doctor with Super-outer's hook checks added (src/kit-checks.mjs).
  // kit.config.json requires git and gh on the PATH, so stand-ins are put beside node.
  const bin = fs.mkdtempSync(path.join(setup.home, "bin-"));
  for (const name of ["git", "gh"]) {
    fs.writeFileSync(path.join(bin, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  }
  fs.symlinkSync(process.execPath, path.join(bin, "node"));
  // HOME is the throwaway home too: the kit also looks for host commands in ~/.local/bin, where a real one may live.
  const env = isolatedEnv({ PATH: bin, HOME: setup.home });
  const offline = ["--no-self-update", "--offline"];
  const plain = capture();
  const plainCode = await runCli(["doctor", "--home", setup.home, "--project", setup.project, ...offline], { stdout: plain, stderr: capture(), env });
  assert.equal(plainCode, DOCTOR_EXIT.ok, plain.text);
  assert.match(plain.text.split("\n")[0], /^Super-outer doctor: no fault found\./);
  assert.doesNotMatch(plain.text, /^\s*[{[]/m);
  const json = capture();
  const jsonCode = await runCli(["doctor", "--home", setup.home, "--project", setup.project, "--json", ...offline], { stdout: json, stderr: capture(), env });
  assert.equal(jsonCode, DOCTOR_EXIT.ok, json.text);
  const claude = JSON.parse(json.text).hosts.find((host) => host.host === "claude");
  assert.equal(claude.levels.installed, "proved");
  assert.equal(claude.levels.enabled, "proved");

  fs.rmSync(path.join(claudePaths(setup.home).loaded, "hooks", "super-outer-hook.mjs"));
  const broken = capture();
  assert.equal(await runCli(["doctor", "--home", setup.home, "--project", setup.project, ...offline], { stdout: broken, stderr: capture(), env }), DOCTOR_EXIT.failed);
  assert.match(broken.text, /hook file is missing/i);
  const brokenJson = capture();
  await runCli(["doctor", "--home", setup.home, "--project", setup.project, "--json", ...offline], { stdout: brokenJson, stderr: capture(), env });
  assert.ok(JSON.parse(brokenJson.text).hosts.find((host) => host.host === "claude").findings.some((finding) => finding.code === "hook-file-missing"));

  const empty = fakeHostHome({ hosts: [] });
  const none = capture();
  assert.equal(await runCli(["doctor", "--home", empty.home, "--project", empty.project, ...offline], { stdout: none, stderr: capture(), env }), DOCTOR_EXIT.noHost);
  assert.match(none.text, /neither Claude Code nor Codex was found/);
});
