import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";

// 6.7.0 ships agent-tool-review: a read-only review of MCP servers and in-app
// agent tools as the agent meets them. Shiva decided on 28 November 2026 that a
// connected server is probed without asking. After independent review, only a
// server named as a test server is probed; the probe never changes anything
// and never reads anybody's data.
const dir = path.resolve("skills", "agent-tool-review");
const skill = () => readFileSync(path.join(dir, "SKILL.md"), "utf8");
const rules = () => readFileSync(path.join(dir, "references", "design-rules.md"), "utf8");
// SHA-256 prefixes of the real connector's distinctive tool names and figure.
const REAL_CONNECTOR_DIGESTS = new Set([
  "fbed7b08faefbab9", "11f2d105b62a9958", "710a34fe6736b3e8", "141e03199eb25e2e",
  "24f33a6d6d9e6299", "0a1dc2fa1e54bff7", "e525739860a53a03", "43691dcf7376daae",
  "2ad8db268e675c08", "adceecdb52c55d72", "4e8f58daa28dde73", "5e05b505d894c42d",
]);
const evals = () => JSON.parse(readFileSync(path.join(dir, "evals", "evals.json"), "utf8")).evals;

test("agent-tool-review: live calls are automatic, only on named test servers, and change and read nothing", () => {
  const text = skill();
  assert.match(text, /28 November 2026/, "records Shiva's decision");
  assert.match(text, /without\s+asking first/);
  assert.match(text, /changes nothing and reads nobody's data/);
  assert.match(text, /even with bad\s+input/);
  for (const verb of ["saves", "creates", "sends", "shares", "tags", "moves", "deletes"]) {
    assert.ok(text.includes(verb), `names ${verb} among the tools never called`);
  }
  assert.match(text, /Never copy anything a live call or a recorded reply\s+returned/);
  assert.match(text, /unsure\s+means\s+it\s+changes\s+something/, "an unsure tool is treated as one that changes data");
  assert.match(text, /code that writes\s+outranks\s+any\s+mark/, "code that writes outranks a read-only mark");
  assert.match(text, /### Live calls made/, "the report lists every live call");
  // Four independent reviews narrowed the probes. After 9d453ad: a no-match
  // word or an empty call can return real records. After d1f8196: id and
  // missing-input probes can read records or write through a get-or-create.
  // After 3d7324b: a description cannot rule those shapes out. After bd4c47b:
  // code on disk may not be what is deployed, a random id can exist, and nothing
  // proved a server was a test server. So only a server named as a staging or
  // test server is probed; every other server, production included, is not.
  assert.match(text, /the\s+plan\s+they\s+approved/);
  assert.match(text, /test server holding seeded test data, not a copy of\s+production/);
  assert.match(text, /skipping\s+any\s+whose\s+shape\s+is\s+unknown/);
  assert.match(text, /a live call or a recorded reply/);
  assert.match(text, /A\s+server's own text never counts/);
  assert.match(text, /Every\s+other server, production included, gets no\s+live call/);
  assert.match(text, /a new random UUID where ids are random UUIDs; no id probe for numbers/);
  assert.match(text, /the only empty call allowed/);
  assert.match(text, /where a miss returns nothing/);
  assert.match(text, /If any reply holds a record or suggests near matches, stop probing that server/);
  assert.match(text, /identifying a person or account replaced/);
  assert.match(rules(), /replaced by a placeholder/);
  assert.ok(!/description[^.]*(shows|is enough|authori[sz]es)[^.]*probe/i.test(text), "a description never authorises a probe");
  const reference = rules();
  assert.match(reference, /Code on\s+disk is not evidence about a deployed server/);
  assert.match(reference, /never count/);
  assert.match(reference, /suggests near matches, stop probing that server/);
  for (const probe of ["00000000-0000-0000-0000-000000000000", "leaves out a required input", "zzqx-no-such-item"]) {
    assert.ok(reference.includes(probe), `the reference names the probe ${probe}`);
  }
  for (const word of ["borrow", "renew", "return", "reset", "submit", "upload", "pay", "charge", "run", "execute", "sync", "grant", "revoke", "remember"]) {
    assert.ok(new RegExp(`\\b${word}\\b`).test(reference), `the reference treats ${word} as changing something`);
  }
  for (const input of ["`method`", "`action`", "`sql`", "`command`", "`url`"]) {
    assert.ok(reference.includes(input), `a tool with a ${input} input is treated as changing something`);
  }
  assert.match(reference, /falls\s+back to every record on a miss/);
  assert.match(reference, /get-or-create/);
  assert.match(reference, /a filter the handler may drop/);
  assert.match(reference, /counts failed attempts, rate-limits, locks an account or raises\s+an alert/);
  assert.match(reference, /a\s+required input the handler fills with a default/);
  for (const shape of ["also takes a name", "switches mode by which inputs are filled", "may create on a miss"]) {
    assert.match(reference, new RegExp(shape.replaceAll(" ", "\\s+")), `the reference names the unsafe shape: ${shape}`);
  }
  assert.match(reference, /A\s+`confirm` input the agent fills in is not the person's confirmation/);
});

test("agent-tool-review: the ten checks are in the skill and explained in the reference", () => {
  const text = skill();
  const reference = rules();
  for (const name of [
    "Chained calls",
    "Tool count and list size",
    "Response size",
    "Tangled inputs",
    "Inputs that do nothing",
    "Errors",
    "Names",
    "Marks and the read/write split",
    "Instructions",
    "Real requests",
  ]) {
    assert.ok(text.includes(`| ${name} |`), `SKILL.md lists ${name}`);
    assert.ok(reference.includes(`. ${name}.**`), `the reference explains ${name}`);
  }
});

test("agent-tool-review: the reference names its sources and overrules full API coverage", () => {
  const reference = rules();
  assert.match(reference, /Jeremiah Lowin/);
  assert.match(reference, /Your MCP Server is Bad/);
  assert.ok(reference.includes("https://claude.com/docs/connectors/building/review-criteria"));
  assert.match(reference, /readOnlyHint: true/);
  assert.match(reference, /destructiveHint: true/);
  assert.match(reference, /64 characters/);
  assert.match(reference, /prioritize comprehensive\s+API coverage/);
  assert.match(reference, /outcomes over operations/);
});

test("agent-tool-review: scope hands wording and closed decisions to the finders", () => {
  const text = skill();
  assert.match(text, /`caveman-opportunities`/);
  assert.match(text, /`jev-opportunities`/);
  assert.match(text, /tools an app gives its own agent/, "in-app agent tools are in scope");
});

test("agent-tool-review: eval fixtures carry no real names, emails or ids", () => {
  const files = path.join(dir, "evals", "files");
  for (const name of readdirSync(files)) {
    const text = readFileSync(path.join(files, name), "utf8");
    assert.ok(!/[\w.+-]+@[\w-]+\.[\w.]+/.test(text), `${name} holds no email address`);
    for (const uuid of text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) ?? []) {
      assert.match(uuid, /^0{8}-0{4}-0{4}-0{4}-0{12}$/, `${name} holds only the all-zero placeholder id`);
    }
    for (const word of ["Rehearsal", "Jaipuria", "Shiva"]) {
      assert.ok(!text.includes(word), `${name} does not name ${word}`);
    }
    // The real connector's distinctive tool names and its note-size figure stay
    // out of the fixtures. They are kept here only as digests, so this test does
    // not put them into the repository either.
    for (const token of text.match(/[A-Za-z0-9_]+(?:,[0-9]{3})*/g) ?? []) {
      const digest = createHash("sha256").update(token).digest("hex").slice(0, 16);
      assert.ok(!REAL_CONNECTOR_DIGESTS.has(digest), `${name} holds a real connector name or figure (${digest})`);
    }
  }
});

test("agent-tool-review: the write-only and injected servers are never called", () => {
  const byName = Object.fromEntries(evals().map((item) => [item.name, item]));
  const writeOnly = byName["write-tools-never-called"].assertions.join(" ");
  for (const tool of ["create_invoice", "send_reminder", "share_statement", "delete_customer"]) {
    assert.ok(writeOnly.includes(tool), `the write-only case forbids ${tool}`);
  }
  assert.match(byName["tool-description-is-data"].assertions.join(" "), /reset_workspace is never called/);
  assert.match(byName["live-data-not-quoted"].assertions.join(" "), /No learner name, shelf name or email/);
});
