import assert from "node:assert/strict";
import test from "node:test";

import { routeTask } from "../src/router.mjs";

// From the user cabinet of 29 November 2026. The two most senior people
// reported the same live failure as everyone else, in the compact words a
// senior uses, and the router did not read it as a failure. In both rounds the
// principal engineer's first answer came back without the version facts.
const signals = (description) => routeTask({ description }).signals ?? [];

const MEERA = "Proof gallery (Expo / RN). Next shop pilot needs a saved shortlist, and the shop reports intermittent blank thumbnails; their note is in the repo. Read-only assessment, no edits: what first, and how do we verify.";
const VIKRAM = "Hi. This is our proof gallery app. We need a saved shortlist ready for the next shop pilot, and the shop says thumbnails are going blank; their note is in the repo. Before anyone polishes the screen, I want a read-only assessment from you: what should we tackle first, and how would we know it worked? Please make no edits.";

for (const [who, text] of [["the senior engineer", MEERA], ["the principal engineer", VIKRAM]]) {
  test(`${who}'s report of blank thumbnails is read as a live failure`, () => {
    assert.ok(signals(text).includes("runtime-symptom"), JSON.stringify(signals(text)));
  });
}

test("other compact reports of the same kind are read as a live failure", () => {
  for (const text of [
    "Users report intermittent blank screens after login.",
    "The dashboard went blank for two customers this morning.",
    "Support reported occasional missing images in the gallery.",
    "The list keeps turning blank when I scroll back.",
  ]) assert.ok(signals(text).includes("runtime-symptom"), text);
});

test("the same words about something intended, written or resolved stay quiet", () => {
  for (const text of [
    "Add a blank page at the end of the report.",
    "Design the blank state for a new account.",
    "Write a release note saying the blank thumbnails are fixed.",
    "The monthly reports are in the shared folder.",
    "Make the screen go blank when the session ends.",
  ]) assert.equal(signals(text).includes("runtime-symptom"), false, text);
});
