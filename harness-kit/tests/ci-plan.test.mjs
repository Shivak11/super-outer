/**
 * lib/ci-plan.mjs (DESIGN.md §3.15, §10; planted faults P1–P6 in §13).
 *
 * Diffs come from real git in temporary repos, with no global or system git
 * config and no network. Test and lint commands never run: a fake `run`
 * records them and answers with a chosen status.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { loadConfig } from "../lib/config.mjs";
import { changedPaths, expandGlobs, formatElapsed, planRequired, runLane, selectTests, selectedArgv } from "../lib/ci-plan.mjs";
import { cleanup, makeTempDir, makeTempHome } from "./helpers/tmp.mjs";

after(cleanup);

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "configs");
const ZERO = "0".repeat(40);

/** Files of an invented repo laid out for the super-writer draft's test map. */
const BASE_FILES = {
  "package.json": "{\"name\":\"example\"}\n",
  "README.md": "# Example\n",
  "docs/notes.md": "notes\n",
  "src/util.mjs": "export const util = 1;\n",
  "src/router.mjs": "export const route = 1;\n",
  "src/review.mjs": "export const review = 1;\n",
  "agents/reader.md": "a reader agent, invented for the test\n",
  "hooks/start.mjs": "export const hook = 1;\n",
  "harness-kit/VERSION": "1.0.0\n",
  "harness-kit/tests/kit.test.mjs": "// kit test\n",
  "tests/boundary.review.test.mjs": "// boundary\n",
  "tests/router.test.mjs": "// router\n",
  "tests/classifier.test.mjs": "// classifier\n",
  "tests/review.test.mjs": "// review\n",
  "tests/reader-question.test.mjs": "// reader question\n",
};

function makeRepo({ configure, files = {} } = {}) {
  const { home } = makeTempHome();
  const root = makeTempDir("kit-ci-repo-");
  const env = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: home,
    LC_ALL: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "kit test", GIT_AUTHOR_EMAIL: "kit-test@example.invalid", GIT_AUTHOR_DATE: "2026-12-11T00:00:00Z",
    GIT_COMMITTER_NAME: "kit test", GIT_COMMITTER_EMAIL: "kit-test@example.invalid", GIT_COMMITTER_DATE: "2026-12-11T00:00:00Z",
  };
  const run = (command, args, options = {}) => spawnSync(command, args, { ...options, env });
  const git = (...args) => {
    const result = run("git", args, { cwd: root, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };
  const write = (files) => {
    for (const [relative, text] of Object.entries(files)) {
      const file = path.join(root, relative);
      if (text === null) { fs.rmSync(file); continue; }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    }
  };
  const commit = (message) => { git("add", "-A"); git("commit", "-q", "--allow-empty", "-m", message); return git("rev-parse", "HEAD"); };

  const raw = JSON.parse(fs.readFileSync(path.join(FIXTURES, "super-writer.kit.config.json"), "utf8"));
  raw.ci.commands.lint = "node scripts/lint.mjs --check";
  configure?.(raw);
  git("init", "-q", "-b", "main");
  write({ ...BASE_FILES, ...files, "kit.config.json": `${JSON.stringify(raw, null, 2)}\n` });
  const base = commit("base");
  git("update-ref", "refs/remotes/origin/main", base);
  const config = loadConfig({ file: path.join(root, "kit.config.json"), env: { HOME: home } });
  /** A commit on its own branch from `base` with these file changes; returns its sha. */
  const change = (files, { branch = `change-${Math.random().toString(16).slice(2)}`, from = base } = {}) => {
    git("checkout", "-q", "-B", branch, from);
    write(files);
    return commit(branch);
  };
  return { root, env, run, git, base, config, change };
}

const select = (repo, head, base = repo.base) => {
  const changed = changedPaths({ root: repo.root, base, head, defaultBranch: "main", run: repo.run });
  return { changed, selection: selectTests({ paths: changed.paths, ci: repo.config.ci, root: repo.root }) };
};

test("P1 a changed path selects its group plus the always groups, and only their existing test files", () => {
  const repo = makeRepo();
  const head = repo.change({ "src/router.mjs": "export const route = 2;\n" });
  const { changed, selection } = select(repo, head);
  assert.deepEqual(changed, { paths: ["src/router.mjs"], base_used: repo.base, reason: "base" });
  assert.equal(selection.all, false);
  assert.deepEqual(selection.groups, ["kit", "boundary", "router"]);
  assert.deepEqual(selection.files, ["harness-kit/tests/kit.test.mjs", "tests/boundary.review.test.mjs", "tests/classifier.test.mjs", "tests/router.test.mjs"]);
  assert.deepEqual(selection.warnings, []);
});

test("P2 a shared-core path runs every test", () => {
  const repo = makeRepo();
  const { selection } = select(repo, repo.change({ "package.json": "{\"name\":\"example\",\"version\":\"2.0.0\"}\n", "src/router.mjs": "x\n" }));
  assert.equal(selection.all, true);
  assert.equal(selection.reason, "shared-core:package.json");
  assert.deepEqual(selection.files, []);
  assert.deepEqual(selection.groups, Object.keys(repo.config.ci.test_groups));
});

test("P3 a path no group claims runs every test", () => {
  const repo = makeRepo();
  const { selection } = select(repo, repo.change({ "src/brand-new.mjs": "export const fresh = 1;\n" }));
  assert.equal(selection.all, true);
  assert.equal(selection.reason, "unmapped:src/brand-new.mjs");
});

test("P4 a changed test file selects its own group", () => {
  const repo = makeRepo();
  const { changed, selection } = select(repo, repo.change({ "tests/review.test.mjs": "// review, changed\n" }));
  assert.deepEqual(changed.paths, ["tests/review.test.mjs"]);
  assert.equal(selection.all, false);
  assert.deepEqual(selection.groups, ["kit", "boundary", "review"]);
  assert.ok(selection.files.includes("tests/review.test.mjs") && selection.files.includes("tests/reader-question.test.mjs"));
  assert.ok(!selection.files.includes("tests/router.test.mjs"));
});

test("P5 base all zeros, missing or unknown falls back to merge-base with origin/<branch>; when that fails too, every test runs", () => {
  const repo = makeRepo();
  repo.change({ "docs/notes.md": "main moved on\n" }, { branch: "main" });
  repo.git("update-ref", "refs/remotes/origin/main", "main");
  const mainHead = repo.git("rev-parse", "main");
  const head = repo.change({ "src/router.mjs": "export const route = 3;\n" }, { from: mainHead });
  for (const [base, why] of [[ZERO, "base-zero"], ["", "base-missing"], [undefined, "base-missing"], ["1234567890abcdef1234567890abcdef12345678", "base-not-in-history"]]) {
    const changed = changedPaths({ root: repo.root, base, head, defaultBranch: "main", run: repo.run });
    assert.equal(changed.base_used, mainHead, why);
    assert.deepEqual(changed.paths, ["src/router.mjs"], why);
    assert.equal(changed.reason, `${why}; merge-base with origin/main`);
  }
  repo.git("update-ref", "-d", "refs/remotes/origin/main");
  const lost = changedPaths({ root: repo.root, base: ZERO, head, defaultBranch: "main", run: repo.run });
  assert.equal(lost.paths, null);
  assert.match(lost.reason, /^base-zero; merge-base with origin\/main failed$/);
  const selection = selectTests({ paths: lost.paths, ci: repo.config.ci, root: repo.root });
  assert.equal(selection.all, true);
  assert.equal(selection.reason, "no-diff");
  const unknownHead = changedPaths({ root: repo.root, base: repo.base, head: "f".repeat(40), defaultBranch: "main", run: repo.run });
  assert.equal(unknownHead.paths, null);
  assert.match(unknownHead.reason, /^head-unknown:/);
  const failingGit = () => ({ status: 128, stdout: "", stderr: "fatal" });
  assert.equal(changedPaths({ root: repo.root, base: repo.base, head: "HEAD", run: failingGit }).paths, null);
});

test("P6 a selected group whose tests match no file runs every test, with a warning naming it", () => {
  const repo = makeRepo();
  const { selection } = select(repo, repo.change({ "hooks/start.mjs": "export const hook = 2;\n" }));
  assert.equal(selection.all, true);
  assert.equal(selection.reason, "empty-group:hooks");
  assert.equal(selection.warnings.length, 1);
  assert.match(selection.warnings[0], /Test group hooks was selected but its tests \(tests\/hooks\.test\.mjs\) match no file/);
});

test("ignored paths select nothing beyond the always groups; renames count both paths; deletions count theirs", () => {
  const repo = makeRepo();
  const docs = select(repo, repo.change({ "docs/notes.md": "more notes\n", "README.md": "# Example 2\n" }));
  assert.equal(docs.selection.all, false);
  assert.deepEqual(docs.selection.groups, ["kit", "boundary"]);
  repo.git("checkout", "-q", "-B", "rename", repo.base);
  repo.git("mv", "agents/reader.md", "agents/reader-2.md");
  repo.git("rm", "-q", "src/review.mjs");
  repo.git("commit", "-q", "-m", "rename and delete");
  const moved = changedPaths({ root: repo.root, base: repo.base, head: "HEAD", defaultBranch: "main", run: repo.run });
  assert.deepEqual(moved.paths, ["agents/reader-2.md", "agents/reader.md", "src/review.mjs"]);
  const selection = selectTests({ paths: moved.paths, ci: repo.config.ci, root: repo.root });
  assert.deepEqual(selection.groups, ["kit", "boundary", "review"]);
  const none = select(repo, repo.base);
  assert.deepEqual(none.changed.paths, []);
  assert.deepEqual(none.selection.groups, ["kit", "boundary"]);
});

test("expandGlobs: wildcard and literal globs, never outside the root, never .git or node_modules", () => {
  const root = makeTempDir("kit-globs-");
  for (const relative of ["tests/a.test.mjs", "tests/deep/b.test.mjs", "node_modules/x/tests/c.test.mjs", "pkg/tests/d.test.mjs", "README.md"]) {
    fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    fs.writeFileSync(path.join(root, relative), "x");
  }
  assert.deepEqual(expandGlobs({ root, globs: ["tests/*.test.mjs"] }), ["tests/a.test.mjs"]);
  assert.deepEqual(expandGlobs({ root, globs: ["tests/**/*.test.mjs"] }), ["tests/a.test.mjs", "tests/deep/b.test.mjs"]);
  assert.deepEqual(expandGlobs({ root, globs: ["**/tests/*.test.mjs"] }), ["pkg/tests/d.test.mjs", "tests/a.test.mjs"]);
  assert.deepEqual(expandGlobs({ root, globs: ["README.md", "missing.md", "../outside.md"] }), ["README.md"]);
  assert.deepEqual(expandGlobs({ root, globs: ["{tests,pkg/tests}/*.test.mjs"] }), ["pkg/tests/d.test.mjs", "tests/a.test.mjs"]);
});

/** A fake `run`: git goes to the real repo, every other command is recorded and answered with `status(command, args)`. */
const recorder = (repo, status = () => 0) => {
  const calls = [];
  const run = (command, args, options = {}) => {
    if (command === "git") return repo.run(command, args, options);
    calls.push({ command, args, cwd: options.cwd, stdio: options.stdio });
    return { status: status(command, args), stdout: "", stderr: "" };
  };
  return { calls, run };
};
const clock = (...times) => { const list = [...times]; return () => list.shift(); };
const sink = () => { let text = ""; return { write: (chunk) => { text += chunk; return true; }, get text() { return text; } }; };

test("runLane required: lint by sh -c, then only the selected files as an argument array; the step summary gets the lane line", async () => {
  const repo = makeRepo();
  const head = repo.change({ "src/router.mjs": "export const route = 4;\n" });
  const { calls, run } = recorder(repo);
  const summary = path.join(makeTempDir("kit-summary-"), "summary.md");
  const stdout = sink();
  const code = await runLane({ lane: "required", config: repo.config, root: repo.root, base: repo.base, head, env: { GITHUB_STEP_SUMMARY: summary }, run, now: clock(0, 192_000), stdout });
  assert.equal(code, 0, stdout.text);
  assert.deepEqual(calls, [
    { command: "sh", args: ["-c", "node scripts/lint.mjs --check"], cwd: repo.root, stdio: "inherit" },
    { command: "node", args: ["--test", "harness-kit/tests/kit.test.mjs", "tests/boundary.review.test.mjs", "tests/classifier.test.mjs", "tests/router.test.mjs"], cwd: repo.root, stdio: "inherit" },
  ]);
  assert.equal(fs.readFileSync(summary, "utf8"), "Required lane: 3m12s of 5m\n");
  assert.match(stdout.text, /Tests: kit, boundary, router \(4 files\)\./);
  assert.match(stdout.text, /Required lane: 3m12s of 5m/);
});

test("runLane required: when the diff says all, commands.full runs by sh -c; no diff at all runs it too", async () => {
  const repo = makeRepo();
  const head = repo.change({ "package.json": "{}\n" });
  const shared = recorder(repo);
  assert.equal(await runLane({ lane: "required", config: repo.config, root: repo.root, base: repo.base, head, env: {}, run: shared.run, now: clock(0, 1000), stdout: sink() }), 0);
  assert.deepEqual(shared.calls.map((call) => call.args), [["-c", "node scripts/lint.mjs --check"], ["-c", repo.config.ci.commands.full]]);
  const failingGit = { calls: [], run: (command, args) => { if (command === "git") return { status: 128, stdout: "" }; failingGit.calls.push(args); return { status: 0 }; } };
  const out = sink();
  assert.equal(await runLane({ lane: "required", config: repo.config, root: repo.root, base: ZERO, head: "HEAD", env: {}, run: failingGit.run, now: clock(0, 1000), stdout: out }), 0);
  assert.deepEqual(failingGit.calls.at(-1), ["-c", repo.config.ci.commands.full]);
  assert.match(out.text, /Changed paths: cannot tell/);
});

test("runLane: a failing test or lint exits 1, and a lint failure still runs the tests", async () => {
  const repo = makeRepo();
  const head = repo.change({ "src/router.mjs": "export const route = 5;\n" });
  const testsFail = recorder(repo, (command) => (command === "node" ? 1 : 0));
  assert.equal(await runLane({ lane: "required", config: repo.config, root: repo.root, base: repo.base, head, env: {}, run: testsFail.run, now: clock(0, 1), stdout: sink() }), 1);
  const lintFails = recorder(repo, (command) => (command === "sh" ? 2 : 0));
  assert.equal(await runLane({ lane: "required", config: repo.config, root: repo.root, base: repo.base, head, env: {}, run: lintFails.run, now: clock(0, 1), stdout: sink() }), 1);
  assert.equal(lintFails.calls.length, 2, "tests ran after the lint failure");
  const cannotStart = { run: (command, args, options) => (command === "git" ? repo.run(command, args, options) : { status: null, error: new Error("spawn node ENOENT") }) };
  assert.equal(await runLane({ lane: "required", config: repo.config, root: repo.root, base: repo.base, head, env: {}, run: cannotStart.run, now: clock(0, 1), stdout: sink() }), 1);
});

test("runLane budget: over budget warns in observe mode and fails in enforce mode", async () => {
  const observe = makeRepo();
  const head = observe.change({ "src/router.mjs": "x\n" });
  const out = sink();
  const ok = recorder(observe);
  assert.equal(await runLane({ lane: "required", config: observe.config, root: observe.root, base: observe.base, head, env: {}, run: ok.run, now: clock(0, 6 * 60_000 + 2000), stdout: out }), 0);
  assert.match(out.text, /::warning title=CI budget::Required lane took 6m02s, over its 5m budget \(observe mode/);
  const enforce = makeRepo({ configure: (raw) => { raw.ci.budget_mode = "enforce"; } });
  const head2 = enforce.change({ "src/router.mjs": "x\n" });
  const out2 = sink();
  assert.equal(await runLane({ lane: "required", config: enforce.config, root: enforce.root, base: enforce.base, head: head2, env: {}, run: recorder(enforce).run, now: clock(0, 6 * 60_000), stdout: out2 }), 1);
  assert.match(out2.text, /::error title=CI budget::Required lane took 6m00s, over its 5m budget\./);
  assert.equal(await runLane({ lane: "required", config: enforce.config, root: enforce.root, base: enforce.base, head: head2, env: {}, run: recorder(enforce).run, now: clock(0, 5 * 60_000), stdout: sink() }), 0, "exactly on budget passes");
});

test("runLane release runs commands.full; nightly runs lanes.nightly.command, or nothing when none is configured", async () => {
  const repo = makeRepo({ configure: (raw) => { raw.ci.lanes.nightly.command = "node scripts/fuzz.mjs --long"; } });
  const summary = path.join(makeTempDir("kit-summary-"), "summary.md");
  const release = recorder(repo);
  assert.equal(await runLane({ lane: "release", config: repo.config, root: repo.root, env: { GITHUB_STEP_SUMMARY: summary }, run: release.run, now: clock(0, 61_000), stdout: sink() }), 0);
  assert.deepEqual(release.calls.map((call) => [call.command, ...call.args]), [["sh", "-c", repo.config.ci.commands.full]]);
  const nightly = recorder(repo, () => 1);
  assert.equal(await runLane({ lane: "nightly", config: repo.config, root: repo.root, env: { GITHUB_STEP_SUMMARY: summary }, run: nightly.run, now: clock(0, 1000), stdout: sink() }), 1);
  assert.deepEqual(nightly.calls.map((call) => call.args), [["-c", "node scripts/fuzz.mjs --long"]]);
  assert.equal(fs.readFileSync(summary, "utf8"), "Release lane: 1m01s of 15m\nNightly lane: 0m01s\n");
  const bare = makeRepo();
  const none = recorder(bare);
  const out = sink();
  assert.equal(await runLane({ lane: "nightly", config: bare.config, root: bare.root, env: {}, run: none.run, now: clock(0, 1), stdout: out }), 0);
  assert.deepEqual(none.calls, []);
  assert.match(out.text, /no lanes\.nightly\.command/);
  await assert.rejects(runLane({ lane: "weekly", config: bare.config, root: bare.root, env: {}, run: none.run, stdout: sink() }), (error) => error.exit === 2);
});

test("P7 a boundary group not in ci.always runs on every required push, and its files reach the test command", async () => {
  const repo = makeRepo({
    files: { "src/floor.mjs": "export const floor = 1;\n", "tests/floor.test.mjs": "// floor\n" },
    configure: (raw) => {
      raw.ci.test_groups.floor = { paths: ["src/floor.mjs"], tests: ["tests/floor.test.mjs"], boundary: true, protects: "an invented floor" };
    },
  });
  assert.ok(!repo.config.ci.always.includes("floor"), "the planted group is boundary only, not in ci.always");
  const head = repo.change({ "src/router.mjs": "export const route = 6;\n" });
  const { selection } = select(repo, head);
  assert.equal(selection.all, false);
  assert.deepEqual(selection.groups, ["kit", "boundary", "router", "floor"]);
  assert.ok(selection.files.includes("tests/floor.test.mjs"), selection.files.join(", "));
  const docsOnly = select(repo, repo.change({ "docs/notes.md": "only notes\n" }));
  assert.deepEqual(docsOnly.selection.groups, ["kit", "boundary", "floor"], "ignored paths still run the boundary groups");

  const { calls, run } = recorder(repo);
  const out = sink();
  assert.equal(await runLane({ lane: "required", config: repo.config, root: repo.root, base: repo.base, head, env: {}, run, now: clock(0, 1000), stdout: out }), 0, out.text);
  const tests = calls.find((call) => call.command === "node");
  assert.deepEqual(tests.args, ["--test", "harness-kit/tests/kit.test.mjs", "tests/boundary.review.test.mjs", "tests/classifier.test.mjs", "tests/floor.test.mjs", "tests/router.test.mjs"]);
});

test("the Super-outer draft: a change to routing code still runs every boundary group (safety-hook, doctor-install)", () => {
  const ci = JSON.parse(fs.readFileSync(path.join(FIXTURES, "super-outer.kit.config.json"), "utf8")).ci;
  const root = makeTempDir("kit-so-boundary-");
  for (const group of Object.values(ci.test_groups)) {
    for (const glob of group.tests) {
      const file = path.join(root, glob.replaceAll("**", "deep").replaceAll("*", "x"));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "// invented\n");
    }
  }
  const boundary = Object.keys(ci.test_groups).filter((name) => ci.test_groups[name].boundary === true);
  assert.ok(boundary.includes("safety-hook") && boundary.includes("doctor-install"), boundary.join(", "));
  assert.ok(!ci.always.includes("safety-hook") && !ci.always.includes("doctor-install"), "the draft leaves them out of ci.always");
  const selection = selectTests({ paths: ["src/router.mjs"], ci, root });
  assert.equal(selection.all, false, selection.reasons.join(", "));
  for (const name of [...boundary, "routing"]) assert.ok(selection.groups.includes(name), `${name} selected: ${selection.groups.join(", ")}`);
  assert.ok(selection.files.includes("tests/v68-safety-hook.test.mjs"));
  assert.ok(selection.files.includes("tests/v68-doctor.test.mjs"));
  assert.ok(!selection.groups.includes("jev"), "a non-boundary group that did not change stays out");
});

test("planRequired uses the config's branch and repo root", () => {
  const repo = makeRepo();
  const head = repo.change({ "src/review.mjs": "export const review = 9;\n" });
  const { changed, selection } = planRequired({ config: repo.config, base: ZERO, head, run: repo.run });
  assert.equal(changed.base_used, repo.base);
  assert.deepEqual(selection.groups, ["kit", "boundary", "review"]);
});

test("selectedArgv puts the files in place of the {files} word and refuses {files} inside a longer word", () => {
  assert.deepEqual(selectedArgv("node --test {files}", ["a b.mjs", "c.mjs"]), ["node", "--test", "a b.mjs", "c.mjs"]);
  assert.deepEqual(selectedArgv("node --test --test-reporter=dot {files} --x", ["a"]), ["node", "--test", "--test-reporter=dot", "a", "--x"]);
  assert.throws(() => selectedArgv("node --test --files={files}", ["a"]), (error) => error.code === "selected-command-invalid");
  assert.throws(() => selectedArgv("node --test", ["a"]), (error) => error.code === "selected-command-invalid");
  assert.equal(formatElapsed(192_000), "3m12s");
  assert.equal(formatElapsed(0), "0m00s");
  assert.equal(formatElapsed(59_600), "1m00s");
});
