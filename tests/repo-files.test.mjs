// The repository files an agent needs to check its own work: drafted only
// where missing, never overwritten, filled from the project's own facts, and
// REVIEW.md's triggers read from the main branch rather than the change.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { runCli } from "../src/cli.mjs";
import { inventory } from "../src/inventory.mjs";
import { REPO_FILES, draftRepoFiles, matchTriggers, parseTriggers, projectFacts, repoFilesStatus, verifySkillCommands } from "../src/repo-files.mjs";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

const project = (files, { commits = ["feat: start the project"] } = {}) => {
  const dir = fs.realpathSync(tempDir("so-repo-files-"));
  const g = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  g("init", "-q", "-b", "main");
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  commits.forEach((subject, index) => {
    if (index > 0) fs.writeFileSync(path.join(dir, `note-${index}.txt`), `${index}\n`);
    g("add", "-A");
    g("commit", "-qm", subject);
  });
  return { dir, g };
};

const frontmatter = (text) => Object.fromEntries((text.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "").split("\n").map((line) => line.split(/:\s(.*)/s)).filter((pair) => pair.length >= 2).map(([key, value]) => [key.trim(), value.trim()]));

const NODE_APP = {
  "package.json": JSON.stringify({ name: "shop-app", scripts: { test: "node --test", lint: "eslint .", dev: "vite" }, devDependencies: { vite: "^5.0.0", "@playwright/test": "^1.40.0" } }),
  "package-lock.json": "{}\n",
  "src/index.js": "export const x = 1;\n",
  ".github/workflows/ci.yml": "on: [push]\n",
};

test("drafting writes each missing file once, and a second run changes nothing", () => {
  const { dir } = project(NODE_APP, { commits: ["feat: start", "fix: a bug", "chore: tidy"] });
  const first = draftRepoFiles(dir);
  assert.deepEqual(first.files.map((item) => item.status), ["drafted", "drafted", "drafted", "drafted"]);
  for (const file of REPO_FILES) assert.ok(fs.existsSync(path.join(dir, file.path)), file.path);
  const snapshot = Object.fromEntries(REPO_FILES.map((file) => [file.path, fs.readFileSync(path.join(dir, file.path), "utf8")]));
  const second = draftRepoFiles(dir);
  assert.deepEqual(second.files.map((item) => item.status), ["kept", "kept", "kept", "kept"]);
  for (const file of REPO_FILES) assert.equal(fs.readFileSync(path.join(dir, file.path), "utf8"), snapshot[file.path]);
  assert.deepEqual(repoFilesStatus(dir).missing, []);
});

test("a file the project already has is never overwritten, even an empty one", () => {
  const { dir } = project({ ...NODE_APP, "REVIEW.md": "", "CLAUDE.md": "# Our own rules\n" });
  const result = draftRepoFiles(dir);
  const byId = Object.fromEntries(result.files.map((item) => [item.id, item.status]));
  assert.deepEqual(byId, { verify: "drafted", review: "kept", steward: "drafted", conventions: "kept" });
  assert.equal(fs.readFileSync(path.join(dir, "REVIEW.md"), "utf8"), "");
  assert.equal(fs.readFileSync(path.join(dir, "CLAUDE.md"), "utf8"), "# Our own rules\n");
});

test("the verify draft runs the project's own commands through the recorder, so the stamp can see them", () => {
  const { dir } = project(NODE_APP);
  draftRepoFiles(dir, { only: ["verify"] });
  const text = fs.readFileSync(path.join(dir, ".claude/skills/verify/SKILL.md"), "utf8");
  assert.equal(frontmatter(text).name, "verify");
  assert.deepEqual(verifySkillCommands(text).sort(), ["npm run lint", "npm test"]);
  assert.equal(projectFacts(dir).kind, "web");
  assert.equal(projectFacts(dir).start, "npm run dev");
});

test("the steward draft is the repository's watch instructions: not a command, and filled from the repository", () => {
  const conventional = project(NODE_APP, { commits: ["feat: one", "fix: two", "chore: three", "docs: four"] });
  const facts = projectFacts(conventional.dir);
  assert.equal(facts.commitStyle, "conventional");
  assert.deepEqual(facts.lockfile, { file: "package-lock.json", regenerate: "npm install" });
  assert.equal(facts.branch, "main");
  draftRepoFiles(conventional.dir, { only: ["steward"] });
  const meta = frontmatter(fs.readFileSync(path.join(conventional.dir, ".claude/skills/steward/SKILL.md"), "utf8"));
  assert.equal(meta.name, "steward");
  assert.equal(meta["user-invocable"], "false");
  assert.equal(meta["disable-model-invocation"], "true");
  const free = project({ "main.py": "print(1)\n" }, { commits: ["Initial import", "More work here", "Another change"] });
  assert.equal(projectFacts(free.dir).commitStyle, "match-recent");
  assert.equal(projectFacts(free.dir).lockfile, null);
});

test("the REVIEW.md draft carries the starting triggers in a form the matcher reads", () => {
  const { dir } = project(NODE_APP);
  draftRepoFiles(dir, { only: ["review"] });
  const text = fs.readFileSync(path.join(dir, "REVIEW.md"), "utf8");
  const triggers = parseTriggers(text);
  assert.ok(triggers.length >= 7);
  for (const item of triggers) {
    assert.ok(item.trigger && item.check && item.incident, JSON.stringify(item));
  }
});

test("triggers are read from main, matched by path, and a branch cannot add or drop its own", () => {
  const review = [
    "# Review instructions",
    "",
    "## Triggered checks",
    "",
    "- Queue code `src/queue/**` → every item retriable and deletable → a stuck item blocked the rest",
    "- Login `src/auth/*.js` → a property test over every role → a viewer saw another tenant's records",
    "- Any stored record shape → old data still loads → a saved draft vanished",
    "",
    "## Always check",
    "- nothing",
  ].join("\n");
  const { dir, g } = project({ "REVIEW.md": `${review}\n`, "src/queue/worker.js": "a\n", "src/auth/login.js": "b\n" });
  g("checkout", "-q", "-b", "feature");
  fs.appendFileSync(path.join(dir, "src/queue/worker.js"), "changed\n");
  // The branch tries to drop the queue trigger and add a trigger of its own.
  fs.writeFileSync(path.join(dir, "REVIEW.md"), review.replace(/- Queue code.*\n/, "- Docs `docs/**` → spell check → none\n"));
  g("commit", "-qam", "change the worker and the review rules");
  const result = matchTriggers(dir);
  assert.equal(result.main, "main");
  assert.deepEqual(result.matched.map((item) => item.files), [["src/queue/worker.js"]]);
  assert.equal(result.judge.length, 1);
  assert.equal(result.edited_on_this_branch, true);
  // An uncommitted change counts as part of the change too.
  fs.appendFileSync(path.join(dir, "src/auth/login.js"), "changed\n");
  assert.equal(matchTriggers(dir).matched.length, 2);
});

test("a repository with no REVIEW.md on main applies no trigger, even when the branch adds one", () => {
  const { dir, g } = project({ "a.txt": "a\n" });
  g("checkout", "-q", "-b", "feature");
  fs.writeFileSync(path.join(dir, "REVIEW.md"), "## Triggered checks\n- Anything `**` → everything → none\n");
  const result = matchTriggers(dir);
  assert.equal(result.review_md, null);
  assert.deepEqual(result.matched, []);
});

test("the inventory lists the repository files a project is missing", () => {
  const { dir } = project({ ...NODE_APP, "CLAUDE.md": "# rules\n" });
  assert.deepEqual(inventory(dir).repoFiles.missing, [".claude/skills/verify/SKILL.md", "REVIEW.md", ".claude/skills/steward/SKILL.md"]);
});

test("the command drafts into the folder it is given and reports usage mistakes", async () => {
  const { dir } = project(NODE_APP);
  const env = isolatedEnv({ HARNESS_KIT_TEST: "1" });
  const run = async (argv) => {
    let out = "";
    let err = "";
    const code = await runCli(argv, { cwd: os.tmpdir(), env, stdout: { write: (text) => { out += text; } }, stderr: { write: (text) => { err += text; } } });
    return { code, out, err };
  };
  const drafted = await run(["repo-files", "draft", dir]);
  assert.equal(drafted.code, 0, drafted.err);
  assert.equal(JSON.parse(drafted.out).files.filter((item) => item.status === "drafted").length, 4);
  assert.equal((await run(["repo-files", "unknown", dir])).code, 2);
  assert.equal((await run(["repo-files", "triggers", dir, "--base"])).code, 2);
  assert.equal((await run(["repo-files", "triggers", dir, "--base", "no-such-branch"])).code, 2);
});

test("drafting refuses a folder outside a repository and the home folder, unless forced", async () => {
  const loose = fs.realpathSync(tempDir("so-repo-files-loose-"));
  const env = isolatedEnv({ HARNESS_KIT_TEST: "1" });
  let err = "";
  const code = await runCli(["repo-files", "draft", loose], { cwd: os.tmpdir(), env, stdout: { write: () => {} }, stderr: { write: (text) => { err += text; } } });
  assert.equal(code, 2, err);
  assert.match(err, /not inside a git repository/);
  assert.deepEqual(fs.readdirSync(loose), [], "nothing was written");
  assert.throws(() => draftRepoFiles(loose), /not inside a git repository/);
  const { dir } = project(NODE_APP);
  assert.throws(() => draftRepoFiles(dir, { home: dir }), /home folder/);
  let out = "";
  const forced = await runCli(["repo-files", "draft", loose, "--force"], { cwd: os.tmpdir(), env, stdout: { write: (text) => { out += text; } }, stderr: { write: () => {} } });
  assert.equal(forced, 0);
  assert.ok(JSON.parse(out).files.some((item) => item.status === "drafted"));
});
