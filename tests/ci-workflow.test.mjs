// The CI workflow's shape: job names, the one bundle, pinned host CLIs, the keyed lane and its gate.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { npmSpecs, readHostVersions } from "../harness-kit/lib/host-versions.mjs";
import { jobBlocks, jobNames } from "./helpers/workflow.mjs";

{
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const workflow = fs.readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");

const jobs = jobBlocks(workflow);

test("the host jobs have stable names on both operating systems, so the required list does not move", () => {
  assert.deepEqual(jobNames(jobs.hosts), ["Hosts (macos-latest)", "Hosts (ubuntu-latest)"]);
  assert.deepEqual(jobNames(jobs.required), ["Required (1/3)", "Required (2/3)", "Required (3/3)"]);
  assert.deepEqual(jobNames(jobs.release), [
    "Release (macos-latest, 1/3)", "Release (macos-latest, 2/3)", "Release (macos-latest, 3/3)",
    "Release (ubuntu-latest, 1/3)", "Release (ubuntu-latest, 2/3)", "Release (ubuntu-latest, 3/3)",
  ]);
  assert.deepEqual(jobNames(jobs["nightly-node"]), ["Nightly (Node.js 24)"]);
  for (const id of ["hosts", "required", "release"]) assert.match(jobs[id], /fail-fast: false/, id);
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
  // The pins are the releases the host proof last passed on (Claude Code 2.1.345 and Codex 0.169.0, 11 Dec 2026), and the
  // file validates against the kit's schema, which the kit's CI template reads through `kit host-versions`.
  const pins = JSON.parse(fs.readFileSync(path.join(root, "ci/host-versions.json"), "utf8")).hosts;
  assert.equal(pins.claude.version, "2.1.345");
  assert.equal(pins.codex.version, "0.169.0");
  assert.deepEqual(npmSpecs(readHostVersions({ root })), ["@anthropic-ai/claude-code@2.1.345", "@openai/codex@0.169.0"]);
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

test("a nightly run proves the latest host releases and reports drift without being required", () => {
  assert.match(workflow, /\n {2}schedule:\n {4}- cron: "\d+ \d+ \* \* \*"/);
  const drift = jobs["hosts-drift"];
  assert.match(drift, /if: github\.event_name == 'schedule' \|\| \(github\.event_name == 'workflow_dispatch' && inputs\.lane == 'nightly'\)/);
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
}

/**
 * The CI workflow after review round 1.
 *
 * Finding 7: the Bundle job publishes the uploaded artifact's id and digest,
 * and every job that tests the bundle downloads that exact artifact and
 * records what it consumed, so the installer can require the same one.
 * Finding 20: the keyed job runs only on the default branch and on tags, so
 * code on an arbitrary branch is never handed model credentials.
 */
{
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const workflow = fs.readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");
const jobs = jobBlocks(workflow);

/** The steps of a job, each as its own text, in order. */
const steps = (block) => block.slice(block.indexOf("    steps:\n")).split(/\n(?= {6}- name: )/).slice(1);
const step = (block, name) => steps(block).find((text) => text.startsWith(`      - name: ${name}`));

test("the Bundle job publishes the uploaded artifact's id and digest as job outputs", () => {
  const bundle = jobs.bundle;
  assert.match(bundle, /\n {4}outputs:\n {6}artifact-id: \$\{\{ steps\.upload\.outputs\.artifact-id \}\}\n {6}artifact-digest: \$\{\{ steps\.upload\.outputs\.artifact-digest \}\}\n/);
  const upload = steps(bundle).find((text) => /actions\/upload-artifact@/.test(text));
  assert.match(upload, /\n {8}id: upload\n/, "the outputs come from the upload step itself");
  assert.match(upload, /name: super-outer-bundle/);
  // An upload that reported no id or digest must fail the job, not pass an empty identity on.
  const record = steps(bundle).find((text) => /ARTIFACT_DIGEST/.test(text) && /GITHUB_STEP_SUMMARY/.test(text));
  assert.ok(record, "the id and digest are written to the job summary");
  assert.match(record, /ARTIFACT_ID: \$\{\{ steps\.upload\.outputs\.artifact-id \}\}/);
  assert.match(record, /exit 1/);
});

for (const id of ["hosts", "hosts-keyed", "hosts-drift"]) {
  test(`${id} downloads the bundle by the id the Bundle job uploaded, never by a name several artifacts can share`, () => {
    const download = steps(jobs[id]).find((text) => /actions\/download-artifact@/.test(text));
    assert.match(download, /artifact-ids: \$\{\{ needs\.bundle\.outputs\.artifact-id \}\}/);
    assert.doesNotMatch(download, /\n {10}name:/, "a download by name takes whichever artifact of that name is newest");
    assert.match(download, /path: dist\/bundle/);
    assert.doesNotMatch(download, /digest-mismatch: (ignore|info|warn)/, "a download whose bytes differ from the uploaded digest stops the job");
  });
}

test("each required Hosts job records the artifact id and digest it consumed, in its summary and in a proof file it uploads", () => {
  const hosts = jobs.hosts;
  const prove = step(hosts, "Prove the hooks run in real hosts");
  assert.match(prove, /SUPER_OUTER_BUNDLE_ARTIFACT_ID: \$\{\{ needs\.bundle\.outputs\.artifact-id \}\}/);
  assert.match(prove, /SUPER_OUTER_BUNDLE_ARTIFACT_DIGEST: \$\{\{ needs\.bundle\.outputs\.artifact-digest \}\}/);
  assert.match(prove, /SUPER_OUTER_CI_JOB: Hosts \(\$\{\{ matrix\.os \}\}\)/);
  assert.match(prove, /scripts\/ci-hosts\.mjs --bundle dist\/bundle --pinned .*--bundle-proof host-bundle-proof\.json/);
  const keep = steps(hosts).find((text) => /name: host-bundle-proof-\$\{\{ matrix\.os \}\}/.test(text));
  assert.ok(keep, "the proof file is uploaded under a name the installer can find per system");
  assert.match(keep, /actions\/upload-artifact@[a-f0-9]{40} # v\d+\.\d+\.\d+/);
  assert.match(keep, /path: host-bundle-proof\.json/);
  assert.match(keep, /if: always\(\)/);
  // The script itself writes the consumed identity into the job summary.
  const script = fs.readFileSync(path.join(root, "scripts", "ci-hosts.mjs"), "utf8");
  assert.match(script, /SUPER_OUTER_BUNDLE_ARTIFACT_ID/);
  assert.match(script, /GITHUB_STEP_SUMMARY/);
});

test("the keyed lane is open only on the default branch and on tags, in this repository, for a push, a manual run or the nightly run", () => {
  const condition = jobs["keyed-gate"].match(/^ {4}if: (.+)$/m)?.[1] ?? "";
  // Evaluate the expression the way GitHub would, for the events that matter.
  const allowed = ({ event, repository = "Shivak11/super-outer", ref, defaultBranch = "main" }) => {
    const github = { event_name: event, repository, ref, event: { repository: { default_branch: defaultBranch } } };
    const source = condition
      .replaceAll("format('refs/heads/{0}', github.event.repository.default_branch)", "('refs/heads/' + github.event.repository.default_branch)")
      .replace(/startsWith\(([^,]+), ('[^']*')\)/g, "String($1).startsWith($2)")
      .replaceAll("==", "===");
    assert.doesNotMatch(source, /[;{}]|=>|\bfunction\b|\bimport\b|\brequire\b/, "the condition is a plain comparison");
    return Function("github", `return (${source});`)(github);
  };
  assert.equal(allowed({ event: "push", ref: "refs/heads/main" }), true, "the default branch");
  assert.equal(allowed({ event: "push", ref: "refs/tags/v6.8.0" }), true, "a tag");
  assert.equal(allowed({ event: "workflow_dispatch", ref: "refs/heads/main" }), true, "a manual run on the default branch");
  assert.equal(allowed({ event: "push", ref: "refs/heads/fix/milestone-rectify" }), false, "an ordinary branch gets no credentials");
  assert.equal(allowed({ event: "push", ref: "refs/heads/someone/experiment" }), false);
  assert.equal(allowed({ event: "workflow_dispatch", ref: "refs/heads/someone/experiment" }), false, "a manual run on a branch gets none either");
  assert.equal(allowed({ event: "push", ref: "refs/heads/main-but-not-really" }), false, "a branch whose name merely starts like the default");
  assert.equal(allowed({ event: "pull_request", ref: "refs/pull/7/merge" }), false);
  // 7.0: the nightly run, on the default branch's own code, runs the keyed tests.
  assert.equal(allowed({ event: "schedule", ref: "refs/heads/main" }), true, "the nightly run on the default branch");
  assert.equal(allowed({ event: "push", ref: "refs/heads/main", repository: "someone/Super-outer" }), false, "a fork");
  assert.equal(allowed({ event: "push", ref: "refs/heads/trunk", defaultBranch: "trunk" }), true, "the default branch is read from the repository, not typed in");
});

test("credentials reach the keyed job only, and only behind that gate; ordinary branch verification stays keyless", () => {
  const keyed = jobs["hosts-keyed"];
  assert.match(keyed, /needs: \[bundle, keyed-gate\]/);
  assert.match(keyed, /if: needs\.keyed-gate\.outputs\.present == 'true'/);
  // The gate reports only whether keys exist; the key values appear in the keyed job alone.
  assert.doesNotMatch(jobs["keyed-gate"], /secrets\.[A-Z_]+ \}\}\s*$/m, "the gate never receives a key's value");
  for (const line of jobs["keyed-gate"].match(/.*secrets\..*/g) ?? []) assert.match(line, /secrets\.[A-Z_]+ != ''/, line);
  for (const [id, block] of Object.entries(jobs)) {
    if (!["keyed-gate", "hosts-keyed"].includes(id)) assert.doesNotMatch(block, /secrets\./, `${id} is keyless`);
  }
  for (const id of ["required", "release", "bundle", "hosts"]) {
    assert.doesNotMatch(jobs[id], /keyed-gate|secrets\./, `${id} does not wait for the keyed gate and holds no key`);
  }
});
}

/**
 * The lanes (7.0 CI overhaul). The Required lane runs on every push and is
 * where a branch learns quickly what it broke; the Release lane is the full
 * proof that install requires, and the Hosts jobs belong to it, so no run that
 * can be installed lacks the proof that the hooks run in real hosts.
 */
{
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const workflow = fs.readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");
const jobs = jobBlocks(workflow);
const condition = (id) => {
  const block = jobs[id];
  const folded = block.match(/^ {4}if: >-\n((?: {6}.+\n)+)/m);
  return folded ? folded[1].split("\n").map((line) => line.trim()).filter(Boolean).join(" ") : block.match(/^ {4}if: (.+)$/m)?.[1] ?? "true";
};
/** Evaluates a job's `if:` the way GitHub would, for one event. */
const runs = (id, { event, ref = "refs/heads/main", lane, defaultBranch = "main" }) => {
  const github = { event_name: event, ref, repository: "Shivak11/super-outer", event: { repository: { default_branch: defaultBranch } } };
  const source = condition(id)
    .replaceAll("format('refs/heads/{0}', github.event.repository.default_branch)", "('refs/heads/' + github.event.repository.default_branch)")
    .replace(/startsWith\(([^,]+), ('[^']*')\)/g, "String($1).startsWith($2)")
    .replaceAll("==", "===").replaceAll("!===", "!==");
  assert.doesNotMatch(source, /[;{}]|=>|\bfunction\b|\bimport\b|\brequire\b/, "the condition is a plain comparison");
  return Function("github", "inputs", `return (${source});`)(github, { lane });
};
const EVENTS = [
  ["a push to the default branch", { event: "push" }],
  ["a push to a tag", { event: "push", ref: "refs/tags/v7.0.0" }],
  ["a push to a branch", { event: "push", ref: "refs/heads/feat/thing" }],
  ["a pull request", { event: "pull_request", ref: "refs/pull/9/merge" }],
  ["a manual release run on a branch", { event: "workflow_dispatch", ref: "refs/heads/feat/thing", lane: "release" }],
  ["a manual nightly run", { event: "workflow_dispatch", lane: "nightly" }],
  ["the nightly schedule", { event: "schedule" }],
];

test("the Required lane runs on every push, pull request and manual run, never on the schedule", () => {
  const expected = [true, true, true, true, true, true, false];
  assert.deepEqual(EVENTS.map(([, at]) => runs("required", at)), expected);
});

test("the Release lane and the Hosts jobs run together: on the default branch, tags and a manual release run, and nowhere else", () => {
  const expected = [true, true, false, false, true, false, false];
  assert.deepEqual(EVENTS.map(([, at]) => runs("release", at)), expected, "release");
  assert.deepEqual(EVENTS.map(([, at]) => runs("hosts", at)), expected, "the Hosts jobs prove every run the release lane proves");
  // The bundle is built for every run that installs it into a host, nightly included.
  for (const [name, at] of EVENTS) if (runs("hosts", at) || runs("hosts-drift", at)) assert.equal(runs("bundle", at), true, name);
});

test("each lane's tests come from the kit's ci-plan, sharded three ways by the suite's own runner", async () => {
  const { CI_SHARDS, REQUIRED_JOBS } = await import("../scripts/install-from-github.mjs");
  const config = JSON.parse(fs.readFileSync(path.join(root, "kit.config.json"), "utf8"));
  assert.equal(CI_SHARDS, 3);
  for (const id of ["required", "release"]) assert.match(jobs[id], new RegExp(`shard: \\[${Array.from({ length: CI_SHARDS }, (_, index) => index + 1).join(", ")}\\]`), id);
  assert.match(jobs.required, /SUPER_OUTER_TEST_SHARD: \$\{\{ matrix\.shard \}\}\/3/);
  assert.match(jobs.required, /ci-plan --config "\$KIT_CONFIG" --base "\$BASE_SHA" --head "\$HEAD_SHA" --run required/);
  assert.match(jobs.required, /BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \|\| github\.event\.before \}\}/);
  assert.match(jobs.release, /SUPER_OUTER_TEST_SHARD: \$\{\{ matrix\.shard \}\}\/3/);
  assert.match(jobs.release, /ci-plan --config "\$KIT_CONFIG" --run release/);
  for (const id of ["required", "release"]) assert.match(jobs[id], /check-copy --config "\$KIT_CONFIG"/, `${id} checks the kit copy`);
  assert.match(config.ci.commands.selected, /^node scripts\/test-shards\.mjs \{files\}$/);
  assert.match(config.ci.commands.full, /scripts\/verify-all\.mjs/);
  // The lanes the kit reads name the same jobs the workflow runs and the installer requires.
  assert.deepEqual(config.ci.lanes.required.jobs, jobNames(jobs.required));
  assert.deepEqual(config.ci.lanes.release.jobs, [...jobNames(jobs.release), "Bundle", ...jobNames(jobs.hosts)]);
  assert.deepEqual(config.ci.required_jobs, [...REQUIRED_JOBS]);
  assert.equal(config.ci.lanes.required.budget_minutes, 5);
  assert.equal(config.ci.lanes.release.budget_minutes, 15);
});

test("the nightly jobs never block: each continues on error and none is required", async () => {
  const { REQUIRED_JOBS } = await import("../scripts/install-from-github.mjs");
  for (const id of ["hosts-drift", "nightly-node", "nightly-mutation"]) {
    assert.match(jobs[id], /continue-on-error: true/, id);
    for (const name of jobNames(jobs[id])) assert.ok(!REQUIRED_JOBS.includes(name), name);
    assert.deepEqual(EVENTS.map(([, at]) => runs(id, at)), [false, false, false, false, false, true, true], id);
  }
  assert.match(jobs["nightly-node"], /node-version: 24/);
  assert.match(jobs["nightly-node"], /ci-plan --config "\$KIT_CONFIG" --run nightly/);
  // 7.0 (plan section 9 step 3): the suite's own proof runs every night.
  assert.match(jobs["nightly-mutation"], /node scripts\/mutation\.mjs keys /);
  assert.match(jobs["nightly-mutation"], /node scripts\/mutation\.mjs run /);
  assert.match(jobs["nightly-mutation"], /node scripts\/mutation\.mjs compare ci\/mutation-floor\.json /);
});

test("a step that copies a command's output into the job summary still fails when the command fails", () => {
  // GitHub runs a step with no shell named as `bash -e {0}`, which has no
  // pipefail, so `command | tee` takes tee's exit status. The nightly
  // mutation compare stayed green below the floor this way.
  let piped = 0;
  for (const [id, block] of Object.entries(jobs)) {
    for (const step of block.split(/\n {6}- /).slice(1)) {
      if (!/\|\s*tee\b/.test(step)) continue;
      piped += 1;
      const named = step.match(/^(?: {8})?name: (.+)$/m)?.[1] ?? step.split("\n")[0];
      assert.ok(/^ {8}shell: bash\s*$/m.test(step) || /^\s*set -o pipefail\s*$/m.test(step), `${id}: "${named}" pipes into tee without pipefail`);
    }
  }
  assert.ok(piped >= 1, "the nightly compare pipes into the job summary");
  assert.match(jobs["nightly-mutation"], /set -o pipefail\n\s*node scripts\/mutation\.mjs run [^\n]*\n\s*node scripts\/mutation\.mjs compare ci\/mutation-floor\.json [^\n]*\| tee -a "\$GITHUB_STEP_SUMMARY"/);
});
}
