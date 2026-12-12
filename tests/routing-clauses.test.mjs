// 6.8 repair round, review finding 16: each part of a request is read for what
// it does before the whole request is called trivial or a copy edit.
//
// - A copy edit quiets only its own part of a sentence, so a failure reported
//   beside it is still investigated.
// - A typo fix does not take the trivial-edit shortcut when another part of the
//   request reports a failure or changes a dependency.
// - A negation covers the verbs joined to the one it stands before.
//
// The second half holds the look-alikes the first 6.8 pass recorded as misread,
// each with the wording that must now be read correctly and a near wording that
// must stay quiet.
import assert from "node:assert/strict";
import test from "node:test";

import { routeTask } from "../src/router.mjs";
import { ADOPTION, INTEGRATIONS, SYMPTOM, dependencyLines, hookFixture, twoSignals } from "./helpers/routing-signals.mjs";

const route = (description, extra = {}) => routeTask({ description, ...extra });
const signals = (description) => twoSignals(route(description));

test("a copy edit quiets only its own part: a failure in the same sentence is still reported", () => {
  for (const description of [
    "Proofread the FAQ and fix the gallery that keeps freezing",
    "Proofread the FAQ, then fix the gallery that keeps freezing.",
    "Translate the welcome email and check why the gallery keeps crashing after a few photos.",
    "The export stopped working, draft a note to the customers.",
    // The failure has a clause of its own, with no verb that asks for anything.
    "Proofread the FAQ and the gallery keeps freezing",
    "Change the Save button label to Done and the gallery flashes white after I return to the app.",
    "Translate the heading, but photos go missing after I scroll back up.",
    "Rewrite the tooltip and the header disappears when I scroll.",
    "Correct the wording on the About page, and the gallery keeps crashing.",
  ]) {
    const result = route(description);
    assert.deepEqual(twoSignals(result), [SYMPTOM], description);
    assert.ok(result.selected_modules.includes(INTEGRATIONS), description);
    assert.notEqual(result.mode, "SMALL_SAFE", description);
  }
});

test("the copy part itself stays quiet, whatever failure the copy describes", () => {
  for (const description of [
    // One part, and it asks for copy.
    "Add an FAQ entry about what to do when the app returns an error or keeps crashing.",
    "Proofread the FAQ about the gallery that keeps freezing.",
    // Two parts, both about the words.
    "Proofread the FAQ and rewrite the heading about the gallery that keeps freezing.",
    "Update the FAQ and add a line saying the page stops loading on slow networks.",
    "Draft the release email and tell customers the gallery no longer goes blank.",
    "Add an FAQ entry about the crash and add a section about what to do when the app keeps crashing.",
    // A joining word inside what the copy is about.
    "List the screens where the app keeps crashing and the gallery goes blank.",
    "Write a note saying the page is slow and the gallery keeps freezing.",
    "Summarise why the app keeps crashing and the gallery goes blank.",
    "Rewrite the heading and the paragraph that says the gallery keeps freezing.",
    "Translate the error page and the banner about what happens when the page stops loading.",
    // Resolved, and an office machine, beside a copy request.
    "Draft the release email and tell customers we fixed the bug where the gallery sometimes goes blank.",
    "The office printer stopped working, draft a note to facilities.",
  ]) {
    assert.deepEqual(signals(description), [], description);
  }
});

test("a typo fix beside a reported failure routes as work with the runtime symptom", () => {
  for (const description of [
    "Fix a typo in the opening sentence. The gallery returns an error for every new member",
    "Fix a typo in the opening sentence and the gallery returns an error for every new member.",
    "Fix the spelling in the footer. Also, photos go missing after I scroll back up the gallery.",
    "The gallery keeps freezing after a few photos. Formatting only for the heading, please.",
  ]) {
    const result = route(description);
    assert.notEqual(result.mode, "SMALL_SAFE", description);
    assert.equal(result.material, true, description);
    assert.deepEqual(twoSignals(result), [SYMPTOM], description);
    assert.ok(result.selected_modules.includes(INTEGRATIONS), description);
  }
});

test("a typo fix beside a dependency change routes as work with the adoption signal", () => {
  for (const description of [
    "Fix the typo in the footer. Then switch to the newer charting library.",
    "Fix the spelling of the heading and migrate to the newer charting library.",
  ]) {
    const result = route(description);
    assert.notEqual(result.mode, "SMALL_SAFE", description);
    assert.deepEqual(twoSignals(result), [ADOPTION], description);
    assert.ok(result.selected_modules.includes(INTEGRATIONS), description);
  }
});

test("a typo fix on its own still takes the trivial-edit shortcut", () => {
  for (const description of [
    "Fix a typo in the library hours",
    "Fix a typo in the opening sentence.",
    // The failure is the subject of the copy, not a report.
    "Fix the typo in the FAQ entry about the app that keeps crashing",
    "Fix the typo in the label \"The gallery keeps freezing\".",
    // Resolved and intended failures are not reports.
    "Fix a typo in the note. We fixed the bug where the gallery goes blank.",
    "Fix the spelling. The form should return an error when the email is empty.",
    "Fix the typo in the caption and the gallery should stop loading when closed.",
    // Nothing is adopted.
    "Fix the typo in the heading of the library hours.",
    "Fix the spelling in the footer. Do not switch to the newer charting library.",
    "Fix the spelling in the footer. Don't migrate to the newer charting library or switch to another one.",
  ]) {
    const result = route(description);
    assert.equal(result.mode, "SMALL_SAFE", description);
    assert.deepEqual(result.selected_modules, [], description);
    assert.deepEqual(twoSignals(result), [], description);
  }
});

test("an explicit statement from the caller that the task is small still wins", () => {
  const description = "Fix a typo in the opening sentence. The gallery returns an error for every new member";
  assert.equal(route(description, { smallSafe: true }).mode, "SMALL_SAFE");
  assert.equal(route(description, { material: false }).mode, "SMALL_SAFE");
  assert.equal(route(description, { changedFiles: ["README.md"] }).mode, "SMALL_SAFE");
});

test("a negation covers the verbs joined to it", () => {
  for (const description of [
    "Do not install the Sentry SDK or upgrade the Slack SDK",
    "Don't install the Sentry SDK or upgrade the Slack SDK or switch to the new maps SDK.",
    "Never install the Sentry SDK nor upgrade the Slack SDK.",
    "Finish the export without installing the Sentry SDK or upgrading the Slack SDK.",
    // One object shared by a list of verbs.
    "Do not install, upgrade or add any SDK.",
    "Do not install and upgrade any SDK.",
    // A question and a condition are shared the same way.
    "How do I install the Sentry SDK or upgrade the Slack SDK?",
  ]) {
    assert.ok(!route(description).signals.includes(ADOPTION), description);
  }
});

test("a negation stops where the request turns to something else", () => {
  for (const description of [
    "Don't install the Sentry SDK, but upgrade the Slack SDK",
    "Don't install the Sentry SDK. Upgrade the Slack SDK.",
    "Do not install the Sentry SDK and then upgrade the Slack SDK.",
    "Don't touch the README, install the Sentry SDK.",
    "Install the Sentry SDK or upgrade the Slack SDK, whichever is quicker.",
  ]) {
    const result = route(description);
    assert.ok(result.signals.includes(ADOPTION), description);
    assert.ok(result.selected_modules.includes(INTEGRATIONS), description);
  }
});

test("the hook sends the investigation line for a failure reported beside a small edit", (t) => {
  const { submit } = hookFixture(t);
  for (const prompt of [
    "Proofread the FAQ and fix the gallery that keeps freezing",
    "Fix a typo in the opening sentence. The gallery returns an error for every new member",
  ]) {
    assert.deepEqual(dependencyLines(submit(prompt)), ["INVESTIGATION_LINE"], prompt);
  }
  assert.deepEqual(dependencyLines(submit("Do not install the Sentry SDK or upgrade the Slack SDK")), []);
});

// The misreadings the first 6.8 pass recorded. Each has the wording that is now
// read correctly and the near wordings that stay quiet.

test("a version or provider change raises the adoption signal", () => {
  for (const description of [
    "Update the Expo SDK to 54",
    "Update expo to SDK 54.",
    "Update the Stripe library from 14 to the latest version.",
    "Please update our dependencies to the newest versions.",
    "Move to the new maps SDK",
    "We are moving to the newer charting library next sprint.",
  ]) {
    const result = route(description);
    assert.ok(result.signals.includes(ADOPTION), description);
    assert.ok(result.selected_modules.includes(INTEGRATIONS), description);
  }
});

test("an update or a move that changes no version or provider stays quiet", () => {
  for (const description of [
    "Update the SDK docs",
    "Update the SDK version in the README",
    "Update the library opening hours to 9 to 5",
    "Update the welcome package to the latest design.",
    "Update the plugin directory listing.",
    "Update the webhook to 3 retries",
    "Update the plugin to show the new colours.",
    "Move to the plugin page",
    "Move the SDK docs to the wiki",
    "Move to the new library",
    "Move the plugin card to the top of the page.",
  ]) {
    assert.ok(!route(description).signals.includes(ADOPTION), description);
  }
});

test("installing a package named by its package name raises the adoption signal", () => {
  for (const description of [
    "We need to install react-query",
    "Install react-query for the data fetching.",
    "Please install @tanstack/react-query and wire it into the list screen.",
  ]) {
    const result = route(description);
    assert.ok(result.signals.includes(ADOPTION), description);
    assert.ok(result.selected_modules.includes(INTEGRATIONS), description);
  }
});

test("installing a household thing with a hyphen in its name stays quiet", () => {
  for (const description of [
    "We need to install wall-mounted shelves",
    "We need to install a walk-in shower",
    "We need to install anti-virus",
    "We need to install wi-fi in the meeting room.",
    "Don't install react-query.",
    "Explain how to install react-query.",
    "We need to install version 2.0 of the app on the test phones.",
  ]) {
    assert.ok(!route(description).signals.includes(ADOPTION), description);
  }
});

test("\"fixed\" that means pinned in place is not a resolved failure", () => {
  for (const description of [
    "The header is fixed at the top and disappears when I scroll",
    "The banner is fixed to the bottom of the screen and the page stops responding when I tap it.",
  ]) {
    const result = route(description);
    assert.deepEqual(twoSignals(result), [SYMPTOM], description);
    assert.ok(result.selected_modules.includes(INTEGRATIONS), description);
  }
});

test("\"fixed\" that means repaired still reads as resolved", () => {
  for (const description of [
    "The header bug is fixed and no longer disappears when I scroll",
    "The gallery was fixed on Friday, it used to go blank after a few photos.",
    "The crash was fixed at the weekend, the app stopped responding before that.",
    // Pinned in place, and nothing is failing.
    "Keep the header fixed at the top when I scroll",
    "The header is fixed at the top. Make it disappear when I scroll.",
  ]) {
    assert.deepEqual(signals(description), [], description);
  }
});

test("an \"if\" that describes what the person has to do each time is an observed failure", () => {
  for (const description of [
    "If the page stops loading I have to refresh",
    "If the gallery goes blank, users have to restart the app.",
  ]) {
    const result = route(description);
    assert.deepEqual(twoSignals(result), [SYMPTOM], description);
    assert.ok(result.selected_modules.includes(INTEGRATIONS), description);
  }
});

test("an \"if\" that asks for behaviour in a future case stays conditional", () => {
  for (const description of [
    "If the sync ever stops working, show a retry button.",
    "If the page stops loading, show a refresh button",
    "If the page stops loading the user should see a refresh button.",
    "If the sync ever stops working I have to know about it",
    "If the sync ever stops working I have to restart it, so add a restart button.",
    "If the export fails for some customers we need to notify them",
  ]) {
    assert.deepEqual(signals(description), [], description);
  }
});

test("a change that broke something carries the runtime symptom beside the adoption signal", () => {
  const result = route("Adding the Stripe SDK broke the build");
  assert.deepEqual(twoSignals(result), [ADOPTION, SYMPTOM]);
  assert.ok(result.selected_modules.includes(INTEGRATIONS));
  for (const description of [
    "Yesterday's change broke the login page.",
    "The last release has broken the export for some members.",
  ]) {
    assert.deepEqual(signals(description), [SYMPTOM], description);
  }
});

test("\"broke\" in its other senses reports no failure", () => {
  for (const description of [
    "We broke the build into two smaller steps",
    "Ravi broke the news about the new office.",
    "Make sure nothing breaks the build",
    "The change must not break the build.",
    "Adding the Stripe SDK broke the build last week. We fixed it on Friday.",
    "Write a release note saying the update broke the build for a day.",
  ]) {
    assert.ok(!route(description).signals.includes(SYMPTOM), description);
  }
});
