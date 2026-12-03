import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { jobBlocks, jobNames } from "./helpers/workflow.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const workflow = fs.readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");

const jobs = jobBlocks(workflow);

test("the host jobs have stable names on both operating systems, so the required list does not move", () => {
  assert.deepEqual(jobNames(jobs.hosts), ["Hosts (macos-latest)", "Hosts (ubuntu-latest)"]);
  assert.deepEqual(jobNames(jobs.quality), ["Quality (macos-latest)", "Quality (ubuntu-latest)"]);
  assert.deepEqual(jobNames(jobs["node-24"]), ["Node.js 24"]);
  assert.match(jobs.hosts, /fail-fast: false/);
});

test("the bundle is built once, uploaded with its manifest, and the host jobs install from that artifact", () => {
  assert.equal((workflow.match(/developer-update\/build\.mjs --artifact/g) || []).length, 1, "one build");
  assert.match(jobs.bundle, /developer-update\/build\.mjs --artifact dist\/bundle/);
  assert.match(jobs.bundle, /actions\/upload-artifact@[a-f0-9]{40} # v\d+\.\d+\.\d+/);
  assert.match(jobs.bundle, /name: super-outer-bundle/);
  assert.match(jobs.bundle, /bundle-manifest\.json/);
  assert.match(jobs.bundle, /GITHUB_STEP_SUMMARY/, "the sha256 is recorded in the job summary");
  for (const id of ["hosts", "hosts-keyed", "hosts-drift"]) {
    assert.match(jobs[id], /needs:.*bundle/, `${id} waits for the one bundle`);
    assert.match(jobs[id], /actions\/download-artifact@[a-f0-9]{40} # v\d+\.\d+\.\d+/, id);
    // Review round 1: by the id the Bundle job uploaded, because a re-run can leave several artifacts with one name.
    assert.match(jobs[id], /artifact-ids: \$\{\{ needs\.bundle\.outputs\.artifact-id \}\}/, id);
    assert.doesNotMatch(jobs[id], /name: super-outer-bundle/, id);
    assert.match(jobs[id], /scripts\/ci-hosts\.mjs --bundle dist\/bundle/, id);
    assert.doesNotMatch(jobs[id], /build\.mjs|npm run build|npm run verify/, `${id} never rebuilds`);
  }
});

test("the required host job uses the pinned host CLIs and no secret", () => {
  assert.match(jobs.hosts, /ci\/host-versions\.json/);
  assert.match(jobs.hosts, /--pinned/);
  assert.doesNotMatch(jobs.hosts, /secrets\./);
  assert.doesNotMatch(jobs.hosts, /--keyed/);
  assert.doesNotMatch(workflow, /claude-code@\d|codex@\d/, "versions live only in ci/host-versions.json");
  const pins = JSON.parse(fs.readFileSync(path.join(root, "ci/host-versions.json"), "utf8")).hosts;
  assert.equal(pins.claude.version, "2.1.332");
  assert.equal(pins.codex.version, "0.169.0");
});

test("the keyed job runs only with secrets, only in a trusted context, and is skipped otherwise", () => {
  const gate = jobs["keyed-gate"];
  assert.match(gate, /if: .*github\.event_name == 'push'/);
  assert.doesNotMatch(gate, /pull_request/, "never on pull requests, which may come from forks");
  assert.match(gate, /github\.repository == 'Shivak11\/super-outer'/);
  // Review round 1: never on an arbitrary branch, whose code would be handed the keys.
  assert.match(gate, /github\.ref == format\('refs\/heads\/\{0\}', github\.event\.repository\.default_branch\)/);
  assert.match(gate, /startsWith\(github\.ref, 'refs\/tags\/'\)/);
  assert.doesNotMatch(gate, /refs\/heads\/\*|github\.ref_name/);
  assert.doesNotMatch(gate, /actions\/checkout/, "the gate runs no repository code");
  assert.match(gate, /present=false/);
  assert.match(gate, /SKIPPED/);
  const keyed = jobs["hosts-keyed"];
  assert.match(keyed, /needs: \[bundle, keyed-gate\]/);
  assert.match(keyed, /if: needs\.keyed-gate\.outputs\.present == 'true'/);
  assert.match(keyed, /--keyed/);
  // Secrets appear in the gate and the keyed job and nowhere else.
  for (const [id, block] of Object.entries(jobs)) {
    if (!["keyed-gate", "hosts-keyed"].includes(id)) assert.doesNotMatch(block, /secrets\./, id);
  }
});

test("a weekly run proves the latest host releases and reports drift without being required", () => {
  assert.match(workflow, /\n {2}schedule:\n {4}- cron: "\d+ \d+ \* \* \d"/);
  const drift = jobs["hosts-drift"];
  assert.match(drift, /if: github\.event_name == 'schedule' \|\| github\.event_name == 'workflow_dispatch'/);
  assert.match(drift, /continue-on-error: true/);
  assert.match(drift, /@latest/);
  assert.doesNotMatch(drift, /--pinned/);
});

test("every job keeps the workflow's safety style", () => {
  assert.match(workflow, /\npermissions:\n {2}contents: read\n/);
  assert.doesNotMatch(workflow, /uses:\s+[^\s]+@v\d+/, "actions are pinned by commit, never by a moving tag");
  for (const use of workflow.match(/uses: .+/g) || []) assert.match(use, /@[a-f0-9]{40} # v\d+\.\d+\.\d+$/, use);
  const checkouts = (workflow.match(/actions\/checkout@/g) || []).length;
  assert.equal((workflow.match(/persist-credentials: false/g) || []).length, checkouts);
  assert.equal((workflow.match(/ref: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}/g) || []).length, checkouts, "every checkout takes the exact candidate");
  assert.doesNotMatch(workflow, /pull_request_target/);
});
