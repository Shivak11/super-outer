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
