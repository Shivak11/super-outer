// Repair round, review finding 5: the tool check recorded decisions the owner
// withheld. "I haven't approved Expo" was recorded as accepted; "I still need
// to decide whether to migrate" picked migration; and "Yes to Expo, but I'm
// not sure about request" threw the clear Expo answer away.
//
// The reader now records a decision only when the owner affirmatively decided
// that row or option. A negation, a hedge or a condition applies to the clause
// it sits in, and where the reader is in doubt it records nothing and says
// what it could not read. Every reply here goes through the real command.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RECORD, UPGRADE, MISMATCH, REQUEST, PURCHASES, answer, expoProject, item, pinOrMigrate, purchasesRow, raw, requestRow, shown, upgradeRow } from "./helpers/tool-check-records.mjs";

const ROWS = ["Upgrade Expo", "Replace request", "Update purchases"];
const IDS = [UPGRADE, REQUEST, PURCHASES];

/** Shows the three proposal rows afresh, pipes one reply in for each row, and checks what was recorded. */
function threeRows(cases) {
  const root = expoProject();
  const fresh = raw(root);
  for (const [reply, expected] of cases) {
    fs.writeFileSync(path.join(root, RECORD), fresh);
    assert.equal(shown(root, [upgradeRow(), requestRow(), purchasesRow()]).status, 0);
    expected.forEach((want, at) => {
      const done = answer(root, ROWS[at], reply);
      assert.equal(done.status, want ? 0 : 1, `"${reply}" for ${ROWS[at]}: ${done.stdout}${done.stderr}`);
      assert.equal(item(root, IDS[at]).answer, want, `"${reply}" for ${ROWS[at]}`);
      if (!want) assert.match(done.stderr, /Nothing recorded/, `"${reply}" for ${ROWS[at]}`);
    });
  }
}

/** One row in the block: pipes each reply in and checks what was recorded for it. */
function oneRow(row, cases, check = () => {}) {
  const root = expoProject();
  const fresh = raw(root);
  for (const [reply, want, option] of cases) {
    fs.writeFileSync(path.join(root, RECORD), fresh);
    assert.equal(shown(root, [row]).status, 0);
    const done = answer(root, row.label, reply);
    assert.equal(done.status, want ? 0 : 1, `"${reply}": ${done.stdout}${done.stderr}`);
    for (const id of row.ids) assert.equal(item(root, id).answer, want, `"${reply}" for ${id}`);
    if (!want) assert.match(done.stderr, /Nothing recorded/, reply);
    if (option) assert.equal(item(root, row.ids[0]).ownerReply.option, option, reply);
    check(reply, done, root);
  }
}

test("the review's cases: a withheld approval records nothing, and a clear answer survives doubt about another row", () => {
  threeRows([
    ["I haven't approved Expo", [null, null, null]],
    ["Yes to Expo, but I'm not sure about request", ["accepted", null, null]],
  ]);
  // The same words about the only row in a block.
  oneRow(upgradeRow(), [["I haven't approved Expo", null]]);
});

test("the review's case: \"I still need to decide whether to migrate\" picks no option of a pin-or-migrate choice", () => {
  oneRow(pinOrMigrate(), [["I still need to decide whether to migrate", null]]);
});

test("negated approvals: a yes that is denied, withheld or not yet given is not a yes", () => {
  threeRows([
    ["I haven't decided on expo yet", [null, null, null]],
    ["I never said yes to request", [null, null, null]],
    ["I didn't approve the expo upgrade, but yes to request", [null, "accepted", null]],
    ["Expo is not approved yet", [null, null, null]],
    ["No approval for expo yet", [null, null, null]],
    ["I'm not ok with the expo upgrade", [null, null, null]],
    ["I can't approve expo", [null, null, null]],
    // "Not yet" about a named row is a plain "ask me again later".
    ["Not yet for expo, yes to request", ["later", "accepted", null]],
    // An instruction not to do it is a decision; a report that nothing was said is not.
    ["Don't do expo, I never said yes to request", ["declined", null, null]],
  ]);
});

test("hedges: maybe, probably, I think and I guess record nothing for the rows they govern", () => {
  threeRows([
    ["Maybe expo, definitely yes to request", [null, "accepted", null]],
    ["Probably yes to expo", [null, null, null]],
    ["I think yes to expo and request", [null, null, null]],
    ["Yes to everything, I guess", [null, null, null]],
    // A doubt in a sentence of its own, naming no row, covers the whole reply.
    ["Yes to expo. Hmm, maybe not.", [null, null, null]],
    ["No to request, and I'm still thinking about expo", [null, "declined", null]],
  ]);
});

test("conditions: a yes that depends on something is not recorded", () => {
  threeRows([
    ["Yes to expo if it is free", [null, null, null]],
    ["Yes to request unless it breaks login, and yes to expo", ["accepted", null, null]],
    ["Go ahead with expo once the tests pass", [null, null, null]],
    ["If it costs nothing, yes to purchases", [null, null, null]],
  ]);
});

test("double negatives record nothing: they are never read as a no, and never as a yes", () => {
  threeRows([
    ["I'm not saying no to expo", [null, null, null]],
    ["I wouldn't say no to expo", [null, null, null]],
    ["Don't skip expo", [null, null, null]],
    ["No reason not to do expo", [null, null, null]],
    ["I don't disagree with replacing request", [null, null, null]],
    // "I don't see" beside "why not": two negatives, so neither the no the old reader took nor a yes.
    ["Yes to expo, I don't see why not", [null, null, null]],
  ]);
});

test("clear answers to several rows are each recorded, and doubt about one row leaves the others standing", () => {
  threeRows([
    ["Yes to expo, no to request, and leave purchases for later", ["accepted", "declined", "later"]],
    ["Expo: yes. Request: no. Purchases: later.", ["accepted", "declined", "later"]],
    ["Do expo and request now, skip purchases", ["accepted", "accepted", "declined"]],
    ["No to all three", ["declined", "declined", "declined"]],
    ["Yes to expo. I haven't looked at request yet.", ["accepted", null, null]],
    ["Go with what you recommend, but I haven't decided on purchases", ["accepted", "accepted", null]],
    // "that one" points the doubt at the row named just before it.
    ["Yes to all of them except purchases, I haven't decided on that one", ["accepted", "accepted", null]],
    // Not having read the rows is not a doubt about delegating them.
    ["I haven't got time to read them, go with what you recommend", ["accepted", "accepted", "later"]],
    // "as soon as possible" is urgency, not a condition; request is named without a decision of its own.
    ["Do expo as soon as possible, request whenever you're ready", ["accepted", null, null]],
    // The go-ahead itself is hedged, so no row is recorded at its recommendation.
    ["I guess go with what you recommend", [null, null, null]],
  ]);
});

test("the only row in a block: withheld, hedged and conditional replies record nothing; plain ones still do", () => {
  oneRow(upgradeRow(), [
    ["yes", "accepted"],
    ["Not yet", "later"],
    ["Definitely not", "declined"],
    ["No, I never asked for this", "declined"],
    ["I haven't decided", null],
    ["Not approved", null],
    ["maybe", null],
    ["probably", null],
    ["I think so?", null],
    ["I think so.", null],
    ["yes if it is free", null],
    ["Yes, provided the tests still pass", null],
    ["I'm not saying no", null],
    ["I wouldn't say no", null],
    ["Yes. Actually, I'm not sure.", null],
    ["I don't think so", null],
    ["yes, I don't see why not", null],
    ["sure, why not", "accepted"],
    ["do it, I don't mind", "accepted"],
    ["yes, if you don't mind", "accepted"],
  ]);
});

test("a choice row: an option is recorded only when the owner settles on it", () => {
  oneRow(pinOrMigrate(), [
    ["pin for now", "later", "pin now"],
    ["Let's migrate now", "accepted", "migrate now"],
    ["Not migrate, pin", "later", "pin now"],
    // The doubt is about the other option only.
    ["Pin now. I never said migrate.", "later", "pin now"],
    ["Maybe migrate", null],
    ["Probably pin", null],
    ["pin, I guess", null],
    ["Migrate if it is cheap", null],
    ["I never said pin", null],
    ["I haven't decided between pin and migrate", null],
    // "migrate later" is not "migrate now".
    ["Migrate later", null],
    ["Migrate, but not now", null],
    ["Migrate. Not now though.", null],
  ]);
});

test("a choice row beside a proposal row: a later said about the other row does not put the chosen option off", () => {
  const root = expoProject();
  const fresh = raw(root);
  const choice = pinOrMigrate({ ids: [UPGRADE, MISMATCH] });
  const cases = [
    ["Migrate now. Purchases: later.", ["accepted", "later"]],
    ["Migrate now, and I'm not sure about purchases", ["accepted", null]],
    ["Maybe migrate, and yes to purchases", [null, "accepted"]],
    ["Migrate now. Hmm, maybe not.", [null, null]],
  ];
  for (const [reply, [expo, purchases]] of cases) {
    fs.writeFileSync(path.join(root, RECORD), fresh);
    assert.equal(shown(root, [choice, purchasesRow()]).status, 0);
    const first = answer(root, choice.label, reply);
    assert.equal(first.status, expo ? 0 : 1, `"${reply}": ${first.stdout}${first.stderr}`);
    assert.equal(item(root, UPGRADE).answer, expo, reply);
    const second = answer(root, "Update purchases", reply);
    assert.equal(second.status, purchases ? 0 : 1, `"${reply}": ${second.stdout}${second.stderr}`);
    assert.equal(item(root, PURCHASES).answer, purchases, reply);
  }
});

test("a doubt put as a question still counts, and a plain follow-up question changes nothing", () => {
  threeRows([
    ["Yes to expo. Or maybe not?", [null, null, null]],
    ["Yes to expo. Maybe request too?", ["accepted", null, null]],
    ["Yes to expo. How long will it take?", ["accepted", null, null]],
    ["Yes to expo. Is request the old one?", ["accepted", null, null]],
  ]);
  oneRow(upgradeRow(), [
    ["Yes. Or maybe not?", null],
    ["Go ahead. Probably fine, right?", null],
    ["Yes. How long will it take?", "accepted"],
  ]);
  oneRow(pinOrMigrate(), [
    ["Pin. Or maybe migrate?", null],
    ["Pin now. I'm not sure about expo though.", null],
    ["Pin. Is that the cheaper one?", "later", "pin now"],
  ]);
});

test("a refusal says what it could not read, and the reply itself is not stored", () => {
  const root = expoProject();
  assert.equal(shown(root, [upgradeRow(), requestRow(), purchasesRow()]).status, 0);
  const reply = "Yes to Expo, but I'm not sure about request";
  const refused = answer(root, "Replace request", reply);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /unsure/);
  assert.match(refused.stderr, /not sure about request/);
  assert.match(refused.stderr, /Replace request/);
  assert.match(refused.stderr, /stays pending/);
  assert.equal(item(root, REQUEST).answer, null);
  assert.ok(!raw(root).includes("not sure about request"), "the unread words were stored");

  const expo = answer(root, "Upgrade Expo", reply);
  assert.equal(expo.status, 0, expo.stderr);
  for (const id of [UPGRADE, MISMATCH]) assert.equal(item(root, id).answer, "accepted");
  assert.equal(item(root, UPGRADE).ownerReply.basis, "row named with a decision");

  const kinds = [
    ["I haven't approved Expo", /no decision has been made/],
    ["Yes to expo if it is free", /condition/],
    ["I can't approve expo", /negat/],
    ["Don't skip expo", /double negative/],
  ];
  for (const [words, pattern] of kinds) {
    const done = answer(root, "Update purchases", words);
    assert.equal(done.status, 1, words);
    const about = answer(root, "Upgrade Expo", words, ["--expect", "accepted"]);
    assert.equal(about.status, 1, words);
    assert.match(about.stderr, pattern, words);
  }
  // A refused reply leaves the earlier, clear answer in place.
  assert.equal(item(root, UPGRADE).answer, "accepted");
});
