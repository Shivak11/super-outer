import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

// v5.10: the prompt hook points new work at the product brief and story walk,
// reads the brief's header for stated demand, and asks for the assumption
// check on changes a customer will see.

const HOOK = path.resolve("hooks/super-outer-hook.mjs");
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const repo = ({ brief = null } = {}) => {
  const root = tempDir("super-outer-brief-repo-");
  git(root, "init", "-b", "main");
  // The product already has code: these tests are about work on an existing product, not a first build in an empty project.
  fs.writeFileSync(path.join(root, "app.js"), "// existing product code\n");
  fs.writeFileSync(path.join(root, "README.md"), "fixture\n");
  if (brief !== null) {
    fs.mkdirSync(path.join(root, ".engineering/super-outer"), { recursive: true });
    fs.writeFileSync(path.join(root, ".engineering/super-outer/product-brief.md"), brief);
  }
  return root;
};

const contextFor = (root, prompt) => {
  const env = isolatedEnv({
    SUPER_OUTER_STATE_DIR: tempDir("super-outer-brief-state-"),
    SUPER_OUTER_CLIENT: "codex",
    SUPER_OUTER_JEV: "off",
  });
  const result = spawnSync(process.execPath, [HOOK, "UserPromptSubmit"], {
    cwd: root,
    input: JSON.stringify({ cwd: root, client: "codex", session_id: "brief-session", turn_id: "user-1", prompt }),
    encoding: "utf8",
    env,
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout || "{}").hookSpecificOutput?.additionalContext ?? "";
};

// 6.8: each line that can hold a build has two wordings. A request that only
// asks for the build gets the waiting one. A request that also delegates the
// means or the go-ahead gets the granted one (tests/build-grant-hook.test.mjs
// compares whole outputs). The tests below that pinned the waiting wording
// now pin both.
const DELEGATES = " You may choose and install the libraries you need.";
const WAITS = /nothing is built until the owner replies/i;

const header = (fields) => `---\nschema: super-outer-product-brief/1\n${fields}\nupdated: 2026-10-12\n---\n\n# Product brief\n`;

test("new work without a brief is pointed at the story walk and the brief interview", () => {
  for (const prompt of [
    "Build a chat app with realtime messaging for 50k users",
    "Add memory to my existing agent so it remembers each user",
    "Build me an app that lets students record mock interviews",
    "Build me a simple to-do list app just for myself",
  ]) {
    const context = contextFor(repo(), prompt);
    assert.match(context, /No product brief/, prompt);
    assert.match(context, /story-walk\.md/, prompt);
    assert.match(context, /outside this task's question allowance/, prompt);
    // 6.6: the journey map sits between the brief interview and the story walk.
    assert.match(context, /Super-outer first builds the people record, then runs the brief interview, writes the journey map with the owner phase by phase, walks one customer's story through the simplest design and looks up how this kind of system is built \([^)]+product-brief\.md, [^)]+journey-map\.md and [^)]+story-walk\.md\)\./, prompt);
    // Waiting branch: the owner sees the plan first, defaults or not.
    assert.match(context, /The owner sees that plan, and nothing is built until the owner replies, including when the owner asked for defaults\./, prompt);
    assert.doesNotMatch(context, /The owner authorised this build/, prompt);
  }
});

test("new work without a brief that the owner authorised is told to prepare the same three records and build", () => {
  for (const prompt of [
    "Build a chat app with realtime messaging for 50k users",
    "Add memory to my existing agent so it remembers each user",
    "Build me an app that lets students record mock interviews",
    "Build me a simple to-do list app just for myself",
  ]) {
    const context = contextFor(repo(), `${prompt}.${DELEGATES}`);
    // Granted branch: the same brief, journey map and walk, then the build.
    assert.match(context, /The owner authorised this build within the limits in this request\. Build the people record, then prepare the brief, journey map and customer story walk \([^)]+product-brief\.md, [^)]+journey-map\.md, [^)]+story-walk\.md\)\. If the request leaves open who will use it, or in which app or on which device, and the build depends on that, ask that one question first\. Otherwise show the plan and assumptions, then build the authorised parts this turn\./, prompt);
    assert.match(context, /The brief interview sits outside the question allowance\./, prompt);
    assert.doesNotMatch(context, /No product brief/, prompt);
    assert.doesNotMatch(context, WAITS, prompt);
  }
});

test("the three files the no-brief line names exist, in the order brief, journey map, story walk", () => {
  const context = contextFor(repo(), "Build me an app that lets students record mock interviews");
  const line = /No product brief yet, and this request reads as new work\..*?The interview sits outside this task's question allowance\./.exec(context)?.[0] ?? "";
  const named = line.match(/[^\s(,]+\.md/g) ?? [];
  assert.deepEqual(named.map((file) => path.basename(file)), ["product-brief.md", "journey-map.md", "story-walk.md"], line);
  for (const file of named) assert.ok(fs.existsSync(file), `the line names a missing file: ${file}`);
});

test("the granted line names the same three files, in the same order", () => {
  const context = contextFor(repo(), `Build me an app that lets students record mock interviews.${DELEGATES}`);
  const line = /The owner authorised this build within the limits in this request\..*?The brief interview sits outside the question allowance\./.exec(context)?.[0] ?? "";
  const named = line.match(/[^\s(,)]+\.md/g) ?? [];
  assert.deepEqual(named.map((file) => path.basename(file)), ["product-brief.md", "journey-map.md", "story-walk.md"], line);
  for (const file of named) assert.ok(fs.existsSync(file), `the line names a missing file: ${file}`);
});

test("a fix never starts the brief interview", () => {
  for (const prompt of [
    "Fix the crash when the upload fails on a slow network",
    "The chat bubble colour is wrong",
    "Rename the helper in the upload module",
    // A go-ahead on a fix is still a fix: neither wording of the brief line is sent.
    "Fix the crash when the upload fails on a slow network. Go ahead and implement the fix, don't wait for me.",
  ]) {
    const context = contextFor(repo(), prompt);
    assert.doesNotMatch(context, /No product brief/, prompt);
    assert.doesNotMatch(context, /journey map|journey-map\.md/, prompt);
    assert.doesNotMatch(context, /The owner authorised this build/, prompt);
  }
});

test("an existing brief is read, not asked for again", () => {
  const root = repo({ brief: header("kind: chat app\ndaily_users: 800") });
  assert.doesNotMatch(contextFor(root, "Build a chat app with realtime messaging for 50k users"), /No product brief/);
});

test("a brief that records heavy use brings in the scale specialist", () => {
  const busy = repo({ brief: header("kind: marketplace\ndaily_users: 25000") });
  assert.match(contextFor(busy, "Add a filter to the orders page"), /product brief records about 25,000 people a day/);
  const spike = repo({ brief: header("kind: marketplace\nlaunch_spike: true") });
  assert.match(contextFor(spike, "Add a filter to the orders page"), /product brief records a launch spike/);
  const quiet = repo({ brief: header("kind: marketplace\ndaily_users: 500") });
  assert.doesNotMatch(contextFor(quiet, "Add a filter to the orders page"), /product brief records/);
});

test("a change a customer will see asks for the assumption check", () => {
  assert.match(contextFor(repo(), "Add a filter to the orders page"), /reply 'ok' or correct any line/);
  assert.doesNotMatch(contextFor(repo(), "Fix the button on the pricing page."), /reply 'ok' or correct any line/);
  // Waiting branch: the block is confirmed before the build.
  assert.match(contextFor(repo(), "Add a filter to the orders page"), /asks the owner to reply 'ok' or correct any line, before it is built\. That block counts as one question: [^ ]+product-intent\.md\./);
});

test("a change a customer will see, authorised by the owner, shows the assumptions and proceeds", () => {
  const context = contextFor(repo(), `Add a filter to the orders page.${DELEGATES}`);
  assert.match(context, /Show customer-visible assumptions in one block \([^)]+product-intent\.md\)\. Proceed this turn on delegated choices\. Ask about any remaining owner choice before building what depends on it\. That question counts once\./);
  assert.doesNotMatch(context, /reply 'ok' or correct any line|before it is built/);
  // A fix gets neither wording.
  assert.doesNotMatch(contextFor(repo(), "Fix the button on the pricing page. Go ahead and make it work."), /assumptions/);
});

test("with a brief, a new kind of system is pointed at the story walk without re-asking the brief", () => {
  const root = repo({ brief: header("kind: tutoring web app\ndaily_users: 3000") });
  const context = contextFor(root, "Add memory to the tutor bot so it remembers what each student struggled with last week");
  assert.match(context, /story-walk\.md/);
  assert.match(context, /A product brief exists/);
  assert.doesNotMatch(context, /No product brief/);
  // A small feature in a product that has a brief needs only the assumption check.
  // 6.6: the same line names the journey map for work that reshapes the system.
  assert.match(context, /journey-map\.md/);
  assert.match(context, /writes the journey map with the owner, or changes the rows this work touches when a map is recorded/);
  // Waiting branch: the plan is shown and the build waits.
  assert.match(context, /shows the owner the plan\. Nothing is built until the owner replies\./);
  // From 7.0 (owner decision 11) a filter is new behaviour, so it gets the
  // short walk: no journey map, and nothing waits for the owner.
  const filter = contextFor(root, "Add a filter to the orders page");
  assert.doesNotMatch(filter, /journey-map\.md/);
  assert.match(filter, /story-walk\.md/);
  assert.doesNotMatch(filter, /Nothing is built until the owner replies|nothing is built until the owner replies/);
  // A fix never gets the walk.
  assert.doesNotMatch(contextFor(root, "Fix the crash when the tutor bot gets an empty answer"), /story-walk\.md/);
});

test("a plain new feature without a brief is offered a drafted brief, never held for it", () => {
  const context = contextFor(repo(), "Add a filter to the orders page");
  assert.match(context, /offers the interview/);
  assert.doesNotMatch(context, /before anything is built/);
});

test("with a brief, a new kind of system the owner authorised reuses the brief and proceeds", () => {
  const root = repo({ brief: header("kind: tutoring web app\ndaily_users: 3000") });
  const context = contextFor(root, `Add memory to the tutor bot so it remembers what each student struggled with last week.${DELEGATES}`);
  assert.match(context, /Read \.engineering\/super-outer\/product-brief\.md and reuse its answers\. Update the affected journey rows \([^)]+journey-map\.md\) and walk the changed customer story \([^)]+story-walk\.md\)\. Show the revised plan and proceed this turn within the owner's stated limits\. Pause dependent work for any new owner decision\./);
  assert.doesNotMatch(context, /A product brief exists|No product brief/);
  assert.doesNotMatch(context, WAITS);
  // A small feature in a product that has a brief still gets no walk line.
  // From 7.0 it gets the short walk, never the full one with the journey map.
  assert.doesNotMatch(contextFor(root, `Add a filter to the orders page.${DELEGATES}`), /journey-map\.md|walk the changed customer story/);
});

// 7.3 review: the hook names the people record only for a new product, a new
// kind of system or an overhaul of what people see. A replacement or a rewrite
// behind the screens still waits for the brief or the walk, without it.
const WITH_BRIEF = () => repo({ brief: header("kind: tutoring web app\ndaily_users: 3000") });
const GO_AHEAD = " You may choose the libraries you need. Go ahead and build it.";
const HOLDS = { waiting: /No product brief yet, and this request reads as new work|A product brief exists/, granted: /The owner authorised this build within|reuse its answers/ };

test("a replacement or a rewrite behind the screens never names the people record", () => {
  for (const prompt of [
    "Replace our Postgres database with Cloudflare D1",
    "Replace the payment provider with Razorpay",
    "Rewrite the sync engine",
  ]) {
    for (const root of [repo(), WITH_BRIEF()]) {
      for (const [kind, tail] of [["waiting", ""], ["granted", GO_AHEAD]]) {
        const context = contextFor(root, `${prompt}.${tail}`);
        assert.match(context, HOLDS[kind], `${prompt} (${kind}) still gets its brief or walk line`);
        assert.doesNotMatch(context, /people record/, `${prompt} (${kind})`);
      }
    }
  }
});

test("with a brief, an overhaul of what people see or a new product names the people record", () => {
  for (const prompt of [
    "Overhaul the whole dashboard experience for teachers",
    "Build a new booking app for my salon",
  ]) {
    for (const [kind, tail] of [["waiting", ""], ["granted", GO_AHEAD]]) {
      const context = contextFor(WITH_BRIEF(), `${prompt}.${tail}`);
      assert.match(context, kind === "waiting" ? /A product brief exists/ : /reuse its answers/, `${prompt} (${kind})`);
      assert.match(context, /people record, or reuses? it when it is under 90 days old/, `${prompt} (${kind})`);
    }
    // Without a brief, the brief line names it as before.
    assert.match(contextFor(repo(), `${prompt}.`), /Super-outer first builds the people record, then runs the brief interview/, prompt);
  }
});
