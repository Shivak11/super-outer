#!/usr/bin/env node
// Compares a judge's verdicts with the owner's labels, for each failure type,
// and says whether the judge meets the calibration bar.
//
//   node judge-agreement.mjs --labels <file> --verdicts <file>
//        [--tuning <file>] [--json]
//        [--min-labels 100] [--min-failures 20] [--min-successes 20]
//        [--min-caught 0.8] [--min-passed 0.9] [--max-unknown 0.1]
//
// Labels: one row per labelled trace and failure type, never repeated,
//   {"id": "...", "failure_type": "...", "label": "fail" | "pass", "user": "...", "conversation": "..."}
// Verdicts: the judge's answer for the same id and failure type,
//   {"id": "...", "failure_type": "...", "verdict": "fail" | "pass" | "unknown"}
// "fail" means the failure is present. "unknown" is the judge's "not enough
// information". Any other or missing verdict counts as unreadable.
// --tuning names the labels used to write the judge's prompt; a user or a
// conversation found in both sets stops the report. Users and conversations
// are checked separately, so either one shared is enough to stop it.
//
// Exit codes: 0 every failure type meets the bar, 1 at least one does not,
// 2 a bad input.
import { UserError, parseArgs, readRows, startFromCommandLine } from "./langfuse-common.mjs";

export const DEFAULT_BAR = Object.freeze({ minLabels: 100, minFailures: 20, minSuccesses: 20, minCaught: 0.8, minPassed: 0.9, maxUnknown: 0.1 });

const normaliseLabel = (value) => {
  const text = String(value ?? "").trim().toLowerCase();
  if (["fail", "failed", "failure", "true", "yes", "1"].includes(text)) return "fail";
  if (["pass", "passed", "success", "false", "no", "0"].includes(text)) return "pass";
  return null;
};

const normaliseVerdict = (value) => {
  if (value === null || value === undefined) return "unreadable";
  const text = String(value).trim().toLowerCase().replace(/[_-]+/g, " ");
  if (text === "fail") return "fail";
  if (text === "pass") return "pass";
  if (["unknown", "not enough information", "not enough info", "insufficient information"].includes(text)) return "unknown";
  return "unreadable";
};

const typeOf = (row) => String(row.failure_type ?? row.failureType ?? row.type ?? "").trim();
const userOf = (row) => String(row.user ?? row.user_id ?? row.userId ?? "").trim();
const conversationOf = (row) => String(row.conversation ?? row.session_id ?? row.sessionId ?? "").trim();

/** A 95% Wilson interval for k successes in n tries. */
export const wilson = (k, n, z = 1.96) => {
  if (n === 0) return [0, 1];
  const p = k / n;
  const denominator = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denominator;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denominator;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
};

/** Users or conversations that appear in both the tuning labels and the held-back labels. */
export const sharedGroups = (tuning, heldBack) => {
  const shared = [];
  for (const [kind, idOf] of [["user", userOf], ["conversation", conversationOf]]) {
    const seen = new Set(tuning.map(idOf).filter(Boolean));
    for (const id of new Set(heldBack.map(idOf))) if (id && seen.has(id)) shared.push(`${kind} ${id}`);
  }
  return shared.sort();
};

/** The agreement report for each failure type. */
export const agreement = ({ labels, verdicts, bar = DEFAULT_BAR }) => {
  // Each trace and failure type is one example. A repeated row would count the
  // same example several times and make the judge look better tested than it is.
  const verdictFor = new Map();
  for (const row of verdicts) {
    const key = `${String(row.id)}\u0000${typeOf(row)}`;
    const verdict = normaliseVerdict(row.verdict ?? row.value);
    if (verdictFor.has(key)) {
      throw new UserError(verdictFor.get(key) === verdict
        ? `The judge's verdict for trace ${row.id} and failure type ${typeOf(row)} appears more than once. Keep one verdict for each trace and failure type.`
        : `The judge gave two different verdicts for trace ${row.id} and failure type ${typeOf(row)}. Keep one verdict for each trace and failure type.`);
    }
    verdictFor.set(key, verdict);
  }
  const types = new Map();
  const seen = new Map();
  for (const row of labels) {
    const type = typeOf(row);
    const label = normaliseLabel(row.label ?? row.value);
    if (!type || !label || row.id === undefined) throw new UserError(`A label row is missing its id, failure type or a pass or fail label (id ${row.id ?? "missing"}).`);
    const key = `${String(row.id)}\u0000${type}`;
    if (seen.has(key)) {
      throw new UserError(seen.get(key) === label
        ? `The label for trace ${row.id} and failure type ${type} appears more than once. Keep one label for each trace and failure type.`
        : `Trace ${row.id} has two different labels for failure type ${type}. Decide which is right and keep only that one.`);
    }
    seen.set(key, label);
    if (!types.has(type)) types.set(type, []);
    types.get(type).push({ label, verdict: verdictFor.get(key) ?? "unreadable" });
  }
  const results = [];
  for (const [type, rows] of [...types.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const failures = rows.filter((row) => row.label === "fail");
    const successes = rows.filter((row) => row.label === "pass");
    const decidedFailures = failures.filter((row) => row.verdict === "fail" || row.verdict === "pass");
    const decidedSuccesses = successes.filter((row) => row.verdict === "fail" || row.verdict === "pass");
    const caught = decidedFailures.filter((row) => row.verdict === "fail").length;
    const passed = decidedSuccesses.filter((row) => row.verdict === "pass").length;
    const unknown = rows.filter((row) => row.verdict === "unknown").length;
    const unreadable = rows.filter((row) => row.verdict === "unreadable").length;
    const result = {
      failure_type: type,
      labels: rows.length,
      failures: failures.length,
      successes: successes.length,
      caught,
      caught_of: decidedFailures.length,
      caught_rate: decidedFailures.length ? caught / decidedFailures.length : null,
      caught_range: wilson(caught, decidedFailures.length),
      passed,
      passed_of: decidedSuccesses.length,
      passed_rate: decidedSuccesses.length ? passed / decidedSuccesses.length : null,
      passed_range: wilson(passed, decidedSuccesses.length),
      unknown,
      unreadable,
      unknown_share: rows.length ? (unknown + unreadable) / rows.length : 0,
    };
    const needs = [];
    if (rows.length < bar.minLabels) needs.push(`${bar.minLabels - rows.length} more labelled examples`);
    if (failures.length < bar.minFailures) needs.push(`${bar.minFailures - failures.length} more labelled failures`);
    if (successes.length < bar.minSuccesses) needs.push(`${bar.minSuccesses - successes.length} more labelled successes`);
    if (result.caught_rate === null || result.caught_rate < bar.minCaught) needs.push(`to catch at least ${Math.round(bar.minCaught * 100)}% of failures`);
    if (result.passed_rate === null || result.passed_rate < bar.minPassed) needs.push(`to pass at least ${Math.round(bar.minPassed * 100)}% of successes`);
    if (result.unknown_share > bar.maxUnknown) needs.push(`at most ${Math.round(bar.maxUnknown * 100)}% "not enough information" or unreadable replies`);
    result.calibrated = needs.length === 0;
    result.needs = needs;
    results.push(result);
  }
  return results;
};

const percent = (value) => (value === null ? "no decided cases" : `${Math.round(value * 100)}%`);
const range = ([low, high]) => `${Math.round(low * 100)} to ${Math.round(high * 100)}%`;

/** Plain lines for the owner. A rate always comes with its count and its range. */
export const describe = (results) => results.flatMap((result) => [
  `${result.failure_type}: ${result.calibrated ? "calibrated" : "not yet calibrated"}`,
  `  Labels: ${result.labels} (${result.failures} failures, ${result.successes} successes).`,
  `  Failures caught: ${result.caught} of ${result.caught_of}, ${percent(result.caught_rate)} (likely range ${range(result.caught_range)}).`,
  `  Successes passed: ${result.passed} of ${result.passed_of}, ${percent(result.passed_rate)} (likely range ${range(result.passed_range)}).`,
  `  "Not enough information": ${result.unknown}. Unreadable replies: ${result.unreadable}. These are counted apart from the two rates above.`,
  ...(result.calibrated ? [] : [`  Still needs: ${result.needs.join("; ")}.`]),
]);

export const main = async ({ argv, out }) => {
  const options = parseArgs(argv, { flags: ["json"] });
  if (!options.labels || !options.verdicts) throw new UserError("Give --labels <file> and --verdicts <file>.");
  const bar = { ...DEFAULT_BAR };
  for (const key of Object.keys(DEFAULT_BAR)) {
    if (options[key] === undefined) continue;
    const value = Number(options[key]);
    if (!Number.isFinite(value) || value < 0) throw new UserError(`--${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)} needs a number.`);
    bar[key] = value;
  }
  const labels = readRows(options.labels);
  const verdicts = readRows(options.verdicts);
  if (options.tuning) {
    const shared = sharedGroups(readRows(options.tuning), labels);
    if (shared.length) {
      throw new UserError(`${shared.length} user or conversation ids appear in both the tuning labels and the held-back labels, so the agreement would look better than it is. Split the sets by user or conversation with split-sets.mjs and label again.`);
    }
  }
  const results = agreement({ labels, verdicts, bar });
  if (options.json) out(JSON.stringify({ bar, results }, null, 2));
  else for (const line of describe(results)) out(line);
  return results.length > 0 && results.every((result) => result.calibrated) ? 0 : 1;
};

startFromCommandLine(import.meta.url, main);
