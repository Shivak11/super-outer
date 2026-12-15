// Jev stops answering and somebody is told (7.1). OpenRouter refused 585 calls
// from 9 to 13 December 2026 and nothing said so.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { FAILING_AFTER, healthFile, noteHealth, outageLine, readHealth } from "../src/jev/health.mjs";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

const dataDir = (t) => {
  const directory = tempDir("so-jev-health-");
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
};
const failing = (directory, times = FAILING_AFTER, reason = "http_403") => {
  for (let index = 0; index < times; index += 1) noteHealth({ dataDir: directory, answer: { ok: false, reason }, now: new Date("2026-12-09T10:45:00Z") });
};

test("failures in a row become one plain sentence, and one answer clears it", (t) => {
  const directory = dataDir(t);
  assert.equal(readHealth({ dataDir: directory }), null);
  failing(directory, FAILING_AFTER - 1);
  assert.equal(outageLine(readHealth({ dataDir: directory })), null, "a slow moment is not an outage");
  failing(directory, 1);
  assert.match(outageLine(readHealth({ dataDir: directory })), /since 9 December 2026: OpenRouter refused the calls/);
  noteHealth({ dataDir: directory, answer: { ok: true } });
  assert.equal(outageLine(readHealth({ dataDir: directory })), null);
});

test("a call that was never sent, a damaged file and a strange reason are safe", (t) => {
  const directory = dataDir(t);
  for (const reason of ["test_network_refused", "endpoint_refused"]) noteHealth({ dataDir: directory, answer: { ok: false, reason } });
  assert.equal(fs.existsSync(healthFile(directory)), false);
  fs.writeFileSync(healthFile(directory), "{half");
  assert.equal(readHealth({ dataDir: directory }), null);
  failing(directory, 1, "Bearer sk-secret value");
  assert.equal(readHealth({ dataDir: directory }).reason, "failed");
});

test("the session is told once, and only while Jev is switched on", (t) => {
  const directory = dataDir(t);
  failing(directory);
  const start = (session, extra = {}) => {
    const env = isolatedEnv({ SUPER_OUTER_DATA_DIR: directory, SUPER_OUTER_STATE_DIR: path.join(directory, "state"), SUPER_OUTER_OPENROUTER_KEY: "test-only", ...extra }, { jev: "on" });
    const run = spawnSync(process.execPath, [path.resolve("hooks/super-outer-hook.mjs"), "SessionStart"], { input: JSON.stringify({ session_id: session, cwd: directory, source: "startup" }), env, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout;
  };
  assert.match(start("one"), /Jev has not answered since 9 December 2026.*Tell the owner/);
  assert.doesNotMatch(start("one"), /Jev has not answered/);
  assert.match(start("two"), /Jev has not answered/);
  assert.doesNotMatch(start("three", { SUPER_OUTER_JEV: "off" }), /Jev has not answered/);
});
