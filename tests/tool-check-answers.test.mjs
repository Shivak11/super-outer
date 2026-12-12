// Tests for 6.8 change C5: an owner answer is recorded only with what the
// owner saw and said. Every test drives the real command (bin/super-outer.mjs
// tool-check run | shown | answer) against registry responses replayed from a
// folder the test writes. No test touches the network or the real home folder.
//
// The failure being closed (audit of 29 November 2026): the check found
// "Upgrade expo 54 to 58", the agent ran `tool-check shown` without putting
// the upgrade in its reply, the owner said "Go ahead with what you recommend",
// and the agent recorded `later` for an upgrade the owner never saw.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { sessionStartLine } from "../src/session-start.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

const BIN = fileURLToPath(new URL("../bin/super-outer.mjs", import.meta.url));
const RECORD = path.join(".engineering", "super-outer", "tool-check.json");
const tmp = (prefix) => tempDir(prefix);
const HOME = tmp("so-v68-home-");

const UPGRADE = "upgrade:expo:54-to-55";
const MISMATCH = "mismatch:react-native-reanimated";
const REQUEST = "deprecated:request";
const PURCHASES = "behind:react-native-purchases";

/** Registry responses in the shape the command keeps, saved the way its replay folder expects. */
function registry({ expoLatest = "58.0.19" } = {}) {
  const dir = tmp("so-v68-registry-");
  const save = (url, body) => fs.writeFileSync(path.join(dir, `${createHash("sha256").update(url).digest("hex").slice(0, 20)}.json`), JSON.stringify({ url, status: 200, body: JSON.stringify(body) }));
  const npm = (name, versions, latest, tags = {}, notices = {}) => {
    save(`https://registry.npmjs.org/${name}`, { name, "dist-tags": { latest, ...tags }, versions: Object.fromEntries(versions.map((version) => [version, notices[version] ? { deprecated: notices[version] } : {}])) });
    // No repository is listed, so the run names no publisher and searches for no skills or servers.
    save(`https://registry.npmjs.org/${name}/latest`, {});
  };
  npm("expo", ["54.0.12", "54.0.38", "55.0.32", expoLatest], expoLatest, { "sdk-55": "55.0.32" });
  npm("react-native-reanimated", ["3.16.1", "3.16.7", "4.1.1", "4.7.1"], "4.7.1");
  npm("react-native-purchases", ["7.28.1", "10.15.1"], "10.15.1");
  npm("request", ["2.88.2"], "2.88.2", {}, { "2.88.2": "request has been deprecated" });
  save("https://unpkg.com/expo@54.0.38/bundledNativeModules.json", { "react-native-reanimated": "~4.1.1" });
  save("https://unpkg.com/expo@55.0.32/bundledNativeModules.json", { "react-native-reanimated": "~4.2.0" });
  save(`https://unpkg.com/expo@${expoLatest}/bundledNativeModules.json`, { "react-native-reanimated": "4.7.1" });
  return dir;
}

const cli = (root, args, { input = "", fixtures = null } = {}) => spawnSync(process.execPath, [BIN, "tool-check", ...args, "--dir", root], {
  input,
  encoding: "utf8",
  env: isolatedEnv({ HOME, ...(fixtures ? { SUPER_OUTER_TOOL_CHECK_FIXTURES: fixtures } : {}) }),
});

const scan = (root, fixtures) => {
  const run = cli(root, ["run", "--write"], { fixtures });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout;
};

/** An Expo 54 project whose check was run and written by the real command. */
function expoProject(fixtures = registry()) {
  const root = tmp("so-v68-app-");
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ dependencies: { expo: "~54.0.12", "react-native-reanimated": "~3.16.1", "react-native-purchases": "^7.0.0", request: "^2.88.0" } }));
  scan(root, fixtures);
  return root;
}

const read = (root) => JSON.parse(fs.readFileSync(path.join(root, RECORD), "utf8"));
const item = (root, id) => read(root).findings.find((finding) => finding.id === id);
// From the repair round, `shown` needs the fingerprint the check printed beside every id (review finding 10),
// so each row is reported the way an agent reports it straight after a check: with the fingerprints on record.
const shown = (root, rows) => {
  const findings = read(root).findings;
  const fingerprints = (ids) => Object.fromEntries(ids.map((id) => [id, findings.find((finding) => finding.id === id)?.fingerprint]));
  return cli(root, ["shown"], { input: JSON.stringify({ rows: rows.map((row) => ({ ...row, fingerprints: fingerprints(row.ids) })) }) });
};
const answer = (root, row, reply, extra = []) => cli(root, ["answer", "--row", row, ...extra], { input: reply });

const upgradeRow = (over = {}) => ({ label: "Upgrade Expo", ids: [UPGRADE, MISMATCH], kind: "proposal", recommended: "accepted", ...over });
const requestRow = (over = {}) => ({ label: "Replace request", ids: [REQUEST], kind: "proposal", recommended: "accepted", ...over });
const purchasesRow = (over = {}) => ({ label: "Update purchases", ids: [PURCHASES], kind: "proposal", recommended: "later", ...over });

test("the check finds the upgrade the replay is about", () => {
  const root = expoProject();
  const ids = read(root).findings.map((finding) => finding.id);
  for (const id of [UPGRADE, MISMATCH, REQUEST, PURCHASES]) assert.ok(ids.includes(id), `${id} missing from ${ids.join(", ")}`);
  assert.equal(item(root, UPGRADE).title, "Upgrade expo 54 to 58");
});

test("the exact replay: the upgrade was never shown, so a blanket go-ahead cannot record later for it", () => {
  const root = expoProject();
  // The agent's reply to the owner left the upgrade out, so the block it reports has no upgrade row.
  assert.equal(shown(root, [requestRow()]).status, 0);
  const reply = "Go ahead with what you recommend";

  // The call the agent made in the audited session.
  const old = cli(root, ["answer", UPGRADE, "later"], { input: reply });
  assert.equal(old.status, 1, "the old call still records an answer");
  assert.equal(item(root, UPGRADE).answer, null);

  const named = answer(root, "Upgrade Expo", reply);
  assert.equal(named.status, 1);
  assert.match(named.stderr, /Upgrade Expo/);
  assert.match(named.stderr, /Nothing (was )?recorded/i);
  assert.equal(answer(root, "Upgrade Expo", reply, ["--expect", "later"]).status, 1);
  assert.equal(answer(root, "Replace request", reply, [UPGRADE]).status, 1, "an id outside the row rode along");

  const upgrade = item(root, UPGRADE);
  assert.equal(upgrade.answer, null, "later was recorded for an upgrade the owner never saw");
  assert.equal(upgrade.answeredAt, null);
  assert.notEqual(upgrade.shown, true);

  // The row that was shown is recorded at what the agent recommended.
  const ok = answer(root, "Replace request", reply);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(item(root, REQUEST).answer, "accepted");
  assert.equal(item(root, UPGRADE).answer, null);

  // The next check still lists the upgrade as open.
  const summary = cli(root, ["run"], { fixtures: registry() }).stdout;
  const line = summary.split("\n").find((text) => text.includes(`[${UPGRADE}]`));
  assert.ok(line, "the upgrade is missing from the summary");
  assert.doesNotMatch(line, /owner answered/);
  assert.match(summary.split("\n").find((text) => text.includes(`[${REQUEST}]`)), /\[owner answered: accepted\]/);
});

test("shown needs the block on stdin: no block, ids as arguments and unknown ids all exit 1 and mark nothing", () => {
  const root = expoProject();
  const before = fs.readFileSync(path.join(root, RECORD), "utf8");

  const empty = cli(root, ["shown"]);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /block/);
  assert.match(empty.stderr, /stdin/);

  const oldCall = cli(root, ["shown", UPGRADE]);
  assert.equal(oldCall.status, 1, "ids in arguments still mark an item as shown");
  assert.match(oldCall.stderr, /stdin/);

  const unknown = shown(root, [upgradeRow({ ids: [UPGRADE, "upgrade:nothing"] })]);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /upgrade:nothing/);

  for (const bad of ["not json", JSON.stringify({ rows: [] }), JSON.stringify({ rows: [{ label: "Upgrade Expo", ids: [UPGRADE], kind: "maybe", recommended: "accepted" }] }), JSON.stringify({ rows: [{ label: "Upgrade Expo", ids: [UPGRADE], kind: "proposal" }] }), JSON.stringify({ rows: [{ label: "Upgrade Expo", ids: [UPGRADE], kind: "choice", options: ["pin"] }] })]) {
    assert.equal(cli(root, ["shown"], { input: bad }).status, 1, bad);
  }
  assert.equal(fs.readFileSync(path.join(root, RECORD), "utf8"), before, "a refused shown changed the record");
});

test("shown stores, for each id, the row, its kind, what was recommended, the time and the finding's fingerprint", () => {
  const root = expoProject();
  const done = shown(root, [upgradeRow(), requestRow()]);
  assert.equal(done.status, 0, done.stderr);
  const record = read(root);
  for (const id of [UPGRADE, MISMATCH]) {
    const found = record.findings.find((finding) => finding.id === id);
    assert.equal(found.shown, true);
    assert.equal(found.evidence, "caller-supplied");
    assert.equal(found.shownRow.label, "Upgrade Expo");
    assert.equal(found.shownRow.kind, "proposal");
    assert.equal(found.shownRow.recommended, "accepted");
    assert.ok(Number.isFinite(Date.parse(found.shownRow.shownAt)));
    assert.match(found.shownRow.fingerprint, /^[0-9a-f]{16}$/);
  }
  assert.notEqual(item(root, UPGRADE).shownRow.fingerprint, item(root, MISMATCH).shownRow.fingerprint);
  assert.equal(item(root, PURCHASES).shown, undefined);
  assert.equal(record.shown_block.evidence, "caller-supplied");
  assert.deepEqual(record.shown_block.rows.map((row) => row.label), ["Upgrade Expo", "Replace request"]);
  // The session-start reminder counts what was shown and not answered.
  assert.match(sessionStartLine(root, { now: new Date() }), /showed the owner 3 items still unanswered/);
});

test("an expressly deferred row: \"leave expo for later\" records later for every id the row folds", () => {
  const root = expoProject();
  shown(root, [upgradeRow(), requestRow()]);
  const done = answer(root, "Upgrade Expo", "leave expo for later");
  assert.equal(done.status, 0, done.stderr);
  for (const id of [UPGRADE, MISMATCH]) {
    const found = item(root, id);
    assert.equal(found.answer, "later");
    assert.ok(Number.isFinite(Date.parse(found.answeredAt)));
    assert.equal(found.evidence, "caller-supplied");
    assert.equal(found.ownerReply.excerpt, "leave expo for later");
    assert.equal(found.shownRow.label, "Upgrade Expo");
  }
  // The same words say nothing about the other row.
  const other = answer(root, "Replace request", "leave expo for later");
  assert.equal(other.status, 1);
  assert.equal(item(root, REQUEST).answer, null);
  assert.match(sessionStartLine(root, { now: new Date() }), /showed the owner one item still unanswered/);
});

test("one proposal row and a plain yes or no: accepted or declined for every id in the row", () => {
  for (const [reply, expected] of [["yes", "accepted"], ["Yes please", "accepted"], ["ok", "accepted"], ["no", "declined"], ["No thanks", "declined"]]) {
    const root = expoProject();
    shown(root, [upgradeRow()]);
    const done = answer(root, "Upgrade Expo", reply);
    assert.equal(done.status, 0, `${reply}: ${done.stderr}`);
    assert.equal(item(root, UPGRADE).answer, expected, reply);
    assert.equal(item(root, MISMATCH).answer, expected, reply);
  }
});

test("a plain yes after two proposal rows records nothing", () => {
  const root = expoProject();
  shown(root, [upgradeRow(), requestRow()]);
  for (const row of ["Upgrade Expo", "Replace request"]) {
    const done = answer(root, row, "yes");
    assert.equal(done.status, 1, row);
    assert.match(done.stderr, /Nothing (was )?recorded/i);
  }
  for (const id of [UPGRADE, MISMATCH, REQUEST]) assert.equal(item(root, id).answer, null);
});

test("a blanket go-ahead after two proposal rows records each at its recommended answer", () => {
  for (const reply of ["Go ahead with what you recommend", "do what you suggest", "Your call."]) {
    const root = expoProject();
    shown(root, [upgradeRow({ recommended: "accepted" }), purchasesRow({ recommended: "later" })]);
    assert.equal(answer(root, "Upgrade Expo", reply).status, 0, reply);
    assert.equal(answer(root, "Update purchases", reply).status, 0, reply);
    assert.equal(item(root, UPGRADE).answer, "accepted", reply);
    assert.equal(item(root, MISMATCH).answer, "accepted", reply);
    assert.equal(item(root, PURCHASES).answer, "later", reply);
    assert.equal(item(root, PURCHASES).ownerReply.basis, "blanket go-ahead");
    // A row that was not in the block gets nothing from the same words.
    assert.equal(answer(root, "Replace request", reply).status, 1, reply);
    assert.equal(item(root, REQUEST).answer, null);
  }
});

test("a blanket go-ahead with one row named differently records that row as named", () => {
  const root = expoProject();
  shown(root, [upgradeRow({ recommended: "accepted" }), requestRow({ recommended: "accepted" })]);
  const reply = "Go ahead with what you recommend, but leave expo for later.";
  assert.equal(answer(root, "Upgrade Expo", reply).status, 0);
  assert.equal(answer(root, "Replace request", reply).status, 0);
  assert.equal(item(root, UPGRADE).answer, "later");
  assert.equal(item(root, REQUEST).answer, "accepted");
});

test("a choice row: a bare yes records nothing; naming the option records that option's answer", () => {
  const root = expoProject();
  // The first option does what the finding proposes (accepted); any other option waits (later).
  const choice = { label: "Expo: pin now or migrate now", ids: [UPGRADE, MISMATCH], kind: "choice", options: ["migrate now", "pin now"], recommended: "pin now" };
  assert.equal(shown(root, [choice]).status, 0);

  for (const reply of ["yes", "ok", "Go ahead with what you recommend"]) {
    const bare = answer(root, choice.label, reply);
    assert.equal(bare.status, 1, reply);
    assert.match(bare.stderr, /pin now/);
    assert.match(bare.stderr, /migrate now/);
    assert.equal(item(root, UPGRADE).answer, null, reply);
  }

  const pin = answer(root, choice.label, "pin for now");
  assert.equal(pin.status, 0, pin.stderr);
  for (const id of [UPGRADE, MISMATCH]) {
    assert.equal(item(root, id).answer, "later");
    assert.equal(item(root, id).ownerReply.option, "pin now");
    assert.equal(item(root, id).shownRow.kind, "choice");
  }
  const summary = cli(root, ["run"], { fixtures: registry() }).stdout;
  assert.match(summary.split("\n").find((text) => text.includes(`[${UPGRADE}]`)), /\[owner answered: later, chose "pin now"\]/);

  const migrate = answer(root, choice.label, "Let's migrate.");
  assert.equal(migrate.status, 0, migrate.stderr);
  assert.equal(item(root, UPGRADE).answer, "accepted");
  assert.equal(item(root, UPGRADE).ownerReply.option, "migrate now");
});

test("a choice row can state each option's answer, and naming both options records nothing", () => {
  const root = expoProject();
  const choice = { label: "Request library", ids: [REQUEST], kind: "choice", options: [{ option: "replace it", answer: "accepted" }, { option: "keep it", answer: "declined" }] };
  assert.equal(shown(root, [choice]).status, 0);
  assert.equal(answer(root, choice.label, "replace or keep, I can't tell").status, 1);
  assert.equal(item(root, REQUEST).answer, null);
  const done = answer(root, choice.label, "keep it");
  assert.equal(done.status, 0, done.stderr);
  assert.equal(item(root, REQUEST).answer, "declined");
  assert.equal(item(root, REQUEST).ownerReply.option, "keep it");
});

test("a reply that only mentions the subject, or asks a question, is refused", () => {
  const root = expoProject();
  shown(root, [upgradeRow(), requestRow()]);
  for (const reply of ["what does the expo upgrade involve?", "the expo one", "Expo. Hmm.", "I'm not sure about expo, maybe later", "How long would the expo upgrade take", ""]) {
    const done = answer(root, "Upgrade Expo", reply);
    assert.equal(done.status, 1, reply);
    assert.match(done.stderr, /Nothing (was )?recorded/i, reply);
    assert.equal(item(root, UPGRADE).answer, null, reply);
    assert.equal(item(root, MISMATCH).answer, null, reply);
  }
  // A question is not a yes on a single row either.
  const single = expoProject();
  shown(single, [upgradeRow()]);
  assert.equal(answer(single, "Upgrade Expo", "what does the expo upgrade involve?").status, 1);
  assert.equal(item(single, UPGRADE).answer, null);
});

test("an --expect that contradicts the reply is refused; one that matches is recorded", () => {
  const root = expoProject();
  shown(root, [upgradeRow(), requestRow()]);
  const wrong = answer(root, "Upgrade Expo", "leave Expo for later", ["--expect", "accepted"]);
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /later/);
  assert.equal(item(root, UPGRADE).answer, null);
  assert.equal(answer(root, "Upgrade Expo", "leave Expo for later", ["--expect", "sometime"]).status, 1);
  const right = answer(root, "Upgrade Expo", "leave Expo for later", ["--expect", "later"]);
  assert.equal(right.status, 0, right.stderr);
  assert.equal(item(root, UPGRADE).answer, "later");
});

test("the reply is read from stdin only, and only an excerpt of at most 200 characters is kept", () => {
  const root = expoProject();
  shown(root, [upgradeRow()]);
  // The owner's words in the arguments, nothing on stdin.
  assert.equal(cli(root, ["answer", "--row", "Upgrade Expo", "yes"]).status, 1);
  assert.equal(cli(root, ["answer", "--row", "Upgrade Expo", "accepted"]).status, 1);
  assert.equal(item(root, UPGRADE).answer, null);

  const tail = "PRIVATE-TAIL-OF-THE-REPLY";
  const reply = `Yes, go ahead with it ${"and tell me how it went ".repeat(12)}.\nSeparately, the office wifi password is ${tail}.`;
  const done = answer(root, "Upgrade Expo", reply);
  assert.equal(done.status, 0, done.stderr);
  const found = item(root, UPGRADE);
  assert.equal(found.answer, "accepted");
  assert.ok(found.ownerReply.excerpt.length <= 200, `excerpt is ${found.ownerReply.excerpt.length} characters`);
  assert.match(found.ownerReply.excerpt, /^Yes, go ahead/);
  assert.ok(!fs.readFileSync(path.join(root, RECORD), "utf8").includes(tail), "the whole reply was stored");
  assert.ok(!done.stdout.includes(tail));
});

test("replies that name rows: each row gets its own answer, and an unclear one gets none", () => {
  const rows = ["Upgrade Expo", "Replace request", "Update purchases"];
  const ids = [UPGRADE, REQUEST, PURCHASES];
  const cases = [
    ["yes to the upgrade, skip request", ["accepted", "declined", null]],
    ["Do the expo upgrade now and leave purchases for later.", ["accepted", null, "later"]],
    ["yes to the first one and the second one", ["accepted", "accepted", null]],
    ["Yes to all of them", ["accepted", "accepted", "accepted"]],
    ["yes to expo, no to the rest", ["accepted", "declined", "declined"]],
    ["not now for expo", ["later", null, null]],
    ["don't do the expo upgrade", ["declined", null, null]],
    ["expo: go ahead", ["accepted", null, null]],
    ["I recommend we wait on expo", ["later", null, null]],
    ["No, thanks. But do upgrade expo.", ["accepted", null, null]],
    // Unclear, contradictory or left out: nothing is recorded.
    ["skip expo for now", [null, null, null]],
    ["no, do the expo upgrade", [null, null, null]],
    ["no to everything except expo", [null, "declined", "declined"]],
    ["yes to all but request", ["accepted", null, "accepted"]],
    ["go with what you recommend except purchases", ["accepted", "accepted", null]],
    ["your recommendation seems risky", [null, null, null]],
    ["I wouldn't go with what you recommend", [null, null, null]],
    ["expo is fine", [null, null, null]],
    ["I read about the expo upgrade yesterday", [null, null, null]],
    ["ok. what about the expo upgrade", [null, null, null]],
    ["go ahead", [null, null, null]],
    ["sounds good", [null, null, null]],
  ];
  const root = expoProject();
  const fresh = fs.readFileSync(path.join(root, RECORD), "utf8");
  for (const [reply, expected] of cases) {
    fs.writeFileSync(path.join(root, RECORD), fresh);
    shown(root, [upgradeRow(), requestRow(), purchasesRow()]);
    expected.forEach((want, at) => {
      const done = answer(root, rows[at], reply);
      assert.equal(done.status, want ? 0 : 1, `"${reply}" for ${rows[at]}: ${done.stderr}`);
      assert.equal(item(root, ids[at]).answer, want, `"${reply}" for ${rows[at]}`);
    });
  }
});

test("rows labelled by number are answered by number, and a version number is not a row", () => {
  const cases = [
    ["yes to 1 and 3, no to 2", ["accepted", "declined", "accepted"]],
    ["skip #2", [null, "declined", null]],
    ["1 now, 3 later", ["accepted", null, "later"]],
    ["upgrade to 55 later", ["later", null, null]],
    ["2 weeks later is fine", [null, null, null]],
    ["1 and 2", [null, null, null]],
  ];
  const ids = [UPGRADE, REQUEST, PURCHASES];
  const root = expoProject();
  const fresh = fs.readFileSync(path.join(root, RECORD), "utf8");
  for (const [reply, expected] of cases) {
    fs.writeFileSync(path.join(root, RECORD), fresh);
    shown(root, [upgradeRow({ label: "1" }), requestRow({ label: "2" }), purchasesRow({ label: "3" })]);
    expected.forEach((want, at) => {
      const done = answer(root, String(at + 1), reply);
      assert.equal(done.status, want ? 0 : 1, `"${reply}" for row ${at + 1}: ${done.stderr}`);
      assert.equal(item(root, ids[at]).answer, want, `"${reply}" for row ${at + 1}`);
    });
  }
});

test("one proposal row: later and not now record later; a yes with a no, or no decision, records nothing", () => {
  const cases = [["later", "later"], ["not now", "later"], ["no, not now", "later"], ["go ahead", "accepted"], ["ok, skip it", "declined"], ["no, go ahead", null], ["I guess", null], ["yes, but what does it involve?", null]];
  const root = expoProject();
  const fresh = fs.readFileSync(path.join(root, RECORD), "utf8");
  for (const [reply, want] of cases) {
    fs.writeFileSync(path.join(root, RECORD), fresh);
    shown(root, [upgradeRow()]);
    const done = answer(root, "Upgrade Expo", reply);
    assert.equal(done.status, want ? 0 : 1, `"${reply}": ${done.stderr}`);
    assert.equal(item(root, UPGRADE).answer, want, reply);
  }
});

test("a proposal row beside a choice row: a plain yes records neither", () => {
  const root = expoProject();
  shown(root, [upgradeRow(), { label: "Request: replace or keep", ids: [REQUEST], kind: "choice", options: [{ option: "replace", answer: "accepted" }, { option: "keep", answer: "declined" }] }]);
  assert.equal(answer(root, "Upgrade Expo", "yes").status, 1);
  assert.equal(answer(root, "Request: replace or keep", "yes").status, 1);
  assert.equal(item(root, UPGRADE).answer, null);
  assert.equal(item(root, REQUEST).answer, null);
  // Words about the other row are not this row's option, and the choice is named on its own.
  const reply = "keep request, expo later";
  assert.equal(answer(root, "Upgrade Expo", reply).status, 0);
  assert.equal(answer(root, "Request: replace or keep", reply).status, 0);
  assert.equal(item(root, UPGRADE).answer, "later");
  assert.equal(item(root, REQUEST).answer, "declined");
  assert.equal(item(root, REQUEST).ownerReply.option, "keep");
});

test("a block shown more than 14 days ago has to be shown again", () => {
  const root = expoProject();
  shown(root, [upgradeRow()]);
  const record = read(root);
  record.shown_block.shownAt = new Date(Date.now() - 15 * 24 * 3600 * 1000).toISOString();
  fs.writeFileSync(path.join(root, RECORD), `${JSON.stringify(record, null, 2)}\n`);
  const old = answer(root, "Upgrade Expo", "yes");
  assert.equal(old.status, 1);
  assert.match(old.stderr, /14 days/);
  assert.equal(item(root, UPGRADE).answer, null);
  assert.equal(shown(root, [upgradeRow()]).status, 0);
  assert.equal(answer(root, "Upgrade Expo", "yes").status, 0);
});

test("a stale fingerprint is refused", () => {
  const root = expoProject();
  shown(root, [upgradeRow()]);
  // The finding in the record is no longer the one the owner was shown.
  const record = read(root);
  const found = record.findings.find((finding) => finding.id === UPGRADE);
  found.title = "Upgrade expo 54 to 59";
  found.detail = found.detail.replace("4 versions behind", "5 versions behind").replace("58.0.19", "59.0.1");
  fs.writeFileSync(path.join(root, RECORD), `${JSON.stringify(record, null, 2)}\n`);
  const done = answer(root, "Upgrade Expo", "yes");
  assert.equal(done.status, 1);
  assert.match(done.stderr, /changed/);
  assert.equal(item(root, UPGRADE).answer, null);
  assert.equal(item(root, MISMATCH).answer, null, "the rest of the row was recorded");
});

test("a rescan keeps an answer while the finding is the same, and reopens it when the finding changed", () => {
  const root = expoProject();
  shown(root, [upgradeRow(), requestRow()]);
  assert.equal(answer(root, "Upgrade Expo", "leave expo for later").status, 0);
  assert.equal(answer(root, "Replace request", "yes to request").status, 0);

  // Same registry answers, then a new patch release: nothing the owner decided on has changed.
  scan(root, registry());
  scan(root, registry({ expoLatest: "58.0.20" }));
  assert.equal(item(root, UPGRADE).answer, "later");
  assert.equal(item(root, UPGRADE).evidence, "caller-supplied");
  assert.equal(item(root, UPGRADE).ownerReply.excerpt, "leave expo for later");
  assert.equal(item(root, UPGRADE).shownRow.label, "Upgrade Expo");

  // Expo 59 is out: the finding now reads "54 to 59", which the owner never saw.
  const summary = scan(root, registry({ expoLatest: "59.0.1" }));
  const upgrade = item(root, UPGRADE);
  assert.equal(upgrade.title, "Upgrade expo 54 to 59");
  assert.equal(upgrade.answer, null, "the answer to the old finding was kept");
  assert.equal(upgrade.answeredAt, null);
  assert.equal(upgrade.shownRow, undefined);
  assert.equal(upgrade.ownerReply, undefined);
  assert.ok(Number.isFinite(Date.parse(upgrade.reopenedAt)));
  assert.match(summary.split("\n").find((text) => text.includes(`[${UPGRADE}]`)), /changed since the owner was shown it/);
  // Findings that did not change keep their answers.
  assert.equal(item(root, REQUEST).answer, "accepted");
  assert.equal(item(root, MISMATCH).answer, "later");
  assert.match(sessionStartLine(root, { now: new Date() }), /showed the owner one item still unanswered/);

  // It must be shown again before a new answer is taken.
  const early = answer(root, "Upgrade Expo", "leave expo for later");
  assert.equal(early.status, 1);
  assert.match(early.stderr, /changed/);
  assert.equal(item(root, UPGRADE).answer, null);
  assert.equal(shown(root, [upgradeRow()]).status, 0);
  assert.equal(answer(root, "Upgrade Expo", "yes").status, 0);
  assert.equal(item(root, UPGRADE).answer, "accepted");
  assert.equal(item(root, UPGRADE).reopenedAt, undefined);
});

test("a record from before 6.8: past answers are kept and marked legacy, and a new answer needs the row shown again", () => {
  const root = expoProject();
  // What the 6.7 command left: a boolean and an answer, nothing about what was shown or said.
  const record = read(root);
  const answeredAt = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  record.findings = record.findings.map((finding) => {
    if (finding.id === UPGRADE) return { ...finding, shown: true, answer: "declined", answeredAt };
    if (finding.id === REQUEST) return { ...finding, shown: true };
    return finding;
  });
  fs.writeFileSync(path.join(root, RECORD), `${JSON.stringify(record, null, 2)}\n`);

  scan(root, registry());
  const upgrade = item(root, UPGRADE);
  assert.equal(upgrade.answer, "declined");
  assert.equal(upgrade.answeredAt, answeredAt);
  assert.equal(upgrade.shown, true);
  assert.equal(upgrade.evidence, "legacy");
  assert.equal(item(root, REQUEST).evidence, "legacy");
  assert.equal(item(root, REQUEST).shown, true);
  assert.equal(item(root, PURCHASES).evidence, undefined);
  // The reminder still counts the legacy item that was shown and not answered.
  assert.match(sessionStartLine(root, { now: new Date() }), /showed the owner one item still unanswered/);

  for (const [row, reply] of [["Upgrade Expo", "yes"], ["Replace request", "yes"]]) {
    const refused = answer(root, row, reply);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /Nothing (was )?recorded/i);
  }
  assert.equal(cli(root, ["answer", REQUEST, "accepted"], { input: "yes" }).status, 1, "the 6.7 call still records");
  assert.equal(item(root, UPGRADE).answer, "declined");
  assert.equal(item(root, REQUEST).answer, null);

  assert.equal(shown(root, [requestRow()]).status, 0);
  assert.equal(answer(root, "Replace request", "yes").status, 0);
  assert.equal(item(root, REQUEST).answer, "accepted");
  assert.equal(item(root, REQUEST).evidence, "caller-supplied");
  assert.equal(item(root, UPGRADE).evidence, "legacy", "the old answer is still marked as legacy");
});

test("a row that folds several ids is recorded whole or not at all", () => {
  const root = expoProject();
  shown(root, [upgradeRow({ ids: [UPGRADE, MISMATCH, PURCHASES] }), requestRow()]);
  const done = answer(root, "Upgrade Expo", "yes to expo", [UPGRADE, MISMATCH, PURCHASES]);
  assert.equal(done.status, 0, done.stderr);
  for (const id of [UPGRADE, MISMATCH, PURCHASES]) assert.equal(item(root, id).answer, "accepted");
  assert.equal(item(root, REQUEST).answer, null);
});

test("a group where one id was never shown is refused", () => {
  const root = expoProject();
  // The owner saw a row about Expo alone.
  shown(root, [upgradeRow({ ids: [UPGRADE] }), requestRow()]);
  const extra = answer(root, "Upgrade Expo", "yes to expo", [UPGRADE, MISMATCH]);
  assert.equal(extra.status, 1);
  assert.match(extra.stderr, /mismatch:react-native-reanimated/);
  assert.equal(item(root, UPGRADE).answer, null);
  assert.equal(item(root, MISMATCH).answer, null);

  // A block that lists an id whose own shown record is missing is refused whole.
  const record = read(root);
  record.shown_block.rows[0].ids.push(MISMATCH);
  fs.writeFileSync(path.join(root, RECORD), `${JSON.stringify(record, null, 2)}\n`);
  const edited = answer(root, "Upgrade Expo", "yes to expo");
  assert.equal(edited.status, 1);
  assert.match(edited.stderr, /Nothing (was )?recorded/i);
  assert.equal(item(root, UPGRADE).answer, null);
  assert.equal(item(root, MISMATCH).answer, null);
});

test("a second block replaces the first: rows from the earlier block must be shown again", () => {
  const root = expoProject();
  shown(root, [upgradeRow()]);
  shown(root, [requestRow()]);
  // Two one-row calls must not let a bare yes cover two rows.
  assert.equal(answer(root, "Upgrade Expo", "yes").status, 1);
  assert.equal(item(root, UPGRADE).answer, null);
  assert.equal(answer(root, "Replace request", "yes").status, 0);
  assert.equal(item(root, REQUEST).answer, "accepted");
});

test("the record is still never written through a symbolic link", () => {
  const root = expoProject();
  const file = path.join(root, RECORD);
  const target = path.join(tmp("so-v68-target-"), "elsewhere.json");
  fs.renameSync(file, target);
  fs.symlinkSync(target, file);
  const before = fs.readFileSync(target, "utf8");
  assert.equal(shown(root, [upgradeRow()]).status, 1);
  assert.equal(answer(root, "Upgrade Expo", "yes").status, 1);
  assert.equal(fs.readFileSync(target, "utf8"), before);
});

test("the help names the new commands", () => {
  const help = spawnSync(process.execPath, [BIN, "tool-check", "--help"], { encoding: "utf8", env: isolatedEnv({ HOME }) });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /shown/);
  assert.match(help.stdout, /answer --row <label>/);
  assert.match(help.stdout, /stdin/);
  assert.doesNotMatch(help.stdout, /answer <id>\.\.\. <accepted\|declined\|later>/);
});
