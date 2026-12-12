// Jev's 6.5 questions and recorded readings: recorded only, never deciding, and nothing sent that the route reading refuses.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { decideV6 } from "../src/jev/combine.mjs";
import { askV6, MID_BUILD_CHARACTERS, midBuildSummary } from "../src/jev/judge.mjs";
import { buildV6Questions, V6_KINDS } from "../src/jev/questions.mjs";
import { readV6Answer } from "../src/jev/reading.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

// 6.5: learning from mistakes, a finish line for all work, the experiment
// track, standing answers and the look after release
// (docs/plans/super-outer-v6.5-frontier-engineering.md).

const temp = (prefix) => tempDir(prefix);

// ---------------------------------------------------------------- Jev

test("the two 6.5 questions are recorded only and never decide", () => {
  for (const kind of ["scope_change", "owner_correction"]) {
    assert.ok(V6_KINDS.includes(kind));
    const questions = buildV6Questions(kind);
    assert.deepEqual(Object.keys(questions), [`v6_${kind}`]);
    assert.equal(questions[`v6_${kind}`].type, "noul");
    const reading = readV6Answer(kind, { [`v6_${kind}`]: { noul: 0.9 } });
    assert.deepEqual(reading, { yes: 0.9 });
    assert.equal(readV6Answer(kind, { [`v6_${kind}`]: { noul: 3 } }), null);
    const decided = decideV6({ kind, local: false, reading });
    assert.equal(decided.decided, false, "the word list decides");
    assert.equal(decided.recordedOnly, true);
    assert.equal(decided.jev, true);
    assert.equal(decided.agrees, false);
    assert.equal(decideV6({ kind, local: true, reading }).agrees, true);
  }
});

test("askV6 keeps the local answer with Jev off, and makes no call when the record is off", async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new Error("no network in tests"); };
  try {
    const off = await askV6({ kind: "scope_change", summary: "i'd also like epubs", local: true, env: { SUPER_OUTER_JEV: "off" } });
    assert.equal(off.decided, true);
    assert.equal(off.status, "skipped");
    const config = temp("so-jev-config-");
    const noRecord = await askV6({
      kind: "owner_correction", summary: "that is wrong", local: true, onlyWhenRecorded: true,
      env: { SUPER_OUTER_JEV: "on", SUPER_OUTER_JEV_RECORD: "off", SUPER_OUTER_OPENROUTER_KEY: "sk-or-v1-test-key-not-real-000000000000", SUPER_OUTER_CONFIG_DIR: config, SUPER_OUTER_DATA_DIR: config },
    });
    assert.equal(noRecord.decided, true);
    assert.equal(noRecord.status, "skipped");
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ---------------------------------------------------------------- what the recorded readings may send

test("a recorded reading sends a short remark and nothing the route reading refuses", () => {
  assert.equal(midBuildSummary("  i'd also like   epubs,\nincluding on phones  "), "i'd also like epubs, including on phones");
  const secret = ["sk", "-proj-", "abcdefghijklmnopqrstuvwxyz0123456789ABCD"].join("");
  for (const [name, typed] of [
    ["a paste", `use this page: ${"word ".repeat(200)}`],
    ["machine text", '{"event":"push","repository":"demo","commits":[{"id":"abc"}]}'],
    ["a slash command", "/model opus and then carry on"],
    ["a secret past the cut", `${"please keep going with the export work ".repeat(6)} ${secret}`],
    ["a secret across the cut", `${"x".repeat(190)} ${secret}`],
    ["too short", "ok"],
    ["not text", 42],
  ]) assert.equal(midBuildSummary(typed), null, name);
  const longest = midBuildSummary(`also add ${"a ".repeat(MID_BUILD_CHARACTERS / 2 - 20)} too`);
  assert.ok(typeof longest === "string" && longest.length <= 200);
});
