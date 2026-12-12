import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { pathToFileURL } from "node:url";

import {
  ARTIFACT_NAME,
  createGhRunner,
  describeReceipt,
  INSTALL_EXIT,
  installFromGitHub,
  REQUIRED_JOBS,
  rollbackGitHubInstall,
  WORKFLOW_PATH,
} from "../scripts/install-from-github.mjs";
import { runCli } from "../src/cli.mjs";
import { CODEX_REVIEW_LINE } from "../src/doctor.mjs";
import { doctorSaying } from "./helpers/fake-doctor.mjs";
import { fakeGh, REQUIRED, zipFolder } from "./helpers/fake-gh.mjs";
import { fakeRecords, installFakeHosts, useFakeHosts } from "./helpers/fake-hosts.mjs";
import { copyArtifact, REPOSITORY_ROOT, SCRATCH_COMMIT, scratchBundle, scratchFolder } from "./helpers/scratch-bundle.mjs";
import { jobBlocks, jobNames } from "./helpers/workflow.mjs";

const CORE = "super-outer@super-outer-developer-update";
const RECEIPT = ".super-outer/install-receipt.json";

const arrange = async ({ doctor = { claude: "running", codex: "running" }, cursor = false, artifactDirectory } = {}) => {
  const { artifact } = await scratchBundle();
  const home = scratchFolder("github-install-home");
  if (cursor) fs.mkdirSync(path.join(home, ".cursor"), { recursive: true });
  const restore = useFakeHosts(installFakeHosts(scratchFolder("fake-hosts")));
  const github = fakeGh({ commit: SCRATCH_COMMIT, artifactDirectory: artifactDirectory ?? artifact.directory });
  const lines = [];
  const install = (extra = {}) => installFromGitHub({
    ref: github.ref, home, gh: github.gh, doctor: doctorSaying(doctor), log: (line) => lines.push(line), ...extra,
  });
  return { home, github, install, restore, lines, artifact };
};

const snapshotTree = (directory) => {
  const files = {};
  const visit = (current) => {
    for (const entry of fs.existsSync(current) ? fs.readdirSync(current, { withFileTypes: true }) : []) {
      const next = path.join(current, entry.name);
      if (entry.isDirectory()) visit(next);
      else files[path.relative(directory, next)] = fs.readFileSync(next).toString("base64");
    }
  };
  visit(directory);
  return files;
};

test("the required jobs are the named checks of the Required and Release lanes, and each is a job the workflow really runs", () => {
  assert.deepEqual(REQUIRED_JOBS, REQUIRED);
  const workflow = fs.readFileSync(path.join(REPOSITORY_ROOT, WORKFLOW_PATH), "utf8");
  const names = Object.values(jobBlocks(workflow)).flatMap(jobNames);
  for (const required of REQUIRED_JOBS) assert.ok(names.includes(required), `${required} is a job in ${WORKFLOW_PATH}`);
  // Every job of the two lanes is required, so no shard can be left out of the proof.
  for (const name of names.filter((job) => /^(Required|Release|Hosts) \(/.test(job))) assert.ok(REQUIRED_JOBS.includes(name), `${name} is required`);
  assert.ok(!REQUIRED_JOBS.some((name) => /keys|drift|nightly/i.test(name)), "the keyed and nightly jobs are not required");
  assert.match(workflow, new RegExp(`name: ${ARTIFACT_NAME}`));
});

test("a branch whose checks passed installs, and the receipt names the branch, commit, run, digests and each host's level", async () => {
  const { home, github, install, restore, lines, artifact } = await arrange();
  try {
    const result = await install();
    assert.equal(result.exit_code, INSTALL_EXIT.ok, lines.join("\n"));
    assert.equal(result.outcome, "installed");
    assert.deepEqual(fakeRecords(home, "claude").filter((id) => id === CORE), [CORE]);
    assert.deepEqual(fakeRecords(home, "codex").filter((id) => id === CORE), [CORE]);
    const receipt = JSON.parse(fs.readFileSync(path.join(home, RECEIPT), "utf8"));
    assert.equal(receipt.provenance, "github-ci");
    assert.equal(receipt.ref, github.ref);
    assert.equal(receipt.commit, SCRATCH_COMMIT);
    assert.equal(receipt.ci.run_id, 9001);
    assert.equal(receipt.ci.run_attempt, 1);
    assert.equal(receipt.ci.workflow, WORKFLOW_PATH);
    assert.deepEqual(receipt.ci.required_jobs.map((job) => job.name), REQUIRED_JOBS);
    assert.equal(receipt.payload_digest, artifact.manifest.payload_digest);
    assert.equal(receipt.bundle_sha256, artifact.manifest.bundle.sha256);
    assert.deepEqual(receipt.hosts.map((host) => [host.host, host.level]), [["claude", "running"], ["codex", "running"]]);
    assert.deepEqual(receipt.next_steps, []);
    // The verified bundle is kept on this machine for an offline rollback.
    assert.ok(fs.existsSync(path.join(receipt.bundle.retained, "bundle-manifest.json")));
    assert.ok(receipt.bundle.retained.startsWith(path.join(home, ".super-outer")));
    // The receipt is printed, in plain English, as well as saved.
    const printed = lines.join("\n");
    assert.match(printed, new RegExp(SCRATCH_COMMIT.slice(0, 12)));
    assert.match(printed, /run 9001/);
    assert.match(printed, /Claude Code: running/);
    assert.ok(printed.includes(path.join(home, RECEIPT)));
  } finally { restore(); }
});

test("the install ends with the exact doctor command, and no shipped doc tells anyone to run npx super-outer", async () => {
  const { home, install, restore, lines } = await arrange();
  try {
    const result = await install();
    assert.equal(result.exit_code, INSTALL_EXIT.ok, lines.join("\n"));
    // A throwaway home is named in full, so the command checks the home that was installed.
    assert.equal(lines.at(-1), `Check it again at any time: ${path.join(home, ".super-outer", "bin", "super-outer")} doctor --home ${home}`);
    // The real home gets the command the owner types: the installed launcher, never npx.
    const own = describeReceipt(result.receipt, os.homedir());
    assert.equal(own.at(-1), "Check it again at any time: ~/.super-outer/bin/super-outer doctor");
  } finally { restore(); }
  // Super-outer is not an npm package: `npx super-outer` fails outside a clone, and would run whatever package later takes the name.
  const shipped = ["README.md", ...fs.readdirSync(path.join(REPOSITORY_ROOT, "docs")).filter((name) => name.endsWith(".md")).map((name) => `docs/${name}`)];
  const skillDocs = (directory) => fs.readdirSync(path.join(REPOSITORY_ROOT, directory), { recursive: true }).filter((name) => String(name).endsWith(".md")).map((name) => `${directory}/${name}`);
  for (const file of [...shipped, ...skillDocs("skills"), ...skillDocs("commands"), ...skillDocs("agents")]) {
    assert.doesNotMatch(fs.readFileSync(path.join(REPOSITORY_ROOT, file), "utf8"), /\bnpx\s+super-outer\b/, file);
  }
});

const refusals = [
  ["a failed required check", "failed-job", (state) => { state.jobs.find((job) => job.name === "Hosts (macos-latest)").conclusion = "failure"; }, /Hosts \(macos-latest\).*failed|did not pass/i],
  ["checks that are still running", "pending", (state) => { state.runs[0].status = "in_progress"; state.runs[0].conclusion = null; }, /still running/i],
  ["a commit with no CI run", "no-run", (state) => { state.runs = []; }, /no CI run/i],
  ["a run of another workflow", "wrong-workflow", (state) => { state.runs[0].path = ".github/workflows/c5-documentation.yml"; }, /\.github\/workflows\/ci\.yml/],
  ["a missing matrix leg", "missing-job", (state) => { state.jobs = state.jobs.filter((job) => job.name !== "Hosts (ubuntu-latest)"); }, /Hosts \(ubuntu-latest\)/],
  ["a skipped required job", "skipped-job", (state) => { state.jobs.find((job) => job.name === "Release (ubuntu-latest, 2/3)").conclusion = "skipped"; }, /Release \(ubuntu-latest, 2\/3\).*skipped/i],
  ["a branch push that ran only the Required lane", "missing-job", (state) => { state.jobs = state.jobs.filter((job) => !/^(Release|Hosts) \(|^Bundle$/.test(job.name)); }, /Release \(macos-latest, 1\/3\)[\s\S]*-f lane=release/],
  ["a run from a fork", "wrong-repository", (state) => { state.runs[0].head_repository = { full_name: "someone/Super-outer" }; }, /Shivak11\/super-outer/],
  ["a run started by a pull request", "wrong-event", (state) => { state.runs[0].event = "pull_request"; }, /push/i],
  ["a re-run that started while installing (stale attempt)", "stale-attempt", (state) => { state.after["artifact-zip"] = (now) => { now.runs[0].run_attempt = 2; now.runs[0].status = "in_progress"; }; }, /re-run|attempt/i],
  ["a branch that moved between resolving and installing", "ref-moved", (state) => { state.after["artifact-zip"] = (now) => { now.refs["fix/milestone-rectify"] = "b".repeat(40); }; }, /moved/i],
  ["an expired artifact", "artifact-expired", (state) => { state.artifacts[0].expired = true; }, /expired/i],
  ["a missing artifact", "artifact-missing", (state) => { state.artifacts = []; }, /no .*bundle/i],
  ["an artifact that belongs to another run", "artifact-wrong-run", (state) => { state.artifacts[0].workflow_run = { id: 4444, head_sha: SCRATCH_COMMIT }; }, /another run|different run/i],
];
for (const [title, code, change, wording] of refusals) {
  test(`the installer refuses ${title}, says why, and changes nothing`, async () => {
    const { home, github, install, restore, lines } = await arrange();
    try {
      change(github.state);
      const result = await install();
      assert.equal(result.outcome, "refused", lines.join("\n"));
      assert.equal(result.exit_code, INSTALL_EXIT.refused);
      assert.equal(result.code, code, result.reason);
      assert.match(result.reason, wording);
      assert.equal(fs.existsSync(path.join(home, ".super-outer")), false, "nothing was written to the home");
      assert.deepEqual(fakeRecords(home, "claude"), []);
    } finally { restore(); }
  });
}

test("the installer refuses a bundle whose bytes do not match the manifest (digest mismatch), before running any of it", async () => {
  const copy = await copyArtifact();
  const manifest = JSON.parse(fs.readFileSync(path.join(copy, "bundle-manifest.json"), "utf8"));
  const zip = path.join(copy, manifest.bundle.file);
  const data = fs.readFileSync(zip);
  data[Math.floor(data.length / 3)] ^= 0xff;
  fs.writeFileSync(zip, data);
  const { home, install, restore } = await arrange({ artifactDirectory: copy });
  try {
    const result = await install();
    assert.equal(result.outcome, "refused");
    assert.equal(result.code, "digest-mismatch", result.reason);
    assert.equal(fs.existsSync(path.join(home, ".super-outer")), false);
  } finally { restore(); }
});

test("the installer refuses a bundle built from a different commit than the one GitHub checked", async () => {
  const { home, github, install, restore } = await arrange();
  try {
    const other = "c".repeat(40);
    github.state.refs[github.ref] = other;
    github.state.runs[0].head_sha = other;
    for (const job of github.state.jobs) job.head_sha = other;
    github.state.artifacts[0].workflow_run.head_sha = other;
    // Review round 1: each Hosts job now leaves a record of the bundle it tested. Here they claim the run's commit,
    // so the installer's own check of the bundle's contents is what has to catch the difference.
    for (const job of ["Hosts (macos-latest)", "Hosts (ubuntu-latest)"]) github.state.proofs[job] = { commit: other };
    const result = await install();
    assert.equal(result.outcome, "refused");
    assert.equal(result.code, "commit-mismatch", result.reason);
    assert.equal(fs.existsSync(path.join(home, ".super-outer")), false);
  } finally { restore(); }
});

test("an artifact stored without compression downloads as well as a compressed one", async () => {
  const { github, install, restore, artifact, lines } = await arrange();
  try {
    github.state.zip = zipFolder(artifact.directory, { deflate: false });
    assert.equal((await install()).exit_code, INSTALL_EXIT.ok, lines.join("\n"));
  } finally { restore(); }
});

test("trust pending keeps the install, exits with the pending-review code, and the receipt names /hooks", async () => {
  const { home, install, restore, lines } = await arrange({ doctor: { claude: "running", codex: "pending-review" } });
  try {
    const result = await install();
    assert.equal(result.outcome, "pending-review");
    assert.equal(result.exit_code, INSTALL_EXIT.pendingReview);
    assert.ok(![INSTALL_EXIT.ok, INSTALL_EXIT.failed, INSTALL_EXIT.refused].includes(INSTALL_EXIT.pendingReview));
    assert.deepEqual(fakeRecords(home, "codex").filter((id) => id === CORE), [CORE], "the install stays in place");
    const receipt = JSON.parse(fs.readFileSync(path.join(home, RECEIPT), "utf8"));
    assert.equal(receipt.status, "pending-review");
    assert.deepEqual(receipt.next_steps, [CODEX_REVIEW_LINE]);
    assert.match(CODEX_REVIEW_LINE, /\/hooks/);
    assert.equal(receipt.hosts.find((host) => host.host === "codex").next_step, CODEX_REVIEW_LINE);
    assert.ok(lines.join("\n").includes(CODEX_REVIEW_LINE));
    const latest = JSON.parse(fs.readFileSync(path.join(home, ".super-outer/latest-developer-upgrade.json"), "utf8"));
    assert.equal(JSON.parse(fs.readFileSync(path.join(latest.directory, "record.json"), "utf8")).status, "COMPLETED");
  } finally { restore(); }
});

test("a real installation failure rolls back to exactly what was there before", async () => {
  const { home, install, restore, lines } = await arrange({ doctor: { claude: "configured", codex: "failed" } });
  try {
    fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(home, ".claude", "CLAUDE.md"), "# My own rules\n\nKeep me.\n");
    const before = snapshotTree(path.join(home, ".claude"));
    const result = await install();
    assert.equal(result.outcome, "rolled-back", lines.join("\n"));
    assert.equal(result.exit_code, INSTALL_EXIT.failed);
    assert.match(result.reason, /hook file is missing/);
    assert.deepEqual(snapshotTree(path.join(home, ".claude")), before);
    assert.deepEqual(fakeRecords(home, "claude"), []);
    assert.deepEqual(fakeRecords(home, "codex"), []);
    assert.equal(fs.existsSync(path.join(home, RECEIPT)), false, "a rolled-back install leaves no receipt saying it is installed");
    assert.equal(fs.existsSync(path.join(home, ".super-outer", "bin", "super-outer")), false);
  } finally { restore(); }
});

test("a live prompt that fails to prove the hooks keeps the install and says it is not proved", async () => {
  const { home, install, restore } = await arrange();
  try {
    const result = await install({
      doctor: async ({ mode }) => {
        const report = await doctorSaying({ claude: "running", codex: "running" })({ mode });
        if (mode !== "live") return report;
        report.outcome = "failed";
        report.hosts[1] = { ...report.hosts[1], outcome: "failed", level: "starts", findings: [{ code: "live-receipt-missing", message: "Codex: a fresh material prompt came back without the route receipt." }] };
        return report;
      },
    });
    assert.equal(result.outcome, "installed-unproved");
    assert.equal(result.exit_code, INSTALL_EXIT.unproved);
    assert.deepEqual(fakeRecords(home, "codex").filter((id) => id === CORE), [CORE], "a failed proof is not a failed installation");
    const receipt = JSON.parse(fs.readFileSync(path.join(home, RECEIPT), "utf8"));
    assert.equal(receipt.status, "installed-unproved");
    assert.match(receipt.next_steps.join(" "), /route receipt/);
  } finally { restore(); }
});

test("from 7.0 the install never touches Cursor: its files stay exactly as they were, and the receipt names only Claude Code and Codex", async () => {
  const { home, install, restore, lines } = await arrange({ cursor: true });
  try {
    // A bridge left by Super-outer 6.x and the person's own Cursor files.
    fs.mkdirSync(path.join(home, ".cursor", "hooks"), { recursive: true });
    fs.writeFileSync(path.join(home, ".cursor", "hooks", "super-outer-bridge.mjs"), "// left by 6.11\n");
    fs.writeFileSync(path.join(home, ".cursor", "hooks.json"), "{ my own unfinished edit");
    fs.writeFileSync(path.join(home, ".cursor", "mcp.json"), "cursor must remain exact\n");
    const before = snapshotTree(path.join(home, ".cursor"));
    const result = await install();
    assert.equal(result.exit_code, INSTALL_EXIT.ok, lines.join("\n"));
    assert.deepEqual(snapshotTree(path.join(home, ".cursor")), before, "Cursor's files are exactly as they were");
    assert.equal(fs.existsSync(path.join(home, ".super-outer", "cursor-runtime")), false);
    const receipt = JSON.parse(fs.readFileSync(path.join(home, RECEIPT), "utf8"));
    assert.equal(receipt.cursor, undefined);
    assert.deepEqual(receipt.hosts.map((host) => host.host), ["claude", "codex"]);
    assert.doesNotMatch(lines.join("\n"), /Cursor/);
  } finally { restore(); }
});

test("a Codex failure after Claude Code succeeded rolls Claude Code back", async () => {
  const { home, install, restore } = await arrange();
  const restoreFailure = useFakeHosts({ claude: process.env.SUPER_OUTER_CLAUDE_BIN, codex: process.env.SUPER_OUTER_CODEX_BIN }, { SUPER_OUTER_FAKE_FAIL_HOST: "codex" });
  try {
    const result = await install();
    assert.equal(result.outcome, "rolled-back");
    assert.equal(result.exit_code, INSTALL_EXIT.failed);
    assert.deepEqual(fakeRecords(home, "claude"), []);
    assert.equal(fs.existsSync(path.join(home, RECEIPT)), false);
  } finally { restoreFailure(); restore(); }
});

test("rollback works offline from the retained verified bundle and restores the receipt", async () => {
  const { home, install, restore } = await arrange();
  try {
    assert.equal((await install()).exit_code, INSTALL_EXIT.ok);
    const offline = () => { throw new Error("rollback must not call GitHub"); };
    const rolled = await rollbackGitHubInstall({ home, gh: offline, log: () => {} });
    assert.equal(rolled.rolledBack, true);
    assert.deepEqual(fakeRecords(home, "claude"), []);
    assert.equal(fs.existsSync(path.join(home, RECEIPT)), false, "the receipt of the removed install is gone");
  } finally { restore(); }
});

test("rolling back a record written before 7.0 still puts back the Cursor files that install changed", async () => {
  const { home, install, restore } = await arrange({ cursor: true });
  try {
    assert.equal((await install()).exit_code, INSTALL_EXIT.ok);
    // Make the latest record look like a 6.x one that backed Cursor up before installing into it.
    const latest = JSON.parse(fs.readFileSync(path.join(home, ".super-outer", "latest-github-install.json"), "utf8"));
    const recordFile = path.join(latest.directory, "record.json");
    const record = JSON.parse(fs.readFileSync(recordFile, "utf8"));
    fs.mkdirSync(path.join(latest.directory, "cursor-backup"), { recursive: true });
    fs.writeFileSync(path.join(latest.directory, "cursor-backup", "0"), `${JSON.stringify({ version: 1, hooks: { stop: [{ command: "node /keep/mine.mjs" }] } })}\n`);
    fs.writeFileSync(recordFile, JSON.stringify({ ...record, cursor: { present: true, installed: true, targets: [{ relative: ".cursor/hooks.json", existed: true, backup: "0" }, { relative: ".super-outer/cursor-runtime", existed: false, backup: "1" }], activations_before: [] } }));
    // What that 6.x install left in Cursor.
    fs.writeFileSync(path.join(home, ".cursor", "hooks.json"), "{\"hooks\":{\"stop\":[{\"command\":\"node ./hooks/super-outer-bridge.mjs stop\"}]}}\n");
    fs.mkdirSync(path.join(home, ".super-outer", "cursor-runtime"), { recursive: true });
    const rolled = await rollbackGitHubInstall({ home, gh: () => { throw new Error("rollback must not call GitHub"); }, log: () => {} });
    assert.equal(rolled.rolledBack, true);
    assert.match(fs.readFileSync(path.join(home, ".cursor", "hooks.json"), "utf8"), /keep\/mine\.mjs/);
    assert.equal(fs.existsSync(path.join(home, ".super-outer", "cursor-runtime")), false);
  } finally { restore(); }
});

// The public package ships no optional part: the retired learning skills word
// is still accepted from a script or an old saved choice, and brings nothing.
test("a saved choice is kept by an update, and the retired skills word reads as none", async () => {
  const { home, install, restore } = await arrange();
  try {
    assert.equal((await install({ components: "skills" })).exit_code, INSTALL_EXIT.ok);
    const saved = () => JSON.parse(fs.readFileSync(path.join(home, ".super-outer/components.json"), "utf8")).components;
    assert.deepEqual(saved(), [], "the retired learning skills bring nothing");
    const again = await install();
    assert.equal(again.exit_code, INSTALL_EXIT.ok);
    assert.deepEqual(saved(), [], "an update with no choice keeps the saved one");
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, RECEIPT), "utf8")).components, []);
    assert.equal((await install({ components: "none" })).exit_code, INSTALL_EXIT.ok);
    assert.deepEqual(saved(), []);
  } finally { restore(); }
});

test("the gh account and host can be chosen by environment, and the token is never printed", () => {
  const calls = [];
  const spawn = (command, args, options) => {
    calls.push({ args, env: options.env });
    if (args[0] === "auth" && args[1] === "token") return { status: 0, stdout: Buffer.from("gho_exampletoken\n"), stderr: Buffer.from("") };
    return { status: 0, stdout: Buffer.from('{"sha":"abc"}'), stderr: Buffer.from("") };
  };
  const gh = createGhRunner({ env: { PATH: "/usr/bin", SUPER_OUTER_GH_USER: "labs-account", SUPER_OUTER_GH_HOST: "github.example.com" }, spawn });
  const answer = gh(["api", "repos/x/y/commits/main"]);
  assert.equal(answer.stdout, '{"sha":"abc"}');
  assert.deepEqual(calls[0].args, ["auth", "token", "--hostname", "github.example.com", "--user", "labs-account"]);
  // github.example.com is a GitHub Enterprise Server host, and gh reads GH_ENTERPRISE_TOKEN for those (review round 1).
  assert.equal(calls[1].env.GH_ENTERPRISE_TOKEN, "gho_exampletoken");
  assert.equal(calls[1].env.GH_TOKEN, undefined);
  assert.equal(calls[1].env.GH_HOST, "github.example.com");
  assert.ok(!JSON.stringify(answer).includes("gho_exampletoken"));
  const plain = createGhRunner({ env: { PATH: "/usr/bin" }, spawn });
  plain(["api", "x"]);
  assert.equal(calls.at(-1).env.GH_TOKEN, undefined, "with no account named, gh uses its own signed-in account");
});

test("`super-outer install` with neither a branch nor a throwaway home refuses and names the GitHub install", async () => {
  let err = "";
  const code = await runCli(["install"], { stdout: { write: () => {} }, stderr: { write: (value) => { err += value; } } });
  assert.equal(code, 1);
  assert.match(err, /super-outer install --ref <branch-or-tag>/);
  assert.match(err, /--home/);
});

test("the bundled launcher installs through the verified GitHub path, and says to review hooks in Codex", () => {
  const launcher = fs.readFileSync(path.join(REPOSITORY_ROOT, "developer-update", "assets", "Install Super-outer.command"), "utf8");
  assert.match(launcher, /scripts\/install-from-github\.mjs" --from-bundle "\$bundle_dir"/);
  assert.doesNotMatch(launcher, /developer-upgrade\.mjs" install/);
  assert.match(launcher, /\/hooks/);
  const rollback = fs.readFileSync(path.join(REPOSITORY_ROOT, "developer-update", "assets", "Roll Back Super-outer.command"), "utf8");
  assert.match(rollback, /scripts\/install-from-github\.mjs" rollback --from-bundle "\$bundle_dir"/, "rollback also puts the receipt back");
  const readme = fs.readFileSync(path.join(REPOSITORY_ROOT, "developer-update", "assets", "READ ME FIRST.md"), "utf8");
  assert.match(readme, /\/hooks/);
  assert.match(readme, /checks passed/);
});

test("the installer invoked from an unpacked bundle installs the commit that bundle was built from", async () => {
  const { home, github, install, restore, artifact } = await arrange();
  try {
    const { verifyBundleArtifact, extractVerifiedBundle } = await import("../src/verified-bundle.mjs");
    const bundleRoot = extractVerifiedBundle({ verified: verifyBundleArtifact({ directory: artifact.directory, expectedCommit: SCRATCH_COMMIT }), destination: scratchFolder("unpacked") });
    github.state.refs[SCRATCH_COMMIT] = SCRATCH_COMMIT;
    const result = await install({ ref: undefined, fromBundle: bundleRoot });
    assert.equal(result.exit_code, INSTALL_EXIT.ok);
    assert.equal(JSON.parse(fs.readFileSync(path.join(home, RECEIPT), "utf8")).commit, SCRATCH_COMMIT);
  } finally { restore(); }
});

test("a local install by hand refuses without --from-local-dev and points at the GitHub install", async () => {
  // Run in a child whose HOME is a throwaway folder, so "the real home" is never the person's own.
  const home = scratchFolder("local-refusal-home");
  const hosts = installFakeHosts(scratchFolder("fake-hosts"));
  const env = { ...process.env, HOME: home, SUPER_OUTER_JEV: "off", SUPER_OUTER_ALLOW_TEST_PLATFORM: "1", SUPER_OUTER_CLAUDE_BIN: hosts.claude, SUPER_OUTER_CODEX_BIN: hosts.codex };
  const { checkout } = await scratchBundle();
  for (const args of [["install"], ["install", "--home", home]]) {
    const result = spawnSync(process.execPath, [path.join(checkout.root, "scripts", "setup.mjs"), ...args], { encoding: "utf8", env });
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /npm run install:github -- --ref <branch-or-tag>/);
    assert.match(result.stderr, /--from-local-dev/);
  }
  assert.deepEqual(fs.readdirSync(home), [], "nothing was written to the home");
});

test("a local install into an explicit throwaway home works and records local-development provenance", async () => {
  const { checkout } = await scratchBundle();
  const { setup } = await import(pathToFileURL(path.join(checkout.root, "scripts", "setup.mjs")).href);
  const home = scratchFolder("local-dev-home");
  const restore = useFakeHosts(installFakeHosts(scratchFolder("fake-hosts")));
  try {
    const result = await setup({ command: "install", home, doctor: doctorSaying({ claude: "configured", codex: "pending-review" }) });
    assert.equal(result.valid, true);
    assert.deepEqual(fakeRecords(home, "claude").filter((id) => id === CORE), [CORE]);
    const receipt = JSON.parse(fs.readFileSync(path.join(home, RECEIPT), "utf8"));
    assert.equal(receipt.provenance, "local-development");
    assert.equal(receipt.ci, null);
    assert.equal(receipt.status, "pending-review");
    assert.deepEqual(receipt.next_steps, [CODEX_REVIEW_LINE]);
    assert.equal(result.exit_code, INSTALL_EXIT.pendingReview);
  } finally { restore(); }
});

test("the rollback launcher still undoes an install made before 6.8, which left no verified-install record", async () => {
  const { installFromGitHubCommand } = await import("../scripts/install-from-github.mjs");
  const { verifyBundleArtifact, extractVerifiedBundle } = await import("../src/verified-bundle.mjs");
  const { artifact } = await scratchBundle();
  const bundleRoot = extractVerifiedBundle({ verified: verifyBundleArtifact({ directory: artifact.directory, expectedCommit: SCRATCH_COMMIT }), destination: scratchFolder("old-install") });
  const runtime = await import(pathToFileURL(path.join(bundleRoot, "runtime", "developer-upgrade.mjs")).href);
  const home = scratchFolder("old-install-home");
  const restore = useFakeHosts(installFakeHosts(scratchFolder("fake-hosts")));
  try {
    await runtime.installDeveloperUpgrade({ home, bundleRoot, yes: true });
    assert.deepEqual(fakeRecords(home, "claude").filter((id) => id === CORE), [CORE]);
    let out = "";
    const code = await installFromGitHubCommand(["rollback", "--from-bundle", bundleRoot, "--home", home], { stdout: { write: (value) => { out += value; } }, stderr: { write: () => {} } });
    assert.equal(code, INSTALL_EXIT.ok, out);
    assert.deepEqual(fakeRecords(home, "claude"), []);
    assert.match(out, /restored/);
  } finally { restore(); }
});
