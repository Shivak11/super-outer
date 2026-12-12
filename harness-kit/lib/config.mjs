/**
 * Per-repo and per-machine configuration (DESIGN.md §3.3, builder 5).
 *
 * The kit reads plugin-specific values only from kit.config.json, which sits
 * beside harness-kit/ in the plugin root (DESIGN.md §1.1), and machine choices
 * only from the private <config>/harness-kit/machine.json. Both are checked
 * against their schemas before anything uses them; the loaded config is
 * deep-frozen so no module can change it under another.
 *
 * Node >= 20, ESM, no dependencies. Every path lookup takes `env`, so tests
 * point it at a temporary home.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { assertValid } from "./schema.mjs";
import { EXIT, KitError, configHome } from "./util.mjs";

export const CONFIG_FILE = "kit.config.json";
export const MACHINE_FILE = "machine.json";
const HOST_ORDER = Object.freeze(["claude", "codex"]);

/** The harness-kit folder this module sits in. */
export function kitDir() {
  return path.dirname(path.dirname(fileURLToPath(import.meta.url)));
}

/**
 * The config file to load: `explicit` (resolved against `cwd`), else
 * <kitDir>/../kit.config.json. A missing file is a usage error (exit 2).
 */
export function findConfig({ explicit, kitDir: dir = kitDir(), cwd = process.cwd() } = {}) {
  const file = explicit !== undefined && explicit !== null && explicit !== ""
    ? path.resolve(cwd, explicit)
    : path.join(dir, "..", CONFIG_FILE);
  let stat = null;
  try { stat = fs.statSync(file); } catch {}
  if (!stat?.isFile()) {
    throw new KitError("config-missing", `No kit config at ${file}. Pass --config <file>.`, { exit: EXIT.usage, details: { file } });
  }
  return path.normalize(file);
}

const deepFreeze = (value) => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
};

const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

/**
 * Rules the kit-config schema cannot express. Each entry is one plain
 * sentence; an empty list means the config is consistent.
 */
export function configProblems(config) {
  const problems = [];
  const groups = Object.keys(config?.ci?.test_groups ?? {});
  for (const group of config?.ci?.always ?? []) {
    if (!groups.includes(group)) problems.push(`ci.always names ${group}, which is not a test group`);
  }
  const required = config?.skills?.required ?? [];
  const optional = config?.skills?.optional ?? [];
  const overlap = required.filter((skill) => optional.includes(skill));
  if (overlap.length) problems.push(`skills both required and optional: ${overlap.join(", ")}`);
  const known = [...required, ...optional];
  const id = config?.plugin?.id;
  for (const [host, entry] of Object.entries(config?.install?.hosts ?? {})) {
    if (!entry.plugin_id.startsWith(`${id}@`)) problems.push(`install.hosts.${host}.plugin_id ${entry.plugin_id} does not start with ${id}@`);
    const market = config?.install?.marketplace?.name;
    if (market && !entry.plugin_id.endsWith(`@${market}`)) problems.push(`install.hosts.${host}.plugin_id ${entry.plugin_id} does not use the marketplace ${market}`);
  }
  if (config?.ci?.status === "live") {
    const laneJobs = [...(config.ci.lanes?.required?.jobs ?? []), ...(config.ci.lanes?.release?.jobs ?? [])];
    for (const job of config.ci.required_jobs ?? []) if (!laneJobs.includes(job)) problems.push(`ci.required_jobs names ${job}, which sits in no lane`);
  }
  if (config?.install?.adapter === "super-outer-bundle" && !config?.ci?.artifact) problems.push("the super-outer-bundle adapter needs ci.artifact");
  const fetchWays = config?.github?.fetch ?? [];
  if (config?.install?.adapter === "host-marketplace" && !fetchWays.some((way) => way === "ssh" || way === "https-gh")) {
    problems.push("the host-marketplace adapter needs ssh or https-gh in github.fetch");
  }
  if (fetchWays.includes("ssh") && !config?.github?.ssh_url) problems.push("github.fetch names ssh but github.ssh_url is missing");
  const blockedFor = [...(config?.binaries ?? []), ...(config?.outside_skills ?? []), ...(config?.companions ?? [])].flatMap((entry) => entry.required_for ?? []);
  for (const skill of new Set(blockedFor)) if (!known.includes(skill)) problems.push(`required_for names ${skill}, which is not in skills`);
  const canary = config?.doctor?.canary?.expect_skill;
  if (canary && !known.includes(canary)) problems.push(`doctor.canary expects ${canary}, which is not in skills`);
  return problems;
}

/**
 * Loads and checks kit.config.json. Returns a deep-frozen copy with
 *   _file       absolute path of the config
 *   _pluginRoot absolute folder of the config (the plugin root)
 *   _repoRoot   the plugin root walked up once per segment of plugin.plugin_root
 * install.marketplace.stage_root keeps its "~": "~" is the home an install goes into
 * (install.stageRootFor), never the home of the process that loaded the config, so
 * `kit install --home <throwaway>` stages into the throwaway home (C-1).
 * A missing, unreadable or invalid file throws KitError (exit 2 for missing,
 * exit 1 for unreadable or invalid, with the schema errors in details).
 */
export function loadConfig({ file } = {}) {
  if (!file) throw new KitError("config-missing", "No kit config file was given.", { exit: EXIT.usage });
  const absolute = path.resolve(file);
  let text;
  try { text = fs.readFileSync(absolute, "utf8"); } catch (error) {
    if (error.code === "ENOENT") throw new KitError("config-missing", `No kit config at ${absolute}.`, { exit: EXIT.usage, details: { file: absolute } });
    throw new KitError("config-unreadable", `The kit config ${absolute} cannot be read: ${error.message}`, { details: { file: absolute } });
  }
  let raw;
  try { raw = JSON.parse(text); } catch (error) {
    throw new KitError("config-unreadable", `The kit config ${absolute} is not valid JSON: ${error.message}`, { details: { file: absolute } });
  }
  try { assertValid("kit-config", raw); } catch (error) {
    if (error.code !== "schema-invalid") throw error;
    throw new KitError("config-invalid", `The kit config ${absolute} does not match its schema: ${error.errors.slice(0, 3).join("; ")}${error.errors.length > 3 ? ` (and ${error.errors.length - 3} more)` : ""}`, {
      details: { file: absolute, errors: error.errors },
    });
  }
  const problems = configProblems(raw);
  if (problems.length) {
    throw new KitError("config-invalid", `The kit config ${absolute} is inconsistent: ${problems.join("; ")}`, { details: { file: absolute, errors: problems } });
  }
  const config = clone(raw);
  const pluginRoot = path.dirname(absolute);
  const segments = config.plugin.plugin_root === "." ? [] : config.plugin.plugin_root.split("/").filter((part) => part !== "" && part !== ".");
  let repoRoot = pluginRoot;
  for (let i = 0; i < segments.length; i += 1) repoRoot = path.dirname(repoRoot);
  config._file = absolute;
  config._pluginRoot = pluginRoot;
  config._repoRoot = repoRoot;
  return deepFreeze(config);
}

/** <config>/harness-kit/machine.json for this environment. */
export function machineConfigPath({ env = process.env } = {}) {
  return path.join(configHome(env), "harness-kit", MACHINE_FILE);
}

/**
 * The private machine config with the DESIGN.md §3.3 defaults filled in.
 * A missing file means the defaults; an unreadable or invalid file throws
 * KitError (exit 1), because it carries the owner's not-used marks and a
 * silent fallback would change what doctor reports.
 *
 * `config` (optional, an addition to the §3.3 signature) supplies the
 * default `fetch` (config.github.fetch); without it `fetch` is left out and
 * the caller falls back to the config's own list. `file` overrides the path.
 * The result is deep-frozen and still valid against machine-config.
 */
export function loadMachineConfig({ env = process.env, config = null, file } = {}) {
  const target = file ?? machineConfigPath({ env });
  let raw = {};
  let found = false;
  let text = null;
  try { text = fs.readFileSync(target, "utf8"); found = true; } catch (error) {
    if (error.code !== "ENOENT") throw new KitError("machine-config-unreadable", `The machine config ${target} cannot be read: ${error.message}`, { details: { file: target } });
  }
  if (found) {
    try { raw = JSON.parse(text); } catch (error) {
      throw new KitError("machine-config-unreadable", `The machine config ${target} is not valid JSON: ${error.message}`, { details: { file: target } });
    }
    try { assertValid("machine-config", raw); } catch (error) {
      if (error.code !== "schema-invalid") throw error;
      throw new KitError("machine-config-invalid", `The machine config ${target} does not match its schema: ${error.errors.slice(0, 3).join("; ")}`, { details: { file: target, errors: error.errors } });
    }
  }
  const given = clone(raw);
  const trigger = given.trigger ?? {};
  const fetchWays = given.fetch ?? (config?.github?.fetch ? [...config.github.fetch] : undefined);
  // The result stays valid against machine-config.schema.json, so a module
  // that re-checks it never trips on a default.
  const machine = {
    ...given,
    hosts: given.hosts ?? "auto",
    ...(fetchWays ? { fetch: fetchWays } : {}),
    self_update: {
      mode: given.self_update?.mode ?? "auto",
      schedule: { hour: 7, minute: 30, ...(given.self_update?.schedule ?? {}) },
    },
    not_used: given.not_used ?? {},
    trigger: {
      ...trigger,
      codex_auth: trigger.codex_auth ?? (trigger.codex_keychain_service ? "api-key" : "copy"),
      budget_usd: trigger.budget_usd ?? 8,
      per_case_usd: trigger.per_case_usd ?? 0.25,
      codex_max_cases: trigger.codex_max_cases ?? 150,
    },
    owner_display_name: given.owner_display_name ?? "owner",
  };
  return deepFreeze(machine);
}

/**
 * Skills doctor checks on this machine. not_used = the machine's not-used
 * marks for this plugin that name a skill in required or optional; those
 * leave `required` (DESIGN.md §3.3). Order follows the config.
 */
export function effectiveSkills(config, machine) {
  const required = [...(config?.skills?.required ?? [])];
  const optional = [...(config?.skills?.optional ?? [])];
  const marked = new Set(machine?.not_used?.[config?.plugin?.id] ?? []);
  const not_used = [...required, ...optional].filter((skill) => marked.has(skill));
  return {
    required: required.filter((skill) => !marked.has(skill)),
    optional,
    not_used,
  };
}

/** The version from the first readable plugin-relative version file, or null. */
export function pluginVersion(config, { root = config?._pluginRoot } = {}) {
  if (!root) return null;
  for (const relative of config?.plugin?.version_files ?? []) {
    try {
      const value = JSON.parse(fs.readFileSync(path.join(root, relative), "utf8"))?.version;
      if (typeof value === "string" && value !== "") return value;
    } catch {}
  }
  return null;
}

/** The gh account that reads this repo: the machine's override for the repo owner, else the config's. */
export function ghAccount(config, machine) {
  const owner = String(config?.github?.repo ?? "").split("/")[0];
  return machine?.gh_accounts?.[owner] ?? config?.github?.account;
}

/**
 * Hosts the plugin must be installed in here: the machine's list when it
 * names one, else every host `discovered` marks present. `discovered` is
 * discoverHosts' map ({ claude: { present }, codex: { present } }) or a list
 * of present host names. Always in the order claude, codex.
 */
export function hostsInUse(machine, discovered = {}) {
  if (Array.isArray(machine?.hosts)) return HOST_ORDER.filter((host) => machine.hosts.includes(host));
  const present = Array.isArray(discovered)
    ? new Set(discovered)
    : new Set(Object.entries(discovered ?? {}).filter(([, info]) => info?.present).map(([host]) => host));
  return HOST_ORDER.filter((host) => present.has(host));
}
