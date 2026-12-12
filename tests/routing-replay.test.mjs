// 6.8, C3: the routing fixtures replayed against the differences frozen in
// tests/fixtures/routing/route-diff-expected-6.8.json before the router
// changed. A row may differ from the last release only where that file says so.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { routeTask } from "../src/router.mjs";
import { ADOPTION, INTEGRATIONS, SYMPTOM, frozen, twoSignals } from "./helpers/routing-signals.mjs";

const read = (file) => JSON.parse(fs.readFileSync(new URL(file, import.meta.url), "utf8"));
const route = (description) => routeTask({ description });
const carrying = (prompts, signal) => prompts.filter((prompt) => route(prompt).signals.includes(signal));
// A frozen row whose depth a later, reviewed release changed on purpose. The
// 6.8 file stays as frozen; the row's specialists and signals still hold.
const LATER_DEPTH = {
  // 7.0 (review of 11 December, N3): a T3 upgrade is at least FOCUSED.
  "upgrade expo to sdk 54": "FOCUSED",
};
const assertRow = (change) => {
  const result = route(change.text);
  assert.equal(result.mode, LATER_DEPTH[change.text] ?? change.expected.mode, change.text);
  assert.deepEqual([...result.selected_modules].sort(), change.expected.modules, change.text);
  assert.deepEqual(twoSignals(result), change.expected.signals, change.text);
};

test("golden scenarios: no route changes and neither signal appears", () => {
  const golden = read("./fixtures/routing/golden.json");
  assert.equal(golden.length, frozen.replays["tests/fixtures/routing/golden.json"].prompts);
  assert.equal(frozen.replays["tests/fixtures/routing/golden.json"].expected_changed_rows, 0);
  for (const scenario of golden) {
    const result = route(scenario.description);
    assert.equal(result.mode, scenario.expectedMode, scenario.name);
    assert.deepEqual([...result.selected_modules].sort(), [...scenario.expectedModules].sort(), scenario.name);
    assert.deepEqual(twoSignals(result), [], scenario.name);
  }
});

test("released 5.7.0 prompts: exactly the frozen rows change", () => {
  const released = read("./fixtures/routing/released-5.7.0.json").routes;
  const labelled = read("./fixtures/routing/labelled-sentences.json").sentences.map((item) => item.text);
  const expected = frozen.replays["tests/fixtures/routing/released-5.7.0.json"];
  const prompts = Object.keys(released);
  assert.equal(prompts.length, expected.prompts);
  assert.deepEqual([...labelled].sort(), [...prompts].sort());
  assert.equal(expected.changes.length, expected.expected_changed_rows);
  for (const change of expected.changes) assertRow(change);

  // Only the frozen rows carry the adoption signal, and none reports a symptom.
  assert.deepEqual(carrying(prompts, ADOPTION).sort(), expected.changes.map((change) => change.text).sort());
  assert.deepEqual(carrying(prompts, SYMPTOM), []);

  // The integrations specialist is selected for the prompts 5.7.0 selected it
  // for, plus the frozen rows that gain it, and for no others.
  const gains = expected.changes
    .filter((change) => change.expected.modules.includes(INTEGRATIONS) && !change.current.modules.includes(INTEGRATIONS))
    .map((change) => change.text);
  assert.equal(gains.length, 4);
  const differs = prompts.filter((prompt) =>
    route(prompt).selected_modules.includes(INTEGRATIONS) !== released[prompt].selected_modules.includes(INTEGRATIONS));
  assert.deepEqual(differs.sort(), [...gains].sort());
});

test("specialist eval prompts: one row gains the adoption signal and no route changes", () => {
  const evaluations = read("../evals/specialists.json").module_evaluations;
  const prompts = evaluations.flatMap((evaluation) => Object.values(evaluation.cases).map((item) => item.prompt));
  const expected = frozen.replays["evals/specialists.json"];
  assert.equal(prompts.length, expected.prompts);
  for (const change of expected.changes) {
    assert.deepEqual({ mode: change.current.mode, modules: change.current.modules }, { mode: change.expected.mode, modules: change.expected.modules });
    assertRow(change);
  }
  assert.deepEqual(carrying(prompts, ADOPTION), expected.changes.map((change) => change.text));
  assert.deepEqual(carrying(prompts, SYMPTOM), []);
  // The integrations cases keep the selection their own contract states.
  const own = evaluations.find((evaluation) => evaluation.module === INTEGRATIONS).cases;
  for (const kind of ["positive", "boundary", "failure", "recovery"]) {
    assert.ok(route(own[kind].prompt).selected_modules.includes(INTEGRATIONS), own[kind].prompt);
  }
  assert.ok(!route(own.negative.prompt).selected_modules.includes(INTEGRATIONS));
});

test("the frozen file states what was and was not replayed", () => {
  assert.match(frozen.audit_116_phrasing_replay, /^not rerun/);
  assert.equal(frozen.replays.hook_lines_over_all_fixture_prompts.expected.ADOPTION_LINE,
    frozen.replays.hook_lines_over_all_fixture_prompts.expected_adoption_line_prompts.length);
});
