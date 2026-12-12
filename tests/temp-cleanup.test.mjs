// Tests leave nothing in the system temp folder. Until 7.0 half the test files
// made folders there and never removed them: one full run left 1,764 folders
// (3.3 GB), and several runs at once filled a disk. Every test now makes its
// folders through tests/helpers/temp-dir.mjs, which removes them.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { tempDir } from "./helpers/temp-dir.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** Every test module and helper, as repo-relative paths. */
const testSources = () => {
  const out = [];
  for (const folder of ["tests", "tests/helpers", "developer-update/tests"]) {
    for (const name of fs.readdirSync(path.join(root, folder))) {
      if (name.endsWith(".mjs")) out.push(`${folder}/${name}`);
    }
  }
  return out.sort();
};

// A folder made straight under the system temp folder, by any spelling the suite has used.
const RAW_TEMP_FOLDER = /mkdtemp(?:Sync)?\(\s*(?:(?:path|p)\.)?join\(\s*(?:os\.)?tmpdir\(\)|mkdtemp(?:Sync)?\(\s*(?:os\.)?tmpdir\(\)/;

test("no test makes a folder in the system temp folder except through the helper that removes it", () => {
  const offenders = testSources()
    // The helper itself, and this file, which spells the old way out below.
    .filter((file) => file !== "tests/helpers/temp-dir.mjs" && file !== "tests/temp-cleanup.test.mjs")
    .filter((file) => RAW_TEMP_FOLDER.test(fs.readFileSync(path.join(root, file), "utf8")));
  assert.deepEqual(offenders, [], "use tempDir or tempDirFor from tests/helpers/temp-dir.mjs");
  assert.ok(RAW_TEMP_FOLDER.test('fs.mkdtempSync(path.join(os.tmpdir(), "so-x-"))'), "the pattern still finds the old spelling");
});

// One file per kind of temp use: the shared hook fixtures, the tool-check and
// routing helpers, an install that makes its own disposable home, packages
// written as loose files, fake host homes, and a CLI run in a project.
const SAMPLE = [
  "tests/approval.test.mjs",
  "tests/codex-hook-discovery.test.mjs",
  "tests/eval-design-scripts.test.mjs",
  "tests/install-migration.test.mjs",
  "tests/package.test.mjs",
  "tests/profile.test.mjs",
  "tests/reuse-decisions.test.mjs",
  "tests/routing-clauses.test.mjs",
  "tests/session-start.test.mjs",
  "tests/sweep.test.mjs",
  "tests/tool-check-dormant.test.mjs",
];

test("a sample of the suite, run in an empty temp folder, leaves it empty", () => {
  for (const file of SAMPLE) assert.ok(fs.existsSync(path.join(root, file)), `${file} is still in the sample's place`);
  const run = path.join(tempDir("so-temp-cleanup-"), "run");
  fs.mkdirSync(run);
  const env = { ...process.env, TMPDIR: run, LC_ALL: "C" };
  // This file runs under the test runner; the sample is a run of its own.
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ["--test", "--test-reporter=dot", ...SAMPLE], {
    cwd: root, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 240_000,
  });
  assert.equal(result.status, 0, `the sample failed:\n${String(result.stdout).slice(-3000)}\n${String(result.stderr).slice(-2000)}`);
  assert.deepEqual(fs.readdirSync(run).sort(), [], "left in the temp folder by the sample");
});
