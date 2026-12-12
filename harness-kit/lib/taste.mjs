/**
 * taste-fit: learn the owner's taste from real use, per plugin and per
 * situation (DESIGN.md §17).
 *
 * The owner's approvals and rejections depend on the situation (which
 * plugin and skill, product, audience, purpose, surface, stage): a look he
 * rejects for one product can suit another. So every case keeps its
 * situation, and a lesson stays scoped to that situation until it recurs in
 * two or more different situations.
 *
 *   record   a plugin notes what it showed the owner for a verdict (paths and hashes, never content)
 *   harvest  reads Claude Code and Codex session history for a window, finds the owner's verdict turns
 *            (approve, reject, correct, redirect to another plugin), pairs each with the nearest recorded
 *            showing or the assistant output before it, and writes situated cases (stable ids: a re-run adds nothing)
 *   report   runtime metrics per plugin: first-showing acceptance, rounds to approval, rejection reasons, misroutes
 *   status   where each store is, what it holds, and whether an upgrade cycle is due
 *   import   seeds a store from labelled sets (gold labels, the routing corpus), keeping their situation
 *   cycle    records that an upgrade cycle ended (shipped or declined), which restarts the cadence
 *
 * Stores: one per plugin, local by default (<data>/<plugin>/taste/), or a
 * folder the machine config names (<path>/<plugin>/). Each machine writes
 * only its own files (events.<machine>.jsonl, cases.<machine>.jsonl,
 * cycles.<machine>.jsonl); readers take the union of every machine's files,
 * so a sync tool never sees two writers on one file.
 *
 * Nothing here calls a model or the network (the optional encrypted backup
 * lives in taste-backup.mjs). Tests pass explicit session roots and temp
 * homes; with HARNESS_KIT_TEST=1 every session root and store inside the
 * real home is refused, so a test can never read the owner's history.
 *
 * Node >= 20, ESM, no dependencies.
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { assertValid, loadSchema, validate } from "./schema.mjs";
import {
  EXIT, KitError, appendJsonl, expandHome, kitDataDir, nowIso, pluginDataDir, readJson, redact, sha256Hex, writeJsonAtomic,
} from "./util.mjs";

export const EVENT_SCHEMA = "harness-kit/taste-event@1";
export const CASE_SCHEMA = "harness-kit/taste-case@1";
export const CYCLE_SCHEMA = "harness-kit/taste-cycle@1";
export const VERDICT_KINDS = Object.freeze(["approve", "reject", "correct", "redirect"]);
export const SITUATION_KEYS = Object.freeze(["plugin", "skill", "product", "audience", "purpose", "surface", "stage"]);
export const DEFAULT_CADENCE = Object.freeze({ first_interval_days: 15, first_cycles: 2, then_interval_days: 30 });
/** A harvested case is a holdout when the first 8 hex of sha256(id), as a number, is divisible by this (1 in 5). */
export const HOLDOUT_EVERY = 5;
/** First harvest looks back this far; later ones start a day before the last one ended. */
export const FIRST_WINDOW_DAYS = 16;
export const OVERLAP_DAYS = 1;
/** A recorded showing pairs with a verdict up to this long after it. */
export const PAIR_WINDOW_MS = 6 * 60 * 60 * 1000;
/** Owner turns longer than this are briefs or pasted material, not verdicts. */
export const MAX_VERDICT_CHARS = 1500;
export const MAX_WORDS = 2000;
/** Session files larger than this are skipped (and counted), not read. */
export const MAX_SESSION_BYTES = 256 * 1024 * 1024;

const DAY_MS = 24 * 60 * 60 * 1000;
const PLUGIN_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MACHINE_ID = /^[a-z0-9][a-z0-9-]{0,30}$/;
const STORE_FILE = /^(events|cases|cycles)\.([a-z0-9][a-z0-9-]{0,30})\.jsonl$/;
const KIT_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// ---------------------------------------------------------------------------
// Settings and stores.

const slug = (text) => String(text ?? "").toLowerCase().replace(/\.local$/, "").replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 31).replace(/-+$/, "");

/**
 * The taste settings for this machine, defaults filled:
 *   { configured, store: { kind, path }, machine_id, daily_harvest, cadence, backup }
 * `configured` is true only when machine.json has a `taste` section; nothing
 * runs on a schedule without it.
 */
export function tasteSettings(machine = {}, { hostname = os.hostname } = {}) {
  const taste = machine?.taste ?? null;
  const fromHost = slug(typeof hostname === "function" ? hostname() : hostname);
  const machineId = taste?.machine_id ?? (MACHINE_ID.test(machine?.machine ?? "") ? machine.machine : null) ?? (MACHINE_ID.test(fromHost) ? fromHost : "machine");
  return {
    configured: Boolean(taste),
    store: taste?.store?.kind === "folder" ? { kind: "folder", path: taste.store.path } : { kind: "local", path: null },
    machine_id: machineId,
    daily_harvest: Boolean(taste) && taste.daily_harvest !== false,
    cadence: { ...DEFAULT_CADENCE, ...(taste?.cadence ?? {}) },
    backup: taste?.backup ?? null,
  };
}

const realOr = (target) => { try { return fs.realpathSync(target); } catch { return path.resolve(target); } };

/** With HARNESS_KIT_TEST=1, a folder inside the signed-in user's real home is refused (exit 2). */
function refuseRealHome(dir, env, what) {
  if (env?.HARNESS_KIT_TEST !== "1") return dir;
  let real = null;
  try { real = os.userInfo().homedir; } catch {}
  real ||= os.homedir();
  const home = realOr(real);
  const resolved = realOr(dir);
  if (resolved === home || resolved.startsWith(`${home}${path.sep}`)) {
    throw new KitError("real-home-refused", `HARNESS_KIT_TEST=1 refuses the ${what} ${dir}, which is inside the real home; tests use invented fixtures in a temporary folder.`, { exit: EXIT.usage });
  }
  return dir;
}

const checkPlugin = (plugin) => {
  if (typeof plugin !== "string" || !PLUGIN_ID.test(plugin)) throw new KitError("bad-plugin-id", `Not a plugin id: ${JSON.stringify(plugin)}`, { exit: EXIT.usage });
  return plugin;
};

/** The folder of one plugin's taste store. */
export function storeDir({ plugin, settings, env = process.env }) {
  checkPlugin(plugin);
  if (settings?.store?.kind === "folder") {
    const root = path.resolve(expandHome(settings.store.path, env));
    return refuseRealHome(path.join(root, plugin), env, "taste store");
  }
  return path.join(pluginDataDir(plugin, env), "taste");
}

/** This machine's own file of one kind in a store. */
export function ownFile(dir, kind, machineId) {
  if (!["events", "cases", "cycles"].includes(kind)) throw new Error(`Unknown store file kind ${kind}`);
  if (!MACHINE_ID.test(machineId)) throw new KitError("bad-machine-id", `Not a machine id: ${JSON.stringify(machineId)}`, { exit: EXIT.usage });
  return path.join(dir, `${kind}.${machineId}.jsonl`);
}

let schemas = null;
const schemaFor = (kind) => {
  schemas ??= { events: loadSchema("taste-event"), cases: loadSchema("taste-case"), cycles: loadSchema("taste-cycle") };
  return schemas[kind];
};

/**
 * Every machine's files in one store, read and checked:
 *   { dir, exists, events, cases, cycles, machines, files, bad_lines: [{ file, line }], conflicts: [name] }
 * Entries are deduplicated by id (the same case harvested on two machines
 * counts once). Lines that do not parse or fail their schema are skipped and
 * listed in bad_lines. Files that look like a sync tool's conflict copies are
 * listed in conflicts and not read.
 */
export function readStore({ plugin, settings, env = process.env }) {
  const dir = storeDir({ plugin, settings, env });
  const out = { dir, exists: false, events: [], cases: [], cycles: [], machines: [], files: [], bad_lines: [], conflicts: [] };
  let names;
  try { names = fs.readdirSync(dir); out.exists = true; } catch (error) {
    if (error.code === "ENOENT") return out;
    throw error;
  }
  const machines = new Set();
  const seen = { events: new Set(), cases: new Set(), cycles: new Set() };
  for (const name of names.sort()) {
    const match = STORE_FILE.exec(name);
    if (!match) {
      if (/^(events|cases|cycles)\..*\.jsonl$/.test(name) || /sync-conflict/i.test(name)) out.conflicts.push(name);
      continue;
    }
    const [, kind, machine] = match;
    machines.add(machine);
    const file = path.join(dir, name);
    out.files.push(file);
    let text;
    try { text = fs.readFileSync(file, "utf8"); } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    text.split("\n").forEach((line, index) => {
      if (!line.trim()) return;
      let entry;
      try { entry = JSON.parse(line); } catch { out.bad_lines.push({ file, line: index + 1 }); return; }
      if (validate(schemaFor(kind), entry).length) { out.bad_lines.push({ file, line: index + 1 }); return; }
      if (seen[kind].has(entry.id)) return;
      seen[kind].add(entry.id);
      out[kind].push(entry);
    });
  }
  const byAt = (a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0);
  out.events.sort(byAt);
  out.cases.sort(byAt);
  out.cycles.sort(byAt);
  out.machines = [...machines].sort();
  return out;
}

const writeEntries = (dir, kind, machineId, entries) => {
  if (!entries.length) return null;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = ownFile(dir, kind, machineId);
  for (const entry of entries) appendJsonl(file, entry);
  return file;
};

const hex16 = (text) => sha256Hex(text).slice(0, 16);
const isHoldout = (id) => Number.parseInt(sha256Hex(id).slice(0, 8), 16) % HOLDOUT_EVERY === 0;
const toIso = (value) => {
  const ms = typeof value === "number" ? value : Date.parse(value ?? "");
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};
const nowMs = (now) => { const value = now(); return value instanceof Date ? value.getTime() : Number(value); };
const clip = (text, max) => {
  const value = String(text ?? "");
  return value.length > max ? `${value.slice(0, max - 6)} [cut]` : value;
};
const nullableText = (value, max = 200) => (typeof value === "string" && value.trim() ? clip(value.trim(), max) : null);

/** A full situation from a partial one: the seven keys (unknown ones null), details kept, source set. */
export function situationFrom(partial = {}, { plugin = null, skill = null, source = "recorded" } = {}) {
  const situation = {
    plugin: PLUGIN_ID.test(partial.plugin ?? "") ? partial.plugin : (plugin && PLUGIN_ID.test(plugin) ? plugin : null),
    skill: SKILL_NAME.test(partial.skill ?? "") ? partial.skill : (skill && SKILL_NAME.test(skill) ? skill : null),
    product: nullableText(partial.product),
    audience: nullableText(partial.audience),
    purpose: nullableText(partial.purpose),
    surface: nullableText(partial.surface),
    stage: nullableText(partial.stage),
  };
  const details = {};
  for (const [key, value] of Object.entries(partial.details ?? {})) {
    if (/^[a-z][a-z0-9_]{0,30}$/.test(key) && Object.keys(details).length < 12 && value !== null && value !== undefined) details[key] = clip(typeof value === "string" ? value : JSON.stringify(value), 200);
  }
  for (const [key, value] of Object.entries(partial)) {
    if ([...SITUATION_KEYS, "details", "source"].includes(key) || value === null || value === undefined) continue;
    if (/^[a-z][a-z0-9_]{0,30}$/.test(key) && Object.keys(details).length < 12) details[key] = clip(typeof value === "string" ? value : JSON.stringify(value), 200);
  }
  if (Object.keys(details).length) situation.details = details;
  situation.source = source;
  return situation;
}

/** The parts of a situation that tell two situations apart (plugin and skill excluded): "product=x|surface=y", or "" when none is known. */
export function situationKey(situation) {
  return ["product", "audience", "purpose", "surface", "stage"]
    .filter((key) => situation?.[key])
    .map((key) => `${key}=${String(situation[key]).toLowerCase()}`)
    .join("|");
}

// ---------------------------------------------------------------------------
// record

const RECORD_KEYS = new Set(["plugin", "skill", "situation", "artifacts", "thread", "round", "note", "session", "cwd"]);
/** A situation part is a short label on one line: a few words, never draft text. */
export const LABEL_MAX_CHARS = 120;
/** Names that would carry what was shown rather than label it; refused inside a recorded situation. */
const CONTENT_NAMES = /^(content|contents|body|text|texts|draft|drafts|html|markdown|md|frame|frames|image|images|screenshot|transcript|prompt|prompts|words|message|messages|copy|output|raw|data|base64|excerpt|quote|quotes|paragraphs?|source_text|full_text)$/;

const refuseRecord = (message) => { throw new KitError("taste-record-invalid", `kit taste record keeps paths and hashes only: ${message}`, { exit: EXIT.usage }); };

/**
 * Checks a recorded situation and note hold labels, not content: every part is
 * a string, number or true/false of at most LABEL_MAX_CHARS on one line, its
 * name is a label name and not a content name (content, body, text, draft …),
 * and there are at most 12 parts besides the seven. Throws (exit 2) otherwise.
 */
function checkRecordLabels(input) {
  const situation = input.situation ?? {};
  if (typeof situation !== "object" || Array.isArray(situation)) refuseRecord("the situation is an object of short labels.");
  const label = (where, value) => {
    if (value === null || value === undefined || typeof value === "number" || typeof value === "boolean") return;
    if (typeof value !== "string") refuseRecord(`${where} is a short label, not ${Array.isArray(value) ? "a list" : "an object"}.`);
    if (/[\r\n]/.test(value) || value.length > LABEL_MAX_CHARS) refuseRecord(`${where} is ${value.length} characters${/[\r\n]/.test(value) ? " over several lines" : ""}; a situation part is a few words on one line, never draft text.`);
  };
  const name = (where, key) => {
    if (!/^[a-z][a-z0-9_]{0,30}$/.test(key)) refuseRecord(`${where} is not a label name (lower case letters, digits and _).`);
    if (CONTENT_NAMES.test(key)) refuseRecord(`${where} would hold content; name the artifact by path instead.`);
  };
  let extras = 0;
  for (const [key, value] of Object.entries(situation)) {
    if (key === "details") {
      if (value === null || value === undefined) continue;
      if (typeof value !== "object" || Array.isArray(value)) refuseRecord("situation.details is an object of short labels.");
      for (const [inner, innerValue] of Object.entries(value)) {
        name(`situation.details.${inner}`, inner);
        label(`situation.details.${inner}`, innerValue);
        extras += 1;
      }
      continue;
    }
    name(`situation.${key}`, key);
    label(`situation.${key}`, value);
    if (!SITUATION_KEYS.includes(key) && key !== "source") extras += 1;
  }
  if (extras > 12) refuseRecord(`the situation has ${extras} parts besides the seven; keep it to 12 short labels.`);
  if (input.note !== undefined && input.note !== null) {
    if (typeof input.note !== "string") refuseRecord("note is a short title.");
    if (/[\r\n]/.test(input.note) || input.note.length > 200) refuseRecord(`note is ${input.note.length} characters${/[\r\n]/.test(input.note) ? " over several lines" : ""}; it is a short title on one line, never content.`);
  }
}

const hashFileDefault = (file) => {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > 64 * 1024 * 1024) return null;
    return sha256Hex(fs.readFileSync(file));
  } catch { return null; }
};

/**
 * Records one showing. `input` may hold only plugin, skill, situation,
 * artifacts ([{ path, sha256?, kind? }] or paths), thread, round, note,
 * session ({ host, id }) and cwd; any other field (such as content or text)
 * is refused, and so is a situation part or note that is not a short label
 * (checkRecordLabels), so no draft or frame can slip into the store.
 * Returns the stored event.
 */
export function recordShown({ plugin: defaultPlugin, input, settings, env = process.env, now = () => new Date(), hashFile = hashFileDefault }) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new KitError("taste-record-invalid", "kit taste record reads one JSON object.", { exit: EXIT.usage });
  const extra = Object.keys(input).filter((key) => !RECORD_KEYS.has(key));
  if (extra.length) {
    throw new KitError("taste-record-invalid", `kit taste record keeps paths and hashes only; it does not take ${extra.join(", ")}. Name the artifact by path instead.`, { exit: EXIT.usage });
  }
  checkRecordLabels(input);
  const plugin = checkPlugin(input.plugin ?? defaultPlugin);
  const skill = input.skill ?? input.situation?.skill ?? null;
  const at = nowIso(now);
  const artifacts = (input.artifacts ?? []).slice(0, 50).map((item) => {
    const entry = typeof item === "string" ? { path: item } : item ?? {};
    const where = String(entry.path ?? "");
    return { path: where, sha256: entry.sha256 ?? (where && path.isAbsolute(where) ? hashFile(where) : null), kind: entry.kind ?? null };
  });
  const event = {
    schema: EVENT_SCHEMA,
    id: `TE-${hex16(`${plugin}|${at}|${JSON.stringify(artifacts)}|${input.thread ?? ""}|${crypto.randomBytes(8).toString("hex")}`)}`,
    kind: "shown",
    at,
    machine: settings.machine_id,
    plugin,
    skill: skill && SKILL_NAME.test(skill) ? skill : null,
    situation: situationFrom(input.situation ?? {}, { plugin, skill, source: "recorded" }),
    artifacts,
    thread: input.thread ?? null,
    round: input.round ?? null,
    note: input.note ?? null,
    session: input.session ?? null,
    cwd: input.cwd ?? null,
  };
  assertValid("taste-event", event);
  writeEntries(storeDir({ plugin, settings, env }), "events", settings.machine_id, [event]);
  return event;
}

// ---------------------------------------------------------------------------
// Verdicts.

const REASONS = Object.freeze([
  ["too-much-text", /\b(texty|too much text|too many words|wordy|verbose|eyebrows?|sub-?lines?|helper text|word salad)\b/],
  ["boring-generic", /\b(boring|bland|generic|plain|dull|flat|lifeless|template-?y|safe)\b/],
  ["kiddish", /\b(kiddish|childish|cartoon(ish|y)?|toy-?like)\b/],
  ["ai-look", /\b(ai[- ]?(look(ing)?|slop|generated|feel)|looks? (like )?ai|slop)\b/],
  ["poor-quality", /\b(junk|not good|no good|bad|terrible|awful|ugly|horrible|amateur(ish)?|cheap|weak|poor|crap|rubbish)\b/],
  ["cluttered", /\b(cluttered|busy|messy|crowded|noisy|too much going on)\b/],
  ["legibility", /\b(hard to read|unreadable|can'?t read|too small|tiny|contrast|legib\w*)\b/],
  ["too-long", /\b(too long|shorter|cut it down|lengthy|long-winded)\b/],
  ["colour", /\b(colou?rs?|palette|red|blue|green|dark mode|light mode)\b/],
  ["type", /\b(fonts?|typeface|typography|type size)\b/],
  ["layout", /\b(layout|spacing|alignment|aligned|padding|margins?|grid|hierarchy)\b/],
  ["wording", /\b(wording|tone|headline|copy|phrasing|sentence)\b/],
  ["broken", /\b(broken|doesn'?t work|does not work|not working|bug|crash(es|ed)?|error|fails?)\b/],
  ["motion", /\b(animation|motion|transition|janky|jank)\b/],
  ["misroute", /\b(wrong (plugin|skill)|should (go|have gone) to|not the right (plugin|skill))\b/],
]);

const REJECT = /\b(not good|no good|not great|bad|boring|kiddish|childish|junk|ugly|terrible|awful|horrible|bland|generic|texty|gimmicky|tacky|cringe(y)?|unconvincing|not convincing|don'?t like|do not like|dislike|hate (it|this|that)|rejected|reject(ing)?|nope|meh|worse|not happy|useless|amateur(ish)?|scrap (it|this|that)|start over|redo|not it|doesn'?t work|does not work|not working|looks? (like )?ai|ai[- ]?slop|slop|cheap|cluttered|(this|that|it)('s| is) wrong|(is|are|looks?) wrong)\b/;
const APPROVE_STRONG = /\b(approved?|looks (good|great|perfect)|love (it|this|that)|lgtm|ship it|perfect|excellent|brilliant|beautiful|great job|well done|this works|that works|works for me|accepted|go ahead)\b/;
const APPROVE_LEAD = /^(ok(ay)?|go|yes|yep|yeah|good|great|nice|fine|done|sure|cool|sounds good|right)\b[\s.!,]*$/;
const APPROVE_START = /^(ok(ay)?|go|yes|yep|yeah|good|great|nice|fine|sure|cool|approved?|perfect|excellent|love (it|this))\b/;
const CORRECT = /\b(change|make (it|this|that|them|the)|instead|should (be|have|say|look)|replace|remove|drop|cut|swap|move|tone down|tighten|simplify|less|more \w+|smaller|bigger|larger|shorter|longer|lighter|darker|bolder|softer|too \w+|rather|fix (the|it|this)|add (a|an|the|some)\b)/;
const NEW_WORK = /^(now|next|also|then|and now|let'?s (now|move|start|do)|can you (also|now)|please (also|now)|moving on|new task)\b/;
/** An approval-phrase gate ("APPROVE <PLUGIN> <token>") answers a safety hold, not a piece of work. */
const GATE_PHRASE = /^\s*APPROVE\s+[A-Z0-9][A-Z0-9-]*\s+\S+\s*$/;
/** Text relayed from another agent or session ("Controller: ...", "Codex review: ..."). */
const RELAYED = /^\s*[A-Z][A-Za-z]{1,20}(?: [A-Za-z]{1,20})?:\s/;
const REDIRECT_CUE = /\b(use|using|should (be|go|use|have used)|go(es)? to|hand (it|this|that) (to|over)|route(d)? (it|this|that)? ?to|switch to|instead|wrong (plugin|skill)|belongs (to|in)|move (it|this|that) to|via)\b/;

const QUESTION_START = /^(what|why|how|where|when|which|who|do you|is it|is this|is that|are you|are they|did you|does it|have you)\b/;
const isQuestion = (text) => /\?\s*$/.test(text) || QUESTION_START.test(text);

const lowerText = (text) => String(text ?? "").toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();

/** Reason tags for a verdict's words (the shared starting vocabulary; the taste-fit skill clusters on the words themselves). */
export function reasonTags(text) {
  const lower = lowerText(text);
  const tags = REASONS.filter(([, pattern]) => pattern.test(lower)).map(([tag]) => tag);
  return tags.length ? tags : ["unspecified"];
}

/**
 * The owner's turn read as a verdict on what was just shown, or null when it
 * is something else (a question, a new request, a brief, pasted material).
 *   { kind: approve|reject|correct|redirect, reasons, confidence, redirect_to }
 * `knownPlugins` are the plugin ids a redirect may name; `currentPlugin` is
 * the plugin whose output the turn follows.
 */
export function classifyVerdict(text, { knownPlugins = [], currentPlugin = null } = {}) {
  const raw = String(text ?? "");
  const bare = raw.replace(/^[\s`"'*>]+|[\s`"'*.]+$/g, "");
  if (!bare || raw.length > MAX_VERDICT_CHARS || GATE_PHRASE.test(bare) || RELAYED.test(bare)) return null;
  const lower = lowerText(raw);
  // Redirect: a short turn that names exactly one other known plugin, with a cue that it should do this work.
  // A turn naming several plugins is a new request ("use super-outer and super-writer for ..."), not a redirect.
  const named = [];
  for (const plugin of new Set([...knownPlugins, ...(currentPlugin ? [currentPlugin] : [])])) {
    if (!plugin) continue;
    const pattern = new RegExp(`(?:^|[^a-z0-9-])[/$]?(${plugin.replace(/[-]/g, "\\-")})(?::([a-z0-9]+(?:-[a-z0-9]+)*))?(?![a-z0-9-])`);
    const match = pattern.exec(lower);
    if (match) named.push({ plugin, skill: match[2] ?? null, before: lower.slice(Math.max(0, match.index - 40), match.index + 1) });
  }
  const asks = /\?\s*$/.test(lower) && !/^(can|could|would) you\b/.test(lower);
  if (named.length === 1 && named[0].plugin !== currentPlugin && !asks && lower.length <= 300 && REDIRECT_CUE.test(named[0].before)) {
    const also = reasonTags(lower).filter((tag) => tag !== "unspecified" && tag !== "misroute");
    return { kind: "redirect", reasons: ["misroute", ...also], confidence: "high", redirect_to: { plugin: named[0].plugin, skill: named[0].skill } };
  }
  if (/\bwrong (plugin|skill)\b|\bnot the right (plugin|skill)\b/.test(lower)) {
    return { kind: "redirect", reasons: ["misroute"], confidence: "medium", redirect_to: null };
  }
  // Reject words count only outside questions (DESIGN.md §17.3): "is this bad?" asks; "not good. why the eyebrows?" rejects.
  const statements = lower.split(/(?<=[.!?;])\s+/).filter((part) => !isQuestion(part)).join(" ");
  const rejects = REJECT.test(statements) && !/\bnot (bad|wrong)\b/.test(statements);
  const approvesStrong = APPROVE_STRONG.test(lower) && !/\bnot (approved?|perfect|great|good)\b/.test(lower);
  const corrects = CORRECT.test(lower);
  const polite = /^(can|could|would) you\b/.test(lower);
  const question = isQuestion(lower);
  if (rejects) return { kind: "reject", reasons: reasonTags(lower), confidence: lower.length <= 400 ? "high" : "medium", redirect_to: null };
  if (NEW_WORK.test(lower)) return null;
  // A question is not a verdict, except a change asked politely ("can you make it bigger?").
  if (question && !(polite && corrects)) return null;
  if (approvesStrong && !corrects) return { kind: "approve", reasons: [], confidence: "high", redirect_to: null };
  if (APPROVE_LEAD.test(lower)) return { kind: "approve", reasons: [], confidence: "medium", redirect_to: null };
  if (corrects && lower.length <= 600) {
    return { kind: "correct", reasons: reasonTags(lower), confidence: APPROVE_START.test(lower) || /\btoo \w+/.test(lower) ? "medium" : "low", redirect_to: null };
  }
  if (approvesStrong && lower.length <= 200) return { kind: "approve", reasons: [], confidence: "medium", redirect_to: null };
  return null;
}

// ---------------------------------------------------------------------------
// Session history: the two hosts' files, read into one turn list.

let movesCache = null;
const defaultMoves = () => {
  if (movesCache === null) movesCache = readJson(path.join(KIT_DIR, "moves.json"), { plugins: [], entries: [] }) ?? { plugins: [], entries: [] };
  return movesCache;
};

/**
 * Where a skill lives now, from the move manifest: a verdict on a skill before
 * it moved belongs to the plugin that holds it today. Standalone skill names
 * (no plugin) map through each entry's uninstall names.
 */
export function resolveSkill({ plugin = null, skill = null }, moves = defaultMoves()) {
  if (!skill) return { plugin, skill };
  for (const entry of moves?.entries ?? []) {
    if (!["move", "split", "merge"].includes(entry.action) || !entry.target?.plugin) continue;
    const name = entry.skill ?? entry.source?.skill;
    if (plugin && entry.source?.plugin === plugin && name === skill) return { plugin: entry.target.plugin, skill: entry.target.name ?? skill };
    if (!plugin && (name === skill || (entry.uninstall_names ?? []).includes(skill))) return { plugin: entry.target.plugin, skill: entry.target.name ?? skill };
  }
  return { plugin, skill };
}

/** Plugin ids the moves manifest knows (for redirect words). */
export function knownPluginIds(moves = defaultMoves()) {
  return [...new Set([...(moves?.plugins ?? []).map((entry) => entry?.id).filter(Boolean), ...(moves?.retired_plugins ?? [])])];
}

const splitSkill = (value) => {
  const text = String(value ?? "");
  if (!text) return { plugin: null, skill: null };
  const at = text.indexOf(":");
  if (at > 0) {
    const plugin = text.slice(0, at);
    const skill = text.slice(at + 1);
    return { plugin: PLUGIN_ID.test(plugin) ? plugin : null, skill: SKILL_NAME.test(skill) ? skill : null };
  }
  return { plugin: null, skill: SKILL_NAME.test(text) ? text : null };
};

const INJECTED = /^\s*(<[a-z][a-z0-9_-]*[\s>]|\[request interrupted|\[workflow harness|caveat:|# agents\.md instructions|base directory for this skill:)/i;
const SKILL_READ = /plugins\/cache\/[^"'\s/\\]+\/([a-z0-9]+(?:-[a-z0-9]+)*)\/[^"'\s/\\]+\/skills\/([a-z0-9]+(?:-[a-z0-9]+)*)\/SKILL\.md/;
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

const textOf = (content) => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((block) => block && (block.type === "text" || block.type === "Text" || block.type === "input_text" || block.type === "output_text") && typeof block.text === "string").map((block) => block.text).join("\n");
};

const NO_SKILL = Object.freeze({ plugin: null, skill: null, credit_until: null });

/**
 * Which skill the output at a moment is credited to, when the host does not
 * mark its lines (Codex, an older Claude Code). A skill loaded once must never
 * take every later verdict in the session: a load (a Skill call, a SKILL.md
 * read) is credited until the owner's next turn, whose verdict still counts,
 * and for at most PAIR_WINDOW_MS after the load. `at(ms)` gives
 * { plugin, skill, credit_until }: credit_until is the last moment a verdict on
 * that output still credits the skill (null when the load has no timestamp).
 */
function skillCredit() {
  let loaded = null;
  return {
    load(found, at) { loaded = found?.plugin || found?.skill ? { plugin: found.plugin ?? null, skill: found.skill ?? null, at } : null; },
    at(at) {
      if (loaded && Number.isFinite(loaded.at) && Number.isFinite(at) && at - loaded.at > PAIR_WINDOW_MS) loaded = null;
      if (!loaded) return NO_SKILL;
      return { plugin: loaded.plugin, skill: loaded.skill, credit_until: Number.isFinite(loaded.at) ? loaded.at + PAIR_WINDOW_MS : null };
    },
    ownerTurn() { loaded = null; },
  };
}

/** True for a Claude Code assistant line the host marked with the skill in use (attributionSkill / attributionPlugin). */
const claudeMarked = (raw) => {
  if (!raw.includes('"attributionSkill"') && !raw.includes('"attributionPlugin"')) return false;
  try {
    const line = JSON.parse(raw);
    return line?.type === "assistant" && !line.isSidechain && Boolean(line.attributionSkill || line.attributionPlugin);
  } catch { return false; }
};

/** The skill the host marked one assistant line with, through the move manifest; no mark is no skill. */
const claudeMark = (line, moves) => {
  if (!line.attributionSkill && !line.attributionPlugin) return NO_SKILL;
  const parts = splitSkill(line.attributionSkill);
  const found = resolveSkill({ plugin: parts.plugin ?? (PLUGIN_ID.test(line.attributionPlugin ?? "") ? line.attributionPlugin : null), skill: parts.skill }, moves);
  return { plugin: found.plugin, skill: found.skill, credit_until: null };
};

/** True when a Claude Code user line is a person typing (not a hook, a tool result, a subagent, another session or a notification). */
function claudeOwnerLine(line) {
  if (line.type !== "user" || line.isSidechain || line.isMeta) return false;
  const origin = line.origin?.kind ?? line.turnOrigin ?? null;
  if (origin !== null && origin !== "human") return false;
  if (origin === null && ["sdk", "system"].includes(line.promptSource)) return false;
  const content = line.message?.content;
  if (Array.isArray(content) && content.some((block) => block?.type === "tool_result")) return false;
  const text = textOf(content);
  return Boolean(text.trim()) && !INJECTED.test(text);
}

/**
 * Turns from one Claude Code session file (DESIGN.md §17.3):
 *   [{ host: "claude", session, file, id, at, role: "owner"|"assistant", text, cwd, plugin, skill, artifacts, credit_until? }]
 * `plugin`/`skill` on an assistant turn is the skill its output is credited to
 * (on an owner turn, the one credited when the owner spoke):
 *   - when any assistant line in the file carries the host's own mark
 *     (attributionSkill / attributionPlugin), each line is credited to its own
 *     mark and an unmarked line to no skill;
 *   - otherwise (an older host) a Skill call is credited until the owner's next
 *     turn and for at most PAIR_WINDOW_MS (skillCredit); `credit_until` says
 *     how late a verdict may still credit it.
 */
export function parseClaudeSession(text, { file = null, moves } = {}) {
  const rows = String(text).split("\n");
  const marked = rows.some(claudeMarked);
  const credit = skillCredit();
  const turns = [];
  let current = NO_SKILL;
  let artifacts = [];
  let session = null;
  for (const raw of rows) {
    if (!raw.trim()) continue;
    let line;
    try { line = JSON.parse(raw); } catch { continue; }
    session ??= line.sessionId ?? null;
    const at = Date.parse(line.timestamp ?? "");
    if (line.type === "assistant" && !line.isSidechain) {
      const blocks = Array.isArray(line.message?.content) ? line.message.content : [];
      for (const block of blocks) {
        if (block?.type !== "tool_use") continue;
        if (!marked && block.name === "Skill" && typeof block.input?.skill === "string") credit.load(resolveSkill(splitSkill(block.input.skill), moves), at);
        if (WRITE_TOOLS.has(block.name)) {
          const target = block.input?.file_path ?? block.input?.notebook_path;
          if (typeof target === "string" && target) artifacts.push(target);
        }
      }
      current = marked ? claudeMark(line, moves) : credit.at(at);
      const said = textOf(blocks);
      if (said.trim()) {
        turns.push({ host: "claude", session: line.sessionId ?? session, file, id: line.uuid ?? null, at, role: "assistant", text: said, cwd: line.cwd ?? null, ...current, artifacts: [...new Set(artifacts)] });
      }
      continue;
    }
    if (claudeOwnerLine(line)) {
      const credited = marked ? current : credit.at(at);
      turns.push({ host: "claude", session: line.sessionId ?? session, file, id: line.uuid ?? null, at, role: "owner", text: textOf(line.message?.content), cwd: line.cwd ?? null, plugin: credited.plugin, skill: credited.skill, artifacts: [] });
      credit.ownerTurn();
      artifacts = [];
    }
  }
  return turns;
}

/** True for a Codex session a person drove (Codex app or CLI), false for exec runs and subagents. */
function codexInteractive(meta) {
  const source = meta?.source;
  if (source && typeof source === "object") return false;
  return !["exec", "subagent", "mcp"].includes(String(source ?? ""));
}

/**
 * Turns from one Codex session file (rollout-*.jsonl), both the item_completed
 * shape (0.16x) and the older user_message / agent_message events. A session
 * started by `codex exec` or as a subagent has no owner turns and returns [].
 * Codex does not mark its lines with the skill in use, so a SKILL.md read is
 * credited until the owner's next turn and for at most PAIR_WINDOW_MS
 * (skillCredit), never for the rest of the session.
 */
export function parseCodexSession(text, { file = null, moves } = {}) {
  const turns = [];
  const credit = skillCredit();
  let artifacts = [];
  let session = null;
  let cwd = null;
  let interactive = true;
  for (const raw of String(text).split("\n")) {
    if (!raw.trim()) continue;
    let line;
    try { line = JSON.parse(raw); } catch { continue; }
    const at = Date.parse(line.timestamp ?? "");
    const payload = line.payload ?? {};
    if (line.type === "session_meta") {
      session = payload.id ?? payload.session_id ?? session;
      cwd = payload.cwd ?? cwd;
      interactive = codexInteractive(payload);
      if (!interactive) return [];
      continue;
    }
    if (line.type === "turn_context" && typeof payload.cwd === "string") cwd = payload.cwd;
    const item = line.type === "event_msg" && payload.type === "item_completed" ? payload.item ?? {} : null;
    let ownerText = null;
    let agentText = null;
    let id = null;
    if (item?.type === "UserMessage") { ownerText = textOf(item.content); id = item.id ?? null; }
    else if (item?.type === "AgentMessage") { agentText = textOf(item.content); id = item.id ?? null; }
    else if (line.type === "event_msg" && payload.type === "user_message") { ownerText = String(payload.message ?? ""); id = `${line.timestamp ?? ""}`; }
    else if (line.type === "event_msg" && payload.type === "agent_message") { agentText = String(payload.message ?? ""); id = `${line.timestamp ?? ""}`; }
    if (ownerText !== null) {
      if (ownerText.trim() && !INJECTED.test(ownerText)) {
        const credited = credit.at(at);
        turns.push({ host: "codex", session, file, id, at, role: "owner", text: ownerText, cwd, plugin: credited.plugin, skill: credited.skill, artifacts: [] });
        credit.ownerTurn();
        artifacts = [];
      }
      continue;
    }
    // Anything else the agent did: a skill read loads a skill (serialise and search, so either shape works).
    const read = SKILL_READ.exec(raw);
    if (read) credit.load(resolveSkill({ plugin: read[1], skill: read[2] }, moves), at);
    if (item?.type === "FileChange") {
      const found = JSON.stringify(item).match(/"(\/[^"]{1,1023})"/g) ?? [];
      for (const quoted of found) artifacts.push(quoted.slice(1, -1));
    }
    if (agentText !== null && agentText.trim()) {
      turns.push({ host: "codex", session, file, id, at, role: "assistant", text: agentText, cwd, ...credit.at(at), artifacts: [...new Set(artifacts)] });
    }
  }
  return turns;
}

const walkFiles = (root, accept, { skipDir = () => false } = {}) => {
  const out = [];
  const visit = (dir, depth) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (depth < 6 && !skipDir(entry.name, depth)) visit(full, depth + 1); }
      else if (entry.isFile() && accept(entry.name, depth)) out.push(full);
    }
  };
  visit(root, 0);
  return out.sort();
};

/**
 * Session files modified at or after `since`:
 *   Claude Code: <claudeProfile>/projects/<folder>/*.jsonl (top level only; subagent transcripts are skipped)
 *   Codex:       <codexHome>/sessions/** /rollout-*.jsonl and <codexHome>/archived_sessions/** /rollout-*.jsonl
 */
export function sessionFiles({ claudeProfile, codexHome, hosts = ["claude", "codex"], since = 0, env = process.env }) {
  const files = [];
  const fresh = (file) => { try { const stat = fs.statSync(file); return stat.mtimeMs >= since ? stat.size : -1; } catch { return -1; } };
  if (hosts.includes("claude") && claudeProfile) {
    refuseRealHome(claudeProfile, env, "Claude Code session folder");
    for (const file of walkFiles(path.join(claudeProfile, "projects"), (name, depth) => depth === 1 && name.endsWith(".jsonl"), { skipDir: (name, depth) => depth >= 1 })) {
      const size = fresh(file);
      if (size >= 0) files.push({ host: "claude", file, size });
    }
  }
  if (hosts.includes("codex") && codexHome) {
    refuseRealHome(codexHome, env, "Codex session folder");
    for (const folder of ["sessions", "archived_sessions"]) {
      for (const file of walkFiles(path.join(codexHome, folder), (name) => /^rollout-.*\.jsonl$/.test(name))) {
        const size = fresh(file);
        if (size >= 0) files.push({ host: "codex", file, size });
      }
    }
  }
  return files;
}

// ---------------------------------------------------------------------------
// The product a session folder belongs to.

const gitDefault = (args, cwd) => {
  try {
    const out = execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 });
    return out.trim() || null;
  } catch { return null; }
};

const PRODUCT_NAME = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,99}$/;

/** The last part of a remote's address, without ".git" (never the host, the owner or any credential in it). */
export function repoNameFromRemote(url) {
  const last = String(url ?? "").trim().replace(/[/\\]+$/, "").split(/[/\\:]/).pop() ?? "";
  const name = last.replace(/\.git$/i, "");
  return PRODUCT_NAME.test(name) ? name : null;
}

/** A folder inside a host's own worktree layout (<repo>/.claude/worktrees/<name>, <repo>/.worktrees/<name>) names its repository. */
const folderProduct = (cwd) => {
  const parts = path.resolve(cwd).split(path.sep).filter(Boolean);
  for (let index = parts.length - 2; index >= 1; index -= 1) {
    if (parts[index] === "worktrees" && parts[index - 1] === ".claude" && index >= 2) return parts[index - 2];
    if (parts[index] === ".worktrees") return parts[index - 1];
  }
  return parts[parts.length - 1] ?? null;
};

/**
 * A resolver from a session's folder to the product the work is for (DESIGN.md
 * §17.1, inferred situations): the repository's name, from its origin remote,
 * else the folder of its main checkout, so two checkouts or worktrees of one
 * product are one product. A folder outside any repository, or one that is
 * gone, is named by itself (a host's worktree folder by its repository).
 * Cached per folder. With HARNESS_KIT_TEST=1, git is never asked about a
 * folder inside the real home.
 */
export function productResolver({ git = gitDefault, env = process.env } = {}) {
  const cache = new Map();
  const resolve = (cwd) => {
    if (!fs.existsSync(cwd)) return folderProduct(cwd);
    try { refuseRealHome(cwd, env, "session folder"); } catch { return folderProduct(cwd); }
    const remote = repoNameFromRemote(git(["config", "--local", "--get", "remote.origin.url"], cwd));
    if (remote) return remote;
    const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"], cwd);
    if (common) {
      const dir = path.resolve(cwd, common);
      const base = path.basename(dir);
      const name = base === ".git" ? path.basename(path.dirname(dir)) : base.replace(/\.git$/i, "");
      if (name) return name;
    }
    return folderProduct(cwd);
  };
  return (cwd) => {
    if (typeof cwd !== "string" || !cwd) return null;
    if (!cache.has(cwd)) cache.set(cwd, resolve(cwd));
    return cache.get(cwd);
  };
}

// ---------------------------------------------------------------------------
// Cases from turns.

const pairEvent = ({ events, plugin, at, session, cwd, previousOwnerAt }) => {
  let best = null;
  for (const event of events) {
    if (event.plugin !== plugin) continue;
    const eventAt = Date.parse(event.at);
    if (!Number.isFinite(eventAt) || eventAt > at + 60_000 || at - eventAt > PAIR_WINDOW_MS) continue;
    const sameSession = Boolean(session && event.session?.id && event.session.id === session);
    if (!sameSession && Number.isFinite(previousOwnerAt) && eventAt < previousOwnerAt - 60_000) continue;
    const score = (sameSession ? 4 : 0) + (cwd && event.cwd === cwd ? 2 : 0);
    if (!best || score > best.score || (score === best.score && eventAt > best.at)) best = { event, score, at: eventAt };
  }
  return best?.event ?? null;
};

/**
 * Situated verdict cases from one session's turns. Returns
 *   { cases, counts: { owner_turns, verdicts, not_verdict, answers, no_output_before, unattributed, other_plugins: {}, outside_window } }
 * Only owner turns inside [since, until) count; earlier turns still give context.
 * A verdict on output from no skill, or later than the output's `credit_until`
 * (an unmarked skill load more than PAIR_WINDOW_MS earlier), is counted as
 * unattributed and never credited.
 * `productOf` names the product of a turn's folder for an inferred situation (default: productResolver()).
 */
export function casesFromTurns(turns, { events = [], targets = null, knownPlugins = [], since = 0, until = Infinity, machineId, harvestedAt, productOf = productResolver() }) {
  const counts = { owner_turns: 0, verdicts: 0, not_verdict: 0, answers: 0, no_output_before: 0, unattributed: 0, other_plugins: {}, outside_window: 0 };
  const cases = [];
  let lastAssistant = null;
  let previousOwnerAt = Number.NaN;
  for (const turn of turns) {
    if (turn.role === "assistant") { lastAssistant = turn; continue; }
    const output = lastAssistant;
    lastAssistant = null;
    const ownerAt = previousOwnerAt;
    previousOwnerAt = turn.at;
    if (!(turn.at >= since && turn.at < until)) { counts.outside_window += 1; continue; }
    counts.owner_turns += 1;
    if (!output) { counts.no_output_before += 1; continue; }
    const lapsed = Number.isFinite(output.credit_until) && Number.isFinite(turn.at) && turn.at > output.credit_until;
    const plugin = lapsed ? null : output.plugin ?? null;
    const skill = lapsed ? null : output.skill ?? null;
    const verdict = classifyVerdict(turn.text, { knownPlugins: [...new Set([...knownPlugins, ...(plugin ? [plugin] : [])])], currentPlugin: plugin });
    if (!verdict) { counts.not_verdict += 1; continue; }
    // A change request right after the assistant asked a question is an answer to that question, not a verdict.
    if (verdict.kind === "correct" && /\?/.test(String(output.text).slice(-400))) { counts.answers += 1; continue; }
    if (!plugin) { counts.unattributed += 1; continue; }
    if (targets && !targets.includes(plugin)) { counts.other_plugins[plugin] = (counts.other_plugins[plugin] ?? 0) + 1; continue; }
    counts.verdicts += 1;
    const id = `TC-${hex16(`${turn.host}|${turn.session ?? turn.file}|${turn.id ?? turn.at}`)}`;
    const event = pairEvent({ events, plugin, at: turn.at, session: turn.session, cwd: turn.cwd, previousOwnerAt: ownerAt });
    const situation = event
      ? { ...event.situation, plugin: event.situation.plugin ?? plugin, skill: event.situation.skill ?? skill, source: "recorded" }
      : situationFrom({ product: productOf(turn.cwd) }, { plugin, skill, source: "inferred" });
    const entry = {
      schema: CASE_SCHEMA,
      id,
      kind: "verdict",
      plugin,
      skill: skill ?? null,
      situation,
      verdict: { ...verdict, words: clip(redact(turn.text), MAX_WORDS) },
      shown: event
        ? { paired: "event", event_id: event.id, artifacts: event.artifacts, assistant_turn: output.id ? String(output.id).slice(0, 120) : null, output_sha256: sha256Hex(output.text), summary: null }
        : { paired: "assistant-output", event_id: null, artifacts: output.artifacts.slice(0, 50).map((where) => ({ path: String(where).slice(0, 1024), sha256: null })), assistant_turn: output.id ? String(output.id).slice(0, 120) : null, output_sha256: sha256Hex(output.text), summary: null },
      source: {
        kind: turn.host === "claude" ? "claude-session" : "codex-session", host: turn.host, session: turn.session ? String(turn.session).slice(0, 120) : null,
        file: turn.file ? String(turn.file).slice(0, 1024) : null, turn: turn.id ? String(turn.id).slice(0, 120) : null, cwd: turn.cwd ? String(turn.cwd).slice(0, 1024) : null, set: null, set_id: null,
      },
      thread: event?.thread ? `${plugin}:${event.thread}` : `${turn.host}:${turn.session ?? path.basename(turn.file ?? "")}:${plugin}:${skill ?? "-"}`,
      at: new Date(turn.at).toISOString(),
      harvested_at: harvestedAt,
      machine: machineId,
      holdout: isHoldout(id),
    };
    cases.push(entry);
  }
  return { cases, counts };
}

// ---------------------------------------------------------------------------
// harvest

export const HARVEST_STATE_SCHEMA = "harness-kit/taste-harvest-state@2";

export function harvestStatePath(env = process.env) {
  return path.join(kitDataDir(env), "taste", "harvest.json");
}

/**
 * The harvest state, one window per plugin:
 *   { schema, machine, last_run_at, plugins: { <id>: { last_run_at, last_since, last_until } } }
 * A plugin harvested for the first time has no entry, so it gets the first
 * window of its own, whatever other plugins were harvested before it.
 */
export function readHarvestState(env = process.env) {
  const state = readJson(harvestStatePath(env), null);
  if (!state || typeof state !== "object" || Array.isArray(state)) return { plugins: {} };
  const plugins = state.plugins && typeof state.plugins === "object" && !Array.isArray(state.plugins) ? state.plugins : {};
  return { ...state, plugins };
}

/**
 * Where one plugin's default window starts: a day before its own last harvest
 * ended, else the first window (16 days). A version-1 state file kept one end
 * for every plugin, so it can never shorten a plugin's first window; it only
 * reaches further back when that harvest is older.
 */
export function harvestStart({ state, plugin, end }) {
  const first = end - FIRST_WINDOW_DAYS * DAY_MS;
  const own = Date.parse(state?.plugins?.[plugin]?.last_until ?? "");
  if (Number.isFinite(own)) return own - OVERLAP_DAYS * DAY_MS;
  const shared = Date.parse(state?.last_until ?? "");
  return Number.isFinite(shared) ? Math.min(first, shared - OVERLAP_DAYS * DAY_MS) : first;
}

const mergeCounts = (into, from) => {
  for (const [key, value] of Object.entries(from)) {
    if (typeof value === "number") into[key] = (into[key] ?? 0) + value;
    else for (const [plugin, count] of Object.entries(value)) { into[key] ??= {}; into[key][plugin] = (into[key][plugin] ?? 0) + count; }
  }
};

/**
 * Reads session history for a window and writes new situated cases into each
 * target plugin's store. Re-running a window adds nothing (stable ids).
 *   targets       plugin ids whose stores receive cases
 *   since, until  ms or ISO; default for each plugin: from a day before its own last harvest ended (its first
 *                 harvest: the last 16 days) to now. Several plugins are read together from the earliest start;
 *                 a case already stored is never written again, so reading further back only fills gaps.
 *   roots         { claudeProfile, codexHome } (default: <home>/.claude and <home>/.codex, or CLAUDE_CONFIG_DIR / CODEX_HOME)
 *   dryRun        read and count, write nothing (no cases, no state, no backup)
 * Returns { window, windows: { plugin: { since, until } }, files, counts, added: { plugin: n }, already: n,
 *           errors: [{ file, reason }], dry_run, backup }.
 */
export async function harvest({
  targets, machine = {}, env = process.env, home, since, until, dryRun = false, roots = {}, hosts = ["claude", "codex"],
  now = () => new Date(), moves = defaultMoves(), probes = {}, log = () => {},
}) {
  if (!Array.isArray(targets) || !targets.length) throw new KitError("taste-no-targets", "kit taste harvest needs at least one plugin.", { exit: EXIT.usage });
  targets.forEach(checkPlugin);
  const settings = tasteSettings(machine, probes);
  const homeDir = home ?? env.HOME ?? os.homedir();
  const claudeProfile = roots.claudeProfile ?? (env.CLAUDE_CONFIG_DIR || path.join(homeDir, ".claude"));
  const codexHome = roots.codexHome ?? (env.CODEX_HOME || path.join(homeDir, ".codex"));
  const statePath = harvestStatePath(env);
  const state = readHarvestState(env);
  const end = until !== undefined && until !== null ? (typeof until === "number" ? until : Date.parse(until)) : nowMs(now);
  const given = since !== undefined && since !== null ? (typeof since === "number" ? since : Date.parse(since)) : null;
  const starts = Object.fromEntries(targets.map((plugin) => [plugin, given ?? harvestStart({ state, plugin, end })]));
  const start = Math.min(...Object.values(starts));
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) throw new KitError("taste-bad-window", "The harvest window must start before it ends.", { exit: EXIT.usage });

  const stores = Object.fromEntries(targets.map((plugin) => [plugin, readStore({ plugin, settings, env })]));
  const events = Object.values(stores).flatMap((store) => store.events);
  const knownPlugins = [...new Set([...knownPluginIds(moves), ...targets])];
  const harvestedAt = new Date(end).toISOString();
  const counts = { owner_turns: 0, verdicts: 0, not_verdict: 0, answers: 0, no_output_before: 0, unattributed: 0, other_plugins: {}, outside_window: 0 };
  const errors = [];
  const fresh = new Map();
  const productOf = productResolver({ git: probes.git, env });
  const files = sessionFiles({ claudeProfile, codexHome, hosts, since: start, env });
  const fileCounts = { claude: 0, codex: 0, skipped_large: 0 };
  for (const { host, file, size } of files) {
    if (size > MAX_SESSION_BYTES) { fileCounts.skipped_large += 1; continue; }
    fileCounts[host] += 1;
    let turns;
    try {
      const text = fs.readFileSync(file, "utf8");
      turns = host === "claude" ? parseClaudeSession(text, { file, moves }) : parseCodexSession(text, { file, moves });
    } catch (error) {
      errors.push({ file, reason: String(error?.code ?? error?.message ?? error).slice(0, 200) });
      continue;
    }
    const built = casesFromTurns(turns, { events, targets, knownPlugins, since: start, until: end, machineId: settings.machine_id, harvestedAt, productOf });
    mergeCounts(counts, built.counts);
    for (const entry of built.cases) if (!fresh.has(entry.id)) fresh.set(entry.id, entry);
  }
  const added = Object.fromEntries(targets.map((plugin) => [plugin, 0]));
  let already = 0;
  const toWrite = Object.fromEntries(targets.map((plugin) => [plugin, []]));
  for (const entry of fresh.values()) {
    if (stores[entry.plugin].cases.some((existing) => existing.id === entry.id)) { already += 1; continue; }
    assertValid("taste-case", entry);
    toWrite[entry.plugin].push(entry);
    added[entry.plugin] += 1;
  }
  const backup = {};
  if (!dryRun) {
    for (const plugin of targets) writeEntries(stores[plugin].dir, "cases", settings.machine_id, toWrite[plugin]);
    const ranAt = nowIso(now);
    const plugins = { ...state.plugins };
    for (const plugin of targets) {
      // A backfill of an older window never moves a plugin's end back.
      const before = Date.parse(plugins[plugin]?.last_until ?? "");
      const lastUntil = Number.isFinite(before) && before > end ? plugins[plugin].last_until : harvestedAt;
      plugins[plugin] = { last_run_at: ranAt, last_since: new Date(starts[plugin]).toISOString(), last_until: lastUntil };
    }
    writeJsonAtomic(statePath, { schema: HARVEST_STATE_SCHEMA, machine: settings.machine_id, last_run_at: ranAt, plugins });
    for (const plugin of targets) backup[plugin] = await backupPlugin({ plugin, settings, env, probes, log });
  }
  return {
    window: { since: new Date(start).toISOString(), until: harvestedAt },
    windows: Object.fromEntries(targets.map((plugin) => [plugin, { since: new Date(starts[plugin]).toISOString(), until: harvestedAt }])),
    files: fileCounts, counts, added, already, errors, dry_run: Boolean(dryRun), backup,
  };
}

/** Runs the optional encrypted backup for one plugin's files from this machine. Never throws: a failure comes back as { error }. */
export async function backupPlugin({ plugin, settings, env = process.env, probes = {}, log = () => {} }) {
  try {
    const backupModule = probes.backupModule ?? await import("./taste-backup.mjs");
    if (!backupModule.backupEnabled(settings)) return { enabled: false };
    const dir = storeDir({ plugin, settings, env });
    const files = ["events", "cases", "cycles"].map((kind) => ownFile(dir, kind, settings.machine_id));
    return await backupModule.backupStore({ plugin, files, settings, statePath: path.join(kitDataDir(env), "taste", `backup-${plugin}.json`), probes: probes.backup ?? {} });
  } catch (error) {
    const message = `${plugin}: the taste backup did not run (${error?.code ?? "error"}): ${String(error?.message ?? error).slice(0, 200)}`;
    log(message);
    return { enabled: true, error: message };
  }
}

// ---------------------------------------------------------------------------
// report

const median = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const round2 = (value) => (value === null ? null : Math.round(value * 100) / 100);

/** Verdict cases grouped into threads: one piece across its rounds. A thread ends at an approval or after a day's gap. */
export function threadsOf(cases) {
  const byKey = new Map();
  for (const entry of cases.filter((item) => item.kind === "verdict").sort((a, b) => (a.at < b.at ? -1 : 1))) {
    const key = entry.thread ?? entry.id;
    const list = byKey.get(key) ?? [];
    const current = list[list.length - 1];
    const lastAt = current ? Date.parse(current[current.length - 1].at) : 0;
    if (!current || current[current.length - 1].verdict.kind === "approve" || Date.parse(entry.at) - lastAt > DAY_MS) list.push([entry]);
    else current.push(entry);
    byKey.set(key, list);
  }
  return [...byKey.values()].flat();
}

/**
 * Lessons from rejections and corrections, by reason. A lesson stays scoped
 * to its situation until it recurs in two or more different known situations;
 * then it is a plugin-wide candidate. A case whose situation is unknown is
 * counted (unknown_situation) but never makes a second situation, so unknown
 * cases alone can never make a lesson plugin-wide. Untagged words are left to
 * the skill.
 *   [{ plugin, reason, count, scope: plugin|situation, scoped_to, situations, unknown_situation, case_ids }]
 * scoped_to is null for a plugin-wide lesson and for one seen only in unknown situations.
 */
export function lessons(cases) {
  const groups = new Map();
  for (const entry of cases) {
    if (entry.kind !== "verdict" || !["reject", "correct"].includes(entry.verdict.kind)) continue;
    for (const reason of entry.verdict.reasons) {
      if (reason === "unspecified") continue;
      const key = `${entry.plugin}|${reason}`;
      const group = groups.get(key) ?? { plugin: entry.plugin, reason, count: 0, situations: new Set(), unknown: 0, case_ids: [] };
      group.count += 1;
      const situation = situationKey(entry.situation);
      if (situation) group.situations.add(situation);
      else group.unknown += 1;
      group.case_ids.push(entry.id);
      groups.set(key, group);
    }
  }
  return [...groups.values()]
    .map((group) => {
      const situations = [...group.situations].sort();
      const general = situations.length >= 2;
      return {
        plugin: group.plugin, reason: group.reason, count: group.count, scope: general ? "plugin" : "situation",
        scoped_to: general ? null : situations[0] ?? null, situations, unknown_situation: group.unknown, case_ids: group.case_ids,
      };
    })
    .sort((a, b) => b.count - a.count || (a.reason < b.reason ? -1 : 1));
}

/**
 * Runtime metrics for one plugin's store over a window:
 *   first_showing_acceptance  approved threads at their first verdict / threads
 *   rounds_to_approval        { mean, median, approved_threads }
 *   rejection_reasons         [{ reason, count, examples }]  (reject and correct)
 *   misroutes                 [{ to, count, examples }]       (redirects to another plugin or skill)
 * `split`: all (default), train (not holdout) or holdout.
 */
export function tasteReport({ plugin, store, since = null, until = null, split = "all" }) {
  const from = since ? Date.parse(since) : -Infinity;
  const to = until ? Date.parse(until) : Infinity;
  const inWindow = store.cases.filter((entry) => {
    const at = Date.parse(entry.at);
    if (!(at >= from && at < to)) return false;
    if (split === "train") return !entry.holdout;
    if (split === "holdout") return entry.holdout;
    return true;
  });
  const verdicts = inWindow.filter((entry) => entry.kind === "verdict");
  const byKind = Object.fromEntries(VERDICT_KINDS.map((kind) => [kind, verdicts.filter((entry) => entry.verdict.kind === kind).length]));
  const threads = threadsOf(verdicts).filter((thread) => thread.some((entry) => entry.verdict.kind !== "redirect"));
  const approvedAt = threads.map((thread) => thread.findIndex((entry) => entry.verdict.kind === "approve")).filter((index) => index >= 0).map((index) => index + 1);
  const firstApproved = threads.filter((thread) => thread[0].verdict.kind === "approve").length;
  const reasons = new Map();
  for (const entry of verdicts.filter((item) => ["reject", "correct"].includes(item.verdict.kind))) {
    for (const reason of entry.verdict.reasons) {
      const row = reasons.get(reason) ?? { reason, count: 0, examples: [] };
      row.count += 1;
      if (row.examples.length < 3 && entry.verdict.words) row.examples.push(clip(entry.verdict.words.replace(/\s+/g, " "), 140));
      reasons.set(reason, row);
    }
  }
  const misroutes = new Map();
  for (const entry of verdicts.filter((item) => item.verdict.kind === "redirect")) {
    const to = entry.verdict.redirect_to ? `${entry.verdict.redirect_to.plugin}${entry.verdict.redirect_to.skill ? `:${entry.verdict.redirect_to.skill}` : ""}` : "another plugin (not named)";
    const row = misroutes.get(to) ?? { to, from_skill: new Set(), count: 0, examples: [] };
    row.count += 1;
    if (entry.skill) row.from_skill.add(entry.skill);
    if (row.examples.length < 3 && entry.verdict.words) row.examples.push(clip(entry.verdict.words.replace(/\s+/g, " "), 140));
    misroutes.set(to, row);
  }
  const bySurface = {};
  for (const thread of threads) {
    const surface = thread[0].situation?.surface ?? "unknown";
    bySurface[surface] ??= { threads: 0, first_showing_approved: 0 };
    bySurface[surface].threads += 1;
    if (thread[0].verdict.kind === "approve") bySurface[surface].first_showing_approved += 1;
  }
  return {
    plugin,
    window: { since: since ?? null, until: until ?? null },
    split,
    cases: inWindow.length,
    verdicts: verdicts.length,
    routes: inWindow.filter((entry) => entry.kind === "route").length,
    holdout: inWindow.filter((entry) => entry.holdout).length,
    by_verdict: byKind,
    threads: threads.length,
    first_showing_acceptance: threads.length ? round2(firstApproved / threads.length) : null,
    rounds_to_approval: { mean: approvedAt.length ? round2(approvedAt.reduce((sum, value) => sum + value, 0) / approvedAt.length) : null, median: median(approvedAt), approved_threads: approvedAt.length },
    rejection_reasons: [...reasons.values()].sort((a, b) => b.count - a.count),
    misroutes: [...misroutes.values()].map((row) => ({ ...row, from_skill: [...row.from_skill].sort() })).sort((a, b) => b.count - a.count),
    by_surface: bySurface,
    lessons: lessons(verdicts),
  };
}

// ---------------------------------------------------------------------------
// Cadence, status, cycles.

const addDays = (ms, days) => ms + days * DAY_MS;

/**
 * When the next upgrade cycle is due (decision of 11 Dec: two cycles 15 days
 * apart, then monthly; the numbers come from the machine config):
 *   { start, cycles_done, last_cycle_at, interval_days, next_due, due, new_cases }
 * start is cadence.start, else the store's first entry; with neither, nothing is due.
 */
export function cadenceStatus({ store, settings, now = () => new Date() }) {
  const cadence = settings?.cadence ?? DEFAULT_CADENCE;
  const first = [...store.events, ...store.cases].map((entry) => Date.parse(entry.harvested_at ?? entry.at)).filter(Number.isFinite).sort((a, b) => a - b)[0];
  const startMs = cadence.start ? Date.parse(cadence.start) : first;
  const cycles = store.cycles;
  const lastCycle = cycles.length ? Date.parse(cycles[cycles.length - 1].at) : null;
  if (!Number.isFinite(startMs) && lastCycle === null) {
    return { start: null, cycles_done: cycles.length, last_cycle_at: null, interval_days: null, next_due: null, due: false, new_cases: 0 };
  }
  const anchor = lastCycle ?? startMs;
  const interval = cycles.length < cadence.first_cycles ? cadence.first_interval_days : cadence.then_interval_days;
  const nextDue = addDays(anchor, interval);
  const newCases = store.cases.filter((entry) => Date.parse(entry.harvested_at ?? entry.at) > anchor).length;
  return {
    start: Number.isFinite(startMs) ? new Date(startMs).toISOString() : null,
    cycles_done: cycles.length,
    last_cycle_at: lastCycle === null ? null : new Date(lastCycle).toISOString(),
    interval_days: interval,
    next_due: new Date(nextDue).toISOString(),
    due: nowMs(now) >= nextDue,
    new_cases: newCases,
  };
}

/** Where a plugin's store is and what it holds. */
export function tasteStatus({ plugin, machine = {}, env = process.env, now = () => new Date(), probes = {} }) {
  const settings = tasteSettings(machine, probes);
  const store = readStore({ plugin, settings, env });
  const verdicts = store.cases.filter((entry) => entry.kind === "verdict");
  const state = readHarvestState(env);
  return {
    plugin,
    configured: settings.configured,
    machine_id: settings.machine_id,
    store: { kind: settings.store.kind, dir: store.dir, exists: store.exists, machines: store.machines },
    counts: {
      events: store.events.length,
      cases: store.cases.length,
      verdicts: Object.fromEntries(VERDICT_KINDS.map((kind) => [kind, verdicts.filter((entry) => entry.verdict.kind === kind).length])),
      routes: store.cases.filter((entry) => entry.kind === "route").length,
      holdout: store.cases.filter((entry) => entry.holdout).length,
      cycles: store.cycles.length,
    },
    last_harvest: state.plugins[plugin]?.last_run_at ?? null,
    cadence: cadenceStatus({ store, settings, now }),
    backup: settings.backup?.enabled === true ? "on" : "off",
    daily_harvest: settings.daily_harvest,
    bad_lines: store.bad_lines.length,
    conflicts: store.conflicts,
  };
}

/** Records that an upgrade cycle ended (shipped or declined); the cadence counts from it. */
export function recordCycle({ plugin, input = {}, machine = {}, env = process.env, now = () => new Date(), probes = {} }) {
  checkPlugin(plugin);
  const settings = tasteSettings(machine, probes);
  if (!["shipped", "declined"].includes(input.outcome)) throw new KitError("taste-cycle-invalid", "A cycle's outcome is shipped or declined.", { exit: EXIT.usage });
  const at = nowIso(now);
  const cycle = {
    schema: CYCLE_SCHEMA,
    id: `TY-${hex16(`${plugin}|${at}|${input.outcome}|${crypto.randomBytes(8).toString("hex")}`)}`,
    at, machine: settings.machine_id, plugin, outcome: input.outcome,
    summary: input.summary ?? null, version: input.version ?? null, cases: Number.isInteger(input.cases) ? input.cases : null, note: input.note ?? null,
  };
  assertValid("taste-cycle", cycle);
  writeEntries(storeDir({ plugin, settings, env }), "cycles", settings.machine_id, [cycle]);
  return cycle;
}

/**
 * Doctor notes for one plugin: "taste-fit upgrade due" when a cycle is due
 * and the store holds anything. Never throws; [] when nothing applies.
 */
export function tasteDueNotes({ plugin, machine = {}, env = process.env, now = () => new Date(), probes = {} }) {
  try {
    const settings = tasteSettings(machine, probes);
    const store = readStore({ plugin, settings, env });
    if (!store.exists || (!store.cases.length && !store.events.length)) return [];
    const cadence = cadenceStatus({ store, settings, now });
    if (!cadence.due) return [];
    const since = (cadence.last_cycle_at ?? cadence.start ?? "").slice(0, 10);
    return [`taste-fit upgrade due for ${plugin}: ${cadence.new_cases} new case${cadence.new_cases === 1 ? "" : "s"} since ${since}. Ask for the taste-fit skill to run the upgrade cycle; nothing changes until you say go.`];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// import

const LABELS = Object.freeze({ approved: "approve", approve: "approve", accepted: "approve", go: "approve", rejected: "reject", reject: "reject", corrected: "correct", correct: "correct", redirect: "redirect" });

const readRows = (file) => {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch (error) {
    throw new KitError("taste-import-unreadable", `${file} cannot be read (${error.code ?? error.message}).`, { exit: EXIT.usage });
  }
  const trimmed = text.trim();
  if (trimmed.startsWith("[")) {
    try { return JSON.parse(trimmed); } catch (error) { throw new KitError("taste-import-unreadable", `${file} is not valid JSON (${error.message}).`, { exit: EXIT.usage }); }
  }
  const rows = [];
  text.split("\n").forEach((line, index) => {
    if (!line.trim()) return;
    try { rows.push(JSON.parse(line)); } catch { throw new KitError("taste-import-unreadable", `${file} line ${index + 1} is not valid JSON.`, { exit: EXIT.usage }); }
  });
  return rows;
};

const isoFrom = (value) => {
  if (typeof value !== "string" || !value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return `${value}T00:00:00.000Z`;
  return toIso(value);
};

function labelledCase(row, { plugin, machineId, harvestedAt }) {
  const kind = LABELS[String(row.label ?? "").toLowerCase()];
  if (!kind) return { skip: "no approve or reject label" };
  if (row.exclude) return { skip: "excluded by its set" };
  const words = typeof row.why_in_his_words === "string" && row.why_in_his_words ? row.why_in_his_words : typeof row.quote === "string" && row.quote ? row.quote : typeof row.words === "string" ? row.words : null;
  const skill = SKILL_NAME.test(row.skill ?? "") ? row.skill : null;
  const id = `TC-${hex16(`import|labelled|${plugin}|${row.id}`)}`;
  const artifacts = [
    ...(row.artifact_paths ?? []).map((item) => (typeof item === "string" ? item : item?.path)),
    ...(row.artifact_copied ?? []),
  ].filter((item) => typeof item === "string" && item).slice(0, 50).map((where) => ({ path: where.slice(0, 1024), sha256: null }));
  const source = row.source && typeof row.source === "object" ? row.source : {};
  const host = /codex/.test(String(source.kind ?? "")) ? "codex" : /claude/.test(String(source.kind ?? "")) ? "claude" : null;
  const confidence = ["high", "medium", "low"].includes(row.confidence) ? row.confidence : "high";
  const entry = {
    schema: CASE_SCHEMA, id, kind: "verdict", plugin, skill,
    situation: situationFrom(row.situation ?? {}, { plugin, skill, source: "imported" }),
    verdict: { kind, words: words ? clip(redact(words), MAX_WORDS) : null, reasons: kind === "approve" ? [] : reasonTags(words ?? row.what_judged ?? ""), confidence, redirect_to: null },
    shown: { paired: "labelled-set", event_id: null, artifacts, assistant_turn: null, output_sha256: null, summary: nullableText(row.what_judged, 300) },
    source: {
      kind: "import", host, session: null,
      file: nullableText(source.session_file ?? source.path ?? source.url ?? null, 1024),
      turn: source.line !== undefined && source.line !== null ? String(source.line).slice(0, 120) : null,
      cwd: nullableText(source.cwd ?? null, 1024), set: "labelled", set_id: String(row.id).slice(0, 120),
    },
    thread: null,
    at: isoFrom(source.timestamp) ?? isoFrom(row.date) ?? harvestedAt,
    harvested_at: harvestedAt, machine: machineId,
    holdout: typeof row.holdout === "boolean" ? row.holdout : isHoldout(id),
  };
  if (typeof row.rules_were_written_from_this === "boolean") entry.rules_written_from = row.rules_were_written_from_this;
  return { entry };
}

function routingCase(row, { machineId, harvestedAt }) {
  const expected = row.expect !== undefined ? row.expect : { plugin: row.expected_plugin, skill: row.expected_skill ?? null };
  const plugin = expected?.plugin;
  if (!plugin || plugin === "none" || !PLUGIN_ID.test(plugin)) return { skip: "no plugin is expected for this prompt" };
  if (typeof row.prompt !== "string" || !row.prompt.trim()) return { skip: "no prompt" };
  const skill = SKILL_NAME.test(expected.skill ?? "") ? expected.skill : null;
  const id = `TC-${hex16(`import|routing|${row.id}`)}`;
  const list = (value) => (Array.isArray(value) ? value : []).map((item) => (typeof item === "string" ? item : [item?.plugin, item?.skill].filter(Boolean).join(":"))).filter(Boolean).map((item) => item.slice(0, 120)).slice(0, 20);
  return {
    entry: {
      schema: CASE_SCHEMA, id, kind: "route", plugin, skill,
      situation: situationFrom(row.host && row.host !== "any" ? { details: { host: row.host } } : {}, { plugin, skill, source: "imported" }),
      route: {
        prompt: clip(redact(row.prompt), 4000), expected_plugin: plugin, expected_skill: skill,
        near_miss: row.near_miss === true || row.kind === "near-miss", forbid: list(row.forbidden ?? row.forbid), alternatives: list(row.acceptable_alternatives ?? expected.alternatives),
      },
      source: { kind: "import", host: ["claude", "codex"].includes(row.host) ? row.host : null, session: null, file: null, turn: null, cwd: null, set: "routing", set_id: String(row.id).slice(0, 120) },
      thread: null, at: harvestedAt, harvested_at: harvestedAt, machine: machineId, holdout: isHoldout(id),
    },
  };
}

/**
 * Seeds stores from labelled sets, keeping each row's situation.
 *   format  labelled: rows with id and label (approved/rejected), optional plugin, skill, situation, quote or
 *                     why_in_his_words, what_judged, holdout, artifact paths and source. Several files are joined
 *                     by id, later files filling in or overriding fields (e.g. candidates, then confirmed labels).
 *           routing:  the trigger corpus (expected_plugin/expected_skill rows, or trigger-case@1 rows).
 *   plugin  rows without a plugin take it; rows for another plugin are skipped.
 * Returns { added: { plugin: n }, already, skipped: [{ id, reason }], dry_run }.
 */
export function importSet({ format, files, plugin = null, machine = {}, env = process.env, now = () => new Date(), dryRun = false, probes = {} }) {
  if (!["labelled", "routing"].includes(format)) throw new KitError("taste-import-format", "kit taste import --format takes labelled or routing.", { exit: EXIT.usage });
  if (!Array.isArray(files) || !files.length) throw new KitError("taste-import-files", "kit taste import needs at least one file.", { exit: EXIT.usage });
  if (plugin) checkPlugin(plugin);
  const settings = tasteSettings(machine, probes);
  const harvestedAt = nowIso(now);
  const merged = new Map();
  for (const file of files) {
    for (const row of readRows(file)) {
      if (!row || typeof row !== "object" || row.id === undefined || row.id === null) continue;
      const key = String(row.id);
      const before = merged.get(key) ?? {};
      merged.set(key, { ...before, ...row, situation: row.situation || before.situation ? { ...(before.situation ?? {}), ...(row.situation ?? {}) } : undefined });
    }
  }
  const skipped = [];
  const byPlugin = new Map();
  for (const row of merged.values()) {
    const rowPlugin = format === "routing" ? null : row.plugin ?? plugin;
    if (format === "labelled" && (!rowPlugin || !PLUGIN_ID.test(rowPlugin))) { skipped.push({ id: String(row.id), reason: "no plugin (pass --plugin)" }); continue; }
    if (format === "labelled" && plugin && rowPlugin !== plugin) { skipped.push({ id: String(row.id), reason: `for ${rowPlugin}, not ${plugin}` }); continue; }
    const built = format === "labelled" ? labelledCase(row, { plugin: rowPlugin, machineId: settings.machine_id, harvestedAt }) : routingCase(row, { machineId: settings.machine_id, harvestedAt });
    if (built.skip) { skipped.push({ id: String(row.id), reason: built.skip }); continue; }
    if (format === "routing" && plugin && built.entry.plugin !== plugin) { skipped.push({ id: String(row.id), reason: `for ${built.entry.plugin}, not ${plugin}` }); continue; }
    assertValid("taste-case", built.entry);
    const list = byPlugin.get(built.entry.plugin) ?? [];
    list.push(built.entry);
    byPlugin.set(built.entry.plugin, list);
  }
  const added = {};
  let already = 0;
  for (const [target, entries] of byPlugin) {
    const store = readStore({ plugin: target, settings, env });
    const have = new Set(store.cases.map((entry) => entry.id));
    const fresh = entries.filter((entry) => !have.has(entry.id));
    already += entries.length - fresh.length;
    added[target] = fresh.length;
    if (!dryRun) writeEntries(store.dir, "cases", settings.machine_id, fresh);
  }
  return { added, already, skipped, dry_run: Boolean(dryRun) };
}

// ---------------------------------------------------------------------------
// The daily job.

/**
 * The harvest the daily self-update job runs after its own work: report-only
 * (it writes cases into the stores and never edits a plugin). Runs only when
 * the machine config has a taste section with daily_harvest not false. Never
 * throws; returns { ran, reason?, result?, lines }.
 */
export async function scheduledHarvest({ configs = [], machine = {}, env = process.env, home, now = () => new Date(), probes = {}, log = () => {} }) {
  const settings = tasteSettings(machine, probes);
  if (!settings.configured) return { ran: false, reason: "taste is not set up in the machine config", lines: [] };
  if (!settings.daily_harvest) return { ran: false, reason: "the daily harvest is switched off in the machine config", lines: [] };
  const targets = [...new Set(configs.map((config) => config?.plugin?.id).filter((id) => PLUGIN_ID.test(id ?? "")))];
  if (!targets.length) return { ran: false, reason: "no plugin is registered", lines: [] };
  try {
    const result = await harvest({ targets, machine, env, home, now, probes, log });
    const lines = targets.map((plugin) => `taste-fit: ${result.added[plugin]} new case${result.added[plugin] === 1 ? "" : "s"} for ${plugin}.`);
    for (const plugin of targets) if (result.backup[plugin]?.error) lines.push(result.backup[plugin].error);
    if (result.errors.length) lines.push(`taste-fit: ${result.errors.length} session file${result.errors.length === 1 ? "" : "s"} could not be read.`);
    return { ran: true, result, lines };
  } catch (error) {
    return { ran: false, reason: `the harvest stopped: ${String(error?.message ?? error).slice(0, 200)}`, lines: [`taste-fit: the harvest stopped (${error?.code ?? "error"}); nothing was changed by it.`] };
  }
}
