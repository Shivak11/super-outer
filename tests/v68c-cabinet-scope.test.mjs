import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { isolatedEnv } from "./helpers/isolated-env.mjs";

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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "so-cabinet-scope-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  fs.writeFileSync(path.join(root, "checkin.py"), "print('hi')\n");
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "so-cabinet-state-"));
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
