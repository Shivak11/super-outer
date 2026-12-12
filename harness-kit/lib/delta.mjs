/**
 * Delta reviews (DESIGN.md §3.10, §7.2): a follow-up review re-checks only
 * what the diff touched.
 *
 *   planDelta(input)  decides delta or full and writes the reviewer's brief.
 *   (a reviewer, usually a model, re-checks the brief)
 *   mergeDelta(...)   validates the reviewer's answer: every re-checked earlier
 *                     finding gets exactly one status (fixed, partly-fixed,
 *                     open); every other earlier finding is carried, not
 *                     re-tested, and never claimed fixed; new findings off the
 *                     touched surfaces go to off_surface, never dropped.
 *   toLedgerLine(...) turns the output into one ledger line.
 *
 * The input's base, previous findings and history come from the ledger
 * (ledger.deltaBasis), never copied by hand: a ledger line writes a carried
 * finding as "carried", and only deltaBasis gives it back its earlier status.
 * base_is_ancestor comes from git (baseIsAncestor); anything but true is
 * treated as not proven and asks for a full run.
 *
 * The kit never judges a finding itself. Environment problems never enter a
 * delta: they go to report-env, and a reviewer answer that carries one in its
 * findings is refused.
 *
 * Node >= 20, ESM, no dependencies. git runs through an injectable `run`
 * (spawnSync shape), with an argument array, never a shell.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";

import { EXIT, KitError, firstLine, matchesAny, nowIso } from "./util.mjs";
import { SchemaError, loadSchema, validate } from "./schema.mjs";
import { newFindingId, newLineId, validateLine } from "./ledger.mjs";

/** Deltas allowed after a full run before the next run must be full (DESIGN.md §7.2: N = 3). */
export const DEFAULT_MAX_DELTAS = 3;

const OUTPUT_SCHEMA = "harness-kit/delta-output@1";
const LINE_SCHEMA = "harness-kit/ledger-line@1";
const CARRIED_NOTE = "carried, not re-tested";
const RECHECK_STATUSES = Object.freeze(["fixed", "partly-fixed", "open"]);
const SEVERITIES = Object.freeze(["important", "nit", "pre-existing"]);
const NEW_FINDING_FIELDS = Object.freeze(["id", "title", "severity", "surface", "real", "p99", "paths"]);
const EARLIER_FIELDS = Object.freeze(["id", "status", "evidence", "regressed"]);
const FINDING_ID = /^F-[a-f0-9]{10}$/;
const SURFACE_ID = /^[a-z0-9][a-z0-9:._-]*$/;
const NAME_STATUS = new Set(["A", "M", "D", "R", "C", "T"]);

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const unique = (values) => [...new Set(values)];
const oneLine = (text) => String(text ?? "").replace(/\s+/gu, " ").trim();
const cut = (text, max) => (text.length > max ? `${text.slice(0, max - 3)}...` : text);
const normalizePath = (p) => path.posix.normalize(String(p)).replace(/^(\.\/)+/, "");

function schemaFailure(name, errors) {
  const error = new SchemaError(name, errors);
  error.exit = EXIT.failed;
  return error;
}

// ---------------------------------------------------------------------------
// The diff.

const SAFE_REVISION = /^[A-Za-z0-9._/@^~{}:-]+$/;

function parseNameStatus(text) {
  const files = [];
  const push = (code, first, second) => {
    const letter = String(code ?? "").charAt(0);
    if (letter === "R" || letter === "C") {
      if (first === undefined || second === undefined) throw new KitError("git-diff-unparsed", `git diff gave a ${letter} entry without both paths.`);
      files.push({ path: second, status: letter, old_path: first });
    } else {
      if (first === undefined) throw new KitError("git-diff-unparsed", `git diff gave a ${code} entry without a path.`);
      // U (unmerged), X (unknown) and B (broken pair) cannot come from a diff of two commits; count them as changed.
      files.push({ path: first, status: NAME_STATUS.has(letter) ? letter : "M" });
    }
  };
  if (text.includes("\0")) {
    const tokens = text.split("\0");
    if (tokens.at(-1) === "") tokens.pop();
    for (let i = 0; i < tokens.length;) {
      const code = tokens[i];
      const twoPaths = code.startsWith("R") || code.startsWith("C");
      push(code, tokens[i + 1], twoPaths ? tokens[i + 2] : undefined);
      i += twoPaths ? 3 : 2;
    }
  } else {
    for (const line of text.split("\n")) {
      if (line.trim() === "") continue;
      const [code, first, second] = line.split("\t");
      push(code, first, second);
    }
  }
  return files;
}

/**
 * The files changed between base and head: `git diff --name-status -M -z
 * base...head` (changes on head since the merge base). A rename or copy
 * gives `old_path`. Refs that could be read as options are refused.
 */
export function changedFiles({ root, base, head, run = spawnSync } = {}) {
  if (typeof root !== "string" || root === "") throw new KitError("bad-root", "changedFiles needs the repository folder.", { exit: EXIT.usage });
  checkRevisions([["base", base], ["head", head]]);
  const result = run("git", ["-C", root, "diff", "--name-status", "-M", "-z", "--no-color", `${base}...${head}`, "--"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result?.error) {
    throw new KitError(result.error.code === "ENOENT" ? "git-missing" : "git-diff-failed", `git could not run: ${result.error.message}`);
  }
  if (result?.status !== 0) {
    throw new KitError("git-diff-failed", `git diff ${base}...${head} failed: ${firstLine(result?.stderr) || `exit ${result?.status}`}`);
  }
  return parseNameStatus(String(result.stdout ?? ""));
}

/** Refs that could be read as options, or that name a range, are refused before git runs. */
function checkRevisions(revisions) {
  for (const [name, value] of revisions) {
    if (typeof value !== "string" || !SAFE_REVISION.test(value) || value.startsWith("-") || value.includes("..")) {
      throw new KitError("bad-revision", `Not a usable ${name} revision: ${JSON.stringify(value)}`, { exit: EXIT.usage });
    }
  }
}

/**
 * The delta input's base_is_ancestor, from `git merge-base --is-ancestor base
 * head`: true when base is in head's history, false when it is not (history
 * was rewritten, or base is unknown here). Any other git failure throws.
 */
export function baseIsAncestor({ root, base, head, run = spawnSync } = {}) {
  if (typeof root !== "string" || root === "") throw new KitError("bad-root", "baseIsAncestor needs the repository folder.", { exit: EXIT.usage });
  checkRevisions([["base", base], ["head", head]]);
  const result = run("git", ["-C", root, "merge-base", "--is-ancestor", base, head], { encoding: "utf8" });
  if (result?.error) {
    throw new KitError(result.error.code === "ENOENT" ? "git-missing" : "git-ancestry-failed", `git could not run: ${result.error.message}`);
  }
  if (result?.status === 0) return true;
  if (result?.status === 1) return false;
  // 128: a revision git does not know. A base that is not in this clone is not a proven ancestor.
  if (result?.status === 128 && /not a valid commit|unknown revision|bad object|Not a valid object name/i.test(String(result?.stderr ?? ""))) return false;
  throw new KitError("git-ancestry-failed", `git merge-base --is-ancestor ${base} ${head} failed: ${firstLine(result?.stderr) || `exit ${result?.status}`}`);
}

const pathsOf = (file) => unique([file.path, file.old_path].filter((p) => typeof p === "string" && p !== "").map(normalizePath));

/**
 * Which surfaces the changed files reach. A file's new path and its rename
 * source both count. Paths matching `ignore` select no surface and are not
 * unmapped; every other path that matches no surface is unmapped.
 */
export function touchedSurfaces({ files = [], surfaces = [], ignore = [] } = {}) {
  const because = new Map(surfaces.map((surface) => [surface.id, []]));
  const unmapped = [];
  for (const file of files) {
    for (const changed of pathsOf(file)) {
      if (matchesAny(changed, ignore)) continue;
      let mapped = false;
      for (const surface of surfaces) {
        if (!matchesAny(changed, surface.paths ?? [])) continue;
        mapped = true;
        const list = because.get(surface.id);
        if (!list.includes(changed)) list.push(changed);
      }
      if (!mapped && !unmapped.includes(changed)) unmapped.push(changed);
    }
  }
  return {
    touched: surfaces.filter((surface) => because.get(surface.id).length).map((surface) => ({ id: surface.id, because: because.get(surface.id) })),
    untouched: surfaces.filter((surface) => !because.get(surface.id).length).map((surface) => surface.id),
    unmapped,
  };
}

// ---------------------------------------------------------------------------
// The plan.

function checkInput(input) {
  const errors = validate(loadSchema("delta-input"), input);
  if (errors.length) throw schemaFailure("delta-input", errors);
  const problems = [];
  const surfaceIds = new Set();
  for (const surface of input.surfaces) {
    if (surfaceIds.has(surface.id)) problems.push(`surface ${surface.id} is in the surface map twice`);
    surfaceIds.add(surface.id);
  }
  const findingIds = new Set();
  for (const finding of input.previous?.findings ?? []) {
    if (findingIds.has(finding.id)) problems.push(`earlier finding ${finding.id} is listed twice`);
    findingIds.add(finding.id);
  }
  if (problems.length) throw new KitError("delta-input-invalid", `The delta input cannot be planned: ${problems[0]}`, { exit: EXIT.failed, details: problems });
}

/** The first full-run reason that applies, in DESIGN.md §7.2's order, or null. */
function fullReason(input, changed, unmapped) {
  if (input.policy.force_full === true) return "asked";
  if (input.previous === null) return "no-previous";
  // Fail closed: a missing value is not proof that history was kept.
  if (input.base_is_ancestor !== true) return "base-not-ancestor";
  if (input.tier === "T3") return "tier-T3";
  if (changed.some((p) => matchesAny(p, input.shared_core))) return "shared-core-touched";
  if (input.surfaces_map_file && changed.includes(normalizePath(input.surfaces_map_file))) return "surfaces-map-changed";
  if (unmapped.length) return "unmapped-paths";
  if (input.history.deltas_since_full >= input.policy.max_deltas) return "delta-limit";
  return null;
}

const briefSurface = (surface, because) => ({
  id: surface.id,
  name: surface.name,
  journeys: surface.journeys ?? [],
  seats: surface.seats ?? [],
  probes: surface.probes ?? [],
  because,
});

/**
 * Decides delta or full from a delta-input (schema-checked) and writes the
 * reviewer's brief. In delta mode, an earlier finding is re-checked when its
 * surface is touched or one of its paths changed, whatever its status (a fixed
 * one is re-checked for regression); every other earlier finding is carried.
 * In full mode every surface is in scope and every earlier finding is re-checked.
 */
export function planDelta(input) {
  checkInput(input);
  const files = input.diff.files;
  const changed = unique(files.flatMap(pathsOf));
  const { touched, untouched, unmapped } = touchedSurfaces({ files, surfaces: input.surfaces, ignore: input.ignore });
  const previous = input.previous?.findings ?? [];
  const full_reason = fullReason(input, changed, unmapped);

  if (full_reason) {
    const diffBecause = new Map(touched.map((entry) => [entry.id, entry.because]));
    const all = input.surfaces.map((surface) => ({ id: surface.id, because: diffBecause.get(surface.id) ?? [`full run (${full_reason})`] }));
    return {
      mode: "full-required",
      full_reason,
      touched_surfaces: all,
      untouched_surfaces: [],
      unmapped_paths: unmapped,
      recheck: previous.map((finding) => finding.id),
      carried: [],
      brief: {
        surfaces: input.surfaces.map((surface, index) => briefSurface(surface, all[index].because)),
        recheck: previous,
      },
    };
  }

  const touchedIds = new Set(touched.map((entry) => entry.id));
  const changedSet = new Set(changed);
  const recheck = [];
  const carried = [];
  for (const finding of previous) {
    const onTouchedSurface = finding.surface !== null && touchedIds.has(finding.surface);
    const pathChanged = (finding.paths ?? []).some((p) => changedSet.has(normalizePath(p)));
    (onTouchedSurface || pathChanged ? recheck : carried).push(finding.id);
  }
  const surfaceById = new Map(input.surfaces.map((surface) => [surface.id, surface]));
  const recheckSet = new Set(recheck);
  return {
    mode: "delta",
    full_reason: null,
    touched_surfaces: touched,
    untouched_surfaces: untouched,
    unmapped_paths: unmapped,
    recheck,
    carried,
    brief: {
      surfaces: touched.map((entry) => briefSurface(surfaceById.get(entry.id), entry.because)),
      recheck: previous.filter((finding) => recheckSet.has(finding.id)),
    },
  };
}

// ---------------------------------------------------------------------------
// The merge.

const sameList = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => value === b[index]);

function assertSamePlan(given, expected) {
  const differs = [];
  if (!isObject(given)) differs.push("the plan is not an object");
  else {
    if (given.mode !== expected.mode) differs.push(`mode ${given.mode} (expected ${expected.mode})`);
    if (given.full_reason !== expected.full_reason) differs.push(`full_reason ${given.full_reason} (expected ${expected.full_reason})`);
    if (!sameList(given.recheck, expected.recheck)) differs.push("the findings to re-check");
    if (!sameList(given.carried, expected.carried)) differs.push("the carried findings");
  }
  if (differs.length) {
    throw new KitError("delta-plan-mismatch", `The plan does not match its delta input (${differs.join("; ")}). Plan again from the same input.`, { exit: EXIT.failed, details: differs });
  }
}

function readNewFinding(item, index, { input, fatal }) {
  const where = `new_findings[${index}]`;
  if (!isObject(item)) { fatal.push(`${where} is not an object`); return null; }
  const extra = Object.keys(item).filter((key) => !NEW_FINDING_FIELDS.includes(key));
  if (extra.length) {
    fatal.push(`${where} has fields a finding does not have (${extra.join(", ")}); environment problems go to kit report-env, never into findings`);
    return null;
  }
  const before = fatal.length;
  const title = typeof item.title === "string" ? oneLine(item.title) : "";
  if ([...title].length < 3 || [...title].length > 160) fatal.push(`${where}: the title must be one line of 3 to 160 characters`);
  if (!SEVERITIES.includes(item.severity)) fatal.push(`${where}: severity must be important, nit or pre-existing`);
  const surface = item.surface ?? null;
  if (surface !== null && (typeof surface !== "string" || !SURFACE_ID.test(surface))) fatal.push(`${where}: surface must be a surface id or null`);
  for (const key of ["real", "p99"]) {
    if (item[key] !== undefined && item[key] !== null && typeof item[key] !== "boolean") fatal.push(`${where}: ${key} must be true, false or null`);
  }
  if (item.paths !== undefined && !(Array.isArray(item.paths) && item.paths.every((p) => typeof p === "string" && p !== ""))) {
    fatal.push(`${where}: paths must be a list of repo paths`);
  }
  if (item.id !== undefined && (typeof item.id !== "string" || !FINDING_ID.test(item.id))) fatal.push(`${where}: id must look like F- and 10 hex digits`);
  if (fatal.length > before) return null;
  const id = item.id ?? newFindingId({ check: input.check, surface, title, seed: `${input.project}|${input.head}` });
  return {
    id,
    title,
    severity: item.severity,
    surface,
    real: item.real ?? null,
    p99: item.p99 ?? null,
    ...(item.paths ? { paths: item.paths.map(normalizePath) } : {}),
  };
}

/**
 * Validates the reviewer's answer against the plan and produces the delta
 * output (schema-checked). The plan, when given, must be the one planDelta
 * makes from this input. Throws KitError "delta-invalid" (exit 1, details =
 * every problem) when a re-checked finding has no status or more than one, a
 * status or evidence is missing or wrong, or a new finding is malformed.
 * A status given for a carried finding is ignored with a line in `problems`.
 */
export function mergeDelta({ input, plan, reviewer } = {}) {
  const expected = planDelta(input);
  if (plan !== undefined && plan !== null) assertSamePlan(plan, expected);
  const fatal = [];
  const problems = [];
  const previous = input.previous?.findings ?? [];
  const previousById = new Map(previous.map((finding) => [finding.id, finding]));
  const recheckSet = new Set(expected.recheck);
  const carriedSet = new Set(expected.carried);
  const knownSurfaces = new Set(input.surfaces.map((surface) => surface.id));

  if (!isObject(reviewer)) fatal.push("the reviewer's answer must be an object with earlier and new_findings");
  const earlierIn = isObject(reviewer) ? reviewer.earlier ?? [] : [];
  const newIn = isObject(reviewer) ? reviewer.new_findings ?? [] : [];
  if (!Array.isArray(earlierIn)) fatal.push("earlier must be a list");
  if (!Array.isArray(newIn)) fatal.push("new_findings must be a list");
  if (isObject(reviewer)) {
    for (const key of Object.keys(reviewer)) if (!["earlier", "new_findings"].includes(key)) problems.push(`the answer's field ${key} is not part of a delta and was ignored`);
  }

  const statusById = new Map();
  const givenTwice = new Set();
  (Array.isArray(earlierIn) ? earlierIn : []).forEach((item, index) => {
    if (!isObject(item) || typeof item.id !== "string") { fatal.push(`earlier[${index}] has no finding id`); return; }
    if (carriedSet.has(item.id)) {
      problems.push(`${item.id} is carried (nothing it sits on changed), so the status ${JSON.stringify(item.status)} given for it was ignored; it stays carried, not re-tested`);
      return;
    }
    if (!recheckSet.has(item.id)) { problems.push(`${item.id} is not an earlier finding of this check; its status was ignored`); return; }
    if (statusById.has(item.id)) { givenTwice.add(item.id); return; }
    statusById.set(item.id, item);
    const extra = Object.keys(item).filter((key) => !EARLIER_FIELDS.includes(key));
    if (extra.length) fatal.push(`earlier[${index}] (${item.id}) has fields a re-check does not have (${extra.join(", ")})`);
    if (!RECHECK_STATUSES.includes(item.status)) fatal.push(`${item.id}: the status must be fixed, partly-fixed or open, not ${JSON.stringify(item.status)}`);
    const evidence = typeof item.evidence === "string" ? oneLine(item.evidence) : "";
    if ([...evidence].length < 3 || [...evidence].length > 400) fatal.push(`${item.id}: evidence must be one line of 3 to 400 characters saying how it was re-checked`);
  });
  for (const id of givenTwice) fatal.push(`${id} was given a status more than once`);
  for (const id of expected.recheck) if (!statusById.has(id)) fatal.push(`${id} had to be re-checked but has no status (fixed, partly-fixed or open)`);

  const inScope = new Set(expected.touched_surfaces.map((entry) => entry.id));
  const full = expected.mode === "full-required";
  const new_findings = [];
  const off_surface = [];
  const newIds = new Set();
  (Array.isArray(newIn) ? newIn : []).forEach((item, index) => {
    const finding = readNewFinding(item, index, { input, fatal });
    if (!finding) return;
    if (previousById.has(finding.id)) {
      fatal.push(`new_findings[${index}] has the id of earlier finding ${finding.id}; report it under earlier instead`);
      return;
    }
    if (newIds.has(finding.id)) { problems.push(`new finding ${finding.id} was reported twice; it is kept once`); return; }
    newIds.add(finding.id);
    if (finding.surface !== null && !knownSurfaces.has(finding.surface)) problems.push(`new finding ${finding.id} names surface ${finding.surface}, which is not in the surface map`);
    const onSurface = full ? finding.surface === null || knownSurfaces.has(finding.surface) : finding.surface !== null && inScope.has(finding.surface);
    (onSurface ? new_findings : off_surface).push(finding);
  });

  if (fatal.length) {
    throw new KitError("delta-invalid", `The reviewer's answer cannot be merged: ${fatal[0]}${fatal.length > 1 ? ` (and ${fatal.length - 1} more)` : ""}`, { exit: EXIT.failed, details: fatal });
  }

  const unknownBefore = (id) => `${id} came in with the status "carried", so its earlier status is unknown and a fixed finding that came back cannot be marked regressed; build the input's previous findings with ledger.deltaBasis`;
  const earlier = expected.recheck.map((id) => {
    const given = statusById.get(id);
    const before = previousById.get(id);
    if (before.status === "carried") problems.push(unknownBefore(id));
    const regressed = before.status === "fixed" && given.status !== "fixed";
    if (given.regressed !== undefined && given.regressed !== regressed) {
      problems.push(`${id}: regressed is ${regressed} (it was ${before.status} before and is ${given.status} now), not ${given.regressed}`);
    }
    return { id, status: given.status, ...(regressed ? { regressed: true } : {}), evidence: oneLine(given.evidence) };
  });
  const carried = expected.carried.map((id) => {
    const before = previousById.get(id);
    if (before.surface !== null && !knownSurfaces.has(before.surface)) problems.push(`${id} sits on surface ${before.surface}, which is not in the surface map; it was carried`);
    if (before.status === "carried") problems.push(unknownBefore(id));
    return { id, previous_status: before.status, note: CARRIED_NOTE };
  });

  const output = {
    schema: OUTPUT_SCHEMA,
    project: input.project,
    check: input.check,
    base: input.base,
    head: input.head,
    mode: expected.mode,
    full_reason: expected.full_reason,
    touched_surfaces: expected.touched_surfaces,
    untouched_surfaces: expected.untouched_surfaces,
    unmapped_paths: expected.unmapped_paths,
    earlier,
    carried,
    new_findings,
    off_surface,
    problems: problems.map((problem) => cut(problem, 300)),
  };
  const errors = validate(loadSchema("delta-output"), output);
  if (errors.length) throw schemaFailure("delta-output", errors);
  return output;
}

// ---------------------------------------------------------------------------
// The ledger line.

/**
 * One ledger line for a merged delta. Re-checked findings keep their status
 * (with regressed), carried ones are written as "carried" (the next round
 * reads their earlier status back with ledger.deltaBasis), new and
 * off-surface ones as "new". A delta-mode run is kind "delta-review"; a
 * full-required run is kind "review" with delta.mode "full". `run` gives
 * { model, host, runner, minutes, cost, plugin } and may add { outcome,
 * env_reports, refs, note, now }; environment reports go only in env_reports.
 */
/** A finding's paths as the ledger keeps them (so ledger.deltaBasis can hand them to the next round), or nothing. */
const findingPaths = (finding) => {
  const paths = Array.isArray(finding?.paths) ? unique(finding.paths.filter((item) => typeof item === "string" && item !== "")) : [];
  return paths.length ? { paths: paths.slice(0, 50) } : {};
};

export function toLedgerLine({ input, output, run = {} } = {}) {
  if (!isObject(input) || !isObject(output)) throw new KitError("delta-invalid", "toLedgerLine needs the delta input and its merged output.", { exit: EXIT.usage });
  const mismatched = ["project", "check", "base", "head"].filter((key) => input[key] !== output[key]);
  if (mismatched.length) throw new KitError("delta-mismatch", `The output is not from this input (${mismatched.join(", ")} differ).`, { exit: EXIT.failed });
  const now = run.now ?? (() => new Date());
  const previousById = new Map((input.previous?.findings ?? []).map((finding) => [finding.id, finding]));
  const fromPrevious = (id, status, extra = {}) => {
    const before = previousById.get(id);
    if (!before) throw new KitError("delta-mismatch", `Finding ${id} is not an earlier finding of this input.`, { exit: EXIT.failed });
    return { id, title: before.title, severity: before.severity, real: before.real ?? null, p99: before.p99 ?? null, status, surface: before.surface ?? null, ...findingPaths(before), ...extra };
  };
  const asNew = (finding) => ({ id: finding.id, title: finding.title, severity: finding.severity, real: finding.real ?? null, p99: finding.p99 ?? null, status: "new", surface: finding.surface ?? null, ...findingPaths(finding) });
  const findings = [
    ...output.earlier.map((entry) => fromPrevious(entry.id, entry.status, entry.regressed ? { regressed: true } : {})),
    ...output.carried.map((entry) => fromPrevious(entry.id, "carried")),
    ...output.new_findings.map(asNew),
    ...output.off_surface.map(asNew),
  ];
  const full = output.mode !== "delta";
  const line = {
    schema: LINE_SCHEMA,
    id: run.id ?? newLineId({ now }),
    at: run.at ?? nowIso(now),
    project: input.project,
    ...(run.plugin !== undefined ? { plugin: run.plugin } : {}),
    kind: full ? "review" : "delta-review",
    tier: input.tier,
    check: input.check,
    model: run.model ?? null,
    host: run.host,
    runner: run.runner,
    base: input.base,
    head: input.head,
    outcome: run.outcome ?? "completed",
    findings,
    minutes: run.minutes,
    cost: run.cost ?? { usd: null, source: "unknown" },
    ci_minutes: null,
    delta: {
      of: input.previous?.ledger_line ?? null,
      mode: full ? "full" : "delta",
      full_reason: output.full_reason,
      deltas_since_full: full ? 0 : input.history.deltas_since_full + 1,
    },
    ...(Array.isArray(run.env_reports) && run.env_reports.length ? { env_reports: unique(run.env_reports) } : {}),
    ...(run.refs !== undefined ? { refs: run.refs } : {}),
    ...(run.note !== undefined ? { note: run.note } : {}),
  };
  const errors = validateLine(line);
  if (errors.length) throw schemaFailure("ledger-line", errors);
  return line;
}
