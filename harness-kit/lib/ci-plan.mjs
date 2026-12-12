/**
 * Lean CI: test impact from the diff, and the three lanes (DESIGN.md §3.15
 * and §10, builder 5).
 *
 * The required lane runs the linters and only the tests for the changed
 * area, plus boundary tests and `ci.always`; anything the map cannot place
 * runs every test. The release lane runs the full suite; the nightly lane
 * runs `lanes.nightly.command`. Each lane writes its elapsed time against
 * its budget to the GitHub step summary and warns (observe) or fails
 * (enforce) when it goes over.
 *
 * Node >= 20, ESM, no dependencies. git and the test commands run through
 * the injectable `run` (spawnSync's signature). Selected tests run as an
 * argument array with no shell; `commands.full`, `commands.lint` and the
 * nightly command are trusted repo config and run with `sh -c` (§2 rule 2).
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { EXIT, KitError, globToRegExp, matchesAny, splitCommand } from "./util.mjs";

export const LANES = Object.freeze(["required", "release", "nightly"]);
const ZERO_SHA = /^0+$/;
const SKIP_DIRS = new Set([".git", "node_modules"]);
const byteOrder = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The paths changed between base and head (DESIGN.md §10.2 steps 1–2).
 * base: the given sha, unless it is missing, all zeros or not in history;
 * then `git merge-base origin/<defaultBranch> <head>`; when that fails too,
 * paths is null, which means "cannot tell, run everything".
 * A rename counts both paths; a deletion counts its path.
 * Returns { paths: string[] | null, base_used, reason }.
 */
export function changedPaths({ root, base, head, defaultBranch = "main", run = spawnSync }) {
  const git = (args) => {
    const result = run("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    return { status: result?.error ? null : result?.status, stdout: String(result?.stdout ?? "") };
  };
  const commit = (rev) => {
    if (typeof rev !== "string" || rev === "" || rev.startsWith("-")) return null;
    const result = git(["rev-parse", "--verify", "--quiet", `${rev}^{commit}`]);
    return result.status === 0 ? result.stdout.trim() || null : null;
  };

  const headSha = commit(head || "HEAD");
  if (!headSha) return { paths: null, base_used: null, reason: `head-unknown:${head || "HEAD"}` };

  let baseSha = null;
  let reason;
  if (!base) reason = "base-missing";
  else if (ZERO_SHA.test(base)) reason = "base-zero";
  else {
    baseSha = commit(base);
    reason = baseSha ? "base" : "base-not-in-history";
  }
  if (!baseSha) {
    const mergeBase = /^[A-Za-z0-9._/-]+$/.test(defaultBranch ?? "") ? git(["merge-base", `origin/${defaultBranch}`, headSha]) : { status: 1, stdout: "" };
    if (mergeBase.status !== 0 || !mergeBase.stdout.trim()) {
      return { paths: null, base_used: null, reason: `${reason}; merge-base with origin/${defaultBranch} failed` };
    }
    baseSha = mergeBase.stdout.trim();
    reason = `${reason}; merge-base with origin/${defaultBranch}`;
  }

  const diff = git(["diff", "--name-status", "-M", "-z", `${baseSha}...${headSha}`]);
  if (diff.status !== 0) return { paths: null, base_used: baseSha, reason: `${reason}; git diff failed` };
  const tokens = diff.stdout.split("\0");
  const paths = new Set();
  for (let i = 0; i < tokens.length;) {
    const status = tokens[i++];
    if (!status) continue;
    if (status[0] === "R" || status[0] === "C") {
      const from = tokens[i++];
      const to = tokens[i++];
      if (status[0] === "R" && from) paths.add(from);
      if (to) paths.add(to);
    } else {
      const one = tokens[i++];
      if (one) paths.add(one);
    }
  }
  return { paths: [...paths].sort(byteOrder), base_used: baseSha, reason };
}

/** The leading glob segments with no wildcard: where a walk for this glob can start. */
const staticPrefix = (glob) => {
  const parts = glob.split("/");
  const fixed = [];
  for (const part of parts.slice(0, -1)) {
    if (/[*?{}]/.test(part)) break;
    fixed.push(part);
  }
  return fixed.join("/");
};

/** Repo files (POSIX, repo-relative) under `start`, skipping .git and node_modules. */
const filesUnder = (root, start) => {
  const out = [];
  const base = path.resolve(root, start);
  if (base !== root && !base.startsWith(`${root}${path.sep}`)) return out;
  const visit = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile() || entry.isSymbolicLink()) out.push(path.relative(root, full).split(path.sep).join("/"));
    }
  };
  visit(base);
  return out;
};

/** Every existing repo file matching `globs`, sorted. */
export function expandGlobs({ root, globs }) {
  const found = new Set();
  const absoluteRoot = path.resolve(root);
  for (const glob of globs ?? []) {
    if (!/[*?{}]/.test(glob)) {
      const full = path.resolve(absoluteRoot, glob);
      let stat = null;
      try { stat = fs.statSync(full); } catch {}
      if (stat?.isFile() && full.startsWith(`${absoluteRoot}${path.sep}`)) found.add(path.relative(absoluteRoot, full).split(path.sep).join("/"));
      continue;
    }
    const pattern = globToRegExp(glob);
    for (const file of filesUnder(absoluteRoot, staticPrefix(glob))) if (pattern.test(file)) found.add(file);
  }
  return [...found].sort(byteOrder);
}

/**
 * Which tests the required lane runs for these changed paths (DESIGN.md
 * §10.2 steps 3–5). For each path: ci.ignore skips it; ci.shared_core runs
 * all; otherwise every group whose paths or tests match is selected, and a
 * path no group claims runs all. Every group in ci.always and every group
 * marked `boundary: true` is added, so boundary tests run on every push
 * (DESIGN.md §10.1). Each selected group's test globs are expanded to
 * existing files; a selected group matching no file runs all, with a warning.
 *
 * paths null (the diff could not be read) runs all.
 * Returns { all, reason, reasons, groups, files, warnings }: with all, groups
 * names every group and files is empty (commands.full runs instead).
 */
export function selectTests({ paths, ci, root }) {
  const groupNames = Object.keys(ci?.test_groups ?? {});
  const everything = (reasons, warnings = []) => ({ all: true, reason: reasons[0], reasons, groups: [...groupNames], files: [], warnings });
  if (paths === null || paths === undefined) return everything(["no-diff"]);

  const reasons = [];
  const warnings = [];
  const selected = new Set();
  for (const changed of [...paths].sort(byteOrder)) {
    if (matchesAny(changed, ci.ignore ?? [])) continue;
    if (matchesAny(changed, ci.shared_core ?? [])) { reasons.push(`shared-core:${changed}`); continue; }
    const owners = groupNames.filter((name) => {
      const group = ci.test_groups[name];
      return matchesAny(changed, group.paths ?? []) || matchesAny(changed, group.tests ?? []);
    });
    if (!owners.length) { reasons.push(`unmapped:${changed}`); continue; }
    for (const name of owners) selected.add(name);
  }
  for (const name of ci.always ?? []) {
    if (groupNames.includes(name)) selected.add(name);
    else { reasons.push(`unknown-group:${name}`); warnings.push(`ci.always names ${name}, which is not a test group, so every test runs.`); }
  }
  for (const name of groupNames) if (ci.test_groups[name].boundary === true) selected.add(name);
  if (reasons.length) return everything(reasons, warnings);

  const groups = groupNames.filter((name) => selected.has(name));
  const files = new Set();
  for (const name of groups) {
    const matched = expandGlobs({ root, globs: ci.test_groups[name].tests });
    if (!matched.length) {
      reasons.push(`empty-group:${name}`);
      warnings.push(`Test group ${name} was selected but its tests (${ci.test_groups[name].tests.join(", ")}) match no file, so every test runs.`);
    }
    for (const file of matched) files.add(file);
  }
  if (reasons.length) return everything(reasons, warnings);
  return { all: false, reason: groups.length ? "selected" : "nothing-selected", reasons: [], groups, files: [...files].sort(byteOrder), warnings };
}

/** The changed paths and the selection for the required lane, without running anything. */
export function planRequired({ config, root = config?._repoRoot, base, head, run = spawnSync }) {
  const changed = changedPaths({ root, base, head, defaultBranch: config.github.branch, run });
  const selection = selectTests({ paths: changed.paths, ci: config.ci, root });
  return { changed, selection };
}

/**
 * The argument array for the selected tests: `commands.selected` split like
 * a shell would (no expansion), with the token "{files}" replaced by the
 * files. A {files} inside a longer token is refused.
 */
export function selectedArgv(command, files) {
  const tokens = splitCommand(command);
  if (!tokens.includes("{files}")) {
    throw new KitError("selected-command-invalid", `ci.commands.selected must hold {files} as a word of its own: ${command}`);
  }
  const out = [];
  for (const token of tokens) {
    if (token === "{files}") out.push(...files);
    else if (token.includes("{files}")) throw new KitError("selected-command-invalid", `ci.commands.selected must hold {files} as a word of its own: ${command}`);
    else out.push(token);
  }
  return out;
}

/** "3m12s" for 192000 ms. */
export function formatElapsed(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`;
}

const LANE_LABEL = { required: "Required lane", release: "Release lane", nightly: "Nightly lane" };
const short = (sha) => (sha ? String(sha).slice(0, 7) : "none");

/**
 * Runs one lane and returns its exit code (DESIGN.md §3.15):
 *   required  commands.lint (sh -c), then the selected tests (argument array)
 *             or, when the diff says all, commands.full (sh -c)
 *   release   commands.full (sh -c)
 *   nightly   lanes.nightly.command (sh -c); no command configured runs nothing
 * Then writes "<Lane>: 3m12s of 5m" to $GITHUB_STEP_SUMMARY when set. Over
 * budget: a ::warning in observe mode, exit 1 in enforce mode.
 */
export async function runLane({
  lane, config, root = config?._repoRoot, base, head, env = process.env, run = spawnSync,
  now = Date.now, stdout = process.stdout,
}) {
  if (!LANES.includes(lane)) throw new KitError("bad-lane", `Unknown lane ${JSON.stringify(lane)}; use ${LANES.join(", ")}.`, { exit: EXIT.usage });
  const say = (line) => stdout.write(`${line}\n`);
  const started = now();
  const shell = (command, label) => {
    say(`${label}: ${command}`);
    const result = run("sh", ["-c", command], { cwd: root, env, stdio: "inherit" });
    if (result?.error) { say(`${label} could not start: ${result.error.message}`); return false; }
    return result?.status === 0;
  };
  let passed = true;

  if (lane === "required") {
    const { changed, selection } = planRequired({ config, root, base, head, run });
    say(changed.paths === null
      ? `Changed paths: cannot tell (${changed.reason}).`
      : `Changed paths since ${short(changed.base_used)}: ${changed.paths.length} (${changed.reason}).`);
    for (const warning of selection.warnings) say(`::warning title=Test impact::${warning}`);
    if (config.ci.commands.lint) passed = shell(config.ci.commands.lint, "Lint") && passed;
    if (selection.all) {
      say(`Tests: all (${selection.reasons.slice(0, 5).join(", ")}${selection.reasons.length > 5 ? ", ..." : ""}).`);
      passed = shell(config.ci.commands.full, "Full suite") && passed;
    } else if (!selection.files.length) {
      say("Tests: none selected (only ignored paths changed, and no group is in ci.always or marked boundary).");
    } else {
      say(`Tests: ${selection.groups.join(", ")} (${selection.files.length} files).`);
      const argv = selectedArgv(config.ci.commands.selected, selection.files);
      const result = run(argv[0], argv.slice(1), { cwd: root, env, stdio: "inherit" });
      if (result?.error) { say(`Tests could not start: ${result.error.message}`); passed = false; }
      else if (result?.status !== 0) passed = false;
    }
  } else if (lane === "release") {
    passed = shell(config.ci.commands.full, "Full suite");
  } else {
    const command = config.ci.lanes.nightly.command;
    if (command) passed = shell(command, "Nightly");
    else say("Nightly lane: no lanes.nightly.command in the kit config, so nothing ran.");
  }

  const elapsed = now() - started;
  const budget = lane === "nightly" ? null : config.ci.lanes[lane].budget_minutes;
  const line = budget ? `${LANE_LABEL[lane]}: ${formatElapsed(elapsed)} of ${budget}m` : `${LANE_LABEL[lane]}: ${formatElapsed(elapsed)}`;
  say(line);
  if (env.GITHUB_STEP_SUMMARY) {
    try { fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`); } catch (error) { say(`::warning::The step summary could not be written: ${error.message}`); }
  }
  let overBudget = false;
  if (budget && elapsed > budget * 60_000) {
    overBudget = true;
    if (config.ci.budget_mode === "enforce") say(`::error title=CI budget::${LANE_LABEL[lane]} took ${formatElapsed(elapsed)}, over its ${budget}m budget.`);
    else say(`::warning title=CI budget::${LANE_LABEL[lane]} took ${formatElapsed(elapsed)}, over its ${budget}m budget (observe mode, so this does not fail).`);
  }
  if (!passed) return EXIT.failed;
  if (overBudget && config.ci.budget_mode === "enforce") return EXIT.failed;
  return EXIT.ok;
}
