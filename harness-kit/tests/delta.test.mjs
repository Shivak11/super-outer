/**
 * lib/delta.mjs (DESIGN.md §3.10, §7.2) and the planted-fault tests DL1–DL8
 * (§13). The recorded fixture in fixtures/delta/ is invented: an example shop
 * with four surfaces, five earlier findings and a reviewer's answer. git runs
 * only in a temporary repository with a scratch environment (no real home).
 */
process.env.HARNESS_KIT_TEST = "1";

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { DEFAULT_MAX_DELTAS, baseIsAncestor, changedFiles, mergeDelta, planDelta, toLedgerLine, touchedSurfaces } from "../lib/delta.mjs";
import { appendLine, deltaBasis, deltasSinceFull, lastRun, validateLine } from "../lib/ledger.mjs";
import { assertValid, loadSchema, validate } from "../lib/schema.mjs";
import { cleanup, makeTempDir, makeTempHome } from "./helpers/tmp.mjs";

after(cleanup);

const KIT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const FIXTURES = path.join(KIT, "tests", "fixtures", "delta");
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
const input = (over = {}) => ({ ...fixture("dl1-input.json"), ...over });
const reviewer = () => fixture("dl1-reviewer.json");
const RUN = Object.freeze({ model: "claude-sonnet-5-5", host: "claude", runner: "claude", minutes: 4.5, cost: { usd: 0.38, source: "reported" }, plugin: "super-outer" });
const ids = (list) => list.map((entry) => entry.id);
const withFiles = (files, over = {}) => input({ diff: { files }, ...over });
const isDeltaInvalid = (pattern) => (error) => {
  assert.equal(error.code, "delta-invalid");
  assert.equal(error.exit, 1);
  assert.ok(Array.isArray(error.details) && error.details.some((problem) => pattern.test(problem)), error.details?.join(" | "));
  return true;
};

test("the recorded fixture is valid against the delta-input schema and DEFAULT_MAX_DELTAS is 3", () => {
  assert.doesNotThrow(() => assertValid("delta-input", fixture("dl1-input.json")));
  assert.doesNotThrow(() => assertValid("delta-output", fixture("dl1-expected.json")));
  assert.equal(DEFAULT_MAX_DELTAS, 3);
});

test("DL1: recorded fixture: A fixed, B partly-fixed, D open; C carried, not re-tested, with a problems line; E re-checked because its path changed", () => {
  const given = input();
  const plan = planDelta(given);
  assert.equal(plan.mode, "delta");
  assert.deepEqual(plan.recheck, ["F-aaaaaaaaaa", "F-bbbbbbbbbb", "F-dddddddddd", "F-eeeeeeeeee"]);
  assert.deepEqual(plan.carried, ["F-cccccccccc"]);
  assert.ok(plan.untouched_surfaces.includes("reports"), "E's own surface was not touched");
  assert.deepEqual(ids(plan.brief.recheck), plan.recheck, "the brief hands the reviewer exactly the findings to re-check");
  assert.deepEqual(plan.brief.surfaces.map((surface) => [surface.id, surface.seats, surface.probes, surface.journeys]), [["checkout", ["careless-phone-user"], ["double-tap-pay"], ["pay-for-an-order"]]]);

  const output = mergeDelta({ input: given, plan, reviewer: reviewer() });
  const { problems, ...rest } = output;
  assert.deepEqual(rest, fixture("dl1-expected.json"));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /F-cccccccccc is carried/);
  assert.match(problems[0], /ignored/);
  const statusOf = Object.fromEntries(output.earlier.map((entry) => [entry.id, entry.status]));
  assert.deepEqual(statusOf, { "F-aaaaaaaaaa": "fixed", "F-bbbbbbbbbb": "partly-fixed", "F-dddddddddd": "open", "F-eeeeeeeeee": "fixed" });
  assert.ok(!output.earlier.some((entry) => entry.id === "F-cccccccccc"), "a carried finding is never claimed fixed");

  const line = toLedgerLine({ input: given, output, run: { ...RUN, now: () => new Date("2026-12-11T10:00:00Z") } });
  assert.deepEqual(validateLine(line), []);
  assert.equal(line.kind, "delta-review");
  assert.deepEqual(line.delta, { of: "L-mj2k3b7c-33334444", mode: "delta", full_reason: null, deltas_since_full: 2 });
  const lineStatus = Object.fromEntries(line.findings.map((finding) => [finding.id, finding.status]));
  assert.deepEqual(lineStatus, {
    "F-aaaaaaaaaa": "fixed", "F-bbbbbbbbbb": "partly-fixed", "F-dddddddddd": "open", "F-eeeeeeeeee": "fixed",
    "F-cccccccccc": "carried", "F-430e25a70a": "new", "F-406b2c5864": "new",
  });
  assert.equal(line.findings.find((finding) => finding.id === "F-cccccccccc").title, "Profile photo upload fails silently");

  // The line goes into the ledger, and the next round builds on it.
  const temp = makeTempHome();
  appendLine({ name: "super-outer", line, env: temp.env });
  assert.equal(lastRun({ name: "super-outer", env: temp.env, project: "Owner/example-shop", check: "cabinet" }).id, line.id);
  assert.equal(deltasSinceFull({ name: "super-outer", env: temp.env, project: "Owner/example-shop", check: "cabinet" }).count, 1);
});

test("DL2: shared core touched (also as a rename source) requires a full run; every earlier finding is re-checked", () => {
  for (const files of [
    [{ path: "src/lib/money.ts", status: "M" }],
    [{ path: "src/checkout/money.ts", status: "R", old_path: "src/lib/money.ts" }],
    [{ path: "package.json", status: "M" }, { path: "src/checkout/Total.tsx", status: "M" }],
  ]) {
    const plan = planDelta(withFiles(files));
    assert.equal(plan.mode, "full-required", JSON.stringify(files));
    assert.equal(plan.full_reason, "shared-core-touched");
    assert.deepEqual(plan.recheck, ids(input().previous.findings));
    assert.deepEqual(plan.carried, []);
    assert.deepEqual(plan.untouched_surfaces, [], "a full run leaves nothing carried");
    assert.deepEqual(plan.touched_surfaces.map((entry) => entry.id), ["checkout", "profile", "search", "reports"]);
  }
});

test("DL3: deltas_since_full at the limit requires a full run (delta-limit); below it, a delta", () => {
  const files = [{ path: "src/checkout/Total.tsx", status: "M" }];
  const at = (deltas, max) => planDelta(withFiles(files, { history: { deltas_since_full: deltas, last_full: "L-mj2k0a9z-11112222" }, policy: { max_deltas: max } }));
  assert.deepEqual([at(3, 3).mode, at(3, 3).full_reason], ["full-required", "delta-limit"]);
  assert.deepEqual([at(4, 3).mode, at(4, 3).full_reason], ["full-required", "delta-limit"]);
  assert.deepEqual([at(2, 3).mode, at(2, 3).full_reason], ["delta", null]);
  assert.deepEqual([at(3, 5).mode, at(3, 5).full_reason], ["delta", null]);
  assert.deepEqual([at(1, 1).mode, at(1, 1).full_reason], ["full-required", "delta-limit"]);
});

test("DL4: a changed path in no surface and not ignored requires a full run (unmapped-paths); ignored paths do not count", () => {
  const plan = planDelta(withFiles([
    { path: "src/checkout/Total.tsx", status: "M" },
    { path: "src/new-feature/Wishlist.tsx", status: "A" },
    { path: "docs/wishlist.md", status: "A" },
  ]));
  assert.equal(plan.mode, "full-required");
  assert.equal(plan.full_reason, "unmapped-paths");
  assert.deepEqual(plan.unmapped_paths, ["src/new-feature/Wishlist.tsx"]);
  const ignoredOnly = planDelta(withFiles([{ path: "docs/wishlist.md", status: "A" }, { path: "src/checkout/README.md", status: "M" }]));
  assert.equal(ignoredOnly.mode, "delta");
  assert.deepEqual(ignoredOnly.unmapped_paths, []);
  assert.deepEqual(ignoredOnly.touched_surfaces, [], "an ignored path selects no surface, even inside one");
  assert.deepEqual(ignoredOnly.recheck, [], "nothing touched: nothing re-checked");
  assert.deepEqual(ignoredOnly.carried, ids(input().previous.findings));
});

test("DL5: base not an ancestor, tier T3, no previous run and a changed surface map each force a full run, in the documented order", () => {
  const files = [{ path: "src/checkout/Total.tsx", status: "M" }];
  const alone = {
    "base-not-ancestor": withFiles(files, { base_is_ancestor: false }),
    "tier-T3": withFiles(files, { tier: "T3" }),
    "no-previous": withFiles(files, { previous: null }),
    "surfaces-map-changed": withFiles([...files, { path: "review/surfaces.json", status: "M" }]),
    asked: withFiles(files, { policy: { max_deltas: 3, force_full: true } }),
  };
  for (const [reason, given] of Object.entries(alone)) {
    const plan = planDelta(given);
    assert.deepEqual([plan.mode, plan.full_reason], ["full-required", reason], reason);
  }
  // A hand-built input that leaves base_is_ancestor out has not proven the history was kept: full run (fail closed).
  const { base_is_ancestor: _dropped, ...unproven } = withFiles(files);
  assert.deepEqual([planDelta(unproven).mode, planDelta(unproven).full_reason], ["full-required", "base-not-ancestor"], "missing base_is_ancestor");
  assert.equal(mergeDelta({ input: unproven, reviewer: { earlier: unproven.previous.findings.map(({ id }) => ({ id, status: "open", evidence: "re-ran the whole cabinet" })) } }).mode, "full-required");
  // Every reason at once; take them away one by one in the documented order.
  const order = ["asked", "no-previous", "base-not-ancestor", "tier-T3", "shared-core-touched", "surfaces-map-changed", "unmapped-paths", "delta-limit"];
  const state = {
    policy: { max_deltas: 3, force_full: true },
    previous: null,
    base_is_ancestor: false,
    tier: "T3",
    history: { deltas_since_full: 3, last_full: "L-mj2k0a9z-11112222" },
  };
  let changed = [
    { path: "src/lib/money.ts", status: "M" },
    { path: "review/surfaces.json", status: "M" },
    { path: "src/new-feature/Wishlist.tsx", status: "A" },
    { path: "src/checkout/Total.tsx", status: "M" },
  ];
  const remove = {
    asked: () => { state.policy = { max_deltas: 3 }; },
    "no-previous": () => { state.previous = input().previous; },
    "base-not-ancestor": () => { state.base_is_ancestor = true; },
    "tier-T3": () => { state.tier = "T1"; },
    "shared-core-touched": () => { changed = changed.filter((file) => file.path !== "src/lib/money.ts"); },
    "surfaces-map-changed": () => { changed = changed.filter((file) => file.path !== "review/surfaces.json"); },
    "unmapped-paths": () => { changed = changed.filter((file) => file.path !== "src/new-feature/Wishlist.tsx"); },
    "delta-limit": () => { state.history = { deltas_since_full: 0, last_full: "L-mj2k0a9z-11112222" }; },
  };
  for (const reason of order) {
    const plan = planDelta(withFiles(changed, state));
    assert.equal(plan.full_reason, reason, `with every reason from ${reason} on still present`);
    remove[reason]();
  }
  assert.equal(planDelta(withFiles(changed, state)).mode, "delta");
});

test("DL6: the reviewer omits a re-checked finding, or gives one twice: delta-invalid, exit 1", () => {
  const omitted = reviewer();
  omitted.earlier = omitted.earlier.filter((entry) => entry.id !== "F-eeeeeeeeee");
  assert.throws(() => mergeDelta({ input: input(), reviewer: omitted }), isDeltaInvalid(/F-eeeeeeeeee had to be re-checked but has no status/));

  const twice = reviewer();
  twice.earlier.push({ id: "F-aaaaaaaaaa", status: "open", evidence: "second look says it is still hidden" });
  assert.throws(() => mergeDelta({ input: input(), reviewer: twice }), isDeltaInvalid(/F-aaaaaaaaaa was given a status more than once/));

  const sameTwice = reviewer();
  sameTwice.earlier.push({ ...sameTwice.earlier[0] });
  assert.throws(() => mergeDelta({ input: input(), reviewer: sameTwice }), isDeltaInvalid(/more than once/), "even with the same status");

  const badStatus = reviewer();
  badStatus.earlier[0].status = "carried";
  assert.throws(() => mergeDelta({ input: input(), reviewer: badStatus }), isDeltaInvalid(/fixed, partly-fixed or open/));

  const noEvidence = reviewer();
  delete noEvidence.earlier[1].evidence;
  assert.throws(() => mergeDelta({ input: input(), reviewer: noEvidence }), isDeltaInvalid(/evidence/));

  const badNew = reviewer();
  badNew.new_findings.push({ title: "x", severity: "blocker", surface: "Checkout" });
  assert.throws(() => mergeDelta({ input: input(), reviewer: badNew }), isDeltaInvalid(/severity/));

  const reused = reviewer();
  reused.new_findings.push({ id: "F-cccccccccc", title: "Profile photo upload fails silently", severity: "important", surface: "checkout" });
  assert.throws(() => mergeDelta({ input: input(), reviewer: reused }), isDeltaInvalid(/earlier finding F-cccccccccc/));

  assert.throws(() => mergeDelta({ input: input(), reviewer: null }), isDeltaInvalid(/must be an object/));
  assert.throws(() => mergeDelta({ input: input(), reviewer: { earlier: "all fixed" } }), isDeltaInvalid(/earlier must be a list/));
});

test("DL7: a new finding on an untouched surface lands in off_surface: not in new_findings, not dropped", () => {
  const answer = reviewer();
  answer.new_findings.push(
    { title: "Profile page shows the old avatar after saving", severity: "nit", surface: "profile" },
    { title: "Footer link to the help page is broken", severity: "nit", surface: null },
    { title: "Wishlist badge overlaps the cart icon", severity: "nit", surface: "wishlist" },
  );
  const output = mergeDelta({ input: input(), reviewer: answer });
  assert.deepEqual(output.new_findings.map((finding) => finding.surface), ["checkout"]);
  assert.deepEqual(output.off_surface.map((finding) => finding.surface), ["search", "profile", null, "wishlist"]);
  assert.ok(output.problems.some((problem) => /surface wishlist, which is not in the surface map/.test(problem)));
  const line = toLedgerLine({ input: input(), output, run: RUN });
  for (const finding of output.off_surface) {
    assert.equal(line.findings.find((entry) => entry.id === finding.id)?.status, "new", `${finding.title} is kept in the ledger`);
  }
});

test("DL8: an earlier fixed finding re-checked open is marked regressed", () => {
  const given = input();
  given.previous = structuredClone(given.previous);
  given.previous.findings.find((finding) => finding.id === "F-dddddddddd").status = "fixed";
  given.previous.findings.find((finding) => finding.id === "F-aaaaaaaaaa").status = "fixed";
  const output = mergeDelta({ input: given, reviewer: reviewer() });
  const byId = Object.fromEntries(output.earlier.map((entry) => [entry.id, entry]));
  assert.equal(byId["F-dddddddddd"].status, "open");
  assert.equal(byId["F-dddddddddd"].regressed, true);
  assert.equal(byId["F-aaaaaaaaaa"].regressed, undefined, "fixed and still fixed is no regression");
  assert.equal(byId["F-bbbbbbbbbb"].regressed, undefined, "open before, so not a regression");
  const line = toLedgerLine({ input: given, output, run: RUN });
  assert.equal(line.findings.find((finding) => finding.id === "F-dddddddddd").regressed, true);
  // A reviewer flag that disagrees is corrected, with a problems line.
  const flagged = reviewer();
  flagged.earlier.find((entry) => entry.id === "F-bbbbbbbbbb").regressed = true;
  const corrected = mergeDelta({ input: given, reviewer: flagged });
  assert.equal(corrected.earlier.find((entry) => entry.id === "F-bbbbbbbbbb").regressed, undefined);
  assert.ok(corrected.problems.some((problem) => /F-bbbbbbbbbb: regressed is false/.test(problem)));
});

test("DL9: three rounds through the ledger with deltaBasis: fixed, carried, then open is regressed; carried twice keeps its earlier status", () => {
  const temp = makeTempHome();
  const ledger = { name: "super-outer", env: temp.env, project: "Owner/example-shop", check: "cabinet" };
  let clock = Date.parse("2026-12-11T09:00:00.000Z");
  const tick = () => { clock += 60_000; return new Date(clock); };
  const sha = (digit) => digit.repeat(40);
  const A = "F-aaaaaaaaaa"; // profile
  const B = "F-bbbbbbbbbb"; // checkout
  const common = (({ schema, project, check, tier, surfaces, surfaces_map_file, shared_core, ignore, policy }) => ({ schema, project, check, tier, surfaces, surfaces_map_file, shared_core, ignore, policy }))(input());
  const touch = (surface) => [{ path: `src/${surface}/Changed.tsx`, status: "M" }];
  // Each round builds on the ledger, the way kit delta plan is meant to: never a status copied by hand.
  const nextInput = (head, surface) => ({ ...common, ...deltaBasis(ledger), head: sha(head), base_is_ancestor: true, diff: { files: touch(surface) } });
  const record = (given, answer) => {
    const output = mergeDelta({ input: given, plan: planDelta(given), reviewer: answer });
    appendLine({ name: ledger.name, env: temp.env, line: toLedgerLine({ input: given, output, run: { ...RUN, now: tick } }) });
    return output;
  };
  const statusIn = (line, id) => line.findings.find((finding) => finding.id === id).status;

  // Round 0: the full cabinet finds A and B.
  appendLine({ name: ledger.name, env: temp.env, now: tick, line: {
    project: ledger.project, kind: "review", tier: "T1", check: ledger.check, model: null, host: "claude", runner: "claude", base: null, head: sha("1"), outcome: "completed", minutes: 9, cost: { usd: null, source: "unknown" }, ci_minutes: null,
    findings: [
      { id: A, title: "Profile photo upload fails silently", severity: "important", real: true, p99: false, status: "new", surface: "profile" },
      { id: B, title: "Order total ignores the discount code", severity: "important", real: true, p99: true, status: "new", surface: "checkout" },
    ],
  } });
  // Round 1 touches profile: A is fixed; B is carried.
  const round1 = nextInput("2", "profile");
  assert.equal(round1.base, sha("1"));
  record(round1, { earlier: [{ id: A, status: "fixed", evidence: "profile seat uploaded a 4 MB photo; it saved" }] });
  // Round 2 touches checkout: A is carried with its earlier status fixed; B stays open. The ledger writes A as "carried".
  const round2 = nextInput("3", "checkout");
  const out2 = record(round2, { earlier: [{ id: B, status: "open", evidence: "careless-phone-user seat applied SAVE10; total unchanged" }] });
  assert.deepEqual(out2.carried, [{ id: A, previous_status: "fixed", note: "carried, not re-tested" }]);
  assert.equal(statusIn(lastRun(ledger), A), "carried", "the ledger line itself says only carried");

  // Round 3, profile untouched again: A is carried twice and still reported fixed; B, carried once, still open.
  const round3 = nextInput("4", "search");
  assert.deepEqual(round3.history, { deltas_since_full: 2, last_full: round3.history.last_full });
  const out3b = mergeDelta({ input: round3, reviewer: { earlier: [] } });
  assert.deepEqual(out3b.carried.map((entry) => [entry.id, entry.previous_status]), [[B, "open"], [A, "fixed"]]);
  assert.deepEqual(out3b.problems, []);
  // Round 3, profile touched: the reviewer finds A open again, so it is regressed.
  const round3a = nextInput("4", "profile");
  const out3a = record(round3a, { earlier: [{ id: A, status: "open", evidence: "profile seat: upload fails again after the checkout change" }] });
  assert.deepEqual(out3a.earlier, [{ id: A, status: "open", regressed: true, evidence: "profile seat: upload fails again after the checkout change" }]);
  assert.equal(lastRun(ledger).findings.find((finding) => finding.id === A).regressed, true);
  assert.equal(lastRun(ledger).delta.deltas_since_full, 3);
  assert.equal(nextInput("5", "profile").history.deltas_since_full, 3);
  assert.equal(planDelta(nextInput("5", "profile")).full_reason, "delta-limit", "three deltas, then a full run");

  // The same round 3 built by hand from the last ledger line (statuses copied as written) cannot tell; merge says so.
  const handBuilt = { ...round3a, previous: { ledger_line: round3a.previous.ledger_line, findings: round3a.previous.findings.map((finding) => ({ ...finding, status: finding.id === A ? "carried" : finding.status })) } };
  const blind = mergeDelta({ input: handBuilt, reviewer: { earlier: [{ id: A, status: "open", evidence: "upload fails again" }] } });
  assert.equal(blind.earlier[0].regressed, undefined);
  assert.ok(blind.problems.some((problem) => problem.startsWith(`${A} came in with the status "carried"`) && /ledger\.deltaBasis/.test(problem)), blind.problems.join(" | "));
  const blindCarried = mergeDelta({ input: { ...handBuilt, diff: { files: touch("search") } }, reviewer: { earlier: [] } });
  assert.ok(blindCarried.problems.some((problem) => problem.startsWith(`${A} came in with the status "carried"`)));
});

test("DL10: a finding's paths survive the ledger, so the next delta re-checks it when one of them changes, even off its surface", () => {
  const temp = makeTempHome();
  const ledger = { name: "super-outer", env: temp.env, project: "Owner/example-shop", check: "cabinet" };
  let clock = Date.parse("2026-12-11T09:00:00.000Z");
  const tick = () => { clock += 60_000; return new Date(clock); };
  const sha = (digit) => digit.repeat(40);
  const common = (({ schema, project, check, tier, surfaces, surfaces_map_file, shared_core, ignore, policy }) => ({ schema, project, check, tier, surfaces, surfaces_map_file, shared_core, ignore, policy }))(input());
  // A full run finds one defect on profile, seen in a file that sits in the checkout surface's folder.
  const full = { ...common, base: sha("0"), ...deltaBasis(ledger), head: sha("1"), base_is_ancestor: true, diff: { files: [{ path: "src/profile/Upload.tsx", status: "M" }] } };
  const outFull = mergeDelta({ input: full, plan: planDelta(full), reviewer: { earlier: [], new_findings: [
    { title: "Upload spinner never stops", severity: "important", surface: "profile", real: true, p99: true, paths: ["src/checkout/shared-spinner.tsx", "src/checkout/shared-spinner.tsx"] },
  ] } });
  const line = toLedgerLine({ input: full, output: outFull, run: { ...RUN, now: tick } });
  assert.deepEqual(line.findings[0].paths, ["src/checkout/shared-spinner.tsx"], "the line keeps the finding's paths, once each");
  appendLine({ name: ledger.name, env: temp.env, line });
  const id = line.findings[0].id;

  // The next round touches only checkout: the profile finding is re-checked because its path changed.
  const basis = deltaBasis(ledger);
  assert.deepEqual(basis.previous.findings.map((finding) => [finding.id, finding.paths]), [[id, ["src/checkout/shared-spinner.tsx"]]]);
  const next = { ...common, ...basis, head: sha("2"), base_is_ancestor: true, diff: { files: [{ path: "src/checkout/shared-spinner.tsx", status: "M" }] } };
  const plan = planDelta(next);
  assert.equal(plan.mode, "delta");
  assert.deepEqual(plan.recheck, [id]);
  assert.deepEqual(plan.carried, []);
  // Before the fix the ledger dropped paths: the same input without them carries the finding instead.
  const pathless = { ...next, previous: { ...next.previous, findings: next.previous.findings.map(({ paths, ...rest }) => rest) } };
  assert.deepEqual(planDelta(pathless).carried, [id]);
  // An absolute path is refused by the schema, so a ledger line never names a place on this machine.
  assert.ok(validateLine({ ...line, findings: [{ ...line.findings[0], paths: ["/Users/someone/src/a.tsx"] }] }).length > 0);
});

test("a full-required merge re-checks every earlier finding and writes a full review line", () => {
  const given = withFiles([{ path: "src/lib/money.ts", status: "M" }]);
  const plan = planDelta(given);
  const partial = reviewer();
  const onlyC = partial.earlier.find((entry) => entry.id === "F-cccccccccc");
  partial.earlier = partial.earlier.filter((entry) => entry !== onlyC);
  assert.throws(() => mergeDelta({ input: given, plan, reviewer: partial }), isDeltaInvalid(/F-cccccccccc had to be re-checked/), "C is in scope in a full run");
  partial.earlier.push({ ...onlyC, evidence: "full cabinet: the profile seat uploaded a 4 MB photo; it saved" });
  partial.new_findings.push({ title: "Help link in the footer is broken", severity: "nit", surface: null });
  const output = mergeDelta({ input: given, plan, reviewer: partial });
  assert.equal(output.mode, "full-required");
  assert.equal(output.full_reason, "shared-core-touched");
  assert.deepEqual(output.carried, []);
  assert.deepEqual(ids(output.earlier), ids(given.previous.findings));
  assert.deepEqual(output.new_findings.map((finding) => finding.surface), ["checkout", "search", null], "every surface is in scope in a full run");
  assert.deepEqual(output.off_surface, []);
  const line = toLedgerLine({ input: given, output, run: RUN });
  assert.equal(line.kind, "review");
  assert.deepEqual(line.delta, { of: "L-mj2k3b7c-33334444", mode: "full", full_reason: "shared-core-touched", deltas_since_full: 0 });
});

test("no previous run: nothing to re-check; statuses for unknown findings are ignored with a problems line", () => {
  const given = withFiles([{ path: "src/checkout/Total.tsx", status: "M" }], { previous: null });
  const output = mergeDelta({ input: given, reviewer: reviewer() });
  assert.equal(output.full_reason, "no-previous");
  assert.deepEqual(output.earlier, []);
  assert.deepEqual(output.carried, []);
  assert.equal(output.problems.filter((problem) => /not an earlier finding/.test(problem)).length, 5);
  assert.equal(toLedgerLine({ input: given, output, run: RUN }).delta.of, null);
});

test("mergeDelta refuses a plan that does not match its input (a carried list edited by hand)", () => {
  const given = input();
  const plan = planDelta(given);
  const tampered = { ...plan, recheck: plan.recheck.filter((id) => id !== "F-dddddddddd"), carried: [...plan.carried, "F-dddddddddd"] };
  assert.throws(() => mergeDelta({ input: given, plan: tampered, reviewer: reviewer() }), (error) => error.code === "delta-plan-mismatch" && error.exit === 1);
  assert.throws(() => mergeDelta({ input: given, plan: "plan.json", reviewer: reviewer() }), (error) => error.code === "delta-plan-mismatch");
});

test("planDelta refuses input that breaks the schema or repeats a surface or finding (exit 1)", () => {
  assert.throws(() => planDelta({ ...input(), surfaces: [] }), (error) => error.code === "schema-invalid" && error.exit === 1);
  assert.throws(() => planDelta({ ...input(), unexpected: true }), (error) => error.code === "schema-invalid" && error.exit === 1);
  const doubled = input();
  doubled.surfaces = [...doubled.surfaces, doubled.surfaces[0]];
  assert.throws(() => planDelta(doubled), (error) => error.code === "delta-input-invalid" && error.exit === 1);
  const repeated = input();
  repeated.previous = { ...repeated.previous, findings: [...repeated.previous.findings, repeated.previous.findings[0]] };
  assert.throws(() => planDelta(repeated), (error) => error.code === "delta-input-invalid" && /listed twice/.test(error.details.join()));
});

test("touchedSurfaces: a rename counts both paths, ignore wins, unmapped paths are listed once", () => {
  const surfaces = input().surfaces;
  const result = touchedSurfaces({
    files: [
      { path: "src/profile/Avatar.tsx", status: "R", old_path: "src/checkout/Avatar.tsx" },
      { path: "src/profile/README.md", status: "M" },
      { path: "./src/other/x.ts", status: "M" },
      { path: "src/other/x.ts", status: "M" },
    ],
    surfaces,
    ignore: ["**/*.md"],
  });
  assert.deepEqual(result.touched, [{ id: "checkout", because: ["src/checkout/Avatar.tsx"] }, { id: "profile", because: ["src/profile/Avatar.tsx"] }]);
  assert.deepEqual(result.untouched, ["search", "reports"]);
  assert.deepEqual(result.unmapped, ["src/other/x.ts"]);
});

test("toLedgerLine: an environment-blocked run carries env report fingerprints, never env reports in findings; mismatched output is refused", () => {
  const given = input();
  const output = mergeDelta({ input: given, reviewer: reviewer() });
  const blocked = toLedgerLine({ input: given, output, run: { ...RUN, outcome: "environment-blocked", env_reports: ["E-0123456789abcdef", "E-0123456789abcdef"], refs: { delta_output: "~/.local/share/super-outer/reviews/reports/d1.json" } } });
  assert.deepEqual(blocked.env_reports, ["E-0123456789abcdef"]);
  assert.equal(blocked.outcome, "environment-blocked");
  assert.throws(() => toLedgerLine({ input: given, output, run: { ...RUN, outcome: "environment-blocked" } }), (error) => error.code === "schema-invalid" && /env_reports/.test(error.errors.join()));
  assert.throws(() => toLedgerLine({ input: given, output: { ...output, head: "3".repeat(40) }, run: RUN }), (error) => error.code === "delta-mismatch");
  assert.throws(() => toLedgerLine({ input: given, output, run: { ...RUN, host: undefined } }), (error) => error.code === "schema-invalid", "host is required");
});

test("changedFiles parses git's -z name-status, refuses option-like revisions without running git, and reports git failures", () => {
  const calls = [];
  const fake = (stdout, status = 0, extra = {}) => (command, args, options) => { calls.push({ command, args, options }); return { status, stdout, stderr: "fatal: bad revision", ...extra }; };
  const z = ["M", "src/a b.ts", "R087", "src/old.ts", "src/new.ts", "D", "gone.ts", "C100", "src/t.ts", "src/copy.ts", "A", "src/ünïcode.ts", "U", "merge.ts", ""].join("\0");
  assert.deepEqual(changedFiles({ root: "/repo", base: "1".repeat(40), head: "HEAD", run: fake(z) }), [
    { path: "src/a b.ts", status: "M" },
    { path: "src/new.ts", status: "R", old_path: "src/old.ts" },
    { path: "gone.ts", status: "D" },
    { path: "src/copy.ts", status: "C", old_path: "src/t.ts" },
    { path: "src/ünïcode.ts", status: "A" },
    { path: "merge.ts", status: "M" },
  ]);
  assert.deepEqual(calls[0].args, ["-C", "/repo", "diff", "--name-status", "-M", "-z", "--no-color", `${"1".repeat(40)}...HEAD`, "--"]);
  assert.equal(calls[0].command, "git");
  assert.deepEqual(changedFiles({ root: "/repo", base: "main", head: "HEAD", run: fake("M\tsrc/x.ts\nR100\ta.ts\tb.ts\n") }), [
    { path: "src/x.ts", status: "M" }, { path: "b.ts", status: "R", old_path: "a.ts" },
  ]);
  const before = calls.length;
  for (const bad of ["--output=/tmp/x", "-p", "a..b", "", "main;rm", undefined]) {
    assert.throws(() => changedFiles({ root: "/repo", base: bad, head: "HEAD", run: fake("") }), (error) => error.code === "bad-revision" && error.exit === 2, String(bad));
  }
  assert.equal(calls.length, before, "nothing ran for a refused revision");
  assert.throws(() => changedFiles({ root: "/repo", base: "main", head: "HEAD", run: fake("", 128) }), (error) => error.code === "git-diff-failed" && /bad revision/.test(error.message));
  assert.throws(() => changedFiles({ root: "/repo", base: "main", head: "HEAD", run: fake("", null, { error: Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" }) }) }), (error) => error.code === "git-missing");
  assert.throws(() => changedFiles({ root: "/repo", base: "main", head: "HEAD", run: fake("R100\0only-one-path\0") }), (error) => error.code === "git-diff-unparsed");
});

test("baseIsAncestor reads git merge-base --is-ancestor: 0 true, 1 false, an unknown commit false, other failures throw", () => {
  const calls = [];
  const fake = (status, stderr = "", extra = {}) => (command, args) => { calls.push({ command, args }); return { status, stdout: "", stderr, ...extra }; };
  const base = "1".repeat(40);
  const head = "2".repeat(40);
  assert.equal(baseIsAncestor({ root: "/repo", base, head, run: fake(0) }), true);
  assert.deepEqual(calls[0], { command: "git", args: ["-C", "/repo", "merge-base", "--is-ancestor", base, head] });
  assert.equal(baseIsAncestor({ root: "/repo", base, head, run: fake(1) }), false);
  assert.equal(baseIsAncestor({ root: "/repo", base, head, run: fake(128, `fatal: Not a valid commit name ${base}\n`) }), false, "a base this clone does not have is not a proven ancestor");
  assert.throws(() => baseIsAncestor({ root: "/repo", base, head, run: fake(128, "fatal: not a git repository (or any of the parent directories): .git") }), (error) => error.code === "git-ancestry-failed" && /not a git repository/.test(error.message));
  assert.throws(() => baseIsAncestor({ root: "/repo", base, head, run: fake(null, "", { error: Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" }) }) }), (error) => error.code === "git-missing");
  const before = calls.length;
  for (const bad of ["--upload-pack=x", "a..b", "", undefined]) {
    assert.throws(() => baseIsAncestor({ root: "/repo", base: bad, head, run: fake(0) }), (error) => error.code === "bad-revision" && error.exit === 2, String(bad));
  }
  assert.throws(() => baseIsAncestor({ root: "", base, head, run: fake(0) }), (error) => error.code === "bad-root" && error.exit === 2);
  assert.equal(calls.length, before, "nothing ran for a refused revision");
});

test("changedFiles against a real temporary git repository: modify, add, delete and rename since the merge base", (t) => {
  const git = spawnSync("git", ["--version"], { encoding: "utf8" });
  if (git.status !== 0) { t.skip("git is not installed"); return; }
  const scratch = makeTempHome();
  const repo = makeTempDir("harness-kit-delta-repo-");
  const env = { ...scratch.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "Kit Test", GIT_AUTHOR_EMAIL: "kit@example.invalid", GIT_COMMITTER_NAME: "Kit Test", GIT_COMMITTER_EMAIL: "kit@example.invalid" };
  const run = (command, args, options = {}) => spawnSync(command, args, { encoding: "utf8", ...options, env, cwd: repo });
  const gitOk = (...args) => { const result = run("git", args); assert.equal(result.status, 0, result.stderr); return result.stdout.trim(); };
  gitOk("init", "-q", "-b", "main");
  const write = (relative, text) => { fs.mkdirSync(path.dirname(path.join(repo, relative)), { recursive: true }); fs.writeFileSync(path.join(repo, relative), text); };
  const long = (word) => Array.from({ length: 40 }, (_, index) => `${word} line ${index}`).join("\n");
  write("src/checkout/Total.tsx", "total v1\n");
  write("src/checkout/discount.ts", long("discount"));
  write("src/checkout/csv-export.ts", "csv\n");
  write("docs/notes.md", "notes\n");
  gitOk("add", "-A");
  gitOk("commit", "-q", "-m", "base");
  const base = gitOk("rev-parse", "HEAD");
  gitOk("checkout", "-q", "-b", "feature");
  write("src/checkout/Total.tsx", "total v2\n");
  write("src/search/Box.tsx", "box\n");
  fs.rmSync(path.join(repo, "src/checkout/csv-export.ts"));
  gitOk("mv", "src/checkout/discount.ts", "src/checkout/discount-codes.ts");
  gitOk("add", "-A");
  gitOk("commit", "-q", "-m", "feature");
  const head = gitOk("rev-parse", "HEAD");
  gitOk("checkout", "-q", "main");
  write("docs/notes.md", "changed on main after the branch point\n");
  gitOk("commit", "-q", "-am", "main moves on");
  const files = changedFiles({ root: repo, base, head, run }).sort((a, b) => (a.path < b.path ? -1 : 1));
  assert.deepEqual(files, [
    { path: "src/checkout/Total.tsx", status: "M" },
    { path: "src/checkout/csv-export.ts", status: "D" },
    { path: "src/checkout/discount-codes.ts", status: "R", old_path: "src/checkout/discount.ts" },
    { path: "src/search/Box.tsx", status: "A" },
  ]);
  const mainHead = gitOk("rev-parse", "main");
  assert.deepEqual(changedFiles({ root: repo, base: head, head: mainHead, run }), [{ path: "docs/notes.md", status: "M" }], "base...head: only head's side since the merge base");
  assert.equal(baseIsAncestor({ root: repo, base, head, run }), true);
  assert.equal(baseIsAncestor({ root: repo, base: head, head: mainHead, run }), false, "feature's head is not in main's history");
  assert.equal(baseIsAncestor({ root: repo, base: "e".repeat(40), head, run }), false, "a commit this clone never had");
  const plan = planDelta(withFiles(files));
  assert.equal(plan.mode, "delta");
  assert.deepEqual(plan.touched_surfaces.map((entry) => entry.id), ["checkout", "search"]);
});

test("templates/surfaces.example.json is a valid surface map and plans cleanly", () => {
  const surfaces = JSON.parse(fs.readFileSync(path.join(KIT, "templates", "surfaces.example.json"), "utf8"));
  const schema = loadSchema("delta-input");
  assert.deepEqual(validate(schema.properties.surfaces, surfaces, { root: schema }), []);
  assert.equal(new Set(surfaces.map((surface) => surface.id)).size, surfaces.length, "surface ids are unique");
  assert.ok(surfaces.every((surface) => (surface.journeys?.length ?? 0) + (surface.seats?.length ?? 0) + (surface.probes?.length ?? 0) > 0), "every surface names what to re-run");
  const plan = planDelta(input({ surfaces, previous: { ledger_line: "L-mj2k3b7c-33334444", findings: [] }, diff: { files: [{ path: "src/editor/Photo.tsx", status: "M" }] } }));
  assert.equal(plan.mode, "delta");
  assert.deepEqual(plan.brief.surfaces.map((surface) => surface.id), ["recipe-editor"]);
});
