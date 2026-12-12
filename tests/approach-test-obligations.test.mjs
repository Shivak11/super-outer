// The approach stage's test obligations: work that replaces existing behaviour
// owes a differential test against the old system, a promise for every input
// owes a property test, and the boundary tests are read from main, where the
// builder cannot edit them. The gate that guards them starts in observe mode.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { runCli } from "../src/cli.mjs";
import { GATES_FILE, applyGate, observationsFile } from "../src/gates.mjs";
import { BOUNDARY_FILE, approachCheck, differentialObligation, obligationsToJudge, propertyPromises, recordLines, replacingWords } from "../src/test-obligations.mjs";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

const freshEnv = () => {
  const base = fs.realpathSync(tempDir("so-approach-env-"));
  return isolatedEnv({ SUPER_OUTER_DATA_DIR: path.join(base, "data"), HARNESS_KIT_DATA_HOME: path.join(base, "kit-data"), HARNESS_KIT_TEST: "1" });
};

const repo = (files) => {
  const dir = fs.realpathSync(tempDir("so-approach-repo-"));
  const g = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  g("init", "-q", "-b", "main");
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  g("add", "-A");
  g("commit", "-qm", "main");
  g("checkout", "-q", "-b", "feature");
  return { dir, g };
};

const BOUNDARY = JSON.stringify({ schema: "super-outer/boundary-tests@1", tests: [{ path: "tests/refund.test.mjs", promise: "a refund never exceeds the charge" }] });

const run = async (argv, env) => {
  let out = "";
  let err = "";
  const code = await runCli(argv, { cwd: os.tmpdir(), env, stdout: { write: (text) => { out += text; } }, stderr: { write: (text) => { err += text; } } });
  return { code, out, err, json: out.trim().startsWith("{") ? JSON.parse(out) : null };
};

test("work that replaces existing behaviour owes a differential test; small changes and writing jobs do not", () => {
  for (const request of [
    "Overhaul the checkout flow",
    "Migrate the orders table to the new schema",
    "Rewrite the sync engine in Rust",
    "Port the command line tool to Python",
    "Upgrade React to 19 across the app",
    "Move the app from Firebase to Supabase",
    "Refactor the billing module without changing behaviour",
  ]) assert.equal(differentialObligation({ request }).required, true, request);
  for (const request of [
    "Make the login button bigger",
    "Change the colour of the checkout page header",
    "Rewrite the welcome email copy",
    "Let people upgrade their plan to premium",
    "Move the logout button from the left to the right",
    "Fix the crash, and do not rewrite anything",
  ]) assert.equal(differentialObligation({ request }).required, false, request);
});

test("a major version in the change owes a differential test even when the request never says upgrade", () => {
  const bump = { project: [], dependencies: [{ name: "react", from: "18.3.1", to: "19.0.0", file: "package-lock.json" }] };
  const result = differentialObligation({ request: "Fix the date picker", bump });
  assert.equal(result.required, true);
  assert.equal(result.because.length, 1);
});

test("each promise for every input becomes a property-test obligation of its own", () => {
  const request = "Add staff roles. Every role outside the admin list is refused. A double tap on Pay charges once. Make the header blue. All users love it.";
  assert.equal(propertyPromises(request).length, 2);
  assert.equal(propertyPromises("Save then load gives the same thing").length, 1);
  assert.equal(propertyPromises("Daily caps hold across any split and time zone").length, 1);
  assert.deepEqual(propertyPromises("Make the header blue and the footer green"), []);
  assert.deepEqual(replacingWords(""), []);
});

test("boundary tests come from main: an edit on the branch is caught, and dropping one from the branch's list does not hide it", () => {
  const { dir, g } = repo({ [BOUNDARY_FILE]: `${BOUNDARY}\n`, "tests/refund.test.mjs": "assert(refund <= charge)\n" });
  fs.writeFileSync(path.join(dir, "tests/refund.test.mjs"), "assert(true)\n");
  fs.writeFileSync(path.join(dir, BOUNDARY_FILE), JSON.stringify({ schema: "super-outer/boundary-tests@1", tests: [] }));
  g("commit", "-qam", "loosen the refund test");
  const env = freshEnv();
  const result = approachCheck(dir, { request: "Fix refunds", env });
  assert.deepEqual(result.boundary.edited, [{ path: "tests/refund.test.mjs", change: "edited" }]);
  assert.equal(result.boundary.tests.length, 1);
  fs.rmSync(path.join(dir, "tests/refund.test.mjs"));
  assert.deepEqual(approachCheck(dir, { request: "Fix refunds", env }).boundary.edited, [{ path: "tests/refund.test.mjs", change: "removed" }]);
});

test("a new gate observes first: it notes what it would have stopped and lets the work go on", async () => {
  const { dir, g } = repo({ [BOUNDARY_FILE]: `${BOUNDARY}\n`, "tests/refund.test.mjs": "assert(refund <= charge)\n" });
  fs.writeFileSync(path.join(dir, "tests/refund.test.mjs"), "assert(true)\n");
  g("commit", "-qam", "loosen");
  const env = freshEnv();
  const result = await run(["approach", "check", dir, "--request", "Fix refunds"], env);
  assert.equal(result.code, 0, result.err);
  const gate = result.json.gates.find((item) => item.gate === "boundary-tests");
  assert.equal(gate.mode, "observe");
  assert.equal(gate.would_block, true);
  assert.equal(gate.blocks, false);
  const notes = fs.readFileSync(observationsFile(env), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(notes.length, 1);
  assert.equal(notes[0].gate, "boundary-tests");
  assert.equal(JSON.stringify(notes[0]).includes("refund"), false, "the note keeps counts, not paths or content");
});

test("only main can turn a gate to enforce; a branch that switches it back to observe is ignored", async () => {
  const { dir, g } = repo({
    [BOUNDARY_FILE]: `${BOUNDARY}\n`,
    "tests/refund.test.mjs": "assert(refund <= charge)\n",
    [GATES_FILE]: JSON.stringify({ gates: { "boundary-tests": "enforce" } }),
  });
  fs.writeFileSync(path.join(dir, "tests/refund.test.mjs"), "assert(true)\n");
  fs.writeFileSync(path.join(dir, GATES_FILE), JSON.stringify({ gates: { "boundary-tests": "observe" } }));
  g("commit", "-qam", "loosen and relax the gate");
  const env = freshEnv();
  const enforced = await run(["approach", "check", dir, "--request", "Fix refunds"], env);
  assert.equal(enforced.code, 1);
  assert.equal(enforced.json.gates[0].blocks, true);
  g("checkout", "-q", "main", "--", "tests/refund.test.mjs");
  const restored = await run(["approach", "check", dir, "--request", "Fix refunds"], env);
  assert.equal(restored.code, 0, restored.err);
  assert.equal(restored.json.gates[0].would_block, false);
});

test("a gate main does not mention, or sets to an unknown mode, observes", () => {
  const { dir } = repo({ [GATES_FILE]: JSON.stringify({ gates: { "boundary-tests": "sometimes" } }) });
  const env = freshEnv();
  assert.equal(applyGate({ root: dir, gate: "boundary-tests", wouldBlock: true, ref: "main", env }).blocks, false);
  assert.equal(applyGate({ root: dir, gate: "verify-before-done", wouldBlock: true, ref: "main", env }).mode, "observe");
  assert.throws(() => applyGate({ root: dir, gate: "no-such-gate", wouldBlock: true, ref: "main", env }));
});

test("the approach command takes the request once, from one place", async () => {
  const { dir } = repo({ "a.txt": "a\n" });
  const env = freshEnv();
  assert.equal((await run(["approach", "check", dir], env)).code, 2);
  assert.equal((await run(["approach", "check", dir, "--request", "x", "--stdin"], env)).code, 2);
  const file = path.join(dir, "request.txt");
  fs.writeFileSync(file, "Migrate the user records to the new store. Every account keeps its data.");
  const result = await run(["approach", "check", dir, "--request-file", file], env);
  assert.equal(result.code, 0, result.err);
  assert.equal(result.json.differential.required, true);
  assert.equal(result.json.property.length, 1);
  assert.equal(result.json.record_lines.length, 3);
});

test("a boundary entry that is a folder or a pattern covers the files under it on main, and an entry that names nothing is reported", () => {
  const list = JSON.stringify({ schema: "super-outer/boundary-tests@1", tests: [
    { path: "tests/boundary" },
    { path: "tests/contracts/*.test.mjs" },
    { path: "tests/not-there.test.mjs" },
  ] });
  const { dir } = repo({
    [BOUNDARY_FILE]: `${list}\n`,
    "tests/boundary/a.test.mjs": "assert(a)\n",
    "tests/boundary/deep/b.test.mjs": "assert(b)\n",
    "tests/contracts/c.test.mjs": "assert(c)\n",
    "tests/contracts/helper.mjs": "export {}\n",
  });
  const env = freshEnv();
  const clean = approachCheck(dir, { request: "Fix the export", env });
  assert.deepEqual(clean.boundary.edited, [], "an untouched pattern is not reported as removed");
  assert.match(clean.boundary.problem ?? "", /not-there/);
  fs.writeFileSync(path.join(dir, "tests/boundary/deep/b.test.mjs"), "assert(true)\n");
  fs.rmSync(path.join(dir, "tests/contracts/c.test.mjs"));
  fs.writeFileSync(path.join(dir, "tests/contracts/helper.mjs"), "export const x = 1;\n");
  const edited = approachCheck(dir, { request: "Fix the export", env });
  assert.deepEqual(edited.boundary.edited, [
    { path: "tests/boundary/deep/b.test.mjs", change: "edited" },
    { path: "tests/contracts/c.test.mjs", change: "removed" },
  ]);
  // A listed file that became a folder on the branch is a change, never a crash.
  fs.rmSync(path.join(dir, "tests/boundary/a.test.mjs"));
  fs.mkdirSync(path.join(dir, "tests/boundary/a.test.mjs"));
  const folder = approachCheck(dir, { request: "Fix the export", env });
  assert.ok(folder.boundary.edited.some((item) => item.path === "tests/boundary/a.test.mjs"));
});

// Invented look-alikes of the requests behind past misses: the promise is
// phrased the way people ask for it, without "every" or "upgrade".
test("promises phrased naturally still owe a property test: access, limits, queues, round trips, repeats, stored records, item actions and new inputs", () => {
  const cases = {
    access: ["Tutors can only see their own groups", "Volunteers should not be able to see donor details", "Only the author of a comment can edit it", "Hide patient notes from reception staff"],
    limits: ["Add a weekly limit of 3 bookings per member", "The basic tier allows 2 exports a day", "Cap uploads at 20 per hour"],
    queue: ["Hold messages that fail to post and post them later in order", "Push edits through an offline queue that replays them in order", "Add a retry queue for failed payments"],
    "round-trip": ["Let teachers export the gradebook to CSV and import it again", "Restore a backup of the study notes"],
    repeat: ["Stop duplicate orders when someone presses Buy twice"],
    "stored-shape": ["Change the lesson record to add a duration field", "Rename the score column in the results table"],
    "item-action": ["Add Archive to the recipe detail screen", "Let people delete a draft from the list"],
    input: ["Let other apps call the scheduler with YAML on stdin", "Accept a CSV payload on the orders webhook"],
  };
  for (const [category, requests] of Object.entries(cases)) {
    for (const request of requests) {
      const found = propertyPromises(request);
      assert.equal(found.length, 1, `${category}: ${request}`);
      assert.equal(found[0].category, category, `${category}: ${request}`);
    }
  }
  for (const request of [
    "Make the login button bigger",
    "The header should not change colour on scroll",
    "Only change the footer links",
    "Limit the card width to 600px",
    "Add a cancel button to the welcome dialog",
    "Show the JSON in the debug panel",
    "Delete the old banner",
    "Send a reminder 10 minutes before each session",
  ]) assert.deepEqual(propertyPromises(request), [], request);
});

test("replacing work phrased naturally owes a differential test, and look-alikes that change nothing do not", () => {
  for (const request of [
    "Rebuild the booking site in Remix",
    "Redesign the teacher dashboard",
    "Bump Vue to 4",
    "Update Flutter from 3 to 4",
    "Move the reports database to MySQL",
    "Replace Axios with fetch",
    "Swap Twilio for Vonage",
    "Re-implement the tokenizer in Rust",
    "Convert the extension to TypeScript",
    "Revamp the sign-up flow",
    "Trim the agent's safety rules to three lines",
    "Route every message the widget sends",
    "Help me migrate the app to Expo 52",
    "Let me port the importer to Kotlin",
  ]) assert.equal(differentialObligation({ request }).required, true, request);
  for (const request of [
    "Update the port to 3000",
    "Users can migrate their photos to a new album",
    "Let people switch their plan to yearly",
    "Redesign the logo",
    "Replace the hero image with a team photo",
    "Shorten the welcome email",
    "Add a page to the router for settings",
    "Rebuild the search index every night",
  ]) assert.equal(differentialObligation({ request }).required, false, request);
});

test("when the words are unsure the record says to judge, never a confident none", () => {
  const unsure = approachObligationLines("Add staff roles to the admin area. Switch the search to the new index.");
  assert.match(unsure.property, /judge/i);
  assert.match(unsure.differential, /judge/i);
  const plain = approachObligationLines("Make the header blue");
  assert.doesNotMatch(plain.property, /^Property tests: none promised/);
  assert.match(plain.property, /permissions|limits|queues/);
  assert.match(plain.differential, /replaces something that already works/);
});

const approachObligationLines = (request) => {
  const judge = obligationsToJudge(request);
  const [differential, property] = recordLines({
    differential: differentialObligation({ request }),
    property: propertyPromises(request),
    boundary: { tests: [], main: "main" },
    judge,
  });
  return { differential, property };
};
