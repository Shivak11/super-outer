/**
 * The CI workflow after review round 1.
 *
 * Finding 7: the Bundle job publishes the uploaded artifact's id and digest,
 * and every job that tests the bundle downloads that exact artifact and
 * records what it consumed, so the installer can require the same one.
 * Finding 20: the keyed job runs only on the default branch and on tags, so
 * code on an arbitrary branch is never handed model credentials.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { jobBlocks } from "./helpers/workflow.mjs";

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

test("the keyed lane is open only on the default branch and on tags, in this repository, for a push or a manual run", () => {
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
  assert.equal(allowed({ event: "schedule", ref: "refs/heads/main" }), false);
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
  for (const id of ["quality", "node-24", "bundle", "hosts"]) {
    assert.doesNotMatch(jobs[id], /^ {4}if:/m, `${id} runs on every branch`);
    assert.doesNotMatch(jobs[id], /keyed-gate/, `${id} does not wait for the keyed gate`);
  }
});
