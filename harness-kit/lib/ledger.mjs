/**
 * The review ledger (DESIGN.md §3.9, §7.1): one JSON line per review run, CI
 * run or trigger run, appended to <data>/<ledger name>/reviews/ledger.jsonl
 * (file 0600, folder 0700).
 *
 * A line records what ran and what it found, never the content reviewed:
 * reports, transcripts, gold sets and answer keys are referenced in `refs` by
 * local path only. Lines are append-only; a correction is a new line (kind
 * "grade") that reuses the finding id. Finding ids are stable: newFindingId()
 * gives one at first sighting and every later round copies it.
 *
 * Node >= 20, ESM, no dependencies. Every function takes `env` so tests point
 * the data folder at a temporary home; GitHub is reached only through an
 * injected `github` object (git-compare.createGitHub's shape).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { EXIT, KitError, appendJsonl, newId, nowIso, pluginDataDir, sha256Hex } from "./util.mjs";
import { SchemaError, loadSchema, validate } from "./schema.mjs";

const LINE_SCHEMA = "harness-kit/ledger-line@1";
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const round1 = (value) => Math.round(value * 10) / 10;

// ---------------------------------------------------------------------------
// Where the ledger lives, and the test guard on writes.

/** <pluginDataDir(name)>/reviews/ledger.jsonl. The cross-plugin trigger ledger uses name "harness-kit". */
export function ledgerPath({ name, env = process.env } = {}) {
  return path.join(pluginDataDir(name, env), "reviews", "ledger.jsonl");
}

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

/** Keeps the ledger private even when the file or folder was made by something else first. */
function tighten(file) {
  for (const [target, mode] of [[path.dirname(file), 0o700], [file, 0o600]]) {
    try { if ((fs.statSync(target).mode & 0o777) !== mode) fs.chmodSync(target, mode); } catch {}
  }
}

// ---------------------------------------------------------------------------
// Ids.

/** Lower case, punctuation and symbols removed, spaces collapsed: titles that differ only in those give one id. */
const normalizeTitle = (title) => String(title).normalize("NFKC").toLowerCase()
  .replace(/[\p{P}\p{S}]+/gu, "")
  .replace(/\s+/gu, " ")
  .trim();

/**
 * "F-" + 10 hex of sha256(check|surface|normalized title|seed). `seed` is the
 * project plus the head where the finding was first seen, so the same title in
 * another project or a later first sighting is a different finding.
 */
export function newFindingId({ check, surface = null, title, seed = "" } = {}) {
  if (typeof check !== "string" || check === "") throw new KitError("bad-finding", "newFindingId needs the check that found it.", { exit: EXIT.usage });
  if (typeof title !== "string" || normalizeTitle(title) === "") throw new KitError("bad-finding", "newFindingId needs a title with words in it.", { exit: EXIT.usage });
  const key = [check, surface ?? "", normalizeTitle(title), seed ?? ""].join("|");
  return `F-${sha256Hex(key).slice(0, 10)}`;
}

/** "L-<base36 time>-<8 hex>". `now` (optional) returns a Date or epoch milliseconds. */
export function newLineId({ now = Date.now } = {}) {
  return newId("L", { now });
}

// ---------------------------------------------------------------------------
// Validation.

// Token shapes that must never reach a ledger title or note (DESIGN.md §2 rule 5). Only
// prefix-anchored shapes: a long path in a title is not a secret.
const TOKEN_SHAPES = [
  /(?<![A-Za-z0-9])sk-ant-[A-Za-z0-9_-]{8,}/,
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{16,}/,
  /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{20,}/,
  /(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{20,}/,
  /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{20,}/,
  /(?<![A-Za-z0-9])xox[abposr]-[A-Za-z0-9-]{10,}/,
  /\bBearer\s+[A-Za-z0-9._-]{12,}/i,
];
const looksSecret = (text) => typeof text === "string" && TOKEN_SHAPES.some((shape) => shape.test(text));

/**
 * Every problem with a ledger line: the schema first, then the rules the
 * schema cannot say. Empty = valid.
 */
export function validateLine(line) {
  const errors = validate(loadSchema("ledger-line"), line);
  if (errors.length) return errors;
  const seen = new Set();
  line.findings.forEach((finding, index) => {
    if (seen.has(finding.id)) errors.push(`$.findings[${index}]: finding ${finding.id} appears twice in one line`);
    seen.add(finding.id);
    if (looksSecret(finding.title)) errors.push(`$.findings[${index}].title: looks like it holds a secret; titles name the defect only`);
  });
  if (looksSecret(line.note)) errors.push("$.note: looks like it holds a secret");
  if (line.kind === "ci" && !line.ci) errors.push("$: a ci line needs the ci block (repo, run, lane, jobs)");
  if (line.kind === "trigger" && !line.trigger) errors.push("$: a trigger line needs the trigger block");
  if (line.kind === "delta-review" && !line.delta) errors.push("$: a delta-review line needs the delta block");
  if (line.outcome === "environment-blocked" && !(line.env_reports?.length > 0)) {
    errors.push("$.env_reports: an environment-blocked run names the env report fingerprints that blocked it (kit report-env)");
  }
  return errors;
}

/** Throws a SchemaError (code "schema-invalid", exit 1) listing every problem. */
function assertLine(line) {
  const errors = validateLine(line);
  if (errors.length) {
    const error = new SchemaError("ledger-line", errors);
    error.exit = EXIT.failed;
    throw error;
  }
  return line;
}

// ---------------------------------------------------------------------------
// Writing and reading.

/**
 * Appends one line. Fills `schema`, `id` and `at` when absent, validates,
 * then writes it with one write() (concurrent writers never interleave). A
 * line that fails validation is refused (exit 1) and the file is not touched.
 */
export function appendLine({ name, line, env = process.env, now = () => new Date() } = {}) {
  if (!isObject(line)) {
    const error = new SchemaError("ledger-line", ["$: a ledger line must be a JSON object"]);
    error.exit = EXIT.failed;
    throw error;
  }
  const filled = {
    schema: line.schema ?? LINE_SCHEMA,
    id: line.id ?? newLineId({ now }),
    at: line.at ?? nowIso(now),
  };
  for (const [key, value] of Object.entries(line)) if (!(key in filled) && value !== undefined) filled[key] = value;
  assertLine(filled);
  const file = ledgerPath({ name, env });
  refuseRealHomeInTests(file, env);
  appendJsonl(file, filled);
  tighten(file);
  return filled;
}

const parseSince = (since) => {
  const ms = since instanceof Date ? since.getTime() : Date.parse(String(since));
  if (!Number.isFinite(ms)) throw new KitError("bad-since", `Not a date: ${JSON.stringify(since)}`, { exit: EXIT.usage });
  return ms;
};

/**
 * Valid lines in file order, filtered by project, check, kind and since (a
 * date; lines at or after it). `bad_lines` holds the 1-based numbers of lines
 * that do not parse or do not validate; they are never returned as lines.
 */
export function readLedger({ name, env = process.env, filter = {} } = {}) {
  const file = ledgerPath({ name, env });
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch (error) {
    if (error.code === "ENOENT") return { lines: [], bad_lines: [] };
    throw error;
  }
  const since = filter.since === undefined || filter.since === null ? null : parseSince(filter.since);
  const lines = [];
  const bad_lines = [];
  text.split("\n").forEach((raw, index) => {
    if (raw.trim() === "") return;
    let value;
    try { value = JSON.parse(raw); } catch { bad_lines.push(index + 1); return; }
    if (validateLine(value).length) { bad_lines.push(index + 1); return; }
    if (filter.project !== undefined && value.project !== filter.project) return;
    if (filter.check !== undefined && value.check !== filter.check) return;
    if (filter.kind !== undefined && value.kind !== filter.kind) return;
    if (since !== null && Date.parse(value.at) < since) return;
    lines.push(value);
  });
  return { lines, bad_lines };
}

/** A run that completed. Grade lines are corrections, not runs. */
const isCompletedRun = (line) => line.kind !== "grade" && line.outcome === "completed";

/** Runs of a check that completed, in file (append) order. */
const completedRuns = ({ name, env, project, check }) => readLedger({ name, env, filter: { project, check } }).lines.filter(isCompletedRun);

/** The last completed run of `check` on `project` (the one a delta builds on), or null. */
export function lastRun({ name, env = process.env, project, check } = {}) {
  return completedRuns({ name, env, project, check }).at(-1) ?? null;
}

const isFullRun = (line) => line.kind === "review" || (line.kind === "delta-review" && line.delta?.mode === "full");
const isDeltaRun = (line) => line.kind === "delta-review" && line.delta?.mode !== "full";

function countDeltas(runs) {
  let count = 0;
  let last_full = null;
  for (const line of runs) {
    if (isFullRun(line)) { last_full = line; count = 0; } else if (isDeltaRun(line)) count += 1;
  }
  return { count, last_full };
}

/**
 * How many completed delta runs followed the last completed full run of this
 * check on this project. With no full run at all, every delta run counts.
 */
export function deltasSinceFull({ name, env = process.env, project, check } = {}) {
  return countDeltas(completedRuns({ name, env, project, check }));
}

/**
 * What the next delta review of `check` on `project` builds on, read from the
 * ledger so nobody copies a status by hand: `base` (the head of the last
 * completed run, left out when that run names none), `previous` ({ ledger_line,
 * findings }, or null when there is no completed run) and `history`
 * ({ deltas_since_full, last_full }), in the delta-input shape, to be spread
 * into it.
 *
 * A ledger line writes a finding that was carried, not re-tested, as
 * "carried", with no field for what it was before. Here each such finding
 * gets back its last status that was not "carried", from the earlier
 * completed runs of the same check, so a carried finding is reported with its
 * real earlier status and a fixed one that comes back open is still marked
 * regressed (DESIGN.md §7.2). When no earlier run says (the ledger lost the
 * line), it stays "carried" and mergeDelta names it in `problems`. real, p99
 * and severity are the latest judgement, as summarize() reads it: a grade line
 * of the same check corrects them. A finding's paths come back from the line
 * that wrote them, so a change to one of them re-checks it even off its
 * surface (planDelta). Lines that do not parse or validate are skipped
 * (readLedger's bad_lines).
 */
export function deltaBasis({ name, env = process.env, project, check } = {}) {
  if (typeof project !== "string" || project === "") throw new KitError("bad-project", "deltaBasis needs the project the check ran on.", { exit: EXIT.usage });
  if (typeof check !== "string" || check === "") throw new KitError("bad-check", "deltaBasis needs the check to build on.", { exit: EXIT.usage });
  const lines = readLedger({ name, env, filter: { project, check } }).lines;
  const runs = lines.filter(isCompletedRun);
  const { count, last_full } = countDeltas(runs);
  const history = { deltas_since_full: count, last_full: last_full?.id ?? null };
  const last = runs.at(-1);
  if (!last) return { previous: null, history };

  const knownStatus = new Map();
  for (const run of runs) for (const finding of run.findings) if (finding.status !== "carried") knownStatus.set(finding.id, finding.status);
  const judgement = new Map();
  for (const line of lines) {
    if (line.kind !== "grade" && !isCompletedRun(line)) continue;
    for (const finding of line.findings) if (finding.status !== "carried") judgement.set(finding.id, finding);
  }
  const findings = last.findings.map((finding) => {
    const judged = judgement.get(finding.id) ?? finding;
    return {
      id: finding.id,
      title: finding.title,
      severity: judged.severity,
      status: finding.status === "carried" ? knownStatus.get(finding.id) ?? "carried" : finding.status,
      surface: finding.surface ?? null,
      ...(Array.isArray(finding.paths) && finding.paths.length ? { paths: [...finding.paths] } : {}),
      real: judged.real ?? null,
      p99: judged.p99 ?? null,
    };
  });
  return {
    ...(typeof last.head === "string" ? { base: last.head } : {}),
    previous: { ledger_line: last.id, findings },
    history,
  };
}

// ---------------------------------------------------------------------------
// CI minutes (DESIGN.md §7.1, §10.4).

const workflowFile = (runPath) => String(runPath ?? "").split("@")[0];
const minutesBetween = (start, end) => {
  const a = Date.parse(start ?? "");
  const b = Date.parse(end ?? "");
  return Number.isFinite(a) && Number.isFinite(b) && b > a ? (b - a) / 60000 : 0;
};
const osOf = (job) => {
  const guess = (text) => {
    const value = String(text ?? "").toLowerCase();
    if (/macos|osx|darwin/.test(value)) return "macos";
    if (/ubuntu|linux/.test(value)) return "linux";
    if (/windows/.test(value)) return "windows";
    return null;
  };
  return guess((job.labels ?? []).join(" ")) ?? guess(job.runner_name) ?? guess(job.name) ?? "unknown";
};
const OUTCOME_OF_CONCLUSION = { success: "completed", failure: "completed", neutral: "completed", action_required: "completed", skipped: "completed", cancelled: "aborted", timed_out: "aborted", stale: "aborted", startup_failure: "failed" };

async function listJobs(github, repo, runId, attempt) {
  const jobs = [];
  for (let page = 1; page <= 10; page += 1) {
    const route = `repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100${page > 1 ? `&page=${page}` : ""}`;
    const response = await github.get(route);
    const batch = Array.isArray(response?.jobs) ? response.jobs : [];
    jobs.push(...batch);
    if (batch.length < 100 || jobs.length >= Number(response?.total_count ?? 0)) break;
  }
  return jobs;
}

/**
 * A kind "ci" ledger line for one finished CI run, from the GitHub jobs API:
 * per-job minutes and OS, ci_minutes = the sum over every job, the lane from
 * the job names against config.ci.lanes, and over_budget when a lane's
 * longest job ran past its budget. Give `runId`, or `sha` to take the newest
 * run of config.ci.workflow_path for that commit. `github` is
 * git-compare.createGitHub()'s object ({ get(route) -> Promise<json> }).
 */
export async function ciLine({ config, github, sha, runId, now = () => new Date() } = {}) {
  const repo = config?.github?.repo;
  if (typeof repo !== "string" || !isObject(config?.ci)) throw new KitError("config-missing", "ciLine needs a loaded kit.config.json (github.repo and ci).", { exit: EXIT.usage });
  if (!github || typeof github.get !== "function") throw new KitError("github-missing", "ciLine needs a GitHub reader.", { exit: EXIT.usage });
  if (sha === undefined && runId === undefined) throw new KitError("ci-run-unnamed", "Name the run: --sha <commit> or --run <id>.", { exit: EXIT.usage });
  if (sha !== undefined && !/^[a-f0-9]{40}$/.test(String(sha))) throw new KitError("bad-sha", `Not a full commit sha: ${JSON.stringify(sha)}`, { exit: EXIT.usage });
  if (runId !== undefined && !(Number.isInteger(Number(runId)) && Number(runId) > 0)) throw new KitError("bad-run-id", `Not a run id: ${JSON.stringify(runId)}`, { exit: EXIT.usage });

  let run;
  if (runId !== undefined) {
    run = await github.get(`repos/${repo}/actions/runs/${Number(runId)}`);
    if (!isObject(run) || !run.id) throw new KitError("no-run", `GitHub returned no run ${runId} for ${repo}.`);
    if (sha !== undefined && run.head_sha !== sha) throw new KitError("run-sha-mismatch", `Run ${runId} is for ${String(run.head_sha).slice(0, 7)}, not ${sha.slice(0, 7)}.`);
  } else {
    const listed = await github.get(`repos/${repo}/actions/runs?head_sha=${sha}&per_page=100`);
    const candidates = (Array.isArray(listed?.workflow_runs) ? listed.workflow_runs : [])
      .filter((candidate) => candidate.head_sha === sha && workflowFile(candidate.path) === config.ci.workflow_path
        && (candidate.repository?.full_name ?? repo) === repo)
      .sort((a, b) => (Number(b.run_number ?? 0) - Number(a.run_number ?? 0)) || (Date.parse(b.created_at ?? 0) - Date.parse(a.created_at ?? 0)));
    if (!candidates.length) throw new KitError("no-run", `No ${config.ci.workflow_name ?? "CI"} run of ${config.ci.workflow_path} for ${sha.slice(0, 7)} in ${repo}.`);
    run = candidates[0];
  }
  if (run.status !== "completed") throw new KitError("ci-run-not-finished", `CI run ${run.id} is ${run.status ?? "not finished"}; its minutes are recorded once it completes.`);
  if (!/^[a-f0-9]{40}$/.test(String(run.head_sha))) throw new KitError("no-run", `CI run ${run.id} names no commit.`);

  const attempt = Number(run.run_attempt ?? 1) || 1;
  const rawJobs = await listJobs(github, repo, run.id, attempt);
  const lanes = config.ci.lanes ?? {};
  const laneOf = (jobName) => {
    if (lanes.required?.jobs?.includes(jobName)) return "required";
    if (lanes.release?.jobs?.includes(jobName)) return "release";
    if (/^nightly\b/i.test(jobName)) return "nightly";
    return null;
  };
  const jobs = rawJobs.map((job) => ({
    name: String(job.name ?? "job"),
    minutes: round1(minutesBetween(job.started_at, job.completed_at)),
    os: osOf(job),
    conclusion: job.conclusion ?? null,
  }));
  const laneSet = new Set(jobs.map((job) => laneOf(job.name)).filter(Boolean));
  const lane = run.event === "schedule" ? "nightly" : laneSet.size === 1 ? [...laneSet][0] : "mixed";
  const over_budget = ["required", "release"].some((name) => {
    const budget = lanes[name]?.budget_minutes;
    if (!Number.isFinite(budget)) return false;
    return jobs.some((job) => laneOf(job.name) === name && job.minutes > budget);
  });
  const starts = rawJobs.map((job) => Date.parse(job.started_at ?? "")).filter(Number.isFinite);
  const ends = rawJobs.map((job) => Date.parse(job.completed_at ?? "")).filter(Number.isFinite);
  const span = starts.length && ends.length ? Math.max(0, (Math.max(...ends) - Math.min(...starts)) / 60000) : 0;
  const ci_minutes = round1(rawJobs.reduce((sum, job) => sum + minutesBetween(job.started_at, job.completed_at), 0));

  const line = {
    schema: LINE_SCHEMA,
    id: newLineId({ now }),
    at: nowIso(now),
    project: repo,
    ...(typeof config.plugin?.id === "string" ? { plugin: config.plugin.id } : {}),
    kind: "ci",
    tier: null,
    check: `ci-${lane}`,
    model: null,
    host: "ci",
    runner: "github-actions",
    base: null,
    head: run.head_sha,
    outcome: OUTCOME_OF_CONCLUSION[run.conclusion] ?? "failed",
    findings: [],
    minutes: round1(span),
    cost: { usd: null, source: "unknown" },
    ci_minutes,
    ci: { repo, run_id: Number(run.id), run_attempt: attempt, lane, over_budget, jobs },
    note: `${config.ci.workflow_name ?? "CI"} run ${run.run_number ?? run.id}, attempt ${attempt}, ${run.event ?? "event unknown"}: ${run.conclusion ?? "no conclusion"}`.slice(0, 280),
  };
  return assertLine(line);
}

// ---------------------------------------------------------------------------
// Summary for grading (plan §5).

/**
 * Per check and tier: runs, distinct findings (carried ones are not counted
 * again), how many are real, p99 and important by their latest judgement
 * (grade lines update a finding's judgement but are not runs), minutes and
 * known cost. Sorted by check, then tier.
 */
export function summarize({ lines = [] } = {}) {
  const judgement = new Map();
  for (const line of lines) {
    for (const finding of line?.findings ?? []) {
      if (finding.status === "carried") continue;
      judgement.set(finding.id, { real: finding.real, p99: finding.p99, severity: finding.severity });
    }
  }
  const groups = new Map();
  for (const line of lines) {
    if (!isObject(line) || line.kind === "grade") continue;
    const tier = line.tier ?? null;
    const key = `${line.check}\u0000${tier}`;
    if (!groups.has(key)) groups.set(key, { check: line.check, tier, runs: 0, ids: new Set(), minutes: 0, cost: 0, costKnown: false });
    const group = groups.get(key);
    group.runs += 1;
    group.minutes += Number(line.minutes) || 0;
    if (typeof line.cost?.usd === "number") { group.cost += line.cost.usd; group.costKnown = true; }
    for (const finding of line.findings ?? []) if (finding.status !== "carried") group.ids.add(finding.id);
  }
  const count = (ids, test) => [...ids].filter((id) => test(judgement.get(id) ?? {})).length;
  return [...groups.values()]
    .sort((a, b) => (a.check < b.check ? -1 : a.check > b.check ? 1 : String(a.tier ?? "~") < String(b.tier ?? "~") ? -1 : String(a.tier ?? "~") > String(b.tier ?? "~") ? 1 : 0))
    .map((group) => ({
      check: group.check,
      tier: group.tier,
      runs: group.runs,
      findings: group.ids.size,
      real: count(group.ids, (j) => j.real === true),
      p99: count(group.ids, (j) => j.p99 === true),
      important: count(group.ids, (j) => j.severity === "important"),
      minutes: round1(group.minutes),
      cost_usd: group.costKnown ? Math.round(group.cost * 10000) / 10000 : null,
    }));
}
