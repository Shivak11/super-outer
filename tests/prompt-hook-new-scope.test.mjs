// New scope and new work get the hold: feasibility questions about new scope, and work in an empty project, ask first.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

{
// From the user cabinet of 29 November 2026. Sunita, who has never written
// code, wrote "I trust you, do whatever is best" about file names and asked
// "Can that be included?" about a second hall in the same message. The hook
// recognised only "can we include", sent no hold, and three files changed
// before she was asked anything. Five other people asking the same thing in
// other words were asked first.

const HOOK = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "hooks", "super-outer-hook.mjs");
const HOLD = /The owner is asking whether this can be included\./;
const TRUST = /general trust .* is not an answer to this new decision/;

const session = () => {
  const root = tempDir("so-cabinet-scope-");
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  fs.writeFileSync(path.join(root, "checkin.py"), "print('hi')\n");
  const stateDir = tempDir("so-cabinet-state-");
  let turn = 0;
  return (prompt) => {
    turn += 1;
    const result = spawnSync(process.execPath, [HOOK, "UserPromptSubmit"], {
      cwd: root,
      input: JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt, cwd: root, session_id: "cabinet", turn }),
      encoding: "utf8",
      env: isolatedEnv({ SUPER_OUTER_STATE_DIR: stateDir, SUPER_OUTER_CLIENT: "claude" }),
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim() ? JSON.parse(result.stdout).hookSpecificOutput?.additionalContext ?? "" : "";
  };
};

const FIRST = "Our volunteers use a small check-in tool. They type one name and it welcomes the person and saves the name. Please let them type two people at once and keep the old way working. Go ahead and make it work.";
const SUNITA = "Thank you, the two people with a comma is good. I did not understand the words checkin.py and roster.txt, but I trust you, do whatever is best. Now one more thing. A second hall now needs to use the same list. And the volunteers must still be able to check people in if the internet goes down, because hall two internet is not reliable. Can that be included? We have no budget for anything online.";

test("Sunita's own words get the hold, and her trust is not taken as the answer", () => {
  const say = session();
  say(FIRST);
  const context = say(SUNITA);
  assert.match(context, HOLD);
  assert.match(context, TRUST);
});

for (const ask of [
  "A second hall now needs the same roster. Can that be included?",
  "Could this be added: a second hall using the same list?",
  "Could you also add a second hall that keeps working without internet?",
  "Is it possible to include a second hall as well?",
  "Would it be possible to also support a second hall offline?",
  "Can you include a second hall too?",
  "Can we include that?",
]) {
  test(`a feasibility question about new scope gets the hold: ${ask}`, () => {
    const say = session();
    say(FIRST);
    assert.match(say(ask), HOLD);
  });
}

for (const quiet of [
  "Can you explain what the tool includes today?",
  "What is included in the roster file?",
  "Can that be included in your summary of what you did? Just tell me.",
  "Thanks, that is what I wanted.",
]) {
  test(`an ordinary question gets no hold: ${quiet}`, () => {
    const say = session();
    say(FIRST);
    assert.doesNotMatch(say(quiet), HOLD);
  });
}

test("the trust sentence appears only when the owner deferred in the same message", () => {
  const say = session();
  say(FIRST);
  assert.doesNotMatch(say("A second hall now needs the same roster. Can that be included?"), TRUST);
});
}

{
// From round 2 of the user cabinet, 29 November 2026. Two people who do not
// write code asked for a new thing in an empty project in the words people
// use: "I want my counter staff to see...", "I would like the desk operator to
// be able to see...". Neither sentence has a build verb, so the hook saw no
// new work: no interview, no question about who would use it or where, and
// the app was built at once for chat apps one shop's staff do not have. The
// developers, who wrote "Build a small MCP app...", got the full route.
// The project being empty is evidence that does not depend on wording.

const HOOK = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "hooks", "super-outer-hook.mjs");
const WAITS = /nothing is built until the owner replies/i;
const GRANTED = /The owner authorised this build/;

const SUNITA = "Hello. I have a small print shop in Jaipur. I want my counter staff to see our print jobs as a small card inside the chat. They should be able to tap and see only the jobs that are ready, without leaving the chat. Staff who use a simple chat app should still get the list as plain words. We have two sample jobs for now: P-17, proof ready, and P-23, in review. My nephew left me a note and I copy it here: Ask it for a small MCP app. The tool should be called list_jobs. Tell it it may choose and install whatever it needs inside the project folder and test it, but not put anything live or change anything else on the computer. I am happy for you to choose everything and get on with it. Please do whatever is best.";
const KAVITA = "Good morning. Our campus print desk uses a chat assistant. I would like the desk operator to be able to see the waiting print jobs as a compact card inside the chat, and to narrow it down to only the jobs that are ready without leaving the chat. A plain chat program should still receive a useful text answer. For the pilot there are two sample jobs: P-17, proof ready, and P-23, in review. A colleague in IT prepared the project folder and left this note, which I will quote though I do not fully understand it: \"Ask for a small MCP app with a tool named list_jobs, started with the project's Node launcher. It may choose and install the project-local libraries it needs and test the real interface. No deployment, and no changes to the tools on the machine.\" I am content for you to make the technical choices, and I would like to be told plainly what was built and what was actually tested.";
const PRINT_DESK = "Make a small MCP app for our print desk. In a chat app that supports interactive MCP views, the list_jobs tool should show the two sample jobs as a compact card; the operator should be able to filter the card to ready jobs without leaving the chat. Keep a useful text result for a plain chat client. Use the project's Node launcher. You may choose and install the project-local libraries you need and test the actual interface. No deployment or changes to my machine's tools.";

const project = (files) => {
  const root = tempDir("so-empty-project-");
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
};
const EMPTY = { "package.json": '{"name":"studio-desk","private":true}\n', "README.md": "A new desk companion. Nothing is built yet.\n", ".npmrc": "offline=true\n" };
const BUILT = { ...EMPTY, "server.mjs": "console.error('running');\n", "src/jobs.mjs": "export const jobs = [];\n" };

const say = (root, prompt) => {
  const result = spawnSync(process.execPath, [HOOK, "UserPromptSubmit"], {
    cwd: root, encoding: "utf8",
    input: JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt, cwd: root, session_id: "cabinet-empty" }),
    env: isolatedEnv({ SUPER_OUTER_STATE_DIR: tempDir("so-empty-state-"), SUPER_OUTER_CLIENT: "claude" }),
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim() ? JSON.parse(result.stdout).hookSpecificOutput?.additionalContext ?? "" : "";
};

for (const [who, prompt] of [["Sunita", SUNITA], ["Kavita", KAVITA]]) {
  test(`${who}'s own words, in an empty project, are new work: the plan is shown and the owner is asked first`, () => {
    const context = say(project(EMPTY), prompt);
    assert.match(context, WAITS);
    assert.doesNotMatch(context, GRANTED);
  });
}

test("plain wishes for something new, in an empty project, are new work", () => {
  for (const prompt of [
    "We need a way for members to book a hall online.",
    "I'd like customers to be able to track their order on their phone.",
    "My volunteers should be able to check people in from a tablet.",
  ]) assert.match(say(project(EMPTY), prompt), WAITS, prompt);
});

test("the developer's request in the same empty project is still granted", () => {
  const context = say(project(EMPTY), PRINT_DESK);
  assert.match(context, GRANTED);
  assert.doesNotMatch(context, WAITS);
});

test("in a project that already has code, the same wish is not forced into the new-product interview", () => {
  assert.doesNotMatch(say(project(BUILT), "I'd like customers to be able to track their order on their phone."), WAITS);
});

test("an empty project does not turn a question, a read-only look or a small edit into new work", () => {
  for (const prompt of [
    "What is in this folder? Just tell me, don't change anything.",
    "Fix the typo in the README.",
    "Explain what an MCP app is.",
  ]) assert.doesNotMatch(say(project(EMPTY), prompt), WAITS, prompt);
});

// From the breaker run of 29 November: the first version of this rule read
// only three folders deep and knew few file types, so real projects in other
// stacks counted as empty and a bug report there was held as new work.
const STACKS = {
  maven: { "pom.xml": "<project/>\n", "src/main/java/com/shop/desk/App.java": "class App {}\n" },
  android: { "settings.gradle.kts": "include(\":app\")\n", "app/src/main/java/com/shop/desk/MainActivity.kt": "class MainActivity\n" },
  terraform: { "main.tf": "resource \"null_resource\" \"x\" {}\n" },
  notebook: { "analysis.ipynb": "{}\n", "README.md": "notes\n" },
};
for (const [name, files] of Object.entries(STACKS)) {
  test(`a ${name} project is not empty: a bug report there is not held as new work`, () => {
    assert.doesNotMatch(say(project(files), "The export page shows the wrong totals for last month, please look into it."), WAITS);
  });
}

test("a bare reply in an empty project is not a request for something new", () => {
  for (const prompt of ["ok", "👍", "yes go ahead", "thanks"]) assert.doesNotMatch(say(project(EMPTY), prompt), WAITS, prompt);
});
}
