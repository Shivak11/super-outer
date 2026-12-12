// 6.8, C3: which dependency line the prompt hook attaches. Adoption gets the
// adoption line, a live symptom gets the investigation line, and a request that
// does both gets both. Until 6.8 the adoption line followed the integrations
// specialist however it was selected, and was withheld beside a symptom.
import assert from "node:assert/strict";
import test from "node:test";

import { dependencyLines, frozen, hookFixture } from "./helpers/routing-signals.mjs";

for (const row of frozen.named_prompts) {
  test(`hook lines, ${row.group}: ${row.id}`, (t) => {
    const { submit } = hookFixture(t);
    assert.deepEqual(dependencyLines(submit(row.text)), row.expected.lines, row.text);
  });
}

test("the adoption line reaches every fixture prompt that adopts or changes a dependency", (t) => {
  const { submit } = hookFixture(t);
  const expected = frozen.replays.hook_lines_over_all_fixture_prompts.expected_adoption_line_prompts;
  assert.equal(expected.length, 7);
  for (const prompt of expected) assert.deepEqual(dependencyLines(submit(prompt)), ["ADOPTION_LINE"], prompt);
});

test("a specialist chosen by a failure-mode library, a migration or a bare trigger no longer brings the adoption line", (t) => {
  const { submit } = hookFixture(t);
  for (const prompt of [
    "Redesign the onboarding flow",
    "Run a database schema migration",
    "Set up DKIM and DMARC for our sending domain",
    "New clients break against the provider.",
    "Apply a patch upgrade with no behavior change.",
    "Build a new chat inbox for customer messages and add integration tests",
  ]) {
    const reply = submit(prompt);
    assert.match(reply, /Specialists: [^.]*compatibility-integrations/, prompt);
    assert.deepEqual(dependencyLines(reply), [], prompt);
  }
});

test("a short follow-up inside a task under way still gets its dependency line", (t) => {
  const { submit } = hookFixture(t);
  const first = submit("Build a full-stack user-facing feature for booking a hall, with a new screen and a new service.", "one");
  assert.match(first, /routed this request as (?:FULL|FOCUSED|CRITICAL)/);
  const followUp = submit("Also install the Sentry SDK.", "one");
  assert.match(followUp, /part of the \w+ task already in progress/);
  assert.deepEqual(dependencyLines(followUp), ["ADOPTION_LINE"]);
});
