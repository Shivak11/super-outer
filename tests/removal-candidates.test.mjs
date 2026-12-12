// The record of the wording-only tests the 7.0 CI overhaul listed and then
// proved (tests/removal-candidates.json; plan section 9 step 3). A removed
// test stays gone, a test kept after the proof stays, and nothing in a class
// that is never removed was taken out.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { globToRegExp } from "../harness-kit/lib/util.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const record = JSON.parse(fs.readFileSync(path.join(root, "tests", "removal-candidates.json"), "utf8"));
const source = (file) => (fs.existsSync(path.join(root, file)) ? fs.readFileSync(path.join(root, file), "utf8") : "");
const key = (entry) => `${entry.file}\u0000${entry.test}`;

test("every removed test is gone from the suite, and says why it could go", () => {
  assert.ok(record.removed.length > 0);
  for (const entry of record.removed) {
    assert.ok(!source(entry.file).includes(entry.test), `${entry.file} no longer holds "${entry.test}"`);
    assert.ok(["wording", "covered"].includes(entry.kind), `${entry.test}: kind is wording or covered`);
    assert.ok(typeof entry.why === "string" && entry.why.length > 0, `${entry.test}: says why`);
  }
  assert.equal(new Set(record.removed.map(key)).size, record.removed.length, "no test is listed twice");
});

test("a covered test that went names behaviour tests that still exist", () => {
  for (const entry of record.removed.filter((item) => item.kind === "covered")) {
    assert.ok(Array.isArray(entry.covered_by) && entry.covered_by.length > 0, `${entry.test}: names what covers it`);
    for (const file of entry.covered_by) assert.ok(fs.existsSync(path.join(root, file)), `${file} exists`);
  }
});

test("a test the proof kept is still in its file, with the answer key it alone catches", () => {
  assert.ok(record.kept_after_proof.length > 0);
  for (const entry of record.kept_after_proof) {
    assert.ok(source(entry.file).includes(entry.test), `${entry.file} still holds "${entry.test}"`);
    assert.match(entry.kept_because, /SO\d{2}/, `${entry.test}: names the answer key`);
  }
  assert.ok(fs.existsSync(path.join(root, record.proof)), "the proof the removals rest on is in the repository");
});

test("nothing removed was a boundary, answer-key, safety-hook or host and install proof test", () => {
  const never = record.never_removed.map((glob) => globToRegExp(glob));
  for (const entry of record.removed) {
    assert.ok(!never.some((pattern) => pattern.test(entry.file)), `${entry.file} is never removed`);
  }
  for (const entry of record.kept_after_proof) assert.ok(never.some((pattern) => pattern.test(entry.file)), `${entry.file} joined the classes never removed`);
  // The guard itself still bites.
  assert.ok(never.some((pattern) => pattern.test("tests/safety-hook-spellings.test.mjs")));
});
