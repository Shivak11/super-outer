/**
 * lib/doctor.mjs (DESIGN.md §3.5, §4) and the planted-fault tests D1–D17
 * (§13). Every test builds a throwaway home with host files in the formats
 * the hosts write, and fakes every probe that would start a host or reach
 * GitHub; probes that start a host are traps unless the test asks for them.
 * Nothing here reads or writes the real home.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";

import { DOCTOR_MODES, LEVELS, STATES, codexReviewLine, doctorCommand, exitCodeFor, formatDoctorReport, runDoctor, settleLevel } from "../lib/doctor.mjs";
import { registerAdapter } from "../lib/install.mjs";
import { assertValid } from "../lib/schema.mjs";
import { selfUpdate } from "../lib/self-update.mjs";
import { fakeInventory, unavailableInventory } from "./helpers/fake-inventory.mjs";
import { cleanup, makeTempDir, snapshotTree } from "./helpers/tmp.mjs";
import {
  FIXTURES, SHA_A, SHA_B, demoConfig, demoMoves, fakeProbes, findingsOf, hostOf, independentDigest, makeWorld, withoutCalls,
} from "./fixtures/doctor/world.mjs";

after(cleanup);

const valid = (report) => assertValid("doctor-report", withoutCalls(report));
const only = (report, code, host) => {
  const found = findingsOf(report, code).filter((entry) => host === undefined || entry.host === host);
  assert.ok(found.length > 0, `expected a ${code} finding${host ? ` for ${host}` : ""}; got ${JSON.stringify([...report.hosts.flatMap((h) => h.findings), ...report.plugin_checks].map((f) => `${f.host ?? "-"}:${f.code}:${f.severity}`))}`);
  return found;
};
const none = (report, code) => assert.deepEqual(findingsOf(report, code), [], `expected no ${code} finding`);
const failsWith = (report, code, host) => {
  assert.equal(report.exit_code, 1, `exit code (summary: ${report.summary})`);
  assert.equal(report.outcome, "failed");
  const found = only(report, code, host);
  assert.ok(found.some((entry) => entry.severity === "fault"), `${code} should be a fault`);
  valid(report);
  return found;
};
const passes = (report, display = "Demo") => {
  assert.equal(report.exit_code, 0, `exit code 0 expected; summary: ${report.summary}`);
  assert.equal(report.outcome, "ok");
  assert.ok(report.summary.startsWith(`${display} doctor: no fault found.`), report.summary);
  valid(report);
  return report;
};
const BOTH = ["claude", "codex"];
const hooksConfig = (change) => demoConfig((config) => { config.hooks = { claude: true, codex: true }; change?.(config); });

test("the fixture config is a valid kit config and the exported constants match DESIGN.md §3.5", () => {
  assertValid("kit-config", demoConfig());
  assert.deepEqual([...DOCTOR_MODES], ["static", "starts", "live"]);
  assert.deepEqual([...LEVELS], ["installed", "enabled", "trusted", "starts", "running"]);
  assert.deepEqual([...STATES], ["proved", "failed", "pending", "not-checked", "not-applicable", "not-attempted"]);
});

test("a healthy install in both hosts exits 0, says no fault found, matches the schema and writes nothing into the home", async () => {
  const world = makeWorld().healthy();
  const before = snapshotTree(world.home);
  const report = passes(await world.doctor());
  assert.deepEqual(snapshotTree(world.home), before, "doctor must only read");
  for (const host of BOTH) {
    const entry = hostOf(report, host);
    assert.equal(entry.outcome, "ok");
    assert.equal(entry.level, "enabled");
    assert.deepEqual(entry.levels, { installed: "proved", enabled: "proved", trusted: "not-applicable", starts: "not-checked", running: "not-checked" });
    assert.equal(entry.plugin.id, "demo@demo-market");
    assert.deepEqual(entry.findings, []);
  }
  // Claude Code runs a directory marketplace's plugin from the marketplace folder; the cache copy is listed second.
  assert.equal(hostOf(report, "claude").plugin.roots[0].path, world.roots.demo.claude);
  assert.equal(hostOf(report, "claude").plugin.roots[1].role, "cache copy");
  assert.equal(hostOf(report, "codex").plugin.roots[0].path, world.roots.demo.codex);
  assert.match(report.summary, /Claude Code: enabled\. Codex: enabled\. The installed copy matches GitHub main \(aaaaaaa\)\./);
  assert.ok(report.not_checked.includes("check:starts (static mode)"));
  assert.equal(exitCodeFor(report), 0);
  assert.equal(formatDoctorReport(report).split("\n")[0], report.summary);
});

// ---------------------------------------------------------------- D1
test("D1: a registered plugin whose folder was deleted fails with install-folder-missing in each host", async () => {
  const world = makeWorld().install({ name: "demo", skills: ["alpha", "beta"], kind: "github" });
  fs.rmSync(world.roots.demo.claude, { recursive: true, force: true }); // installed_plugins.json still points at it
  fs.rmSync(path.join(world.codexHome, "plugins", "cache", "demo-market"), { recursive: true, force: true }); // Codex cache folder gone
  const report = await world.doctor();
  for (const host of BOTH) {
    failsWith(report, "install-folder-missing", host);
    assert.equal(hostOf(report, host).levels.installed, "failed");
    assert.equal(hostOf(report, host).level, null);
  }
  assert.match(report.summary, /^Demo doctor: 2 problems, so Demo would not work fully\. First: /);
});

test("D1: a directory marketplace whose plugin folder was deleted fails in Claude Code", async () => {
  const world = makeWorld().healthy();
  fs.rmSync(world.roots.demo.claude, { recursive: true, force: true });
  const report = await world.doctor();
  const [entry] = failsWith(report, "install-folder-missing", "claude");
  assert.equal(entry.path, world.roots.demo.claude);
  assert.equal(hostOf(report, "codex").outcome, "ok");
});

// ---------------------------------------------------------------- D2
test("D2: one changed byte in an installed SKILL.md fails with payload-digest-mismatch in both hosts; host-added files are ignored", async () => {
  const world = makeWorld().healthy();
  const exclude = demoConfig().install.payload.exclude;
  const digest = independentDigest(world.roots.demo.claude, { exclude });
  assert.equal(independentDigest(world.roots.demo.codex, { exclude }), digest, "the two hosts hold the same build");
  world.writeReceipt({ digest });
  fs.mkdirSync(path.join(world.roots.demo.claude, ".in_use"), { recursive: true });
  fs.writeFileSync(path.join(world.roots.demo.claude, ".in_use", "4242"), "pid");
  fs.writeFileSync(path.join(world.roots.demo.codex, ".DS_Store"), "finder");
  const clean = passes(await world.doctor());
  for (const host of BOTH) assert.deepEqual({ ...hostOf(clean, host).plugin.digest, actual: undefined }, { checked: true, matches: true, expected: digest, actual: undefined, reason: null });

  for (const host of BOTH) {
    const file = path.join(world.roots.demo[host], "skills", "alpha", "SKILL.md");
    const bytes = fs.readFileSync(file);
    bytes[bytes.length - 2] ^= 1;
    fs.writeFileSync(file, bytes);
  }
  const report = await world.doctor();
  for (const host of BOTH) {
    failsWith(report, "payload-digest-mismatch", host);
    assert.equal(hostOf(report, host).plugin.digest.matches, false);
  }
});

test("D2: after the plugin's own installer put a later commit in place, the kit receipt's older digest is not a fault; the same commit still is", async () => {
  // 19 Dec 2026: `npm run install:github` installed Super-outer 7.1.1 and updated only Super-outer's own receipt, so the
  // doctor compared the new files with the 7.1.0 digest in the kit receipt and reported payload-digest-mismatch.
  const world = makeWorld().healthy();
  world.writeReceipt({ digest: independentDigest(world.roots.demo.claude, { exclude: demoConfig().install.payload.exclude }) });
  for (const host of BOTH) fs.appendFileSync(path.join(world.roots.demo[host], "skills", "alpha", "SKILL.md"), "\nA later build.\n");
  const ownInstaller = (id, commit) => {
    registerAdapter(id, { resolve: async () => null, fetch: async () => null, apply: async () => null, undo: async () => null, currentCommit: () => ({ commit, source: "receipt" }) });
    return demoConfig((config) => { config.install.adapter = id; });
  };
  const later = await world.doctor({ config: ownInstaller("demo-own-installer-later", SHA_B) });
  valid(later);
  none(later, "payload-digest-mismatch");
  for (const host of BOTH) {
    assert.equal(hostOf(later, host).plugin.digest.matches, false);
    assert.match(hostOf(later, host).plugin.digest.reason, /own installer later installed commit bbbbbbbbbbbb/);
  }
  const same = await world.doctor({ config: ownInstaller("demo-own-installer-same", SHA_A) });
  for (const host of BOTH) failsWith(same, "payload-digest-mismatch", host);
});

test("D2: a receipt with Super-outer's own digest kind is left to the plugin's check", async () => {
  const world = makeWorld().healthy();
  world.writeReceipt({ digest: "0".repeat(64), kind: "super-outer-payload@1" });
  const report = passes(await world.doctor());
  assert.equal(hostOf(report, "claude").plugin.digest.checked, false);
  assert.match(hostOf(report, "claude").plugin.digest.reason, /super-outer-payload@1/);
});

// ---------------------------------------------------------------- D3
test("D3: a required skill folder removed from the loaded root fails with required-skill-missing in both hosts", async () => {
  const world = makeWorld().healthy();
  for (const host of BOTH) fs.rmSync(path.join(world.roots.demo[host], "skills", "beta"), { recursive: true, force: true });
  const report = await world.doctor();
  for (const host of BOTH) {
    const [entry] = failsWith(report, "required-skill-missing", host);
    assert.deepEqual(entry.blocks, ["beta"]);
  }
});

test("D3: a missing optional skill is not a fault", async () => {
  const world = makeWorld().install({ name: "demo", skills: ["alpha", "beta"] });
  passes(await world.doctor());
});

// ---------------------------------------------------------------- D4
const standaloneVariants = [
  { label: "a folder in ~/.agents/skills", host: "codex", plant: (world) => { const p = path.join(world.agentsSkills, "old-gamma"); fs.mkdirSync(p, { recursive: true }); return { path: p }; } },
  {
    label: "a link in ~/.claude/skills", host: "claude",
    plant: (world) => {
      const target = path.join(world.home, "elsewhere", "old-gamma");
      fs.mkdirSync(target, { recursive: true });
      const p = path.join(world.claudeProfile, "skills", "old-gamma");
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.symlinkSync(target, p);
      return { path: p, target, dangling: false };
    },
  },
  {
    label: "a dangling link in ~/.claude/skills", host: "claude",
    plant: (world) => {
      const target = path.join(world.home, "gone", "old-gamma");
      const p = path.join(world.claudeProfile, "skills", "old-gamma");
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.symlinkSync(target, p);
      return { path: p, target, dangling: true };
    },
  },
  { label: "a folder in $CODEX_HOME/skills", host: "codex", plant: (world) => { const p = path.join(world.codexHome, "skills", "old-gamma"); fs.mkdirSync(p, { recursive: true }); return { path: p }; } },
  { label: "a file in ~/.agents/skills", host: "codex", plant: (world) => { const p = path.join(world.agentsSkills, "old-gamma"); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, "old"); return { path: p }; } },
];

for (const variant of standaloneVariants) {
  test(`D4: a moves.json uninstall name as ${variant.label} fails with standalone-copy naming the path`, async () => {
    const world = makeWorld().healthy();
    const planted = variant.plant(world);
    const report = await world.doctor();
    const [entry] = failsWith(report, "standalone-copy");
    assert.equal(entry.path, planted.path);
    assert.equal(entry.host, variant.host);
    if (planted.target) assert.ok(entry.message.includes(planted.target), "the message names the link target");
    if (planted.dangling) assert.match(entry.message, /no longer exists/);
  });
}

test("D4: names are matched only in the host skill folders: .system, plugin caches, other plugins' moves and a known collision are left alone", async () => {
  const world = makeWorld().healthy();
  fs.mkdirSync(path.join(world.codexHome, "skills", ".system", "old-gamma"), { recursive: true });
  world.install({ name: "elsewhere", skills: ["old-gamma"] }); // the known collision, served from plugin caches
  fs.mkdirSync(path.join(world.agentsSkills, "leaving"), { recursive: true }); // moved from demo to another plugin: that plugin's doctor flags it
  const report = passes(await world.doctor());
  none(report, "standalone-copy");
});

test("D4: retired skills of this plugin and skills that stay are flagged as standalone copies too", async () => {
  const world = makeWorld().healthy();
  fs.mkdirSync(path.join(world.agentsSkills, "old-tool"), { recursive: true });
  fs.mkdirSync(path.join(world.claudeProfile, "skills", "alpha"), { recursive: true });
  const report = await world.doctor();
  const found = failsWith(report, "standalone-copy");
  assert.deepEqual(found.map((entry) => path.basename(entry.path)).sort(), ["alpha", "old-tool"]);
});

const realPluginConfig = (id, skills) => demoConfig((c) => {
  c.plugin.id = id;
  c.plugin.display_name = id;
  c.install.hosts.claude.plugin_id = `${id}@${id}`;
  c.install.hosts.codex.plugin_id = `${id}@${id}`;
  c.skills = { required: skills, optional: [] };
});

test("D4: with the kit's real moves.json, a standalone build-course beside shva is flagged", async () => {
  const world = makeWorld().install({ name: "shva", market: "shva", skills: ["build-course"] });
  const config = realPluginConfig("shva", ["build-course"]);
  passes(await world.doctor({ config, moves: "kit" }), "shva");
  fs.mkdirSync(path.join(world.agentsSkills, "build-course"), { recursive: true });
  const [entry] = failsWith(await world.doctor({ config, moves: "kit" }), "standalone-copy");
  assert.equal(entry.path, path.join(world.agentsSkills, "build-course"));
});

test("D4: with the kit's real moves.json, the vid skill atom-creator serves from its cache is a known collision, never flagged; a standalone vid is", async () => {
  const world = makeWorld().install({ name: "super-design", market: "super-design", skills: ["build-dashboard"] });
  world.install({ name: "atom-creator", skills: ["vid"], hosts: ["claude"] });
  const config = realPluginConfig("super-design", ["build-dashboard"]);
  none(passes(await world.doctor({ config, moves: "kit" }), "super-design"), "standalone-copy");
  fs.mkdirSync(path.join(world.claudeProfile, "skills"), { recursive: true });
  fs.symlinkSync(path.join(world.home, "old-skills", "vid"), path.join(world.claudeProfile, "skills", "vid"));
  const [entry] = failsWith(await world.doctor({ config, moves: "kit" }), "standalone-copy", "claude");
  assert.match(entry.message, /no longer exists/);
});

// ---------------------------------------------------------------- D5
test("D5: the plugin registered twice (two ids switched on) fails with duplicate-registration in each host", async () => {
  const world = makeWorld().healthy();
  world.install({ name: "demo", market: "demo-other", skills: ["alpha", "beta"] });
  const report = await world.doctor();
  for (const host of BOTH) {
    const [entry] = failsWith(report, "duplicate-registration", host);
    assert.match(entry.message, /demo@demo-market/);
    assert.match(entry.message, /demo@demo-other/);
  }
});

test("D5: a second registration that is switched off is not a duplicate", async () => {
  const world = makeWorld().healthy();
  world.install({ name: "demo", market: "demo-other", skills: ["alpha", "beta"], enabled: false });
  passes(await world.doctor());
});

// ---------------------------------------------------------------- D6
test("D6: a skill moved to this plugin but still in the source plugin's loaded root fails with stale-moved-skill naming that plugin", async () => {
  const world = makeWorld().healthy();
  world.install({ name: "donor", skills: ["gamma", "kept"] });
  const report = await world.doctor();
  for (const host of BOTH) {
    const [entry] = failsWith(report, "stale-moved-skill", host);
    assert.match(entry.message, /installed donor still holds gamma/);
    assert.match(entry.message, /Update donor\./);
  }
});

test("D6: a skill this plugin gave away or retired, still in its own loaded root, fails naming this plugin", async () => {
  const world = makeWorld().install({ name: "demo", skills: ["alpha", "beta", "leaving", "old-tool"] });
  const report = await world.doctor();
  const found = failsWith(report, "stale-moved-skill", "claude");
  assert.deepEqual(found.map((entry) => path.basename(entry.path)).sort(), ["leaving", "old-tool"]);
  assert.ok(found.every((entry) => /Update demo\./.test(entry.message)));
  assert.match(found.find((entry) => entry.path.endsWith("old-tool")).message, /was retired/);
});

test("D6: the source plugin updated (skill gone) passes", async () => {
  const world = makeWorld().healthy();
  world.install({ name: "donor", skills: ["kept"] });
  passes(await world.doctor());
});

test("C3 part 4: an older version folder of the plugin a skill moved out of, left in a host's plugin cache, is reported with the folder to remove; never the loaded version", async () => {
  const world = makeWorld().healthy();
  world.install({ name: "donor", version: "1.1.0", skills: ["kept"] });
  const oldFolder = (profile) => path.join(profile, "plugins", "cache", "donor-market", "donor", "1.0.0");
  for (const profile of [world.claudeProfile, world.codexHome]) {
    for (const skill of ["gamma", "kept"]) {
      fs.mkdirSync(path.join(oldFolder(profile), "skills", skill), { recursive: true });
      fs.writeFileSync(path.join(oldFolder(profile), "skills", skill, "SKILL.md"), `---\nname: ${skill}\n---\n`);
    }
  }
  // The same skill name in an unrelated plugin's cache is that plugin's own, never this check's.
  fs.mkdirSync(path.join(world.claudeProfile, "plugins", "cache", "elsewhere-market", "elsewhere", "0.1.0", "skills", "gamma"), { recursive: true });
  const report = passes(await world.doctor());
  for (const [host, profile] of [["claude", world.claudeProfile], ["codex", world.codexHome]]) {
    const [entry, ...more] = only(report, "old-cache-copy", host);
    assert.equal(more.length, 0, `${host}: one finding per folder`);
    assert.equal(entry.severity, "warning", "the host does not load it, so it never fails the doctor");
    assert.equal(entry.path, oldFolder(profile));
    assert.match(entry.message, /old donor 1\.0\.0 folder/);
    assert.match(entry.message, /still holds gamma/);
    assert.ok(entry.message.includes(`remove ${oldFolder(profile)}`), entry.message);
    assert.doesNotMatch(entry.message, /kept/, "a skill that did not move is not named");
  }
  // The source plugin uninstalled: its old cache folder is still a stale copy.
  world.claude.records = world.claude.records.filter((record) => !record.id.startsWith("donor@"));
  world.codex.plugins = world.codex.plugins.filter((plugin) => !plugin.id.startsWith("donor@"));
  world.write();
  const gone = passes(await world.doctor());
  assert.equal(findingsOf(gone, "old-cache-copy").length, 2);
  // Removed, nothing is reported.
  for (const profile of [world.claudeProfile, world.codexHome]) fs.rmSync(oldFolder(profile), { recursive: true });
  none(passes(await world.doctor()), "old-cache-copy");
});

test("C3 part 4: the loaded version of the source plugin holding a moved skill is stale-moved-skill only, never also an old cache copy", async () => {
  const world = makeWorld().healthy();
  world.install({ name: "donor", version: "1.0.0", skills: ["gamma", "kept"] });
  const report = await world.doctor();
  for (const host of BOTH) failsWith(report, "stale-moved-skill", host);
  none(report, "old-cache-copy");
});

// ---------------------------------------------------------------- D7
const blockedBeta = (severity = "fault") => async () => ({
  findings: [{ code: "skill-blocked", severity, message: "beta can't run: the invented renderer is not installed. Install it, or mark beta as not used on this machine.", blocks: ["beta"] }],
});

test("D7: an extra check that reports a required workflow blocked fails; marked not used, it passes and is listed as not checked", async () => {
  const world = makeWorld().healthy();
  const blocked = await world.doctor({ extraChecks: blockedBeta() });
  const [entry] = failsWith(blocked, "skill-blocked");
  assert.deepEqual(entry.blocks, ["beta"]);

  const notUsed = passes(await world.doctor({ extraChecks: blockedBeta(), machine: { not_used: { demo: ["beta"] } } }));
  assert.ok(notUsed.not_checked.includes("beta"));
  assert.equal(findingsOf(notUsed, "skill-blocked")[0].severity, "warning");
});

test("D7: blocked skills are graded by the kit, whatever severity the plugin's check gave", async () => {
  const world = makeWorld().healthy();
  failsWith(await world.doctor({ extraChecks: blockedBeta("warning") }), "skill-blocked");
  const optional = await world.doctor({ extraChecks: async () => ({ findings: [{ code: "skill-blocked", severity: "fault", message: "gamma can't run here.", blocks: ["gamma"] }] }) });
  passes(optional);
  assert.equal(findingsOf(optional, "skill-blocked")[0].severity, "warning");
});

test("D7: a not-used skill missing from the installed copy is not a fault", async () => {
  const world = makeWorld().install({ name: "demo", skills: ["alpha"] });
  failsWith(await world.doctor(), "required-skill-missing");
  const report = passes(await world.doctor({ machine: { not_used: { demo: ["beta"] } } }));
  assert.ok(report.not_checked.includes("beta"));
});

// ---------------------------------------------------------------- D8
const toolConfig = (binary) => demoConfig((config) => { config.binaries = [{ name: "fake-tool", required: false, why: "draws the invented pictures", ...binary }]; });

test("D8: a binary required for a required skill missing from PATH fails with binary-missing and skill-blocked", async () => {
  const world = makeWorld().healthy();
  const report = await world.doctor({ config: toolConfig({ required_for: ["beta"] }) });
  failsWith(report, "skill-blocked");
  const [missing] = only(report, "binary-missing");
  assert.equal(missing.severity, "warning");
  assert.deepEqual(findingsOf(report, "skill-blocked")[0].blocks, ["beta"]);
  assert.equal(report.calls.findExecutable.filter((name) => name === "fake-tool").length, 1);

  world.executables["fake-tool"] = "/invented/bin/fake-tool";
  passes(await world.doctor({ config: toolConfig({ required_for: ["beta"] }) }));
});

test("D8: a required binary missing is a fault; an optional one only for an optional skill is a warning", async () => {
  const world = makeWorld().healthy();
  failsWith(await world.doctor({ config: toolConfig({ required: true }) }), "binary-missing");
  const optional = passes(await world.doctor({ config: toolConfig({ required_for: ["gamma"] }) }));
  assert.equal(findingsOf(optional, "skill-blocked")[0].severity, "warning");
});

test("D8: a binary older than min_version is binary-too-old; an unreadable version is treated as too old, never left open", async () => {
  const world = makeWorld().healthy();
  world.executables["fake-tool"] = "/invented/bin/fake-tool";
  const config = toolConfig({ required: true, min_version: "3.1", version_args: ["--version"] });
  failsWith(await world.doctor({ config, probes: { binaryVersion: () => "2.9.0" } }), "binary-too-old");
  passes(await world.doctor({ config, probes: { binaryVersion: () => "3.10" } }));
  // A required binary whose version cannot be read: a fault, so doctor never says "no fault found" with this check open.
  const unknown = await world.doctor({ config, probes: { binaryVersion: () => null } });
  const [entry] = failsWith(unknown, "binary-version-unknown");
  assert.equal(entry.path, "/invented/bin/fake-tool");
  assert.match(entry.message, /could not be read, so it is treated as too old/);
  assert.doesNotMatch(unknown.summary, /no fault found/i);
  const crashed = await world.doctor({ config, probes: { binaryVersion: () => { throw new Error("spawn failed"); } } });
  failsWith(crashed, "binary-version-unknown");
  // An optional binary that a required skill needs blocks that skill; one nothing required needs is a warning.
  const forBeta = await world.doctor({ config: toolConfig({ min_version: "3.1", required_for: ["beta"] }), probes: { binaryVersion: () => null } });
  const [blocked] = failsWith(forBeta, "skill-blocked");
  assert.deepEqual(blocked.blocks, ["beta"]);
  assert.match(blocked.message, /version of the fake-tool command could not be read/);
  assert.equal(only(forBeta, "binary-version-unknown")[0].severity, "warning");
  const optional = passes(await world.doctor({ config: toolConfig({ min_version: "3.1", required_for: ["gamma"] }), probes: { binaryVersion: () => null } }));
  assert.equal(only(optional, "binary-version-unknown")[0].severity, "warning");
  assert.equal(only(optional, "skill-blocked")[0].severity, "warning");
});

// ---------------------------------------------------------------- D9
test("D9: the plugin switched off in Claude Code settings and in Codex config fails with plugin-disabled per host", async () => {
  const world = makeWorld().healthy();
  world.claude.enabled["demo@demo-market"] = false;
  world.codex.plugins[0].enabled = false;
  world.write();
  const report = await world.doctor();
  for (const host of BOTH) {
    failsWith(report, "plugin-disabled", host);
    assert.equal(hostOf(report, host).levels.enabled, "failed");
    assert.equal(hostOf(report, host).level, "installed");
  }
});

test("D9: managed settings that switch every hook off fail a plugin with hooks with hooks-disabled", async () => {
  const world = makeWorld().healthy();
  fs.mkdirSync(world.managedDir, { recursive: true });
  fs.writeFileSync(path.join(world.managedDir, "managed-settings.json"), JSON.stringify({ disableAllHooks: true }));
  const config = hooksConfig();
  const report = await world.doctor({ config, probes: { codexInventory: async () => fakeInventory({ root: world.roots.demo.codex }) } });
  const [entry] = failsWith(report, "hooks-disabled", "claude");
  assert.match(entry.message, /organization's managed settings/);
  // The same file does not matter to a plugin without hooks.
  passes(await world.doctor());
});

test("D9: disableAllHooks in user settings, and allowManagedHooksOnly without an exemption, block the hooks; a managed exemption passes", async () => {
  const world = makeWorld().healthy();
  const inventory = { codexInventory: async () => fakeInventory({ root: world.roots.demo.codex }) };
  world.claude.settings = { disableAllHooks: true };
  world.write();
  failsWith(await world.doctor({ config: hooksConfig(), probes: inventory }), "hooks-disabled", "claude");
  world.claude.settings = {};
  world.write();
  fs.mkdirSync(world.managedDir, { recursive: true });
  fs.writeFileSync(path.join(world.managedDir, "managed-settings.json"), JSON.stringify({ allowManagedHooksOnly: true }));
  failsWith(await world.doctor({ config: hooksConfig(), probes: inventory }), "hooks-blocked-by-policy", "claude");
  fs.mkdirSync(path.join(world.managedDir, "managed-settings.d"), { recursive: true });
  fs.writeFileSync(path.join(world.managedDir, "managed-settings.d", "10-demo.json"), JSON.stringify({ enabledPlugins: { "demo@demo-market": true } }));
  passes(await world.doctor({ config: hooksConfig(), probes: inventory }));
});

test("D9: an unreadable managed settings file is a fault, because the policy cannot be read", async () => {
  const world = makeWorld().healthy();
  fs.mkdirSync(world.managedDir, { recursive: true });
  fs.writeFileSync(path.join(world.managedDir, "managed-settings.json"), "{ not json");
  failsWith(await world.doctor(), "managed-settings-unreadable", "claude");
});

// ---------------------------------------------------------------- D10
test("D10: Codex hooks marked modified give exit 3 with the Codex review line as next step", async () => {
  const world = makeWorld().healthy();
  const calls = [];
  const report = await world.doctor({ config: hooksConfig(), probes: { codexInventory: async (args) => { calls.push(args); return fakeInventory({ root: world.roots.demo.codex, trust: "modified" }); } } });
  assert.equal(report.exit_code, 3);
  assert.equal(report.outcome, "pending-review");
  valid(report);
  const codex = hostOf(report, "codex");
  assert.equal(codex.outcome, "pending-review");
  assert.equal(codex.levels.trusted, "pending");
  assert.equal(codex.next_step, codexReviewLine("Demo"));
  assert.equal(codex.next_step, "Open Codex, type /hooks, trust the Demo entries, then start a new session.");
  assert.equal(only(report, "codex-hooks-pending-review", "codex")[0].severity, "pending");
  assert.match(report.summary, /^Demo doctor: installed, waiting for your review in Codex\. Open Codex, type \/hooks/);
  assert.equal(calls[0].profile, world.codexHome);
  assert.equal(calls[0].project, world.project);
  assert.doesNotMatch(formatDoctorReport(report), /no fault found|Ready/);
});

test("D10: all hooks trusted proves the trusted level; another plugin's untrusted hooks do not count", async () => {
  const world = makeWorld().healthy();
  const other = fakeInventory({ plugin: "stranger", market: "x", trust: "untrusted" }).hooks;
  const report = passes(await world.doctor({ config: hooksConfig(), probes: { codexInventory: async () => fakeInventory({ root: world.roots.demo.codex, others: other }) } }));
  assert.equal(hostOf(report, "codex").levels.trusted, "proved");
  assert.equal(hostOf(report, "codex").level, "trusted");
});

test("D10: an unanswered inventory, a switched-off hook, an unknown trust state or no hooks listed are faults; a fault beats a pending review", async () => {
  const world = makeWorld().healthy();
  const root = world.roots.demo.codex;
  failsWith(await world.doctor({ config: hooksConfig(), probes: { codexInventory: async () => unavailableInventory() } }), "codex-inventory-unavailable", "codex");
  failsWith(await world.doctor({ config: hooksConfig(), probes: { codexInventory: async () => fakeInventory({ root, enabled: { stop: false } }) } }), "codex-hook-disabled", "codex");
  failsWith(await world.doctor({ config: hooksConfig(), probes: { codexInventory: async () => fakeInventory({ root, trust: { stop: "weird" } }) } }), "trust-unknown", "codex");
  failsWith(await world.doctor({ config: hooksConfig(), probes: { codexInventory: async () => ({ ran: true, hooks: [] }) } }), "trust-unknown", "codex");
  const mixed = await world.doctor({ config: hooksConfig(), probes: { codexInventory: async () => fakeInventory({ root, trust: { stop: "modified" }, enabled: { stop: false } }) } });
  assert.equal(mixed.exit_code, 1);
  assert.equal(exitCodeFor(mixed), 1);
});

// ---------------------------------------------------------------- D11
test("D11: no profile folders and no executables exit 4", async () => {
  const world = makeWorld({ profiles: false });
  const report = await world.doctor();
  assert.equal(report.exit_code, 4);
  assert.equal(report.outcome, "no-host");
  assert.equal(report.summary, `Demo doctor: neither Claude Code nor Codex was found for ${world.home}.`);
  valid(report);
  for (const host of BOTH) assert.equal(hostOf(report, host).present, false);
  for (const host of BOTH) assert.equal(hostOf(report, host).outcome, "absent", "looked for and not found, so absent rather than not used");
  assert.match(formatDoctorReport(report), /Claude Code: not found for this home\.\nCodex: not found for this home\./);
  assert.doesNotMatch(formatDoctorReport(report), /no fault found|\bready\b/i);
});

test("D11: --hosts naming only an absent host exits 4; an executable alone makes a host present", async () => {
  const world = makeWorld({ profiles: false });
  fs.mkdirSync(world.claudeProfile, { recursive: true });
  world.install({ name: "demo", skills: ["alpha", "beta"], hosts: ["claude"] });
  const codexOnly = await world.doctor({ hosts: ["codex"] });
  assert.equal(codexOnly.exit_code, 4);
  assert.equal(codexOnly.summary, `Demo doctor: Codex was not found for ${world.home}.`, "the summary names the only host looked for");
  assert.equal(hostOf(codexOnly, "codex").outcome, "absent");
  assert.equal(hostOf(codexOnly, "claude").outcome, "not-used");
  valid(codexOnly);
  world.executables.codex = "/invented/bin/codex";
  const report = await world.doctor({ hosts: ["codex"] });
  failsWith(report, "not-installed", "codex");
  assert.equal(hostOf(report, "claude").outcome, "not-used");
});

// ---------------------------------------------------------------- D12
test("D12: installed in Claude Code only while Codex is present and in use fails with not-installed for Codex", async () => {
  const world = makeWorld().install({ name: "demo", skills: ["alpha", "beta"], hosts: ["claude"] });
  const report = await world.doctor();
  failsWith(report, "not-installed", "codex");
  assert.equal(hostOf(report, "claude").outcome, "ok");
  assert.equal(hostOf(report, "codex").levels.installed, "failed");
});

test("D12: a machine that uses Claude Code only passes; a machine that lists Codex where it is absent fails", async () => {
  const world = makeWorld().install({ name: "demo", skills: ["alpha", "beta"], hosts: ["claude"] });
  const claudeOnly = passes(await world.doctor({ machine: { hosts: ["claude"] } }));
  assert.equal(hostOf(claudeOnly, "codex").outcome, "not-used");
  fs.rmSync(world.codexHome, { recursive: true, force: true });
  const report = await world.doctor({ machine: { hosts: ["claude", "codex"] } });
  failsWith(report, "not-installed", "codex");
  assert.equal(hostOf(report, "codex").present, false);
});

test("D12: a machine that lists only Codex, where Codex is absent but Claude Code is here, fails with not-installed (exit 1), not \"no host\" (exit 4)", async () => {
  const world = makeWorld().install({ name: "demo", skills: ["alpha", "beta"], hosts: ["claude"] });
  fs.rmSync(world.codexHome, { recursive: true, force: true });
  const report = await world.doctor({ machine: { hosts: ["codex"] } });
  const [entry] = failsWith(report, "not-installed", "codex");
  assert.match(entry.message, /Codex is listed as in use on this machine, but it was not found/);
  assert.equal(hostOf(report, "claude").outcome, "not-used");
  assert.equal(hostOf(report, "codex").outcome, "failed");
  assert.match(report.summary, /^Demo doctor: 1 problem, so Demo would not work fully\. First: Codex is listed as in use/);
  assert.doesNotMatch(report.summary, /neither Claude Code nor Codex/);
  // With nothing present at all, it is still exit 4.
  fs.rmSync(world.claudeProfile, { recursive: true, force: true });
  const nothing = await world.doctor({ machine: { hosts: ["codex"] } });
  assert.equal(nothing.exit_code, 4);
  assert.equal(nothing.summary, `Demo doctor: Codex was not found for ${world.home}.`);
  valid(nothing);
});

// ---------------------------------------------------------------- D13
const PLANTS = [
  { id: "folder-missing", kind: "fault", apply: (world) => fs.rmSync(world.roots.demo.claude, { recursive: true, force: true }) },
  { id: "skill-missing", kind: "fault", apply: (world) => fs.rmSync(path.join(world.roots.demo.codex, "skills", "beta"), { recursive: true, force: true }) },
  { id: "standalone", kind: "fault", apply: (world) => fs.mkdirSync(path.join(world.agentsSkills, "old-gamma"), { recursive: true }) },
  { id: "disabled", kind: "fault", apply: (world) => { world.codex.plugins[0].enabled = false; world.write(); } },
  { id: "pending", kind: "pending", apply: (world, run) => { run.inventoryTrust = "modified"; } },
  { id: "extra-ready", kind: "fault", apply: (world, run) => { run.extra.push({ code: "workflow-blocked", severity: "fault", message: "Ready: 4 of 5 invented workflows. READY now. The fifth needs a tool." }); } },
  { id: "warnings", kind: "warning", apply: (world, run) => { run.extra.push({ code: "invented-warning", severity: "warning", message: "Ready to go, mostly: one invented warning. No fault found in the rest." }); run.notices.push("Invented notice: ready when you are."); run.compare = "diverged"; } },
];

test("D13: over every combination of planted faults, a non-zero exit never prints \"no fault found\" or \"Ready\", and the exit follows the findings", async () => {
  let combinations = 0;
  for (let mask = 0; mask < 2 ** PLANTS.length; mask += 1) {
    const plants = PLANTS.filter((_, index) => mask & (1 << index));
    const world = makeWorld().healthy();
    const run = { extra: [], inventoryTrust: "trusted", compare: "equal", notices: [] };
    for (const plant of plants) plant.apply(world, run);
    const report = await world.doctor({
      config: hooksConfig((config) => { config.hooks.claude = false; }),
      extraChecks: async () => ({ findings: run.extra }),
      probes: {
        codexInventory: async () => fakeInventory({ root: world.roots.demo.codex, trust: run.inventoryTrust }),
        compareWithGitHub: async () => ({ relation: run.compare, installed: { commit: SHA_A, source: "receipt" }, target: { sha: SHA_B } }),
        readNotices: () => run.notices,
      },
    });
    valid(report);
    const text = formatDoctorReport(report);
    const label = plants.map((plant) => plant.id).join("+") || "none";
    const disabledCodex = plants.some((plant) => plant.id === "disabled");
    const expected = plants.some((plant) => plant.kind === "fault") ? 1 : plants.some((plant) => plant.kind === "pending") && !disabledCodex ? 3 : 0;
    assert.equal(report.exit_code, expected, `${label}: ${report.summary}`);
    assert.equal(exitCodeFor(report), report.exit_code, label);
    assert.equal(text.split("\n")[0], report.summary, label);
    if (report.exit_code !== 0) {
      // Any case: "READY" and "ready" are as much a claim as "Ready". The --json report is held to the same rule as the text.
      const json = JSON.stringify(withoutCalls(report));
      for (const [where, value] of [["text", text], ["summary", report.summary], ["json", json]]) {
        assert.doesNotMatch(value, /no fault found/i, `${label} (${where})`);
        assert.doesNotMatch(value, /\bready\b/i, `${label} (${where})`);
      }
    } else {
      assert.match(report.summary, /^Demo doctor: no fault found\./, label);
    }
    combinations += 1;
  }
  assert.equal(combinations, 128);
});

test("D13: doctorCommand's text output and --json agree with the report", async () => {
  const world = makeWorld().healthy();
  fs.rmSync(path.join(world.roots.demo.claude, "skills", "alpha"), { recursive: true, force: true });
  const { probes } = fakeProbes(world);
  const io = () => { const chunks = []; return { write: (text) => chunks.push(text), text: () => chunks.join("") }; };
  const out = io();
  const err = io();
  const code = await doctorCommand(["--home", world.home, "--project", world.project, "--no-self-update"], { config: demoConfig(), env: world.env, stdout: out, stderr: err, probes, moves: demoMoves() });
  assert.equal(code, 1);
  assert.match(out.text(), /^Demo doctor: 1 problem, so Demo would not work fully\. First: Claude Code: the required skill alpha is missing/);
  assert.doesNotMatch(out.text(), /no fault found|\bReady\b/);
  const json = io();
  const jsonCode = await doctorCommand(["--json", "--home", world.home, "--project", world.project, "--offline"], { config: demoConfig(), env: world.env, stdout: json, stderr: io(), probes, moves: demoMoves() });
  const parsed = JSON.parse(json.text());
  assert.equal(jsonCode, parsed.exit_code);
  assertValid("doctor-report", parsed);
  assert.equal(parsed.github.reason, "offline");
});

test("D13: a fault whose own message claims readiness is named by its code in the summary, and --json carries no claim either", async () => {
  const world = makeWorld().healthy();
  const extraChecks = async () => ({ findings: [{ code: "workflow-blocked", severity: "fault", message: "Ready: 4 of 5 invented workflows. READY now. ready? No fault found elsewhere." }] });
  const report = await world.doctor({ extraChecks });
  const [entry] = failsWith(report, "workflow-blocked");
  assert.equal(report.summary, "Demo doctor: 1 problem, so Demo would not work fully. First: workflow-blocked; see the findings.");
  assert.equal(entry.message, "Usable: 4 of 5 invented workflows. USABLE now. usable? no fault reported elsewhere.");
  const { probes } = fakeProbes(world);
  const out = [];
  const code = await doctorCommand(["--json", "--home", world.home, "--project", world.project, "--no-self-update"], { config: demoConfig(), env: world.env, stdout: { write: (text) => out.push(text) }, stderr: { write: () => {} }, probes, moves: demoMoves(), extraChecks });
  assert.equal(code, 1);
  const text = out.join("");
  assert.equal(JSON.parse(text).exit_code, 1);
  assert.doesNotMatch(text, /\bready\b/i);
  assert.doesNotMatch(text, /no fault found/i);
  // At exit 0 the plugin's own words are left as they are.
  const fine = passes(await world.doctor({ extraChecks: async () => ({ findings: [{ code: "workflows", severity: "note", message: "Ready: 5 of 5 invented workflows." }] }) }));
  assert.equal(only(fine, "workflows")[0].message, "Ready: 5 of 5 invented workflows.");
});

test("doctorCommand: usage errors exit 2, --help exits 0, and a missing config is a usage error", async () => {
  const sink = { write: () => {} };
  const errors = [];
  const stderr = { write: (text) => errors.push(text) };
  assert.equal(await doctorCommand(["--bogus"], { config: demoConfig(), stdout: sink, stderr }), 2);
  assert.equal(await doctorCommand(["--hosts", "cursor"], { config: demoConfig(), stdout: sink, stderr }), 2);
  assert.equal(await doctorCommand(["--home"], { config: demoConfig(), stdout: sink, stderr }), 2);
  assert.equal(await doctorCommand([], { config: undefined, stdout: sink, stderr }), 2);
  const help = [];
  assert.equal(await doctorCommand(["--help"], { config: demoConfig(), stdout: { write: (text) => help.push(text) }, stderr }), 0);
  assert.match(help.join(""), /Exit codes: 0 no fault found, 1 a fault, 2 usage, 3 .*\/hooks, 4 no host found/);
  await assert.rejects(runDoctor({ config: demoConfig(), mode: "loud" }), (error) => error.code === "bad-mode" && error.exit === 2);
});

// ---------------------------------------------------------------- D14
const partnerConfig = (companion) => demoConfig((config) => { config.companions = [{ plugin: "partner", required: false, why: "the invented partner draws the pictures", ...companion }]; });

test("D14: a required companion missing fails; an optional one missing passes with a warning", async () => {
  const world = makeWorld().healthy();
  const required = await world.doctor({ config: partnerConfig({ required: true }) });
  for (const host of BOTH) failsWith(required, "companion-missing", host);
  const optional = passes(await world.doctor({ config: partnerConfig({ required: false }) }));
  assert.ok(findingsOf(optional, "companion-missing").every((entry) => entry.severity === "warning"));
  assert.equal(findingsOf(optional, "companion-missing").length, 2);
});

test("D14: an optional companion that a required skill needs blocks that skill; a companion in one host only is checked there", async () => {
  const world = makeWorld().healthy();
  const blocked = await world.doctor({ config: partnerConfig({ required_for: ["beta"] }) });
  failsWith(blocked, "skill-blocked");
  world.install({ name: "partner", skills: ["draw"], hosts: ["claude"] });
  const claudeOnly = passes(await world.doctor({ config: partnerConfig({ required: true, hosts: ["claude"] }) }));
  none(claudeOnly, "companion-missing");
});

test("D14: a companion older than min_version is companion-too-old", async () => {
  const world = makeWorld().healthy();
  world.install({ name: "partner", version: "1.9.0", skills: ["draw"] });
  failsWith(await world.doctor({ config: partnerConfig({ required: true, min_version: "1.10.0" }) }), "companion-too-old");
  passes(await world.doctor({ config: partnerConfig({ required: true, min_version: "1.2.0" }) }));
});

test("conflicts: a conflicting plugin switched on is reported at its configured severity", async () => {
  const world = makeWorld().healthy();
  world.install({ name: "rival", skills: ["alpha"], hosts: ["codex"] });
  const conflict = (severity) => demoConfig((config) => { config.conflicts = [{ plugin: "rival", severity, why: "it answers the same invented requests" }]; });
  failsWith(await world.doctor({ config: conflict("fault") }), "conflict-installed", "codex");
  const warning = passes(await world.doctor({ config: conflict("warning") }));
  assert.equal(only(warning, "conflict-installed")[0].severity, "warning");
});

test("outside skills: missing is a warning, required_for blocks; found standalone or in a plugin passes", async () => {
  const world = makeWorld().healthy();
  const config = (entry) => demoConfig((c) => { c.outside_skills = [{ name: "lens", why: "the invented review lens", ...entry }]; });
  const warn = passes(await world.doctor({ config: config({}) }));
  assert.equal(findingsOf(warn, "outside-skill-missing").length, 2);
  failsWith(await world.doctor({ config: config({ required_for: ["alpha"] }) }), "skill-blocked");
  fs.mkdirSync(path.join(world.claudeProfile, "skills", "lens"), { recursive: true });
  world.install({ name: "toolbox", skills: ["lens"], hosts: ["codex"] });
  none(passes(await world.doctor({ config: config({ required_for: ["alpha"] }) })), "outside-skill-missing");
  const scoped = passes(await world.doctor({ config: demoConfig((c) => { c.outside_skills = [{ name: "toolbox:lens", why: "the invented review lens" }]; }) }));
  assert.deepEqual(findingsOf(scoped, "outside-skill-missing").map((entry) => entry.host), ["claude"]);
});

// ---------------------------------------------------------------- D15
test("D15: a retired plugin whose skills this plugin took, installed and switched on, fails with retired-plugin-installed", async () => {
  const world = makeWorld().healthy();
  world.install({ name: "old-demo", skills: ["other-thing"], hosts: ["claude"] });
  const report = await world.doctor();
  const [entry] = failsWith(report, "retired-plugin-installed", "claude");
  assert.match(entry.message, /retired plugin old-demo/);
  assert.equal(hostOf(report, "codex").outcome, "ok");
  // Switched off, it no longer answers.
  world.claude.enabled["old-demo@old-demo-market"] = false;
  world.write();
  passes(await world.doctor());
});

test("D15: a retired plugin that still holds a skill it gave this plugin says uninstall, first and only, never update", async () => {
  const world = makeWorld().healthy();
  world.install({ name: "old-demo", skills: ["alpha", "other-thing"] }); // alpha merged into demo; old-demo is retired
  const report = await world.doctor();
  for (const host of BOTH) failsWith(report, "retired-plugin-installed", host);
  none(report, "stale-moved-skill");
  assert.match(report.summary, /First: .*retired plugin old-demo .*Uninstall old-demo\.$/);
  const messages = [...report.hosts.flatMap((h) => h.findings), ...report.plugin_checks].map((entry) => entry.message);
  assert.ok(!messages.some((message) => /Update old-demo/.test(message)), messages.join("\n"));
  assert.ok(!/Update old-demo/.test(formatDoctorReport(report)));
  // Switched off in both hosts, it no longer answers, so nothing is reported.
  world.install({ name: "old-demo", skills: ["alpha", "other-thing"], enabled: false });
  passes(await world.doctor());
});

test("D15: a retired plugin whose skills went elsewhere is not this plugin's to report", async () => {
  const world = makeWorld().healthy();
  world.install({ name: "old-demo", skills: ["other-thing"] });
  const moves = demoMoves((m) => { m.entries = m.entries.filter((entry) => entry.source.plugin !== "old-demo"); });
  passes(await world.doctor({ moves }));
});

// ---------------------------------------------------------------- D16
test("D16: GitHub behind, ahead, diverged or offline exits 0 with the matching note or warning", async () => {
  const world = makeWorld().healthy();
  const cases = [
    { relation: "behind", code: "github-behind", severity: "note", expected: "behind" },
    { relation: "ahead", code: "github-ahead", severity: "note", expected: "ahead" },
    { relation: "diverged", code: "github-diverged", severity: "warning", expected: "diverged" },
    { relation: "offline", code: "github-unknown", severity: "note", expected: "unknown" },
    { relation: "no-ci-pass", code: "github-unknown", severity: "note", expected: "unknown" },
    { relation: "unknown", code: "github-unknown", severity: "note", expected: "unknown" },
  ];
  for (const { relation, code, severity, expected } of cases) {
    const report = passes(await world.doctor({ probes: { compareWithGitHub: async () => ({ relation, installed: { commit: SHA_A, source: "digest-match" }, target: { sha: SHA_B }, reason: relation === "unknown" ? "no match in the last 50 commits" : null }) } }));
    assert.equal(only(report, code)[0].severity, severity, relation);
    assert.equal(report.github.relation, expected, relation);
    assert.equal(report.github.checked, true);
    assert.equal(report.github.target_commit, SHA_B);
    assert.doesNotMatch(report.summary, /matches GitHub/, relation);
  }
  const crashed = passes(await world.doctor({ probes: { compareWithGitHub: async () => { throw new Error("gh: network is unreachable"); } } }));
  assert.equal(crashed.github.relation, "unknown");
  only(crashed, "github-unknown");
});

test("D16: the compare probe gets the installed hosts; --offline and planned CI never call it", async () => {
  const world = makeWorld().install({ name: "demo", skills: ["alpha", "beta"], kind: "github" });
  const report = passes(await world.doctor());
  const [args] = report.calls.compareWithGitHub;
  assert.deepEqual(args.installed.hosts.map((entry) => [entry.host, entry.plugin_id, entry.version]), [["claude", "demo@demo-market", "1.0.0"], ["codex", "demo@demo-market", "1.0.0"]]);
  assert.equal(args.installed.hosts[0].commit, SHA_A);
  assert.equal(args.installed.hosts[0].commit_source, "host-record");
  // DOCTOR-GITHUB-SHAPE: compareInstalled reads installed.commit, .source and .digest, never only the hosts list.
  assert.deepEqual([args.installed.commit, args.installed.source, args.installed.version], [SHA_A, "host-record", "1.0.0"]);
  assert.equal(args.installed.digest, independentDigest(world.roots.demo.claude));
  // A receipt that describes the loaded copy wins over the host record; one that does not is ignored.
  const receiptFile = world.writeReceipt({ digest: independentDigest(world.roots.demo.claude) });
  const fromReceipt = JSON.parse(fs.readFileSync(receiptFile, "utf8"));
  fs.writeFileSync(receiptFile, JSON.stringify({ ...fromReceipt, commit: SHA_B }));
  const [withReceipt] = (await world.doctor()).calls.compareWithGitHub;
  assert.deepEqual([withReceipt.installed.commit, withReceipt.installed.source], [SHA_B, "receipt"]);
  fs.writeFileSync(receiptFile, JSON.stringify({ ...fromReceipt, commit: SHA_B, payload: { ...fromReceipt.payload, digest: "c".repeat(64) } }));
  const [stale] = (await world.doctor()).calls.compareWithGitHub;
  assert.deepEqual([stale.installed.commit, stale.installed.source], [SHA_A, "host-record"]);
  // Hosts with different files are not compared: the relation is unknown and says why.
  fs.rmSync(receiptFile);
  fs.writeFileSync(path.join(world.roots.demo.codex, "skills", "alpha", "extra.md"), "invented difference\n");
  const differ = await world.doctor();
  assert.equal(differ.calls.compareWithGitHub.length, 0);
  assert.deepEqual([differ.github.relation, differ.github.reason], ["unknown", "Claude Code and Codex hold different copies"]);
  const offline = passes(await world.doctor({ offline: true }));
  assert.equal(offline.calls.compareWithGitHub.length, 0);
  assert.equal(offline.calls.selfUpdate.length, 0);
  assert.deepEqual(offline.github, { checked: false, relation: null, reason: "offline" });
  assert.ok(offline.not_checked.includes("check:github (offline)"));
  const planned = passes(await world.doctor({ config: demoConfig((config) => { config.ci.status = "planned"; }) }));
  assert.equal(planned.calls.compareWithGitHub.length, 0);
});

// ---------------------------------------------------------------- D17
test("D17: a failed start fails with native-start-failed; static mode never calls the start probe", async () => {
  const world = makeWorld().healthy();
  const staticReport = passes(await world.doctor());
  assert.equal(staticReport.calls.nativeStart.length, 0);
  assert.equal(staticReport.calls.livePrompt.length, 0);
  const report = await world.doctor({ mode: "starts", probes: { nativeStart: async ({ host }) => (host === "claude" ? { attempted: true, passed: false, reason: "Claude Code did not list the demo plugin" } : { attempted: true, passed: true, reason: null }) } });
  const [entry] = failsWith(report, "native-start-failed", "claude");
  assert.match(entry.message, /did not list the demo plugin/);
  assert.equal(hostOf(report, "claude").levels.starts, "failed");
  assert.equal(hostOf(report, "codex").levels.starts, "proved");
  assert.equal(report.calls.livePrompt.length, 0);
});

test("D17: a passing start proves the starts level with the expected roots and required skills; not attempted is a warning", async () => {
  const world = makeWorld().healthy();
  const report = passes(await world.doctor({ mode: "starts", probes: { nativeStart: async () => ({ attempted: true, passed: true, reason: null, evidence: { plugin_listed: true } }) } }));
  for (const host of BOTH) assert.equal(hostOf(report, host).level, "starts");
  const args = report.calls.nativeStart.find((entry) => entry.host === "claude");
  assert.deepEqual(args.expectedRoots, [world.roots.demo.claude, world.roots.demo.claudeCache]);
  assert.deepEqual(args.requiredSkills, ["alpha", "beta"]);
  assert.equal(args.pluginName, "demo");
  assert.equal(args.profile, world.claudeProfile);
  const skipped = passes(await world.doctor({ mode: "starts", probes: { nativeStart: async () => ({ attempted: false, passed: false, reason: "this Codex profile is signed in" }) } }));
  assert.equal(hostOf(skipped, "codex").levels.starts, "not-attempted");
  assert.equal(hostOf(skipped, "codex").level, "enabled");
  assert.equal(only(skipped, "native-start-not-attempted", "codex")[0].severity, "warning");
});

// Real commands that break the default start probe: a hang (stopped at the start timeout), a script whose interpreter is gone, and no file at all.
const brokenHostCommand = (dir, name, kind) => {
  const file = path.join(dir, `${kind}-${name}`, name);
  if (kind === "missing") return file;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, kind === "hang" ? `#!${process.execPath}\nsetTimeout(() => {}, 60_000);\n` : "#!/nonexistent/harness-kit-interpreter\necho hi\n", { mode: 0o755 });
  return file;
};

test("D17: a Claude Code that hangs at start and is stopped at the timeout fails with native-start-failed (exit 1), never \"not attempted\"", async () => {
  const world = makeWorld().healthy();
  const bin = makeTempDir("harness-kit-bin-");
  world.executables.claude = brokenHostCommand(bin, "claude", "hang");
  const started = Date.now();
  const report = await world.doctor({ mode: "starts", hosts: ["claude"], startTimeoutMs: 1_000, probes: { nativeStart: "default" } });
  assert.ok(Date.now() - started < 30_000, "the hang is stopped at the start timeout");
  const [entry] = failsWith(report, "native-start-failed", "claude");
  assert.match(entry.message, /did not finish starting within 1 s and was stopped/);
  none(report, "native-start-not-attempted");
  assert.equal(hostOf(report, "claude").levels.starts, "failed");
  assert.equal(hostOf(report, "claude").evidence.starts.error_code, "ETIMEDOUT");
  assert.match(report.summary, /^Demo doctor: 1 problem/);
  assert.doesNotMatch(formatDoctorReport(report), /no fault found/i);
});

test("D17: with the default start probe, only a command that is not there is \"not attempted\"; a hung Codex or a Claude Code whose interpreter is gone is a failed start", async () => {
  const world = makeWorld().healthy();
  const bin = makeTempDir("harness-kit-bin-");
  world.executables.claude = brokenHostCommand(bin, "claude", "missing");
  world.executables.codex = brokenHostCommand(bin, "codex", "missing");
  const missing = passes(await world.doctor({ mode: "starts", probes: { nativeStart: "default" } }));
  for (const host of BOTH) {
    assert.equal(hostOf(missing, host).levels.starts, "not-attempted", host);
    assert.equal(only(missing, "native-start-not-attempted", host)[0].severity, "warning");
  }
  world.executables.claude = brokenHostCommand(bin, "claude", "no-interpreter");
  const noInterpreter = await world.doctor({ mode: "starts", hosts: ["claude"], startTimeoutMs: 5_000, probes: { nativeStart: "default" } });
  const [claudeEntry] = failsWith(noInterpreter, "native-start-failed", "claude");
  assert.match(claudeEntry.message, /exists but could not be started/);
  world.executables.codex = brokenHostCommand(bin, "codex", "hang");
  const hung = await world.doctor({ mode: "starts", hosts: ["codex"], startTimeoutMs: 500, probes: { nativeStart: "default" } });
  const [codexEntry] = failsWith(hung, "native-start-failed", "codex");
  assert.match(codexEntry.message, /did not finish within 0\.5 s and was stopped/);
});

test("D17: the start timeout reaches the start probe", async () => {
  const world = makeWorld().healthy();
  const report = passes(await world.doctor({ mode: "starts", startTimeoutMs: 4_321, probes: { nativeStart: async () => ({ attempted: true, passed: true }) } }));
  assert.deepEqual(report.calls.nativeStart.map((entry) => entry.timeoutMs), [4_321, 4_321]);
});

test("D17: a host with a fault is not started", async () => {
  const world = makeWorld().healthy();
  fs.rmSync(path.join(world.roots.demo.codex, "skills", "alpha"), { recursive: true, force: true });
  const report = await world.doctor({ mode: "starts", probes: { nativeStart: async () => ({ attempted: true, passed: true }) } });
  assert.deepEqual(report.calls.nativeStart.map((entry) => entry.host), ["claude"]);
  assert.equal(hostOf(report, "codex").levels.starts, "not-attempted");
});

test("live mode: the canary routes to the expected skill (running proved), routes elsewhere (live-failed) or cannot be sent (live-not-attempted)", async () => {
  const world = makeWorld().healthy();
  const started = { nativeStart: async () => ({ attempted: true, passed: true }) };
  const ok = passes(await world.doctor({ mode: "live", probes: { ...started, livePrompt: async ({ canary }) => ({ attempted: true, passed: true, routed: { plugin: "demo", skill: canary.expect_skill } }) } }));
  for (const host of BOTH) assert.equal(hostOf(ok, host).level, "running");
  assert.equal(ok.calls.livePrompt[0].canary.expect_skill, "alpha");
  const wrong = await world.doctor({ mode: "live", probes: { ...started, livePrompt: async () => ({ attempted: true, passed: false, routed: { plugin: "rival", skill: "alpha" } }) } });
  const [entry] = failsWith(wrong, "live-failed", "claude");
  assert.match(entry.message, /went to rival:alpha, not demo:alpha/);
  failsWith(await world.doctor({ mode: "live", probes: { ...started, livePrompt: async () => ({ attempted: false, reason: "no key" }) } }), "live-not-attempted");
  failsWith(await world.doctor({ mode: "live", config: demoConfig((config) => { delete config.doctor; }), probes: { ...started, livePrompt: async () => ({ attempted: true, passed: true }) } }), "live-not-attempted");
});

// ---------------------------------------------------------------- default probes with fake host commands
const fakeHostCommand = (dir, name, { stdout, log }) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!${process.execPath}
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), env: {
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ?? null, CLAUDE_CODE_OAUTH_TOKEN: process.env.CLAUDE_CODE_OAUTH_TOKEN ?? null,
  CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR ?? null, CODEX_HOME: process.env.CODEX_HOME ?? null, HOME: process.env.HOME ?? null,
  CLAUDECODE: process.env.CLAUDECODE ?? null, SUPER_OUTER_JEV: process.env.SUPER_OUTER_JEV ?? null } }) + "\\n");
let input = ""; process.stdin.on("data", (c) => { input += c; }); process.stdin.on("end", () => {
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ stdin: input }) + "\\n");
  process.stdout.write(${JSON.stringify(stdout)});
  process.exit(${name === "claude" ? 1 : 0});
});
`, { mode: 0o755 });
  return file;
};

test("default start probe: the recorded Claude Code init and Codex plugin list prove starts, keyless and with stdin closed", async () => {
  const world = makeWorld().install({ name: "demo", version: "1.2.3", skills: ["hello"] });
  const bin = makeTempDir("harness-kit-bin-");
  const log = path.join(bin, "calls.jsonl");
  const market = path.join(world.home, "markets", "demo-market");
  const claudeOut = fs.readFileSync(path.join(FIXTURES, "claude-start.fixture.jsonl"), "utf8").replaceAll("<MARKET>", market).replaceAll("<HOME>", world.home);
  const codexOut = fs.readFileSync(path.join(FIXTURES, "codex-plugin-list.fixture.json"), "utf8").replaceAll("<MARKET>", market).replaceAll("<HOME>", world.home);
  world.executables.claude = fakeHostCommand(bin, "claude", { stdout: claudeOut, log });
  world.executables.codex = fakeHostCommand(bin, "codex", { stdout: codexOut, log });
  const config = demoConfig((c) => { c.skills = { required: ["hello"], optional: [] }; });
  const env = { ...world.env, CLAUDECODE: "1", CLAUDE_CODE_OAUTH_TOKEN: "invented-oauth-token", SUPER_OUTER_ACTIVATION_ID: "x" };
  const report = passes(await world.doctor({ config, mode: "starts", env, probes: { nativeStart: "default" } }));
  for (const host of BOTH) assert.equal(hostOf(report, host).levels.starts, "proved", host);
  assert.equal(hostOf(report, "claude").evidence.starts.ended_with, "authentication failure");
  const calls = fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const claudeCall = calls.find((entry) => entry.argv?.[0] === "-p");
  assert.ok(claudeCall.argv.includes("--no-session-persistence"));
  assert.equal(claudeCall.env.ANTHROPIC_API_KEY, "sk-ant-invalid-harness-kit-doctor");
  assert.equal(claudeCall.env.CLAUDE_CODE_OAUTH_TOKEN, null);
  assert.equal(claudeCall.env.CLAUDECODE, null);
  assert.equal(claudeCall.env.CLAUDE_CONFIG_DIR, world.claudeProfile);
  assert.equal(claudeCall.env.HOME, world.home);
  assert.equal(claudeCall.env.SUPER_OUTER_JEV, "off");
  const codexCall = calls.find((entry) => entry.argv?.[0] === "plugin");
  // Only the plugin's own marketplace is listed, so a slow refresh of Codex's remote stores cannot stop the check (19 Dec 2026).
  assert.deepEqual(codexCall.argv, ["plugin", "list", "--marketplace", "demo-market", "--json"]);
  assert.equal(codexCall.env.CODEX_HOME, world.codexHome);
  assert.ok(calls.filter((entry) => "stdin" in entry).every((entry) => entry.stdin === ""), "stdin is closed and empty");

  // The same commands, but the plugin is switched off in Codex's list and a required skill is not listed by Claude Code.
  const disabled = fs.readFileSync(path.join(FIXTURES, "codex-plugin-list-disabled.fixture.json"), "utf8").replaceAll("<MARKET>", market).replaceAll("<HOME>", world.home);
  world.executables.codex = fakeHostCommand(bin, "codex", { stdout: disabled, log });
  const failing = await world.doctor({ config: demoConfig((c) => { c.skills = { required: ["hello"], optional: [] }; }), mode: "starts", probes: { nativeStart: "default" } });
  const [codexEntry] = failsWith(failing, "native-start-failed", "codex");
  assert.match(codexEntry.message, /switched off/);
  fs.mkdirSync(path.join(world.roots.demo.claude, "skills", "extra"), { recursive: true });
  fs.writeFileSync(path.join(world.roots.demo.claude, "skills", "extra", "SKILL.md"), "---\nname: extra\n---\n");
  const missingSkill = await world.doctor({ config: demoConfig((c) => { c.skills = { required: ["hello", "extra"], optional: [] }; }), mode: "starts", hosts: ["claude"], probes: { nativeStart: "default" } });
  const [claudeEntry] = failsWith(missingSkill, "native-start-failed", "claude");
  assert.match(claudeEntry.message, /did not list demo:extra/);
});

// ---------------------------------------------------------------- self-update, notices, environment, extra checks
test("self-update runs first with trigger doctor; it is skipped when switched off, offline, by variable or when checked recently", async () => {
  const world = makeWorld().healthy();
  const config = demoConfig();
  // Self-update has started on this machine (an earlier self-update run wrote its state); the doctor never starts it.
  const started = path.join(world.dataHome, "harness-kit", "self-update", "state.json");
  fs.mkdirSync(path.dirname(started), { recursive: true });
  fs.writeFileSync(started, JSON.stringify({ first_run_at: "2026-12-01T00:00:00.000Z", switch_at: "2026-12-08T00:00:00.000Z" }));
  const ran = passes(await world.doctor({ config, probes: { selfUpdate: async () => ({ mode: "report-only", entries: [], notices: ["Self-update would install demo 1.1.0."], exit_code: 0 }) } }));
  assert.equal(ran.calls.selfUpdate.length, 1);
  assert.equal(ran.calls.selfUpdate[0].trigger, "doctor");
  assert.equal(ran.calls.selfUpdate[0].configs[0], config);
  assert.equal(ran.self_update.mode, "report-only");
  assert.deepEqual(ran.notices, ["Self-update would install demo 1.1.0."]);
  only(ran, "self-update-notice");
  assert.equal((await world.doctor({ selfUpdate: false })).calls.selfUpdate.length, 0);
  assert.equal((await world.doctor({ env: { ...world.env, HARNESS_KIT_SELF_UPDATE: "off" } })).calls.selfUpdate.length, 0);
  const state = path.join(world.dataHome, "harness-kit", "self-update", "state.json");
  fs.mkdirSync(path.dirname(state), { recursive: true });
  fs.writeFileSync(state, JSON.stringify({ last_checked: { demo: new Date(Date.now() - 3_600_000).toISOString() } }));
  const recent = passes(await world.doctor());
  assert.equal(recent.calls.selfUpdate.length, 0);
  assert.ok(recent.not_checked.includes("check:self-update (checked less than 6 hours ago)"));
  fs.writeFileSync(state, JSON.stringify({ last_checked: { demo: new Date(Date.now() - 7 * 3_600_000).toISOString() } }));
  assert.equal((await world.doctor()).calls.selfUpdate.length, 1);
});

test("a self-update crash, open environment reports and notices are notes and never change the exit code", async () => {
  const world = makeWorld().healthy();
  const state = path.join(world.dataHome, "harness-kit", "self-update", "state.json");
  fs.mkdirSync(path.dirname(state), { recursive: true });
  fs.writeFileSync(state, JSON.stringify({ first_run_at: "2026-12-01T00:00:00.000Z", switch_at: "2026-12-08T00:00:00.000Z" }));
  const report = passes(await world.doctor({
    probes: {
      selfUpdate: async () => { throw new Error("lock held by GH_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123"); },
      envReports: () => [{ fingerprint: "E-0123456789abcdef", kind: "binary-missing", subject: "fake-tool", detail: "not on PATH" }],
      readNotices: () => ["Self-update switched from report-only to live today."],
    },
  }));
  assert.equal(only(report, "self-update-failed")[0].severity, "note");
  assert.doesNotMatch(JSON.stringify(report), /ghp_abcdefghij/, "secrets are redacted");
  assert.equal(only(report, "env-report-open")[0].severity, "note");
  assert.deepEqual(report.notices, ["Self-update switched from report-only to live today."]);
});

test("extra checks: findings land on their host, a crash is a fault, and stronger levels replace the generic probes", async () => {
  const world = makeWorld().healthy();
  const placed = await world.doctor({ extraChecks: async (ctx) => {
    assert.equal(ctx.hosts.claude.report.plugin.id, "demo@demo-market");
    assert.equal(ctx.mode, "static");
    return { findings: [{ code: "Hook Event Missing!", severity: "fault", host: "codex", message: "Codex: the invented hook is missing." }] };
  } });
  const [entry] = failsWith(placed, "hook-event-missing", "codex");
  assert.ok(hostOf(placed, "codex").findings.includes(entry));
  failsWith(await world.doctor({ extraChecks: async () => { throw new Error("boom"); } }), "extra-check-failed");
  const stronger = passes(await world.doctor({ mode: "starts", extraChecks: async () => ({ findings: [], levels: { claude: { starts: "proved" }, codex: { starts: "proved" } } }) }));
  assert.equal(stronger.calls.nativeStart.length, 0);
  for (const host of BOTH) assert.equal(hostOf(stronger, host).level, "starts");
  const silentFail = await world.doctor({ mode: "starts", extraChecks: async () => ({ levels: { codex: { starts: "failed" } } }), probes: { nativeStart: async () => ({ attempted: true, passed: true }) } });
  failsWith(silentFail, "extra-check-failed", "codex");
  const pending = await world.doctor({ extraChecks: async () => ({ levels: { codex: { trusted: "pending" } } }) });
  assert.equal(pending.exit_code, 3);
  assert.equal(hostOf(pending, "codex").next_step, codexReviewLine("Demo"));
});

test("a profile variable pointing elsewhere while --home is named is a fault, as in Super-outer's doctor", async () => {
  const world = makeWorld().healthy();
  const elsewhere = makeTempDir("harness-kit-elsewhere-");
  const report = await world.doctor({ env: { ...world.env, CLAUDE_CONFIG_DIR: elsewhere } });
  const [entry] = failsWith(report, "profile-elsewhere", "claude");
  assert.match(entry.message, new RegExp(`CLAUDE_CONFIG_DIR is set to ${elsewhere.replaceAll("/", "\\/")}`));
  assert.equal(hostOf(report, "claude").profile_source, "--home");
});

test("--hosts limits the check: the other host is not used and its faults are not reported", async () => {
  const world = makeWorld().healthy();
  fs.rmSync(world.roots.demo.codex, { recursive: true, force: true });
  const report = passes(await world.doctor({ hosts: ["claude"] }));
  assert.equal(hostOf(report, "codex").outcome, "not-used");
  assert.deepEqual(hostOf(report, "codex").findings, []);
  assert.match(report.summary, /Claude Code: enabled\./);
  assert.doesNotMatch(report.summary, /Codex/);
});

test("extra-check findings about a host not used in this run are notes in plugin_checks, shown and never counted", async () => {
  const world = makeWorld().healthy();
  const extraChecks = async () => ({ findings: [
    { code: "hook-event-missing", severity: "fault", host: "codex", message: "Codex: the invented hook is missing." },
    { code: "skill-blocked", severity: "fault", host: "codex", blocks: ["beta"], message: "beta can't run in Codex: the invented renderer is missing." },
  ] });
  for (const limit of [{ hosts: ["claude"] }, { machine: { hosts: ["claude"] } }]) {
    const report = passes(await world.doctor({ ...limit, extraChecks }));
    assert.equal(hostOf(report, "codex").outcome, "not-used");
    assert.deepEqual(hostOf(report, "codex").findings, []);
    const parked = report.plugin_checks.filter((entry) => entry.host === "codex");
    assert.deepEqual(parked.map((entry) => [entry.code, entry.severity]), [["hook-event-missing", "note"], ["skill-blocked", "note"]]);
    assert.match(parked[0].message, /^Codex is not checked in this run, so this fault from Demo's own checks does not count: Codex: the invented hook is missing\.$/);
    const text = formatDoctorReport(report);
    assert.ok(text.includes("Codex: not used here, so not checked."));
    assert.ok(text.includes("note: Codex is not checked in this run"), "the finding is shown, not hidden under the not-used line");
  }
  // For a host in use, the same finding counts.
  failsWith(await world.doctor({ extraChecks }), "hook-event-missing", "codex");
});

test("hosts-differ: different versions in the two hosts are a warning", async () => {
  const world = makeWorld();
  world.install({ name: "demo", skills: ["alpha", "beta"], hosts: ["claude"], version: "1.0.0" });
  world.install({ name: "demo", skills: ["alpha", "beta"], hosts: ["codex"], version: "1.1.0" });
  const report = passes(await world.doctor());
  assert.equal(only(report, "hosts-differ")[0].severity, "warning");
});

test("version-mismatch and manifest-unreadable are installed-level faults", async () => {
  const world = makeWorld().healthy();
  fs.writeFileSync(path.join(world.roots.demo.claude, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "demo", version: "2.0.0" }));
  failsWith(await world.doctor(), "version-mismatch", "claude");
  fs.writeFileSync(path.join(world.roots.demo.codex, ".codex-plugin", "plugin.json"), "{");
  failsWith(await world.doctor(), "manifest-unreadable", "codex");
});

test("a moves list that cannot be read or has the wrong shape is a fault (it ships inside the kit, so the copy is broken), and the check is listed as not done", async () => {
  const world = makeWorld().healthy();
  fs.mkdirSync(path.join(world.agentsSkills, "old-gamma"), { recursive: true }); // a standalone copy the unread list would have caught
  for (const moves of [null, { not: "valid" }, { entries: "none" }, "moves"]) {
    const report = await world.doctor({ moves });
    const [entry] = failsWith(report, "moves-unreadable");
    assert.equal(entry.host, null);
    assert.match(entry.message, /Install Demo again/);
    assert.ok(report.not_checked.includes("check:standalone-copies (moves.json unreadable)"));
    assert.doesNotMatch(formatDoctorReport(report), /no fault found/i);
  }
});

test("C-1: a doctor run never starts self-update: with no self-update state it skips it and writes no state, clock, log, lock or registry", async () => {
  const world = makeWorld().healthy();
  const config = demoConfig();
  config._file = path.join(world.home, "installed", "kit.config.json");
  const kitData = path.join(world.dataHome, "harness-kit");
  const before = snapshotTree(kitData);
  // The real self-update and registry code run here, so a write would show on disk; only what self-update would
  // install or ask GitHub is faked (nothing is installed, so it never reaches GitHub).
  const installApi = { recoverInterrupted: async () => ({ recovered: [], skipped: [] }), installedState: async () => ({ hosts_in_use: [], hosts: [] }), install: async () => { throw new Error("no install expected"); } };
  const realSelfUpdate = (args) => selfUpdate({ ...args, probes: { installApi, github: {} } });
  const report = passes(await world.doctor({ config, probes: { selfUpdate: realSelfUpdate, registerPlugin: "default" } }));
  assert.deepEqual(snapshotTree(kitData), before, "the doctor wrote nothing under the kit's data folder");
  assert.ok(report.not_checked.some((entry) => /^check:self-update \(not started on this machine yet/.test(entry)), report.not_checked.join(" | "));
  assert.equal(report.self_update, null);
  assert.equal(fs.existsSync(path.join(kitData, "self-update", "state.json")), false, "the report-only clock was not started");
  assert.equal(fs.existsSync(path.join(kitData, "registry.json")), false, "the doctor did not register the plugin");
  const note = only(report, "self-update-unregistered")[0];
  assert.equal(note.severity, "note");
});

test("C-1: a doctor run against another home never runs self-update, even when this machine's self-update has started", async () => {
  const world = makeWorld().healthy();
  const state = path.join(world.dataHome, "harness-kit", "self-update", "state.json");
  fs.mkdirSync(path.dirname(state), { recursive: true });
  fs.writeFileSync(state, JSON.stringify({ first_run_at: "2026-12-01T00:00:00.000Z", switch_at: "2026-12-08T00:00:00.000Z" }));
  const other = makeWorld().healthy();
  const report = await world.doctor({ home: other.home });
  assert.equal(report.calls.selfUpdate.length, 0);
  assert.ok(report.not_checked.some((entry) => /^check:self-update \(another home/.test(entry)), report.not_checked.join(" | "));
});

test("an unreadable Claude Code plugin list is reported as not installed there, with the reason", async () => {
  const world = makeWorld().healthy();
  fs.writeFileSync(path.join(world.claudeProfile, "plugins", "installed_plugins.json"), "{ broken");
  const [entry] = failsWith(await world.doctor(), "not-installed", "claude");
  assert.match(entry.message, /cannot be read \(the file is not valid JSON\)/);
});

test("settleLevel and exitCodeFor follow DESIGN.md §3.5 exactly", () => {
  assert.equal(settleLevel({ installed: "proved", enabled: "proved", trusted: "not-applicable", starts: "proved", running: "not-checked" }), "starts");
  assert.equal(settleLevel({ installed: "proved", enabled: "failed", trusted: "not-applicable", starts: "proved", running: "proved" }), "installed");
  assert.equal(settleLevel({ installed: "proved", enabled: "proved", trusted: "pending", starts: "proved", running: "proved" }), "enabled");
  assert.equal(settleLevel({ installed: "failed", enabled: "proved", trusted: "proved", starts: "proved", running: "proved" }), null);
  const host = (findings, extra = {}) => ({ host: "claude", present: true, outcome: "ok", findings, ...extra });
  assert.equal(exitCodeFor({ hosts: [host([]), { ...host([]), present: false }], plugin_checks: [] }), 0);
  assert.equal(exitCodeFor({ hosts: [host([{ severity: "pending" }])], plugin_checks: [{ severity: "fault" }] }), 1);
  assert.equal(exitCodeFor({ hosts: [host([{ severity: "pending" }, { severity: "warning" }])], plugin_checks: [{ severity: "note" }] }), 3);
  assert.equal(exitCodeFor({ hosts: [host([], { outcome: "not-used" }), host([], { present: false })], plugin_checks: [{ severity: "fault" }] }), 4);
  // A host in use that is absent fails when another host is here, and that is exit 1, not 4.
  assert.equal(exitCodeFor({ hosts: [host([], { outcome: "not-used" }), host([{ severity: "fault" }], { present: false, outcome: "failed" })], plugin_checks: [] }), 1);
});
