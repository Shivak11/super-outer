// The Jira delivery-date planner that manage-jira-work ships is Python, so its
// behaviour tests are Python too (tests/python/test_jira_delivery_dates.py).
// This file runs them under `npm test`, so they gate every push. The tests use
// an invented site and invented field IDs; the real ones stay in the owner's
// private profile, which the tests never read.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tempDir } from "./helpers/temp-dir.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const python = existsSync("/usr/bin/python3") ? "/usr/bin/python3" : "python3";

test("the delivery-date planner plans, holds and refuses as its Python tests expect", () => {
  const result = spawnSync(python, ["-m", "unittest", "discover", "-s", "tests/python", "-p", "test_jira_*.py"], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
  });
  assert.equal(result.error, undefined, `python could not start: ${result.error?.message}`);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /\nOK\b/);
});

test("the examples in the delivery-dates reference run through the planner as written", () => {
  const reference = readFileSync(path.join(root, "skills/manage-jira-work/references/delivery-dates.md"), "utf8");
  const [profile, packet, receipt] = [...reference.matchAll(/```json\n([\s\S]*?)```/g)].map((match) => JSON.parse(match[1]));
  const folder = tempDir("jira-profile-");
  try {
    const profilePath = path.join(folder, "profile.json");
    writeFileSync(profilePath, JSON.stringify(profile));
    const script = path.join(root, "skills/manage-jira-work/scripts/delivery_dates.py");
    const run = (args, input) => spawnSync(python, [script, "--profile", profilePath, ...args], { input: JSON.stringify(input), encoding: "utf8", env: { ...process.env, HOME: folder } });
    const planned = run([], packet);
    assert.equal(planned.status, 0, planned.stderr);
    const plan = JSON.parse(planned.stdout);
    assert.deepEqual(Object.keys(plan.fields).sort(), [profile.fields.first_staging, profile.fields.sent_back].sort());
    assert.deepEqual(plan.held, {});
    const checked = run(["--verify-readback"], receipt);
    assert.equal(checked.status, 0, checked.stderr);
    assert.equal(JSON.parse(checked.stdout).match, "minute");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
