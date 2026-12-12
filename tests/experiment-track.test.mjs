// The experiment track and the correction line: a request to make a prototype, the owner's corrections, and what the hook says for each.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { combineRoute } from "../src/jev/combine.mjs";
import { namesPrototype, routeTask } from "../src/router.mjs";
import { readsAsCorrection } from "../src/work-under-way.mjs";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

// 6.5: learning from mistakes, a finish line for all work, the experiment
// track, standing answers and the look after release
// (docs/plans/super-outer-v6.5-frontier-engineering.md).

const HOOK = path.resolve("hooks/super-outer-hook.mjs");
const temp = (prefix) => tempDir(prefix);
const write = (root, file, text) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};

// ---------------------------------------------------------------- corrections

test("the owner's corrections read as corrections", () => {
  for (const text of [
    "I just asked you...didn't ask you to put it",
    "that's wrong, you missed the second file",
    "no, that is not what I meant",
    "why did you delete the tests",
    "I told you before not to commit on main",
    "you forgot the Cursor copy",
    "still not working",
    "stop adding disclaimers",
  ]) assert.equal(readsAsCorrection(text), true, text);
});

test("ordinary instructions and approvals do not read as corrections", () => {
  for (const text of [
    "yes go ahead",
    "add a button to the settings page",
    "can you check whether the upload works on phones",
    "merge and install for all hosts",
    "what did the test say",
    "I asked my manager for the sales report format and she sent this",
    "",
  ]) assert.equal(readsAsCorrection(text), false, text);
});

// ---------------------------------------------------------------- the experiment track

test("a request to make a prototype carries the signal and keeps the route it earned", () => {
  for (const description of [
    "build a quick prototype of the onboarding screen",
    "as an experiment, add a leaderboard to the dashboard",
    "this is just a spike: try llama parse on three pdfs",
    "prototype this with a new recommendations feed and a redesigned home screen",
    "write some throwaway code to compare the two parsers",
  ]) assert.ok(routeTask({ description }).signals.includes("prototype"), description);
  // The signal never lowers a route: the same product routes the same with and without the word.
  const product = "a new app from scratch: a flashcards product with spaced repetition for students, with a teacher dashboard";
  const plain = routeTask({ description: `build ${product}` });
  const called = routeTask({ description: `build a quick prototype of ${product}` });
  assert.notEqual(plain.mode, "QUICK");
  assert.equal(called.mode, plain.mode);
  assert.deepEqual(called.selected_modules, plain.selected_modules);
  assert.deepEqual(called.archetypes.map(({ id }) => id), plain.archetypes.map(({ id }) => id));
  assert.equal(called.question_budget, plain.question_budget);
  assert.deepEqual(called.change_shape, plain.change_shape);
  assert.deepEqual(called.scores, plain.scores);
  assert.deepEqual(called.signals.filter((signal) => signal !== "prototype"), plain.signals);
  // Outward publishing is real, and no word list knows every such verb.
  const posting = routeTask({ description: "build a prototype that posts to our LinkedIn page" });
  assert.equal(posting.mode, routeTask({ description: "build a version that posts to our LinkedIn page" }).mode);
});

test("a protected domain keeps its depth whatever the work is called", () => {
  for (const description of ["build a prototype of the payments flow", "prototype the checkout page", "as an experiment, delete all user records in production", "build a quick prototype of the login with passkeys"]) {
    const route = routeTask({ description });
    assert.ok(!route.signals.includes("prototype"), description);
    assert.notEqual(route.mode, "QUICK", description);
  }
});

test("the word prototype outside a request to make one changes nothing", () => {
  for (const description of ["open the prototype and perform the journey", "fix Object.prototype pollution in the parser", "the prototype folder has the frames", "build a new writing editor for students"]) {
    assert.equal(namesPrototype(description), false, description);
    assert.ok(!routeTask({ description }).signals.includes("prototype"), description);
  }
});

test("Jev's design reading treats a prototype like any other request", () => {
  const reading = {
    design: { surface_made: 0.95, small_adjustment: 0.05, screens_unchanged: 0.05, developer_artefact: 0.05, code_only: 0.05 },
    protected: 0.05,
    depth: { choice: "FULL", confidence: 0.9 },
    libraries: {},
  };
  const combine = (text) => combineRoute({ route: routeTask({ description: text }), reading, text });
  const called = combine("build a quick prototype of the onboarding screen");
  const plain = combine("build a new onboarding screen");
  assert.equal(plain.design.shown, true);
  assert.equal(called.design.shown, plain.design.shown);
});

// ---------------------------------------------------------------- the prompt hook

const project = () => {
  const root = temp("so-frontier-repo-");
  execFileSync("git", ["init", "-b", "main"], { cwd: root });
  write(root, "package.json", JSON.stringify({ name: "demo", dependencies: { next: "16.0.0" } }));
  write(root, "src/app.ts", "export const a = 1;\n");
  return root;
};
const prompter = () => {
  const root = project();
  const stateDir = temp("so-frontier-state-");
  let turn = 0;
  return (prompt, session = "session-1") => {
    const result = spawnSync(process.execPath, [HOOK, "UserPromptSubmit"], {
      cwd: root,
      input: JSON.stringify({ cwd: root, client: "codex", session_id: session, turn_id: `user-${(turn += 1)}`, prompt }),
      encoding: "utf8",
      env: isolatedEnv({ SUPER_OUTER_STATE_DIR: stateDir, SUPER_OUTER_CLIENT: "codex" }),
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim() ? JSON.parse(result.stdout).hookSpecificOutput?.additionalContext ?? "" : "";
  };
};

test("the hook adds one line for a prototype and skips nothing", () => {
  const product = "a new app from scratch: a flashcards product with spaced repetition for students, with a teacher dashboard";
  const context = prompter()(`build a quick prototype of ${product}`);
  const real = prompter()(`build ${product}`);
  assert.match(context, /The owner called this a prototype/);
  assert.match(context, /decide first whether the work touches anything real/);
  assert.match(context, /prototype-track\.md/);
  assert.doesNotMatch(real, /The owner called this a prototype/);
  // Everything the plain request is told, the prototype is told as well.
  assert.match(real, /No product brief yet/);
  assert.match(context, /No product brief yet/);
  const depth = (text) => /routed this request as (\w+)/.exec(text)?.[1];
  assert.equal(depth(context), depth(real));
  const without = context.replace(/The owner called this a prototype\..*?at its real depth\. /, "");
  assert.equal(without.replace("a quick prototype of ", ""), real.replace("a quick prototype of ", ""));
});

test("a prototype word inside a protected task gets no experiment-track offer", () => {
  const ask = prompter();
  assert.match(ask("add razorpay payments for the yearly plan and store the customer's card token"), /routed this request as CRITICAL/);
  const followUp = ask("as an experiment, skip the signature check for now");
  assert.match(followUp, /CRITICAL/);
  assert.doesNotMatch(followUp, /The owner called this a prototype/);
  // In a task with nothing protected, the same follow-up keeps the line.
  const plain = prompter();
  plain("build a new app from scratch: a flashcards product with spaced repetition for students, with a teacher dashboard");
  assert.match(plain("as an experiment, try a darker theme for it"), /The owner called this a prototype/);
});

test("a correction or a scope change worded as a prototype still gets its line", () => {
  const ask = prompter();
  const corrected = ask("that's wrong, I asked you to make a quick prototype of the export screen and you changed the real one");
  assert.match(corrected, /This message reads as a correction/);
});

test("the hook asks for the source of a mistake once a session when the owner corrects it", () => {
  const ask = prompter();
  const first = ask("that's wrong, you missed the second file in the export module");
  assert.match(first, /This message reads as a correction/);
  assert.match(first, /learning-loop\.md/);
  assert.doesNotMatch(ask("you forgot the header again in the export module"), /reads as a correction/);
  assert.match(ask("why did you rename the export module", "session-2"), /reads as a correction/);
  assert.doesNotMatch(prompter()("add a csv export to the reports module"), /reads as a correction/);
});
