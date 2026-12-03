import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { applyManagedGuidance, BEGIN_MARKER, END_MARKER, renderManagedGuidance } from "../src/managed-guidance.mjs";

// Joins a list item's wrapped lines (a newline followed by indentation) into one line.
const oneLine = (text) => text.replace(/\n {2,}/g, " ");

test("the installed guidance tells the host to run doctor once when no route line came with material work", () => {
  const block = oneLine(renderManagedGuidance());
  // The block is read even when hooks are skipped, so a silent plugin now reports itself.
  assert.match(block, /- For material work, if no Super-outer route line came with the request, run `~\/\.super-outer\/bin\/super-outer doctor` once and tell the owner its one-line result\./);
});

test("the doctor line names the installed launcher, which exists whether or not `super-outer` is on the PATH", () => {
  assert.match(renderManagedGuidance(), /~\/\.super-outer\/bin\/super-outer doctor/);
});

test("the block stays a short list inside its markers, with the doctor line as one point", () => {
  const block = renderManagedGuidance();
  assert.ok(block.startsWith(BEGIN_MARKER) && block.endsWith(END_MARKER));
  // Each point is one list item; its wrapped lines are joined before counting.
  const points = oneLine(block).split("\n").filter((line) => line.startsWith("- "));
  assert.equal(points.length, 5, "four standing rules and the doctor line");
  assert.equal(points.filter((line) => line.includes("doctor")).length, 1);
  assert.ok(block.split("\n").length <= 30, "every session of every project loads this block, so it stays short");
});

test("an update replaces an older block with one that has the doctor line", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "so-guidance-doctor-")), "AGENTS.md");
  const older = [
    "# Mine", "", BEGIN_MARKER, "<!-- Written by the Super-outer installer. Edits inside this block are replaced. -->", "",
    "## Super-outer — installed guidance (v6.7.0)", "", "- For material engineering work, use the `super-outer` skill.", "", END_MARKER, "", "## After", "", "keep me", "",
  ].join("\n");
  fs.writeFileSync(file, older);
  const plan = applyManagedGuidance(file);
  assert.equal(plan.action, "replace");
  const text = fs.readFileSync(file, "utf8");
  assert.match(oneLine(text), /run `~\/\.super-outer\/bin\/super-outer doctor` once/);
  assert.match(text, /^# Mine\n/);
  assert.match(text, /## After\n\nkeep me\n$/);
});
