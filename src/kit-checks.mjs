/**
 * Super-outer's own doctor checks, run by the harness kit's doctor as the
 * plugin's `extra_checks` (kit.config.json; harness-kit/DESIGN.md §3.5,
 * §14.4 step 7.2).
 *
 * The kit checks what every plugin shares: installed, enabled, Codex trust,
 * required skills, companions, binaries, moved skills and GitHub. This module
 * adds what only Super-outer has, from the hook-check engine in doctor.mjs:
 * every hook command points at the installed copy and its runtime exists, the
 * installed hook answers a replayed material prompt and stays quiet on a typo,
 * the installed files match the build Super-outer's own installer recorded,
 * the keyless start with the one-time challenge (--starts) and the live route
 * receipt (--live). Claude Code and Codex only; Cursor is no longer supported.
 *
 * Findings the kit already makes from the host files itself are dropped here,
 * so a fault is counted once. Levels from these checks are the stronger proof
 * the kit asks for: when they name `starts` or `running`, the kit does not
 * start the host a second time.
 */
import { runDoctor as runHookDoctor } from "./doctor.mjs";
import { outageLine, readHealth } from "./jev/health.mjs";
import { loadSettings, resolveConfigDir, resolveDataDir } from "./jev/settings.mjs";

/** Codes the kit doctor reports itself from the same host files (DESIGN.md §3.5.1). */
export const KIT_OWN_CODES = Object.freeze(new Set([
  "not-installed",
  "plugin-disabled",
  "hooks-disabled",
  "hooks-blocked-by-policy",
  "managed-settings-unreadable",
  "codex-inventory-unavailable",
  "trust-unknown",
]));

const HOSTS = Object.freeze(["claude", "codex"]);
const KIT_STATES = new Set(["proved", "failed", "pending", "not-checked", "not-applicable", "not-attempted"]);

/** The hosts the kit checks in this run: present and in use. */
const hostsInRun = (hosts = {}) => HOSTS.filter((host) => hosts[host]?.present && hosts[host]?.report?.outcome !== "not-used");

/**
 * The extra_checks contract: (ctx) -> { findings, levels, details }.
 * ctx = { config, machine, mode, home, project, env, hosts: { claude, codex }, probes }.
 * `probes.hookDoctor` (tests only) replaces doctor.mjs's own probes:
 * codexInventory, nativeStart, livePrompt, findExecutable.
 */
export async function doctorChecks(ctx = {}) {
  const { mode = "static", home, project, env = process.env, hosts = {}, probes = {} } = ctx;
  const selected = hostsInRun(hosts);
  if (selected.length === 0) return { findings: [], levels: {}, details: { hosts: [] } };
  const own = probes.hookDoctor ?? {};
  const executables = {};
  for (const host of selected) if (hosts[host].executable) executables[host] = hosts[host].executable;
  const report = await runHookDoctor({
    home,
    project: project ?? process.cwd(),
    env,
    mode,
    hosts: selected,
    claudeProfile: hosts.claude?.profile,
    codexProfile: hosts.codex?.profile,
    executables,
    ...(own.findExecutable ? { findExecutable: own.findExecutable } : {}),
    ...(own.managedSettingsDirectory ? { managedSettingsDirectory: own.managedSettingsDirectory } : {}),
    probes: {
      codexInventory: own.codexInventory ?? probes.codexInventory,
      ...(own.nativeStart ? { nativeStart: own.nativeStart } : {}),
      ...(own.livePrompt ? { livePrompt: own.livePrompt } : {}),
    },
  });

  const findings = [];
  const levels = {};
  const details = { hosts: [] };
  for (const hostReport of report.hosts.filter((entry) => entry.present && HOSTS.includes(entry.host))) {
    const { host } = hostReport;
    for (const entry of hostReport.findings ?? []) {
      if (KIT_OWN_CODES.has(entry.code)) continue;
      findings.push({ code: entry.code, severity: "fault", host, message: entry.message });
    }
    const given = {};
    if (host === "codex" && KIT_STATES.has(hostReport.levels?.trusted)) given.trusted = hostReport.levels.trusted;
    if (mode !== "static") {
      if (KIT_STATES.has(hostReport.levels?.starts)) given.starts = hostReport.levels.starts;
      if (mode === "live" && KIT_STATES.has(hostReport.levels?.running)) given.running = hostReport.levels.running;
    }
    levels[host] = given;
    details.hosts.push({
      host,
      level: hostReport.level ?? null,
      hooks: hostReport.hooks ?? [],
      replay: hostReport.replay ?? null,
      digest: hostReport.digest ?? null,
      review: hostReport.review ?? null,
      native_start: hostReport.native_start ?? null,
      live: hostReport.live ?? null,
    });
  }
  if (report.launcher && !report.launcher.on_path) {
    findings.push({
      code: "launcher-not-on-path", severity: "note", host: null,
      message: report.launcher.exists
        ? `The \`super-outer\` command is not on your PATH. Run it as: ${report.launcher.path}`
        : `The \`super-outer\` command is not on your PATH, and no launcher was found at ${report.launcher.path}.`,
    });
  }
  // A key that is set says nothing about whether Jev answers (7.1).
  const outage = loadSettings({ env, configDir: resolveConfigDir(env, home) }).state === "on" ? outageLine(readHealth({ dataDir: resolveDataDir(env, home) })) : null;
  if (outage) findings.push({ code: "jev-not-answering", severity: "warning", host: null, message: outage });
  details.expected = report.expected ?? null;
  return { findings, levels, details };
}

export default doctorChecks;
