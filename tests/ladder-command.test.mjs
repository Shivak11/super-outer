// `super-outer ladder` reads a change's tier from its diff, the files it
// touches and the REVIEW.md triggers on the main branch. Protects: a change
// can never edit its own checks (REVIEW.md is read from main), a protected
// path is always T3 with the plan flags to match, and an untracked new file
// counts as part of the change.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

const CLI = path.resolve("bin/super-outer.mjs");
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.email=t@example.invalid", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" }).trim();
const write = (root, file, text) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};

const REVIEW_MD = [
  "# Review",
  "",
  "## Triggers",
  "- `src/leaderboard/**` → check ranks against the stored scores → wrong rank shown",
  "- Device lock screen, overlay or another app's screen → real press on a device → locked press refused (T3)",
].join("\n");

const repo = () => {
  const root = tempDir("super-outer-ladder-cli-");
  git(root, "init", "-q", "-b", "main");
  write(root, "README.md", "# App\n");
  write(root, "src/app.js", "export const app = 1;\n");
  write(root, "REVIEW.md", `${REVIEW_MD}\n`);
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "start");
  git(root, "checkout", "-q", "-b", "feature");
  return root;
};

const ladder = (root, ...args) => {
  const result = spawnSync(process.execPath, [CLI, "ladder", ...args], {
    cwd: root,
    encoding: "utf8",
    env: isolatedEnv({ SUPER_OUTER_JEV: "off" }),
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
};

test("a docs change is T0, and a code change with no rule is a T1 follow-up", () => {
  const root = repo();
  write(root, "README.md", "# App\n\nMore words.\n");
  assert.equal(ladder(root).tier, "T0");
  write(root, "src/app.js", "export const app = 2;\n");
  const result = ladder(root);
  assert.equal(result.tier, "T1");
  assert.equal(result.review_plan_flags, "--tier T1");
});

test("a protected path is T3 whatever the request says, with the flags for the review plan", () => {
  const root = repo();
  write(root, ".github/workflows/ci.yml", "name: ci\n");
  const result = ladder(root, "--request", "Fix a typo in the readme");
  assert.equal(result.tier, "T3");
  assert.equal(result.floor, "T3");
  assert.equal(result.review_plan_flags, "--tier T3 --protected");
  assert.ok(result.protected.some((hit) => hit.domain === "install_ci"));
});

test("an untracked new file on a surface is new behaviour", () => {
  const root = repo();
  write(root, "src/routes/reports.js", "export const get = () => [];\n");
  const result = ladder(root);
  assert.equal(result.tier, "T2");
  assert.equal(result.walk, "short");
});

test("REVIEW.md is read from main, so a branch cannot remove its own trigger", () => {
  const root = repo();
  write(root, "src/leaderboard/rank.js", "export const rank = () => 1;\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "rank");
  // The branch deletes the trigger that would catch it.
  write(root, "REVIEW.md", "# Review\n");
  const result = ladder(root);
  assert.equal(result.change.review_md, "main:REVIEW.md");
  assert.equal(result.triggers.length, 1);
  assert.ok(["T2", "T3"].includes(result.tier), result.tier);
});

test("the owner's words can raise the tier: a lock-screen trigger asks for T3", () => {
  const root = repo();
  write(root, "src/app.js", "export const app = 3;\n");
  const result = ladder(root, "--request", "Show an overlay when the timer ends");
  assert.equal(result.tier, "T3");
});

test("--follow-up and --adds-behaviour apply the promotion rule", () => {
  const root = repo();
  write(root, "src/app.js", "export const app = 4;\n");
  assert.equal(ladder(root, "--follow-up").tier, "T1");
  const promoted = ladder(root, "--follow-up", "--adds-behaviour");
  assert.equal(promoted.tier, "T2");
  assert.equal(promoted.promoted, true);
});

test("the command writes nothing into the repository", () => {
  const root = repo();
  write(root, "src/app.js", "export const app = 5;\n");
  const before = git(root, "status", "--porcelain");
  ladder(root, "--request", "Fix the app value");
  assert.equal(git(root, "status", "--porcelain"), before);
});
