/**
 * The environment a test hands to a process it starts.
 *
 * A test process inherits the developer's environment, and on the owner's machine
 * that environment can hold an OpenRouter key. From 5.8.0 the prompt hook can
 * send a typed request to OpenRouter, so a test that passed the environment
 * through unchanged could send test prompts under a real account. This helper
 * removes every key and Jev variable, points Super-outer's key and record
 * folders at empty folders, and switches Jev off. A test that exercises Jev
 * passes `{ jev: "on" }` and points the call at a local server itself.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tempDir } from "./temp-dir.mjs";

export const JEV_VARIABLES = Object.freeze([
  "OPENROUTER_API_KEY",
  "SUPER_OUTER_OPENROUTER_KEY",
  "SUPER_OUTER_JEV",
  "SUPER_OUTER_JEV_RECORD",
  "SUPER_OUTER_JEV_MODEL",
  "SUPER_OUTER_JEV_ENDPOINT",
  "SUPER_OUTER_JEV_TIMEOUT_MS",
  "SUPER_OUTER_CONFIG_DIR",
  "SUPER_OUTER_DATA_DIR",
]);

let emptyFolders = null;
const folders = () => {
  if (emptyFolders) return emptyFolders;
  const base = tempDir("so-isolated-env-");
  process.on("exit", () => fs.rmSync(base, { recursive: true, force: true }));
  emptyFolders = { config: path.join(base, "config"), data: path.join(base, "data"), home: path.join(base, "home"), kitData: path.join(base, "kit-data"), kitConfig: path.join(base, "kit-config") };
  return emptyFolders;
};

export function isolatedEnv(extra = {}, { jev = "off" } = {}) {
  const env = { ...process.env };
  for (const name of JEV_VARIABLES) delete env[name];
  env.SUPER_OUTER_CONFIG_DIR = folders().config;
  env.SUPER_OUTER_DATA_DIR = folders().data;
  // Any install state a check reads comes from this throwaway home, never the
  // developer's own, so a test cannot pass or fail by the computer it runs on.
  // Advisory mode is a personal setting too (removed below), and it turns
  // every refusal into a notice.
  env.SUPER_OUTER_INSTALL_HOME = folders().home;
  // The harness kit (super-outer doctor, self-update, ledger) keeps its registry, self-update state and ledgers
  // under these; a test must never write them into the real home, and never starts a self-update.
  env.HARNESS_KIT_DATA_HOME = folders().kitData;
  env.HARNESS_KIT_CONFIG_HOME = folders().kitConfig;
  env.HARNESS_KIT_SELF_UPDATE = "off";
  delete env.SUPER_OUTER_ENFORCEMENT;
  // A longer prompt-hook deadline is a per-test choice (src/hook-deadline.mjs).
  delete env.SUPER_OUTER_HOOK_DEADLINE_MS;
  // The check at delivery (7.1) has its own tests; elsewhere it would refuse the edits other tests are about.
  env.SUPER_OUTER_PLUGIN_CHECK = "off";
  if (jev === "off") env.SUPER_OUTER_JEV = "off";
  return { ...env, ...extra };
}
