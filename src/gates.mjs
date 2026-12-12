/**
 * Gates that read their rules from the main branch, and start in observe mode.
 *
 * A change must not be able to edit its own checks (plan §2, V): the list of
 * boundary tests, REVIEW.md and each gate's mode are read from the main
 * branch, never from the branch under review. A new gate starts in observe
 * mode: it says what it would have stopped and keeps a private note of it,
 * and it stops nothing until the project turns it to enforce on main, in
 * `.engineering/super-outer/gates.json`:
 *
 *   { "gates": { "boundary-tests": "enforce" } }
 *
 * Observations go to `<super-outer data>/gates/observations.jsonl` on this
 * machine (ids and counts only), so the owner can see after a few weeks
 * whether a gate would have caught real problems or only got in the way.
 *
 * Node ESM, no dependencies. Git and the clock are injectable.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";

import { appendJsonl, pluginDataDir } from "../harness-kit/lib/util.mjs";

export const GATES_FILE = ".engineering/super-outer/gates.json";
export const MODES = Object.freeze(["observe", "enforce"]);
/** Every gate Super-outer knows, with what it stops when enforced. All start in observe mode. */
export const GATES = Object.freeze({
  "boundary-tests": "a builder edited or removed a boundary test listed on main",
  "verify-before-done": "work called done with no check passing on its exact content",
});

export const defaultGit = (root, args) => execFileSync("git", ["-C", root, ...args], {
  encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024, timeout: 30_000,
});

const tryGit = (git, root, args) => {
  try { return git(root, args); } catch { return null; }
};

/**
 * The branch that holds the project's rules: the `--base` the caller gave,
 * else the remote's default branch, else `main`, else `master`. Null when the
 * repository has none of them (a new repository before its first merge).
 */
export function mainRef(root, { base, git = defaultGit } = {}) {
  const exists = (ref) => tryGit(git, root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]) !== null;
  if (base) return exists(base) ? base : null;
  const remoteHead = tryGit(git, root, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  if (remoteHead) {
    const ref = remoteHead.trim().replace(/^refs\/remotes\//, "");
    if (exists(ref)) return ref;
  }
  for (const ref of ["origin/main", "main", "origin/master", "master"]) if (exists(ref)) return ref;
  return null;
}

/** A file's text as it is on `ref`, or null when the file is not there. Never reads the working tree. */
export function readFromRef(root, ref, file, { git = defaultGit } = {}) {
  if (!ref) return null;
  return tryGit(git, root, ["show", `${ref}:${file.split(path.sep).join("/")}`]);
}

/** A gate's mode as main sets it; observe when main says nothing, or says something unknown. */
export function gateMode(root, gate, { ref, git = defaultGit } = {}) {
  const text = readFromRef(root, ref, GATES_FILE, { git });
  if (!text) return "observe";
  try {
    const mode = JSON.parse(text)?.gates?.[gate];
    return MODES.includes(mode) ? mode : "observe";
  } catch {
    return "observe";
  }
}

const projectKey = (root) => createHash("sha256").update(path.resolve(root)).digest("hex").slice(0, 16);

/** Where observe-mode notes go on this machine. */
export const observationsFile = (env = process.env) => path.join(pluginDataDir("super-outer", env), "gates", "observations.jsonl");

/**
 * Apply one gate: in observe mode it never blocks, and when it would have, it
 * says so and keeps a note; in enforce mode it blocks. `reasons` are short
 * lines for the reply; only their count is kept in the note. `subject` names
 * what tripped the gate (the edited paths, the content id); the note keeps
 * only its hash, so one event noted by several commands counts once.
 */
export function applyGate({ root, gate, wouldBlock, reasons = [], subject, ref, git = defaultGit, env = process.env, now = () => new Date(), record = true }) {
  if (!GATES[gate]) throw new Error(`Unknown gate: ${gate}`);
  const mode = gateMode(root, gate, { ref, git });
  const blocks = mode === "enforce" && Boolean(wouldBlock);
  const result = { gate, mode, would_block: Boolean(wouldBlock), blocks, reasons };
  if (wouldBlock && record) {
    try {
      const file = observationsFile(env);
      const event = createHash("sha256").update(`${gate}\u0000${subject ?? reasons.join("\n")}`).digest("hex").slice(0, 16);
      appendJsonl(file, { at: now().toISOString(), gate, mode, project_key: projectKey(root), event, would_block: true, blocked: blocks, reasons: reasons.length });
      result.noted_in = file;
    } catch (error) {
      result.note_failed = String(error?.message ?? error).slice(0, 160);
    }
  }
  if (wouldBlock) {
    result.says = blocks
      ? `This gate is enforced on main, so the work stops here: ${GATES[gate]}.`
      : `Observe mode: this gate would have stopped the work (${GATES[gate]}), but it only notes it until main turns it to enforce in ${GATES_FILE}.`;
  }
  return result;
}

/**
 * Files this branch changes against `ref`: committed since the merge base,
 * plus uncommitted and untracked files. Repository-relative POSIX paths, and
 * for a rename both the old and the new path.
 */
export function changedFiles(root, ref, { git = defaultGit } = {}) {
  const files = new Set();
  if (ref) {
    const diff = tryGit(git, root, ["diff", "--name-status", "-M", `${ref}...HEAD`]);
    for (const line of (diff ?? "").split("\n")) {
      const parts = line.split("\t").slice(1).filter(Boolean);
      for (const part of parts) files.add(part);
    }
  }
  const status = tryGit(git, root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  const entries = (status ?? "").split("\0");
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry.length < 4) continue;
    files.add(entry.slice(3));
    // A rename or copy is followed by its source path.
    if (entry[0] === "R" || entry[0] === "C") { files.add(entries[i + 1]); i += 1; }
  }
  return [...files].filter(Boolean).sort();
}
