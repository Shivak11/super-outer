// Repair round, review finding 11: a partial rescan forgot an owner decision.
// Decline an item, run a check that omits it (a lookup failed, or the check
// was run with a different --need), run a check that returns the identical
// finding: its answer came back empty.
//
// The record now keeps what the owner was shown and said about an item the
// latest check did not return, by id and fingerprint, under `dormant`. The
// same finding coming back gets its answer and evidence back; a changed one
// does not. The list is bounded in number and in age.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { sessionStartLine } from "../src/session-start.mjs";
import { readToolCheck } from "../src/stack-facts.mjs";
import { DORMANT_DAYS, DORMANT_MAX, answerRow, fingerprintOf, markShown, mergeRecord, writeRecord } from "../src/tool-check.mjs";
import { MISMATCH, RECORD, REQUEST, UPGRADE, answer, expoProject, item, read, registry, requestRow, scan, shown, tmp, upgradeRow } from "./helpers/tool-check-records.mjs";

const DAY = 24 * 3600 * 1000;
const save = (root, record) => fs.writeFileSync(path.join(root, RECORD), `${JSON.stringify(record, null, 2)}\n`);

test("decline, a check that omits the item, a check that returns it: the answer and its evidence come back", () => {
  const root = expoProject();
  assert.equal(shown(root, [upgradeRow(), requestRow()]).status, 0);
  assert.equal(answer(root, "Replace request", "no to request").status, 0);
  const declined = item(root, REQUEST);
  assert.equal(declined.answer, "declined");

  // The registry lookup for request fails, so this check has no finding about it.
  const partial = scan(root, registry({ omit: ["request"] }));
  assert.equal(item(root, REQUEST), undefined);
  const kept = read(root).dormant;
  assert.equal(kept.length, 1);
  assert.equal(kept[0].id, REQUEST);
  assert.equal(kept[0].fingerprint, declined.fingerprint);
  assert.equal(kept[0].answer, "declined");
  assert.ok(Number.isFinite(Date.parse(kept[0].since)));
  assert.match(partial, /deprecated:request/, "the summary does not say an earlier answer is being kept");
  // While it is away, nothing can be recorded for it.
  assert.equal(answer(root, "Replace request", "yes to request").status, 1);
  // A second partial check does not lose it either.
  scan(root, registry({ omit: ["request"] }));
  assert.equal(read(root).dormant.length, 1);

  // The lookup works again and the finding is the one the owner answered.
  const summary = scan(root, registry());
  const back = item(root, REQUEST);
  assert.equal(back.fingerprint, declined.fingerprint);
  assert.equal(back.answer, "declined", "the decision was forgotten");
  assert.equal(back.answeredAt, declined.answeredAt);
  assert.deepEqual(back.ownerReply, declined.ownerReply);
  assert.deepEqual(back.shownRow, declined.shownRow);
  assert.equal(back.shown, true);
  assert.equal(back.evidence, "caller-supplied");
  assert.match(summary.split("\n").find((text) => text.includes(`[${REQUEST}]`)), /\[owner answered: declined\]/);
  assert.equal(read(root).dormant, undefined, "the returned item is still listed as dormant");
});

test("an item that comes back changed does not get its old answer", () => {
  const root = expoProject();
  assert.equal(shown(root, [upgradeRow()]).status, 0);
  assert.equal(answer(root, "Upgrade Expo", "no").status, 0);
  assert.equal(item(root, UPGRADE).answer, "declined");
  assert.equal(item(root, MISMATCH).answer, "declined");

  // The lookup for expo fails: neither the upgrade nor the mismatch is found.
  scan(root, registry({ omit: ["expo"] }));
  assert.equal(item(root, UPGRADE), undefined);
  assert.equal(item(root, MISMATCH), undefined);
  assert.deepEqual(read(root).dormant.map((entry) => entry.id).sort(), [MISMATCH, UPGRADE].sort());

  // Expo is found again, and Expo 59 is out: the upgrade now reads "54 to 59".
  const summary = scan(root, registry({ expoLatest: "59.0.1" }));
  const upgrade = item(root, UPGRADE);
  assert.equal(upgrade.title, "Upgrade expo 54 to 59");
  assert.equal(upgrade.answer, null, "an answer to 54 to 58 was given to 54 to 59");
  assert.equal(upgrade.ownerReply, undefined);
  assert.equal(upgrade.shownRow, undefined);
  assert.equal(upgrade.shown, true);
  assert.ok(Number.isFinite(Date.parse(upgrade.reopenedAt)));
  assert.match(summary.split("\n").find((text) => text.includes(`[${UPGRADE}]`)), /changed since the owner was shown it/);
  // The mismatch is the same finding as before, so its answer is back.
  assert.equal(item(root, MISMATCH).answer, "declined");
  assert.equal(read(root).dormant, undefined);
});

test("an item that was shown and not yet answered comes back shown, and its row can still be answered", () => {
  const root = expoProject();
  assert.equal(shown(root, [requestRow()]).status, 0);
  scan(root, registry({ omit: ["request"] }));
  assert.equal(sessionStartLine(root, { now: new Date() }), null);
  scan(root, registry());
  assert.equal(item(root, REQUEST).shown, true);
  assert.equal(item(root, REQUEST).shownRow.label, "Replace request");
  assert.match(sessionStartLine(root, { now: new Date() }), /showed the owner one item still unanswered/);
  const done = answer(root, "Replace request", "yes");
  assert.equal(done.status, 0, done.stderr);
  assert.equal(item(root, REQUEST).answer, "accepted");
});

test("a later that lapsed while the item was away is not restored as an answer", () => {
  const root = expoProject();
  assert.equal(shown(root, [requestRow()]).status, 0);
  assert.equal(answer(root, "Replace request", "later").status, 0);
  scan(root, registry({ omit: ["request"] }));
  const record = read(root);
  record.dormant[0].answeredAt = new Date(Date.now() - 15 * DAY).toISOString();
  save(root, record);
  scan(root, registry());
  assert.equal(item(root, REQUEST).answer, null);
  assert.equal(item(root, REQUEST).shown, true, "the item is no longer marked as shown to the owner");
});

test("dormant decisions are bounded in age: one older than the limit is dropped and does not come back", () => {
  const root = expoProject();
  assert.equal(shown(root, [requestRow()]).status, 0);
  assert.equal(answer(root, "Replace request", "no").status, 0);
  scan(root, registry({ omit: ["request"] }));
  const record = read(root);
  assert.equal(record.dormant.length, 1);
  record.dormant[0].since = new Date(Date.now() - (DORMANT_DAYS + 1) * DAY).toISOString();
  save(root, record);
  scan(root, registry({ omit: ["request"] }));
  assert.equal(read(root).dormant, undefined, "a dormant decision older than the limit was kept");
  scan(root, registry());
  assert.equal(item(root, REQUEST).answer, null);
});

test("dormant decisions are bounded in number, newest kept, and malformed entries are dropped", () => {
  const now = new Date("2026-11-29T12:00:00Z");
  const findings = Array.from({ length: DORMANT_MAX + 40 }, (_, at) => ({ id: `behind:pkg-${at}`, kind: "behind", title: `pkg-${at} is behind`, detail: "Installed 1.0.0, latest 2.0.0 (1 major version behind)." }));
  const answered = mergeRecord(null, { findings, skills: [], mcp: [] }, now);
  answered.findings = answered.findings.map((finding, at) => ({ ...finding, shown: true, answer: "declined", answeredAt: new Date(now.getTime() - at * 60000).toISOString() }));
  // Entries left by an edited file: no id, no fingerprint, a date in the future.
  answered.dormant = [{ fingerprint: "0".repeat(16), since: now.toISOString(), answer: "declined" }, { id: "behind:x", since: now.toISOString() }, { id: "behind:y", fingerprint: "1".repeat(16), since: new Date(now.getTime() + 30 * DAY).toISOString(), answer: "declined" }, "text"];
  const empty = mergeRecord(answered, { findings: [], skills: [], mcp: [] }, now);
  assert.equal(empty.dormant.length, DORMANT_MAX);
  assert.ok(empty.dormant.every((entry) => /^behind:pkg-\d+$/.test(entry.id)), "a malformed entry was kept");
  // Everything went dormant at the same moment, so the entries kept are the first ones in the record.
  assert.ok(empty.dormant.some((entry) => entry.id === "behind:pkg-0"));
  // Entries that went dormant earlier give way to newer ones.
  const older = { ...empty, dormant: empty.dormant.map((entry) => ({ ...entry, since: new Date(now.getTime() - 10 * DAY).toISOString() })) };
  const fresh = { id: "behind:new", kind: "behind", title: "new is behind", detail: "Installed 1.0.0, latest 3.0.0 (2 major versions behind).", shown: true, answer: "declined", answeredAt: now.toISOString() };
  const next = mergeRecord({ ...older, findings: [fresh] }, { findings: [], skills: [], mcp: [] }, now);
  assert.equal(next.dormant.length, DORMANT_MAX);
  assert.equal(next.dormant[0].id, "behind:new");
  assert.equal(next.dormant[0].fingerprint, fingerprintOf(fresh));
});

test("a check run with a different --need omits a skill candidate; its answer returns with the candidate", () => {
  const root = tmp("so-v68b-skill-");
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ dependencies: { expo: "~54.0.12" } }));
  const now = new Date("2026-11-29T12:00:00Z");
  const skill = { id: "skill:acme/skills/pdf-forms", owner: "acme", repo: "skills", skillId: "pdf-forms", exists: "yes", audit: "pass", flags: [], file: "skills/pdf-forms/SKILL.md" };
  const server = { id: "mcp:com.acme/forms", name: "com.acme/forms", version: "1.4.0", ownership: "official", url: "https://mcp.acme.com/mcp", transport: "streamable-http" };
  const withNeed = { checked_at: now.toISOString(), findings: [], skills: [skill], mcp: [{ owner: "acme", items: [server] }] };
  writeRecord(root, mergeRecord(null, withNeed, now));
  markShown(root, { rows: [{ label: "PDF forms skill", ids: [skill.id], kind: "proposal", recommended: "accepted" }, { label: "Acme connection", ids: [server.id], kind: "proposal", recommended: "later" }] }, now);
  answerRow(root, { row: "PDF forms skill", reply: "no to the pdf forms skill" }, now);
  answerRow(root, { row: "Acme connection", reply: "yes to the acme connection" }, now);

  // The next check is run for another need: neither candidate is searched for.
  const otherNeed = mergeRecord(readToolCheck(root), { checked_at: now.toISOString(), findings: [], skills: [], mcp: [{ owner: "acme", items: [] }] }, new Date(now.getTime() + DAY));
  assert.deepEqual(otherNeed.dormant.map((entry) => entry.id).sort(), [server.id, skill.id].sort());
  writeRecord(root, otherNeed);

  const back = mergeRecord(readToolCheck(root), withNeed, new Date(now.getTime() + 2 * DAY));
  assert.equal(back.skills[0].answer, "declined");
  assert.equal(back.skills[0].ownerReply.excerpt, "no to the pdf forms skill");
  assert.equal(back.skills[0].shownRow.label, "PDF forms skill");
  assert.equal(back.mcp[0].items[0].answer, "accepted");
  assert.equal(back.dormant, undefined);

  // A candidate that changed while away (its audit now fails) does not get the old answer.
  const changed = mergeRecord(readToolCheck(root), { ...withNeed, skills: [{ ...skill, audit: "hold: scanner failed" }] }, new Date(now.getTime() + 2 * DAY));
  assert.equal(changed.skills[0].answer, null);
  assert.equal(changed.skills[0].shown, true);
  assert.ok(changed.skills[0].reopenedAt);
});
