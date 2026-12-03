/**
 * The session-start check. It returns at most one line, or null. In order:
 * a measured ledger trigger that fired; triggers whose metrics snapshot is
 * older than STALE_DAYS; then, from 6.3, the tool check
 * (skills/super-outer/references/tool-check.md): a project with dependencies
 * that was never checked, dependencies that changed since the check, items the
 * owner was shown and has not answered, or a check older than
 * TOOL_CHECK_STALE_DAYS. From 6.5 a released change that is due a look at the
 * live product (skills/super-outer/references/completion-contract.md, "After
 * release") comes after a fired trigger and before the stale-snapshot notice
 * and the tool check. In Super-outer's own repository the count of eval
 * candidates waiting for a batch comes before the tool check. The tool check's
 * line can be followed by one generic sentence about an integration's decision
 * note in .engineering/super-outer, whatever the note is called (6.8). Local
 * reads only; never throws.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { READY_AT, waitingForBatch } from "./eval-candidates.mjs";
import { firedTriggers, readLedgerQuietly, readMetricsSnapshot } from "./project-facts.mjs";
import { TOOL_CHECK_PATH, hasManifest, insideProject, manifestHash, readLock, readPythonLock, readStack, readToolCheck } from "./stack-facts.mjs";

export const STALE_DAYS = 14;
export const TOOL_CHECK_STALE_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
// Named by absolute path, as the route names references, so the agent can open it on any host.
export const TOOL_CHECK_REFERENCE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "skills", "super-outer", "references", "tool-check.md");

// `part` is "fired" for a measured trigger that fired, or "stale" for an old
// metrics snapshot. A look due after a release sits between the two.
function ledgerLine(root, now, part) {
  const ledger = readLedgerQuietly(root);
  const measured = (ledger?.entries ?? []).filter((entry) => entry?.status === "DEFERRED" && Array.isArray(entry.measuredWhen) && entry.measuredWhen.length > 0);
  if (measured.length === 0) return null;
  const metrics = readMetricsSnapshot(root);
  if (!metrics) return null;
  const fired = firedTriggers(root, { ledger: { entries: measured }, metrics });
  if (part === "fired" && fired.length === 0) return null;
  if (part === "stale" && fired.length > 0) return null;
  if (fired.length > 0) {
    const named = fired.slice(0, 3).map((item) => `"${item.prompt || item.id}" (${item.evidence})`).join("; ");
    const more = fired.length > 3 ? `, and ${fired.length - 3} more` : "";
    return `Super-outer: a deferred decision is now due because its measured trigger fired: ${named}${more}. Raise it with the owner before other work.`;
  }
  const measuredAt = metrics.measured_at ? Date.parse(metrics.measured_at) : NaN;
  if (!Number.isFinite(measuredAt)) return null;
  const days = Math.floor((now.getTime() - measuredAt) / DAY_MS);
  if (days > STALE_DAYS) {
    return `Super-outer: the metrics snapshot in .engineering/super-outer/metrics.json is ${days} days old, so ${measured.length === 1 ? "one deferred decision's trigger" : `${measured.length} deferred decisions' triggers`} may have fired unseen. Refresh the numbers when convenient.`;
  }
  return null;
}

export const AFTER_RELEASE_PATH = path.join(".engineering", "super-outer", "after-release.json");
export const COMPLETION_REFERENCE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "skills", "super-outer", "references", "completion-contract.md");
const AFTER_RELEASE_BYTES = 256 * 1024;
export const LOOK_EXPIRY_DAYS = 30;

/** Entries whose due dates have passed more often than a look was recorded. Never quotes the record. */
export function dueLooks(root, now = new Date()) {
  let entries;
  try {
    const file = path.join(root, AFTER_RELEASE_PATH);
    // lstat, so a link to a pipe or a device is never opened.
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > AFTER_RELEASE_BYTES) return 0;
    entries = JSON.parse(fs.readFileSync(file, "utf8"))?.entries;
  } catch {
    return 0;
  }
  if (!Array.isArray(entries)) return 0;
  return entries.slice(0, 200).filter((entry) => {
    if (!entry || typeof entry !== "object" || !Array.isArray(entry.due)) return false;
    const times = entry.due.filter((date) => typeof date === "string").map((date) => Date.parse(date)).filter(Number.isFinite);
    const passed = times.filter((time) => time <= now.getTime());
    const looks = Array.isArray(entry.looks) ? entry.looks.length : 0;
    // A look nobody made within LOOK_EXPIRY_DAYS stops being named, so one
    // forgotten entry cannot hide the tool check for ever.
    const latest = Math.max(...passed);
    return passed.length > looks && now.getTime() - latest <= LOOK_EXPIRY_DAYS * DAY_MS;
  }).length;
}

function afterReleaseLine(root, now) {
  const due = dueLooks(root, now);
  if (due === 0) return null;
  return `Super-outer: ${due === 1 ? "one released change is" : `${due} released changes are`} due a look at the live product, listed in ${AFTER_RELEASE_PATH}. Before other work, do each look as the "After release" section of ${COMPLETION_REFERENCE} describes, record what you found, and tell the owner in one line.`;
}

// The tool check's line never quotes text from the record: the record lives in
// the repository, so its titles are untrusted. It gives counts and the command.
// A "later" answer counts as unanswered again after LATER_DAYS.
export const LATER_DAYS = 14;

function toolCheckLine(root, now) {
  if (!hasManifest(root)) return null;
  const record = readToolCheck(root);
  const checkedAt = Date.parse(record?.checked_at);
  const when = "If the next task plans or builds something (not a quick fix)";
  const run = "run `super-outer tool-check run` for read-only exploration (add `--write` to save an authorized project scan; use `~/.super-outer/bin/super-outer` when the command is not on PATH)";
  if (!record || !Number.isFinite(checkedAt) || checkedAt > now.getTime() + DAY_MS) {
    return `Super-outer: this project has no tool check yet, so nobody has checked it for out-of-date packages or the vendors' own skills. ${when}, ${run} and follow ${TOOL_CHECK_REFERENCE}. Keep working on what the owner asked meanwhile.`;
  }
  if (record.manifest_hash && record.manifest_hash !== manifestHash(root)) {
    return `Super-outer: the project's dependencies changed since the last tool check. ${when}, ${run} again and follow ${TOOL_CHECK_REFERENCE}.`;
  }
  const items = [...(record.findings ?? []), ...(record.skills ?? []), ...(record.mcp ?? []).flatMap((group) => group?.items ?? [])];
  const unanswered = (item) => {
    if (!item?.answer) return true;
    if (item.answer !== "later") return false;
    const at = Date.parse(item.answeredAt);
    // A "later" dated in the future would otherwise never come back.
    return !Number.isFinite(at) || at > now.getTime() + DAY_MS || now.getTime() - at >= LATER_DAYS * DAY_MS;
  };
  const open = items.filter((item) => item && typeof item === "object" && item.shown === true && unanswered(item)).length;
  if (open > 0) {
    return `Super-outer: the last tool check showed the owner ${open === 1 ? "one item" : `${open} items`} still unanswered in ${TOOL_CHECK_PATH}. ${when}, ${run} again, raise ${open === 1 ? "it" : "them"} in that plan as ${TOOL_CHECK_REFERENCE} describes, and record each answer.`;
  }
  const days = Math.floor((now.getTime() - checkedAt) / DAY_MS);
  if (days > TOOL_CHECK_STALE_DAYS) {
    return `Super-outer: the tool check in ${TOOL_CHECK_PATH} is ${days} days old, so newer releases and new vendor skills may have appeared. ${when}, ${run} again and follow ${TOOL_CHECK_REFERENCE}.`;
  }
  return null;
}

export const LEARNING_REFERENCE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "skills", "super-outer", "references", "learning-loop.md");

// From 6.8 the reminder also finds a decision note that is not named
// approach-*.md: a Markdown file directly in the folder that names a package of
// this project together with a version number. Everything is a bounded local
// read: regular files only (a link is never followed), at most NOTE_LIMIT
// files of at most NOTE_BYTES each, and the project's own manifests and locks
// (a lock file that is a link leading outside the project is not read).
export const DECISIONS_DIR = path.join(".engineering", "super-outer");
const CANONICAL_NOTE = /^approach-.+\.md$/;
// Super-outer's own records in that folder have their own readers.
const OWN_RECORDS = new Set(["lessons.md", "product-brief.md", "standing-answers.md"]);
const NOTE_LIMIT = 40;
const NOTE_BYTES = 256 * 1024;
const POINTER_LINES = 3;
// A name and its version sit close together in one clause: "zod 4.6.7",
// "`zod@4.6.7`", "zod is pinned to 4.6.7", "| zod | 4.6.7 |".
const NAME_TO_VERSION_CHARS = 24;
const VERSION_TEXT = "v?(\\d+\\.\\d+(?:\\.\\d+){0,2}(?:-[0-9A-Za-z][0-9A-Za-z.]*)?)(?![\\w])";
const VERSION = new RegExp(`(?<![\\w.])${VERSION_TEXT}`, "g");
// "from 4.6.7 to 4.7.0": the second version belongs to the same package.
const NEXT_VERSION = new RegExp(`^\\s*(?:to|through|→|->|=>)\\s*${VERSION_TEXT}`, "i");
const EXACT_PIN = /^(?:===?|=|v)?\s*(\d+(?:\.\d+)*(?:[-+.][0-9A-Za-z.]+)?)$/;

const pythonName = (name) => name.toLowerCase().replace(/[-_.]+/g, "-");
const startsWith = (longer, shorter) => longer === shorter || longer.startsWith(`${shorter}.`) || longer.startsWith(`${shorter}-`);
/** Two versions agree when they are equal or one is the start of the other: a noted "0.28" agrees with an installed "0.28.2". */
const agrees = (noted, installed) => startsWith(installed, noted) || startsWith(noted, installed);

/**
 * The project's packages by lower-case name: the direct dependencies in its
 * manifests, and the other names its JavaScript and Python locks hold. Each
 * has the versions a note is compared with.
 *
 * - A direct dependency has the version the project's own dependency resolves
 *   to: the top-level entry in the lockfile (a workspace's own copy first), a
 *   yarn entry for the range the manifest asks for, or an exact pin in the
 *   manifest when the lock has no entry. A copy of the same package that
 *   another dependency keeps nested at another version does not count: until
 *   the repair round it did, and a note at the old version reported no drift.
 * - A package that is only in a lock has every version the lock holds for it.
 *
 * Manifests are regular files inside the project (a link is never listed), and
 * a lock file that is a link leading outside the project is not read.
 */
function projectPackages(root) {
  const packages = new Map();
  const entryFor = (key, name, direct) => {
    const entry = packages.get(key) ?? { name, direct: false, resolved: new Set(), held: new Set() };
    if (direct && !entry.direct) Object.assign(entry, { name, direct: true });
    packages.set(key, entry);
    return entry;
  };
  const keep = (set, versions) => {
    for (const version of versions) if (typeof version === "string" && version) set.add(version);
  };
  for (const [relative, entries] of Object.entries(readStack(root).manifests)) {
    const dir = path.join(root, path.dirname(relative));
    const manifest = path.basename(relative);
    const python = manifest === "requirements.txt" || manifest === "pyproject.toml";
    const key = (name) => (python ? pythonName(name) : name.toLowerCase());
    const lock = manifest === "package.json" ? readLock(dir, root, { within: root }) : python ? readPythonLock(dir, { within: root }) : new Map();
    for (const { name, version } of entries) {
      const own = [lock.get(name), lock.get(key(name)), lock.bySpec?.get(`${name}@${version}`)].filter((found) => typeof found === "string" && found);
      keep(entryFor(key(name), name, true).resolved, own.length ? own : [String(version ?? "").match(EXACT_PIN)?.[1]]);
    }
    for (const [name, versions] of lock.all ?? []) keep(entryFor(key(name), name, false).held, versions);
    if (python) for (const [name, version] of lock) keep(entryFor(name, name, false).held, [version]);
  }
  // Where nothing says which copy is the project's own, every copy counts, as before.
  for (const entry of packages.values()) {
    entry.versions = entry.direct && entry.resolved.size > 0 ? entry.resolved : new Set([...entry.resolved, ...entry.held]);
  }
  return packages;
}

/** The project package named nearest before `index` on its line, close enough to be the subject of the version there. */
function packageBefore(text, index, packages) {
  const lineStart = text.lastIndexOf("\n", index - 1) + 1;
  const start = Math.max(lineStart, index - 160);
  const before = text.slice(start, index);
  const tokens = [...before.matchAll(/\S+/g)];
  for (let position = tokens.length - 1; position >= 0; position -= 1) {
    const token = tokens[position];
    // Markdown and separators around a name are not part of it: `zod`, **zod**, zod@, zod:, (zod).
    const lead = token[0].match(/^[`'"*_([{<|~]*/)[0].length;
    const word = token[0].slice(lead).replace(/[`'"*_)\]}>|~:=@(^<]+$/, "");
    // Everything between the name and the version: a full stop, a comma, a
    // semicolon or another number there means the version is about something else.
    const between = before.slice(token.index + lead + word.length);
    if (between.length > NAME_TO_VERSION_CHARS || /[.;,\d]/.test(between)) return null;
    // A token cut off by the window is not a whole name.
    if (!word || (token.index === 0 && start > lineStart)) continue;
    const found = packages.get(word.toLowerCase()) ?? packages.get(pythonName(word));
    if (found) return found;
  }
  return null;
}

/**
 * The packages a note names with a version, by package name. A direct
 * dependency counts at any version, so a note written before an upgrade is
 * still found. A package that is only in the lock counts at its installed
 * version alone, because such names ("which", "once") are also ordinary words.
 */
function mentions(text, packages) {
  const found = new Map();
  const note = (entry, version) => {
    if (!entry.direct && ![...entry.versions].some((installed) => agrees(version, installed))) return;
    if (!found.has(entry.name)) found.set(entry.name, { entry, versions: new Set() });
    found.get(entry.name).versions.add(version);
  };
  for (const match of text.matchAll(VERSION)) {
    const entry = packageBefore(text, match.index, packages);
    if (!entry) continue;
    note(entry, match[1]);
    const next = text.slice(match.index + match[0].length, match.index + match[0].length + 40).match(NEXT_VERSION);
    if (next) note(entry, next[1]);
  }
  return found;
}

/** The note in the same folder that a short canonical file points to, or null. A link, a path with a folder in it and the file itself are refused. */
function pointerTarget(dir, name, text) {
  if (text.split("\n").filter((line) => line.trim()).length > POINTER_LINES) return null;
  const targets = [...text.matchAll(/\]\(([^)\s]+)\)/g), ...text.matchAll(/(?<![\w./-])([\w.-]+\.md)(?![\w/-])/g)].map((match) => match[1].replace(/^\.\//, ""));
  for (const target of targets) {
    if (target === name || !/^[\w.-]+\.md$/i.test(target) || target.includes("..")) continue;
    try {
      if (fs.lstatSync(path.join(dir, target)).isFile()) return target;
    } catch {}
  }
  return null;
}

function readDecisions(root) {
  const none = { notes: [], drift: [] };
  if (typeof root !== "string" || !root) return none;
  const dir = path.join(root, DECISIONS_DIR);
  if (!insideProject(root, dir)) return none;
  let names;
  try {
    // A linked file is not a regular file here, so it is never read.
    names = fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.md$/i.test(entry.name) && !OWN_RECORDS.has(entry.name.toLowerCase()))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return none;
  }
  if (names.length === 0) return none;
  let packages = new Map();
  try {
    packages = projectPackages(root);
  } catch {}
  // Canonical records are read first, so a folder with many other files cannot crowd them out.
  const isCanonical = (name) => CANONICAL_NOTE.test(name);
  const readable = new Set([...names.filter(isCanonical), ...names.filter((name) => !isCanonical(name))].slice(0, NOTE_LIMIT));
  const notes = [];
  const noted = new Map();
  for (const name of names) {
    let text = null;
    try {
      const file = path.join(dir, name);
      const stat = fs.lstatSync(file);
      if (readable.has(name) && stat.isFile() && stat.size <= NOTE_BYTES) text = fs.readFileSync(file, "utf8");
    } catch {}
    const found = text === null ? new Map() : mentions(text, packages);
    // A canonical record counts by its name alone, as before 6.8.
    if (!isCanonical(name) && found.size === 0) continue;
    const target = isCanonical(name) && text !== null ? pointerTarget(dir, name, text) : null;
    notes.push({
      name,
      kind: target ? "pointer" : isCanonical(name) ? "canonical" : "legacy",
      ...(target ? { target } : {}),
      packages: [...found].map(([named, { versions }]) => ({ package: named, versions: [...versions].sort() })).sort((a, b) => a.package.localeCompare(b.package)),
    });
    for (const [named, { entry, versions }] of found) {
      if (!noted.has(named)) noted.set(named, { entry, versions: new Set() });
      for (const version of versions) noted.get(named).versions.add(version);
    }
  }
  // A package has drifted when no note records a version the project installs.
  // An older note stops counting once a later one records the current version.
  const drift = [];
  for (const [named, { entry, versions }] of noted) {
    if (entry.versions.size === 0) continue;
    if ([...versions].some((version) => [...entry.versions].some((installed) => agrees(version, installed)))) continue;
    drift.push({ package: named, noted: [...versions].sort(), locked: [...entry.versions].sort() });
  }
  drift.sort((a, b) => a.package.localeCompare(b.package));
  return { notes, drift };
}

/**
 * The decision notes directly in .engineering/super-outer: canonical
 * approach-*.md records, a canonical file that only points to another note,
 * and an earlier note under another name that names a project package with a
 * version. Local reads only; never throws. The names it returns stay inside
 * the process: the session-start line never prints one.
 */
export function decisionNotes(root) {
  try {
    return readDecisions(root).notes;
  } catch {
    return [];
  }
}

/**
 * Reconciliation: the packages whose decision notes record only versions the
 * project no longer installs, with what was noted and what the project's own
 * dependency resolves to in the lockfile (or an exact pin in the manifest)
 * now. Local reads only; never throws.
 */
export function decisionDrift(root) {
  try {
    return readDecisions(root).drift;
  } catch {
    return [];
  }
}

// Generic on purpose: no file name, package name, version or other text from a
// note or a manifest reaches the line, because the folder is repository content.
const CANONICAL_REMINDER = "For work touching an existing integration, read its decision in .engineering/super-outer/approach-*.md and rerun its recorded check on the current client.";
const LEGACY_REMINDER = "For work touching an existing integration, read its decision in .engineering/super-outer/approach-*.md, or the earlier decision note in that folder, and rerun its recorded check on the current client.";
const DRIFT_REMINDER = "A package version recorded there differs from the lockfile: reconcile the note with the lockfile and the observed check before relying on it.";

function approachReminder(root) {
  let decisions;
  try {
    decisions = readDecisions(root);
  } catch {
    return null;
  }
  if (decisions.notes.length === 0) return null;
  const line = decisions.notes.some((note) => note.kind === "legacy") ? LEGACY_REMINDER : CANONICAL_REMINDER;
  return decisions.drift.length ? `${line} ${DRIFT_REMINDER}` : line;
}

// Eval candidates are about Super-outer's own behaviour, and their cases live
// in Super-outer's repository, so the line is said only there. It comes before
// the tool check, whose line can stay for weeks, and it gives a count and
// never a candidate's words.
function evalCandidatesLine(root, env) {
  let name = null;
  try {
    const file = path.join(root, "package.json");
    // lstat, so a pipe or a device at that path is never opened.
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > AFTER_RELEASE_BYTES) return null;
    name = JSON.parse(fs.readFileSync(file, "utf8"))?.name;
  } catch {
    return null;
  }
  if (name !== "super-outer") return null;
  const waiting = waitingForBatch(env);
  if (waiting < READY_AT) return null;
  return `Super-outer: ${waiting} eval candidates collected from the owner's corrections are waiting, enough for a batch. When convenient, run \`super-outer evals candidates --text\`, draft the cases as ${LEARNING_REFERENCE} describes, and show the owner the list and the expected cost before any run.`;
}

export function sessionStartLine(root, { now = new Date(), env = process.env } = {}) {
  try {
    const due = ledgerLine(root, now, "fired") ?? afterReleaseLine(root, now) ?? ledgerLine(root, now, "stale") ?? evalCandidatesLine(root, env);
    if (due) return due;
    return [toolCheckLine(root, now), approachReminder(root)].filter(Boolean).join(" ") || null;
  } catch {
    return null;
  }
}
