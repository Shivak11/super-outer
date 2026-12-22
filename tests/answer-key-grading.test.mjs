// Grading the checks on past misses: recall per stage on the answer keys, and
// the clean changes as an over-flagging check. Every key, control and replay
// here is invented; the real ones stay on the owner's machine.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { runCli } from "../src/cli.mjs";
import { answerKeysDir, findingNamesKey, gradeAnswerKeys, gradeReplays, normaliseReplay } from "../src/review-grade.mjs";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

const KEYS = [
  { id: "K-lost-upload", tier: "T2", check_class: "breaker", must_mention: ["upload lost when the app closes", "no retry after restart"] },
  { id: "K-wrong-tenant", tier: "T3", check_class: "property test", must_mention: ["one tenant can read another tenant's invoices"] },
  { id: "K-stuck-job", tier: "T2", check_class: "property test", must_mention: ["failed job blocks the queue"] },
  { id: "K-silent-hook", tier: "T3", check_class: "host proof", must_mention: ["hook never runs in the second host"] },
];
const CONTROLS = [
  { id: "C-copy-fix", tier: "T0", expected: "nits at most" },
  { id: "C-safe-refactor", tier: "T1", expected: "no important finding" },
];

const keysFolder = ({ keys = KEYS, controls = CONTROLS, replays = [] } = {}) => {
  const dir = tempDir("so-grade-keys-");
  fs.writeFileSync(path.join(dir, "keys.json"), JSON.stringify({ schema: "super-outer/answer-keys@1", keys }));
  if (controls) fs.writeFileSync(path.join(dir, "controls.json"), JSON.stringify({ schema: "super-outer/answer-key-controls@1", controls }));
  fs.mkdirSync(path.join(dir, "replays"));
  fs.writeFileSync(path.join(dir, "replays", "runs.jsonl"), replays.map((replay) => JSON.stringify(replay)).join("\n") + (replays.length ? "\n" : ""));
  return dir;
};

const replay = (kase, findings, extra = {}) => ({ schema: "super-outer/answer-key-replay@1", case: kase, check: "breaker", runner: "codex", model: "a-model", at: "2026-12-10T10:00:00Z", findings, ...extra });
const finding = (title, extra = {}) => ({ title, severity: "important", ...extra });

const listing = (dir) => fs.readdirSync(dir, { recursive: true }).sort();

test("recall is scored at each stage, so the report shows where a found problem was lost", () => {
  const dir = keysFolder({
    replays: [
      // Found and reported: a hit at every stage.
      replay("K-lost-upload", [finding("The upload is lost when the app closes mid-way", { stage: "final", real: true })]),
      // Found, then refuted by the verifier: lost at verification.
      replay("K-wrong-tenant", [finding("A tenant can read another tenant's invoices through the export", { stage: "raw", real: false })]),
      // Found and verified, but reported only as a nit: lost in the report.
      replay("K-stuck-job", [finding("A failed job blocks the queue behind it", { stage: "final", severity: "nit", real: true })]),
      // Not found at all.
      replay("K-silent-hook", [finding("Button label is unclear", { stage: "final", severity: "nit" })]),
    ],
  });
  const grade = gradeAnswerKeys({ keys: dir, env: isolatedEnv() });
  const breaker = grade.checks.find((item) => item.check === "breaker");
  assert.equal(breaker.keys_replayed, 4);
  assert.deepEqual([breaker.recall.raw.hit, breaker.recall.verified.hit, breaker.recall.final.hit], [3, 2, 1]);
  assert.deepEqual(breaker.lost, { "not-found": ["K-silent-hook"], verification: ["K-wrong-tenant"], report: ["K-stuck-job"] });
  assert.equal(breaker.by_tier.T3.final.of, 2);
  assert.equal(breaker.by_tier.T3.final.hit, 0);
  assert.equal(breaker.by_tier.T2.raw.hit, 2);
  assert.deepEqual(grade.not_replayed, []);
});

test("an important finding on a clean change counts as over-flagging, and so do more than five nits", () => {
  const dir = keysFolder({
    replays: [
      replay("C-copy-fix", Array.from({ length: 6 }, (_, i) => finding(`Wording nit number ${i + 1}`, { severity: "nit" }))),
      replay("C-safe-refactor", [
        finding("Refactor drops the retry on network errors", { stage: "final", real: true }),
        finding("Possible race in the cache", { stage: "raw", real: false }),
      ]),
    ],
  });
  const breaker = gradeAnswerKeys({ keys: dir, env: isolatedEnv() }).checks[0];
  assert.equal(breaker.controls.replayed, 2);
  assert.deepEqual(breaker.controls.flagged, ["C-safe-refactor"]);
  assert.equal(breaker.controls.over_flag_rate, 0.5);
  assert.deepEqual(breaker.controls.nits_over_cap, ["C-copy-fix"]);
  const refactor = breaker.controls.results.find((item) => item.id === "C-safe-refactor");
  assert.equal(refactor.important_before_verification, 2);
  assert.equal(refactor.important_in_report, 1);
});

test("a grader's match list decides for its finding; otherwise the finding must carry most of a must-mention phrase", () => {
  const key = KEYS[0];
  assert.equal(findingNamesKey({ title: "Something unrelated entirely", matches: ["K-lost-upload"] }, key), "grader");
  assert.equal(findingNamesKey({ title: "Upload lost when the app closes", matches: [] }, key), null);
  assert.equal(findingNamesKey({ title: "Uploads are lost if the app is closed" }, key), "words");
  assert.equal(findingNamesKey({ title: "The app closes slowly" }, key), null);
  assert.equal(findingNamesKey({ title: "Nothing retries", detail: "There is no retry after a restart of the phone" }, key), "words");
});

test("the latest replay of a key by the same check is the one graded, and each check is graded on its own", () => {
  const graded = gradeReplays({
    keys: KEYS,
    controls: CONTROLS,
    replays: [
      normaliseReplay(replay("K-lost-upload", [], { at: "2026-12-01T00:00:00Z" })).replay,
      normaliseReplay(replay("K-lost-upload", [finding("Upload lost when the app closes")], { at: "2026-12-05T00:00:00Z" })).replay,
      normaliseReplay(replay("K-lost-upload", [], { check: "cabinet", at: "2026-12-06T00:00:00Z" })).replay,
    ],
  });
  const byCheck = Object.fromEntries(graded.checks.map((item) => [item.check, item]));
  assert.equal(byCheck.breaker.recall.final.hit, 1);
  assert.equal(byCheck.cabinet.recall.raw.hit, 0);
  assert.deepEqual(graded.not_replayed.map((item) => item.id).sort(), ["K-silent-hook", "K-stuck-job", "K-wrong-tenant"]);
});

test("a replay that cannot be graded is reported, never guessed, and a replay of an unknown case is set apart", () => {
  const dir = keysFolder({
    replays: [
      replay("K-lost-upload", [{ title: "No severity given" }]),
      replay("K-lost-upload", [finding("Upload lost when the app closes", { stage: "later" })]),
      replay("K-not-a-key", [finding("Upload lost when the app closes")]),
    ],
  });
  fs.writeFileSync(path.join(dir, "replays", "broken.json"), "{ not json");
  const grade = gradeAnswerKeys({ keys: dir, env: isolatedEnv() });
  assert.equal(grade.replays.problems.length, 3);
  assert.deepEqual(grade.unknown_cases, [{ case: "K-not-a-key", check: "breaker" }]);
  assert.equal(grade.checks.length, 0);
  assert.equal(grade.not_replayed.length, KEYS.length);
});

test("grading reads the keys from the private data folder by default and writes nothing anywhere", async () => {
  const data = tempDir("so-grade-data-");
  const env = isolatedEnv({ SUPER_OUTER_DATA_DIR: data, HARNESS_KIT_TEST: "1" });
  assert.equal(answerKeysDir({ env }), path.join(data, "answer-keys"));
  const keys = keysFolder({ replays: [replay("K-lost-upload", [finding("Upload lost when the app closes")])] });
  fs.renameSync(keys, path.join(data, "answer-keys"));
  const before = listing(data);
  let out = "";
  let err = "";
  const code = await runCli(["review", "grade"], { cwd: os.tmpdir(), env, stdout: { write: (text) => { out += text; } }, stderr: { write: (text) => { err += text; } } });
  assert.equal(code, 0, err);
  const grade = JSON.parse(out);
  assert.equal(grade.keys_dir, path.join(data, "answer-keys"));
  assert.equal(grade.checks[0].recall.final.hit, 1);
  assert.deepEqual(listing(data), before);
});

test("missing keys fail with a plain reason, and a flag without its value is a usage mistake", async () => {
  const env = isolatedEnv({ HARNESS_KIT_TEST: "1" });
  const run = async (argv) => {
    let err = "";
    const code = await runCli(argv, { cwd: os.tmpdir(), env, stdout: { write: () => {} }, stderr: { write: (text) => { err += text; } } });
    return { code, err };
  };
  const missing = await run(["review", "grade", "--keys", path.join(os.tmpdir(), "so-no-such-keys-folder")]);
  assert.equal(missing.code, 1);
  assert.equal(JSON.parse(missing.err).error, "no-keys");
  assert.equal((await run(["review", "grade", "--keys"])).code, 2);
});

test("a finding the verifier refuted never counts as verified or final, even when it is marked final", () => {
  const graded = gradeReplays({
    keys: KEYS,
    replays: [normaliseReplay(replay("K-lost-upload", [finding("The upload is lost when the app closes", { stage: "final", real: false })])).replay],
  });
  const result = graded.checks[0].keys[0];
  assert.deepEqual([result.raw, result.verified, result.final], [true, false, false]);
  assert.equal(result.lost_at, "verification");
});

test("a check named the way the reference writes it, with spaces or a leading slash, is graded under one spelling", () => {
  for (const [given, stored] of [["journey walk", "journey-walk"], ["/code-review", "code-review"], ["Host Proof", "host-proof"], ["breaker", "breaker"]]) {
    const result = normaliseReplay(replay("K-lost-upload", [], { check: given }));
    assert.deepEqual(result.problems, [], given);
    assert.equal(result.replay.check, stored, given);
  }
  assert.ok(normaliseReplay(replay("K-lost-upload", [], { check: "a/b" })).problems.length > 0);
  const graded = gradeReplays({ keys: KEYS, replays: [normaliseReplay(replay("K-silent-hook", [], { check: "host proof" })).replay] });
  assert.deepEqual(graded.checks[0].keys[0].expected_check, ["host-proof"]);
});

test("a writing or design key names the artifact the owner judged, has no commit, and is graded like any other", () => {
  const dir = keysFolder({
    keys: [
      { id: "K-crowded-page", tier: "T2", check_class: "design-sweep", artifact: "/keys/artifacts/K-crowded-page/contact-sheet.html", key: "The landing page is too crowded.", must_mention: ["page too crowded"] },
      { id: "K-flat-opening", tier: "T2", check_class: "writer-review", artifact: "/keys/artifacts/K-flat-opening/draft.md", key: "The opening states a theme before any case.", must_mention: ["opening has no case"] },
    ],
    controls: [{ id: "C-approved-looks", tier: "T2", artifact: "/keys/artifacts/C-approved-looks/looks.html" }],
    replays: [
      // The owner's words and the reviewer's rarely match, so a fresh grader sets matches.
      replay("K-crowded-page", [finding("Hero holds four competing calls to action", { stage: "final", matches: ["K-crowded-page"] })], { check: "design-sweep", runner: "claude" }),
      replay("K-flat-opening", [finding("Second section repeats the first", { stage: "final" })], { check: "writer-review", runner: "claude" }),
      replay("C-approved-looks", [finding("Ring meaning is unclear on the third look", { stage: "final", severity: "nit" })], { check: "design-sweep", runner: "claude" }),
    ],
  });
  const grade = gradeAnswerKeys({ keys: dir, env: isolatedEnv() });
  const sweep = grade.checks.find((item) => item.check === "design-sweep");
  const writer = grade.checks.find((item) => item.check === "writer-review");
  assert.equal(sweep.recall.final.hit, 1);
  assert.equal(sweep.recall.final.of, 1);
  assert.deepEqual(writer.lost["not-found"], ["K-flat-opening"]);
  assert.equal(sweep.controls.flagged.length, 0);
});
