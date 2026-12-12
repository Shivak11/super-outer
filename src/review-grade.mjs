/**
 * Grade the checks against past misses (plan §5): answer-key replay.
 *
 *   super-outer review grade [--keys <dir>] [--replays <dir|file>] [--check <name>]
 *
 * An answer key is a real miss: the commit before the fix, a one-sentence key,
 * the check class that should have caught it and what a finding must mention
 * to count as a hit. A control is a clean merged change: a review of it should
 * raise nothing important, so it measures over-flagging. Both live only on the
 * owner's machine (`~/.local/share/super-outer/answer-keys/` by default); they
 * quote private repositories and are never copied into a repository.
 *
 * A replay is one run of one check on one key or control, saved as a replay
 * record beside the keys (`replays/*.json` or `*.jsonl`). Grading scores
 * recall separately at three stages, so the report shows where a found bug
 * gets lost:
 *
 *   raw       some finding of the run names the key, verified or not
 *   verified  a finding that names it survived verification (not refuted)
 *   final     it reached the final report as an important finding
 *
 * This module reads and prints only. It writes nothing, starts no model and
 * makes no network request. Paths, the clock and the reader are injectable.
 */

import fs from "node:fs";
import path from "node:path";

import { pluginDataDir } from "../harness-kit/lib/util.mjs";

export const KEYS_SCHEMA = "super-outer/answer-keys@1";
export const CONTROLS_SCHEMA = "super-outer/answer-key-controls@1";
export const REPLAY_SCHEMA = "super-outer/answer-key-replay@1";
export const GRADE_SCHEMA = "super-outer/answer-key-grade@1";
export const STAGES = Object.freeze(["raw", "verified", "final"]);
export const SEVERITIES = Object.freeze(["important", "nit", "pre-existing"]);
/** Nits a review may report before it over-flags (REVIEW.md caps them at five). */
export const NIT_CAP = 5;
/** Share of a must-mention phrase's words a finding has to carry to count as naming it. */
export const WORD_SHARE = 0.6;

const CHECK_NAME = /^[a-z0-9][a-z0-9:._-]{0,63}$/;
/**
 * One spelling per check: lower case, spaces as hyphens, no leading slash, so
 * "journey walk", "/code-review" and "Host Proof" grade as journey-walk,
 * code-review and host-proof.
 */
export const checkName = (text) => String(text ?? "").trim().toLowerCase().replace(/^\/+/, "").replace(/\s+/g, "-");

export class GradeError extends Error {
  constructor(code, message, { exit = 1 } = {}) {
    super(message);
    this.name = "GradeError";
    this.code = code;
    this.exit = exit;
  }
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** Where the keys live: `--keys`, else SUPER_OUTER_ANSWER_KEYS, else `<super-outer data>/answer-keys`. */
export function answerKeysDir({ keys, env = process.env } = {}) {
  if (typeof keys === "string" && keys) return path.resolve(keys);
  if (env.SUPER_OUTER_ANSWER_KEYS) return path.resolve(env.SUPER_OUTER_ANSWER_KEYS);
  return path.join(pluginDataDir("super-outer", env), "answer-keys");
}

const readJsonFile = (file, label) => {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch (error) {
    if (error.code === "ENOENT") return null;
    throw new GradeError("unreadable", `${label} at ${file} cannot be read: ${error.code ?? error.message}.`);
  }
  try { return JSON.parse(text); } catch {
    throw new GradeError("not-json", `${label} at ${file} is not valid JSON.`);
  }
};

/** Keys and controls from the folder; a missing keys file is an error, missing controls are not. */
export function loadAnswerKeys(dir) {
  const keysFile = path.join(dir, "keys.json");
  const keysDoc = readJsonFile(keysFile, "The answer keys");
  if (!keysDoc) {
    throw new GradeError("no-keys", `There are no answer keys at ${keysFile}. Freeze them there first (plan §5), or point at another folder with --keys.`);
  }
  if (keysDoc.schema !== KEYS_SCHEMA || !Array.isArray(keysDoc.keys)) {
    throw new GradeError("bad-keys", `${keysFile} is not an answer-key file (${KEYS_SCHEMA} with a keys list).`);
  }
  const keys = keysDoc.keys.filter((key) => isObject(key) && typeof key.id === "string" && key.id);
  const controlsDoc = readJsonFile(path.join(dir, "controls.json"), "The controls");
  if (controlsDoc && (controlsDoc.schema !== CONTROLS_SCHEMA || !Array.isArray(controlsDoc.controls))) {
    throw new GradeError("bad-controls", `${path.join(dir, "controls.json")} is not a controls file (${CONTROLS_SCHEMA} with a controls list).`);
  }
  const controls = (controlsDoc?.controls ?? []).filter((control) => isObject(control) && typeof control.id === "string" && control.id);
  return { keys, controls, skipped: keysDoc.keys.length - keys.length };
}

/** Every replay record in a folder (`*.json` holds one record or a list, `*.jsonl` one per line) or one file. */
export function readReplays(target) {
  const records = [];
  const problems = [];
  let files = [];
  let stat = null;
  try { stat = fs.statSync(target); } catch { return { records, problems, files }; }
  if (stat.isDirectory()) {
    files = fs.readdirSync(target).filter((name) => /\.jsonl?$/.test(name)).sort().map((name) => path.join(target, name));
  } else files = [target];
  for (const file of files) {
    const name = path.basename(file);
    let text;
    try { text = fs.readFileSync(file, "utf8"); } catch (error) { problems.push(`${name}: cannot be read (${error.code ?? error.message})`); continue; }
    const items = [];
    if (file.endsWith(".jsonl")) {
      text.split("\n").forEach((line, index) => {
        if (!line.trim()) return;
        try { items.push({ value: JSON.parse(line), where: `${name}:${index + 1}` }); } catch { problems.push(`${name}:${index + 1}: not valid JSON`); }
      });
    } else {
      try {
        const value = JSON.parse(text);
        (Array.isArray(value) ? value : [value]).forEach((item, index) => items.push({ value: item, where: Array.isArray(value) ? `${name}[${index}]` : name }));
      } catch { problems.push(`${name}: not valid JSON`); }
    }
    for (const item of items) records.push(item);
  }
  return { records, problems, files };
}

/**
 * A replay record checked and normalised, or the reasons it cannot be graded.
 * A finding with no stage counts as reaching the final report, unless the
 * verifier refuted it (`real: false`), which keeps it at the raw stage.
 */
export function normaliseReplay(value) {
  const problems = [];
  if (!isObject(value)) return { problems: ["not an object"] };
  if (value.schema !== REPLAY_SCHEMA) problems.push(`schema must be ${REPLAY_SCHEMA}`);
  if (typeof value.case !== "string" || !value.case) problems.push("case must name a key or control id");
  const check = typeof value.check === "string" ? checkName(value.check) : null;
  if (!check || !CHECK_NAME.test(check)) problems.push("check must name the check that ran, such as breaker, cabinet, code-review or journey-walk");
  if (!Array.isArray(value.findings)) problems.push("findings must be a list (empty when the run found nothing)");
  const findings = [];
  (Array.isArray(value.findings) ? value.findings : []).forEach((finding, index) => {
    if (!isObject(finding) || typeof finding.title !== "string" || finding.title.trim().length < 3) {
      problems.push(`finding ${index + 1} needs a title of at least three characters`);
      return;
    }
    if (!SEVERITIES.includes(finding.severity)) {
      problems.push(`finding ${index + 1} needs a severity: ${SEVERITIES.join(", ")}`);
      return;
    }
    if (finding.stage !== undefined && !STAGES.includes(finding.stage)) {
      problems.push(`finding ${index + 1} has stage ${JSON.stringify(finding.stage)}; use ${STAGES.join(", ")}`);
      return;
    }
    if (finding.matches !== undefined && !(Array.isArray(finding.matches) && finding.matches.every((id) => typeof id === "string"))) {
      problems.push(`finding ${index + 1} has matches that are not a list of ids`);
      return;
    }
    const real = finding.real === false ? false : finding.real === true ? true : null;
    findings.push({
      title: finding.title.trim(),
      detail: typeof finding.detail === "string" ? finding.detail : "",
      severity: finding.severity,
      real,
      stage: finding.stage ?? (real === false ? "raw" : "final"),
      ...(Array.isArray(finding.matches) ? { matches: finding.matches } : {}),
    });
  });
  if (problems.length) return { problems };
  return {
    problems,
    replay: {
      case: value.case,
      check,
      at: typeof value.at === "string" ? value.at : null,
      runner: typeof value.runner === "string" ? value.runner : null,
      model: typeof value.model === "string" ? value.model : null,
      findings,
    },
  };
}

// ---------------------------------------------------------------------------
// Does a finding name the key?

const STOP = new Set("a an and are as at be been but by can could did do does for from had has have if in into is it its may might must no not of on or so than that the their then there these they this to too was were when where which while who will with would".split(" "));
const stem = (word) => {
  let w = word;
  for (const suffix of ["ing", "edly", "ed", "es", "ly", "s"]) {
    if (w.length > suffix.length + 3 && w.endsWith(suffix)) { w = w.slice(0, -suffix.length); break; }
  }
  return w;
};
/** Lower-case content words, crudely stemmed, without the common short words. */
export const contentWords = (text) => String(text ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((word) => word && !STOP.has(word)).map(stem);

/**
 * Whether a finding names the key, and how that was decided. A replay record
 * may carry a grader's judgement in `matches` (ids of the keys the finding
 * names); when it does, that judgement is final for the finding. Otherwise
 * the finding names the key when it carries at least WORD_SHARE of the words
 * of one of the key's must-mention phrases (all of them for a phrase of one
 * or two words).
 */
export function findingNamesKey(finding, key) {
  if (Array.isArray(finding.matches)) return finding.matches.includes(key.id) ? "grader" : null;
  const words = new Set(contentWords(`${finding.title} ${finding.detail ?? ""}`));
  const phrases = Array.isArray(key.must_mention) ? key.must_mention.filter((item) => typeof item === "string") : [];
  for (const phrase of phrases) {
    const needed = [...new Set(contentWords(phrase))];
    if (!needed.length) continue;
    const found = needed.filter((word) => words.has(word)).length;
    const share = needed.length <= 2 ? needed.length : Math.ceil(needed.length * WORD_SHARE);
    if (found >= share) return "words";
  }
  return null;
}

const reachesVerified = (finding) => finding.real !== false && (finding.stage === "verified" || finding.stage === "final");
const reachesFinal = (finding) => finding.real !== false && finding.stage === "final" && finding.severity === "important";

/** One key's result for one replay: hit or not at each stage, and where it was lost. */
export function gradeKey(key, replay) {
  const hits = replay.findings.map((finding) => ({ finding, by: findingNamesKey(finding, key) })).filter((item) => item.by);
  const raw = hits.length > 0;
  const verified = hits.some((item) => reachesVerified(item.finding));
  const final = hits.some((item) => reachesFinal(item.finding));
  const lostAt = !raw ? "not-found" : !verified ? "verification" : !final ? "report" : null;
  return {
    id: key.id,
    tier: key.tier ?? null,
    check_class: key.check_class ?? null,
    expected_check: [key.check_class, ...(Array.isArray(key.also_caught_by) ? key.also_caught_by : [])].filter((item) => typeof item === "string" && item).map(checkName),
    raw, verified, final,
    lost_at: lostAt,
    matched_by: [...new Set(hits.map((item) => item.by))],
    runner: replay.runner, model: replay.model, at: replay.at,
  };
}

/** One control's result: any important finding that reached the final report is over-flagging. */
export function gradeControl(control, replay) {
  const finalFindings = replay.findings.filter((finding) => finding.real !== false && finding.stage === "final");
  const important = finalFindings.filter((finding) => finding.severity === "important").length;
  const nits = finalFindings.filter((finding) => finding.severity === "nit").length;
  const rawImportant = replay.findings.filter((finding) => finding.severity === "important").length;
  return {
    id: control.id,
    tier: control.tier ?? null,
    flagged: important > 0,
    important_in_report: important,
    important_before_verification: rawImportant,
    nits_in_report: nits,
    nits_over_cap: nits > NIT_CAP,
    runner: replay.runner, model: replay.model, at: replay.at,
  };
}

const rate = (hit, of) => ({ hit, of, rate: of ? Math.round((hit / of) * 1000) / 1000 : null });

const latestPerCase = (replays) => {
  const latest = new Map();
  replays.forEach((replay, order) => {
    const key = `${replay.check}\u0000${replay.case}`;
    const earlier = latest.get(key);
    const newer = !earlier || (replay.at && earlier.replay.at ? replay.at >= earlier.replay.at : order >= earlier.order);
    if (newer) latest.set(key, { replay, order });
  });
  return [...latest.values()].map((item) => item.replay);
};

/** The grade of every check that has replays, from keys, controls and replay records already read. */
export function gradeReplays({ keys, controls = [], replays }) {
  const keyById = new Map(keys.map((key) => [key.id, key]));
  const controlById = new Map(controls.map((control) => [control.id, control]));
  const unknown = [];
  const usable = [];
  for (const replay of replays) {
    if (keyById.has(replay.case) || controlById.has(replay.case)) usable.push(replay);
    else unknown.push({ case: replay.case, check: replay.check });
  }
  const latest = latestPerCase(usable);
  const checks = [...new Set(latest.map((replay) => replay.check))].sort();
  const replayedKeys = new Set();
  const results = checks.map((check) => {
    const mine = latest.filter((replay) => replay.check === check);
    const keyResults = mine.filter((replay) => keyById.has(replay.case)).map((replay) => gradeKey(keyById.get(replay.case), replay));
    keyResults.forEach((result) => replayedKeys.add(result.id));
    const controlResults = mine.filter((replay) => controlById.has(replay.case)).map((replay) => gradeControl(controlById.get(replay.case), replay));
    const recall = Object.fromEntries(STAGES.map((stage) => [stage, rate(keyResults.filter((result) => result[stage]).length, keyResults.length)]));
    const tiers = [...new Set(keyResults.map((result) => result.tier ?? "unknown"))].sort();
    const byTier = Object.fromEntries(tiers.map((tier) => {
      const inTier = keyResults.filter((result) => (result.tier ?? "unknown") === tier);
      return [tier, Object.fromEntries(STAGES.map((stage) => [stage, rate(inTier.filter((result) => result[stage]).length, inTier.length)]))];
    }));
    const lost = { "not-found": [], verification: [], report: [] };
    for (const result of keyResults) if (result.lost_at) lost[result.lost_at].push(result.id);
    const flagged = controlResults.filter((result) => result.flagged);
    return {
      check,
      keys_replayed: keyResults.length,
      recall,
      by_tier: byTier,
      lost,
      keys: keyResults,
      controls: {
        replayed: controlResults.length,
        flagged: flagged.map((result) => result.id),
        over_flag_rate: controlResults.length ? Math.round((flagged.length / controlResults.length) * 1000) / 1000 : null,
        nits_over_cap: controlResults.filter((result) => result.nits_over_cap).map((result) => result.id),
        results: controlResults,
      },
    };
  });
  const notReplayed = keys.filter((key) => !replayedKeys.has(key.id)).map((key) => ({ id: key.id, check_class: key.check_class ?? null, tier: key.tier ?? null }));
  return { checks: results, not_replayed: notReplayed, unknown_cases: unknown };
}

const pct = (value) => (value === null ? "n/a" : `${Math.round(value * 100)}%`);

/** One plain line per check, for the owner. */
export function gradeSummary(grade) {
  if (!grade.checks.length) {
    return `No check has been replayed on the answer keys yet: ${grade.not_replayed.length} key${grade.not_replayed.length === 1 ? "" : "s"} waiting. Replay a check on a key and save the replay record, then grade again.`;
  }
  return grade.checks.map((item) => {
    const r = item.recall;
    const caught = `${item.check} caught ${r.final.hit} of ${item.keys_replayed} replayed key${item.keys_replayed === 1 ? "" : "s"} in its final report (raw ${pct(r.raw.rate)}, after verification ${pct(r.verified.rate)}, final ${pct(r.final.rate)})`;
    const controls = item.controls.replayed
      ? `; it raised an important finding on ${item.controls.flagged.length} of ${item.controls.replayed} clean change${item.controls.replayed === 1 ? "" : "s"}`
      : "; no clean change was replayed, so over-flagging is not measured";
    return `${caught}${controls}.`;
  }).join(" ");
}

/** Read the keys and replays from disk and grade them. */
export function gradeAnswerKeys({ keys, replays, check, env = process.env } = {}) {
  const dir = answerKeysDir({ keys, env });
  const loaded = loadAnswerKeys(dir);
  const replayTarget = typeof replays === "string" && replays ? path.resolve(replays) : path.join(dir, "replays");
  const read = readReplays(replayTarget);
  const problems = [...read.problems];
  const normalised = [];
  for (const record of read.records) {
    const result = normaliseReplay(record.value);
    if (result.replay) normalised.push(result.replay);
    else problems.push(`${record.where}: ${result.problems.join("; ")}`);
  }
  const chosen = check ? normalised.filter((replay) => replay.check === checkName(check)) : normalised;
  const grade = gradeReplays({ keys: loaded.keys, controls: loaded.controls, replays: chosen });
  return {
    schema: GRADE_SCHEMA,
    keys_dir: dir,
    replays_from: replayTarget,
    keys: loaded.keys.length,
    controls: loaded.controls.length,
    replays: { files: read.files.length, read: read.records.length, graded: chosen.length, problems },
    ...(check ? { only_check: checkName(check) } : {}),
    ...grade,
    summary: gradeSummary(grade),
  };
}
