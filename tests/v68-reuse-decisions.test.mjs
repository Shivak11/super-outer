// 6.8 (C4): the next session finds an integration's decision note whatever it
// is called, and the note is reconciled with the lockfile. The two fixtures are
// the real notes bounded Codex left in the two audits, each named
// `print-desk.md`, with the package.json and package-lock.json of the same
// build (tests/fixtures/v68-reuse; the only change is a final newline added to
// claude-audit/package.json for the source check). The reminder stays generic:
// it never prints a file name, a package name, a version or any other text
// from a note.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import * as sessionStart from "../src/session-start.mjs";
import { renderManagedGuidance } from "../src/managed-guidance.mjs";
import { manifestHash, TOOL_CHECK_PATH } from "../src/stack-facts.mjs";
import { isolatedEnv } from "./helpers/isolated-env.mjs";

const { sessionStartLine } = sessionStart;
const FIXTURES = path.resolve("tests/fixtures/v68-reuse");
const AUDITS = ["claude-audit", "codex-audit"];
const NOTES = ".engineering/super-outer";
const fixture = (audit, name) => fs.readFileSync(path.join(FIXTURES, audit, name), "utf8");
const flat = (file) => fs.readFileSync(path.resolve(file), "utf8").replace(/\s+/g, " ");

/** The audit's project as the agent left it: manifest, lock and, unless told otherwise, its note under its real name. */
function project(t, audit, { note = "print-desk.md" } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "so-v68-reuse-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of ["package.json", "package-lock.json"]) fs.writeFileSync(path.join(root, name), fixture(audit, name));
  fs.mkdirSync(path.join(root, NOTES), { recursive: true });
  if (note) fs.writeFileSync(path.join(root, NOTES, note), fixture(audit, "print-desk.md"));
  // A current tool check, so the only line a session can get is the reminder.
  fs.writeFileSync(path.join(root, TOOL_CHECK_PATH), JSON.stringify({ checked_at: new Date().toISOString(), manifest_hash: manifestHash(root) }));
  return root;
}

const write = (root, name, text) => fs.writeFileSync(path.join(root, NOTES, name), text);
const rescan = (root) => fs.writeFileSync(path.join(root, TOOL_CHECK_PATH), JSON.stringify({ checked_at: new Date().toISOString(), manifest_hash: manifestHash(root) }));
const notes = (root) => (sessionStart.decisionNotes ?? (() => []))(root);
const drift = (root) => (sessionStart.decisionDrift ?? (() => []))(root);

// Nothing from a note or a manifest may reach the reminder.
const LEAKS = /print-desk|studio-desk|zod|esbuild|modelcontextprotocol|ext-apps|\d+\.\d+\.\d+|MCP Apps|Proof ready|P-17/i;

for (const audit of AUDITS) {
  test(`${audit}: the real note is found although it is not named approach-*.md, and the reminder stays generic`, (t) => {
    const root = project(t, audit);
    const line = sessionStartLine(root);
    assert.ok(line, "a session start with only print-desk.md gets the reminder");
    assert.match(line, /existing integration/);
    assert.match(line, /\.engineering\/super-outer\//);
    assert.match(line, /rerun its recorded check/);
    assert.doesNotMatch(line, LEAKS);
    assert.doesNotMatch(line, /differs from the lockfile/, "the real note matches the real lockfile");

    const found = notes(root);
    assert.deepEqual(found.map((note) => [note.name, note.kind]), [["print-desk.md", "legacy"]]);
    // Both real notes name these two manifest packages with the version the lockfile resolves.
    const named = Object.fromEntries(found[0].packages.map((item) => [item.package, item.versions]));
    assert.deepEqual(named.zod, ["4.6.7"]);
    assert.deepEqual(named.esbuild, ["0.28.2"]);
    assert.deepEqual(drift(root), []);
  });
}

test("the canonical record keeps its own wording, and a note under another name adds the folder wording", (t) => {
  const canonical = project(t, "claude-audit", { note: "approach-2026-11-29-print-desk.md" });
  const canonicalLine = sessionStartLine(canonical);
  assert.match(canonicalLine, /read its decision in \.engineering\/super-outer\/approach-\*\.md and rerun its recorded check/);
  assert.doesNotMatch(canonicalLine, LEAKS);
  assert.deepEqual(notes(canonical).map((note) => note.kind), ["canonical"]);

  const legacy = sessionStartLine(project(t, "claude-audit"));
  assert.match(legacy, /approach-\*\.md/);
  assert.match(legacy, /earlier decision note in that folder/);
});

test("several notes are all found, and the reminder is said once", (t) => {
  const root = project(t, "claude-audit");
  write(root, "desk-card.md", fixture("codex-audit", "print-desk.md"));
  write(root, "approach-2026-11-20-exports.md", "# Approach: exports\n\nDepth: FOCUSED\n");
  write(root, "meeting.md", "Brochure version 2.3.1 goes to print on Tuesday.\n");
  const found = notes(root);
  assert.deepEqual(found.map((note) => [note.name, note.kind]), [
    ["approach-2026-11-20-exports.md", "canonical"],
    ["desk-card.md", "legacy"],
    ["print-desk.md", "legacy"],
  ]);
  const line = sessionStartLine(root);
  assert.equal(line.match(/existing integration/g).length, 1);
  assert.doesNotMatch(line, LEAKS);
  assert.doesNotMatch(line, /desk-card|exports|meeting|Brochure/);
});

test("a canonical pointer is one line that names an existing note, and counts as the record", (t) => {
  const root = project(t, "codex-audit");
  write(root, "approach-2026-11-29-print-desk.md", "Decision note: [print-desk.md](print-desk.md)\n");
  const found = notes(root);
  assert.deepEqual(found.map((note) => [note.name, note.kind, note.target ?? null]), [
    ["approach-2026-11-29-print-desk.md", "pointer", "print-desk.md"],
    ["print-desk.md", "legacy", null],
  ]);
  assert.match(sessionStartLine(root), /approach-\*\.md/);
  assert.deepEqual(drift(root), []);
  // The form the reference shows: the note's name, with no link syntax.
  write(root, "approach-2026-11-29-print-desk.md", "Decision note: print-desk.md\n");
  assert.deepEqual(notes(root).map((note) => [note.kind, note.target ?? null]), [["pointer", "print-desk.md"], ["legacy", null]]);
  assert.match(flat("skills/super-outer/references/engineering-approach.md"), /such as `Decision note: print-desk\.md`/);

  // A pointer to a note that is not there is still a canonical file, but not a pointer.
  const dangling = project(t, "codex-audit", { note: null });
  write(dangling, "approach-2026-11-29-print-desk.md", "Decision note: [print-desk.md](print-desk.md)\n");
  assert.deepEqual(notes(dangling).map((note) => note.kind), ["canonical"]);
  // A pointer cannot name a file outside the folder.
  write(dangling, "approach-2026-11-29-print-desk.md", "Decision note: [note](../../package.json)\n");
  assert.deepEqual(notes(dangling).map((note) => note.kind), ["canonical"]);
});

test("an unrelated Markdown file that mentions a version, or a package without one, is not a decision", (t) => {
  const root = project(t, "claude-audit", { note: null });
  // A version with no project package beside it.
  write(root, "meeting.md", "Brochure version 2.3.1 goes to print on Tuesday. The laptop runs Node 22.23.5.\n");
  // A project package with no version beside it.
  write(root, "ideas.md", "We like zod for validation and esbuild for bundling.\n");
  // A package and a version in the same file, in different sentences.
  write(root, "minutes.md", "Zod came up again. Separately, the brochure is at 2.3.1.\n");
  // Part of a longer name is not the package: zod-to-json-schema is not zod.
  write(root, "other.md", "zod-to-json-schema 3.24.1 was mentioned in a talk.\n");
  // "which" is in this lockfile at 2.0.2 and is also an ordinary word: a
  // package that is only in the lock counts at its installed version alone.
  write(root, "booking.md", "Decide which 1.5 hours to book.\n");
  // Super-outer's own records are read by their own steps, never as decision notes.
  write(root, "lessons.md", "Lesson: zod 4.6.7 rejected the old schema.\n");
  write(root, "product-brief.md", "Stack: esbuild 0.28.2.\n");
  assert.deepEqual(notes(root), []);
  assert.equal(sessionStartLine(root), null);
});

test("a link leading outside the project is ignored, as a file and as the folder", (t) => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "so-v68-outside-"));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outside, "print-desk.md"), fixture("claude-audit", "print-desk.md"));
  fs.writeFileSync(path.join(outside, "approach-2026-11-29-desk.md"), fixture("claude-audit", "print-desk.md"));

  const linkedFile = project(t, "claude-audit", { note: null });
  fs.symlinkSync(path.join(outside, "print-desk.md"), path.join(linkedFile, NOTES, "print-desk.md"));
  fs.symlinkSync(path.join(outside, "approach-2026-11-29-desk.md"), path.join(linkedFile, NOTES, "approach-2026-11-29-desk.md"));
  assert.deepEqual(notes(linkedFile), []);
  assert.equal(sessionStartLine(linkedFile), null);

  const linkedFolder = fs.mkdtempSync(path.join(os.tmpdir(), "so-v68-linked-"));
  t.after(() => fs.rmSync(linkedFolder, { recursive: true, force: true }));
  for (const name of ["package.json", "package-lock.json"]) fs.writeFileSync(path.join(linkedFolder, name), fixture("claude-audit", name));
  fs.mkdirSync(path.join(linkedFolder, ".engineering"));
  fs.symlinkSync(outside, path.join(linkedFolder, NOTES));
  assert.deepEqual(notes(linkedFolder), []);
  assert.doesNotMatch(sessionStartLine(linkedFolder) ?? "", /existing integration/);

  // A pointer whose target is a link out of the project is not followed.
  const linkedTarget = project(t, "claude-audit", { note: null });
  fs.symlinkSync(path.join(outside, "print-desk.md"), path.join(linkedTarget, NOTES, "print-desk.md"));
  write(linkedTarget, "approach-2026-11-29-print-desk.md", "Decision note: [print-desk.md](print-desk.md)\n");
  assert.deepEqual(notes(linkedTarget).map((note) => [note.kind, note.target ?? null]), [["canonical", null]]);
});

for (const audit of AUDITS) {
  test(`${audit}: a lockfile that moved on from the note is reported as drift, and the reminder says so without names`, (t) => {
    const root = project(t, audit);
    assert.deepEqual(drift(root), []);
    // The real lockfile, with one resolved version changed as an upgrade would change it.
    const lock = JSON.parse(fixture(audit, "package-lock.json"));
    assert.equal(lock.packages["node_modules/zod"].version, "4.6.7");
    lock.packages["node_modules/zod"].version = "4.7.0";
    fs.writeFileSync(path.join(root, "package-lock.json"), JSON.stringify(lock, null, 2));
    rescan(root);

    assert.deepEqual(drift(root), [{ package: "zod", noted: ["4.6.7"], locked: ["4.7.0"] }]);
    const line = sessionStartLine(root);
    assert.match(line, /differs from the lockfile/);
    assert.match(line, /reconcile/);
    assert.doesNotMatch(line, LEAKS);
    assert.doesNotMatch(line, /4\.7\.0/);

    // A second note that records the new version reconciles the package.
    write(root, "approach-2026-12-02-zod-upgrade.md", "## Decisions taken\n\nUpgraded zod to 4.7.0 after the schema check passed.\n");
    assert.deepEqual(drift(root), []);
    assert.doesNotMatch(sessionStartLine(root), /differs from the lockfile/);
  });
}

test("a note that gives a shorter version agrees with the lockfile it prefixes, and a range in the manifest is not a mismatch", (t) => {
  const root = project(t, "claude-audit", { note: null });
  write(root, "bundler.md", "We bundle with esbuild 0.28 and validate with `zod@4.6.7`.\n");
  assert.deepEqual(notes(root).map((note) => note.kind), ["legacy"]);
  assert.deepEqual(drift(root), []);

  // With no lockfile, an exact pin in the manifest is the comparison; a range is not.
  fs.unlinkSync(path.join(root, "package-lock.json"));
  assert.deepEqual(drift(root), []);
  const manifest = JSON.parse(fixture("claude-audit", "package.json"));
  manifest.dependencies.zod = "^4.6.0";
  manifest.dependencies.esbuild = "0.29.0";
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify(manifest));
  assert.deepEqual(drift(root), [{ package: "esbuild", noted: ["0.28"], locked: ["0.29.0"] }]);
});

test("the lookup is bounded: an oversized note and notes past the limit are not read", (t) => {
  const root = project(t, "claude-audit", { note: null });
  write(root, "huge.md", `zod 4.6.7\n${"x".repeat(300 * 1024)}`);
  assert.deepEqual(notes(root), []);
  for (let index = 0; index < 60; index += 1) write(root, `a-${String(index).padStart(2, "0")}.md`, "nothing here\n");
  write(root, "z-last.md", "zod 4.6.7\n");
  assert.deepEqual(notes(root), [], "a note sorted after the first forty Markdown files is not read");
});

test("a project with a note but no manifest, or an unreadable folder, gets no reminder and no error", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "so-v68-bare-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, NOTES), { recursive: true });
  write(root, "print-desk.md", fixture("claude-audit", "print-desk.md"));
  assert.deepEqual(notes(root), []);
  assert.deepEqual(drift(root), []);
  assert.equal(sessionStartLine(root), null);
  assert.deepEqual(notes(path.join(root, "missing")), []);
});

// Bounded Codex runs with hooks disabled: no session-start line and no route
// line reach it. It gets the managed guidance in AGENTS.md, which names the
// skill, and the skill's own text. That text has to send it to the folder.
test("with hooks disabled, project guidance leads to the decision notes in .engineering/super-outer", (t) => {
  const guidance = renderManagedGuidance();
  assert.match(guidance, /use the `super-outer` skill/);
  assert.match(guidance, /It\s+holds the procedure/);

  const skill = flat("skills/super-outer/SKILL.md");
  // Where a record goes, in the canonical name.
  assert.match(skill, /save a newly adopted dependency’s version, guide, rationale, working check and revisit condition as `\.engineering\/super-outer\/approach-<date>-<feature>\.md`, reconciled with the lockfile/);
  // Where the next session looks: the folder, so a note under any name is read.
  assert.match(skill, /On the next relevant feature, read the decision notes in that folder and rerun the check/);
  assert.doesNotMatch(skill, /read that decision and rerun its check/);

  const approach = flat("skills/super-outer/references/engineering-approach.md");
  assert.match(approach, /open its earlier decision in `\.engineering\/super-outer\/`/);
  assert.match(approach, /an older note under another name that gives the package and its version/);

  // The folder that text names is where the real note is: an agent that lists
  // it, as the text says, has the note in front of it without any hook.
  const root = project(t, "codex-audit");
  assert.deepEqual(fs.readdirSync(path.join(root, NOTES)).filter((name) => name.endsWith(".md")), ["print-desk.md"]);
});

test("the adoption line and the reference ask for reconciliation and the canonical name or a pointer, without a second field list", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "so-v68-adoption-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const projectDir = path.join(root, "project");
  fs.mkdirSync(projectDir);
  fs.writeFileSync(path.join(projectDir, "package.json"), '{"name":"fixture","private":true}');
  const result = spawnSync(process.execPath, [path.resolve("hooks/super-outer-hook.mjs"), "UserPromptSubmit"], {
    cwd: projectDir, encoding: "utf8",
    input: JSON.stringify({ cwd: projectDir, session_id: "adoption", prompt: "Upgrade our maps SDK to the next major version." }),
    env: isolatedEnv({ SUPER_OUTER_CLIENT: "claude", SUPER_OUTER_STATE_DIR: path.join(root, "state") }),
  });
  assert.equal(result.status, 0, result.stderr);
  const context = JSON.parse(result.stdout || "{}").hookSpecificOutput?.additionalContext ?? "";
  const start = context.indexOf("For a new dependency or integration");
  assert.ok(start >= 0, context);
  const line = context.slice(start, context.indexOf("engineering-approach.md).", start));
  for (const pattern of [
    /first read the decisions in \.engineering\/super-outer\//,
    /When authorized, use the vendor's public API; test the documented launcher and client/,
    /At the end, reconcile the note with the lockfile and observed check/,
    /save it there as approach-<date>-<feature>\.md/,
    /or add a one-line pointer of that name to an existing note/,
  ]) assert.match(line, pattern);
  // The references hold the field list; the line does not repeat it.
  assert.doesNotMatch(line, /resolved version, rationale, source and replayable command/);

  const approach = flat("skills/super-outer/references/engineering-approach.md");
  assert.match(approach, /At the end of a material dependency change, reconcile the note with the actual lockfile and the observed check/);
  assert.match(approach, /`approach-<date>-<feature>\.md`/);
  assert.match(approach, /one line that points to (?:it|the existing note)/);
  // One field list, as before this change.
  assert.equal(approach.match(/resolved version and lock path/g).length, 1);
});

test("a stdio server's documented launcher writes only protocol messages to stdout, tested from a fresh checkout", () => {
  const module = flat("skills/super-outer/modules/compatibility-integrations.md");
  assert.match(module, /stdio server's documented launcher must write only protocol messages to stdout/);
  assert.match(module, /package-manager wrappers print banners/);
  assert.match(module, /test the exact command the project documents, from a fresh checkout/i);
  // The builder brief and the sub-playbook say the same thing in their own words.
  assert.match(flat("skills/super-outer/references/builder-brief.md"), /from a clean install through the documented launcher/);
  assert.match(flat("skills/super-outer/modules/compatibility-integrations/subplaybooks/versions-and-contracts.md"), /Exercise the advertised launcher, including wrapper stdout/);
});
