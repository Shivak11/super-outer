import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildPackage, listPackageFiles, verifyPackage } from "../scripts/build-package.mjs";
import { codexHookBlockers, missingCodexHookEvents, missingCodexSkills, readCodexPluginHooks } from "../scripts/check-codex-hooks.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readSource = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

test("the installable package leaves out the Agent Plugins root manifest, so Codex finds the hooks", () => {
  const relatives = listPackageFiles(root).map((file) => file.relative);
  assert.equal(relatives.includes("plugin.json"), false, "plugin.json must stay in the repository only");
  assert.deepEqual(codexHookBlockers(relatives, readSource), []);
});

test("the package verifier refuses a package that carries the Agent Plugins root manifest", () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "so-codex-verify-"));
  try {
    const built = buildPackage({ root, outputDir: scratch });
    assert.equal(verifyPackage({ packageFile: built.package }).valid, true);
    // Put the repository's root manifest into a copy of the real package.
    const tainted = path.join(scratch, "tainted.zip");
    fs.copyFileSync(built.package, tainted);
    fs.mkdirSync(path.join(scratch, "super-outer"));
    fs.copyFileSync(path.join(root, "plugin.json"), path.join(scratch, "super-outer", "plugin.json"));
    const zipped = spawnSync("zip", ["-q", "-0", "-X", tainted, "super-outer/plugin.json"], { cwd: scratch });
    assert.equal(zipped.status, 0, String(zipped.stderr));
    assert.throws(() => verifyPackage({ packageFile: tainted }), /Codex would load none of its hooks/);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test("the repository itself keeps the Agent Plugins root manifest", () => {
  assert.match(readSource("plugin.json"), /agent-plugins\.org/);
});

test("an Agent Plugins root manifest is reported as blocking Codex hooks", () => {
  const relatives = ["plugin.json", "hooks/hooks.json", ".codex-plugin/plugin.json"];
  const blockers = codexHookBlockers(relatives, (relative) =>
    relative === "plugin.json" ? '{"$schema":"https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"}' : '{"name":"x"}');
  assert.equal(blockers.length, 1);
  assert.match(blockers[0], /Agent Plugins manifest/);
});

test("a missing hooks file or a hooks field in the Codex manifest is reported", () => {
  assert.match(codexHookBlockers([".codex-plugin/plugin.json"], () => "{}").join(" "), /hooks\.json is missing/);
  assert.match(codexHookBlockers(["hooks/hooks.json", ".codex-plugin/plugin.json"], () => '{"hooks":"./h.json"}').join(" "), /names hooks itself/);
});

test("skill folders Codex does not list are named", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "so-codex-skills-"));
  try {
    for (const name of ["one", "two"]) {
      fs.mkdirSync(path.join(folder, "skills", name), { recursive: true });
      fs.writeFileSync(path.join(folder, "skills", name, "SKILL.md"), "---\nname: x\n---\n");
    }
    assert.deepEqual(missingCodexSkills({ pluginFolder: folder, skills: ["super-outer:one"] }), ["two"]);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("missing events are named", () => {
  assert.deepEqual(missingCodexHookEvents(["userPromptSubmit", "preToolUse", "stop"]), ["postToolUse", "sessionStart"]);
  assert.deepEqual(missingCodexHookEvents([]), ["userPromptSubmit", "preToolUse", "postToolUse", "sessionStart", "stop"]);
});

// Asks a real Codex. It starts Codex's local app server and sends nothing to a
// model; it runs only when SUPER_OUTER_CODEX_LIVE=1, because CI has no Codex.
test("an installed Codex lists the hooks in the packaged plugin", { skip: process.env.SUPER_OUTER_CODEX_LIVE !== "1" }, async () => {
  const staged = fs.mkdtempSync(path.join(os.tmpdir(), "so-codex-package-"));
  try {
    for (const file of listPackageFiles(root)) {
      const target = path.join(staged, file.relative);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(file.absolute, target);
    }
    const result = await readCodexPluginHooks({ pluginFolder: staged });
    assert.equal(result.ran, true, result.reason);
    assert.deepEqual(missingCodexHookEvents(result.events), []);
    // Every skill folder must reach Codex too; a skill Codex cannot list is never chosen.
    assert.deepEqual(missingCodexSkills({ pluginFolder: staged, skills: result.skills }), []);
    assert.ok(result.skills.includes("super-outer:edge-cases"));
    assert.ok(result.skills.includes("super-outer:gearbox"));
    assert.ok(result.skills.includes("super-outer:eval-design"));
  } finally {
    fs.rmSync(staged, { recursive: true, force: true });
  }
});

// This function runs as a standalone mock app server, written to a temporary executable.
function serveFixture() {
  const events = ["userPromptSubmit", "preToolUse", "postToolUse", "sessionStart", "stop"];
  const mode = process.env.FIXTURE_MODE;
  const hooks = events.map((eventName) => ({
    eventName, enabled: true, trustStatus: "trusted", key: "super-outer@market:" + eventName,
    sourcePath: process.env.FIXTURE_SOURCE,
  }));
  if (mode === "offline") process.exit(1);
  if (mode === "foreign") hooks.forEach((hook) => { hook.sourcePath += "-elsewhere"; });
  if (mode === "modified") hooks[3].trustStatus = "modified";
  if (mode === "disabled") hooks[0].enabled = false;
  if (mode === "unknown") delete hooks[0].trustStatus;
  if (mode === "missing") hooks.pop();
  const results = {
    initialize: {},
    "plugin/read": { plugin: { hooks: events.map((eventName) => ({ eventName })), skills: [] } },
    "hooks/list": { data: [{ cwd: process.cwd(), hooks }] },
  };
  require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
    const request = JSON.parse(line);
    if (request.id) console.log(JSON.stringify({ id: request.id, result: results[request.method] }));
  });
}

test("installed CLI checks current trust and enablement for the exact hook source", async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "so-installed-check-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  fs.mkdirSync(path.join(folder, ".codex-plugin"));
  fs.mkdirSync(path.join(folder, "hooks"));
  fs.writeFileSync(path.join(folder, ".codex-plugin/plugin.json"), '{"name":"super-outer"}');
  fs.writeFileSync(path.join(folder, "hooks/hooks.json"), '{}');
  fs.writeFileSync(path.join(folder, "codex"), "#!" + process.execPath + "\n(" + serveFixture.toString() + ")();", { mode: 0o755 });
  for (const mode of ["modified", "disabled", "foreign", "unknown", "missing", "offline", "trusted"]) {
    const result = spawnSync(process.execPath, [path.join(root, "scripts/check-codex-hooks.mjs"), folder], {
      env: { PATH: folder, FIXTURE_MODE: mode, FIXTURE_SOURCE: path.join(folder, "hooks/hooks.json") },
      encoding: "utf8", timeout: 3000,
    });
    assert.equal(result.status, mode === "trusted" ? 0 : 1, mode + " " + result.stdout + result.stderr);
    if (mode === "modified") assert.match(result.stderr, /sessionStart.*modified/);
    if (mode === "trusted") assert.match(result.stdout, /execution.*unverified/i);
  }
  const silent = path.join(folder, "slow-codex");
  fs.writeFileSync(silent, "#!" + process.execPath + "\nprocess.stdin.resume();", { mode: 0o755 });
  const timeout = await readCodexPluginHooks({ pluginFolder: folder, installed: true, codex: silent, timeoutMs: 100 });
  assert.equal(timeout.ran, false);
  assert.match(timeout.reason, /in time/);
});

// 6.10.0: ci-hosts asks the installed Codex for the plugin's skills in its
// throwaway profile, so the environment must reach the app server.
test("readCodexPluginHooks starts Codex in the environment it is given and reports its skills", async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "so-codex-env-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  fs.mkdirSync(path.join(folder, ".codex-plugin"));
  fs.writeFileSync(path.join(folder, ".codex-plugin/plugin.json"), '{"name":"super-outer"}');
  const fake = path.join(folder, "fake-codex");
  fs.writeFileSync(fake, "#!" + process.execPath + `
const skills = process.env.FIXTURE_PROFILE === "throwaway" ? [{ name: "super-outer:eval-design", enabled: true }] : [];
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.id) console.log(JSON.stringify({ id: request.id, result: request.method === "plugin/read" ? { plugin: { hooks: [], skills } } : {} }));
});`, { mode: 0o755 });
  const given = await readCodexPluginHooks({ pluginFolder: folder, codex: fake, env: { ...process.env, FIXTURE_PROFILE: "throwaway" } });
  assert.equal(given.ran, true, given.reason);
  assert.deepEqual(given.skills, ["super-outer:eval-design"]);
  const inherited = await readCodexPluginHooks({ pluginFolder: folder, codex: fake, env: { ...process.env, FIXTURE_PROFILE: "" } });
  assert.deepEqual(inherited.skills, []);
});
