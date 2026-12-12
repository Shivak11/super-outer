// Answer-key replay for the review ladder (plan §5): each key is a real miss,
// with A0's plain wording of the change that introduced it, the files it
// touched and the tier that change should have had. The router's tier must
// reach the key's tier at least as often as the 6.11.3 router's depth did.
//
// The keys are private and live only on the owner's machine, so this test runs
// only when SUPER_OUTER_ANSWER_KEYS names the keys file, and is skipped in CI.
// Set SUPER_OUTER_BASELINE_ROOT to a 6.11.3 checkout to measure the baseline
// there; without it the counts measured on 11 December 2026 for the 25-key set
// are the floor.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

import { routeTask } from "../src/router.mjs";
import { classifyChange, LADDER_TIERS } from "../src/review-ladder.mjs";

const KEYS = process.env.SUPER_OUTER_ANSWER_KEYS;
const BASELINE_ROOT = process.env.SUPER_OUTER_BASELINE_ROOT;
const skip = !KEYS || !fs.existsSync(KEYS) ? "SUPER_OUTER_ANSWER_KEYS does not name a keys file on this machine" : false;

const rank = (tier) => LADDER_TIERS.indexOf(tier);
const reaches = (tier, wanted) => tier !== null && tier !== undefined && rank(tier) >= rank(wanted);
// The A0 depth-to-tier reading, taken at its most generous for 6.11.3: QUICK counts as T1.
const TIER_OF_DEPTH = { SMALL_SAFE: "T0", QUICK: "T1", FOCUSED: "T2", FULL: "T2", CRITICAL: "T3" };
// Measured on 11 December 2026 with the 6.11.3 router (5bc1e13) on the 25 keys.
const RECORDED_BASELINE = { keys: 25, byTier: { T2: 4, T3: 1 }, byCatching: { T2: 5, T3: 1 } };

const recall = (keys, tierOf, field) => {
  const out = {};
  for (const tier of ["T2", "T3"]) out[tier] = keys.filter((key) => key[field] === tier && reaches(tierOf(key), tier)).length;
  return out;
};

test("answer-key recall per tier is at least the 6.11.3 router's", { skip }, async () => {
  const document = JSON.parse(fs.readFileSync(KEYS, "utf8"));
  const keys = document.keys.filter((key) => typeof key.router_probe_draft === "string" && key.tier);
  assert.ok(keys.length > 0, "no keys with a router probe");

  let baseline;
  if (BASELINE_ROOT) {
    const old = await import(pathToFileURL(path.join(BASELINE_ROOT, "src", "router.mjs")).href);
    const oldTier = (key) => TIER_OF_DEPTH[old.routeTask({ description: key.router_probe_draft }).mode];
    baseline = { byTier: recall(keys, oldTier, "tier"), byCatching: recall(keys, oldTier, "lowest_catching_tier") };
  } else {
    assert.equal(keys.length, RECORDED_BASELINE.keys, "the recorded baseline is for the 25-key set; set SUPER_OUTER_BASELINE_ROOT for another");
    baseline = RECORDED_BASELINE;
  }

  const words = (key) => routeTask({ description: key.router_probe_draft }).review_tier.tier;
  const withFiles = (key) => classifyChange({
    route: routeTask({ description: key.router_probe_draft }),
    files: (key.files ?? []).map((file) => ({ path: file, status: "M" })),
  }).tier;

  for (const [name, tierOf] of [["words", words], ["words and files", withFiles]]) {
    const byTier = recall(keys, tierOf, "tier");
    const byCatching = recall(keys, tierOf, "lowest_catching_tier");
    for (const tier of ["T2", "T3"]) {
      assert.ok(byTier[tier] >= baseline.byTier[tier], `${name}: ${byTier[tier]} keys of tier ${tier} reached it, below the baseline's ${baseline.byTier[tier]}`);
      assert.ok(byCatching[tier] >= baseline.byCatching[tier], `${name}: ${byCatching[tier]} keys caught at ${tier}, below the baseline's ${baseline.byCatching[tier]}`);
    }
  }
});
