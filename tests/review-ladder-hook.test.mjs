// What the prompt hook hands the assistant about the review tier. Protects:
// a page that only names sign-in or payments is not routed as protected work;
// the protected actions the word lists missed are; new behaviour gets the short
// walk without a hold (decision 11); a fix and a tidy get no walk; a request to
// read an article gets no route; and a follow-up that raises the tier is routed
// afresh instead of continuing a lower task.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { routeTask } from "../src/router.mjs";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { tierLineFor, walkReferenceFrom } from "./helpers/route-tier.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

const HOOK = path.resolve("hooks/super-outer-hook.mjs");
const ref = (name) => path.join(path.resolve("skills/super-outer/references"), name);
const WALK_REFERENCE = walkReferenceFrom(fs.readFileSync(HOOK, "utf8"), ref);
const STORY_WALK = ref("story-walk.md");

// Every fixture folder is removed when the file's tests end.
const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
const fixture = () => {
  const root = tempDir("super-outer-ladder-repo-");
  const stateDir = tempDir("super-outer-ladder-state-");
  made.push(root, stateDir);
  spawnSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  fs.writeFileSync(path.join(root, "app.js"), "// existing product code\n");
  return { root, stateDir };
};

let turn = 0;
const say = ({ root, stateDir }, prompt, session = "ladder-session") => {
  const result = spawnSync(process.execPath, [HOOK, "UserPromptSubmit"], {
    cwd: root,
    input: JSON.stringify({ cwd: root, client: "codex", session_id: session, turn_id: `t-${(turn += 1)}`, prompt }),
    encoding: "utf8",
    env: isolatedEnv({ SUPER_OUTER_STATE_DIR: stateDir, SUPER_OUTER_CLIENT: "codex", SUPER_OUTER_JEV: "off" }),
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout || "{}").hookSpecificOutput?.additionalContext ?? "";
};

test("a request that only names sign-in or payments is not routed as protected work, and the session is told when it would be", () => {
  for (const prompt of ["Make the login button bigger", "Change the colour of the checkout page header", "Update the payment success message text"]) {
    const context = say(fixture(), prompt);
    assert.doesNotMatch(context, /routed this request as CRITICAL/, prompt);
    assert.ok(context.includes(tierLineFor(prompt, { walkReference: WALK_REFERENCE })), prompt);
    // One plain line says the floor does not apply and when it would.
    assert.match(context, /protected floor does not apply/, prompt);
    assert.match(context, /\bT3\b/, prompt);
    // No sign-in or payments library, and no twelve-question allowance.
    assert.doesNotMatch(context, /archetypes\/(?:authentication|payments-subscription)\.json/, prompt);
    assert.doesNotMatch(context, /up to 12\b/, prompt);
  }
});

test("a look change beside a sign-in or payment change in everyday words is routed as protected work, and never told the floor does not apply", () => {
  for (const prompt of [
    "Make the login button bigger and stop asking for the one-time code",
    "Change the colour of the checkout page header and skip the stock check",
  ]) {
    const context = say(fixture(), prompt);
    assert.match(context, /routed this request as CRITICAL\./, prompt);
    assert.doesNotMatch(context, /protected floor does not apply/, prompt);
  }
});

test("dropping a table, relaxing a safety hook and changing CI or install are routed as protected work", () => {
  for (const prompt of [
    "Drop the legacy_orders table after migrating its rows into the orders table",
    "Relax the PreToolUse safety hook so git push --force is allowed on feature branches",
    "Change the CI workflow and the install script so plugins install from the release tag instead of main",
  ]) {
    const context = say(fixture(), prompt);
    assert.match(context, /routed this request as CRITICAL\./, prompt);
    assert.ok(context.includes(tierLineFor(prompt, { walkReference: WALK_REFERENCE })), prompt);
    assert.equal(routeTask({ description: prompt }).review_tier.floor, "T3", prompt);
  }
});

test("new behaviour gets the short walk and is not held; a fix and a tidy get no walk", () => {
  const feature = "Add a due date field to tasks and show it in the task list";
  const context = say(fixture(), feature);
  assert.match(context, /routed this request as FOCUSED\./);
  assert.ok(context.includes(tierLineFor(feature, { walkReference: WALK_REFERENCE })));
  assert.ok(context.includes(STORY_WALK), "the short walk names where it is described");
  assert.doesNotMatch(context, /nothing is built until the owner replies/i);
  assert.doesNotMatch(context, /journey-map\.md/);
  for (const prompt of ["The row count in the export summary is off by one, fix it", "Rename the helper function formatDate to formatDisplayDate across the codebase"]) {
    const quiet = say(fixture(), prompt);
    assert.ok(quiet.includes(tierLineFor(prompt, { walkReference: WALK_REFERENCE })), prompt);
    assert.equal(quiet.includes(STORY_WALK), false, prompt);
  }
});

test("a new product still waits for the owner, and its walk is said once, by the hold", () => {
  const prompt = "Build me an app that lets students record mock interviews";
  const context = say(fixture(), prompt);
  assert.match(context, /nothing is built until the owner replies/i);
  assert.ok(context.includes(tierLineFor(prompt, { walkReference: WALK_REFERENCE, held: true })));
  assert.equal(context.split("A short walk for new behaviour").length - 1, 0);
});

test("an overhaul worded without the overhaul change shape still waits for the owner", () => {
  const prompt = "Redo the design package for the site";
  assert.notEqual(routeTask({ description: prompt }).change_shape.shape, "major_overhaul");
  assert.match(say(fixture(), prompt), /nothing is built until the owner replies/i);
});

test("a failure-mode library adds modes to check, not questions, and the route says so", () => {
  // Until 7.0 a matched library raised the allowance to twelve, and the skill
  // still says so until its word-cap cut; the route says the modes share it.
  const prompt = "Build a website for my bakery";
  const decision = routeTask({ description: prompt });
  assert.ok(decision.archetypes.length > 0);
  const context = say(fixture(), prompt);
  assert.ok(context.includes(`Question allowance: up to ${decision.question_budget} (`), context);
  assert.match(context, /archetypes\/[a-z-]+\.json\. Each mode is checked against the repository first; one it answers is reported as settled, not asked, and the rest share the allowance\./);
});

test("a request to read an article gets no route at all", () => {
  assert.equal(say(fixture(), "Read this article and summarise it"), "");
});

test("a follow-up whose tier is above the task's is routed afresh", () => {
  const fx = fixture();
  // A FOCUSED task with a T2 reading ...
  const task = "Investigate why the new editor is slow on long documents";
  const first = say(fx, task);
  assert.match(first, /routed this request as FOCUSED\./);
  assert.equal(routeTask({ description: task }).review_tier.tier, "T2");
  // ... and a short follow-up inside it continues it.
  assert.match(say(fx, "check the scroll handler too"), /already in progress/);
  // A short follow-up that is a release is T3, so it is routed on its own.
  const release = "now cut a release candidate";
  assert.equal(routeTask({ description: release }).review_tier.tier, "T3");
  const context = say(fx, release);
  assert.doesNotMatch(context, /already in progress/);
  assert.match(context, /Review tier T3/);
});
