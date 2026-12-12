/**
 * Small shared helpers for every harness-kit module (DESIGN.md §3.1).
 *
 * Owned by the integrator. Builders import these and never change them; a
 * change goes through the integrator, who updates DESIGN.md first.
 *
 * Node >= 20 APIs only, ESM, no dependencies. Nothing here touches the
 * network; filesystem helpers take explicit paths, and every lookup of a home
 * or data folder takes `env` so tests can point it at a temporary folder.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Kit-wide exit codes (DESIGN.md §2 rule 1). Finer detail goes in the JSON `outcome` and `code`. */
export const EXIT = Object.freeze({ ok: 0, failed: 1, usage: 2, pendingReview: 3, noHost: 4 });

/** An expected failure with a stable `code`, the exit code it maps to, and optional `details`. */
export class KitError extends Error {
  constructor(code, message, { exit = EXIT.failed, details } = {}) {
    super(message ?? code);
    this.name = "KitError";
    this.code = code;
    this.exit = exit;
    if (details !== undefined) this.details = details;
  }
}

const homeOf = (env = process.env) => env.HOME || os.homedir();

/** "~" and "~/x" become <HOME> and <HOME>/x; every other value is returned unchanged. */
export function expandHome(p, env = process.env) {
  if (typeof p !== "string") return p;
  if (p === "~") return homeOf(env);
  if (p.startsWith("~/")) return path.join(homeOf(env), p.slice(2));
  return p;
}

const absoluteFrom = (value, env) => {
  if (typeof value !== "string" || value === "") return null;
  const expanded = expandHome(value, env);
  // XDG base directories must be absolute; a relative value is ignored.
  return path.isAbsolute(expanded) ? path.normalize(expanded) : null;
};

/**
 * True when `target` is the signed-in user's home (the passwd entry, which a test's HOME cannot move) or inside it,
 * links resolved where they exist. os.homedir() is only the fallback: it follows $HOME, which a test sets to a temp folder.
 */
function insideRealHome(target) {
  let real = null;
  try { real = os.userInfo().homedir; } catch {}
  real ||= os.homedir();
  const home = realOr(real);
  const resolved = realOr(target);
  return resolved === home || resolved.startsWith(`${home}${path.sep}`);
}

/**
 * With HARNESS_KIT_TEST=1 a data or config folder inside the real home is refused (exit 2), so no test in any repo
 * that carries the kit can write kit state into the signed-in profile (C-2). Returns `dir` otherwise.
 */
function refuseRealHomeInTests(dir, env, what) {
  if (env.HARNESS_KIT_TEST === "1" && insideRealHome(dir)) {
    throw new KitError("real-home-refused", `HARNESS_KIT_TEST=1 refuses the ${what} ${dir}, which is inside the real home; point HOME (or the folder's variable) at a temporary folder.`, { exit: EXIT.usage });
  }
  return dir;
}

/** `$HARNESS_KIT_DATA_HOME`, else `$XDG_DATA_HOME`, else `~/.local/share` (DESIGN.md §1.3). */
export function dataHome(env = process.env) {
  return refuseRealHomeInTests(absoluteFrom(env.HARNESS_KIT_DATA_HOME, env)
    ?? absoluteFrom(env.XDG_DATA_HOME, env)
    ?? path.join(homeOf(env), ".local", "share"), env, "data folder");
}

/** `$HARNESS_KIT_CONFIG_HOME`, else `$XDG_CONFIG_HOME`, else `~/.config` (DESIGN.md §1.3). */
export function configHome(env = process.env) {
  return refuseRealHomeInTests(absoluteFrom(env.HARNESS_KIT_CONFIG_HOME, env)
    ?? absoluteFrom(env.XDG_CONFIG_HOME, env)
    ?? path.join(homeOf(env), ".config"), env, "config folder");
}

/**
 * `env` for the state of `home` (a --home trial, a CI proof): unchanged when `home` is the environment's own home,
 * else with HOME set to `home`, so every "~"-relative kit folder (data, config, stage roots, cache clones, ledgers)
 * is that home's and never the caller's (C-1). Folders set explicitly by variable stay where they were set. Child
 * processes that need the caller's sign-ins (gh, git, ssh) keep the caller's own `env`.
 */
export function envForHome(home, env = process.env) {
  if (typeof home !== "string" || home === "") return env;
  const target = realOr(path.resolve(expandHome(home, env)));
  return target === realOr(path.resolve(homeOf(env))) ? env : { ...env, HOME: target };
}

const PLUGIN_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** `$<PLUGIN>_DATA_DIR` (id upper-cased, "-" -> "_", e.g. SUPER_OUTER_DATA_DIR), else `<data>/<plugin>`. */
export function pluginDataDir(pluginId, env = process.env) {
  if (typeof pluginId !== "string" || !PLUGIN_ID.test(pluginId)) {
    throw new KitError("bad-plugin-id", `Not a plugin id: ${JSON.stringify(pluginId)}`, { exit: EXIT.usage });
  }
  const variable = `${pluginId.toUpperCase().replaceAll("-", "_")}_DATA_DIR`;
  const explicit = absoluteFrom(env[variable], env);
  return explicit ? refuseRealHomeInTests(explicit, env, "data folder") : path.join(dataHome(env), pluginId);
}

/** `<data>/harness-kit`, the cross-plugin state folder. */
export function kitDataDir(env = process.env) {
  return path.join(dataHome(env), "harness-kit");
}

const realOr = (target) => {
  try { return fs.realpathSync(target); } catch { return path.resolve(target); }
};

/**
 * The home folder host profiles live under: `given` (e.g. `--home <dir>`),
 * else `env.HOME`, else the real home; absolute and with links resolved.
 * With HARNESS_KIT_TEST=1 the real home is refused, so a test can never
 * write into the signed-in profile.
 */
export function resolveHome(given, env = process.env) {
  const raw = given ?? env.HOME ?? os.homedir();
  if (typeof raw !== "string" || raw === "") throw new KitError("bad-home", "No home folder was given.", { exit: EXIT.usage });
  const resolved = realOr(path.resolve(expandHome(raw, env)));
  if (env.HARNESS_KIT_TEST === "1") {
    let passwdHome = null;
    try { passwdHome = os.userInfo().homedir; } catch {}
    const real = new Set([os.homedir(), passwdHome].filter(Boolean).map(realOr));
    if (real.has(resolved)) {
      throw new KitError("real-home-refused", `HARNESS_KIT_TEST=1 refuses the real home (${resolved}); use a temporary home.`, { exit: EXIT.usage });
    }
  }
  return resolved;
}

/** Parsed JSON from `file`, or `fallback` on any error (missing, unreadable, invalid). */
export function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}

const ensureParent = (file, dirMode) => fs.mkdirSync(path.dirname(file), { recursive: true, mode: dirMode });

/** Writes `value` as indented JSON with one final newline: temp file, then rename. Returns `file`. */
export function writeJsonAtomic(file, value, { mode = 0o600, dirMode = 0o700 } = {}) {
  ensureParent(file, dirMode);
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode });
    fs.chmodSync(temporary, mode);
    fs.renameSync(temporary, file);
  } catch (error) {
    try { fs.rmSync(temporary, { force: true }); } catch {}
    throw error;
  }
  return file;
}

export const MAX_JSONL_LINE_BYTES = 64 * 1024;

/**
 * Appends `value` as one JSON line with a single write() of at most 64 KiB,
 * so concurrent writers never interleave. Throws KitError("line-too-long").
 */
export function appendJsonl(file, value, { mode = 0o600, dirMode = 0o700 } = {}) {
  const line = Buffer.from(`${JSON.stringify(value)}\n`, "utf8");
  if (line.length > MAX_JSONL_LINE_BYTES) {
    throw new KitError("line-too-long", `A JSONL line of ${line.length} bytes is over the ${MAX_JSONL_LINE_BYTES}-byte limit.`, { details: { bytes: line.length } });
  }
  ensureParent(file, dirMode);
  const fd = fs.openSync(file, "a", mode);
  try {
    const written = fs.writeSync(fd, line, 0, line.length);
    if (written !== line.length) throw new KitError("short-write", `Only ${written} of ${line.length} bytes reached ${file}.`);
  } finally {
    fs.closeSync(fd);
  }
  return value;
}

/** Every parseable line of a JSONL file. `bad_lines` holds 1-based numbers of lines that did not parse; a missing file is empty. */
export function readJsonl(file) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch (error) {
    if (error.code === "ENOENT") return { entries: [], bad_lines: [] };
    throw error;
  }
  const entries = [];
  const bad_lines = [];
  text.split("\n").forEach((line, index) => {
    if (line.trim() === "") return;
    try { entries.push(JSON.parse(line)); } catch { bad_lines.push(index + 1); }
  });
  return { entries, bad_lines };
}

/** Hex sha256 of a Buffer or a string (UTF-8). */
export function sha256Hex(bufferOrString) {
  return crypto.createHash("sha256").update(bufferOrString).digest("hex");
}

/** Git's blob id for these bytes: sha1("blob <length>\0" + bytes). */
export function gitBlobSha1(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  return crypto.createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

/**
 * JSON with every object's keys in sorted order (code-unit order), so equal
 * values always give equal text. Same value rules as JSON.stringify; `space`
 * indents like JSON.stringify's third argument.
 */
export function stableStringify(value, space) {
  const indent = typeof space === "number" ? " ".repeat(Math.min(10, Math.max(0, space))) : typeof space === "string" ? space.slice(0, 10) : "";
  const seen = new Set();
  const write = (current, holder, key, depth) => {
    if (current && typeof current.toJSON === "function") current = current.toJSON(key);
    if (current === null) return "null";
    switch (typeof current) {
      case "string": return JSON.stringify(current);
      case "number": return Number.isFinite(current) ? String(current) : "null";
      case "boolean": return String(current);
      case "bigint": throw new TypeError("Do not know how to serialize a BigInt");
      case "undefined": case "function": case "symbol": return undefined;
      default: break;
    }
    if (seen.has(current)) throw new TypeError("Converting circular structure to JSON");
    seen.add(current);
    const pad = indent ? `\n${indent.repeat(depth + 1)}` : "";
    const close = indent ? `\n${indent.repeat(depth)}` : "";
    let text;
    if (Array.isArray(current)) {
      const items = current.map((item, index) => write(item, current, String(index), depth + 1) ?? "null");
      text = items.length ? `[${pad}${items.join(`,${pad}`)}${close}]` : "[]";
    } else {
      const parts = [];
      for (const name of Object.keys(current).sort()) {
        const item = write(current[name], current, name, depth + 1);
        if (item !== undefined) parts.push(`${JSON.stringify(name)}:${indent ? " " : ""}${item}`);
      }
      text = parts.length ? `{${pad}${parts.join(`,${pad}`)}${close}}` : "{}";
    }
    seen.delete(current);
    return text;
  };
  return write(value, { "": value }, "", 0);
}

/** `${prefix}-${base36 time}-${8 hex}`, e.g. "L-mj2k8x1a-3f9c0b1e". */
export function newId(prefix, { now = Date.now } = {}) {
  return `${prefix}-${Number(now()).toString(36)}-${crypto.randomBytes(4).toString("hex")}`;
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const pidAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; }
};

/**
 * Clears the lock folder only if it is still the stale one: moves it aside
 * (atomic), compares the owner token found there with the one judged stale,
 * and removes it on a match; otherwise puts it back. If the name was taken
 * again in that instant, the moved folder is removed so nothing is left
 * beside the lock.
 */
function takeOverStaleLock(dir, staleToken) {
  // Many waiters can judge the same holder stale. Only one that still finds
  // that holder in the folder moves it; the rest leave the new lock alone.
  if ((readJson(path.join(dir, "owner.json"), null)?.token ?? null) !== staleToken) return;
  const aside = `${dir}.stale-${crypto.randomBytes(6).toString("hex")}`;
  try { fs.renameSync(dir, aside); } catch { return; }
  const moved = readJson(path.join(aside, "owner.json"), null);
  if ((moved?.token ?? null) !== staleToken) {
    try { fs.renameSync(aside, dir); return; } catch { /* the name was taken again; fall through */ }
  }
  fs.rmSync(aside, { recursive: true, force: true });
}

/**
 * A directory lock with a lease (the pattern of Super-outer's gearbox store).
 * `dir` is the lock itself; its owner.json records the holder's process, the
 * time and the lease. Another caller takes the lock over only when the holder
 * is dead or its own lease ran out, so a crash never leaves it locked. Returns
 * release() (which removes the lock only while this caller still holds it), or
 * null when the lock stayed held for `waitMs`. `now` stamps and ages leases;
 * the wait itself always uses the real clock.
 *
 * Takeover moves the folder aside in one step and clears it only when the
 * folder moved is the one judged stale (same owner token, or still no owner).
 * Between the check and the takeover the stale holder may release and another
 * process take the lock; that lock is put back untouched. (11 Dec 2026: a
 * plain remove here let two writers in, and one of 24 env filings was lost.)
 * `beforeTakeover` is a test seam, called after the check and before the move.
 */
export function acquireLock(dir, { waitMs = 2000, leaseMs = 30_000, now = Date.now, beforeTakeover } = {}) {
  fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
  const ownerFile = path.join(dir, "owner.json");
  const token = crypto.randomBytes(8).toString("hex");
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      fs.mkdirSync(dir, { mode: 0o700 });
      fs.writeFileSync(ownerFile, JSON.stringify({ pid: process.pid, at: now(), lease_ms: leaseMs, token }), { mode: 0o600 });
      return () => {
        const owner = readJson(ownerFile, null);
        if (owner?.token === token) fs.rmSync(dir, { recursive: true, force: true });
      };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const owner = readJson(ownerFile, null);
      const age = owner?.at ? now() - owner.at : 0;
      let ownerless = false;
      // A lock folder with no owner file yet is being created; give it a moment.
      if (!owner) { try { ownerless = Date.now() - fs.statSync(dir).mtimeMs > 2000; } catch { continue; } }
      if (ownerless || (owner && (!pidAlive(owner.pid) || age > (Number(owner.lease_ms) || 30_000)))) {
        beforeTakeover?.();
        takeOverStaleLock(dir, owner?.token ?? null);
        continue;
      }
      if (Date.now() >= deadline) return null;
      sleep(25);
    }
  }
}

const REDACTED = "[redacted]";
const SECRET_NAME = "[A-Za-z0-9_.-]*(?:KEY|TOKEN|SECRET|PASSWORD|AUTH)[A-Za-z0-9_.-]*";
const REDACTIONS = [
  /(?<![A-Za-z0-9])sk-ant-[A-Za-z0-9_-]{8,}/g,
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{16,}/g,
  /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{20,}/g,
  /(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{20,}/g,
  /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{20,}/g,
  /(?<![A-Za-z0-9])xox[abposr]-[A-Za-z0-9-]{10,}/g,
];

/** Replaces secrets in text with "[redacted]" (DESIGN.md §3.12). Runs on every stderr excerpt before storage. */
export function redact(text) {
  let out = String(text ?? "");
  for (const pattern of REDACTIONS) out = out.replace(pattern, REDACTED);
  out = out.replace(/\bBearer\s+[A-Za-z0-9._-]{12,}/gi, `Bearer ${REDACTED}`);
  out = out.replace(new RegExp(`\\b(${SECRET_NAME})=("[^"]*"|'[^']*'|[^\\s"']+)`, "gi"), `$1=${REDACTED}`);
  out = out.replace(new RegExp(`("${SECRET_NAME}"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"`, "gi"), `$1"${REDACTED}"`);
  out = out.replace(/[A-Za-z0-9+/=_-]{40,}/g, REDACTED);
  return out;
}

const isExecutableFile = (candidate) => {
  try { fs.accessSync(candidate, fs.constants.X_OK); return fs.statSync(candidate).isFile(); } catch { return false; }
};

/** Looks a command up without starting anything: PATH, then ~/.local/bin, /opt/homebrew/bin, /usr/local/bin. */
export function findOnPath(name, env = process.env) {
  if (typeof name !== "string" || name === "") return null;
  if (path.isAbsolute(name)) return isExecutableFile(name) ? name : null;
  if (name.includes("/")) return null;
  const directories = [
    ...String(env.PATH || "").split(path.delimiter).filter(Boolean),
    path.join(homeOf(env), ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  for (const directory of [...new Set(directories)]) {
    const candidate = path.join(directory, name);
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

/** Splits a command the way a shell would for the simple commands hosts store: quotes group, nothing expands. */
export function splitCommand(command) {
  const tokens = [];
  let current = "";
  let quote = null;
  let started = false;
  for (const character of String(command ?? "")) {
    if (quote) {
      if (character === quote) quote = null;
      else current += character;
    } else if (character === '"' || character === "'") {
      quote = character;
      started = true;
    } else if (/\s/.test(character)) {
      if (started || current) tokens.push(current);
      current = "";
      started = false;
    } else current += character;
  }
  if (started || current) tokens.push(current);
  return tokens;
}

/** The first non-blank line of `text`, trimmed and cut to `max` characters. */
export function firstLine(text, max = 240) {
  return String(text ?? "").split(/\r?\n/).map((line) => line.trim()).find(Boolean)?.slice(0, max) ?? "";
}

const REGEX_SPECIAL = /[\\^$.|+()[\]{}]/;

const globBody = (glob) => {
  let out = "";
  for (let i = 0; i < glob.length; i += 1) {
    const character = glob[i];
    if (character === "*") {
      if (glob[i + 1] === "*") {
        const atSegmentStart = i === 0 || glob[i - 1] === "/";
        i += 1;
        if (atSegmentStart && glob[i + 1] === "/") { out += "(?:.*/)?"; i += 1; } else out += ".*";
      } else out += "[^/]*";
    } else if (character === "?") out += "[^/]";
    else if (character === "{") {
      let depth = 0;
      let end = -1;
      for (let j = i; j < glob.length; j += 1) {
        if (glob[j] === "{") depth += 1;
        else if (glob[j] === "}") { depth -= 1; if (depth === 0) { end = j; break; } }
      }
      if (end === -1) { out += "\\{"; continue; }
      const alternatives = [];
      let level = 0;
      let start = i + 1;
      for (let j = i + 1; j < end; j += 1) {
        if (glob[j] === "{") level += 1;
        else if (glob[j] === "}") level -= 1;
        else if (glob[j] === "," && level === 0) { alternatives.push(glob.slice(start, j)); start = j + 1; }
      }
      alternatives.push(glob.slice(start, end));
      out += `(?:${alternatives.map(globBody).join("|")})`;
      i = end;
    } else out += REGEX_SPECIAL.test(character) ? `\\${character}` : character;
  }
  return out;
};

const globCache = new Map();

/**
 * A RegExp for a glob over POSIX relative paths: "**" any depth ("a/**\/b"
 * also matches "a/b"), "*" anything but "/", "?" one character but "/",
 * "{a,b}" alternatives. Anchored at both ends.
 */
export function globToRegExp(glob) {
  if (!globCache.has(glob)) globCache.set(glob, new RegExp(`^${globBody(String(glob))}$`, "u"));
  return globCache.get(glob);
}

/** True when `posixPath` matches at least one glob. */
export function matchesAny(posixPath, globs = []) {
  return globs.some((glob) => globToRegExp(glob).test(posixPath));
}

/** The current time as an ISO string; `now` returns a Date or epoch milliseconds. */
export function nowIso(now = () => new Date()) {
  const value = now();
  return (value instanceof Date ? value : new Date(value)).toISOString();
}
