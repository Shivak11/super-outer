#!/usr/bin/env node
// Runs one Langfuse CLI command for the profile the plan file records, with
// that profile's keys only, and prints the reply with any key removed.
//
//   node langfuse-run.mjs --profile <name> --expect-project <id> -- <resource> <action> [options]
//
// Example:
//   node langfuse-run.mjs --profile demo --expect-project abc -- evaluation-rules get --evaluation-rule-id r1
//
// Before the command runs it checks that the keys open the project the plan
// file records, and stops if they open another one. Before a command that
// changes anything (create, update, delete, upsert, export) it prints the
// project name it is about to change.
import os from "node:os";

import {
  UserError, checkCliArgs, confirmProject, langfuseApi, loadProfile, parseArgs, startFromCommandLine,
} from "./langfuse-common.mjs";

const WRITE_ACTION = /^(?:create|update|delete|upsert|export|create-|delete-|update-)/;

export const main = async ({ argv, out, run, env = process.env, home = os.homedir() }) => {
  const split = argv.indexOf("--");
  if (split < 0 || split === argv.length - 1) throw new UserError("Give the Langfuse command after --, for example: -- evaluators list");
  const options = parseArgs(argv.slice(0, split));
  const command = argv.slice(split + 1);
  if (!options.profile) throw new UserError("Give --profile with the profile name the plan file records.");
  if (!options.expectProject) throw new UserError("Give --expect-project with the Langfuse project id the plan file records.");
  // Checked here as well as in langfuseApi, so a refused option stops the run
  // before the project check starts the CLI.
  checkCliArgs(command);
  const profile = loadProfile(options.profile, { home });
  const project = confirmProject({ profile, expectProjectId: options.expectProject, run, env });
  const [resource, action = ""] = command;
  if (WRITE_ACTION.test(action)) out(`Changing the Langfuse project "${project.name}" (${project.id}): ${resource} ${action}.`);
  const body = langfuseApi({ profile, args: command, run, env });
  out(JSON.stringify(body, null, 2));
  return 0;
};

startFromCommandLine(import.meta.url, main);
