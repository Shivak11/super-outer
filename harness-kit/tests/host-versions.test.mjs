/**
 * lib/host-versions.mjs and `kit host-versions` (C-3): ci/host-versions.json is
 * the one place a repo pins the Claude Code and Codex releases its CI installs;
 * the CI template reads it at run time instead of carrying its own copy. An
 * optional "tools" map pins extra tools (super-design's browser library).
 * Temp folders only.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";

import { main } from "../bin/kit.mjs";
import { HOST_VERSIONS_FILE, npmSpecs, readHostVersions, toolPin, toolPins } from "../lib/host-versions.mjs";
import { KitError } from "../lib/util.mjs";
import { cleanup, makeTempDir, makeTempHome } from "./helpers/tmp.mjs";
import { exampleConfig } from "./fixtures/install/rig.mjs";

after(cleanup);

const PINS = {
  about: "The host CLI releases CI installs. A host upgrade is a reviewed one-line change here.",
  hosts: {
    claude: { package: "@anthropic-ai/claude-code", version: "2.1.345", command: "claude" },
    codex: { package: "@openai/codex", version: "0.169.0", command: "codex" },
  },
};

/** A repo with kit.config.json at its root and, unless `pins` is null, ci/host-versions.json. */
function repoWith(pins) {
  const repo = makeTempDir("kit-host-versions-");
  fs.writeFileSync(path.join(repo, "kit.config.json"), `${JSON.stringify(exampleConfig(), null, 2)}\n`);
  if (pins !== null) {
    fs.mkdirSync(path.join(repo, "ci"), { recursive: true });
    fs.writeFileSync(path.join(repo, HOST_VERSIONS_FILE), typeof pins === "string" ? pins : `${JSON.stringify(pins, null, 2)}\n`);
  }
  return repo;
}

const sink = () => {
  let text = "";
  return { write: (chunk) => { text += chunk; return true; }, get text() { return text; } };
};

async function kit(argv, { env }) {
  const stdout = sink();
  const stderr = sink();
  const code = await main(argv, { env, stdout, stderr });
  return { code, stdout: stdout.text, stderr: stderr.text };
}

const failsWith = (fn, code) => assert.throws(fn, (error) => error instanceof KitError && error.code === code && error.exit === 1);

test("C-3: the pins are read from <repo>/ci/host-versions.json and given as npm package specs, Claude Code first", () => {
  const pins = readHostVersions({ root: repoWith(PINS) });
  assert.equal(pins.hosts.claude.version, "2.1.345");
  assert.deepEqual(npmSpecs(pins), ["@anthropic-ai/claude-code@2.1.345", "@openai/codex@0.169.0"]);
});

test("C-3: a missing, unreadable or loose pin file is a failure, never a silent latest", () => {
  failsWith(() => readHostVersions({ root: repoWith(null) }), "host-versions-missing");
  failsWith(() => readHostVersions({ root: repoWith("{ not json") }), "host-versions-invalid");
  for (const loose of [
    { hosts: { claude: PINS.hosts.claude } },
    { hosts: { ...PINS.hosts, claude: { ...PINS.hosts.claude, version: "latest" } } },
    { hosts: { ...PINS.hosts, codex: { ...PINS.hosts.codex, version: "^0.169.0" } } },
    { hosts: { ...PINS.hosts, codex: { ...PINS.hosts.codex, package: "@openai/codex; rm -rf /" } } },
  ]) failsWith(() => readHostVersions({ root: repoWith(loose) }), "host-versions-invalid");
});

test("C-3: kit host-versions --npm prints the two package specs on one line for npm install; --json gives the file", async () => {
  const { env } = makeTempHome();
  const repo = repoWith(PINS);
  const config = path.join(repo, "kit.config.json");
  const npm = await kit(["host-versions", "--config", config, "--npm"], { env });
  assert.equal(npm.code, 0, npm.stderr);
  assert.equal(npm.stdout, "@anthropic-ai/claude-code@2.1.345 @openai/codex@0.169.0\n");
  const json = await kit(["host-versions", "--config", config, "--json"], { env });
  assert.equal(json.code, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout).hosts, PINS.hosts);
  const missing = await kit(["host-versions", "--config", path.join(repoWith(null), "kit.config.json"), "--npm"], { env });
  assert.equal(missing.code, 1);
  assert.equal(missing.stdout, "", "nothing reaches npm install when the pins are missing");
  assert.match(missing.stderr, /ci\/host-versions\.json/);
});

const WITH_TOOLS = {
  ...PINS,
  tools: {
    "playwright-core": { version: "1.66.0", why: "Drives the runner's Chrome in the browser smoke test." },
    "@scope/chrome-for-testing": { version: "131.0.6778.85", why: "The browser build the smoke test opens." },
  },
};

test("tools: an optional map pins extra tools to one exact release with the reason, and a file without it is still valid", () => {
  const pins = readHostVersions({ root: repoWith(WITH_TOOLS) });
  assert.deepEqual(toolPins(pins), [
    { name: "@scope/chrome-for-testing", version: "131.0.6778.85", why: "The browser build the smoke test opens." },
    { name: "playwright-core", version: "1.66.0", why: "Drives the runner's Chrome in the browser smoke test." },
  ]);
  assert.deepEqual(toolPin(pins, "playwright-core"), {
    name: "playwright-core", version: "1.66.0", why: "Drives the runner's Chrome in the browser smoke test.", spec: "playwright-core@1.66.0",
  });
  assert.equal(readHostVersions({ root: repoWith({ ...PINS, tools: { "playwright-core": { version: "1.67.0-alpha-1765400000000", why: "A pre-release is still one release." } } }) }).tools["playwright-core"].version, "1.67.0-alpha-1765400000000");
  assert.deepEqual(toolPins(readHostVersions({ root: repoWith(PINS) })), [], "no tools map means no tools");
  assert.deepEqual(npmSpecs(pins), ["@anthropic-ai/claude-code@2.1.345", "@openai/codex@0.169.0"], "the host install line never carries a tool");
});

test("tools: a tool the file does not pin is a failure, never a silent latest, and an inherited name is not a pin", () => {
  const pins = readHostVersions({ root: repoWith(WITH_TOOLS) });
  failsWith(() => toolPin(pins, "agent-browser"), "host-versions-tool-missing");
  failsWith(() => toolPin(pins, "constructor"), "host-versions-tool-missing");
  failsWith(() => toolPin(pins, "toString"), "host-versions-tool-missing");
  failsWith(() => toolPin(readHostVersions({ root: repoWith(PINS) }), "playwright-core"), "host-versions-tool-missing");
});

test("tools: a loose tool pin fails the whole file", () => {
  const tool = (value) => ({ ...PINS, tools: { "playwright-core": value } });
  for (const loose of [
    tool({ version: "latest", why: "x" }),
    tool({ version: "^1.66.0", why: "x" }),
    tool({ version: "~1.66.0", why: "x" }),
    tool({ version: "1.x", why: "x" }),
    tool({ version: "1.66", why: "x" }),
    tool({ version: ">=1.66.0", why: "x" }),
    tool({ version: "1.66.0 || 2.0.0", why: "x" }),
    tool({ version: "1.66.0-$(id)", why: "x" }),
    tool({ version: "1.66.0" }),
    tool({ why: "Drives the browser." }),
    tool({ version: "1.66.0", why: "" }),
    tool({ version: "1.66.0", why: "   " }),
    tool({ version: "1.66.0", why: "x".repeat(301) }),
    tool({ version: "1.66.0", why: "x", package: "playwright-core" }),
    tool("1.66.0"),
    { ...PINS, tools: [{ name: "playwright-core", version: "1.66.0", why: "x" }] },
    { ...PINS, tools: { "Playwright-Core": { version: "1.66.0", why: "x" } } },
    { ...PINS, tools: { "playwright-core; rm -rf /": { version: "1.66.0", why: "x" } } },
    { ...PINS, tools: { ".hidden": { version: "1.66.0", why: "x" } } },
    { ...PINS, tools: { "@scope/": { version: "1.66.0", why: "x" } } },
    { ...PINS, tools: { ["x".repeat(215)]: { version: "1.66.0", why: "x" } } },
  ]) failsWith(() => readHostVersions({ root: repoWith(loose) }), "host-versions-invalid");
  failsWith(() => readHostVersions({ root: repoWith('{"hosts":' + JSON.stringify(PINS.hosts) + ',"tools":{"__proto__":{"version":"1.0.0","why":"x"}}}') }), "host-versions-invalid");
});

test("tools: kit host-versions --tool prints one tool's spec for npm install; --json gives its pin; --npm stays the two hosts", async () => {
  const { env } = makeTempHome();
  const config = path.join(repoWith(WITH_TOOLS), "kit.config.json");
  const one = await kit(["host-versions", "--config", config, "--tool", "playwright-core"], { env });
  assert.equal(one.code, 0, one.stderr);
  assert.equal(one.stdout, "playwright-core@1.66.0\n");
  const json = await kit(["host-versions", "--config", config, "--tool", "@scope/chrome-for-testing", "--json"], { env });
  assert.equal(json.code, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout), { name: "@scope/chrome-for-testing", version: "131.0.6778.85", why: "The browser build the smoke test opens.", spec: "@scope/chrome-for-testing@131.0.6778.85" });
  const npm = await kit(["host-versions", "--config", config, "--npm"], { env });
  assert.equal(npm.stdout, "@anthropic-ai/claude-code@2.1.345 @openai/codex@0.169.0\n");
  const all = await kit(["host-versions", "--config", config], { env });
  assert.equal(all.code, 0, all.stderr);
  assert.match(all.stdout, /^Tool: playwright-core@1\.66\.0 \(Drives the runner's Chrome in the browser smoke test\.\)$/m);
  assert.deepEqual(JSON.parse((await kit(["host-versions", "--config", config, "--json"], { env })).stdout).tools, WITH_TOOLS.tools);
  const missing = await kit(["host-versions", "--config", config, "--tool", "agent-browser"], { env });
  assert.equal(missing.code, 1);
  assert.equal(missing.stdout, "", "nothing reaches npm install when the tool is not pinned");
  assert.match(missing.stderr, /agent-browser/);
  assert.match(missing.stderr, /playwright-core/, "the message names what is pinned");
  const none = await kit(["host-versions", "--config", path.join(repoWith(PINS), "kit.config.json"), "--tool", "playwright-core"], { env });
  assert.equal(none.code, 1);
  assert.equal(none.stdout, "");
  for (const argv of [["--npm", "--tool", "playwright-core"], ["--tool"], ["--tool", "Not A Name"], ["--tool", "x; rm -rf /"]]) {
    const usage = await kit(["host-versions", "--config", config, ...argv], { env });
    assert.equal(usage.code, 2, `${JSON.stringify(argv)} is a usage mistake`);
    assert.equal(usage.stdout, "");
  }
});
