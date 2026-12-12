// The look after release: a released change is due one look, until it is recorded or too old.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AFTER_RELEASE_PATH, dueLooks, LOOK_EXPIRY_DAYS, sessionStartLine } from "../src/session-start.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

// 6.5: learning from mistakes, a finish line for all work, the experiment
// track, standing answers and the look after release
// (docs/plans/super-outer-v6.5-frontier-engineering.md).

const temp = (prefix) => tempDir(prefix);
const write = (root, file, text) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};

// ---------------------------------------------------------------- after release

const NOW = new Date("2026-11-12T09:00:00Z");
const released = (entries) => {
  const root = temp("so-after-");
  fs.mkdirSync(path.join(root, ".git"));
  write(root, AFTER_RELEASE_PATH, JSON.stringify({ entries }));
  return root;
};

test("a released change whose first date has passed is due one look", () => {
  const root = released([{ id: "refunds", what: "SECRET-TITLE refunds page", due: ["2026-11-11", "2026-11-17"], looks: [] }]);
  assert.equal(dueLooks(root, NOW), 1);
  const line = sessionStartLine(root, { now: NOW });
  assert.match(line, /one released change is due a look at the live product/);
  assert.match(line, /completion-contract\.md/);
  assert.doesNotMatch(line, /SECRET-TITLE/, "the line never quotes the record");
});

test("a recorded look clears the line until the second date passes", () => {
  const entry = { id: "refunds", due: ["2026-11-11", "2026-11-17"], looks: [{ at: "2026-11-11", finding: "no errors" }] };
  assert.equal(sessionStartLine(released([entry]), { now: NOW }), null);
  assert.equal(dueLooks(released([entry]), new Date("2026-11-18T09:00:00Z")), 1);
});

test("a record that is not a regular file is never opened, and an old missed look stops being named", () => {
  const root = temp("so-after-");
  fs.mkdirSync(path.join(root, ".engineering/super-outer"), { recursive: true });
  execFileSync("mkfifo", [path.join(root, AFTER_RELEASE_PATH)]);
  const probe = spawnSync(process.execPath, ["--input-type=module", "-e",
    `import { dueLooks } from ${JSON.stringify(path.resolve("src/session-start.mjs"))}; console.log(dueLooks(${JSON.stringify(root)}, new Date()));`,
  ], { encoding: "utf8", timeout: 5000 });
  assert.equal(probe.status, 0, "reading a pipe would hang until the timeout");
  assert.equal(probe.stdout.trim(), "0");
  const old = released([{ id: "a", due: ["2024-01-05"], looks: [] }]);
  assert.equal(dueLooks(old, new Date(Date.parse("2024-01-05") + (LOOK_EXPIRY_DAYS - 1) * 86400000)), 1);
  assert.equal(dueLooks(old, NOW), 0);
});

test("an old metrics snapshot does not hide a look that is due", () => {
  const root = released([{ id: "a", due: ["2026-11-11"], looks: [] }]);
  write(root, ".engineering/super-outer/ledger.json", JSON.stringify({ entries: [{ id: "queue", prompt: "Move sends to a queue", status: "DEFERRED", revisitWhen: [], measuredWhen: [{ metric: "daily_users", comparison: ">=", threshold: 100, ladder: "100" }] }] }));
  write(root, ".engineering/super-outer/metrics.json", JSON.stringify({ measured_at: "2026-09-01", metrics: { daily_users: 3 } }));
  assert.match(sessionStartLine(root, { now: NOW }), /due a look at the live product/);
  write(root, ".engineering/super-outer/metrics.json", JSON.stringify({ measured_at: "2026-11-10", metrics: { daily_users: 140 } }));
  assert.match(sessionStartLine(root, { now: NOW }), /measured trigger fired/);
});

test("a look due comes before the tool check, and a broken record gives no line", () => {
  const root = released([{ id: "a", due: ["2026-11-01"] }, { id: "b", due: ["2026-11-02"] }]);
  write(root, "package.json", JSON.stringify({ dependencies: { expo: "~54.0.12" } }));
  assert.match(sessionStartLine(root, { now: NOW }), /2 released changes are due a look/);
  const broken = temp("so-after-");
  write(broken, AFTER_RELEASE_PATH, "{ not json");
  assert.equal(dueLooks(broken, NOW), 0);
  assert.equal(dueLooks(released("nope"), NOW), 0);
  assert.equal(dueLooks(released([{ due: "2026-11-01" }, null, { due: ["not a date"] }]), NOW), 0);
});
