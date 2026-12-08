#!/usr/bin/env node
// Pulls a sample of recent traces from one Langfuse project, spread across
// features and days, masks emails, phone numbers and tokens, and writes the
// result to a file readable only by the owner.
//
//   node sample-traces.mjs --profile <name> --expect-project <id> --out <file>
//        [--cap 100] [--pool <n>] [--days 14] [--environment <name>]
//        [--feature-from name|traceName|metadata.<key>] [--fields <list>]
//        [--exclude <file>]... [--continue <earlier sample file>]
//
// --exclude names a file of trace ids already sampled: an earlier sample file,
// or one id per line. It may be given more than once. Excluded traces do not
// count toward the pool, so a batch is not made smaller by them. A trace
// with several root observations counts once.
// --continue names the last sample file. Reading starts from the cursor that
// file records, in the same time window, and its traces are excluded too.
//
// It prints the project it is about to read before it reads anything, and
// stops when the profile's keys open a different project from the one the
// plan file records (--expect-project). At most --pool traces are fetched,
// newest first (default five times the cap, never more than 5,000), and at
// most --cap are kept. Days are counted in UTC.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  UserError, confirmProject, folderSalt, langfuseApi, loadProfile, maskText, maskValue, parseArgs, startFromCommandLine, writePrivateFile,
} from "./langfuse-common.mjs";

export const DEFAULT_FIELDS = Object.freeze(["id", "traceId", "name", "startTime", "userId", "sessionId", "environment", "input", "output", "metadata"]);
export const MAX_CAP = 1000;
export const MAX_POOL = 5000;
const PAGE = 100;

const readPath = (object, dotted) => dotted.split(".").reduce((value, key) => (value && typeof value === "object" ? value[key] : undefined), object);

/** How many requests in a row may add no new trace before the run stops. */
export const IDLE_REQUESTS = 25;

/**
 * Reads root observations from Langfuse's Observations API v2 page by page,
 * newest first, groups them by trace id, and keeps at most `pool` traces that
 * are not in `exclude`. A trace with several root observations is kept once,
 * as its first one, and the number of roots is recorded on it.
 *
 * Pages may be shorter than the limit, or empty while a cursor is still
 * given, so the budget is counted in what the pages actually held: the run
 * may see every excluded trace once plus the pool, and stops early only after
 * IDLE_REQUESTS requests in a row that brought no trace it had not seen.
 * `stoppedBecause` is "filled", "no-more-traces" or "budget-exhausted".
 */
export const pullObservations = ({ profile, run, env, pool, from, environment, cursor: startCursor = null, exclude = new Set() }) => {
  const traces = new Map();
  const seen = new Set();
  let cursor = startCursor;
  let requests = 0;
  let skipped = 0;
  let idle = 0;
  let excludedSeen = 0;
  const ceiling = pool + exclude.size + IDLE_REQUESTS * 4;
  let stoppedBecause = "filled";
  while (traces.size < pool) {
    if (idle >= IDLE_REQUESTS || requests >= ceiling) { stoppedBecause = "budget-exhausted"; break; }
    // Ask for the traces still needed plus the excluded ones not yet passed,
    // so a batch without exclusions stops exactly where it filled.
    const limit = Math.max(1, Math.min(PAGE, pool - traces.size + (exclude.size - excludedSeen)));
    const args = ["observations", "list", "--is-root-observation=true", "--from-start-time", from, "--limit", String(limit), "--fields", "core,basic,io,metadata"];
    if (environment) args.push("--environment", environment);
    if (cursor) args.push("--cursor", cursor);
    const body = langfuseApi({ profile, args, run, env });
    requests += 1;
    const data = Array.isArray(body?.data) ? body.data : [];
    let added = 0;
    for (const row of data) {
      const traceId = String(row.traceId ?? row.id ?? "");
      if (traces.has(traceId)) { traces.get(traceId).rootObservations += 1; continue; }
      if (seen.has(traceId)) continue;
      seen.add(traceId);
      added += 1;
      if (exclude.has(traceId) || exclude.has(String(row.id ?? ""))) { skipped += 1; excludedSeen += 1; continue; }
      if (traces.size < pool) traces.set(traceId, { ...row, rootObservations: 1 });
    }
    idle = added ? 0 : idle + 1;
    cursor = body?.meta?.cursor ?? null;
    if (!cursor) { stoppedBecause = traces.size < pool ? "no-more-traces" : "filled"; break; }
  }
  return { rows: [...traces.values()], requests, cursor, skipped, stoppedBecause };
};

/** The trace ids in a file: an earlier sample file, a JSON list, JSON Lines, or one id per line. */
export const readSampledIds = (file, { readFile = (target) => fs.readFileSync(target, "utf8") } = {}) => {
  let text;
  try { text = readFile(file).trim(); } catch { throw new UserError(`The file ${file} could not be read.`); }
  const ids = new Set();
  const add = (entry) => {
    if (typeof entry === "string" || typeof entry === "number") { if (String(entry).trim()) ids.add(String(entry).trim()); return; }
    if (entry && typeof entry === "object") for (const key of ["traceId", "id"]) if (entry[key] !== undefined && entry[key] !== null) ids.add(String(entry[key]));
  };
  if (!text) return ids;
  let parsed;
  try { parsed = JSON.parse(text); } catch {}
  if (Array.isArray(parsed)) parsed.forEach(add);
  else if (parsed && typeof parsed === "object") {
    if (Array.isArray(parsed.sampled_trace_ids)) parsed.sampled_trace_ids.forEach(add);
    if (Array.isArray(parsed.sample)) parsed.sample.forEach(add);
    if (!Array.isArray(parsed.sampled_trace_ids) && !Array.isArray(parsed.sample)) add(parsed);
  } else {
    for (const line of text.split(/\r?\n/).map((entry) => entry.trim()).filter(Boolean)) {
      if (line.startsWith("{")) {
        try { add(JSON.parse(line)); continue; } catch { throw new UserError(`A line in ${file} starts like JSON but is not valid JSON.`); }
      }
      add(line);
    }
  }
  return ids;
};

/**
 * Picks up to `cap` rows, taking one feature at a time in turn, and inside each
 * feature one day at a time in turn, so no feature or day crowds out another.
 */
export const spreadSample = (rows, { cap, featureFrom = "name" }) => {
  const features = new Map();
  for (const row of rows) {
    const feature = String(readPath(row, featureFrom) ?? "unknown");
    const day = String(row.startTime ?? "").slice(0, 10) || "unknown";
    if (!features.has(feature)) features.set(feature, new Map());
    const days = features.get(feature);
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(row);
  }
  const interleave = (lists) => {
    const merged = [];
    for (let round = 0; lists.some((list) => list.length > round); round += 1) {
      for (const list of lists) if (list.length > round) merged.push(list[round]);
    }
    return merged;
  };
  const perFeature = [...features.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([feature, days]) =>
    interleave([...days.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([day, list]) => list.map((row) => ({ row, feature, day })))));
  return interleave(perFeature).slice(0, cap);
};

/** Keeps only the named fields; a dotted name keeps one part of a nested object. */
export const keepFields = (row, fields) => {
  const kept = {};
  for (const field of fields) {
    const value = readPath(row, field);
    if (value === undefined) continue;
    const parts = field.split(".");
    let target = kept;
    for (const part of parts.slice(0, -1)) target = (target[part] ??= {});
    target[parts.at(-1)] = value;
  }
  return kept;
};

/**
 * Masks the sample. Refuses when the data has an email field and masking
 * replaced nothing, because that means masking did not run on it.
 */
const hasEmailField = (value) => {
  if (Array.isArray(value)) return value.some(hasEmailField);
  if (value && typeof value === "object") {
    return Object.entries(value).some(([key, entry]) => (/e-?mail/i.test(key) && typeof entry === "string" && entry !== "") || hasEmailField(entry));
  }
  return false;
};

export const maskSample = (records, masker = maskValue, { salt } = {}) => {
  const tally = { count: 0, emailFields: 0, salt };
  const masked = records.map((record) => masker(record, tally));
  if (records.some(hasEmailField) && tally.count === 0) {
    throw new UserError("The sample has an email field, but masking replaced nothing, so no file was written.", 5);
  }
  return { masked, replaced: tally.count };
};

export const main = async ({ argv, out, run, env = process.env, home = os.homedir(), now = () => new Date(), writeFile = writePrivateFile, masker }) => {
  const options = parseArgs(argv, { repeat: ["exclude"] });
  if (!options.profile) throw new UserError("Give --profile with the profile name the plan file records.");
  if (!options.expectProject) throw new UserError("Give --expect-project with the Langfuse project id the plan file records.");
  if (!options.out) throw new UserError("Give --out <file> for the masked sample.");
  const cap = options.cap === undefined ? 100 : Number(options.cap);
  if (!Number.isInteger(cap) || cap < 1 || cap > MAX_CAP) throw new UserError(`--cap must be a whole number from 1 to ${MAX_CAP}.`);
  const pool = options.pool === undefined ? Math.min(cap * 5, MAX_POOL) : Number(options.pool);
  if (!Number.isInteger(pool) || pool < cap || pool > MAX_POOL) throw new UserError(`--pool must be a whole number from the cap to ${MAX_POOL}.`);
  const days = options.days === undefined ? 14 : Number(options.days);
  if (!(days > 0 && days <= 365)) throw new UserError("--days must be from 1 to 365.");
  const fields = options.fields ? options.fields.split(",").map((field) => field.trim()).filter(Boolean) : [...DEFAULT_FIELDS];
  const featureFrom = options.featureFrom ?? "name";

  const exclude = new Set();
  for (const file of options.exclude ?? []) for (const id of readSampledIds(file)) exclude.add(id);
  let continued = null;
  if (options.continue) {
    try { continued = JSON.parse(fs.readFileSync(options.continue, "utf8")); } catch { throw new UserError(`${options.continue} is not a sample file this script wrote.`); }
    if (!continued || typeof continued.from !== "string") throw new UserError(`${options.continue} is not a sample file this script wrote.`);
    for (const id of readSampledIds(options.continue)) exclude.add(id);
  }
  const environment = options.environment ?? continued?.environment ?? undefined;

  const profile = loadProfile(options.profile, { home });
  out(`Reading from the Langfuse project recorded in the plan (${options.expectProject}), with the profile ${profile.name}.`);
  const project = confirmProject({ profile, expectProjectId: options.expectProject, run, env });
  const startCursor = continued?.next_cursor ?? null;
  const from = startCursor ? continued.from : new Date(now().getTime() - days * 86_400_000).toISOString();
  out(startCursor
    ? `The keys open "${project.name}". Continuing after ${options.continue}, pulling at most ${pool} more traces to keep ${cap}, skipping ${exclude.size} already sampled.`
    : `The keys open "${project.name}". Pulling at most ${pool} traces from the last ${days} days, newest first, to keep ${cap}${exclude.size ? `, skipping ${exclude.size} already sampled` : ""}.`);
  const { rows, requests, cursor: nextCursor, skipped, stoppedBecause } = pullObservations({ profile, run, env, pool, from, environment, cursor: startCursor, exclude });
  const picked = spreadSample(rows, { cap, featureFrom });
  const salt = folderSalt(path.dirname(path.resolve(options.out)));
  const { masked, replaced } = maskSample(picked.map(({ row, feature, day }) => ({ ...keepFields(row, fields), feature, day })), masker, { salt });
  // Counted from the masked rows, so a feature name that holds an email or a
  // token never becomes a key of the written file.
  const features = {};
  for (const { feature } of masked) features[feature] = (features[feature] ?? 0) + 1;
  const document = {
    project: { id: project.id, name: project.name },
    pulled_at: now().toISOString(),
    from,
    day_boundary: "UTC",
    cap,
    pool,
    environment: environment ?? null,
    fetched: rows.length,
    skipped_as_already_sampled: skipped,
    requests,
    stopped_because: stoppedBecause,
    next_cursor: nextCursor,
    feature_from: featureFrom,
    fields,
    masked: "emails, phone numbers and tokens replaced; user, session, conversation, customer and account ids replaced by pseudonyms; names and private writing remain",
    replacements: replaced,
    features,
    sampled_trace_ids: picked.map(({ row }) => maskText(String(row.traceId ?? row.id ?? ""), { idField: true }).text),
    sample: masked,
  };
  writeFile(options.out, `${JSON.stringify(document, null, 2)}\n`);
  out(`Kept ${masked.length} of ${rows.length} fetched traces across ${Object.keys(features).length} features, with ${replaced} masked values. Written to ${options.out}.`);
  if (stoppedBecause === "budget-exhausted") {
    out(`The request budget ran out after ${requests} requests, before the batch was full, and there may be more traces in the window. Pull the next batch with --continue ${options.out}; this batch says nothing about whether new failure types remain.`);
  } else if (stoppedBecause === "no-more-traces") {
    out(`There are no more traces in this window${skipped ? ` after skipping ${skipped} already sampled` : ""}.`);
  }
  return 0;
};

startFromCommandLine(import.meta.url, main);
