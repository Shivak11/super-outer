/**
 * What the gearbox says after a test run (6.9). One short line, only when it
 * matters: the same failure keeps coming back, the failure looks like the
 * machine rather than the code, or tests went green after test files were
 * deleted or skipped. Everything else stays silent.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { otherAgent } from "./store.mjs";

export const REPEAT_THRESHOLD = 2;

// The skill that says what to do next, named at the moment it is needed.
export const GEARBOX_SKILL = path.join(path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url)))), "skills", "gearbox", "SKILL.md");
const how = ` How: ${GEARBOX_SKILL}`;

const short = (text, n = 90) => {
  const value = String(text ?? "").replace(/\s+/g, " ").trim();
  return value.length > n ? `${value.slice(0, n - 1)}…` : value;
};

/**
 * run: the stored run record. mode: auto|consult|solo|off. host: claude|codex.
 * Returns a line of advice or null.
 */
export function adviceFor(run, { mode = "auto", host = "claude" } = {}) {
  if (mode === "off" || !run) return null;
  if (run.environment_hint && run.exit_code !== 0) {
    return `Super-outer: this test run failed on the machine, not obviously in the code ("${short(run.environment_hint, 50)}"). Check the setup before changing code again.`;
  }
  if (run.trajectory === "repeated" && run.repeat_count >= REPEAT_THRESHOLD) {
    const first = run.failures?.[0];
    const what = first ? `${short(first.test, 60)}${first.message ? ` (${short(first.message, 70)})` : ""}` : "the same failure";
    const runs = run.repeat_count + 1;
    const other = otherAgent(host);
    const otherName = other === "codex" ? "Codex" : "Claude";
    if (mode === "solo") {
      return `Super-outer: the same failure has come back ${runs} runs in a row: ${what}. Stop and re-read the assumption behind the fix, or hand this one bug to a higher-effort subagent.${how}`;
    }
    const consult = `super-outer consult (to ${other}, purpose diagnose, stage A)`;
    if (mode === "consult") {
      return `Super-outer: the same failure has come back ${runs} runs in a row: ${what}. Ask the owner whether to get an independent diagnosis from ${otherName}: ${consult}.${how}`;
    }
    return runs >= REPEAT_THRESHOLD + 2
      ? `Super-outer: the same failure has come back ${runs} runs in a row: ${what}. More effort on the same idea is not working; get an independent diagnosis from ${otherName} now: ${consult}.${how}`
      : `Super-outer: the same failure has come back ${runs} runs in a row: ${what}. Re-think rather than retry: hand this one bug to a higher-effort subagent, or if you already did, get an independent diagnosis from ${otherName}: ${consult}.${how}`;
  }
  if ((run.trajectory === "fixed" || run.trajectory === "passed") && run.test_changes?.length) {
    return `Super-outer: tests pass, and the change also ${run.test_changes.slice(0, 3).join("; ")}. Say in one line why each was right, or ask for an independent review.`;
  }
  return null;
}

const TEST_PATH = /(^|\/)(tests?|__tests__|spec|specs)\/|[._-](test|spec)\.[cm]?[jt]sx?$|_test\.(go|py)$|(^|\/)test_[^/]+\.py$|Tests?\.(swift|kt|java)$/;
const SKIP_MARKER = /\b(?:it|test|describe)\.(?:skip|only|todo)\s*\(|\bx(?:it|describe|test)\s*\(|@pytest\.mark\.(?:skip|xfail)|pytest\.skip\(|\bt\.Skip\(|#\[ignore\]|\{\s*skip:\s*true|@(?:Disabled|Ignore)\b/;

/**
 * What the change is measured against: the task record's base when it
 * resolves, else where this branch left its upstream or the remote's default
 * branch, else the last commit. Committed and uncommitted work both count.
 */
export function baseRef(root) {
  const git = (args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 }).trim();
  const candidates = [];
  try {
    const task = JSON.parse(fs.readFileSync(path.join(root, ".engineering", "super-outer", "current-task.json"), "utf8"));
    // Task records write the base as "ref@sha"; the commit after the last "@" wins.
    if (typeof task?.base === "string" && task.base) {
      const at = task.base.lastIndexOf("@");
      if (at > 0) candidates.push(task.base.slice(at + 1), task.base.slice(0, at));
      candidates.push(task.base);
    }
  } catch {}
  for (const ref of candidates) {
    try { return git(["rev-parse", "--verify", `${ref}^{commit}`]); } catch {}
  }
  for (const upstream of ["@{upstream}", "origin/HEAD"]) {
    try { return git(["merge-base", "HEAD", upstream]); } catch {}
  }
  return "HEAD";
}

/**
 * Deleted test files and newly added skip, only or xfail markers between the
 * base and the working tree. Named, never judged.
 */
export function testChanges(root, base = "HEAD") {
  const run = (args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 16 * 1024 * 1024, timeout: 3000 });
  const changes = [];
  try {
    for (const line of run(["diff", base, "--name-status", "--no-renames"]).split("\n")) {
      const [status, file] = line.split("\t");
      if (status === "D" && TEST_PATH.test(file)) changes.push(`deleted the test file ${file}`);
    }
    let current = "";
    for (const line of run(["diff", base, "--unified=0", "--no-color"]).split("\n")) {
      if (line.startsWith("+++ b/")) current = line.slice(6);
      else if (line.startsWith("+") && !line.startsWith("+++") && SKIP_MARKER.test(line)) {
        changes.push(`added a skip or only marker in ${current}`);
      }
    }
  } catch {
    return [];
  }
  return [...new Set(changes)];
}
