#!/usr/bin/env node
// Runs the live-traffic code checks on a recent sample of traces and writes
// their scores to the same Langfuse project.
//
//   node score-traces.mjs --profile <name> --expect-project <id> --checks <file.mjs>
//        [--cap 200] [--hours 24] [--environment <name>] [--dry-run]
//
// The checks file is part of the product's repository and exports `checks`:
//   export const checks = [{ name: "voice-notes.transcript-not-empty",
//     check: (trace) => ({ value: Boolean(trace.output), comment: "..." }) }];
// A check returns true, false, { value, comment }, or null when it does not
// apply to that trace. A check that throws is reported and scores nothing.
//
// It prints the project it is about to change before writing, and stops when
// the profile's keys open a different project from the plan file's. Each
// score has an id made from the check and the trace, so running twice
// updates the same score and never adds a second one.
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  UserError, confirmProject, langfuseApi, loadProfile, parseArgs, stableHash, startFromCommandLine,
} from "./langfuse-common.mjs";
import { pullObservations } from "./sample-traces.mjs";

export const scoreId = (checkName, observationId) => `eval-design-${stableHash(`${checkName}\u0000${observationId}`).slice(0, 32)}`;

/** Runs every check on every trace and returns the scores to write. */
export const runChecks = (checks, traces) => {
  const scores = [];
  const problems = [];
  for (const { name, check } of checks) {
    for (const trace of traces) {
      let result;
      try {
        result = check(trace);
      } catch (error) {
        problems.push(`${name} failed on trace ${trace.traceId ?? trace.id}: ${String(error?.message ?? error).slice(0, 200)}`);
        continue;
      }
      if (result === null || result === undefined) continue;
      const value = typeof result === "boolean" ? result : result.value;
      if (typeof value !== "boolean") {
        problems.push(`${name} gave no true or false value on trace ${trace.traceId ?? trace.id}`);
        continue;
      }
      scores.push({
        id: scoreId(name, trace.id),
        traceId: trace.traceId ?? trace.id,
        observationId: trace.id,
        name,
        value: value ? 1 : 0,
        dataType: "BOOLEAN",
        source: "API",
        ...(typeof result === "object" && result.comment ? { comment: String(result.comment).slice(0, 500) } : {}),
        ...(trace.environment ? { environment: trace.environment } : {}),
      });
    }
  }
  return { scores, problems };
};

const loadChecksFile = async (file) => {
  const module = await import(pathToFileURL(path.resolve(file)).href);
  return module.checks ?? module.default;
};

export const main = async ({ argv, out, err, run, env = process.env, home = os.homedir(), now = () => new Date(), loadChecks = loadChecksFile }) => {
  const options = parseArgs(argv, { flags: ["dry-run"] });
  if (!options.profile) throw new UserError("Give --profile with the profile name the plan file records.");
  if (!options.expectProject) throw new UserError("Give --expect-project with the Langfuse project id the plan file records.");
  if (!options.checks) throw new UserError("Give --checks <file.mjs> with the product's live-traffic checks.");
  const cap = options.cap === undefined ? 200 : Number(options.cap);
  if (!Number.isInteger(cap) || cap < 1 || cap > 5000) throw new UserError("--cap must be a whole number from 1 to 5,000.");
  const hours = options.hours === undefined ? 24 : Number(options.hours);
  if (!(hours > 0 && hours <= 24 * 31)) throw new UserError("--hours must be from 1 to 744.");

  const checks = await loadChecks(options.checks);
  if (!Array.isArray(checks) || checks.length === 0 || checks.some((entry) => typeof entry?.name !== "string" || typeof entry?.check !== "function")) {
    throw new UserError("The checks file must export `checks`, a list of { name, check } entries.");
  }
  const profile = loadProfile(options.profile, { home });
  const project = confirmProject({ profile, expectProjectId: options.expectProject, run, env });
  out(`${options.dryRun ? "Checking, without writing," : "Writing scores to"} the Langfuse project "${project.name}" (${project.id}).`);
  const from = new Date(now().getTime() - hours * 3_600_000).toISOString();
  const { rows } = pullObservations({ profile, run, env, pool: cap, from, environment: options.environment });
  const { scores, problems } = runChecks(checks, rows);
  for (const problem of problems) err(problem);
  if (!options.dryRun) {
    for (const score of scores) langfuseApi({ profile, args: ["scores", "create", "--body-json", JSON.stringify(score)], run, env });
  }
  const passes = scores.filter((score) => score.value === 1).length;
  out(`${rows.length} traces checked by ${checks.length} checks: ${scores.length} scores ${options.dryRun ? "would be written" : "written"}, ${passes} passing and ${scores.length - passes} failing, ${problems.length} problems.`);
  return problems.length ? 1 : 0;
};

startFromCommandLine(import.meta.url, main);
