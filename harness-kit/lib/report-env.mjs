/**
 * Broken-environment reports (DESIGN.md §3.11, §9): what an agent files when
 * the harness or the machine, not the product, stopped or weakened its work.
 *
 * Kept apart from product findings: a different file
 * (<data>/<plugin>/env/reports.jsonl), a different schema (env-report), never
 * in a ledger line's findings or a delta output. A run the environment
 * blocked writes its ledger line with outcome "environment-blocked" and the
 * fingerprints in env_reports.
 *
 * Same problem, same fingerprint: sha256(kind|subject|host). The open set is
 * kept in env/open.json ({ fingerprint: { first_seen, last_seen, count,
 * report } }); env/resolved.jsonl records each closing. open.json can always
 * be rebuilt from those two logs. Text is redacted (util.redact) before it is
 * stored; key NAMES only, never values.
 *
 * Node >= 20, ESM, no dependencies.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { EXIT, KitError, acquireLock, appendJsonl, newId, nowIso, pluginDataDir, readJson, readJsonl, redact, sha256Hex, writeJsonAtomic } from "./util.mjs";
import { SchemaError, loadSchema, validate } from "./schema.mjs";

/** The report kinds, from the env-report schema. */
export const ENV_KINDS = Object.freeze([...loadSchema("env-report").properties.kind.enum]);

const REPORT_SCHEMA = "harness-kit/env-report@1";
const RESOLUTION_SCHEMA = "harness-kit/env-resolution@1";
const FINGERPRINT = /^E-[a-f0-9]{16}$/;
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** <pluginDataDir(plugin)>/env */
export function envDir({ plugin, env = process.env } = {}) {
  return path.join(pluginDataDir(plugin, env), "env");
}

const filesOf = (dir) => ({
  reports: path.join(dir, "reports.jsonl"),
  open: path.join(dir, "open.json"),
  resolved: path.join(dir, "resolved.jsonl"),
  lock: path.join(dir, "lock"),
});

const realOr = (target) => { try { return fs.realpathSync(target); } catch { return path.resolve(target); } };

/** With HARNESS_KIT_TEST=1 nothing may be written inside the real home (DESIGN.md §2 rule 4). */
function refuseRealHomeInTests(target, env) {
  if (env?.HARNESS_KIT_TEST !== "1") return;
  // The account's home from the user database: a child given HOME=<temp> still knows the real one.
  let home = null;
  try { home = os.userInfo().homedir; } catch {}
  home ||= os.homedir();
  const resolved = path.resolve(target);
  for (const root of new Set([home, realOr(home)])) {
    if (resolved === root || resolved.startsWith(`${root}${path.sep}`)) {
      throw new KitError("real-home-refused", `HARNESS_KIT_TEST=1 refuses to write inside the real home (${resolved}); point HARNESS_KIT_DATA_HOME at a temporary folder.`, { exit: EXIT.usage });
    }
  }
}

const tighten = (file, mode) => { try { if ((fs.statSync(file).mode & 0o777) !== mode) fs.chmodSync(file, mode); } catch {} };

// ---------------------------------------------------------------------------
// Redaction and the fingerprint.

const REDACTED = "[redacted]";
const cut = (text, max) => ([...text].length > max ? [...text].slice(0, max).join("") : text);

// util.redact's NAME=value and "name": "value" rules (DESIGN.md §3.12), run over the whole text
// first so a value that holds "/" is redacted whole, not one path segment at a time.
const SECRET_NAME = "[A-Za-z0-9_.-]*(?:KEY|TOKEN|SECRET|PASSWORD|AUTH)[A-Za-z0-9_.-]*";
const SECRET_PAIRS = [
  [new RegExp(`\\b(${SECRET_NAME})=("[^"]*"|'[^']*'|[^\\s"']+)`, "gi"), `$1=${REDACTED}`],
  [new RegExp(`("${SECRET_NAME}"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"`, "gi"), `$1"${REDACTED}"`],
];
// util.redact's long-run rule: 40 or more base64-like characters, "/" included.
const LONG_RUN = /[A-Za-z0-9+/=_-]{40,}/g;
// What a random string has and a path word rarely does: a case change in mid-word next to
// another capital or digit, one lower-case letter between capitals, a digit between letters,
// a "+" inside a word. Two in one segment make it look random.
const RANDOM_MARKS = [/[a-z][A-Z](?=[A-Z0-9])/g, /[A-Z][a-z](?=[A-Z])/g, /[A-Za-z][0-9](?=[A-Za-z])/g, /[A-Za-z0-9]\+(?=[A-Za-z0-9])/g];
const looksRandom = (segment) => RANDOM_MARKS.reduce((sum, mark) => sum + (segment.match(mark)?.length ?? 0), 0) >= 2;

/**
 * A long base64-like run that crosses a "/" is judged as a whole: a secret
 * that holds "/" (an AWS secret key) splits into segments too short for the
 * long-run rule. Its segments from the first to the last random-looking one
 * become one [redacted]; ordinary path words (lower case, Capitalized,
 * camelCase, ACRONYMS, numbers) are kept, so a long path keeps its meaning.
 */
function redactLongRun(run) {
  if (!run.includes("/")) return run; // one segment of 40+: the per-segment pass redacts it
  const segments = run.split("/");
  const first = segments.findIndex(looksRandom);
  if (first === -1) return run;
  const last = segments.findLastIndex(looksRandom);
  return [...segments.slice(0, first), REDACTED, ...segments.slice(last + 1)].join("/");
}

/**
 * Paths, subjects and project names: secret pairs over the whole text, long
 * runs judged across "/", then every segment through util.redact, so a long
 * path is not taken for a token while a token inside a segment is still caught.
 */
function redactPathLike(text) {
  let out = String(text);
  for (const [pattern, replacement] of SECRET_PAIRS) out = out.replace(pattern, replacement);
  return out.replace(LONG_RUN, redactLongRun).split("/").map((segment) => redact(segment)).join("/");
}

/**
 * Redacted, then cut back to the schema's length when it fitted as sent:
 * redaction can make text longer ("KEY=x" becomes "KEY=[redacted]"), and a
 * reporter is never refused for text the kit wrote. Text too long as sent
 * stays too long and is refused.
 */
const fit = (text, max, clean = redact) => {
  const out = clean(text);
  return [...text].length <= max ? cut(out, max) : out;
};

const subjectKey = (subject) => fit(String(subject ?? "").trim(), 200, redactPathLike);

/** "E-" + 16 hex of sha256(kind|subject|host). The subject is trimmed and redacted first, as it is stored. */
export function fingerprint(report) {
  if (!isObject(report)) throw new KitError("env-report-invalid", "A fingerprint needs a report object.", { exit: EXIT.usage });
  return `E-${sha256Hex(`${report.kind}|${subjectKey(report.subject)}|${report.host}`).slice(0, 16)}`;
}

/** A copy of the report with every free-text field redacted and kept within its schema length. */
function cleaned(report) {
  const copy = JSON.parse(JSON.stringify(report));
  if (typeof copy.subject === "string") copy.subject = subjectKey(copy.subject);
  if (typeof copy.detail === "string") copy.detail = fit(copy.detail.trim(), 500);
  if (typeof copy.fix === "string") copy.fix = fit(copy.fix.trim(), 300);
  if (typeof copy.project === "string") copy.project = fit(copy.project, 120, redactPathLike);
  if (Array.isArray(copy.blocks)) {
    // Two items that redact to the same text are one item (the schema wants them unique).
    copy.blocks = [...new Set(copy.blocks.map((item) => (typeof item === "string" ? fit(item, 80) : item)))];
  }
  if (isObject(copy.reporter) && typeof copy.reporter.seat === "string") copy.reporter.seat = fit(copy.reporter.seat, 80);
  if (isObject(copy.evidence)) {
    const evidence = copy.evidence;
    if (typeof evidence.command === "string") evidence.command = cut(redact(evidence.command), 300);
    if (typeof evidence.stderr_head === "string") evidence.stderr_head = cut(redact(evidence.stderr_head), 400);
    if (typeof evidence.path === "string") evidence.path = fit(evidence.path, 400, redactPathLike);
  }
  return copy;
}

function assertReport(report) {
  const errors = validate(loadSchema("env-report"), report);
  if (errors.length) {
    const error = new SchemaError("env-report", errors);
    error.exit = EXIT.failed;
    throw error;
  }
  return report;
}

// ---------------------------------------------------------------------------
// The open set.

const validEntry = (fp, entry) => FINGERPRINT.test(fp) && isObject(entry) && Number.isInteger(entry.count) && entry.count >= 1
  && typeof entry.first_seen === "string" && typeof entry.last_seen === "string" && isObject(entry.report) && entry.report.fingerprint === fp;

/** The open set rebuilt from the two logs: every report filed after its fingerprint was last resolved. */
function rebuildOpen(files) {
  const lastResolved = new Map();
  for (const entry of readJsonl(files.resolved).entries) {
    if (!isObject(entry) || !FINGERPRINT.test(entry.fingerprint ?? "")) continue;
    const at = Date.parse(entry.at ?? "");
    if (Number.isFinite(at) && at > (lastResolved.get(entry.fingerprint) ?? -Infinity)) lastResolved.set(entry.fingerprint, at);
  }
  const open = {};
  for (const report of readJsonl(files.reports).entries) {
    if (validate(loadSchema("env-report"), report).length || !FINGERPRINT.test(report.fingerprint ?? "")) continue;
    if (Date.parse(report.at ?? "") <= (lastResolved.get(report.fingerprint) ?? -Infinity)) continue;
    const entry = open[report.fingerprint];
    open[report.fingerprint] = entry
      ? { first_seen: entry.first_seen, last_seen: report.at, count: entry.count + 1, report }
      : { first_seen: report.at, last_seen: report.at, count: 1, report };
  }
  return open;
}

/** open.json, or the rebuilt set when it is missing or damaged. Never writes. */
function loadOpen(files) {
  const stored = readJson(files.open, null);
  if (isObject(stored) && Object.entries(stored).every(([fp, entry]) => validEntry(fp, entry))) return stored;
  return rebuildOpen(files);
}

function withLock(files, work) {
  const release = acquireLock(files.lock, { waitMs: 5000 });
  if (!release) throw new KitError("env-lock-busy", `Another process holds ${files.lock}; try again.`, { exit: EXIT.failed });
  try { return work(); } finally { release(); }
}

// ---------------------------------------------------------------------------
// Public functions.

/**
 * Stores one report: redacts it, fills schema, id, fingerprint, at and status
 * "open", validates it (exit 1 when it does not match), appends it to
 * reports.jsonl and counts it in open.json under its fingerprint. The plugin
 * folder is `plugin`, else the reporter's plugin. Returns the stored report.
 */
export function recordEnvReport({ plugin, report, env = process.env, now = () => new Date() } = {}) {
  if (!isObject(report)) {
    const error = new SchemaError("env-report", ["$: an environment report must be a JSON object"]);
    error.exit = EXIT.failed;
    throw error;
  }
  const owner = plugin ?? report.reporter?.plugin;
  const clean = cleaned(report);
  const stored = {
    schema: clean.schema ?? REPORT_SCHEMA,
    id: newId("R", { now }),
    fingerprint: fingerprint(clean),
    at: nowIso(now),
  };
  for (const [key, value] of Object.entries(clean)) if (!(key in stored) && key !== "status" && value !== undefined) stored[key] = value;
  stored.status = "open";
  assertReport(stored);
  const dir = envDir({ plugin: owner, env });
  refuseRealHomeInTests(dir, env);
  const files = filesOf(dir);
  return withLock(files, () => {
    const open = loadOpen(files); // before the append, so a rebuild never counts this report twice
    appendJsonl(files.reports, stored);
    tighten(files.reports, 0o600);
    const entry = open[stored.fingerprint];
    open[stored.fingerprint] = entry
      ? { first_seen: entry.first_seen, last_seen: stored.at, count: entry.count + 1, report: stored }
      : { first_seen: stored.at, last_seen: stored.at, count: 1, report: stored };
    writeJsonAtomic(files.open, open);
    return stored;
  });
}

/**
 * open (default): one report per open fingerprint, the latest one, newest
 * first. open false: every report ever filed, in filing order, each with
 * status "resolved" when its fingerprint was resolved after it was filed.
 */
export function listEnvReports({ plugin, env = process.env, open = true } = {}) {
  const files = filesOf(envDir({ plugin, env }));
  if (open) {
    return Object.entries(loadOpen(files))
      .sort(([fa, a], [fb, b]) => (Date.parse(b.last_seen) - Date.parse(a.last_seen)) || (fa < fb ? -1 : 1))
      .map(([, entry]) => ({ ...entry.report, status: "open" }));
  }
  const resolvedAt = new Map();
  for (const entry of readJsonl(files.resolved).entries) {
    if (!isObject(entry) || !FINGERPRINT.test(entry.fingerprint ?? "")) continue;
    const at = Date.parse(entry.at ?? "");
    if (!Number.isFinite(at)) continue;
    resolvedAt.set(entry.fingerprint, [...(resolvedAt.get(entry.fingerprint) ?? []), at]);
  }
  return readJsonl(files.reports).entries
    .filter((report) => validate(loadSchema("env-report"), report).length === 0)
    .map((report) => {
      const filed = Date.parse(report.at);
      const closed = (resolvedAt.get(report.fingerprint) ?? []).some((at) => at >= filed);
      return { ...report, status: closed ? "resolved" : "open" };
    });
}

/**
 * Closes the open report with this fingerprint: removes it from open.json and
 * records the closing (with the optional note, redacted) in resolved.jsonl.
 * True when one was open, false when none was.
 */
export function resolveEnvReport({ plugin, fingerprint: fp, env = process.env, note, now = () => new Date() } = {}) {
  if (typeof fp !== "string" || !FINGERPRINT.test(fp)) throw new KitError("bad-fingerprint", `Not an env report fingerprint: ${JSON.stringify(fp)}`, { exit: EXIT.usage });
  const dir = envDir({ plugin, env });
  refuseRealHomeInTests(dir, env);
  const files = filesOf(dir);
  return withLock(files, () => {
    const open = loadOpen(files);
    const entry = open[fp];
    if (!entry) return false;
    appendJsonl(files.resolved, {
      schema: RESOLUTION_SCHEMA,
      fingerprint: fp,
      at: nowIso(now),
      first_seen: entry.first_seen,
      last_seen: entry.last_seen,
      count: entry.count,
      ...(typeof note === "string" && note.trim() ? { note: cut(redact(note.trim()), 280) } : {}),
    });
    tighten(files.resolved, 0o600);
    delete open[fp];
    writeJsonAtomic(files.open, open);
    return true;
  });
}

/** Every skill or check an unresolved report says it stopped, once per (skill, fingerprint). */
export function blockedSkills(reports = []) {
  const out = [];
  const seen = new Set();
  for (const report of reports ?? []) {
    if (!isObject(report) || report.status === "resolved") continue;
    const fp = typeof report.fingerprint === "string" && FINGERPRINT.test(report.fingerprint) ? report.fingerprint : fingerprint(report);
    for (const skill of report.blocks ?? []) {
      if (typeof skill !== "string" || skill === "") continue;
      const key = `${skill}\u0000${fp}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ skill, fingerprint: fp });
    }
  }
  return out;
}
