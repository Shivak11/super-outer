// The managed guidance block in host instruction files.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyManagedGuidance, BEGIN_MARKER, END_MARKER, managedGuidanceVersion, planManagedGuidance, removeManagedGuidance, renderManagedGuidance } from "../src/managed-guidance.mjs";
import { SUPER_OUTER_VERSION } from "../src/constants.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

{
const tmpFile = (contents = null) => {
  const dir = tempDir("so-guidance-");
  const file = path.join(dir, "CLAUDE.md");
  if (contents !== null) fs.writeFileSync(file, contents);
  return file;
};

test("the block reports the installed runtime version, not a hand-typed one", () => {
  const rendered = renderManagedGuidance();
  assert.match(rendered, new RegExp(`installed guidance \\(v${SUPER_OUTER_VERSION.replace(/\./g, "\\.")}\\)`));
  // The label that started this: never claim a major version by hand again.
  assert.doesNotMatch(rendered, /Super-outer v4\b/);
});

test("appending preserves every byte the author wrote", () => {
  const original = "# My notes\n\nSome personal rules I care about.\n";
  const file = tmpFile(original);
  const plan = applyManagedGuidance(file);
  assert.equal(plan.action, "append");
  const after = fs.readFileSync(file, "utf8");
  assert.ok(after.startsWith(original), "author's text must be untouched at the top");
  assert.match(after, new RegExp(BEGIN_MARKER));
  assert.match(after, new RegExp(END_MARKER));
});

test("a later install replaces only the block, never the surrounding file", () => {
  const file = tmpFile("# Mine\n\nkeep me\n");
  applyManagedGuidance(file, "5.4.0");
  fs.appendFileSync(file, "\n## My own section after the block\n\nalso keep me\n");

  applyManagedGuidance(file, "7.4.0");
  const after = fs.readFileSync(file, "utf8");
  assert.match(after, /installed guidance \(v7\.4\.0\)/);
  assert.doesNotMatch(after, /v5\.4\.0/);
  assert.match(after, /keep me/);
  assert.match(after, /My own section after the block/);
  assert.match(after, /also keep me/);
  // Exactly one block, never a duplicate.
  assert.equal(after.split(BEGIN_MARKER).length - 1, 1);
});

test("an unmanaged Super-outer section is refused, not overwritten", () => {
  const handWritten = "# Global\n\n## Super-outer v4 — warn first\n\nMy own wording.\n";
  const file = tmpFile(handWritten);
  const plan = planManagedGuidance(file);
  assert.equal(plan.action, "refuse");
  assert.match(plan.reason, /rename or remove that heading/);
  // Nothing written.
  applyManagedGuidance(file);
  assert.equal(fs.readFileSync(file, "utf8"), handWritten);
});

test("removal restores the author's file", () => {
  const original = "# Mine\n\nkeep me\n";
  const file = tmpFile(original);
  applyManagedGuidance(file);
  assert.notEqual(fs.readFileSync(file, "utf8"), original);
  const result = removeManagedGuidance(file);
  assert.equal(result.changed, true);
  assert.match(fs.readFileSync(file, "utf8"), /^# Mine\n\nkeep me\n$/);
});

test("a missing file is created with the block alone", () => {
  const file = tmpFile(null);
  const plan = applyManagedGuidance(file);
  assert.equal(plan.exists, false);
  assert.match(fs.readFileSync(file, "utf8"), new RegExp(BEGIN_MARKER));
});

test("version skew is detectable from the file itself", () => {
  const file = tmpFile("# Mine\n");
  applyManagedGuidance(file, "5.4.0");
  assert.equal(managedGuidanceVersion(file), "5.4.0");
  applyManagedGuidance(file, "7.4.0");
  assert.equal(managedGuidanceVersion(file), "7.4.0");
  assert.equal(managedGuidanceVersion(path.join(os.tmpdir(), "definitely-absent-so.md")), null);
});

test("re-running an install makes no change once the block is current", () => {
  const file = tmpFile("# Mine\n");
  applyManagedGuidance(file);
  const first = fs.readFileSync(file, "utf8");
  const second = applyManagedGuidance(file);
  assert.equal(second.changed, false, "idempotent");
  assert.equal(fs.readFileSync(file, "utf8"), first);
});

/**
 * The owner's own machine keeps `## Super-outer — my own additions` beside the
 * managed block. That is notes, not a competing guidance section: the block
 * must still install and the notes must survive.
 */
test("personal notes headed Super-outer do not block the block", () => {
  const file = tmpFile("# Mine\n\n## Super-outer — my own additions\n\nNever lose this line.\n");
  const plan = planManagedGuidance(file);
  assert.equal(plan.action, "append");
  applyManagedGuidance(file);
  const text = fs.readFileSync(file, "utf8");
  assert.match(text, /Never lose this line\./);
  assert.match(text, /## Super-outer — installed guidance/);
});
}

{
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
  assert.equal(points.length, 7, "four standing rules, the doctor line, and the two rules for every plugin from 7.2");
  assert.equal(points.filter((line) => line.includes("doctor")).length, 1);
  assert.ok(block.split("\n").length <= 30, "every session of every project loads this block, so it stays short");
});

// From 7.2 the block carries two rules for every plugin, because every session
// reads it whichever plugin is running, with or without hooks.
test("the installed guidance tells every plugin to run a research stage when unsure, and to name its sources", () => {
  const block = oneLine(renderManagedGuidance());
  assert.match(block, /- In any plugin, when unsure whether a research stage applies, run it, and name the sources used\./);
});

test("the installed guidance carries the reason-and-switch rule that reads the Blind Pick line", () => {
  const block = oneLine(renderManagedGuidance());
  const rule = block.split("\n").find((line) => line.includes("Blind Pick:"));
  assert.ok(rule, "one point names the Blind Pick line");
  assert.match(rule, /follow any `Blind Pick:` line in the answer/);
  // Without the strip (Codex, or no mod): the agent reveals its pick itself, once.
  assert.match(rule, /if the owner chose another option or typed their own, give your pick and its reason in one line and ask once: keep or switch\./);
  assert.match(rule, /Ask before drawing or building on it\./);
  assert.match(rule, /Record the final answer and whether the owner switched\./);
  // The strip's three note strings live in the skill's reference, not in a block every session loads.
  assert.doesNotMatch(block, /your hidden pick was/);
});

test("an update replaces an older block with one that has the doctor line", () => {
  const file = path.join(tempDir("so-guidance-doctor-"), "AGENTS.md");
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
}
