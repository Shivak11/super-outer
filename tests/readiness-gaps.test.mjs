// Readiness gaps for a runnable project, and standing answers for a prepared one.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { inventory, summarise } from "../src/inventory.mjs";
import { cpuMs } from "./helpers/cpu-time.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

// 6.5: learning from mistakes, a finish line for all work, the experiment
// track, standing answers and the look after release
// (docs/plans/super-outer-v6.5-frontier-engineering.md).

const temp = (prefix) => tempDir(prefix);
const write = (root, file, text) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};

// ---------------------------------------------------------------- inventory

test("a bare runnable project lists every readiness gap, and the summary names them", () => {
  const root = temp("so-ready-");
  write(root, "package.json", JSON.stringify({ name: "bare", scripts: { start: "node index.js" } }));
  write(root, "index.js", "console.log(1);\n");
  const result = inventory(root);
  assert.deepEqual(result.readiness.gaps.map((gap) => gap.id), ["conventions", "test-command", "setup-command", "secret-scan", "review-on-pull-requests"]);
  assert.match(summarise(result), /Readiness gaps: no conventions file/);
  assert.match(summarise(result), /Standing answers: none; project lessons: none/);
});

test("a prepared project has no readiness gap and names its standing answers and lessons", () => {
  const root = temp("so-ready-");
  write(root, "package.json", JSON.stringify({ name: "ready", scripts: { test: "node --test", setup: "node scripts/setup.mjs" } }));
  write(root, "index.js", "console.log(1);\n");
  write(root, "AGENTS.md", "# Conventions\n");
  write(root, ".gitleaks.toml", "title = 'scan'\n");
  write(root, ".github/workflows/review.yml", "name: review\non:\n  pull_request:\njobs:\n  review:\n    steps:\n      - run: echo code review\n");
  write(root, ".engineering/super-outer/standing-answers.md", "# Standing answers\n");
  write(root, ".engineering/super-outer/lessons.md", "# Lessons\n");
  const result = inventory(root);
  assert.deepEqual(result.readiness.gaps, []);
  assert.equal(result.standingAnswers, ".engineering/super-outer/standing-answers.md");
  assert.equal(result.lessons, ".engineering/super-outer/lessons.md");
  assert.match(summarise(result), /Readiness gaps: none found/);
});

test("a workflow that only runs on push, or only says reviewed in a comment, is not a pull request review", () => {
  const root = temp("so-ready-");
  write(root, "package.json", JSON.stringify({ scripts: { test: "node --test" } }));
  write(root, ".github/workflows/docs.yml", "on:\n  push:\njobs:\n  a:\n    steps:\n      - uses: some/code-review@v1\n");
  write(root, ".github/workflows/ci.yml", "on:\n  pull_request:\njobs:\n  a:\n    steps:\n      - uses: actions/checkout@v4 # reviewed 2026-10-01\n");
  assert.ok(inventory(root).readiness.gaps.some((gap) => gap.id === "review-on-pull-requests"));
});

test("a large workflow file of blank lines is read in linear time", () => {
  const root = temp("so-ready-");
  write(root, "package.json", JSON.stringify({ scripts: { test: "node --test" } }));
  write(root, ".github/workflows/big.yml", `${"\n".repeat(250000)}on:\n  push:\n`);
  const took = cpuMs(() => inventory(root));
  assert.ok(took < 3000, "the pull request pattern took too long");
});

test("a folder of prose has no readiness gaps", () => {
  const root = temp("so-ready-");
  write(root, "chapter.md", "# Chapter\n");
  assert.deepEqual(inventory(root).readiness.gaps, []);
});
