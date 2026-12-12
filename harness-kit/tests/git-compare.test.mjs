/**
 * lib/git-compare.mjs (DESIGN.md §3.6, §5.1, §6; planted faults G1, G2).
 * Real git runs only against local folders in temporary directories, with no
 * global or system git config; GitHub is the in-memory fake. No network.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";

import {
  HOST_ADDED_FILES, ciVerdict, compareInstalled, createGit, createGitHub, discoverInstalledCommit, firstParentChain, newestPassing,
  payloadDigestOfCommit, payloadDigestOfDir, relate, resolveRef,
} from "../lib/git-compare.mjs";
import { KitError } from "../lib/util.mjs";
import { createFakeWorld, pluginFiles } from "./helpers/fake-github.mjs";
import { createFakeGit } from "./helpers/fake-git.mjs";
import { writeFiles } from "./helpers/fake-host-cli.mjs";
import { cleanup, makeTempDir, makeTempHome } from "./helpers/tmp.mjs";
import { exampleConfig, repoFiles } from "./fixtures/install/rig.mjs";

after(cleanup);

const gitEnv = (home) => ({
  PATH: process.env.PATH, HOME: home, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.invalid",
  GIT_AUTHOR_DATE: "2026-12-11T00:00:00Z", GIT_COMMITTER_DATE: "2026-12-11T00:00:00Z",
});
const git = (cwd, env, ...args) => {
  const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
};

/** A real local repository with a plugin under plugin/, a symlink, and files outside the payload. */
function makeLocalRepo() {
  const home = makeTempDir("harness-kit-git-home-");
  const env = gitEnv(home);
  const repo = makeTempDir("harness-kit-git-repo-");
  git(repo, env, "init", "--quiet", "-b", "main");
  writeFiles(repo, {
    ...Object.fromEntries(Object.entries(pluginFiles({ name: "example", version: "1.0.0", skills: ["one", "two"] })).map(([file, content]) => [`plugin/${file}`, content])),
    "plugin/bin/run.sh": "#!/bin/sh\necho invented\n",
    "plugin/harness-kit/tests/skip.test.mjs": "// excluded\n",
    "README.md": "outside the payload\n",
  });
  fs.chmodSync(path.join(repo, "plugin/bin/run.sh"), 0o755);
  fs.symlinkSync("one/SKILL.md", path.join(repo, "plugin/skills/link.md"));
  git(repo, env, "add", "-A");
  git(repo, env, "commit", "--quiet", "-m", "v1");
  return { repo, env, sha: git(repo, env, "rev-parse", "HEAD") };
}

test("G1: the payload digest of a folder equals the digest of the same commit's tree listing; .in_use/ and .DS_Store are ignored", async () => {
  const { repo, env, sha } = makeLocalRepo();
  const include = ["**"];
  const exclude = ["harness-kit/tests/**"];
  const cache = createGit({ cacheDir: path.join(makeTempDir(), "cache.git"), transports: [{ kind: "ssh", url: repo }], env });
  await cache.fetch(sha);
  assert.equal(await cache.revParse(`${sha}^{commit}`), sha);

  const fromTree = await payloadDigestOfCommit({ git: cache, sha, root: "plugin", include, exclude });
  const extracted = await cache.archive(sha, "plugin", path.join(makeTempDir(), "tree"));
  const fromDir = payloadDigestOfDir({ dir: extracted, include, exclude });
  assert.equal(fromDir.digest, fromTree.digest);
  assert.equal(fromDir.files, fromTree.files);
  assert.ok(fromDir.entries.some((entry) => entry.path === "skills/link.md"), "a symlink counts, as its link text");
  assert.ok(!fromDir.entries.some((entry) => entry.path.startsWith("harness-kit/tests/")), "exclude globs apply");

  // An installed copy with the files hosts add hashes the same.
  fs.mkdirSync(path.join(extracted, ".in_use"), { recursive: true });
  fs.writeFileSync(path.join(extracted, ".in_use", "4242"), "pid");
  fs.writeFileSync(path.join(extracted, ".DS_Store"), "finder");
  fs.writeFileSync(path.join(extracted, "skills", "one", ".DS_Store"), "finder");
  assert.equal(payloadDigestOfDir({ dir: extracted, include, exclude }).digest, fromTree.digest);
  assert.deepEqual([...HOST_ADDED_FILES], [".in_use/**", "**/.DS_Store"]);

  // One changed byte changes it.
  fs.appendFileSync(path.join(extracted, "skills", "two", "SKILL.md"), "x");
  assert.notEqual(payloadDigestOfDir({ dir: extracted, include, exclude }).digest, fromTree.digest);
});

test("G1: GitHub's recursive tree gives the same digest as the files on disk (fake GitHub, same blob ids as git)", async () => {
  const config = exampleConfig();
  const world = createFakeWorld({ repo: config.github.repo });
  const files = repoFiles({ version: "1.0.0" });
  const sha = world.commit({ files });
  const dir = makeTempDir();
  writeFiles(dir, files);
  const { include, exclude, root } = config.install.payload;
  const fromApi = await payloadDigestOfCommit({ github: world.github(), repo: config.github.repo, sha, root, include, exclude });
  assert.equal(payloadDigestOfDir({ dir, include, exclude }).digest, fromApi.digest);
  // The real git blob id of the same bytes is the one the fake reports.
  const { repo, env, sha: realSha } = makeLocalRepo();
  const cache = createGit({ cacheDir: path.join(makeTempDir(), "c.git"), transports: [{ kind: "ssh", url: repo }], env });
  await cache.fetch(realSha);
  const listed = await cache.lsTree(realSha, "plugin");
  const manifest = listed.find((entry) => entry.path === ".claude-plugin/plugin.json");
  const onDisk = payloadDigestOfDir({ dir: path.join(repo, "plugin"), include: [".claude-plugin/plugin.json"] });
  assert.equal(onDisk.entries[0].blob, manifest.blob);
});

test("G2: compare API statuses identical/ahead/behind/diverged/404 map to equal/behind/ahead/diverged/unknown", async () => {
  const answers = { identical: "equal", ahead: "behind", behind: "ahead", diverged: "diverged" };
  const a = "a".repeat(40);
  const b = "b".repeat(40);
  for (const [status, expected] of Object.entries(answers)) {
    const github = { async get(route) { assert.equal(route, `repos/Owner/example/compare/${a}...${b}`); return { status }; } };
    assert.equal(await relate({ github, repo: "Owner/example", installed: a, target: b }), expected, status);
  }
  const missing = { async get() { throw new KitError("github-not-found", "HTTP 404"); } };
  assert.equal(await relate({ github: missing, repo: "Owner/example", installed: a, target: b }), "unknown");
  assert.equal(await relate({ github: missing, repo: "Owner/example", installed: null, target: b }), "unknown");
  assert.equal(await relate({ github: missing, repo: "Owner/example", installed: a, target: a }), "equal");
  const down = { async get() { throw new KitError("github-unreachable", "down"); } };
  await assert.rejects(relate({ github: down, repo: "Owner/example", installed: a, target: b }), { code: "github-unreachable" });
});

test("G2: relations over a real history (fake GitHub compare and fake cache clone ancestry agree)", async () => {
  const world = createFakeWorld({ repo: "Owner/example" });
  const base = world.commit({ files: { "a.txt": "1" } });
  const middle = world.commit({ files: { "a.txt": "2" } });
  const head = world.commit({ files: { "a.txt": "3" } });
  const side = world.commit({ files: { "a.txt": "side" }, parent: base, branch: "side" });
  const github = world.github();
  const fakeGit = createFakeGit(world);
  const cases = [[head, head, "equal"], [base, head, "behind"], [head, middle, "ahead"], [side, head, "diverged"], ["c".repeat(40), head, "unknown"]];
  for (const [installed, target, expected] of cases) {
    assert.equal(await relate({ github, repo: "Owner/example", installed, target }), expected, `api ${expected}`);
    assert.equal(await relate({ github, repo: "Owner/example", installed, target, backend: "git", git: fakeGit }), expected, `git ${expected}`);
  }
});

test("ciVerdict: a passed run names the run, attempt, jobs and CI minutes; failures carry their code", async () => {
  const config = exampleConfig();
  const world = createFakeWorld({ repo: config.github.repo, requiredJobs: config.ci.required_jobs });
  const sha = world.commit({ files: { "a.txt": "1" } });
  const github = world.github();
  assert.equal((await ciVerdict({ github, repo: config.github.repo, sha, ci: config.ci })).code, "no-run");
  world.passCI(sha);
  const verdict = await ciVerdict({ github, repo: config.github.repo, sha, ci: config.ci });
  assert.equal(verdict.passed, true);
  assert.equal(verdict.run.attempt, 1);
  assert.equal(verdict.jobs.length, 3);
  assert.equal(verdict.ci_minutes, 4.5);
  assert.deepEqual(verdict.jobs.map((job) => job.os), ["ubuntu-latest", "macos-latest", "ubuntu-latest"]);
  const other = world.commit({ files: { "a.txt": "2" } });
  world.addRun(other, { status: "in_progress", jobs: [] });
  assert.equal((await ciVerdict({ github, repo: config.github.repo, sha: other, ci: config.ci })).code, "pending");
  const planned = { ...config.ci, status: "planned" };
  const before = world.calls.length;
  assert.equal((await ciVerdict({ github, repo: config.github.repo, sha, ci: planned })).code, "ci-planned");
  assert.equal(world.calls.length, before, "a planned CI never asks GitHub");
});

test("newestPassing walks the first-parent chain and skips commits whose CI did not pass", async () => {
  const config = exampleConfig();
  const world = createFakeWorld({ repo: config.github.repo, requiredJobs: config.ci.required_jobs });
  const c1 = world.commit({ files: { "a.txt": "1" } });
  world.passCI(c1);
  const c2 = world.commit({ files: { "a.txt": "2" } });
  world.failCI(c2);
  const c3 = world.commit({ files: { "a.txt": "3" } });
  const found = await newestPassing({ github: world.github(), repo: config.github.repo, branch: "main", ci: config.ci, maxCommits: 10 });
  assert.equal(found.head, c3);
  assert.equal(found.target.sha, c1);
  assert.deepEqual(found.checked.map((item) => item.code), ["no-run", "failed-job", "passed"]);
  const none = await newestPassing({ github: world.github(), repo: config.github.repo, branch: "main", ci: config.ci, maxCommits: 2 });
  assert.equal(none.target, null);
});

test("discoverInstalledCommit finds the commit whose payload digest matches, or null", async () => {
  const config = exampleConfig();
  const world = createFakeWorld({ repo: config.github.repo });
  const shas = ["1.0.0", "1.0.1", "1.0.2", "1.0.3", "1.0.4"].map((version) => world.commit({ files: repoFiles({ version }) }));
  const dir = makeTempDir();
  writeFiles(dir, repoFiles({ version: "1.0.1" }));
  const { root, include, exclude } = config.install.payload;
  const digest = payloadDigestOfDir({ dir, include, exclude }).digest;
  const github = world.github();
  assert.equal(await discoverInstalledCommit({ github, repo: config.github.repo, branch: "main", digest, root, include, exclude }), shas[1]);
  fs.appendFileSync(path.join(dir, "skills", "one", "SKILL.md"), "local edit");
  const changed = payloadDigestOfDir({ dir, include, exclude }).digest;
  assert.equal(await discoverInstalledCommit({ github, repo: config.github.repo, branch: "main", digest: changed, root, include, exclude }), null);
});

test("compareInstalled: behind, no-ci-pass, offline and digest discovery", async () => {
  const config = exampleConfig();
  const world = createFakeWorld({ repo: config.github.repo, requiredJobs: config.ci.required_jobs });
  const v1 = world.commit({ files: repoFiles({ version: "1.0.0" }) });
  world.passCI(v1);
  const v2 = world.commit({ files: repoFiles({ version: "1.1.0" }) });
  world.passCI(v2);
  const probes = { github: world.github() };
  const behind = await compareInstalled({ config, installed: { commit: v1, version: "1.0.0", source: "receipt" }, probes });
  assert.equal(behind.relation, "behind");
  assert.equal(behind.target.sha, v2);
  assert.equal(behind.target.version, "1.1.0");
  const dir = makeTempDir();
  writeFiles(dir, repoFiles({ version: "1.0.0" }));
  const digest = payloadDigestOfDir({ dir, ...config.install.payload }).digest;
  const discovered = await compareInstalled({ config, installed: { commit: null, digest }, probes });
  assert.equal(discovered.relation, "behind");
  assert.deepEqual(discovered.installed, { commit: v1, version: null, source: "digest-match" });
  world.commit({ files: repoFiles({ version: "1.2.0" }) });
  const noPass = await compareInstalled({ config: exampleConfig((c) => { c.self_update.max_commits = 1; }), installed: { commit: v1 }, probes });
  assert.equal(noPass.relation, "no-ci-pass");
  world.offline = true;
  assert.equal((await compareInstalled({ config, installed: { commit: v1 }, probes })).relation, "offline");
});

test("createGitHub reads the account's token with environment tokens removed and hands it to gh api only", async () => {
  const calls = [];
  const run = (command, args, options) => {
    calls.push({ command, args, env: options.env });
    if (args[0] === "auth") return { status: 0, stdout: "gho_inventedtokenvalue0000000000\n", stderr: "" };
    if (args.includes("repos/Owner/example/commits/main")) return { status: 0, stdout: JSON.stringify({ sha: "d".repeat(40) }), stderr: "" };
    return { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };
  };
  const github = createGitHub({ account: "Owner", env: { PATH: "/usr/bin", GH_TOKEN: "env-token-must-not-be-used", GITHUB_TOKEN: "other" }, run });
  assert.equal(await resolveRef({ github, repo: "Owner/example", ref: "main" }), "d".repeat(40));
  const lookup = calls.find((call) => call.args[0] === "auth");
  assert.deepEqual(lookup.args, ["auth", "token", "--hostname", "github.com", "--user", "Owner"]);
  assert.equal(lookup.env.GH_TOKEN, undefined);
  assert.equal(lookup.env.GITHUB_TOKEN, undefined);
  const api = calls.find((call) => call.args[0] === "api");
  assert.equal(api.env.GH_TOKEN, "gho_inventedtokenvalue0000000000");
  assert.equal(api.env.GITHUB_TOKEN, undefined);
  await assert.rejects(resolveRef({ github, repo: "Owner/example", ref: "nope" }), { code: "ref-not-found" });
  const missing = createGitHub({ account: "Owner", env: {}, run: () => ({ error: Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" }) }) });
  await assert.rejects(missing.get("repos/Owner/example"), { code: "gh-missing" });
  const noAccount = createGitHub({ account: "Owner", env: {}, run: () => ({ status: 1, stdout: "", stderr: "no account" }) });
  await assert.rejects(noAccount.get("repos/Owner/example"), { code: "gh-account" });
});

test("createGit tries transports in order, never prompts, and passes the token only to the https-gh child", async () => {
  const { repo, env, sha } = makeLocalRepo();
  const seen = [];
  const run = (command, args, options) => {
    seen.push({ command, args, env: options.env });
    return spawnSync(command, args, options);
  };
  const tmp = makeTempHome();
  const cache = createGit({
    cacheDir: path.join(tmp.home, "cache.git"),
    transports: [{ kind: "ssh", url: path.join(tmp.home, "no-such-repo") }, { kind: "https-gh", url: repo }],
    env: { ...env, GH_TOKEN: "ambient" }, run, token: () => "invented-https-token",
  });
  assert.deepEqual(await cache.fetch(sha), { transport: "https-gh" });
  const fetches = seen.filter((call) => call.args.includes("fetch"));
  assert.equal(fetches.length, 2);
  assert.equal(fetches[0].env.GIT_SSH_COMMAND, "ssh -o BatchMode=yes -o ConnectTimeout=15");
  assert.equal(fetches[0].env.GH_TOKEN, undefined, "the ssh child gets no token");
  assert.equal(fetches[0].env.GIT_TERMINAL_PROMPT, "0");
  assert.equal(fetches[1].env.GH_TOKEN, "invented-https-token");
  assert.ok(fetches[1].args.includes("credential.helper=!gh auth git-credential"));
  assert.equal(await cache.isAncestor(sha, sha), true);
  const broken = createGit({ cacheDir: path.join(tmp.home, "c2.git"), transports: [{ kind: "ssh", url: path.join(tmp.home, "missing") }], env });
  await assert.rejects(broken.fetch(sha), { code: "fetch-failed" });
});

// ---------------------------------------------------------------------------
// Review fixes B2-4 and B2-N5

/** main: m1 (CI passed), then a merge m2 that brings `prCommits` commits from a pull request branch, with m2's CI failed. */
function mergeWorld(config, prCommits) {
  const world = createFakeWorld({ repo: config.github.repo, requiredJobs: config.ci.required_jobs });
  const m1 = world.commit({ files: { "a.txt": "m1" }, message: "m1" });
  world.passCI(m1);
  let tip = m1;
  for (let index = 1; index <= prCommits; index += 1) tip = world.commit({ files: { "a.txt": `pr ${index}` }, parent: tip, branch: "pr", message: `pr ${index}` });
  const m2 = world.commit({ files: { "a.txt": "m2" }, parents: [m1, tip], message: "merge pr" });
  world.failCI(m2);
  return { world, m1, m2 };
}

test("B2-4: newestPassing reaches past a merge that brings more commits than max_commits (listing of 100, not max_commits)", async () => {
  const config = exampleConfig();
  const { world, m1, m2 } = mergeWorld(config, 9);
  const found = await newestPassing({ github: world.github(), repo: config.github.repo, branch: "main", ci: config.ci, maxCommits: 10 });
  assert.equal(found.target?.sha, m1, "the older merge that passed is found");
  assert.deepEqual(found.checked.map((item) => [item.sha, item.code]), [[m2, "failed-job"], [m1, "passed"]]);
  assert.ok(world.calls.includes(`repos/${config.github.repo}/commits?sha=main&per_page=100`), world.calls.join("\n"));
});

test("B2-4: the first-parent walk asks for a parent by sha when a merge pushes it out of the 100-commit listing", async () => {
  const config = exampleConfig();
  const { world, m1, m2 } = mergeWorld(config, 120);
  const github = world.github();
  const chain = await firstParentChain({ github, repo: config.github.repo, branch: "main", limit: 10 });
  assert.deepEqual(chain.map((commit) => commit.sha), [m2, m1], "m2 then its first parent m1; the root ends the chain");
  assert.ok(world.calls.includes(`repos/${config.github.repo}/commits/${m1}`), "m1 was asked for by sha");
  const found = await newestPassing({ github, repo: config.github.repo, branch: "main", ci: config.ci, maxCommits: 10 });
  assert.equal(found.target?.sha, m1);
  const cmp = await compareInstalled({ config, installed: { commit: m1, version: null, source: "receipt" }, probes: { github } });
  assert.deepEqual([cmp.relation, cmp.cause], ["equal", null]);
});

test("B2-N5: with github.compare \"git\" and no git probe, compareInstalled relates through the plugin's cache clone", async () => {
  const { repo, env } = makeLocalRepo();
  const run = (...args) => {
    const result = spawnSync("git", args, { cwd: repo, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const older = run("rev-parse", "HEAD");
  fs.appendFileSync(path.join(repo, "README.md"), "more\n");
  run("commit", "--quiet", "-am", "v2");
  const newer = run("rev-parse", "HEAD");
  const config = exampleConfig((c) => { c.github.compare = "git"; c.github.fetch = ["ssh"]; c.github.ssh_url = repo; });
  const routes = [];
  const github = {
    async get(route) {
      routes.push(route);
      if (route.startsWith(`repos/${config.github.repo}/commits?`)) return [{ sha: newer, parents: [{ sha: older }] }, { sha: older, parents: [] }];
      if (route.startsWith(`repos/${config.github.repo}/actions/runs?head_sha=${newer}`)) {
        return { workflow_runs: [{ id: 7, head_sha: newer, path: `${config.ci.workflow_path}@refs/heads/main`, event: "push", status: "completed", run_attempt: 1, run_number: 1, repository: { full_name: config.github.repo }, head_repository: { full_name: config.github.repo } }] };
      }
      if (route.startsWith(`repos/${config.github.repo}/actions/runs/7/attempts/1/jobs`)) return { jobs: config.ci.required_jobs.map((name) => ({ name, status: "completed", conclusion: "success", run_attempt: 1 })) };
      throw new KitError("github-not-found", `fake: nothing at ${route}`);
    },
  };
  const tmp = makeTempHome();
  const cmp = await compareInstalled({ config, installed: { commit: older, version: "1.0.0", source: "receipt" }, env: { ...env, HARNESS_KIT_DATA_HOME: tmp.dataHome }, probes: { github } });
  assert.deepEqual([cmp.relation, cmp.cause], ["behind", null]);
  assert.equal(cmp.target.sha, newer);
  assert.ok(!routes.some((route) => route.includes("/compare/")), "the compare API was not used");
  assert.ok(fs.existsSync(path.join(tmp.dataHome, "harness-kit", "cache", "example.git", "HEAD")), "the cache clone was made under the kit's data folder");
});

test("B2-3: compareInstalled names the cause: gh missing or not signed in is offline with that cause; a GitHub refusal is unknown with its own", async () => {
  const config = exampleConfig();
  const throwing = (code) => ({ async get() { throw new KitError(code, `invented ${code}`); } });
  for (const [code, relation] of [["gh-account", "offline"], ["gh-missing", "offline"], ["github-unreachable", "offline"], ["github-not-found", "unknown"]]) {
    const cmp = await compareInstalled({ config, installed: { commit: "a".repeat(40) }, probes: { github: throwing(code) } });
    assert.deepEqual([cmp.relation, cmp.cause], [relation, code], code);
    assert.match(cmp.reason, new RegExp(`invented ${code}`));
  }
  const world = createFakeWorld({ repo: config.github.repo, requiredJobs: config.ci.required_jobs });
  const v1 = world.commit({ files: repoFiles({ version: "1.0.0" }) });
  world.passCI(v1);
  const stranger = await compareInstalled({ config, installed: { commit: "c".repeat(40) }, probes: { github: world.github() } });
  assert.deepEqual([stranger.relation, stranger.cause], ["unknown", "commit-unknown-to-github"]);
  const noMatch = await compareInstalled({ config, installed: { commit: null, digest: "d".repeat(64) }, probes: { github: world.github() } });
  assert.deepEqual([noMatch.relation, noMatch.cause], ["unknown", "no-digest-match"]);
});
