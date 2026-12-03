// 6.8 repair round, review finding 17: a long request is read once. The part
// splitter used to rescan a run of joining words from every word in it, and
// the adoption reader looked through the whole part for a software cue once
// per verb, so the time grew with the square of the length before the hook's
// deadline budget began.
//
// Each case is timed at 50,000 and at 200,000 characters. Four times the text
// should take about four times as long; squared growth takes sixteen times. The
// ratio bound sits between the two, the absolute bound is loose, and a case
// that misses is timed once more before it fails, so a busy machine does not
// fail the test.
import assert from "node:assert/strict";
import test from "node:test";

import * as router from "../src/router.mjs";
import { ADOPTION, SYMPTOM, frozen, twoSignals } from "./helpers/v68-routing.mjs";

const { routeTask } = router;

const SHORT = 50_000;
const LONG = 200_000;
// Linear growth gives about 4 and squared growth about 16.
const RATIO_LIMIT = 9;
// The slowest case takes about a tenth of a second on the machine this was
// written on; before the fix the two named cases took five and seven seconds.
const LONG_LIMIT_MS = 2500;
// Below this a timing is mostly noise, so the ratio is taken against it.
const FLOOR_MS = 8;

const fill = (unit, length) => unit.repeat(Math.ceil(length / unit.length)).slice(0, length);

/** The quickest of a few runs, stopping early once one run is already over the limit. */
function quickest(text, runs = 3) {
  let best = Infinity;
  for (let run = 0; run < runs; run += 1) {
    const start = performance.now();
    routeTask({ description: text });
    best = Math.min(best, performance.now() - start);
    if (best > LONG_LIMIT_MS) break;
  }
  return best;
}

const CASES = [
  ["a run of joining words", "and "],
  ["a run of mixed joining and lead-in words", "and then also but plus please just now "],
  ["a run of joining words with commas", ", and then "],
  ["repeated candidate verbs with an everyday object", "add a package "],
  ["repeated candidate verbs with no object", "install "],
  ["repeated negated verbs joined by or", "do not install the sdk or "],
  ["a run of no-break spaces", "\u00a0"],
  ["a repeated live-system word", "multiplayer "],
  ["a repeated small user count", "5 users "],
  ["a repeated failure wording that is intended", "it should stop working "],
  ["very many short sentences", "it is slow. "],
  ["a copy request and a failure in every sentence", "proofread the faq and the gallery keeps freezing. "],
];

// Warm the router up, so the first timed case does not pay for compilation.
routeTask({ description: fill("warm up the router and add a package ", 5000) });

/** One timing of a case: the two times, the ratio between them and whether both bounds hold. */
function measure(unit) {
  const short = quickest(fill(unit, SHORT));
  const long = quickest(fill(unit, LONG));
  const ratio = long / Math.max(short, FLOOR_MS);
  return {
    ok: long < LONG_LIMIT_MS && ratio < RATIO_LIMIT,
    detail: `${SHORT} characters took ${short.toFixed(1)} ms and ${LONG} took ${long.toFixed(1)} ms, a ratio of ${ratio.toFixed(1)}`,
  };
}

for (const [name, unit] of CASES) {
  test(`${name}: 200,000 characters route in time, and four times the text takes about four times as long`, () => {
    let timing = measure(unit);
    // Squared growth misses every time; a busy moment does not.
    if (!timing.ok) timing = measure(unit);
    assert.ok(timing.ok, `${timing.detail}; the limits are ${LONG_LIMIT_MS} ms and a ratio of ${RATIO_LIMIT} (squared growth gives about 16)`);
  });
}

test("a long request is still read to its end", () => {
  const padding = fill("and then also please ", LONG);
  assert.deepEqual(twoSignals(routeTask({ description: `${padding} install the Sentry SDK` })), [ADOPTION]);
  assert.deepEqual(twoSignals(routeTask({ description: `${padding}. The gallery keeps freezing after a few photos.` })), [SYMPTOM]);
  assert.deepEqual(twoSignals(routeTask({ description: `${fill("add a package ", LONG)} from npm` })), [ADOPTION]);
  assert.deepEqual(twoSignals(routeTask({ description: fill("add a package ", LONG) })), []);
});

// The splitter the single pass replaced, kept here as the reference: a part
// ends at a comma or a joining word when a verb that starts a request follows,
// after any lead-in words.
const REQUEST_VERB =
  "(?:proofread|translate|summari[sz]e|explain|list|label|polish|reword|rephrase|describe|write|rewrite|draft|make|create|build|add|install|adopt|integrate|connect|switch|upgrade|migrate|set\\s+up|hook\\s+up|wire\\s+up|bump|downgrade|use|fix|update|change|check|test|tell|show)";
const REFERENCE_BREAK = new RegExp(
  `(?:,|\\s+(?:and|then|but|also|plus))\\s*(?:(?:and|then|also|please|but|just|now)\\s+)*(?=${REQUEST_VERB}\\b)`,
  "g",
);
const sentencesOf = (text) =>
  String(text).toLowerCase().replace(/[^\S\n]+/g, " ").split(/[;!?\n]+|\.(?=\s|$)/);

test("the single pass cuts every sentence where the pattern it replaced did", async () => {
  const fs = await import("node:fs");
  const read = (file) => JSON.parse(fs.readFileSync(new URL(file, import.meta.url), "utf8"));
  const prompts = [
    ...frozen.named_prompts.map((row) => row.text),
    ...Object.keys(read("./fixtures/routing/released-5.7.0.json").routes),
    ...read("./fixtures/routing/golden.json").map((scenario) => scenario.description),
    ...read("../evals/specialists.json").module_evaluations.flatMap((evaluation) => Object.values(evaluation.cases).map((item) => item.prompt)),
    // Shapes chosen to sit on the edges of the rule.
    "rewrite the readme and install the sdk",
    "proofread the faq, then fix the gallery",
    "fix it,and then also please just now add a test, but use the old one plus show me",
    "and fix it and and and then",
    " and fix the footer",
    "add 1,000 rows, and, fix the total",
    "do not install, upgrade or add any sdk",
    "check the list and also and then but please",
    "ship it and please plus now fix the label",
    "first, set up the hook and wire up the page, then test it",
    "the android build and the listing, updated yesterday and fixed",
    "a, b, c and d, , ,, and  then   fix",
    "tidy up and then, fix",
    "and",
    ",",
    "",
  ];
  assert.equal(typeof router.partsOfForTest, "function", "the router exposes its part splitter for this comparison");
  let cuts = 0;
  for (const prompt of prompts) {
    for (const sentence of sentencesOf(prompt)) {
      const expected = sentence.split(REFERENCE_BREAK);
      assert.deepEqual(router.partsOfForTest(sentence), expected, JSON.stringify(sentence));
      cuts += expected.length - 1;
    }
  }
  assert.ok(prompts.length > 600 && cuts > 40, `${prompts.length} prompts and ${cuts} cuts were compared`);
});

test("the single pass agrees with the pattern on thousands of sentences built from the words the rule turns on", () => {
  // The same sentences on every run: a small generator (mulberry32) with a fixed seed.
  let seed = 68;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return (mixed ^ (mixed >>> 14)) >>> 0;
  };
  const pick = (list) => list[random() % list.length];
  const words = [
    "and", "then", "but", "also", "plus", "please", "just", "now", "or",
    "fix", "add", "install", "set up", "set", "up", "wire up", "use", "used", "listen", "list", "summarise", "summarize",
    "the", "page", "sdk", "it", "android", "butter", "planned", "1,000",
  ];
  const gaps = [" ", " ", " ", " ", ", ", ",", " , ", "  "];
  let cuts = 0;
  for (let count = 0; count < 4000; count += 1) {
    let sentence = pick(["", "", " ", ","]);
    const length = 1 + (random() % 14);
    for (let word = 0; word < length; word += 1) sentence += `${pick(words)}${pick(gaps)}`;
    const expected = sentence.split(REFERENCE_BREAK);
    assert.deepEqual(router.partsOfForTest(sentence), expected, JSON.stringify(sentence));
    cuts += expected.length - 1;
  }
  assert.ok(cuts > 1000, `${cuts} cuts were compared`);
});
