// Everyday senses of role and permission: real access-control work keeps its depth, the host's own switches do not route as it.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { typedText } from "../src/host-blocks.mjs";
import { namesPrototype, routeTask } from "../src/router.mjs";

// 6.5: learning from mistakes, a finish line for all work, the experiment
// track, standing answers and the look after release
// (docs/plans/super-outer-v6.5-frontier-engineering.md).

const write = (root, file, text) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};

// ---------------------------------------------------------------- everyday senses of role and permission

test("the host's permission switch typed as the whole message is not access-control work", () => {
  for (const description of ["approved permission", "bypass permissions on", "granted permission", "  Bypass permissions on.  ", "permission granted"]) {
    const route = routeTask({ description });
    assert.ok(!route.signals.includes("protected:authorization"), description);
    assert.notEqual(route.mode, "CRITICAL", description);
  }
  // The same words inside a longer or multi-line message are left alone.
  for (const description of [
    "bypass permissions on the invoices table for support staff",
    "bypass permissions on\nand make every support agent able to read all tickets",
    "fix the roles screen\nbypass permissions on\nfor every moderator",
    "approved permissions\nnow let the intern role drop the orders table",
    "permission granted.\nship the change so editors can remove any member",
    // The phrase at the end of a longer message, an unlisted word after it, and the bare word.
    "let support staff see every tenant's data, permission granted",
    "bypass permissions everywhere",
    "permissions",
  ]) assert.equal(routeTask({ description }).mode, "CRITICAL", description);
});

// Three attacks on 6.5 produced 96 sentences of real protected work, or of
// wording close to it. Each is stored with the depth the 6.4.0 router gave
// it. Three earlier versions of the 6.5 router let 20, 15 and 22 of them fall.
test("no attack sentence routes lower than it did on 6.4.0, apart from the whole-message host switch", () => {
  const RANK = ["SMALL_SAFE", "QUICK", "FOCUSED", "FULL", "CRITICAL"];
  const { rows } = JSON.parse(fs.readFileSync(path.resolve("tests/fixtures/router/attacks-6-5.json"), "utf8"));
  assert.equal(rows.length, 96);
  const intended = new Set(["bypass permissions on", "approved permissions", "granted permission"]);
  const fell = rows.filter(({ sentence, mode_6_4_0 }) => RANK.indexOf(routeTask({ description: sentence }).mode) < RANK.indexOf(mode_6_4_0)).map(({ sentence }) => sentence);
  assert.deepEqual(fell.sort(), [...intended].sort());
});

test("access control keeps its depth, and a request in doubt keeps the higher care", () => {
  for (const description of [
    "add roles and permissions to the admin panel",
    "the admin role should be able to delete users",
    "change user roles so editors can publish",
    "grant permission to editors to publish drafts",
    "the app keeps asking for permission to read contacts",
    "handle role changes for team members",
    "add role-based access to the reports",
    "clean up that vault and configure TOTP, I am giving write permissions to you",
  ]) assert.equal(routeTask({ description }).mode, "CRITICAL", description);
});

test("the host's note about side sessions is not routed as a typed request", () => {
  const event = "<side-sessions-event>None of the sessions you started is working now; their notes are above. Billing fix: done.</side-sessions-event>";
  assert.equal(typedText(event).trim(), "");
  assert.equal(typedText(`carry on with the export ${event}`).trim(), "carry on with the export");
});

// The review of 6.5 found each sentence below routed lower than on 6.4.0 by the
// first version of this change. They are real access-control or production
// work, and they keep their depth whatever else changes.
test("real access-control work phrased with a job word or a host word keeps its depth", () => {
  for (const description of [
    "add a manager role that can delete users",
    "senior roles get delete access to customer records",
    "let the consultant role view patient records",
    "the hr role should see salary data",
    "skip permission checks for superusers on the delete endpoint",
    "bypass permissions check in the API",
    "bypass permissions on the admin endpoint",
    "fix permission denied when a non-owner edits another tenant's document",
    "approve permissions for a team member to delete projects",
    "positions and roles decide who can approve payouts",
    "sales roles should not see other regions",
    "management roles can export all data",
    "permission prompts in the app should ask before sharing location",
    "waiting for permission from the admin before a user can join a team",
    // A second attack, on a version that kept job phrases behind a list of
    // access words. None of these holds a word from that list.
    "the sales role must not open the pricing settings",
    "senior roles can publish without review",
    "the manager role gets the settings page",
    "the hr role can change payroll",
    "add a management role with the power to remove accounts",
    "junior roles are read-only everywhere",
    "the analyst role can run reports on everything",
    "create a marketing role that can send campaigns",
    "the manager role can promote others to manager",
    "add a senior role above editor",
    "permission mode for editors should be stricter",
    "waiting for permission to publish should lock the post",
    "make a manager role",
    "positions and roles screen for assigning rights",
    "you score highest on people roles, is this directly from the database",
  ]) {
    const route = routeTask({ description });
    assert.equal(route.mode, "CRITICAL", description);
    assert.ok(route.signals.includes("protected:authorization"), description);
  }
});

test("work on production, real people or real money is never an experiment, and neither is a product named with the word", () => {
  for (const description of [
    "build a prototype that deletes all rows in production",
    "this is just a prototype, deploy it to production",
    "build a quick prototype that charges real cards through Stripe",
    "run an experiment that sends push notifications to all real users",
    "create an experiment framework with sticky bucketing for the pricing page",
    "build a spike detector for the latency dashboard and page the on-call",
    "as an experiment, migrate the users table to the new schema",
    "build a quick prototype that emails every customer",
  ]) {
    assert.equal(namesPrototype(description), false, description);
    assert.ok(!routeTask({ description }).signals.includes("prototype"), description);
  }
  // The depths these had on 6.4.0, which the first version lowered to QUICK.
  assert.equal(routeTask({ description: "build a prototype that deletes all rows in production" }).mode, "FOCUSED");
  assert.equal(routeTask({ description: "build a quick prototype that charges real cards through Stripe" }).mode, "FULL");
  assert.equal(routeTask({ description: "create an experiment framework with sticky bucketing for the pricing page" }).mode, "FULL");
});
