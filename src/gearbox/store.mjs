/**
 * Private storage for the gearbox (6.9). Everything lives under the
 * Super-outer data folder, never in the project and never sent anywhere:
 * test runs, the per-repository index of recent runs, consultation budgets,
 * locks and the history file.
 */

import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { resolveConfigDir, resolveDataDir } from "../jev/settings.mjs";

export const MODES = ["auto", "consult", "solo", "off"];

export const sha = (value) => createHash("sha256").update(String(value)).digest("hex");
export const repoKey = (root) => sha(path.resolve(root)).slice(0, 16);
export const newId = () => `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;

export const gearboxDir = (env = process.env) => path.join(resolveDataDir(env), "gearbox");
export const runsDir = (root, env = process.env) => path.join(gearboxDir(env), "runs", repoKey(root));
export const runFile = (root, id, env = process.env) => path.join(runsDir(root, env), `${id}.json`);
export const indexFile = (root, env = process.env) => path.join(gearboxDir(env), "index", `${repoKey(root)}.json`);
export const historyFile = (env = process.env) => path.join(gearboxDir(env), "history.jsonl");

export function writeAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, file);
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const pidAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};

/**
 * A directory lock with a lease. The holder records its process, the time and
 * how long it may hold the lock. Another caller takes the lock over only when
 * the holder's process is gone or the holder's own lease has run out, so a
 * crash never leaves a repository locked and a short request cannot take a
 * long consultation's lock. Release removes the lock only if this caller still
 * holds it. Returns a release function, or null when the lock is held and
 * waitMs passed.
 */
export function acquireLock(name, { env = process.env, waitMs = 2000, leaseMs = 30_000 } = {}) {
  const dir = path.join(gearboxDir(env), "locks", name);
  fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
  const token = randomBytes(8).toString("hex");
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, "owner.json"), JSON.stringify({ pid: process.pid, at: Date.now(), lease_ms: leaseMs, token }));
      return () => {
        const owner = readJson(path.join(dir, "owner.json"), null);
        if (owner?.token === token) fs.rmSync(dir, { recursive: true, force: true });
      };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const owner = readJson(path.join(dir, "owner.json"), null);
      const age = owner?.at ? Date.now() - owner.at : 0;
      // A lock directory with no owner file yet is being created; give it a moment.
      const ownerless = !owner && fs.existsSync(dir) && Date.now() - fs.statSync(dir).mtimeMs > 2000;
      if (ownerless || (owner && (!pidAlive(owner.pid) || age > (Number(owner.lease_ms) || 30_000)))) {
        fs.rmSync(dir, { recursive: true, force: true });
        continue;
      }
      if (Date.now() >= deadline) return null;
      sleep(25);
    }
  }
}

/** Read-modify-write of a JSON file under a lock. */
export function updateJson(file, lockName, fallback, change, env = process.env) {
  const release = acquireLock(lockName, { env });
  if (!release) throw new Error("The gearbox state is busy; try again in a moment.");
  try {
    const next = change(readJson(file, fallback));
    writeAtomic(file, next);
    return next;
  } finally {
    release();
  }
}

export function appendHistory(entry, env = process.env) {
  try {
    const file = historyFile(env);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, { mode: 0o600 });
  } catch {}
}

/** The owner's chosen mode: environment first, then ~/.config/super-outer/gearbox.json, then auto. */
export function gearboxMode(env = process.env) {
  const fromEnv = String(env.SUPER_OUTER_GEARBOX || "").trim().toLowerCase();
  if (MODES.includes(fromEnv)) return fromEnv;
  const config = readJson(path.join(resolveConfigDir(env), "gearbox.json"), {});
  const fromFile = String(config?.mode || "").trim().toLowerCase();
  return MODES.includes(fromFile) ? fromFile : "auto";
}

/** Which host is running this process. */
export function currentHost(env = process.env) {
  const client = String(env.SUPER_OUTER_CLIENT || "").toLowerCase();
  if (client === "codex" || env.CODEX_THREAD_ID) return "codex";
  if (client === "cursor") return "cursor";
  if (client === "claude" || env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT) return "claude";
  return "unknown";
}

export const otherAgent = (host) => (host === "codex" ? "claude" : "codex");
