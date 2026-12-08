#!/usr/bin/env node
// Reads the Langfuse CLI's own command list and stops with a plain message
// when a resource or action the setup needs is missing. It needs no keys and
// sends nothing to Langfuse.
//
//   node check-langfuse-cli.mjs [--need evaluators.create,evaluation-rules.create,...]
//
// Exit codes: 0 everything needed is present, 1 something is missing, 2 the
// CLI could not be started or its list could not be read.
import { LANGFUSE_CLI, UserError, parseArgs, spawnLangfuse, startFromCommandLine } from "./langfuse-common.mjs";

export const SETUP_NEEDS = Object.freeze([
  "projects.list", "observations.list", "metrics.get", "datasets.create", "datasets.list", "dataset-items.create",
  "score-configs.create", "scores.create", "evaluators.create", "evaluators.list", "evaluators.update",
  "evaluation-rules.create", "evaluation-rules.get", "evaluation-rules.list", "evaluation-rules.update",
  "annotation-queues.create", "experiment-items.list", "otel.export-traces",
]);

/**
 * Langfuse removed its old trace, observation, session, score and metrics read
 * endpoints on 16 November 2026. The setup reads traces only through these v2
 * endpoints, so a command that reaches any other path does not count.
 */
export const V2_PATHS = Object.freeze({
  "observations.list": "/api/public/v2/observations",
  "metrics.get": "/api/public/v2/metrics",
});
const REMOVED_READ = /^\/api\/public\/(?:(?:traces|observations|sessions|scores|metrics)(?:\/|$)|v2\/scores(?:\/|$)|datasets\/[^/]+\/runs|dataset-run-items)/;

/** True when an action is one Langfuse removed or marked deprecated. */
const isLegacy = (resource, action) => action.deprecated === true
  || /^legacy-/.test(String(resource.name))
  || (String(action.method ?? "GET").toUpperCase() === "GET" && REMOVED_READ.test(String(action.path ?? "")));

/**
 * The needed "resource.action" pairs the schema does not offer. An action the
 * CLI also accepts under another name counts under both names, but a removed
 * or deprecated action counts under neither, and a need listed in V2_PATHS
 * counts only when its command reaches that v2 path.
 */
export const missingActions = (schema, needs) => {
  const offered = new Set();
  for (const resource of Array.isArray(schema?.resources) ? schema.resources : []) {
    for (const action of Array.isArray(resource.actions) ? resource.actions : []) {
      if (isLegacy(resource, action)) continue;
      const names = [`${resource.name}.${action.name}`];
      for (const alias of Array.isArray(action.aliases) ? action.aliases : []) names.push(`${alias.resource}.${alias.action}`);
      for (const name of names) if (!V2_PATHS[name] || V2_PATHS[name] === action.path) offered.add(name);
    }
  }
  return needs.filter((need) => !offered.has(need));
};

export const main = async ({ argv, out, run = spawnLangfuse, env = process.env }) => {
  const options = parseArgs(argv);
  const needs = options.need ? options.need.split(",").map((need) => need.trim()).filter(Boolean) : [...SETUP_NEEDS];
  const childEnv = {};
  for (const [key, value] of Object.entries(env)) if (!key.startsWith("LANGFUSE_")) childEnv[key] = value;
  const result = run({ args: ["api", "__schema", "--json"], env: childEnv });
  let schema;
  try { schema = JSON.parse(result.stdout); } catch {
    throw new UserError(`The Langfuse CLI (${LANGFUSE_CLI}) did not give its command list, so nothing was set up.`);
  }
  const missing = missingActions(schema, needs);
  if (missing.length) {
    const removed = missing.some((need) => V2_PATHS[need]);
    out(`This version of the Langfuse CLI (API ${schema.apiVersion ?? "unknown"}) has no ${missing.join(", ")}.${removed ? " It reads traces only through the old commands Langfuse removed on 16 November 2026." : ""} Nothing was created. Update the CLI, or set these up by hand in Langfuse.`);
    return 1;
  }
  out(`The Langfuse CLI (API ${schema.apiVersion ?? "unknown"}) offers everything the setup needs.`);
  return 0;
};

startFromCommandLine(import.meta.url, main);
