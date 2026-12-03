#!/usr/bin/env node
/**
 * Install Super-outer only from a GitHub branch whose checks passed (6.8, C11).
 *
 *   npm run install:github -- --ref <branch-or-tag>
 *   super-outer install --ref <branch-or-tag>
 *
 * What it does, in order, and stops with a plain reason at the first thing
 * that is not true:
 *   1. resolves the branch or tag once to one exact commit in
 *      Shivak11/super-outer, with `gh`
 *   2. finds the CI run for that commit and checks, with its own code, the
 *      workflow file, what started it, the repository and the run attempt
 *   3. requires each named required check to have passed
 *   4. reads which bundle artifact each Hosts check tested, by id and sha256,
 *      requires both to name the same one, downloads that artifact and checks
 *      the bytes it received against that sha256
 *   5. checks the bundle and the zip inside it against the manifest before
 *      any code from it runs
 *   6. keeps the verified bundle on this machine for an offline rollback
 *   7. writes a recovery record naming every backup before the first host is
 *      changed, then installs into Claude Code, Codex and Cursor where present
 *   8. runs doctor, then prints and saves a receipt
 *
 * An install that is cut off part-way, even by closing the window, leaves
 * that record behind: `rollback` undoes it exactly, and running the install
 * again puts it back first and then installs afresh.
 *
 * "Installed, pending your review" is not a failed install: Codex skips hook
 * scripts that changed until a person reviews them in /hooks, so the install
 * stays, the exit code says so, and the receipt names the step. Only a real
 * installation failure is rolled back.
 *
 * Nothing from the downloaded bundle is imported until step 5 has passed, and
 * nothing is written to the home folder until then either.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { HOST_NAMES, INSTALL_RECEIPT, runDoctor } from "../src/doctor.mjs";
import {
  BUNDLE_MANIFEST_NAME,
  BUNDLE_PROOF_FILE,
  BUNDLE_PROOF_KIND,
  BUNDLE_REPOSITORY,
  bundleProofArtifactName,
  BundleVerificationError,
  extractArtifactZip,
  extractVerifiedBundle,
  normalizeSha256,
  readArtifactEntries,
  sha256Hex,
  verifyBundleArtifact,
} from "../src/verified-bundle.mjs";
import { isMainModule } from "../src/is-main.mjs";

export const REPOSITORY = BUNDLE_REPOSITORY;
export const WORKFLOW_PATH = ".github/workflows/ci.yml";
export const ARTIFACT_NAME = "super-outer-bundle";
/** The checks that must each have passed. The keyed job and the weekly drift run are not required. */
export const REQUIRED_JOBS = Object.freeze(["Quality (macos-latest)", "Quality (ubuntu-latest)", "Node.js 24", "Hosts (macos-latest)", "Hosts (ubuntu-latest)"]);
export const ACCEPTED_EVENTS = Object.freeze(["push", "workflow_dispatch"]);
export const INSTALL_EXIT = Object.freeze({ ok: 0, failed: 1, usage: 2, pendingReview: 3, refused: 5, unproved: 6 });
const RETAINED = ".super-outer/verified-bundles";
const RECORDS = ".super-outer/github-installs";
const LATEST_RECORD = ".super-outer/latest-github-install.json";
const DEVELOPER_UPGRADE_POINTER = ".super-outer/latest-developer-upgrade.json";
const HEX40 = /^[a-f0-9]{40}$/;
const HEX64 = /^[a-f0-9]{64}$/;
/** A record rollback can undo: a finished install, or one that was cut off after its record was written. */
const UNDOABLE = Object.freeze(["COMPLETED", "STARTED"]);

/** A refusal: nothing was changed, and `message` is the one plain reason. */
export class InstallRefusal extends Error {
  constructor(code, message) {
    super(message);
    this.name = "InstallRefusal";
    this.code = code;
  }
}
const refuse = (code, message) => { throw new InstallRefusal(code, message); };
const firstLine = (text) => String(text || "").trim().split(/\r?\n/)[0]?.slice(0, 300) || "";
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const readJsonOr = (file, fallback) => { try { return readJson(file); } catch { return fallback; } };
const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, file);
};

const GH_TOKEN_VARIABLES = Object.freeze(["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"]);

/**
 * The variable gh reads a token from for `host`. From `gh help environment`
 * (gh 2.x, read on 29 November 2026): GH_TOKEN is used for github.com, a
 * subdomain of ghe.com and github.localhost; any other host is a GitHub
 * Enterprise Server host, for which gh reads GH_ENTERPRISE_TOKEN.
 */
export const ghTokenVariable = (host) => {
  const name = String(host || "github.com").toLowerCase();
  return name === "github.com" || name === "github.localhost" || name.endsWith(".ghe.com") ? "GH_TOKEN" : "GH_ENTERPRISE_TOKEN";
};

/**
 * Runs `gh`. The repository is visible to only one of the owner's GitHub
 * accounts, so the account and host can be chosen by environment:
 * SUPER_OUTER_GH_USER names the account and SUPER_OUTER_GH_HOST the host.
 * That account's token is read from gh's own store and handed to gh for these
 * calls only, in the variable gh reads for that host. It is never printed,
 * returned or saved.
 */
export const createGhRunner = ({ env = process.env, spawn = spawnSync } = {}) => {
  let childEnv = null;
  const prepare = () => {
    if (childEnv) return childEnv;
    const next = { ...env, GH_PROMPT_DISABLED: "1" };
    const host = env.SUPER_OUTER_GH_HOST;
    const user = env.SUPER_OUTER_GH_USER;
    if (host) next.GH_HOST = host;
    if (user) {
      // The lookup reads gh's own store, so a token already in the environment cannot answer for the named account.
      const lookupEnv = { ...next };
      for (const name of GH_TOKEN_VARIABLES) delete lookupEnv[name];
      const token = spawn("gh", ["auth", "token", "--hostname", host || "github.com", "--user", user], { env: lookupEnv, maxBuffer: 1024 * 1024 });
      if (token.error?.code === "ENOENT") refuse("gh-missing", "The GitHub command `gh` was not found. Install it and sign in, then run this again.");
      const value = String(token.stdout || "").trim();
      if (token.status !== 0 || !value) refuse("gh-account", `gh has no signed-in account named ${user} on ${host || "github.com"}. Sign in with \`gh auth login\`, or change SUPER_OUTER_GH_USER.`);
      next[ghTokenVariable(host)] = value;
    }
    childEnv = next;
    return next;
  };
  return (args, { binary = false } = {}) => {
    const result = spawn("gh", args, { env: prepare(), maxBuffer: 512 * 1024 * 1024 });
    if (result.error?.code === "ENOENT") refuse("gh-missing", "The GitHub command `gh` was not found. Install it and sign in, then run this again.");
    return {
      status: result.status,
      stdout: binary ? Buffer.from(result.stdout ?? "") : String(result.stdout ?? ""),
      stderr: String(result.stderr ?? ""),
    };
  };
};

const createApi = ({ gh, repository }) => {
  const call = (route, { binary = false, onMissing } = {}) => {
    const result = gh(["api", `repos/${repository}/${route}`], { binary });
    if (result.status !== 0) {
      if (onMissing && /404|Not Found/i.test(result.stderr)) return onMissing();
      if (/410|expired/i.test(result.stderr)) refuse("artifact-expired", "The bundle for this run has expired on GitHub. Push the branch again, or re-run its checks, to build a fresh one.");
      refuse("github-unreachable", `GitHub did not answer (${firstLine(result.stderr) || `gh exited ${result.status}`}). Check that gh is signed in with an account that can see ${repository}; SUPER_OUTER_GH_USER chooses the account.`);
    }
    if (binary) return Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.from(result.stdout, "latin1");
    try { return JSON.parse(result.stdout); }
    catch { return refuse("github-unreachable", "GitHub returned an answer that could not be read."); }
  };
  return call;
};

const resolveRef = ({ api, ref, repository }) => {
  const encoded = String(ref).split("/").map(encodeURIComponent).join("/");
  const commit = api(`commits/${encoded}`, {
    onMissing: () => refuse("ref-not-found", `GitHub has no branch, tag or commit named "${ref}" in ${repository}, or the signed-in gh account cannot see that repository (SUPER_OUTER_GH_USER chooses the account).`),
  });
  if (!HEX40.test(String(commit?.sha ?? ""))) refuse("ref-not-found", `GitHub did not name an exact commit for "${ref}".`);
  return commit.sha;
};

/**
 * Steps 1 to 3 and the artifact's identity: resolves the ref and returns the
 * one run, with its attempt, that proves the commit. Throws InstallRefusal
 * with a plain reason otherwise.
 */
export const resolveVerifiedRun = ({ ref, gh, repository = REPOSITORY }) => {
  const api = createApi({ gh, repository });
  const commit = resolveRef({ api, ref, repository });
  const short = commit.slice(0, 12);
  const runs = (api(`actions/runs?head_sha=${commit}&per_page=100`).workflow_runs ?? []).filter((run) => run?.head_sha === commit);
  if (runs.length === 0) refuse("no-run", `GitHub has no CI run for commit ${short} (${ref}). Push the branch and wait for its checks to finish.`);
  const ours = runs.filter((run) => String(run.path ?? "").split("@")[0] === WORKFLOW_PATH);
  if (ours.length === 0) {
    refuse("wrong-workflow", `The runs GitHub has for commit ${short} come from ${[...new Set(runs.map((run) => run.path))].join(", ")}, not from ${WORKFLOW_PATH}, so they do not prove this commit.`);
  }
  const inRepository = ours.filter((run) => run.repository?.full_name === repository && run.head_repository?.full_name === repository);
  if (inRepository.length === 0) refuse("wrong-repository", `The CI run for commit ${short} did not run on a branch of ${repository} itself, so it is not accepted.`);
  const accepted = inRepository.filter((run) => ACCEPTED_EVENTS.includes(run.event));
  if (accepted.length === 0) {
    refuse("wrong-event", `The CI run for commit ${short} was started by "${inRepository[0].event}". The installer accepts a run started by a push to ${repository}. Push the branch and wait for its checks.`);
  }
  const run = accepted.sort((a, b) => (b.run_number ?? 0) - (a.run_number ?? 0) || String(b.created_at).localeCompare(String(a.created_at)))[0];
  if (run.status !== "completed") refuse("pending", `The checks are still running for commit ${short} (run ${run.id}). Wait for them to finish, then run this again.`);
  const attempt = run.run_attempt ?? 1;
  const jobs = api(`actions/runs/${run.id}/attempts/${attempt}/jobs?per_page=100`).jobs ?? [];
  const required = REQUIRED_JOBS.map((name) => {
    const job = jobs.find((candidate) => candidate?.name === name);
    if (!job) return refuse("missing-job", `CI did not run the required check "${name}" for commit ${short}, so that commit is not proved.`);
    if (job.run_attempt !== undefined && job.run_attempt !== attempt) return refuse("stale-attempt", `The result for "${name}" is from attempt ${job.run_attempt}, but the run is on attempt ${attempt}. Wait for the re-run to finish, then run this again.`);
    if (job.status !== "completed") return refuse("pending", `The required check "${name}" is still running for commit ${short}. Wait for it to finish, then run this again.`);
    if (job.conclusion === "skipped") return refuse("skipped-job", `The required check "${name}" was skipped for commit ${short}, so it proved nothing.`);
    if (job.conclusion !== "success") return refuse("failed-job", `The required check "${name}" did not pass for commit ${short} (it ended as ${job.conclusion}); it failed. Fix the branch and push again.`);
    return { name, conclusion: job.conclusion };
  });
  const listed = api(`actions/runs/${run.id}/artifacts?per_page=100`).artifacts ?? [];
  const named = listed.filter((artifact) => artifact?.name === ARTIFACT_NAME);
  if (named.length === 0) refuse("artifact-missing", `The CI run for commit ${short} has no ${ARTIFACT_NAME} bundle to install.`);
  const inRun = named.filter((candidate) => candidate.workflow_run?.id === run.id && candidate.workflow_run?.head_sha === commit);
  if (inRun.length === 0) refuse("artifact-wrong-run", "The bundle GitHub offers belongs to another run or another commit, not the run that was checked.");
  // After a re-run several artifacts can share that name. Which one is "the bundle" is settled by what the Hosts checks tested.
  const hosts = readHostProofs({ api, listed, run, attempt, commit, short });
  const tested = hosts[0].proof.artifact;
  const artifact = inRun.find((candidate) => candidate.id === tested.id);
  if (!artifact) {
    refuse("artifact-not-tested", `The Hosts checks tested bundle artifact ${tested.id}, but this run offers ${inRun.map((candidate) => candidate.id).join(", ")}. The bundle that was tested is not there to install.`);
  }
  if (artifact.expired) refuse("artifact-expired", "The bundle for this run has expired on GitHub. Push the branch again, or re-run its checks, to build a fresh one.");
  if (artifact.digest !== undefined && artifact.digest !== null && normalizeSha256(artifact.digest) !== tested.sha256) {
    refuse("artifact-digest-mismatch", `GitHub records sha256 ${normalizeSha256(artifact.digest) ?? "in a form that could not be read"} for bundle artifact ${artifact.id}, but the Hosts checks tested sha256 ${tested.sha256}. It is not the artifact they tested.`);
  }
  return {
    api, commit, required,
    run: { id: run.id, attempt, url: run.html_url ?? null, event: run.event, number: run.run_number ?? null },
    artifact: { id: artifact.id, sha256: tested.sha256 },
    hosts: hosts.map(({ name, proof, proofArtifact }) => ({ job: name, artifact_id: proof.artifact.id, artifact_sha256: proof.artifact.sha256, proof_artifact_id: proofArtifact, bundle: proof.bundle })),
  };
};

/**
 * What each Hosts check says it tested. Every Hosts job uploads a small proof
 * file naming the bundle artifact it downloaded, by id and sha256, with the
 * run and attempt it ran in. Proofs from an earlier attempt can sit beside
 * these under the same name, so each candidate is read, newest first, until
 * one belongs to this run, this attempt and this job. Both jobs must have
 * passed on, and named, one and the same artifact.
 */
const readHostProofs = ({ api, listed, run, attempt, commit, short }) => {
  const usable = (proof, name) => proof && typeof proof === "object" && proof.kind === BUNDLE_PROOF_KIND && proof.job === name &&
    proof.run_id === run.id && proof.run_attempt === attempt && Number.isInteger(proof.artifact?.id) && HEX64.test(String(proof.artifact?.sha256 ?? ""));
  const hosts = REQUIRED_JOBS.filter((name) => name.startsWith("Hosts (")).map((name) => {
    const wanted = bundleProofArtifactName(name);
    const candidates = listed
      .filter((candidate) => candidate?.name === wanted && !candidate.expired && candidate.workflow_run?.id === run.id)
      .sort((a, b) => (b.id ?? 0) - (a.id ?? 0));
    for (const candidate of candidates) {
      let proof = null;
      try {
        const file = readArtifactEntries(api(`actions/artifacts/${candidate.id}/zip`, { binary: true })).find((entry) => entry.name === BUNDLE_PROOF_FILE);
        proof = file ? JSON.parse(file.data.toString("utf8")) : null;
      } catch (error) {
        if (error instanceof InstallRefusal) throw error;
        continue;
      }
      if (usable(proof, name)) return { name, proof: { ...proof, artifact: { id: proof.artifact.id, sha256: proof.artifact.sha256 } }, proofArtifact: candidate.id };
    }
    return refuse("host-proof-missing", `The check "${name}" left no record of which bundle it tested in run ${run.id}, attempt ${attempt}, so the installer cannot show that the bundle it would install is the one that check proved.`);
  });
  for (const { name, proof } of hosts) {
    if (proof.outcome !== "PASS") refuse("host-proof-not-pass", `The record "${name}" left of the bundle it tested says ${proof.outcome ?? "nothing about passing"}, so that check did not pass on it.`);
    if (proof.commit !== commit) refuse("host-proof-wrong-commit", `The check "${name}" tested a bundle built from another commit (${String(proof.commit).slice(0, 12)}), not ${short}.`);
  }
  const [first, ...rest] = hosts;
  for (const other of rest) {
    if (other.proof.artifact.id !== first.proof.artifact.id || other.proof.artifact.sha256 !== first.proof.artifact.sha256 ||
        other.proof.bundle?.sha256 !== first.proof.bundle?.sha256 || other.proof.bundle?.payload_digest !== first.proof.bundle?.payload_digest) {
      refuse("host-proof-disagree", `The checks tested different bundles: "${first.name}" tested artifact ${first.proof.artifact.id} (sha256 ${first.proof.artifact.sha256}) and "${other.name}" tested artifact ${other.proof.artifact.id} (sha256 ${other.proof.artifact.sha256}). No one bundle was proved on both systems.`);
    }
  }
  return hosts;
};

const copyPath = (source, destination) => {
  const stat = fs.lstatSync(source);
  if (stat.isSymbolicLink()) throw new Error(`Refusing to copy a symbolic link: ${source}`);
  if (stat.isDirectory()) {
    fs.mkdirSync(destination, { recursive: true, mode: stat.mode & 0o777 });
    for (const entry of fs.readdirSync(source).sort()) copyPath(path.join(source, entry), path.join(destination, entry));
  } else {
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(source, destination);
    fs.chmodSync(destination, stat.mode & 0o777);
  }
};

/** The Cursor files the installer may change, so they can be put back exactly. */
const cursorTargets = (payloadRoot, retired = []) => {
  const skills = fs.readdirSync(path.join(payloadRoot, "skills"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(payloadRoot, "skills", entry.name, "SKILL.md")))
    .map((entry) => entry.name);
  return [
    ".cursor/hooks.json",
    ".cursor/hooks/super-outer-bridge.mjs",
    ...[...skills, ...retired].sort().map((name) => `.cursor/skills/${name}`),
    ".super-outer/cursor-runtime",
    ".super-outer/latest-cursor-install.json",
  ];
};

const backUp = ({ home, targets, directory }) => targets.map((relative, index) => {
  const target = path.join(home, relative);
  const existed = fs.existsSync(target);
  if (existed) copyPath(target, path.join(directory, String(index)));
  return { relative, existed, backup: String(index) };
});

const restore = ({ home, entries, directory }) => {
  for (const entry of [...entries].reverse()) {
    const target = path.join(home, entry.relative);
    fs.rmSync(target, { recursive: true, force: true });
    if (entry.existed) copyPath(path.join(directory, entry.backup), target);
  }
};

/** Cursor's own install receipts, one file per install, so the ones this install adds can be removed again. */
const cursorActivations = (home) => {
  const directory = path.join(home, ".super-outer", "cursor-activations");
  return fs.existsSync(directory) ? fs.readdirSync(directory).map((name) => path.join(directory, name)) : [];
};

const hostSummary = (report) => (report?.hosts ?? []).filter((host) => host.present).map((host) => ({
  host: host.host,
  name: host.name ?? HOST_NAMES[host.host],
  level: host.level ?? null,
  outcome: host.outcome,
  next_step: host.next_step ?? null,
  problems: (host.findings ?? []).map((finding) => finding.message),
}));

const nextSteps = (hosts) => [...new Set(hosts.flatMap((host) => host.outcome === "failed" ? host.problems : host.next_step ? [host.next_step] : []))];

/** Builds, saves and returns the receipt. One file, replaced on every install. */
export const writeInstallReceipt = ({ home, status, provenance, ref = null, commit = null, ci = null, version, payloadDigest, bundleSha256 = null, coreSha256 = null, retained = null, components = [], transaction = null, record = null, cursor = { installed: false }, report, previous = null, dirty = null, liveError = null }) => {
  const hosts = hostSummary(report);
  const steps = nextSteps(hosts);
  if (liveError) steps.push(`The live check did not finish (${liveError}), so the hooks are not proved to run. The install is in place. Run \`super-outer doctor --live\` to prove them.`);
  const receipt = {
    schema_version: "1.0.0",
    status,
    provenance,
    repository: REPOSITORY,
    ref,
    commit,
    ...(dirty === null ? {} : { uncommitted_changes: dirty }),
    ci,
    version,
    payload_digest: payloadDigest,
    bundle_sha256: bundleSha256,
    core_sha256: coreSha256,
    bundle: { retained },
    installed_at: new Date().toISOString(),
    components,
    transaction,
    record,
    cursor,
    doctor_mode: report?.mode ?? null,
    ...(liveError ? { live_check: { finished: false, error: liveError } } : {}),
    hosts,
    next_steps: steps,
    previous: previous ? { version: previous.version ?? null, commit: previous.commit ?? null, provenance: previous.provenance ?? null } : null,
  };
  writeJson(path.join(home, INSTALL_RECEIPT), receipt);
  return receipt;
};

const levelLine = (host) => {
  if (host.outcome === "pending-review") return `${host.name}: installed, pending your review. ${host.next_step}`;
  if (host.outcome === "failed") return `${host.name}: installed, but not proved. ${host.problems[0] ?? ""}`.trim();
  return `${host.name}: ${host.level}.`;
};

/** The receipt in plain English, for the person who ran the install. */
export const describeReceipt = (receipt, home) => {
  const lines = [];
  const headline = {
    installed: `Super-outer ${receipt.version} is installed.`,
    "pending-review": `Super-outer ${receipt.version} is installed, pending your review in Codex.`,
    "installed-unproved": `Super-outer ${receipt.version} is installed, but the hooks are not proved to run yet.`,
  }[receipt.status];
  lines.push(headline);
  if (receipt.provenance === "github-ci") {
    lines.push(`From ${receipt.ref} at commit ${receipt.commit.slice(0, 12)}, GitHub run ${receipt.ci.run_id} (attempt ${receipt.ci.run_attempt}): all ${receipt.ci.required_jobs.length} required checks passed.`);
    lines.push(`Payload digest ${receipt.payload_digest}. Bundle sha256 ${receipt.bundle_sha256}.`);
    if (receipt.ci.artifact_sha256) lines.push(`Installed from bundle artifact ${receipt.ci.artifact_id} (sha256 ${receipt.ci.artifact_sha256}), the one both Hosts checks tested.`);
  } else {
    lines.push(`From a local development build${receipt.commit ? ` at commit ${receipt.commit.slice(0, 12)}` : ""}, not from GitHub. No CI run stands behind it.`);
  }
  for (const host of receipt.hosts) lines.push(levelLine(host));
  for (const step of receipt.next_steps) if (!receipt.hosts.some((host) => levelLine(host).includes(step))) lines.push(`Next: ${step}`);
  lines.push(`Receipt: ${path.join(home, INSTALL_RECEIPT)}`);
  return lines;
};

const outcomeOf = (report) => report?.outcome === "pending-review" ? "pending-review" : report?.outcome === "ok" ? "installed" : "installed-unproved";
const exitOf = (status) => ({ installed: INSTALL_EXIT.ok, "pending-review": INSTALL_EXIT.pendingReview, "installed-unproved": INSTALL_EXIT.unproved })[status];

const resolveHome = (home) => {
  const selected = path.resolve(home ?? os.homedir());
  if (!fs.existsSync(selected)) refuse("home-missing", `The home folder does not exist: ${selected}`);
  return fs.realpathSync(selected);
};

const pruneRetained = (home, keep) => {
  const directory = path.join(home, RETAINED);
  if (!fs.existsSync(directory)) return;
  for (const name of fs.readdirSync(directory)) {
    if (!keep.includes(name)) fs.rmSync(path.join(directory, name), { recursive: true, force: true });
  }
};

const readLatest = (home) => readJsonOr(path.join(home, LATEST_RECORD), null);
const readRecord = (latest) => (latest?.directory ? readJsonOr(path.join(latest.directory, "record.json"), null) : null);

/**
 * Undoes one recorded install: Claude Code's and Codex's files through the
 * bundle's own rollback, then Cursor's files, then the receipt. Used by
 * `rollback`, and by an install that finds an earlier one was cut off.
 * `runtime` is the installer runtime of a verified bundle.
 */
const undoRecord = async ({ home, latest, record, runtime, bundleRoot }) => {
  const upgrade = record.developer_upgrade ?? (record.developer_upgrade_transaction ? { id: record.developer_upgrade_transaction, directory: null } : null);
  let core = null;
  if (upgrade) {
    const pointer = readJsonOr(path.join(home, DEVELOPER_UPGRADE_POINTER), null);
    const directory = upgrade.directory ?? (pointer?.id === upgrade.id ? pointer.directory : null);
    const transaction = directory ? readJsonOr(path.join(directory, "record.json"), null) : null;
    if (transaction?.status === "ACTIVE") {
      // Cut off part-way through Claude Code's and Codex's own install. Its backups were all taken before its first change.
      if (runtime.RECOVERS_NAMED_TRANSACTION !== true) throw new Error("The kept bundle cannot undo an install that was cut off part-way. Run `npm run setup:rollback` from a clone of the current version instead.");
      core = await runtime.rollbackDeveloperUpgrade({ home, bundleRoot, yes: true, transaction: { id: upgrade.id, directory } });
    } else if (!transaction || transaction.status === "COMPLETED") {
      if (pointer?.id !== upgrade.id) throw new Error("Another install ran after this one, so this rollback would undo the wrong thing. Nothing was changed.");
      core = await runtime.rollbackDeveloperUpgrade({ home, bundleRoot, yes: true });
    }
    // Any other status means that install already put its own files back.
  }
  restore({ home, entries: record.cursor?.targets ?? [], directory: path.join(latest.directory, "cursor-backup") });
  for (const file of cursorActivations(home)) if (!(record.cursor?.activations_before ?? []).includes(file)) fs.rmSync(file, { force: true });
  if (record.previous_receipt) writeJson(path.join(home, INSTALL_RECEIPT), record.previous_receipt);
  else fs.rmSync(path.join(home, INSTALL_RECEIPT), { force: true });
  writeJson(path.join(latest.directory, "record.json"), { ...record, status: "ROLLED_BACK", rolled_back_at: new Date().toISOString() });
  // An install that never finished, or changed only Cursor, was never the one in charge: the install before it is again.
  const earlier = record.previous_latest;
  if ((record.status === "STARTED" || !upgrade) && earlier && readRecord(earlier)?.status === "COMPLETED") writeJson(path.join(home, LATEST_RECORD), earlier);
  else writeJson(path.join(home, LATEST_RECORD), { ...latest, status: "ROLLED_BACK" });
  return { core, changedHosts: Boolean(upgrade) };
};

/**
 * Installs an already verified, already extracted bundle and reports on the
 * hosts. Shared by the GitHub path and the local-development path, so both
 * treat "pending your review" and a real failure the same way.
 *
 * The recovery record is written before the first change. The bundle's own
 * installer says when it has taken its backups and is about to change Claude
 * Code and Codex; Cursor's files are backed up at that same moment, and the
 * record, naming all of it, goes to disk with a pointer to it. Each later
 * change is added as it happens. So if this process dies anywhere after that,
 * `rollback` still finds every backup. `identity` names the verified bundle,
 * so that rollback can check the kept copy before running it.
 */
export const installVerifiedBundle = async ({ home, bundleRoot, components, doctor, live, project, payloadDigest, identity = null, log = () => {}, cursor = true, rollBackOnHostFault = true }) => {
  const runtime = await import(pathToFileURL(path.join(bundleRoot, "runtime", "developer-upgrade.mjs")).href);
  const payloadRoot = path.join(bundleRoot, "marketplace", "plugins", "super-outer");
  // An earlier install that was cut off is put back first, so this one starts from the state before it.
  const cutOff = readLatest(home);
  const cutOffRecord = readRecord(cutOff);
  if (cutOffRecord?.status === "STARTED") {
    log("An earlier install was interrupted before it finished. Putting back what it changed, then installing again…");
    await undoRecord({ home, latest: cutOff, record: cutOffRecord, runtime, bundleRoot });
  }
  // A local development build leaves Cursor to `npm run install:cursor`, as before.
  const cursorPresent = cursor && fs.existsSync(path.join(home, ".cursor"));
  const id = `${Date.now().toString(36)}-${crypto.randomBytes(5).toString("hex")}`;
  const recordDirectory = path.join(home, RECORDS, id);
  const recordFile = path.join(recordDirectory, "record.json");
  const previousLatest = readLatest(home);
  const record = {
    schema_version: "1.1.0", id, status: "STARTED", created_at: new Date().toISOString(),
    bundle: identity,
    developer_upgrade: null,
    developer_upgrade_transaction: null,
    previous_receipt: readJsonOr(path.join(home, INSTALL_RECEIPT), null),
    previous_latest: previousLatest,
    cursor: { present: cursorPresent, installed: false, targets: [], activations_before: [] },
  };
  let recorded = false;
  let cursorModule = null;
  const save = (status = record.status) => {
    record.status = status;
    writeJson(recordFile, record);
    if (!recorded || status !== "STARTED") writeJson(path.join(home, LATEST_RECORD), { schema_version: "1.0.0", id, directory: recordDirectory, status });
    recorded = true;
  };
  /** Called before the first change: backs Cursor's files up and puts the record on disk. `transaction` names Claude Code's and Codex's backups. */
  const begin = async (transaction) => {
    if (cursorPresent && !cursorModule) {
      cursorModule = await import(pathToFileURL(path.join(payloadRoot, "scripts", "install-cursor.mjs")).href);
      record.cursor.activations_before = cursorActivations(home);
      record.cursor.targets = backUp({ home, targets: cursorTargets(payloadRoot, cursorModule.RETIRED_SKILLS ?? []), directory: path.join(recordDirectory, "cursor-backup") });
    }
    if (transaction) {
      record.developer_upgrade = { id: transaction.id, directory: transaction.directory };
      record.developer_upgrade_transaction = transaction.id;
    }
    save();
  };
  /** This install left nothing for its own record to undo: the earlier record is in charge again. */
  const forget = () => {
    fs.rmSync(recordDirectory, { recursive: true, force: true });
    if (!recorded) return;
    if (previousLatest) writeJson(path.join(home, LATEST_RECORD), previousLatest);
    else fs.rmSync(path.join(home, LATEST_RECORD), { force: true });
  };
  const undoCursor = () => {
    if (!cursorModule) return;
    restore({ home, entries: record.cursor.targets, directory: path.join(recordDirectory, "cursor-backup") });
    for (const file of cursorActivations(home)) if (!record.cursor.activations_before.includes(file)) fs.rmSync(file, { force: true });
  };
  // The version being installed goes with its digest: the receipt on disk still describes the version before.
  const runDoctorFor = (mode) => doctor({ home, mode, project, expectedDigest: payloadDigest, expectedVersion: runtime.VERSION });
  let staticReport = null;
  let cursorFailure = null;
  let result;
  try {
    result = await runtime.installDeveloperUpgrade({
      home,
      bundleRoot,
      yes: true,
      components,
      // Every backup is taken and nothing is changed yet: the record goes to disk now.
      onTransaction: begin,
      // Runs after Claude Code and Codex have installed and verified. A failure here undoes them too.
      hostCheck: async () => {
        if (cursorPresent) {
          await begin(null);
          try {
            cursorModule.installCursorHooks({ home });
            record.cursor.installed = true;
            save();
          } catch (error) {
            cursorFailure = `Cursor could not be installed into (${firstLine(error.message)}).`;
            return { outcome: "failed", reason: cursorFailure };
          }
        }
        staticReport = await runDoctorFor("static");
        // A local development build is the developer's own experiment: a fault is reported, not undone.
        if (rollBackOnHostFault && (staticReport.outcome === "failed" || staticReport.outcome === "no-host")) {
          const problems = hostSummary(staticReport).flatMap((host) => host.problems);
          return { outcome: "failed", reason: problems[0] ?? staticReport.summary ?? "doctor found a fault" };
        }
        return { outcome: staticReport.outcome === "pending-review" ? "pending-review" : "ok" };
      },
    });
  } catch (error) {
    // The runtime has already put Claude Code and Codex back. Cursor is put back here.
    undoCursor();
    forget();
    return { rolledBack: true, reason: error.message };
  }
  // Claude Code and Codex were already on this version, so nothing of theirs was undone; a half-made Cursor install still is.
  if (cursorFailure) {
    undoCursor();
    forget();
    return { rolledBack: true, reason: cursorFailure };
  }
  // A bundle built before the runtime announced its backups: they are read from the runtime's own pointer instead.
  if (!result.idempotent && !record.developer_upgrade) {
    const pointer = readJsonOr(path.join(home, DEVELOPER_UPGRADE_POINTER), null);
    if (pointer?.id) {
      record.developer_upgrade = { id: pointer.id, directory: pointer.directory ?? null };
      record.developer_upgrade_transaction = pointer.id;
    }
    save();
  }
  let report = staticReport;
  let liveError = null;
  if (live && staticReport?.outcome !== "failed") {
    log("Sending one small real prompt per host to prove the hooks run…");
    // The hosts are installed and recorded. A check that throws is a check that did not finish, not a failed install.
    try { report = await runDoctorFor("live"); }
    catch (error) { liveError = firstLine(error?.message) || "the check stopped with an error"; }
  }
  let recordId = null;
  if (!result.idempotent) {
    save("COMPLETED");
    recordId = id;
  } else if (record.cursor.installed) {
    // Claude Code and Codex were already on this version and only Cursor changed. The record of the install
    // that put this version in place stays in charge; it takes Cursor's backup if it has none of its own.
    const earlier = readRecord(previousLatest);
    const current = readJsonOr(path.join(home, DEVELOPER_UPGRADE_POINTER), null);
    if (earlier?.status === "COMPLETED" && earlier.developer_upgrade_transaction && earlier.developer_upgrade_transaction === current?.id) {
      if (!(earlier.cursor?.targets?.length > 0)) {
        const kept = path.join(previousLatest.directory, "cursor-backup");
        fs.rmSync(kept, { recursive: true, force: true });
        if (fs.existsSync(path.join(recordDirectory, "cursor-backup"))) copyPath(path.join(recordDirectory, "cursor-backup"), kept);
        writeJson(path.join(previousLatest.directory, "record.json"), { ...earlier, cursor: { present: true, installed: true, targets: record.cursor.targets, activations_before: record.cursor.activations_before } });
      }
      forget();
      recordId = earlier.id;
    } else {
      save("COMPLETED");
      recordId = id;
    }
  } else forget();
  return { rolledBack: false, result, report, liveError, record: recordId, cursor: { installed: record.cursor.installed }, version: runtime.VERSION };
};

/**
 * The whole verified install. Returns `{ outcome, exit_code, reason, receipt }`.
 * Outcomes: installed, pending-review, installed-unproved, rolled-back, refused.
 * `gh`, `doctor` and `log` can be replaced, which is how the tests run it with
 * no network, no real host and no real profile.
 */
export const installFromGitHub = async ({
  ref,
  fromBundle,
  home: requestedHome,
  components,
  live = true,
  project = process.cwd(),
  env = process.env,
  gh = createGhRunner({ env }),
  doctor = (options) => runDoctor({ ...options, env }),
  repository = REPOSITORY,
  log = () => {},
} = {}) => {
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "so-github-install-")));
  try {
    if (fromBundle) {
      const built = readJsonOr(path.join(fromBundle, "PACKAGE-MANIFEST.json"), null)?.payload_commit;
      if (!HEX40.test(String(built ?? ""))) refuse("bundle-unknown-commit", "This package does not say which commit it was built from, so its checks cannot be looked up. Install with `npm run install:github -- --ref <branch-or-tag>` instead.");
      ref = built;
    }
    if (!ref || typeof ref !== "string") refuse("ref-missing", "Name the branch or tag to install: --ref <branch-or-tag>.");
    const home = resolveHome(requestedHome);
    log(`Checking ${ref} in ${repository} on GitHub…`);
    const verified = resolveVerifiedRun({ ref, gh, repository });
    const { api, commit } = verified;
    log(`${ref} is commit ${commit.slice(0, 12)}. GitHub run ${verified.run.id} (attempt ${verified.run.attempt}) passed all ${verified.required.length} required checks.`);
    log(`Both Hosts checks tested bundle artifact ${verified.artifact.id} (sha256 ${verified.artifact.sha256}). Downloading that one…`);
    const downloaded = path.join(scratch, "artifact");
    const archive = api(`actions/artifacts/${verified.artifact.id}/zip`, { binary: true });
    // The bytes received must be the bytes the Hosts checks downloaded, before anything is unpacked.
    const received = sha256Hex(archive);
    if (received !== verified.artifact.sha256) {
      refuse("artifact-digest-mismatch", `The bundle downloaded from GitHub is not the artifact the Hosts checks tested: it has sha256 ${received}, and they tested ${verified.artifact.sha256}. Nothing was installed.`);
    }
    try { extractArtifactZip({ archive, destination: downloaded }); }
    catch (error) {
      if (error instanceof BundleVerificationError) refuse(error.code, `The bundle downloaded from GitHub could not be unpacked: ${error.message}`);
      throw error;
    }
    // The run and the branch are read again after the download, so a re-run or a moved branch cannot slip in between.
    const now = api(`actions/runs/${verified.run.id}`);
    if ((now.run_attempt ?? 1) !== verified.run.attempt || now.status !== "completed") {
      refuse("stale-attempt", `The checks were re-run while this was installing (attempt ${verified.run.attempt} was checked; the run is now on attempt ${now.run_attempt ?? "unknown"}). Run this again when the re-run finishes.`);
    }
    const again = resolveRef({ api, ref, repository });
    if (again !== commit) refuse("ref-moved", `${ref} moved from ${commit.slice(0, 12)} to ${again.slice(0, 12)} while this was installing. Run this again to install the new commit.`);
    let bundle;
    try { bundle = verifyBundleArtifact({ directory: downloaded, expectedCommit: commit, expectedRepository: repository }); }
    catch (error) {
      if (error instanceof BundleVerificationError) refuse(error.code, `The bundle from GitHub was refused: ${error.message}`);
      throw error;
    }
    // What is inside must also be what the Hosts checks unpacked and tested.
    for (const host of verified.hosts) {
      if (host.bundle?.sha256 !== bundle.manifest.bundle.sha256 || host.bundle?.payload_digest !== bundle.manifest.payload_digest) {
        refuse("host-proof-bundle-mismatch", `The bundle downloaded from GitHub is not the bundle the Hosts checks tested: "${host.job}" tested bundle sha256 ${host.bundle?.sha256 ?? "unknown"}, and this one is ${bundle.manifest.bundle.sha256}. Nothing was installed.`);
      }
    }
    log("The bundle and the zip inside it match the manifest and what the Hosts checks tested. Installing…");
    // Only now does anything reach the home folder: the verified bundle is kept for an offline rollback.
    const previous = readJsonOr(path.join(home, INSTALL_RECEIPT), null);
    const retained = path.join(home, RETAINED, commit);
    fs.rmSync(retained, { recursive: true, force: true });
    copyPath(downloaded, retained);
    const bundleRoot = extractVerifiedBundle({ verified: bundle, destination: path.join(scratch, "bundle") });
    const identity = { commit, version: bundle.manifest.version, payload_digest: bundle.manifest.payload_digest, bundle_sha256: bundle.manifest.bundle.sha256, core_sha256: bundle.manifest.core.sha256, retained };
    const installed = await installVerifiedBundle({ home, bundleRoot, components, doctor, live, project, payloadDigest: bundle.manifest.payload_digest, identity, log });
    if (installed.rolledBack) {
      if (previous?.commit !== commit) fs.rmSync(retained, { recursive: true, force: true });
      if (fs.existsSync(path.join(home, RETAINED)) && fs.readdirSync(path.join(home, RETAINED)).length === 0) fs.rmSync(path.join(home, RETAINED), { recursive: true, force: true });
      log(`The install did not complete, and the previous state was put back: ${installed.reason}`);
      return { outcome: "rolled-back", exit_code: INSTALL_EXIT.failed, reason: installed.reason, receipt: null };
    }
    const status = installed.liveError ? "installed-unproved" : outcomeOf(installed.report);
    const receipt = writeInstallReceipt({
      home, status, provenance: "github-ci", ref, commit,
      ci: {
        run_id: verified.run.id, run_attempt: verified.run.attempt, run_url: verified.run.url, workflow: WORKFLOW_PATH, event: verified.run.event, required_jobs: verified.required,
        artifact_id: verified.artifact.id, artifact_sha256: verified.artifact.sha256,
        hosts_consumed: verified.hosts.map((host) => ({ job: host.job, artifact_id: host.artifact_id, artifact_sha256: host.artifact_sha256 })),
      },
      version: bundle.manifest.version,
      payloadDigest: bundle.manifest.payload_digest,
      bundleSha256: bundle.manifest.bundle.sha256,
      coreSha256: bundle.manifest.core.sha256,
      retained,
      components: installed.result.components ?? [],
      transaction: installed.result.transaction ?? previous?.transaction ?? null,
      record: installed.record ?? previous?.record ?? null,
      cursor: installed.cursor,
      report: installed.report,
      liveError: installed.liveError,
      previous: previous?.commit === commit ? previous.previous ?? null : previous,
    });
    pruneRetained(home, [commit, ...(receipt.previous?.commit ? [receipt.previous.commit] : [])]);
    for (const line of describeReceipt(receipt, home)) log(line);
    return { outcome: status, exit_code: exitOf(status), reason: receipt.next_steps[0] ?? null, receipt };
  } catch (error) {
    if (error instanceof InstallRefusal) {
      log(`Not installed. ${error.message}`);
      return { outcome: "refused", exit_code: INSTALL_EXIT.refused, code: error.code, reason: error.message, receipt: null };
    }
    throw error;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
};

/** What the install recorded about the bundle it kept: where it is and what it must hash to. Null for a local development install. */
const bundleIdentity = ({ record, receipt }) => {
  if (record?.bundle?.retained) return record.bundle;
  if (receipt?.provenance === "github-ci" && receipt.bundle?.retained) {
    return { retained: receipt.bundle.retained, commit: receipt.commit ?? null, version: receipt.version ?? null, payload_digest: receipt.payload_digest, bundle_sha256: receipt.bundle_sha256, core_sha256: receipt.core_sha256 };
  }
  return null;
};

/**
 * Checks the kept bundle before any code from it runs. Being consistent with
 * the manifest lying beside it is not enough, because both could have been
 * replaced together: its hashes must be the ones written down when the
 * install was made, in the recovery record and in the installation receipt.
 */
const verifyRetainedBundle = ({ identity, receipt, recordId }) => {
  const notInstalled = (what) => new Error(`The bundle kept for rollback is not the one that was installed: ${what}. Nothing from it was run. Run \`npm run setup:rollback\` from a clone instead.`);
  const verified = verifyBundleArtifact({ directory: identity.retained, expectedCommit: identity.commit ?? undefined, expectedRepository: null });
  const actual = { bundle_sha256: verified.manifest.bundle.sha256, core_sha256: verified.manifest.core.sha256, payload_digest: verified.manifest.payload_digest };
  const recorded = [["the recovery record", identity]];
  if (receipt?.provenance === "github-ci" && receipt.commit === identity.commit && (!recordId || receipt.record === recordId)) recorded.push(["the installation receipt", receipt]);
  for (const [where, expected] of recorded) {
    for (const [key, words] of [["bundle_sha256", "bundle sha256"], ["core_sha256", "core zip sha256"], ["payload_digest", "payload digest"]]) {
      if (!HEX64.test(String(expected[key] ?? ""))) throw notInstalled(`${where} does not say what its ${words} was, so the kept copy cannot be checked`);
      if (expected[key] !== actual[key]) throw notInstalled(`its ${words} is ${actual[key]}, and ${where} recorded ${expected[key]}`);
    }
  }
  return verified;
};

/**
 * The bundle kept on this machine by the latest GitHub install, checked against
 * its own manifest and against the hashes the installation receipt recorded,
 * then unpacked into `destination`. Null when the latest install was not from
 * GitHub or its bundle is gone. No network is used.
 */
export const retainedBundleRoot = ({ home, destination }) => {
  const receipt = readJsonOr(path.join(home, INSTALL_RECEIPT), null);
  const retained = receipt?.bundle?.retained;
  if (receipt?.provenance !== "github-ci" || !retained || !fs.existsSync(path.join(retained, BUNDLE_MANIFEST_NAME))) return null;
  const verified = verifyRetainedBundle({ identity: bundleIdentity({ record: null, receipt }), receipt: null });
  return { bundleRoot: extractVerifiedBundle({ verified, destination }), receipt, manifest: verified.manifest };
};

/** Whether the latest install left a recovery record that has not been rolled back: a finished install, or one that was cut off. */
export const hasRecoveryRecord = (home) => UNDOABLE.includes(readRecord(readLatest(home))?.status);

/**
 * Puts back what the latest verified install replaced, with no network: the
 * bundle kept on this machine is checked against its own manifest and against
 * the hashes recorded when the install was made, and its rollback is run, then
 * Cursor's files and the earlier receipt return. An install that was cut off
 * before it finished is undone the same way, from the record it wrote first.
 */
export const rollbackGitHubInstall = async ({ home: requestedHome, bundleRoot: givenBundleRoot, log = () => {} } = {}) => {
  const home = resolveHome(requestedHome);
  const latest = readLatest(home);
  const receipt = readJsonOr(path.join(home, INSTALL_RECEIPT), null);
  if (!latest) return { rolledBack: false, reason: "No verified install was found to roll back." };
  const record = readRecord(latest);
  if (!record || !UNDOABLE.includes(record.status)) return { rolledBack: false, reason: "The latest verified install was already rolled back." };
  const interrupted = record.status === "STARTED";
  // A local development install keeps no bundle; its caller builds one and passes it in.
  const identity = bundleIdentity({ record, receipt: interrupted ? null : receipt });
  if (!givenBundleRoot && (!identity || !fs.existsSync(path.join(identity.retained, BUNDLE_MANIFEST_NAME)))) {
    throw new Error("The verified bundle kept for rollback is missing. Run `npm run setup:rollback` from a clone instead.");
  }
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "so-github-rollback-")));
  try {
    const bundleRoot = givenBundleRoot ?? extractVerifiedBundle({ verified: verifyRetainedBundle({ identity, receipt: interrupted ? null : receipt, recordId: record.id }), destination: scratch });
    const runtime = await import(pathToFileURL(path.join(bundleRoot, "runtime", "developer-upgrade.mjs")).href);
    const undone = await undoRecord({ home, latest, record, runtime, bundleRoot });
    const version = record.bundle?.version ?? receipt?.version ?? "";
    if (interrupted) log(`The install of Super-outer ${version} that was cut off before it finished was undone, and the previous files were put back. Restart Claude Code, Codex and Cursor.`.replace("  ", " "));
    else if (!undone.changedHosts) log("Cursor's files from before the latest install were put back. Claude Code and Codex were not changed by that install, so they are as they were. Restart Cursor.");
    else log(`Super-outer ${version} was removed and the previous files were put back. Restart Claude Code, Codex and Cursor.`.replace("  ", " "));
    return { rolledBack: true, transaction: undone.core?.transaction ?? null, restoredReceipt: Boolean(record.previous_receipt), interrupted };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
};

const parseArguments = (argv) => {
  const options = { command: "install", live: true, json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    const next = () => {
      const given = argv[++index];
      if (given === undefined || given.startsWith("--")) throw new Error(`${value} needs a value.`);
      return given;
    };
    if (value === "rollback" || value === "--rollback") options.command = "rollback";
    else if (value === "--ref") options.ref = next();
    else if (value === "--from-bundle") options.fromBundle = next();
    else if (value === "--home") options.home = next();
    else if (value === "--components") options.components = next();
    else if (value === "--no-live") options.live = false;
    else if (value === "--json") options.json = true;
    else throw new Error(`Unknown option: ${value}. Use --ref <branch-or-tag>, --components <skills,mod|skills|mod|none>, --no-live, --home <directory>, --json, or rollback.`);
  }
  if (options.command === "install" && !options.ref && !options.fromBundle) throw new Error("Name the branch or tag to install: npm run install:github -- --ref <branch-or-tag>");
  return options;
};

/** The command line. Returns the exit code. */
export const installFromGitHubCommand = async (argv, { stdout = process.stdout, stderr = process.stderr, env = process.env, cwd = process.cwd() } = {}) => {
  let options;
  try { options = parseArguments(argv); }
  catch (error) { stderr.write(`${error.message}\n`); return INSTALL_EXIT.usage; }
  const log = options.json ? () => {} : (line) => stdout.write(`${line}\n`);
  try {
    if (options.command === "rollback") {
      let rolled = await rollbackGitHubInstall({ home: options.home, log });
      // An install made before 6.8 left no verified-install record. The package's own rollback still undoes it.
      if (!rolled.rolledBack && options.fromBundle && !hasRecoveryRecord(resolveHome(options.home))) {
        const runtime = await import(pathToFileURL(path.join(options.fromBundle, "runtime", "developer-upgrade.mjs")).href);
        rolled = await runtime.rollbackDeveloperUpgrade({ home: options.home, bundleRoot: options.fromBundle, yes: true });
        if (rolled.rolledBack) log("The previous global agent configuration was restored.");
        else rolled = { ...rolled, reason: rolled.reason || "Nothing needed rolling back." };
      }
      if (options.json) stdout.write(`${JSON.stringify(rolled, null, 2)}\n`);
      else if (!rolled.rolledBack) stdout.write(`${rolled.reason}\n`);
      return INSTALL_EXIT.ok;
    }
    const result = await installFromGitHub({ ref: options.ref, fromBundle: options.fromBundle, home: options.home, components: options.components, live: options.live, env, project: cwd, log });
    if (options.json) stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return result.exit_code;
  } catch (error) {
    stderr.write(`${error.message}\n`);
    return INSTALL_EXIT.failed;
  }
};

const invokedDirectly = isMainModule(import.meta.url);

if (invokedDirectly) process.exitCode = await installFromGitHubCommand(process.argv.slice(2));
