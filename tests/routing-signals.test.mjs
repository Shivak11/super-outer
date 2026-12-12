// 6.8, C3: a request reaches the integrations specialist because of what it
// does (adds or changes a dependency or connection; reports a live failure),
// not because it holds a trigger word. Specialist, depth and signal are
// asserted separately for every prompt named in the plan; the hook's lines are
// in prompt-hook-routing-lines.test.mjs.
import assert from "node:assert/strict";
import test from "node:test";

import { routeTask } from "../src/router.mjs";
import { ADOPTION, INTEGRATIONS, SYMPTOM, frozen, twoSignals } from "./helpers/routing-signals.mjs";

const route = (description, extra = {}) => routeTask({ description, ...extra });
const named = frozen.named_prompts;
const positives = named.filter((row) => row.group === "positive");
const controls = named.filter((row) => row.group === "quiet-control");

test("the frozen file names every positive and quiet control the plan lists", () => {
  assert.deepEqual(positives.map((row) => row.id), [
    "mcp-print-desk", "holdout-u-pydantic", "photos-go-missing", "copy-edit-then-live-symptom", "upgrade-to-cure-symptom",
  ]);
  assert.equal(controls.length, 23);
  // The two audit requests are kept word for word.
  assert.match(positives[0].text, /^Make a small MCP app for our print desk\. .* No deployment or changes to my machine's tools\.$/);
  assert.match(positives[1].text, /^Since Ravi reinstalled the project last week, the signup service returns an error for every new member\./);
});

// From 7.0 a request whose object is not software gets no route (plan §1,
// src/request-owner.mjs): a blog post about the SDK and a note to facilities
// about a printer were QUICK in the 6.8 record and are now SMALL_SAFE, with
// the not-software signal and still no integrations specialist.
const NOT_SOFTWARE_FROM_7_0 = new Set(["sdk-blog-post-our", "sdk-blog-post-the", "physical-printer"]);

for (const row of named) {
  test(`specialist, ${row.group}: ${row.id}`, () => {
    assert.deepEqual([...route(row.text).selected_modules].sort(), row.expected.modules, row.text);
  });
  test(`depth, ${row.group}: ${row.id}`, () => {
    if (NOT_SOFTWARE_FROM_7_0.has(row.id)) {
      assert.equal(row.expected.mode, "QUICK", "the 6.8 record");
      assert.equal(route(row.text).mode, "SMALL_SAFE", row.text);
      assert.ok(route(row.text).signals.includes("not-software"), row.text);
      return;
    }
    assert.equal(route(row.text).mode, row.expected.mode, row.text);
  });
  test(`signal, ${row.group}: ${row.id}`, () => {
    assert.deepEqual(twoSignals(route(row.text)), row.expected.signals, row.text);
  });
}

test("every positive reaches the integrations specialist", () => {
  for (const row of positives) assert.ok(route(row.text).selected_modules.includes(INTEGRATIONS), row.id);
});

test("no quiet control reaches the integrations specialist or carries either signal", () => {
  for (const row of controls) {
    const result = route(row.text);
    assert.ok(!result.selected_modules.includes(INTEGRATIONS), row.text);
    assert.deepEqual(twoSignals(result), [], row.text);
  }
  assert.equal(route("Fix a typo in the library hours").mode, "SMALL_SAFE");
  // The plan's own wording of the conditional control, beside the frozen one.
  assert.deepEqual(twoSignals(route("If it ever fails, show a retry button.")), []);
});

test("an adoption verb governing an integration object raises the adoption signal and the specialist", () => {
  for (const description of [
    "Install the Sentry SDK so crashes are reported.",
    "Set up a webhook for new orders.",
    "Switch to the new maps SDK.",
    "Migrate to the newer charting library.",
    "Add the lodash package from npm.",
    "Connect the booking page to the calendar plugin.",
    "Integrate the weather SDK into the dashboard.",
    "Build an MCP server for the booking desk.",
    "Create an API client for the weather service.",
    "Could you adopt an open-source date library instead of our own code?",
    "Rewrite the README and install the Sentry SDK.",
  ]) {
    const result = route(description);
    assert.ok(result.signals.includes(ADOPTION), description);
    assert.ok(result.selected_modules.includes(INTEGRATIONS), description);
  }
});

test("a look-alike that adopts nothing raises no adoption signal", () => {
  for (const description of [
    // "Use" alone never counts.
    "Use the existing SDK to sort the list",
    "Use our charting library for the new report.",
    // Make, build and create count only for an integration artefact.
    "Make a welcome package",
    "Build a library page for the school site.",
    "Create a package of onboarding emails.",
    // The verb governs something else.
    "Add a new tool to the MCP server",
    "Add a button that opens the plugin directory.",
    "Add me as an owner on the npm package",
    // Everyday senses of the object.
    "Add a welcome package for new members.",
    "Add the library opening hours to the footer.",
    "Add a dependency between the design task and the build task.",
    "Add an HDMI connector to the equipment list.",
    // Negated, explained or quoted.
    "Don't install any new packages.",
    "Finish the export without adding a new dependency.",
    "Explain how to install the Stripe SDK.",
    "Rename the button to \"Install the plugin\".",
    // History, not a request.
    "Ravi reinstalled the packages last week.",
  ]) {
    assert.ok(!route(description).signals.includes(ADOPTION), description);
  }
});

test("an existing integration trigger is evidence only outside a content request, a quotation and a use-only mention", () => {
  for (const description of [
    "Write a blog post about the SDK",
    "Write a blog post about our SDK.",
    "Make a list of SDK examples",
    "Use the existing SDK to sort the list",
    "Summarize the third-party integration notes for the board.",
    "Translate the heading 'Upgrade your SDK' into Hindi.",
    "Draft an email about the protocol upgrade.",
  ]) {
    assert.ok(!route(description).selected_modules.includes(INTEGRATIONS), description);
  }
  // The same words still select the specialist when the request works on them.
  for (const description of [
    "upgrade expo to sdk 54",
    "Fix the SDK compatibility fallback.",
    "Primary partly succeeds and fallback repeats the event.",
    "New clients break against the provider.",
    "Apply a patch upgrade with no behavior change.",
    "Build a new chat inbox for customer messages and add integration tests",
  ]) {
    assert.ok(route(description).selected_modules.includes(INTEGRATIONS), description);
  }
});

test("explicit module selection still selects the specialist for a content request", () => {
  const result = route("Write a blog post about the SDK", { modules: [INTEGRATIONS] });
  assert.ok(result.selected_modules.includes(INTEGRATIONS));
  assert.deepEqual(twoSignals(result), []);
});

test("a separate live-symptom clause still selects the specialist beside a content request", () => {
  const result = route("Write a blog post about the SDK. Also, the gallery keeps freezing after a few photos.");
  assert.ok(result.selected_modules.includes(INTEGRATIONS));
  assert.deepEqual(twoSignals(result), [SYMPTOM]);
});

test("a request that changes a dependency and reports a failure carries both signals", () => {
  const result = route("Detail screens keep crashing on older phones. Upgrade the navigation library to fix it.");
  assert.ok(result.signals.includes(ADOPTION));
  assert.ok(result.signals.includes(SYMPTOM));
});
