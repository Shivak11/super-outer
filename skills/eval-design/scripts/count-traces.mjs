#!/usr/bin/env node
// Counts the traces one Langfuse project received in the last seven days and
// prints the daily average, for the judge cost estimate in the setup step.
//
//   node count-traces.mjs --profile <name> --expect-project <id> [--environment <name>] [--days 7]
//
// It asks Langfuse's Metrics API v2 for the number of root observations in
// the window (one per trace, or more when the product's code marks several
// app roots in one trace). It checks that the keys open the project the plan
// file records before it reads anything, and stops when they open another.
import os from "node:os";

import { UserError, confirmProject, langfuseApi, loadProfile, parseArgs, startFromCommandLine } from "./langfuse-common.mjs";

/** The Metrics API v2 query for the number of root observations in a window. */
export const countQuery = ({ from, to, environment }) => ({
  view: "observations",
  metrics: [{ measure: "count", aggregation: "count" }],
  dimensions: [],
  filters: [
    { column: "isRootObservation", operator: "=", value: true, type: "boolean" },
    ...(environment ? [{ column: "environment", operator: "=", value: environment, type: "string" }] : []),
  ],
  fromTimestamp: from,
  toTimestamp: to,
});

/** The single count in a Metrics API reply, or null when the reply holds anything else. */
export const readCount = (body) => {
  const rows = Array.isArray(body?.data) ? body.data : null;
  if (!rows) return null;
  if (rows.length === 0) return 0;
  if (rows.length !== 1 || !rows[0] || typeof rows[0] !== "object") return null;
  const named = rows[0].count_count;
  const values = named !== undefined ? [named] : Object.values(rows[0]);
  const numbers = values.map(Number).filter((value) => Number.isFinite(value));
  return values.length === 1 && numbers.length === 1 && numbers[0] >= 0 ? numbers[0] : null;
};

export const main = async ({ argv, out, run, env = process.env, home = os.homedir(), now = () => new Date() }) => {
  const options = parseArgs(argv);
  if (!options.profile) throw new UserError("Give --profile with the profile name the plan file records.");
  if (!options.expectProject) throw new UserError("Give --expect-project with the Langfuse project id the plan file records.");
  const days = options.days === undefined ? 7 : Number(options.days);
  if (!Number.isInteger(days) || days < 1 || days > 90) throw new UserError("--days must be a whole number from 1 to 90.");
  const profile = loadProfile(options.profile, { home });
  const project = confirmProject({ profile, expectProjectId: options.expectProject, run, env });
  const to = now().toISOString();
  const from = new Date(now().getTime() - days * 86_400_000).toISOString();
  const query = countQuery({ from, to, environment: options.environment });
  const body = langfuseApi({ profile, args: ["metrics", "get", "--query", JSON.stringify(query)], run, env });
  const total = readCount(body);
  if (total === null) throw new UserError("Langfuse answered the trace count with something other than one number, so no daily volume was worked out.", 4);
  const perDay = Math.round(total / days);
  out(`"${project.name}" received ${total.toLocaleString("en-US")} traces${options.environment ? ` in ${options.environment}` : ""} in the ${days} days to ${to.slice(0, 10)}, about ${perDay.toLocaleString("en-US")} traces a day.`);
  return 0;
};

startFromCommandLine(import.meta.url, main);
