/**
 * Shared by the tests/v68-routing-*.test.mjs files.
 *
 * The expected routes were frozen in docs/plans before any routing code
 * changed, so the tests read that file instead of repeating its rows.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isolatedEnv } from "./isolated-env.mjs";
import { tempDir } from "./temp-dir.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const hook = path.resolve(here, "../../hooks/super-outer-hook.mjs");

export const INTEGRATIONS = "compatibility-integrations";
export const ADOPTION = "dependency-adoption";
export const SYMPTOM = "runtime-symptom";

export const frozen = JSON.parse(
  fs.readFileSync(path.resolve(here, "../../tests/fixtures/routing/route-diff-expected-6.8.json"), "utf8"),
);

/** The two signals this change is about, in the order the router sorts them. */
export const twoSignals = (route) => route.signals.filter((signal) => signal === ADOPTION || signal === SYMPTOM);

/**
 * The opening of each dependency line, read from the hook's own source. The
 * wording belongs to another change, so nothing here repeats it: a rewrite of
 * either line is picked up the next time the tests run.
 */
const hookSource = fs.readFileSync(hook, "utf8");
const lineOpening = (name) => {
  const match = hookSource.match(new RegExp(`const ${name} = \`([^\`$]{30,})`));
  assert.ok(match, `the hook no longer declares ${name} as a template beginning with plain text`);
  return match[1];
};
const OPENINGS = { INVESTIGATION_LINE: lineOpening("INVESTIGATION_LINE"), ADOPTION_LINE: lineOpening("ADOPTION_LINE") };
assert.ok(!OPENINGS.ADOPTION_LINE.includes(OPENINGS.INVESTIGATION_LINE) && !OPENINGS.INVESTIGATION_LINE.includes(OPENINGS.ADOPTION_LINE));

/** A throwaway project and state folder; `submit` sends one typed prompt through the real hook. */
export function hookFixture(t) {
  const root = tempDir("outer-v68-routing-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, "project");
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, "package.json"), '{"name":"fixture","private":true}');
  let sessions = 0;
  function submit(prompt, session = `session-${sessions += 1}`) {
    const result = spawnSync(process.execPath, [hook, "UserPromptSubmit"], {
      cwd: project, encoding: "utf8", input: JSON.stringify({ cwd: project, session_id: session, prompt }),
      env: isolatedEnv({ SUPER_OUTER_CLIENT: "claude", SUPER_OUTER_STATE_DIR: path.join(root, "state", session) }),
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout || "{}").hookSpecificOutput?.additionalContext ?? "";
  }
  return { submit };
}

/** Which of the two dependency lines a hook reply carries, in the order the hook sends them. */
export const dependencyLines = (reply) =>
  ["INVESTIGATION_LINE", "ADOPTION_LINE"].filter((name) => reply.includes(OPENINGS[name]));
