// Reported failures: what reads as a live failure, and what a quoted, resolved or intended failure leaves quiet.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { routeTask } from "../src/router.mjs";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

{
const hook = path.resolve("hooks/super-outer-hook.mjs");

function fixture(t) {
  const root = tempDir("outer-routing-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, "project");
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, "package.json"), '{"name":"fixture","private":true}');
  function submit(prompt, client = "claude", options = {}) {
    const input = { cwd: project, session_id: client, prompt };
    const result = spawnSync(process.execPath, [hook, "UserPromptSubmit"], {
      cwd: project, encoding: "utf8", input: JSON.stringify(input),
      env: isolatedEnv({ SUPER_OUTER_CLIENT: client, SUPER_OUTER_STATE_DIR: path.join(root, "state"), ...options }),
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout || "{}").hookSpecificOutput?.additionalContext ?? "";
  }
  return { root, project, submit };
}

test("an ordinary failure report selects compatibility investigation before prescribing an upgrade", () => {
  for (const description of [
    "Can we save favourites? The small previews sometimes go blank. Please look into it without edits.",
    "The scanner keeps freezing after a few pages. Could you find the cause?",
    "Our invoices sometimes stop loading after the service restarts.",
  ]) {
    const route = routeTask({ description });
    assert.ok(route.selected_modules.includes("compatibility-integrations"), description);
    assert.ok(route.signals.includes("runtime-symptom"), description);
  }
  assert.equal(routeTask({ description: "Fix the typo in the message about previews going blank." }).mode, "SMALL_SAFE");
});

test("investigate a reported visual state change tied to a user action", () => {
  for (const description of [
    "Some cells turn white again after reopening the inbox.",
    "An item vanishes whenever I drag it across the board.",
    "The timeline goes black while I move between days.",
  ]) {
    const route = routeTask({ description });
    assert.ok(route.signals.includes("runtime-symptom"), description);
  }
});

test("an editing or summary request quoting a failure does not claim a runtime symptom", () => {
  for (const description of [
    "Change the wording ‘stops loading’ to ‘temporarily unavailable’.",
    "Summarize a story about a baker whose oven keeps freezing.",
    "Rewrite the tooltip to say it disappears when you release the handle.",
    "Make the timeline turn white when the theme switch changes.",
  ]) {
    assert.ok(!routeTask({ description }).signals.includes("runtime-symptom"), description);
  }
  const mixed = "Update the button label. Our thumbnails disappear whenever an operator scrolls.";
  assert.ok(routeTask({ description: mixed }).signals.includes("runtime-symptom"));
});

for (const client of ["claude", "codex"]) {
  test(`${client}: read-only assessment tells the engineer how to distinguish an upstream fix from a local defect`, (t) => {
    const { project, submit } = fixture(t);
    const line = submit("Could you check why the images sometimes go blank after returning to the page? No edits.", client);
    assert.match(line, /lockfile/i);
    assert.match(line, /vendor's own pages.*(?:changelog|release notes)/i);
    assert.match(line, /stable framework.*package version compatible with the installed framework/i);
    assert.match(line, /found with web search and fetch; a blocked shell network call is no reason to stop, and "unverified" is only for a fact those tools could not reach/i);
    assert.match(line, /local.*(?:cause|defect|code)/i);
    assert.match(line, /read-only/i);
    assert.deepEqual(fs.readdirSync(project), ["package.json"]);
  });

  test(`${client}: proposed expansion gets a decision before dependent edits even without a task record`, (t) => {
    const { submit } = fixture(t);
    const line = submit("Another site wants the same booking list during network outages. Could we include that?", client);
    assert.match(line, /requirement-changes\.md/);
    assert.match(line, /(?:before.*(?:edit|build)|wait.*before.*built)/i);
  });
}

test("the diagnostic receipt reaches a material prompt only when the probe opts in with a valid token", (t) => {
  const { root, submit } = fixture(t);
  const token = "a".repeat(32);
  const prompt = "Add a way to export sales summaries for the on-call team.";
  const variable = { SUPER_OUTER_ROUTE_RECEIPT: token };
  const probe = { SUPER_OUTER_HOOK_PROBE_FILE: path.join(root, "probe.jsonl") };
  assert.doesNotMatch(submit(prompt, "no-probe", variable), /Host diagnostic receipt/);
  assert.doesNotMatch(submit(prompt, "bad", { ...probe, SUPER_OUTER_ROUTE_RECEIPT: "bad" }), /Host diagnostic receipt/);
  assert.match(submit(prompt, "yes", { ...probe, ...variable }), new RegExp("Host diagnostic receipt: " + token));
  assert.equal(submit("Fix the typo in the README.", "quiet", { ...probe, ...variable }), "");
});

// 6.8 (C3): observed-failure wording in the forms owners actually use, and the
// look-alikes that report nothing live. Still a word reader: each list below
// is a boundary the reader holds, not a measure of how often it is right.
test("6.8: ordinary observed-failure wording is read as a runtime symptom", () => {
  for (const description of [
    "Since Ravi reinstalled the project last week, the signup service returns an error for every new member.",
    "The export throws an error whenever I pick a date range.",
    "Uploading a photo gives a strange error on my phone.",
    "Sign-up is failing for all new accounts since Monday.",
    "The share button no longer works on Android.",
    "Search stopped working after yesterday's update.",
    "The home screen flashes white when I come back to the app.",
    "Photos go missing after I scroll back up the gallery.",
    "A saved draft goes missing after a restart.",
    "When I upload a photo it returns an error.",
    "We fixed the cache last week but photos still go missing.",
    "The label printer integration stopped working.",
    "I printed the report on the printer and now the app stops loading.",
    "Opening the menu makes the app stop responding.",
    "The app started to return an error yesterday.",
    "The page should load but it returns an error.",
  ]) {
    const route = routeTask({ description });
    assert.ok(route.signals.includes("runtime-symptom"), description);
    assert.ok(route.selected_modules.includes("compatibility-integrations"), description);
  }
});

test("6.8: resolved, intended, conditional, quoted, copy and physical-device wording reports no runtime symptom", () => {
  for (const description of [
    // Resolved incidents.
    "We fixed the bug where search stopped working.",
    "The bug where the gallery sometimes goes blank was fixed on Friday.",
    "Last week the export stopped working for some customers. We fixed it on Friday.",
    // Intended behaviour.
    "The form should return an error when the email is empty.",
    "The API must return an error when the token is missing.",
    "Make the importer throw an error for rows without a date.",
    "The spinner should stop loading after three seconds.",
    "Update the validator to return an error when the email is empty.",
    // Conditional or future failures.
    "If the sync ever stops working, show a retry button.",
    "If it ever fails, show a retry button.",
    "When the upload returns an error, show a retry button.",
    // Quotations.
    "Change the loading label to \"The page stops loading when you are offline\".",
    "Set the empty-state text to ‘Your photos go missing when you sign out’.",
    // FAQ and release-note copy.
    "Add an FAQ entry about what to do when the app returns an error or keeps crashing.",
    "Draft the release email. Tell customers we fixed the bug where the gallery sometimes goes blank.",
    "Write release notes saying the share button no longer works on Android 8.",
    // Physical devices.
    "The office printer stopped working, draft a note to facilities.",
    "The coffee machine stopped working again.",
    "The printer in the hallway stopped working.",
  ]) {
    assert.ok(!routeTask({ description }).signals.includes("runtime-symptom"), description);
  }
});
}

{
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
}
