/**
 * How a piece of work was verified, stamped from what actually ran (plan §11
 * item 7, V: "each commit is stamped with how it was verified").
 *
 *   super-outer stamp [dir] [--trailer]
 *
 * Checks run through `super-outer test -- <command>` are recorded with the
 * identity of the exact content they ran on (`content_id`: every file git
 * would see, tracked or not, ignored files left out). The stamp counts only
 * runs on the content as it is now, so a run before the last edit does not
 * vouch for it, while committing the same content keeps the run valid.
 *
 *   Verified: verify skill `npm run verify` (5 clean runs in a row)
 *   Verified: `npm test` passed (1 run); the verify skill was not run
 *   Verified: none (no check ran on this exact content)
 *
 * `--trailer` prints the same as a commit trailer (`Verified-by: ...`). The
 * `verify-before-done` gate (src/gates.mjs) starts in observe mode: an
 * unverified stamp is noted, and stops the work only when main enforces it.
 * The stamp also applies the `boundary-tests` gate to the work as it is now,
 * because a builder's edit to a boundary test happens after the approach
 * check: the line names any boundary test listed on main that changed.
 *
 * Computing the content id writes nothing into the repository: blob ids come
 * from the index or from `git hash-object` without `-w`.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { contentId } from "./content-id.mjs";
import { applyGate, defaultGit, mainRef, readFromRef } from "./gates.mjs";
import { CLEAN_RUNS, verifySkillCommands } from "./repo-files.mjs";
import { readJson, runsDir } from "./gearbox/store.mjs";
import { boundaryGate } from "./test-obligations.mjs";

export const VERIFY_SKILL = ".claude/skills/verify/SKILL.md";
export { contentId, verifySkillCommands };

const normalise = (command) => String(command ?? "").replace(/\s+/g, " ").trim();

/** Every recorded run of this project, oldest first. */
export function recordedRuns(root, env = process.env) {
  const dir = runsDir(root, env);
  let names = [];
  try { names = fs.readdirSync(dir).filter((name) => name.endsWith(".json")); } catch { return []; }
  return names.map((name) => readJson(path.join(dir, name), null))
    .filter((run) => run && typeof run.command === "string" && typeof run.at === "string")
    .sort((a, b) => a.at.localeCompare(b.at));
}

/**
 * The stamp, from runs and the content id. A command counts by its latest run
 * on this content; its clean streak is the passing, complete runs in a row
 * that end with that latest run.
 */
export function stampFromRuns({ runs = [], content = null, verifyCommands = [], hasVerifySkill = false } = {}) {
  if (!content) {
    return { verified: false, line: "Verified: none (this is not a git repository, so no run can be tied to its content)", commands: [] };
  }
  const onThis = runs.filter((run) => run.content_id === content);
  const byCommand = new Map();
  for (const run of onThis) {
    const key = normalise(run.command);
    if (!byCommand.has(key)) byCommand.set(key, []);
    byCommand.get(key).push(run);
  }
  const verifySet = new Set(verifyCommands.map(normalise));
  const commands = [...byCommand.entries()].map(([command, list]) => {
    let streak = 0;
    for (let i = list.length - 1; i >= 0 && list[i].exit_code === 0 && list[i].complete !== false; i -= 1) streak += 1;
    const last = list.at(-1);
    return {
      command,
      runs: list.length,
      passed: last.exit_code === 0 && last.complete !== false,
      exit_code: last.exit_code,
      clean_runs_in_a_row: streak,
      verify_skill: verifySet.has(command),
      flake_proofed: streak >= CLEAN_RUNS,
      last_at: last.at,
    };
  });
  const failed = commands.filter((item) => !item.passed);
  const passed = commands.filter((item) => item.passed);
  if (!commands.length) return { verified: false, line: "Verified: none (no check ran on this exact content)", commands };
  if (failed.length) {
    return { verified: false, line: `Verified: none (${failed.map((item) => `\`${item.command}\` ${item.exit_code === 0 ? "did not finish" : "failed"}`).join("; ")} on this exact content)`, commands };
  }
  const parts = passed.map((item) => item.verify_skill
    ? `verify skill \`${item.command}\` (${item.clean_runs_in_a_row} clean run${item.clean_runs_in_a_row === 1 ? "" : "s"} in a row${item.flake_proofed ? ", flake-proofed" : ""})`
    : `\`${item.command}\` passed (${item.runs} run${item.runs === 1 ? "" : "s"})`);
  const verifyRan = passed.some((item) => item.verify_skill);
  const tail = hasVerifySkill && !verifyRan ? "; the verify skill was not run" : !hasVerifySkill ? "; this project has no verify skill yet" : "";
  return { verified: true, line: `Verified: ${parts.join("; ")}${tail}`, commands };
}

/** The stamp for the project at `dir`, and its two gates: verify-before-done and boundary-tests. */
export function stampWork(dir, { env = process.env, git = defaultGit, now } = {}) {
  let root = path.resolve(dir);
  try {
    root = execFileSync("git", ["-C", root, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 }).trim() || root;
  } catch { /* not a repository */ }
  const content = contentId(root);
  const ref = content ? mainRef(root, { git }) : null;
  const onMain = readFromRef(root, ref, VERIFY_SKILL, { git });
  const local = fs.existsSync(path.join(root, VERIFY_SKILL)) ? fs.readFileSync(path.join(root, VERIFY_SKILL), "utf8") : null;
  const skillText = onMain ?? local;
  const stamp = stampFromRuns({ runs: recordedRuns(root, env), content, verifyCommands: verifySkillCommands(skillText), hasVerifySkill: skillText !== null });
  const gates = [];
  let boundary = null;
  if (content) {
    gates.push(applyGate({ root, gate: "verify-before-done", wouldBlock: !stamp.verified, reasons: stamp.verified ? [] : [stamp.line], subject: content, ref, git, env, ...(now ? { now } : {}) }));
    const checked = boundaryGate(root, { ref, git, env, now });
    boundary = checked.boundary;
    gates.push(checked.gate);
  }
  const changed = boundary?.edited ?? [];
  const line = changed.length
    ? `${stamp.line}; a boundary test listed on ${boundary.main} changed on this branch (${changed.map((item) => `${item.path} ${item.change}`).join(", ")})`
    : stamp.line;
  return {
    root,
    content_id: content,
    verify_skill: skillText === null ? null : onMain !== null ? `${ref}:${VERIFY_SKILL}` : VERIFY_SKILL,
    ...stamp,
    line,
    ...(boundary ? { boundary: { main: boundary.main, tests: boundary.tests.length, edited: boundary.edited, ...(boundary.problem ? { problem: boundary.problem } : {}) } } : {}),
    trailer: `Verified-by: ${line.replace(/^Verified: /, "")}`,
    gates,
  };
}
