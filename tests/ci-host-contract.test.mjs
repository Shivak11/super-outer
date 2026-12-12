// The host hook contract: every host and event answers recorded real payloads, and CI's replay runs the installed registration.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { contractCases, judgeReplay, registeredHooks, replayContract } from "../ci/hook-contract.mjs";
import { CODEX_REVIEW_LINE, DOCTOR_EXIT, runDoctor } from "../src/doctor.mjs";
import { REQUIRED_CODEX_HOOK_EVENTS } from "../scripts/check-codex-hooks.mjs";
import { EXPECTED_START, modifiedInventoryFixture, startingStateProblem } from "../scripts/ci-hosts.mjs";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { claudePaths, codexInventory, codexPaths, fakeHostHome } from "./helpers/fake-host-home.mjs";
import { SCRATCH_COMMIT, scratchBundle } from "./helpers/scratch-bundle.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

{
// A doctor check with an explicit home reports a CLAUDE_CONFIG_DIR or CODEX_HOME that points elsewhere as a fault.
// These tests name throwaway homes, so the two variables are cleared here; a shell that sets them must not change the result.
delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.CODEX_HOME;

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const realTemp = (name) => fs.realpathSync(tempDir(`so-${name}-`));
const pascal = (event) => event[0].toUpperCase() + event.slice(1);

test("the contract defines an expected answer for every event each host runs", () => {
  const shipped = Object.keys(JSON.parse(fs.readFileSync(path.join(root, "hooks", "hooks.json"), "utf8")).hooks).sort();
  const eventsOf = (host) => [...new Set(contractCases(host).map((entry) => entry.event))].sort();
  assert.deepEqual(eventsOf("claude"), shipped, "Claude Code runs every event in hooks/hooks.json, PostToolBatch included");
  assert.ok(eventsOf("claude").includes("PostToolBatch"));
  assert.deepEqual(eventsOf("codex"), REQUIRED_CODEX_HOOK_EVENTS.map(pascal).sort(), "Codex runs five events and no PostToolBatch");
  assert.deepEqual(eventsOf("cursor"), [], "Cursor is no longer a host (7.0)");
  for (const host of ["claude", "codex"]) {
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
  const results = replayContract({
    hosts: {
      claude: { hookFile: path.join(root, "hooks", "super-outer-hook.mjs"), manifest: path.join(root, "hooks", "hooks.json") },
      codex: { hookFile: path.join(root, "hooks", "super-outer-hook.mjs"), manifest: path.join(root, "hooks", "hooks.json") },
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
}

/**
 * The host proof after review round 1, finding 6.
 *
 * A green host job has to mean every installed event runs correctly. Three
 * things let a broken install through:
 *   - the replay ran the hook with the event its own fixture named, so a
 *     registration wired to the wrong event was never exercised;
 *   - the job did not require a healthy doctor result before it broke the
 *     install on purpose, so a starting failure looked like a passing control;
 *   - the judge accepted an answer that stops the host (`continue: false`, a
 *     deny, a block) for a typo, a silent event and an ordinary read.
 */
{
// A doctor check with an explicit home reports a CLAUDE_CONFIG_DIR or CODEX_HOME that points elsewhere as a fault.
// These tests name throwaway homes, so the two variables are cleared here; a shell that sets them must not change the result.
delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.CODEX_HOME;

const realTemp = (name) => fs.realpathSync(tempDir(`so-${name}-`));
const findExecutable = (name) => (name === "node" ? process.execPath : null);
const envWithNode = () => isolatedEnv({ PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` });

const editManifest = (file, change) => {
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  change(manifest);
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
};
const claudeTarget = (home) => {
  const root = claudePaths(home).loaded;
  return { hookFile: path.join(root, "hooks", "super-outer-hook.mjs"), manifest: path.join(root, "hooks", "hooks.json"), home };
};
const wireBatchToAnotherEvent = (home) => {
  for (const root of [claudePaths(home).loaded, claudePaths(home).cache]) {
    editManifest(path.join(root, "hooks", "hooks.json"), (manifest) => {
      const hook = manifest.hooks.PostToolBatch[0].hooks[0];
      hook.command = hook.command.replace(/ PostToolBatch$/, " PostToolUse");
    });
  }
};

test("the replay runs the command the installed registration names, with the argument it names", () => {
  const setup = fakeHostHome({ hosts: ["claude"] });
  const results = replayContract({ hosts: { claude: claudeTarget(setup.home) }, env: envWithNode(), scratch: realTemp("replay-registered") });
  assert.deepEqual(results.filter((result) => !result.pass).map((result) => `${result.event}: ${result.why}`), []);
  assert.equal(results.length, contractCases("claude").length);
  for (const result of results) {
    assert.equal(result.registered_argument, result.event, result.event);
    assert.equal(result.hook_file, claudeTarget(setup.home).hookFile);
    assert.match(result.registered_command, /super-outer-hook\.mjs/);
  }
});

test("an installed copy whose PostToolBatch registration names another event fails the replay", () => {
  const setup = fakeHostHome({ hosts: ["claude"] });
  wireBatchToAnotherEvent(setup.home);
  const results = replayContract({ hosts: { claude: claudeTarget(setup.home) }, env: envWithNode(), scratch: realTemp("replay-wrong-event") });
  const batch = results.find((result) => result.event === "PostToolBatch");
  assert.equal(batch.pass, false, "the fixture's own event argument must not stand in for the registered one");
  assert.match(batch.why, /registered for PostToolBatch.*"PostToolUse"/);
  assert.equal(batch.registered_argument, "PostToolUse");
  // Every other event still answers as defined, so the failure names the one wrong registration.
  assert.deepEqual(results.filter((result) => !result.pass).map((result) => result.event), ["PostToolBatch"]);
});

test("the same wrong registration fails doctor, and the host job refuses to start from that result", async () => {
  const setup = fakeHostHome({ hosts: ["claude"] });
  wireBatchToAnotherEvent(setup.home);
  const report = await runDoctor({ home: setup.home, project: setup.project, env: isolatedEnv(), findExecutable });
  assert.equal(report.exit_code, DOCTOR_EXIT.failed);
  const claude = report.hosts.find((host) => host.host === "claude");
  assert.ok(claude.findings.some((finding) => finding.code === "wrong-event-argument" && /PostToolBatch/.test(finding.message)));
  const problem = startingStateProblem({ host: "claude", exitCode: report.exit_code, report });
  assert.match(problem, /Claude Code.*exit 1/);
  assert.match(problem, /PostToolBatch/, "the job says what doctor found, not only that it failed");
});

test("the host job requires Claude Code to start at exit 0 and Codex at pending review, and nothing else", async () => {
  assert.equal(EXPECTED_START.claude.exit_code, DOCTOR_EXIT.ok);
  assert.equal(EXPECTED_START.codex.exit_code, DOCTOR_EXIT.pendingReview);
  assert.equal(startingStateProblem({ host: "claude", exitCode: DOCTOR_EXIT.ok }), null);
  assert.equal(startingStateProblem({ host: "codex", exitCode: DOCTOR_EXIT.pendingReview }), null);
  // A fresh Codex profile that reports "no fault" has trust it was never given; a failure is a failure.
  assert.match(startingStateProblem({ host: "codex", exitCode: DOCTOR_EXIT.ok }), /Codex.*exit 0.*exit 3/);
  assert.match(startingStateProblem({ host: "codex", exitCode: DOCTOR_EXIT.failed }), /Codex.*exit 1/);
  assert.match(startingStateProblem({ host: "claude", exitCode: DOCTOR_EXIT.pendingReview }), /Claude Code.*exit 3.*exit 0/);
  assert.match(startingStateProblem({ host: "claude", exitCode: null }), /did not finish/);
  // A real healthy start, from the stand-in homes: each host gives exactly its expected result.
  const setup = fakeHostHome();
  const claude = await runDoctor({ home: setup.home, project: setup.project, env: isolatedEnv(), findExecutable, hosts: ["claude"] });
  assert.equal(startingStateProblem({ host: "claude", exitCode: claude.exit_code, report: claude }), null);
  const codex = await runDoctor({
    home: setup.home, project: setup.project, env: isolatedEnv(), findExecutable, hosts: ["codex"],
    probes: { codexInventory: async () => codexInventory(setup.home, { trust: "untrusted" }) },
  });
  assert.equal(startingStateProblem({ host: "codex", exitCode: codex.exit_code, report: codex }), null);
});

test("the host job checks the starting result before the controls and again after them", () => {
  const script = fs.readFileSync(new URL("../scripts/ci-hosts.mjs", import.meta.url), "utf8");
  const controls = script.slice(script.indexOf("Broken-on-purpose controls (each is injected"));
  assert.match(controls, /startingStateProblem\(\{ host, exitCode: before\.exit_code/);
  assert.match(controls, /startingStateProblem\(\{ host, exitCode: after\.exit_code/);
  assert.doesNotMatch(controls, /after\.exit_code !== before\.exit_code/, "matching a broken start is not a pass");
  // A host that did not start healthy is not put through the controls at all.
  assert.ok(controls.indexOf("startingStateProblem({ host, exitCode: before.exit_code") < controls.indexOf("for (const control of CONTROLS)"));
});

test("Codex is replayed from the commands Codex itself lists, not from the plugin's file", () => {
  const setup = fakeHostHome({ hosts: ["codex"] });
  const root = codexPaths(setup.home).root;
  const target = { hookFile: path.join(root, "hooks", "super-outer-hook.mjs"), manifest: path.join(root, "hooks", "hooks.json"), home: setup.home };
  const listed = codexInventory(setup.home).hooks;
  const good = replayContract({ hosts: { codex: { ...target, registrations: listed } }, env: envWithNode(), scratch: realTemp("replay-codex") });
  assert.deepEqual(good.filter((result) => !result.pass).map((result) => `${result.event}: ${result.why}`), []);
  // Codex lists Stop wired to SessionStart while the plugin's own file is right: the host's answer decides.
  const wrong = listed.map((hook) => hook.eventName === "stop" ? { ...hook, command: hook.command.replace(/ Stop$/, " SessionStart") } : hook);
  const bad = replayContract({ hosts: { codex: { ...target, registrations: wrong } }, env: envWithNode(), scratch: realTemp("replay-codex-wrong") });
  assert.deepEqual(bad.filter((result) => !result.pass).map((result) => result.event), ["Stop"]);
  assert.match(bad.find((result) => result.event === "Stop").why, /registered for Stop.*"SessionStart"/);
  // An event Codex does not list at all is a failure, never a silent pass.
  const missing = replayContract({ hosts: { codex: { ...target, registrations: listed.filter((hook) => hook.eventName !== "postToolUse") } }, env: envWithNode(), scratch: realTemp("replay-codex-missing") });
  assert.match(missing.find((result) => result.event === "PostToolUse").why, /registers no hook for PostToolUse/);
});

test("a registration that runs a file other than the installed hook, or names a runtime that is not there, fails the replay", () => {
  const setup = fakeHostHome({ hosts: ["claude"] });
  const target = claudeTarget(setup.home);
  const elsewhere = path.join(setup.home, "old-copy", "super-outer-hook.mjs");
  fs.mkdirSync(path.dirname(elsewhere), { recursive: true });
  fs.writeFileSync(elsewhere, "process.stdout.write('');\n");
  editManifest(target.manifest, (manifest) => {
    manifest.hooks.PostToolUse[0].hooks[0].command = `node "${elsewhere}" PostToolUse`;
    manifest.hooks.SessionStart[0].hooks[0].command = manifest.hooks.SessionStart[0].hooks[0].command.replace(/^node /, "/nonexistent/super-outer/node ");
  });
  const results = replayContract({ hosts: { claude: target }, env: envWithNode(), scratch: realTemp("replay-elsewhere") });
  assert.match(results.find((result) => result.event === "PostToolUse").why, /not the installed hook/);
  assert.match(results.find((result) => result.event === "SessionStart").why, /\/nonexistent\/super-outer\/node/);
  assert.equal(registeredHooks({ host: "claude", manifest: target.manifest }).filter((hook) => hook.event === "PostToolUse")[0].script, elsewhere);
});

const ok = { exit_code: 0, timed_out: false, valid_json: true, elapsed_ms: 40, deadline_ms: 10_000, stdout: "", output: null };
const answered = (output) => ({ ...ok, stdout: JSON.stringify(output), output });
const blocking = [
  ["continue: false", { continue: false }],
  ["continue: false with a reason", { continue: false, stopReason: "stopped by a hook" }],
  ["a block decision", { decision: "block", reason: "no" }],
  ["a deny decision", { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny" } }],
];
const quietCases = ["claude", "codex"].flatMap((host) => contractCases(host).filter((entry) => ["quiet", "silent", "allow"].includes(entry.expect)));

test("every quiet control, every healthy-when-silent event and every ordinary allowed tool call is covered by the blocking check", () => {
  assert.deepEqual(quietCases.map((entry) => `${entry.host} ${entry.event} ${entry.expect}`).sort(), [
    "claude PostToolBatch silent", "claude PostToolUse silent", "claude PostToolUseFailure silent", "claude PreToolUse allow", "claude SessionStart silent", "claude UserPromptSubmit quiet",
    "codex PostToolUse silent", "codex PreToolUse allow", "codex SessionStart silent", "codex UserPromptSubmit quiet",
  ]);
});

for (const [label, output] of blocking) {
  test(`the judge rejects ${label} for every quiet control, silent event and ordinary allowed tool call`, () => {
    for (const entry of quietCases) {
      const verdict = judgeReplay(entry, answered(output));
      assert.equal(verdict.pass, false, `${entry.host} ${entry.event} (${entry.expect}) accepted ${label}`);
      assert.match(verdict.why, /block|stop|refus|den/i, `${entry.host} ${entry.event}`);
    }
  });
}

test("the judge still accepts the healthy answers, and rejects a blocked material prompt and an ordinary read that is made to ask", () => {
  for (const entry of quietCases) {
    assert.equal(judgeReplay(entry, ok).pass, true, `${entry.host} ${entry.event} printing nothing`);
    assert.equal(judgeReplay(entry, answered({ continue: true })).pass, true, `${entry.host} ${entry.event} continue: true`);
  }
  const route = { continue: false, hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "Super-outer routed this request as FOCUSED." } };
  assert.match(judgeReplay({ host: "claude", event: "UserPromptSubmit", expect: "route" }, answered(route)).why, /block|stop/i);
  const ask = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask" } };
  assert.match(judgeReplay({ host: "claude", event: "PreToolUse", expect: "allow" }, answered(ask)).why, /ask/i);
});

/**
 * What failed on GitHub and passed on a laptop. The workflow sets
 * SUPER_OUTER_CI_HEAD for every job, and the host proof accepts only a bundle
 * built from that commit. A test that hands the script a stand-in bundle while
 * inheriting the variable is stopped by that check before the script looks for
 * a host. These run the script the way a GitHub job with no host CLI does.
 */
const noHostRun = async (extraEnv) => {
  const { artifact } = await scratchBundle();
  const bin = realTemp("only-node");
  fs.symlinkSync(process.execPath, path.join(bin, "node"));
  const proof = path.join(realTemp("bundle-proof"), "host-bundle-proof.json");
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("../scripts/ci-hosts.mjs", import.meta.url)), "--bundle", artifact.directory, "--hosts", "claude,codex", "--bundle-proof", proof], {
    encoding: "utf8",
    env: isolatedEnv({ PATH: `${bin}:/usr/bin:/bin`, HOME: realTemp("no-host-home"), SUPER_OUTER_CLAUDE_BIN: "", SUPER_OUTER_CODEX_BIN: "", ...extraEnv }),
  });
  return { result, proof, artifact };
};

test("on a machine with no host CLI and the CI commit variable set to the bundle's commit, the script reaches UNPROVED and records the artifact it was given", async () => {
  const digest = "ab".repeat(32);
  const { result, proof, artifact } = await noHostRun({
    SUPER_OUTER_CI_HEAD: SCRATCH_COMMIT, SUPER_OUTER_BUNDLE_ARTIFACT_ID: "5001", SUPER_OUTER_BUNDLE_ARTIFACT_DIGEST: `sha256:${digest}`,
    SUPER_OUTER_CI_JOB: "Hosts (ubuntu-latest)", GITHUB_RUN_ID: "9001", GITHUB_RUN_ATTEMPT: "2", GITHUB_REPOSITORY: "Shivak11/super-outer",
  });
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stdout, /Result: UNPROVED/);
  assert.match(result.stdout, new RegExp(`Bundle consumed: artifact id 5001, artifact sha256 ${digest}`));
  const written = JSON.parse(fs.readFileSync(proof, "utf8"));
  assert.equal(written.kind, "super-outer-host-bundle-proof");
  assert.deepEqual(written.artifact, { id: 5001, sha256: digest });
  assert.equal(written.job, "Hosts (ubuntu-latest)");
  assert.equal(written.run_id, 9001);
  assert.equal(written.run_attempt, 2);
  assert.equal(written.commit, SCRATCH_COMMIT);
  assert.equal(written.bundle.sha256, artifact.manifest.bundle.sha256);
  assert.equal(written.bundle.payload_digest, artifact.manifest.payload_digest);
  assert.equal(written.outcome, "UNPROVED", "a proof file never says more than the run proved");
});

test("with the CI commit variable naming another commit, the script refuses the bundle in plain words instead of proving it", async () => {
  const { result } = await noHostRun({ SUPER_OUTER_CI_HEAD: "d".repeat(40) });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /The bundle was built from commit 5c0ffee5c0ffee5c0ffee5c0ffee5c0ffee5c0ff, not the commit that was checked \(d{40}\)/);
  assert.doesNotMatch(result.stdout, /Result: (PASS|UNPROVED)/);
});

test("a job asked for the bundle proof without being told which artifact it downloaded fails", async () => {
  const { result, proof } = await noHostRun({ SUPER_OUTER_CI_HEAD: SCRATCH_COMMIT });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /not told the artifact's id and sha256/);
  assert.equal(JSON.parse(fs.readFileSync(proof, "utf8")).outcome, "FAIL");
});
}
