#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildPackage, verifyPackage } from "./build-package.mjs";
import { installSuperOuter, verifyInstallation } from "./install.mjs";
import { filesForShard, parseShard, readWeights, suiteFiles } from "./test-shards.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// A child's report is held in memory until it ends. Node stops a child whose
// output passes its default of 1 MB, which a suite of this size does when the
// reporter prints every test, as it does on GitHub.
const OUTPUT_LIMIT = 256 * 1024 * 1024;

const runNode = (relative, args = []) => {
  const result = spawnSync(process.execPath, [path.join(root, relative), ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
    maxBuffer: OUTPUT_LIMIT,
  });
  if (result.status !== 0) {
    throw new Error(`${relative} failed:\n${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
};

/** "none", or how many entries the tests left in their temp folder, grouped by name before the random part. */
const leftoverSummary = (folder) => {
  const names = fs.readdirSync(folder);
  if (!names.length) return "none";
  const counts = new Map();
  for (const name of names) {
    const prefix = name.replace(/[-_.]?[A-Za-z0-9]{6}$/, "");
    counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
  }
  const listed = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([prefix, count]) => `${prefix} (${count})`);
  return `${names.length} (${listed.join(", ")}${counts.size > 8 ? ", ..." : ""}); see tests/helpers/temp-dir.mjs`;
};

// A shard (--shard 2/3 or SUPER_OUTER_TEST_SHARD) runs its share of the test
// files; the first shard, or a run with no shard, also checks the source,
// the package and the isolated staging. CI's lanes run the shards side by side.
const args = process.argv.slice(2);
const shardAt = args.indexOf("--shard");
const shardArgument = args.find((arg) => arg.startsWith("--shard="))?.slice(8) ?? (shardAt >= 0 ? args[shardAt + 1] : undefined);
const shard = parseShard(shardArgument ?? process.env.SUPER_OUTER_TEST_SHARD);
const whole = !shard || shard.index === 1;

const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "super-outer-verify-"));

/** Two builds byte-identical, the package verified, and an isolated staging that passes. */
const checkPackageAndStaging = () => {
  const first = buildPackage({ root, outputFile: path.join(temporaryRoot, "first.zip") });
  const second = buildPackage({ root, outputFile: path.join(temporaryRoot, "second.zip") });
  assert.equal(first.sha256, second.sha256, "Repeated package builds must be byte-identical");
  assert.deepEqual(fs.readFileSync(first.package), fs.readFileSync(second.package));
  const packaged = verifyPackage({ packageFile: first.package, checksumFile: first.checksumFile });
  assert.equal(packaged.entries.some((entry) => entry.name.includes("/.engineering/")), false);

  const isolatedHome = path.join(temporaryRoot, "isolated-home");
  const staged = installSuperOuter({ home: isolatedHome, sourceRoot: root });
  const installation = verifyInstallation({ home: isolatedHome, sourceRoot: root });
  assert.equal(staged.source_staged, true);
  assert.equal(staged.installed, false);
  assert.equal(installation.staged_source_valid, true);
  assert.equal(installation.host_discovery, false);
  assert.equal(installation.hook_execution, false);
  return { entries: packaged.entries.length, sha256: first.sha256 };
};

try {
  const source = whole ? runNode("scripts/check-source.mjs") : "left to shard 1";
  const manifests = whole ? runNode("scripts/validate-manifests.mjs") : "left to shard 1";
  const schemas = whole ? runNode("scripts/verify-schemas.mjs") : "left to shard 1";
  // The full suite: tests/, the installer's own tests beside it (once outside
  // CI, so the one path that switches Super-outer on had no automated cover)
  // and the harness kit's tests.
  const suite = suiteFiles(root);
  const testFiles = filesForShard(suite, shard, readWeights(root)).map((file) => path.join(root, file));
  // The tests make their folders under their own temp folder, inside this
  // run's, so whatever a test leaves goes with the run (it once filled a disk:
  // tests/helpers/temp-dir.mjs). What is left is counted and named below.
  const testTemp = path.join(temporaryRoot, "tests");
  fs.mkdirSync(testTemp);
  const tests = spawnSync(process.execPath, ["--test", ...testFiles], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C", TMPDIR: testTemp },
    maxBuffer: OUTPUT_LIMIT,
  });
  if (tests.error) throw new Error(`The test run could not finish: ${tests.error.message}`);
  if (tests.status !== 0) {
    // Show the failures, not megabytes of passing lines.
    const report = tests.stderr || tests.stdout;
    const failures = report.split("\n").filter((line) => /^(?:not ok|\u2716|# (?:tests|pass|fail|cancelled))/.test(line.trim()));
    throw new Error(`Tests failed:\n${failures.join("\n") || report.slice(-20000)}\n\nLast lines:\n${report.slice(-4000)}`);
  }

  const leftBehind = leftoverSummary(testTemp);
  const testsLine = shard
    ? `- Tests: shard ${shard.index}/${shard.total}, ${testFiles.length} of ${suite.length} files passed.`
    : `- Tests: ${testFiles.length} files passed.`;

  if (!whole) {
    process.stdout.write([
      `Super-outer verification, shard ${shard.index}/${shard.total}, passed.`,
      testsLine,
      `- Temporary folders the tests left behind: ${leftBehind}.`,
      "- Source, plugin structure, public records, package and isolated staging: checked by shard 1.",
    ].join("\n") + "\n");
  } else {
    const packaged = checkPackageAndStaging();
    process.stdout.write([
      shard ? `Super-outer verification, shard ${shard.index}/${shard.total}, passed.` : "Super-outer verification passed.",
      `- Source: ${source}`,
      `- Plugin structure: ${manifests}`,
      `- Public records: ${schemas}`,
      testsLine,
      `- Temporary folders the tests left behind: ${leftBehind}.`,
      `- Package: ${packaged.entries} files, repeatable SHA-256 ${packaged.sha256}.`,
      "- Isolated staging: passed.",
      "- Claude/Codex discovery and live hook execution: not claimed by this check.",
    ].join("\n") + "\n");
  }
} finally {
  if (temporaryRoot.startsWith(`${os.tmpdir()}${path.sep}super-outer-verify-`)) {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
}
