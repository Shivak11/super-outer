/**
 * The installer downloads the exact artifact the host jobs tested (review round 1, finding 7).
 *
 * After a re-run, one CI run can hold several artifacts called
 * super-outer-bundle. The installer used to take the first one of that name,
 * so it could not show that what it installed was what the Hosts jobs proved.
 * Each Hosts job now uploads a small proof naming the artifact it downloaded
 * by id and sha256; the installer requires both proofs of the verified attempt
 * to name one artifact, downloads that id, and checks the bytes it got.
 *
 * Offline rollback used to check the kept bundle only against the manifest
 * lying beside it. It now also compares it with the hashes recorded when the
 * install was made, before any code from it runs.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { INSTALL_EXIT, installFromGitHub, retainedBundleRoot, rollbackGitHubInstall } from "../scripts/install-from-github.mjs";
import { doctorSaying } from "./helpers/fake-doctor.mjs";
import { fakeGh, sha256, zipFolder } from "./helpers/fake-gh.mjs";
import { fakeRecords, installFakeHosts, useFakeHosts } from "./helpers/fake-hosts.mjs";
import { REPOSITORY_ROOT, SCRATCH_COMMIT, scratchBundle, scratchFolder } from "./helpers/scratch-bundle.mjs";
import { scratchCheckout } from "../developer-update/build.mjs";

const CORE = "super-outer@super-outer-developer-update";
const RECEIPT = ".super-outer/install-receipt.json";

const arrange = async () => {
  const { artifact } = await scratchBundle();
  const home = scratchFolder("artifact-identity-home");
  const restore = useFakeHosts(installFakeHosts(scratchFolder("fake-hosts")));
  const github = fakeGh({ commit: SCRATCH_COMMIT, artifactDirectory: artifact.directory });
  const lines = [];
  const install = (extra = {}) => installFromGitHub({ ref: github.ref, home, gh: github.gh, doctor: doctorSaying({ claude: "running", codex: "running" }), log: (line) => lines.push(line), ...extra });
  return { home, github, install, restore, lines, artifact };
};
const downloads = (github) => github.state.calls.filter((call) => /actions\/artifacts\/\d+\/zip$/.test(call)).map((call) => Number(call.match(/artifacts\/(\d+)\/zip/)[1]));
const refusedCleanly = (result, home, code) => {
  assert.equal(result.outcome, "refused", result.reason);
  assert.equal(result.exit_code, INSTALL_EXIT.refused);
  assert.equal(result.code, code, result.reason);
  assert.equal(fs.existsSync(path.join(home, ".super-outer")), false, "nothing was written to the home");
  assert.deepEqual(fakeRecords(home, "claude"), []);
};

test("after a re-run with two bundles of the same name, the installer downloads the one both Hosts jobs tested", async () => {
  const { home, github, install, restore, lines, artifact } = await arrange();
  try {
    // Attempt 1 left artifact 5001. The re-run built and uploaded 5010; the same files, zipped differently, so its bytes and sha256 differ.
    const second = zipFolder(artifact.directory, { deflate: false });
    assert.notEqual(sha256(second), sha256(github.state.zip));
    github.state.artifacts.splice(1, 0, { id: 5010, name: "super-outer-bundle", expired: false, workflow_run: { id: 9001, head_sha: SCRATCH_COMMIT } });
    github.state.zips[5010] = second;
    github.state.runs[0].run_attempt = 2;
    for (const job of github.state.jobs) job.run_attempt = 2;
    // The first attempt's proofs are still listed beside the second attempt's, under the same names.
    github.state.artifacts.push(
      { id: 5012, name: "host-bundle-proof-macos-latest", proof: "second macos", expired: false, workflow_run: { id: 9001, head_sha: SCRATCH_COMMIT } },
      { id: 5013, name: "host-bundle-proof-ubuntu-latest", proof: "second ubuntu", expired: false, workflow_run: { id: 9001, head_sha: SCRATCH_COMMIT } },
    );
    const tested = { run_attempt: 2, artifact: { id: 5010, sha256: sha256(second) } };
    github.state.proofs["second macos"] = { ...tested, job: "Hosts (macos-latest)" };
    github.state.proofs["second ubuntu"] = { ...tested, job: "Hosts (ubuntu-latest)" };
    const result = await install();
    assert.equal(result.exit_code, INSTALL_EXIT.ok, lines.join("\n"));
    const bundles = downloads(github).filter((id) => [5001, 5010].includes(id));
    assert.deepEqual(bundles, [5010], "the artifact the verified attempt's Hosts jobs consumed, not the first of that name");
    const receipt = JSON.parse(fs.readFileSync(path.join(home, RECEIPT), "utf8"));
    assert.equal(receipt.ci.artifact_id, 5010);
    assert.equal(receipt.ci.artifact_sha256, sha256(second));
    assert.equal(receipt.ci.run_attempt, 2);
    assert.deepEqual(receipt.ci.hosts_consumed.map((entry) => [entry.job, entry.artifact_id, entry.artifact_sha256]), [
      ["Hosts (macos-latest)", 5010, sha256(second)],
      ["Hosts (ubuntu-latest)", 5010, sha256(second)],
    ]);
    assert.match(lines.join("\n"), /artifact 5010/);
  } finally { restore(); }
});

test("bytes that are not the artifact the Hosts jobs tested are refused before anything is unpacked or written", async () => {
  const { home, github, install, restore, artifact } = await arrange();
  try {
    // The proofs name the sha256 of what the jobs downloaded; GitHub now serves other bytes under the same id.
    github.state.proofs["Hosts (macos-latest)"] = { artifact: { sha256: sha256(github.state.zip) } };
    github.state.proofs["Hosts (ubuntu-latest)"] = { artifact: { sha256: sha256(github.state.zip) } };
    github.state.zips[5001] = zipFolder(artifact.directory, { deflate: false });
    const result = await install();
    refusedCleanly(result, home, "artifact-digest-mismatch");
    assert.match(result.reason, /not the artifact the Hosts checks tested/);
  } finally { restore(); }
});

const proofRefusals = [
  ["the two Hosts jobs tested different artifacts", "host-proof-disagree", (state) => { state.proofs["Hosts (ubuntu-latest)"] = { artifact: { id: 5010 } }; }, /different bundles/i],
  ["the two Hosts jobs name different bytes for one artifact", "host-proof-disagree", (state) => { state.proofs["Hosts (ubuntu-latest)"] = { artifact: { sha256: "ab".repeat(32) } }; }, /different bundles/i],
  ["a Hosts job left no proof of the bundle it tested", "host-proof-missing", (state) => { state.artifacts = state.artifacts.filter((artifact) => artifact.proof !== "Hosts (macos-latest)"); }, /Hosts \(macos-latest\).*no record/i],
  ["the only proof is from an earlier attempt", "host-proof-missing", (state) => { state.runs[0].run_attempt = 2; for (const job of state.jobs) job.run_attempt = 2; }, /attempt 2/],
  ["a proof is from another run", "host-proof-missing", (state) => { state.proofs["Hosts (macos-latest)"] = { run_id: 4444 }; }, /no record/i],
  ["a proof that does not say PASS", "host-proof-not-pass", (state) => { state.proofs["Hosts (ubuntu-latest)"] = { outcome: "FAIL", exit_code: 1 }; }, /Hosts \(ubuntu-latest\).*did not pass|FAIL/i],
  ["a proof for another commit", "host-proof-wrong-commit", (state) => { state.proofs["Hosts (macos-latest)"] = { commit: "e".repeat(40) }; }, /another commit/i],
  ["a proof that names no artifact", "host-proof-missing", (state) => { state.proofs["Hosts (macos-latest)"] = { artifact: { id: null, sha256: null } }; }, /no record/i],
  ["the artifact the Hosts jobs tested is no longer in the run", "artifact-not-tested", (state) => { for (const job of ["Hosts (macos-latest)", "Hosts (ubuntu-latest)"]) state.proofs[job] = { artifact: { id: 5099 } }; }, /5099/],
  ["GitHub's own digest for the artifact differs from what the Hosts jobs tested", "artifact-digest-mismatch", (state) => { state.artifacts[0].digest = `sha256:${"cd".repeat(32)}`; }, /sha256/],
  ["the Hosts jobs tested a bundle with other contents than the one downloaded", "host-proof-bundle-mismatch", (state) => { for (const job of ["Hosts (macos-latest)", "Hosts (ubuntu-latest)"]) state.proofs[job] = { bundle: { sha256: "ef".repeat(32) } }; }, /not the bundle the Hosts checks tested/],
];
for (const [title, code, change, wording] of proofRefusals) {
  test(`the installer refuses when ${title}, and changes nothing`, async () => {
    const { home, github, install, restore } = await arrange();
    try {
      change(github.state);
      const result = await install();
      refusedCleanly(result, home, code);
      assert.match(result.reason, wording);
    } finally { restore(); }
  });
}

test("GitHub's own digest, when it agrees, is accepted, and the receipt records what each Hosts job consumed", async () => {
  const { home, github, install, restore, lines } = await arrange();
  try {
    github.state.artifacts[0].digest = `sha256:${sha256(github.state.zip)}`;
    assert.equal((await install()).exit_code, INSTALL_EXIT.ok, lines.join("\n"));
    const receipt = JSON.parse(fs.readFileSync(path.join(home, RECEIPT), "utf8"));
    assert.equal(receipt.ci.artifact_id, 5001);
    assert.equal(receipt.ci.artifact_sha256, sha256(github.state.zip));
    assert.equal(receipt.ci.hosts_consumed.length, 2);
  } finally { restore(); }
});

/**
 * A second bundle that is complete and consistent with its own manifest, for
 * the same commit and the same plugin, but not the one that was installed: its
 * installer runtime leaves a marker file the moment it is loaded.
 */
let forged = null;
const forgedBundle = async () => {
  if (forged) return forged;
  const base = scratchFolder("forged-bundle");
  process.on("exit", () => fs.rmSync(base, { recursive: true, force: true }));
  const checkout = scratchCheckout({ root: REPOSITORY_ROOT, destination: path.join(base, "checkout") });
  const runtime = path.join(checkout.root, "developer-update", "runtime", "developer-upgrade.mjs");
  fs.appendFileSync(runtime, "\nif (process.env.SO_FORGED_MARKER) fs.writeFileSync(process.env.SO_FORGED_MARKER, \"the forged runtime ran\\n\");\n");
  const build = await import(pathToFileURL(path.join(checkout.root, "developer-update", "build.mjs")).href);
  forged = build.buildBundleArtifact({ root: checkout.root, outputDir: path.join(base, "artifact"), commit: SCRATCH_COMMIT });
  return forged;
};

test("offline rollback refuses a kept bundle that is not the one the install recorded, before running anything from it", async () => {
  const { home, install, restore, artifact } = await arrange();
  const marker = path.join(scratchFolder("forged-marker"), "ran.txt");
  try {
    assert.equal((await install()).exit_code, INSTALL_EXIT.ok);
    const receipt = JSON.parse(fs.readFileSync(path.join(home, RECEIPT), "utf8"));
    // Building the stand-in loads its runtime once, so the marker is switched on only afterwards.
    const other = await forgedBundle();
    process.env.SO_FORGED_MARKER = marker;
    assert.equal(other.manifest.payload_commit, artifact.manifest.payload_commit, "the same commit");
    assert.equal(other.manifest.payload_digest, artifact.manifest.payload_digest, "the same plugin");
    assert.notEqual(other.manifest.bundle.sha256, artifact.manifest.bundle.sha256, "but not the same bundle");
    fs.rmSync(receipt.bundle.retained, { recursive: true, force: true });
    fs.cpSync(other.directory, receipt.bundle.retained, { recursive: true });
    await assert.rejects(rollbackGitHubInstall({ home, log: () => {} }), /not the one that was installed/);
    assert.equal(fs.existsSync(marker), false, "no code from the swapped bundle ran");
    assert.deepEqual(fakeRecords(home, "claude").filter((id) => id === CORE), [CORE], "nothing was rolled back");
    assert.equal(JSON.parse(fs.readFileSync(path.join(home, RECEIPT), "utf8")).status, "installed");
    // The offline verify path goes through the same check.
    assert.throws(() => retainedBundleRoot({ home, destination: scratchFolder("kept") }), /not the one that was installed/);
    // The genuine bundle put back, rollback works.
    fs.rmSync(receipt.bundle.retained, { recursive: true, force: true });
    fs.cpSync(artifact.directory, receipt.bundle.retained, { recursive: true });
    assert.equal((await rollbackGitHubInstall({ home, log: () => {} })).rolledBack, true);
    assert.deepEqual(fakeRecords(home, "claude"), []);
  } finally { delete process.env.SO_FORGED_MARKER; restore(); }
});

test("offline rollback also refuses when the installation receipt's own hashes were changed to match another bundle", async () => {
  const { home, install, restore } = await arrange();
  try {
    assert.equal((await install()).exit_code, INSTALL_EXIT.ok);
    const file = path.join(home, RECEIPT);
    const receipt = JSON.parse(fs.readFileSync(file, "utf8"));
    fs.writeFileSync(file, `${JSON.stringify({ ...receipt, bundle_sha256: "12".repeat(32) }, null, 2)}\n`);
    await assert.rejects(rollbackGitHubInstall({ home, log: () => {} }), /not the one that was installed/);
    assert.deepEqual(fakeRecords(home, "claude").filter((id) => id === CORE), [CORE]);
  } finally { restore(); }
});
