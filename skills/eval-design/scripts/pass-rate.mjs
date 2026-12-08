#!/usr/bin/env node
// Turns repeated runs of each case into "passed every time" and "passed at
// least once".
//
//   node pass-rate.mjs --runs <file> [--users-get one|several] [--min-runs 3] [--json]
//
// Runs: JSON or JSON Lines, one row per run, {"case": "...", "passed": true | false}.
// --users-get one     users get one chance (an unprompted message, an action an
//                     agent takes): the headline is "passed every time"
// --users-get several users can simply ask again: the headline is "passed at least once"
//
// Exit codes: 0 every case passed by the headline measure, 1 at least one did
// not or ran too few times, 2 a bad input.
import { UserError, parseArgs, readRows, startFromCommandLine } from "./langfuse-common.mjs";

/** Per-case counts and both measures. */
export const passRates = (rows, { minRuns = 3 } = {}) => {
  const cases = new Map();
  for (const row of rows) {
    const id = String(row.case ?? row.case_id ?? row.id ?? "").trim();
    if (!id) throw new UserError("A run is missing its case name.");
    if (typeof row.passed !== "boolean") throw new UserError(`A run of case ${id} has no true or false "passed" value.`);
    if (!cases.has(id)) cases.set(id, { case: id, runs: 0, passes: 0 });
    const entry = cases.get(id);
    entry.runs += 1;
    if (row.passed) entry.passes += 1;
  }
  return [...cases.values()].sort((a, b) => a.case.localeCompare(b.case)).map((entry) => ({
    ...entry,
    every_time: entry.runs > 0 && entry.passes === entry.runs,
    at_least_once: entry.passes > 0,
    enough_runs: entry.runs >= minRuns,
  }));
};

export const main = async ({ argv, out }) => {
  const options = parseArgs(argv, { flags: ["json"] });
  if (!options.runs) throw new UserError("Give --runs <file>.");
  const usersGet = options.usersGet ?? "one";
  if (!["one", "several"].includes(usersGet)) throw new UserError("--users-get must be one or several.");
  const minRuns = options.minRuns === undefined ? 3 : Number(options.minRuns);
  if (!Number.isInteger(minRuns) || minRuns < 1) throw new UserError("--min-runs must be a whole number of at least 1.");
  const results = passRates(readRows(options.runs), { minRuns });
  const headline = usersGet === "one" ? "every_time" : "at_least_once";
  const passedCount = results.filter((result) => result[headline]).length;
  if (options.json) out(JSON.stringify({ headline, min_runs: minRuns, results }, null, 2));
  else {
    out(`${passedCount} of ${results.length} cases ${usersGet === "one" ? "passed every time" : "passed at least once"}.`);
    for (const result of results) {
      const note = result.enough_runs ? "" : ` Only ${result.runs} runs; at least ${minRuns} are needed.`;
      out(`  ${result.case}: ${result.passes} of ${result.runs} runs passed. Every time: ${result.every_time ? "yes" : "no"}. At least once: ${result.at_least_once ? "yes" : "no"}.${note}`);
    }
  }
  return results.length > 0 && results.every((result) => result[headline] && result.enough_runs) ? 0 : 1;
};

startFromCommandLine(import.meta.url, main);
