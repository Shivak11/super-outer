/**
 * Temporary homes and tree snapshots for the kit's tests (DESIGN.md §14.1).
 *
 * Every test that touches a home uses makeTempHome(): a fresh folder under
 * the system temp folder, and an environment built from scratch that points
 * HOME and the kit's data and config folders into it, sets HARNESS_KIT_TEST=1
 * (so util.resolveHome refuses the real home) and SUPER_OUTER_JEV=off, and
 * carries no host profile variable from the real environment. Nothing here
 * reads or writes the real home.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const created = new Set();

/** A new empty folder under the system temp folder, links resolved (macOS /var -> /private/var). */
export function makeTempDir(prefix = "harness-kit-test-") {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  created.add(dir);
  return dir;
}

/**
 * A throwaway home:
 *   { home, claudeProfile, codexHome, agentsSkills, dataHome, configHome, env, cleanup() }
 * `env` holds PATH, TMPDIR, HOME, HARNESS_KIT_TEST=1, HARNESS_KIT_DATA_HOME,
 * HARNESS_KIT_CONFIG_HOME, SUPER_OUTER_JEV=off and LC_ALL=C, plus `extraEnv`.
 * With `hostVars: true` it also sets CLAUDE_CONFIG_DIR and CODEX_HOME to the
 * temp profiles. `profiles: true` (default) creates .claude and .codex.
 */
export function makeTempHome({ prefix = "harness-kit-home-", profiles = true, hostVars = false, extraEnv = {} } = {}) {
  const home = makeTempDir(prefix);
  const claudeProfile = path.join(home, ".claude");
  const codexHome = path.join(home, ".codex");
  const agentsSkills = path.join(home, ".agents", "skills");
  const dataHome = path.join(home, ".local", "share");
  const configHome = path.join(home, ".config");
  if (profiles) {
    fs.mkdirSync(claudeProfile, { recursive: true });
    fs.mkdirSync(codexHome, { recursive: true });
  }
  const env = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    TMPDIR: os.tmpdir(),
    HOME: home,
    HARNESS_KIT_TEST: "1",
    HARNESS_KIT_DATA_HOME: dataHome,
    HARNESS_KIT_CONFIG_HOME: configHome,
    SUPER_OUTER_JEV: "off",
    LC_ALL: "C",
    ...(hostVars ? { CLAUDE_CONFIG_DIR: claudeProfile, CODEX_HOME: codexHome } : {}),
    ...extraEnv,
  };
  return {
    home,
    claudeProfile,
    codexHome,
    agentsSkills,
    dataHome,
    configHome,
    env,
    cleanup: () => removeDir(home),
  };
}

function removeDir(dir) {
  created.delete(dir);
  fs.rmSync(dir, { recursive: true, force: true });
}

/** Removes every folder makeTempDir/makeTempHome made in this process. Use in after(). */
export function cleanup() {
  for (const dir of [...created]) removeDir(dir);
}

const toPosix = (relative) => relative.split(path.sep).join("/");

/**
 * Every entry under `dir`, keyed by POSIX relative path, keys sorted:
 *   dir     { type: "dir", mode }
 *   file    { type: "file", mode, size, sha256 }
 *   symlink { type: "symlink", target }      (links are recorded, never followed)
 * A missing `dir` gives {}. Compare two snapshots with assert.deepEqual, or
 * diffTrees() for a readable list.
 */
export function snapshotTree(dir) {
  const out = {};
  const walk = (current) => {
    let names;
    try { names = fs.readdirSync(current); } catch (error) {
      if (error.code === "ENOENT" && current === dir) return;
      throw error;
    }
    for (const name of names.sort()) {
      const full = path.join(current, name);
      const key = toPosix(path.relative(dir, full));
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) out[key] = { type: "symlink", target: fs.readlinkSync(full) };
      else if (stat.isDirectory()) { out[key] = { type: "dir", mode: stat.mode & 0o7777 }; walk(full); }
      else if (stat.isFile()) {
        out[key] = { type: "file", mode: stat.mode & 0o7777, size: stat.size, sha256: crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex") };
      } else out[key] = { type: "other" };
    }
  };
  walk(dir);
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** Readable differences between two snapshots: ["added x", "removed y", "changed z"]. */
export function diffTrees(before, after) {
  const changes = [];
  for (const key of Object.keys(before)) {
    if (!(key in after)) changes.push(`removed ${key}`);
    else if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) changes.push(`changed ${key}`);
  }
  for (const key of Object.keys(after)) if (!(key in before)) changes.push(`added ${key}`);
  return changes;
}
