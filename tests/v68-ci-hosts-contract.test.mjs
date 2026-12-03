import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { contractCases, judgeReplay, replayContract } from "../ci/hook-contract.mjs";
import { CODEX_REVIEW_LINE, DOCTOR_EXIT, runDoctor } from "../src/doctor.mjs";
import { REQUIRED_CODEX_HOOK_EVENTS } from "../scripts/check-codex-hooks.mjs";
import { modifiedInventoryFixture } from "../scripts/ci-hosts.mjs";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { codexPaths, fakeHostHome } from "./helpers/fake-host-home.mjs";
import { SCRATCH_COMMIT, scratchBundle } from "./helpers/scratch-bundle.mjs";

// A doctor check with an explicit home reports a CLAUDE_CONFIG_DIR or CODEX_HOME that points elsewhere as a fault.
// These tests name throwaway homes, so the two variables are cleared here; a shell that sets them must not change the result.
delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.CODEX_HOME;

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const realTemp = (name) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `so-${name}-`)));
const pascal = (event) => event[0].toUpperCase() + event.slice(1);

test("the contract defines an expected answer for every event each host runs", () => {
  const shipped = Object.keys(JSON.parse(fs.readFileSync(path.join(root, "hooks", "hooks.json"), "utf8")).hooks).sort();
  const eventsOf = (host) => [...new Set(contractCases(host).map((entry) => entry.event))].sort();
  assert.deepEqual(eventsOf("claude"), shipped, "Claude Code runs every event in hooks/hooks.json, PostToolBatch included");
  assert.ok(eventsOf("claude").includes("PostToolBatch"));
  assert.deepEqual(eventsOf("codex"), REQUIRED_CODEX_HOOK_EVENTS.map(pascal).sort(), "Codex runs five events and no PostToolBatch");
  assert.deepEqual(eventsOf("cursor"), Object.keys(JSON.parse(fs.readFileSync(path.join(root, "adapters", "cursor", "hooks.json"), "utf8")).hooks).sort());
  for (const host of ["claude", "codex", "cursor"]) {
    const prompt = contractCases(host).filter((entry) => entry.expect === "route" || entry.expect === "quiet");
    assert.deepEqual(prompt.map((entry) => entry.expect).sort(), ["quiet", "route"], `${host} has a material case and a typo case`);
  }
  // Events that are healthy when they print nothing are named as such.
  const silent = contractCases("claude").filter((entry) => entry.expect === "silent").map((entry) => entry.event).sort();
  assert.deepEqual(silent, ["PostToolBatch", "PostToolUse", "PostToolUseFailure", "SessionStart"]);
});

test("the recorded prompt and session payloads are the ones the hosts really sent", () => {
  for (const host of ["claude", "codex"]) {
    for (const event of ["SessionStart", "UserPromptSubmit"]) {
      const entry = contractCases(host).find((candidate) => candidate.event === event);
      assert.equal(entry.source, "recorded", `${host} ${event}`);
      assert.equal(entry.payload.hook_event_name, event);
      assert.ok("transcript_path" in entry.payload);
    }
  }
  assert.equal(contractCases("codex").find((entry) => entry.event === "UserPromptSubmit").payload.model, "gpt-6.1-sol");
});

test("every host and event answers its recorded payload as the contract says, from the repository's hook", () => {
  const scratch = realTemp("contract");
  const cursorHome = path.join(scratch, "home");
  fs.mkdirSync(path.join(cursorHome, ".super-outer"), { recursive: true });
  // The replay runs each command as it is registered (review round 1), and Cursor's hook list names
  // ./hooks/super-outer-bridge.mjs, so the bridge is laid out the way the Cursor installer lays it out.
  const cursorDir = path.join(cursorHome, ".cursor");
  fs.mkdirSync(path.join(cursorDir, "hooks"), { recursive: true });
  fs.copyFileSync(path.join(root, "adapters", "cursor", "bridge.mjs"), path.join(cursorDir, "hooks", "super-outer-bridge.mjs"));
  fs.copyFileSync(path.join(root, "adapters", "cursor", "hooks.json"), path.join(cursorDir, "hooks.json"));
  const results = replayContract({
    hosts: {
      claude: { hookFile: path.join(root, "hooks", "super-outer-hook.mjs"), manifest: path.join(root, "hooks", "hooks.json") },
      codex: { hookFile: path.join(root, "hooks", "super-outer-hook.mjs"), manifest: path.join(root, "hooks", "hooks.json") },
      cursor: { hookFile: path.join(cursorDir, "hooks", "super-outer-bridge.mjs"), manifest: path.join(cursorDir, "hooks.json"), runtimeRoot: root, home: cursorHome },
    },
    env: isolatedEnv(),
    scratch,
  });
  const failed = results.filter((result) => !result.pass);
  assert.deepEqual(failed.map((result) => `${result.host} ${result.event} ${result.case}: ${result.why}`), []);
  assert.equal(results.filter((result) => result.host === "claude").length, 8);
  assert.equal(results.filter((result) => result.host === "codex").length, 6);
  const material = results.find((result) => result.host === "codex" && result.expect === "route");
  assert.equal(material.receipt_returned, true, "a material request returns the route line and the one-time receipt");
});

test("the judge fails answers that would leave a host without Super-outer", () => {
  const ok = { exit_code: 0, timed_out: false, valid_json: true, elapsed_ms: 40, deadline_ms: 10_000, stdout: "", output: null };
  const route = { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "Super-outer routed this request as FOCUSED. Host diagnostic receipt: abc" } };
  const verdict = (expect, result, extra = {}) => judgeReplay({ host: "claude", event: "UserPromptSubmit", expect, ...extra }, result);
  assert.equal(verdict("route", { ...ok, stdout: JSON.stringify(route), output: route }, { receipt: "abc" }).pass, true);
  assert.match(verdict("route", { ...ok, stdout: "{}", output: {} }).why, /no route line/);
  assert.match(verdict("route", { ...ok, stdout: JSON.stringify(route), output: route }, { receipt: "zzz" }).why, /receipt/);
  assert.match(verdict("quiet", { ...ok, stdout: JSON.stringify(route), output: route }).why, /routed/);
  assert.equal(verdict("quiet", { ...ok, stdout: "{}", output: {} }).pass, true);
  assert.equal(verdict("silent", ok).pass, true, "printing nothing is healthy for a silent event");
  assert.match(verdict("silent", { ...ok, stdout: "hello", valid_json: false }).why, /not JSON/);
  assert.match(verdict("silent", { ...ok, exit_code: 1 }).why, /exit 1/);
  assert.match(verdict("silent", { ...ok, timed_out: true, elapsed_ms: 11_000 }).why, /time limit/);
  const deny = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny" } };
  assert.match(verdict("allow", { ...ok, stdout: JSON.stringify(deny), output: deny }).why, /refused/);
  assert.match(verdict("no-block", { ...ok, stdout: '{"decision":"block"}', output: { decision: "block" } }).why, /blocked/);
});

test("host versions are pinned in one file", () => {
  const pins = JSON.parse(fs.readFileSync(path.join(root, "ci", "host-versions.json"), "utf8")).hosts;
  assert.equal(pins.claude.package, "@anthropic-ai/claude-code");
  assert.equal(pins.codex.package, "@openai/codex");
  for (const host of Object.values(pins)) assert.match(host.version, /^\d+\.\d+\.\d+$/);
});

test("the recorded \"modified after upgrade\" inventory gives the pending-review outcome, as fixture evidence", async () => {
  const setup = fakeHostHome({ hosts: ["codex"] });
  const fixture = modifiedInventoryFixture(codexPaths(setup.home).root);
  assert.match(fixture.about, /Fixture evidence/);
  assert.equal(fixture.hooks.length, 5);
  assert.ok(fixture.hooks.every((hook) => hook.trustStatus === "modified"));
  const report = await runDoctor({
    home: setup.home,
    project: setup.project,
    env: isolatedEnv(),
    findExecutable: (name) => (name === "node" ? process.execPath : null),
    probes: { codexInventory: async () => ({ ran: true, hooks: fixture.hooks }) },
  });
  assert.equal(report.exit_code, DOCTOR_EXIT.pendingReview);
  assert.equal(report.hosts.find((host) => host.host === "codex").next_step, CODEX_REVIEW_LINE);
  assert.deepEqual(report.hosts.find((host) => host.host === "codex").review.modified.length, 5);
});

test("with no host CLI installed the script says so and marks every host unproved, never passed", async () => {
  const { artifact } = await scratchBundle();
  // Only node, git and the system tools are findable: no claude, no codex.
  const bin = realTemp("only-node");
  fs.symlinkSync(process.execPath, path.join(bin, "node"));
  // CI sets SUPER_OUTER_CI_HEAD for every job, and the script accepts only a bundle built from that commit.
  // This test's bundle claims a stand-in commit, so the variable is set to match instead of inherited:
  // inherited, the script stopped on GitHub with a commit mismatch before it ever looked for a host.
  const result = spawnSync(process.execPath, [path.join(root, "scripts", "ci-hosts.mjs"), "--bundle", artifact.directory, "--hosts", "claude,codex"], {
    encoding: "utf8",
    env: isolatedEnv({ PATH: `${bin}:/usr/bin:/bin`, SUPER_OUTER_CLAUDE_BIN: "", SUPER_OUTER_CODEX_BIN: "", SUPER_OUTER_CI_HEAD: SCRATCH_COMMIT }),
  });
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stdout, /Claude Code is not installed on this machine/);
  assert.match(result.stdout, /Codex is not installed on this machine/);
  assert.match(result.stdout, /UNPROVED/);
  assert.doesNotMatch(result.stdout, /Result: PASS/);
});
