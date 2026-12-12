/**
 * A stand-in for the `gh` command, for installer tests. It answers the
 * GitHub API routes the installer reads, from a state object a test can
 * change to stage each refusal. `state.after[route]` runs after a route is
 * served, so a test can move a branch or start a re-run in mid-install.
 *
 * The run also holds what each Hosts job uploads: a small proof file naming
 * the bundle artifact it tested by id and sha256. By default both proofs name
 * the one bundle artifact and whatever bytes `state.zip` holds when they are
 * read; `state.proofs[job]` overrides any field, and `state.zips[id]` gives
 * one artifact bytes of its own, which is how a re-run with two bundles of
 * the same name is staged.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import { crc32 } from "../../scripts/build-package.mjs";

export const REPOSITORY = "Shivak11/super-outer";
// The jobs of a CI run that proves a commit for install (7.0 lanes): three
// Required shards, three Release shards on each system and the two Hosts jobs.
export const REQUIRED = [
  "Required (1/3)", "Required (2/3)", "Required (3/3)",
  "Release (macos-latest, 1/3)", "Release (macos-latest, 2/3)", "Release (macos-latest, 3/3)",
  "Release (ubuntu-latest, 1/3)", "Release (ubuntu-latest, 2/3)", "Release (ubuntu-latest, 3/3)",
  "Hosts (macos-latest)", "Hosts (ubuntu-latest)",
];

export const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");

/** A zip of a folder's files, compressed the way GitHub compresses an artifact, or stored when `deflate` is false. */
export const zipFolder = (directory, options = {}) => zipEntries(
  fs.readdirSync(directory).sort().map((name) => ({ name, data: fs.readFileSync(path.join(directory, name)) })),
  options,
);

/** A zip of files held in memory: `[{ name, data }]`. */
export const zipEntries = (entries, { deflate = true } = {}) => {
  const local = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const body = deflate ? zlib.deflateRawSync(data) : data;
    const nameBytes = Buffer.from(name, "utf8");
    const header = Buffer.alloc(30 + nameBytes.length);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(deflate ? 8 : 0, 8);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(body.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(nameBytes.length, 26);
    nameBytes.copy(header, 30);
    const entry = Buffer.alloc(46 + nameBytes.length);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(deflate ? 8 : 0, 10);
    entry.writeUInt32LE(crc32(data), 16);
    entry.writeUInt32LE(body.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    nameBytes.copy(entry, 46);
    local.push(header, body);
    central.push(entry);
    offset += header.length + body.length;
  }
  const directoryBytes = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(directoryBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directoryBytes, end]);
};

export const fakeGh = ({ commit, ref = "fix/milestone-rectify", artifactDirectory }) => {
  const job = (name, extra = {}) => ({ name, status: "completed", conclusion: "success", run_attempt: 1, head_sha: commit, ...extra });
  const state = {
    refs: { [ref]: commit },
    runs: [{
      id: 9001, run_number: 77, run_attempt: 1, status: "completed", conclusion: "success", event: "push",
      path: ".github/workflows/ci.yml", head_sha: commit, head_branch: ref, created_at: "2026-11-29T08:00:00Z",
      html_url: `https://github.com/${REPOSITORY}/actions/runs/9001`,
      repository: { full_name: REPOSITORY }, head_repository: { full_name: REPOSITORY },
    }],
    jobs: [job("Bundle"), ...REQUIRED.map((name) => job(name)), job("Keyed lane gate"), job("Hosts with keys (optional)", { conclusion: "skipped" })],
    artifacts: [
      { id: 5001, name: "super-outer-bundle", expired: false, workflow_run: { id: 9001, head_sha: commit } },
      { id: 5002, name: "host-bundle-proof-macos-latest", proof: "Hosts (macos-latest)", expired: false, workflow_run: { id: 9001, head_sha: commit } },
      { id: 5003, name: "host-bundle-proof-ubuntu-latest", proof: "Hosts (ubuntu-latest)", expired: false, workflow_run: { id: 9001, head_sha: commit } },
    ],
    zip: zipFolder(artifactDirectory),
    zips: {},
    proofs: {},
    after: {},
    calls: [],
  };
  const manifest = JSON.parse(fs.readFileSync(path.join(artifactDirectory, "bundle-manifest.json"), "utf8"));
  /** What a Hosts job's proof file says, unless the test overrides a field. */
  const proofFor = (job) => {
    const override = state.proofs[job] ?? {};
    const base = {
      schema_version: "1.0.0",
      kind: "super-outer-host-bundle-proof",
      job,
      repository: REPOSITORY,
      run_id: 9001,
      run_attempt: 1,
      commit: manifest.payload_commit,
      artifact: { id: 5001, sha256: sha256(state.zips[5001] ?? state.zip) },
      bundle: { version: manifest.version, payload_digest: manifest.payload_digest, sha256: manifest.bundle.sha256, core_sha256: manifest.core.sha256 },
      outcome: "PASS",
      exit_code: 0,
    };
    return { ...base, ...override, artifact: { ...base.artifact, ...(override.artifact ?? {}) }, bundle: { ...base.bundle, ...(override.bundle ?? {}) } };
  };
  const json = (value) => ({ status: 0, stdout: JSON.stringify(value), stderr: "" });
  const notFound = { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };
  const gh = (args, { binary = false } = {}) => {
    state.calls.push(args.join(" "));
    if (args[0] !== "api") return { status: 1, stdout: "", stderr: `unexpected gh command: ${args.join(" ")}` };
    const route = args[1];
    const base = `repos/${REPOSITORY}/`;
    if (!route.startsWith(base)) return notFound;
    const rest = route.slice(base.length);
    const serve = (name, value) => {
      const answer = value;
      state.after[name]?.(state);
      return answer;
    };
    if (rest.startsWith("commits/")) {
      const asked = decodeURIComponent(rest.slice("commits/".length));
      return serve("commit", state.refs[asked] ? json({ sha: state.refs[asked] }) : notFound);
    }
    let match;
    if ((match = rest.match(/^actions\/runs\?head_sha=([a-f0-9]+)/))) {
      return serve("runs", json({ workflow_runs: state.runs.filter((run) => run.head_sha === match[1]) }));
    }
    if ((match = rest.match(/^actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs/))) return serve("jobs", json({ jobs: state.jobs }));
    if ((match = rest.match(/^actions\/runs\/(\d+)\/artifacts/))) return serve("artifacts", json({ artifacts: state.artifacts }));
    if ((match = rest.match(/^actions\/runs\/(\d+)$/))) {
      const run = state.runs.find((candidate) => String(candidate.id) === match[1]);
      return serve("run", run ? json(run) : notFound);
    }
    if ((match = rest.match(/^actions\/artifacts\/(\d+)\/zip$/))) {
      const artifact = state.artifacts.find((candidate) => String(candidate.id) === match[1]);
      if (!artifact || artifact.expired) return { status: 1, stdout: "", stderr: "gh: Artifact has expired (HTTP 410)" };
      if (artifact.proof) {
        const data = state.zips[artifact.id] ?? zipEntries([{ name: "host-bundle-proof.json", data: Buffer.from(`${JSON.stringify(proofFor(artifact.proof), null, 2)}\n`) }]);
        return serve("proof-zip", { status: 0, stdout: binary ? data : data.toString("latin1"), stderr: "" });
      }
      const data = state.zips[artifact.id] ?? state.zip;
      return serve("artifact-zip", { status: 0, stdout: binary ? data : data.toString("latin1"), stderr: "" });
    }
    return notFound;
  };
  return { gh, state, ref, commit };
};
