import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// The first GitHub run of 6.8.0 failed three jobs with every test passing:
// the suite had grown, its report passed Node's default 1 MB limit for a
// child's output, and the child was ended. The verification script must give
// its children room and must say so plainly if one is ended for that reason.
const source = fs.readFileSync(path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "scripts", "verify-all.mjs"), "utf8");

test("the verification script gives every child process room for a long report", () => {
  const calls = source.match(/spawnSync\(process\.execPath,[\s\S]*?\}\);/g) ?? [];
  assert.ok(calls.length >= 2, "expected the script and test runs");
  for (const call of calls) assert.match(call, /maxBuffer: OUTPUT_LIMIT/, call.slice(0, 80));
  const limit = /const OUTPUT_LIMIT = (\d+) \* 1024 \* 1024;/.exec(source);
  assert.ok(limit && Number(limit[1]) >= 64, "the limit is at least 64 MB");
});

test("a child ended by the system is reported as that, not as failing tests", () => {
  assert.match(source, /tests\.error/);
  assert.match(source, /could not finish/);
});

// ---------------------------------------------------------------- shards
// From 7.0 CI runs the suite in shards side by side (scripts/test-shards.mjs).
// A file that fell between shards would never run and nobody would see it, so
// the split is held to cover every file exactly once.

test("every test file lands in exactly one shard, for any number of shards, and the split never changes", async () => {
  const { assignShards, readWeights, suiteFiles } = await import("../scripts/test-shards.mjs");
  const suite = suiteFiles();
  assert.ok(suite.length > 150 && suite.includes("tests/verify-all.test.mjs") && suite.some((file) => file.startsWith("harness-kit/tests/")) && suite.some((file) => file.startsWith("developer-update/tests/")), "the suite holds all three test folders");
  const weights = readWeights();
  for (const total of [1, 2, 3, 4, 7]) {
    const shards = assignShards(suite, total, weights);
    assert.equal(shards.length, total);
    assert.deepEqual(shards.flatMap((shard) => shard.files).sort(), [...suite].sort(), `${total} shards cover the suite once`);
    assert.deepEqual(assignShards([...suite].reverse(), total, weights), shards, `${total} shards: the same split from any order`);
  }
});

test("the split balances measured time: no shard waits on more than its share plus the longest file", async () => {
  const { assignShards, readWeights, suiteFiles, UNWEIGHED_SECONDS } = await import("../scripts/test-shards.mjs");
  const suite = suiteFiles();
  const weights = readWeights();
  const weight = (file) => weights[file] ?? UNWEIGHED_SECONDS;
  const total = suite.reduce((sum, file) => sum + weight(file), 0);
  const longest = Math.max(...suite.map(weight));
  for (const count of [2, 3]) {
    for (const shard of assignShards(suite, count, weights)) assert.ok(shard.seconds <= total / count + longest + 0.1, `${shard.seconds}s against ${(total / count).toFixed(1)}s each`);
  }
  // An invented case where taking files in name order would leave one shard with both long files.
  const shards = assignShards(["a", "b", "c", "d"], 2, { a: 10, b: 10, c: 1, d: 1 });
  assert.deepEqual(shards.map((shard) => shard.seconds), [11, 11]);
});

test("the weights name only test files that exist, so a renamed file is weighed again", async () => {
  const { readWeights, suiteFiles } = await import("../scripts/test-shards.mjs");
  const suite = new Set(suiteFiles());
  const stale = Object.keys(readWeights()).filter((file) => !suite.has(file));
  assert.deepEqual(stale, [], "run `node scripts/test-shards.mjs --weigh` after renaming test files");
});

test("a shard is written as index/total, and anything else is refused before a test runs", async () => {
  const { parseShard } = await import("../scripts/test-shards.mjs");
  assert.deepEqual(parseShard("2/3"), { index: 2, total: 3 });
  assert.equal(parseShard(undefined), null);
  assert.equal(parseShard(""), null);
  for (const bad of ["0/3", "4/3", "3", "a/b", "1/0", "-1/2", "1/2/3"]) assert.throws(() => parseShard(bad), /index>\/<total>/, bad);
});
