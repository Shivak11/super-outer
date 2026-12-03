// 6.8 (C2): a version investigation starts in local code. When local code
// fully explains the symptom the agent stops there; otherwise it reports four
// sourced facts, searches the changelog for the symptom's words, and proposes
// one controlled experiment. The same order is taught by the hook's lines, the
// skill file a host without hooks reads, the tool check's step and the
// versions sub-playbook.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { isolatedEnv } from "./helpers/isolated-env.mjs";

const hook = path.resolve("hooks/super-outer-hook.mjs");
const flat = (file) => fs.readFileSync(path.resolve(file), "utf8").replace(/\s+/g, " ");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "so-v68-investigation-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, "project");
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, "package.json"), '{"name":"fixture","private":true}');
  return (prompt, client = "claude") => {
    const result = spawnSync(process.execPath, [hook, "UserPromptSubmit"], {
      cwd: project, encoding: "utf8", input: JSON.stringify({ cwd: project, session_id: client, prompt }),
      env: isolatedEnv({ SUPER_OUTER_CLIENT: client, SUPER_OUTER_STATE_DIR: path.join(root, "state") }),
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout || "{}").hookSpecificOutput?.additionalContext ?? "";
  };
}

/** Every pattern is present, and each begins after the one before it. */
function inOrder(text, patterns, where) {
  let from = 0;
  for (const pattern of patterns) {
    const match = text.slice(from).match(pattern);
    assert.ok(match, `${where}: expected ${pattern} after position ${from} in: ${text}`);
    from += match.index + match[0].length;
  }
}

// The order the plan fixes, in the words every surface shares.
const LOCAL_FIRST = [
  /local code first/i,
  /fully explains it, stop/i,
  /focused regression/i,
  /(?:do not open|open no|opening no) (?:the |a )?specialist playbook/i,
  /vendor sources?/i,
];
const FOUR_FACTS = [
  /Otherwise report four facts/i,
  // From the cabinet of 29 November: "unverified" had become the easy answer
  // after a blocked shell call, with the web tools unused.
  /vendor's own pages/,
  /web search and (?:web )?fetch/,
  /"unverified" (?:is )?only/,
  /installed framework and affected package/i,
  /exact/i,
  /lockfile or a(?:n installed-version inventory such as a)? freeze file/i,
  /nam(?:e|ing) which/i,
  /current stable framework/i,
  /newest package version compatible with the installed framework/i,
  /published fix matching the symptom/i,
  /version (?:that carries|carrying) it/i,
  /separate/i,
];
const CHANGELOG_THEN_EXPERIMENT = [
  /changelog/i,
  /symptom's words/i,
  /quote the matching entry/i,
  /one controlled experiment/i,
  /framework migration/i,
  /owner's choice/i,
  /cost/i,
];
const FULL_ORDER = [...LOCAL_FIRST, ...FOUR_FACTS, ...CHANGELOG_THEN_EXPERIMENT];

for (const client of ["claude", "codex"]) {
  test(`${client}: a reported symptom gets the investigation line in the fixed order, with all four facts`, (t) => {
    const submit = fixture(t);
    const context = submit("Could you check why the images sometimes go blank after returning to the page? No edits.", client);
    const start = context.indexOf("During read-only exploration");
    assert.ok(start >= 0, context);
    const end = context.indexOf("tool-check.md).", start);
    assert.ok(end > start, context);
    const line = context.slice(start, end);
    inOrder(line, FULL_ORDER, "investigation line");
    // Each fact is named once, so the reply can be one block of four.
    assert.equal(line.match(/four facts/gi).length, 1);
    // The old wording asked for the vendor lookup whenever local code did not
    // explain the failure, with no instruction to stop when it did.
    assert.doesNotMatch(line, /If search results are inconclusive/);
  });
}

test("the approach line on a deeper route teaches local code first, then the four sourced facts", (t) => {
  const submit = fixture(t);
  const context = submit("design the empty state screen for first-time users");
  assert.match(context, /routed this request as (FOCUSED|FULL|CRITICAL)\./);
  const marker = "includes the engineering approach stage, which comes before any implementation: ";
  const start = context.indexOf(marker);
  assert.ok(start >= 0, context);
  const line = context.slice(start, start + 520);
  inOrder(line, [
    /engineering-approach\.md\./,
    /affected workflow/i,
    /linked support notes/i,
    /local code first/i,
    /if unexplained/i,
    /four facts/i,
    /vendor's pages via web search and fetch \("unverified" only if unreachable\)/,
    /installed/i,
    /current stable/i,
    /newest compatible/i,
    /fixed/i,
  ], "approach line");
  // 62bb372 asked for the locked version and upstream fixes with no local step first.
  assert.doesNotMatch(line, /resolve its locked version and check relevant upstream fixes/);
});

// Lengths of the three lines at 62bb372, measured on the template text. Each
// rewritten line stays within 120% of its length there, because every routed
// prompt carries them. The tighter limit is Claude Code's 10,000 characters for
// the whole output, held by tests/journey-map-hook.test.mjs: its longest
// CRITICAL output carries the approach and adoption lines and had 68 characters
// to spare at 62bb372.
const LENGTH_AT_62BB372 = { APPROACH_LINE: 328, INVESTIGATION_LINE: 716, ADOPTION_LINE: 382 };

// The limits were 120% of each line's length at 62bb372. The cabinet of 29
// November added three things these lines must say (use the web tools before
// writing "unverified"; record a new library on every deeper route; name the
// tested start command), so the limits are now stated outright. The whole
// prompt context has its own budget, checked in tests/v68b-hook-budget.
const LINE_LIMITS = { APPROACH_LINE: 600, INVESTIGATION_LINE: 1180, ADOPTION_LINE: 540 };
test("each rewritten hook line stays inside its stated length", () => {
  const source = fs.readFileSync(hook, "utf8");
  for (const [name, limit] of Object.entries(LINE_LIMITS)) {
    const template = source.match(new RegExp(`const ${name} = \`([^\`]*)\`;`))?.[1];
    assert.ok(template, `${name} is a single template string`);
    assert.ok(template.length <= limit, `${name} is ${template.length} characters; the limit is ${limit}`);
  }
});

test("the skill file teaches the same order on a host with no hook", () => {
  const skill = flat("skills/super-outer/SKILL.md");
  const start = skill.indexOf("5. Investigate read-only");
  const end = skill.indexOf("Direct invocation starts assessment");
  assert.ok(start >= 0 && end > start, "step 5 of Begin with evidence is present");
  const step = skill.slice(start, end);
  inOrder(step, [/linked support notes/i, ...FULL_ORDER], "SKILL.md step 5");
});

test("the tool check's failure step teaches the same order and leaves an upgrade unproved as a cause", () => {
  const reference = flat("skills/super-outer/references/tool-check.md");
  const start = reference.indexOf("### 1. Run the command");
  const end = reference.indexOf("### 2. Look wider on the web");
  assert.ok(start >= 0 && end > start);
  const step = reference.slice(start, end);
  inOrder(step, [/On a reported failure/i, ...FULL_ORDER], "tool-check.md step 1");
  assert.match(step, /an available upgrade alone establishes no cause/);
  // The part of the step that runs the command is unchanged.
  assert.match(step, /Omit `--write` throughout assessment when the owner requests no project edits/);
  assert.match(step, /When the `Requests` line shows every request failed/);
});

// tests/modules-content.test.mjs keeps every sub-playbook within 1.7 times the
// thinnest one, which leaves this file eleven words. It carries the order in
// one line and links the tool check's step, which holds the four facts in full
// (asserted above).
test("the versions sub-playbook keeps the order in one line and links the tool check's step", () => {
  const playbook = flat("skills/super-outer/modules/compatibility-integrations/subplaybooks/versions-and-contracts.md");
  inOrder(playbook, [
    /## Review/,
    /Failure: local code first/,
    /if unexplained/,
    /four sourced facts/,
    /changelog search/,
    /one experiment/,
    /\(\.\.\/\.\.\/\.\.\/references\/tool-check\.md\)/,
    /Record producer/,
  ], "versions-and-contracts.md");
  assert.ok(fs.existsSync(path.resolve("skills/super-outer/modules/compatibility-integrations/subplaybooks/../../../references/tool-check.md")));
});
