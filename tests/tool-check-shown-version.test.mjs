// Repair round, review finding 10: the version the owner saw must be the
// version their answer covers.
//
// - `tool-check run` prints a fingerprint beside every item. `tool-check shown`
//   needs it for every id and refuses the whole block when one no longer
//   matches the record, as after a rescan between reading and showing.
// - Showing an answered item again leaves the answer with the row it was
//   given to; the new row waits for its own reply.
// - A mismatch's fingerprint covers the version it asks to move to, exactly as
//   printed, so "align React with 19.2" does not survive a target of 19.3.
// Every test drives the real command.
import { test } from "node:test";
import assert from "node:assert/strict";

import { sessionStartLine } from "../src/session-start.mjs";
import { MISMATCH, PURCHASES, REACT, REQUEST, UPGRADE, answer, cli, expoProject, item, pinOrMigrate, printed, purchasesRow, raw, read, registry, requestRow, scan, shown, shownAs, upgradeRow } from "./helpers/tool-check-records.mjs";

test("the check prints a fingerprint beside every finding, and the JSON and the record carry the same one", () => {
  const fixtures = registry();
  const root = expoProject(fixtures);
  const summary = scan(root, fixtures);
  const json = JSON.parse(cli(root, ["run", "--json"], { fixtures }).stdout);
  const seen = new Set();
  for (const id of [UPGRADE, MISMATCH, REQUEST, PURCHASES]) {
    const fingerprint = printed(summary, id);
    assert.match(fingerprint, /^[0-9a-f]{16}$/);
    assert.equal(item(root, id).fingerprint, fingerprint, id);
    assert.equal(json.findings.find((finding) => finding.id === id).fingerprint, fingerprint, id);
    seen.add(fingerprint);
  }
  assert.equal(seen.size, 4, "two findings share a fingerprint");
  assert.match(summary, /tool-check shown/, "the summary does not say what the fingerprint is for");
});

test("shown needs the fingerprint of every id: a block without one exits 1 and marks nothing", () => {
  const root = expoProject();
  const before = raw(root);
  const good = { [UPGRADE]: item(root, UPGRADE).fingerprint, [MISMATCH]: item(root, MISMATCH).fingerprint };

  const none = shownAs(root, [upgradeRow()]);
  assert.equal(none.status, 1, "a block with no fingerprints was accepted");
  assert.match(none.stderr, /fingerprint/);
  assert.match(none.stderr, /Nothing was marked/);

  const partial = shownAs(root, [upgradeRow({ fingerprints: { [UPGRADE]: good[UPGRADE] } })]);
  assert.equal(partial.status, 1, "an id without a fingerprint was accepted");
  assert.match(partial.stderr, /mismatch:react-native-reanimated/);

  assert.equal(shownAs(root, [upgradeRow({ fingerprints: { ...good, [REQUEST]: item(root, REQUEST).fingerprint } })]).status, 1, "a fingerprint for an id outside the row was accepted");
  assert.equal(shownAs(root, [upgradeRow({ fingerprints: { ...good, [UPGRADE]: "latest" } })]).status, 1, "a fingerprint that is not one was accepted");
  assert.equal(shownAs(root, [upgradeRow({ fingerprints: "all" })]).status, 1);
  assert.equal(raw(root), before, "a refused block changed the record");

  const done = shownAs(root, [upgradeRow({ fingerprints: good })]);
  assert.equal(done.status, 0, done.stderr);
  assert.equal(item(root, UPGRADE).shownRow.fingerprint, good[UPGRADE]);
  assert.equal(item(root, MISMATCH).shownRow.fingerprint, good[MISMATCH]);
});

test("a rescan between reading the check and reporting the block: the stale block is refused whole", () => {
  const root = expoProject();
  // What the agent read and put in front of the owner: "Upgrade expo 54 to 58".
  const displayed = scan(root, registry());
  const seen = { [UPGRADE]: printed(displayed, UPGRADE), [MISMATCH]: printed(displayed, MISMATCH), [REQUEST]: printed(displayed, REQUEST) };
  // Another check runs before `shown`: Expo 59 is out, so the record now says "54 to 59".
  scan(root, registry({ expoLatest: "59.0.1" }));
  assert.equal(item(root, UPGRADE).title, "Upgrade expo 54 to 59");
  const before = raw(root);

  const stale = shownAs(root, [upgradeRow({ fingerprints: { [UPGRADE]: seen[UPGRADE], [MISMATCH]: seen[MISMATCH] } }), requestRow({ fingerprints: { [REQUEST]: seen[REQUEST] } })]);
  assert.equal(stale.status, 1, "the owner saw 54 to 58 and the record took it as 54 to 59");
  assert.match(stale.stderr, /upgrade:expo:54-to-55/);
  assert.match(stale.stderr, /changed/);
  assert.match(stale.stderr, /Nothing was marked/);
  assert.equal(raw(root), before, "a stale block changed the record");
  // The rows whose findings did not change are not marked either: a block is taken whole or not at all.
  assert.notEqual(item(root, REQUEST).shown, true);
  assert.equal(answer(root, "Upgrade Expo", "yes to expo").status, 1);
  assert.equal(item(root, UPGRADE).answer, null);

  // Shown again as it is now, the answer is recorded against the version the owner saw.
  assert.equal(shown(root, [upgradeRow(), requestRow()]).status, 0);
  assert.equal(answer(root, "Upgrade Expo", "yes to expo").status, 0);
  assert.equal(item(root, UPGRADE).answer, "accepted");
  assert.equal(item(root, UPGRADE).shownRow.fingerprint, item(root, UPGRADE).fingerprint);
  assert.notEqual(item(root, UPGRADE).fingerprint, seen[UPGRADE]);
});

test("showing an answered item again under different options keeps the answer with the row it was given to", () => {
  const root = expoProject();
  assert.equal(shown(root, [upgradeRow(), requestRow()]).status, 0);
  assert.equal(answer(root, "Upgrade Expo", "no to expo").status, 0);
  const answeredAt = item(root, UPGRADE).answeredAt;
  const firstBlock = item(root, UPGRADE).shownRow.block;

  // The same item, now asked as a choice between two options.
  const again = shown(root, [pinOrMigrate(), purchasesRow()]);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /already answered/i);
  for (const id of [UPGRADE, MISMATCH]) {
    const found = item(root, id);
    // The earlier answer is still the answer, and it is still tied to the question it answered.
    assert.equal(found.answer, "declined", id);
    assert.equal(found.answeredAt, answeredAt, id);
    assert.equal(found.ownerReply.excerpt, "no to expo", id);
    assert.equal(found.answeredRow?.label, "Upgrade Expo", `${id}: the question the owner answered was replaced`);
    assert.equal(found.answeredRow.kind, "proposal", id);
    assert.equal(found.answeredRow.block, firstBlock, id);
    // The new question is on record as shown, with no answer of its own.
    assert.equal(found.shownRow.label, "Expo: pin now or migrate now", id);
    assert.equal(found.shownRow.kind, "choice", id);
    assert.equal(found.ownerReply.option, undefined, id);
  }
  // The answered rows are not waiting on the owner: only request and purchases, shown and never answered, are.
  assert.match(sessionStartLine(root, { now: new Date() }), /showed the owner 2 items still unanswered/);
  // The summary says which row the answer was given to.
  const summary = scan(root, registry());
  assert.match(summary.split("\n").find((text) => text.includes(`[${UPGRADE}]`)), /\[owner answered: declined, to the row "Upgrade Expo"; shown again since as "Expo: pin now or migrate now", no new answer\]/);
  // A rescan keeps the answer and its question together.
  assert.equal(item(root, UPGRADE).answer, "declined");
  assert.equal(item(root, UPGRADE).answeredRow.label, "Upgrade Expo");
  assert.equal(item(root, UPGRADE).shownRow.kind, "choice");

  // A third showing does not overwrite the question the answer belongs to.
  assert.equal(shown(root, [pinOrMigrate({ label: "Expo again" })]).status, 0);
  assert.equal(item(root, UPGRADE).answeredRow.label, "Upgrade Expo");
  assert.equal(item(root, UPGRADE).answer, "declined");

  // A reply to the new row replaces the answer, and the answer is then tied to that row.
  const reply = answer(root, "Expo again", "pin for now");
  assert.equal(reply.status, 0, reply.stderr);
  for (const id of [UPGRADE, MISMATCH]) {
    const found = item(root, id);
    assert.equal(found.answer, "later", id);
    assert.equal(found.ownerReply.option, "pin now", id);
    assert.equal(found.shownRow.label, "Expo again", id);
    assert.equal(found.answeredRow, undefined, id);
  }
});

test("an approval to align a package with one version does not survive a different target", () => {
  const dependencies = { expo: "~54.0.12", react: "19.1.0", request: "^2.88.0" };
  const expecting = (react, more = {}) => registry({ expects: { react }, ...more });
  const row = { label: "Align React with Expo 54", ids: [REACT], kind: "proposal", recommended: "accepted" };
  const root = expoProject(expecting("19.2.0"), dependencies);
  assert.match(item(root, REACT).detail, /expects 19\.2\.0/);
  assert.equal(item(root, REACT).target, "19.2.0");
  assert.equal(shown(root, [row, upgradeRow({ ids: [UPGRADE] })]).status, 0);
  assert.equal(answer(root, row.label, "yes to react").status, 0);
  assert.equal(answer(root, "Upgrade Expo", "leave expo for later").status, 0);
  const approved = item(root, REACT).fingerprint;

  // The same check again, then a new patch release of Expo's latest version: neither is what the owner decided on.
  scan(root, expecting("19.2.0"));
  scan(root, expecting("19.2.0", { expoLatest: "58.0.20" }));
  assert.equal(item(root, REACT).answer, "accepted");
  assert.equal(item(root, REACT).fingerprint, approved);
  assert.equal(item(root, UPGRADE).answer, "later", "a patch release of the latest version reopened the upgrade");

  // Expo 54 now expects React 19.3: the owner approved 19.2, not this.
  const summary = scan(root, expecting("19.3.0"));
  const react = item(root, REACT);
  assert.match(react.detail, /expects 19\.3\.0/);
  assert.notEqual(react.fingerprint, approved);
  assert.equal(react.answer, null, "the approval for 19.2 was carried to 19.3");
  assert.equal(react.shownRow, undefined);
  assert.equal(react.ownerReply, undefined);
  assert.ok(Number.isFinite(Date.parse(react.reopenedAt)));
  assert.match(summary.split("\n").find((text) => text.includes(`[${REACT}]`)), /changed since the owner was shown it/);
  assert.equal(item(root, UPGRADE).answer, "later", "the unrelated answer was lost");
  const early = answer(root, row.label, "yes to react");
  assert.equal(early.status, 1);
  assert.match(early.stderr, /changed/);

  // The target counts exactly as printed: 19.3.0 and 19.3.1 are different approvals.
  assert.equal(shown(root, [row]).status, 0);
  assert.equal(answer(root, row.label, "yes").status, 0);
  scan(root, expecting("19.3.1"));
  assert.equal(item(root, REACT).answer, null, "the approval for 19.3.0 was carried to 19.3.1");
});

test("the help and the refusal both show where the fingerprint goes", () => {
  const root = expoProject();
  const help = cli(root, ["--help"]);
  assert.match(help.stdout, /fingerprint/);
  const empty = cli(root, ["shown"]);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /"fingerprints"/);
  assert.equal(read(root).shown_block, undefined);
});
