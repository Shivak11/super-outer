/**
 * The kit doctor (DESIGN.md §3.5, §4): whether a plugin is really installed,
 * switched on, trusted, started and running in Claude Code and Codex, and
 * whether anything around it would stop it working: a required skill missing
 * or blocked, a companion plugin or outside command missing, an old
 * standalone copy of a moved skill, a moved skill still served by the plugin
 * it left, a retired plugin still switched on.
 *
 * Exit rules (§3.5.2): 4 when no host is present; 1 on any fault; else 3 when
 * something waits for the owner's Codex /hooks review; else 0. Warnings and
 * notes never change the exit code, and the summary is chosen from the
 * outcome alone, so "no fault found" never appears beside an open fault and
 * "Ready" is never printed while the exit code is not 0.
 *
 * Every probe that starts a host, reaches GitHub, runs self-update or reads
 * machine-wide state is injectable (`probes`), so tests use temporary homes
 * and fakes only. Modules other builders own (git-compare, self-update,
 * trigger, report-env) are imported lazily inside the default probes; when
 * one is missing from a copy, its probe answers "not available" and doctor
 * reports a note, never a fault.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { assertValid } from "./schema.mjs";
import { EXIT, KitError, expandHome, findOnPath, firstLine, gitBlobSha1, kitDataDir, matchesAny, pluginDataDir, readJson, redact, resolveHome, sha256Hex } from "./util.mjs";
import {
  HOSTS, HOST_ADDED_FILES, HOST_NAMES, claudeEnabled, claudeHooksBlocked, claudeLoadedRoots, claudeManagedSettingsDirectory,
  codexPluginRoot, discoverHosts, findStandaloneSkill, hostEnv, hostVersion, listHostPlugins, readClaudeMarketplaces,
  readClaudePlugins, readClaudeSettings, readCodexConfig, readCodexHookInventory, runHostCli, standaloneSkillDirs,
} from "./hosts.mjs";

export const DOCTOR_MODES = Object.freeze(["static", "starts", "live"]);
export const LEVELS = Object.freeze(["installed", "enabled", "trusted", "starts", "running"]);
export const STATES = Object.freeze(["proved", "failed", "pending", "not-checked", "not-applicable", "not-attempted"]);

const KIT_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const REPORT_SCHEMA = "harness-kit/doctor-report@1";
const SEVERITIES = Object.freeze(["fault", "pending", "warning", "note"]);
const SEVERITY_ORDER = Object.freeze({ fault: 0, pending: 1, warning: 2, note: 3 });
const DEFAULT_MANIFESTS = Object.freeze({ claude: ".claude-plugin/plugin.json", codex: ".codex-plugin/plugin.json" });
const MOVE_ACTIONS = Object.freeze(["move", "merge", "split", "retire"]);
const INVALID_KEY = "sk-ant-invalid-harness-kit-doctor";
const OAUTH_VARIABLES = Object.freeze(["ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"]);
const START_PROMPT = "This is a host diagnostic. Use no tools and reply with the single word OK.";

const realOr = (target) => { try { return fs.realpathSync(target); } catch { return path.resolve(target); } };
const isFile = (target) => { try { return fs.statSync(target).isFile(); } catch { return false; } };
const isDirectory = (target) => { try { return fs.statSync(target).isDirectory(); } catch { return false; } };
/** The names of the folders in `dir` (none when it is missing or unreadable). */
const subfolders = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort(); } catch { return []; } };
const clip = (text, max) => {
  const value = String(text ?? "").replace(/\s+/g, " ").trim();
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
};
const nameOf = (id) => String(id ?? "").split("@")[0];
const sha7 = (sha) => (typeof sha === "string" ? sha.slice(0, 7) : "unknown");
const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
const timesWord = (count) => (count === 2 ? "twice" : `${count} times`);
const toPosix = (relative) => relative.split(path.sep).join("/");

/** The Codex review step, in the owner's words (DESIGN.md §15, draft). */
export const codexReviewLine = (display) => `Open Codex, type /hooks, trust the ${display} entries, then start a new session.`;

/** Numeric comparison of dotted versions ("20" < "22.1"); non-numeric parts compare as text. */
const compareVersions = (a, b) => {
  const left = String(a).split(/[.+-]/);
  const right = String(b).split(/[.+-]/);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const x = left[i] ?? "0";
    const y = right[i] ?? "0";
    const nx = /^\d+$/.test(x) ? Number(x) : NaN;
    const ny = /^\d+$/.test(y) ? Number(y) : NaN;
    if (!Number.isNaN(nx) && !Number.isNaN(ny)) { if (nx !== ny) return nx - ny; continue; }
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
};

// ---------------------------------------------------------------------------
// Config helpers. DESIGN.md §3.3 puts these in lib/config.mjs (builder 5),
// which is not on this branch; these private copies follow the same rules and
// are replaced by imports from ./config.mjs at integration.

/** { required, optional, not_used }: not_used = machine.not_used[plugin] ∩ (required ∪ optional), removed from required. */
const effectiveSkills = (config, machine) => {
  const required = [...(config.skills?.required ?? [])];
  const optional = [...(config.skills?.optional ?? [])];
  const marked = new Set(machine?.not_used?.[config.plugin.id] ?? []);
  const not_used = [...required, ...optional].filter((skill, index, all) => marked.has(skill) && all.indexOf(skill) === index);
  return { required: required.filter((skill) => !marked.has(skill)), optional: optional.filter((skill) => !marked.has(skill)), not_used };
};

/** machine.hosts when it lists hosts, else every present host; never a host excluded with --hosts. */
const hostsInUse = (machine, discovered) => {
  const listed = Array.isArray(machine?.hosts) ? machine.hosts.filter((host) => HOSTS.includes(host)) : HOSTS.filter((host) => discovered[host]?.present);
  return listed.filter((host) => discovered[host]?.wanted !== false);
};

/** The version of the copy that runs doctor: the first readable version file under the plugin root. */
const pluginVersion = (config) => {
  const root = config._pluginRoot ?? (config._file ? path.dirname(config._file) : null);
  if (!root) return null;
  for (const file of config.plugin?.version_files ?? []) {
    const version = readJson(path.join(root, file), null)?.version;
    if (typeof version === "string" && version) return version;
  }
  return null;
};

// ---------------------------------------------------------------------------
// Payload digest, DESIGN.md §6.1 (git-blob-sha256@1). git-compare.payloadDigestOfDir
// (builder 2) computes the same value; doctor keeps its own copy so it runs
// when that module is absent.

const payloadDigestOfDir = ({ dir, include = ["**"], exclude = [] }) => {
  const lines = [];
  const walk = (current) => {
    let names;
    try { names = fs.readdirSync(current); } catch { return; }
    for (const name of names) {
      const full = path.join(current, name);
      const relative = toPosix(path.relative(dir, full));
      let stat;
      try { stat = fs.lstatSync(full); } catch { continue; }
      if (stat.isDirectory()) { walk(full); continue; }
      if (!matchesAny(relative, include) || matchesAny(relative, exclude) || matchesAny(relative, HOST_ADDED_FILES)) continue;
      if (stat.isSymbolicLink()) lines.push([relative, gitBlobSha1(Buffer.from(fs.readlinkSync(full)))]);
      else if (stat.isFile()) lines.push([relative, gitBlobSha1(fs.readFileSync(full))]);
    }
  };
  walk(dir);
  lines.sort(([a], [b]) => (Buffer.compare(Buffer.from(a), Buffer.from(b))));
  return { digest: sha256Hex(lines.map(([file, blob]) => `${file}\0${blob}\n`).join("")), files: lines.length };
};

// ---------------------------------------------------------------------------
// Default probes. Tests replace every one of them.

const lazyModule = (file) => import(new URL(`./${file}`, import.meta.url).href).catch(() => null);

const parseStream = (text) => String(text ?? "").split(/\r?\n/).flatMap((line) => {
  if (!line.trim()) return [];
  try { return [JSON.parse(line)]; } catch { return []; }
});

/**
 * Starts the host with no usable key and checks it loads the plugin. Claude
 * Code: headless, `ANTHROPIC_API_KEY` set to an invalid value and the OAuth
 * variables removed; its init event must list the plugin from an expected
 * root and every required skill as `<plugin>:<skill>` (measured on 2.1.345 by
 * B1, 11 Dec 2026, in a throwaway home: init.plugins[] { name, path, source,
 * version }, init.skills ["<plugin>:<skill>"], then a 401 at no cost). Codex:
 * `codex plugin list --json` must list it installed and switched on from the
 * expected cache folder. No model is called.
 *
 * Only a command that is not there at all is "not attempted" (a warning).
 * A start that hangs and is stopped at `timeoutMs` (a slow start hook in any
 * installed plugin is enough), a command that exists but cannot be started,
 * and any other spawn error are a failed start, a fault (§3.5.2 rule 2), in
 * both hosts alike.
 */
export const START_TIMEOUT_MS = Object.freeze({ claude: 120_000, codex: 60_000 });

async function nativeStartDefault({ host, executable, profile, project, env = process.env, pluginName, marketplace = null, expectedRoots = [], requiredSkills = [], home, timeoutMs }) {
  if (!executable) return { attempted: false, passed: false, reason: `the ${HOST_NAMES[host]} command was not found`, evidence: null };
  const expected = expectedRoots.map(realOr);
  const limit = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : START_TIMEOUT_MS[host];
  const spawnFailure = (result, reason) => (result.notFound
    ? { attempted: false, passed: false, reason, evidence: null }
    : { attempted: true, passed: false, reason, evidence: { exit_code: result.status ?? null, error_code: result.errorCode ?? null } });
  if (host === "claude") {
    const childEnv = hostEnv({ host, home, profile, env, extra: { ANTHROPIC_API_KEY: INVALID_KEY } });
    for (const key of OAUTH_VARIABLES) delete childEnv[key];
    const result = runHostCli({
      host, executable, env: childEnv, cwd: project, timeoutMs: limit,
      args: ["-p", START_PROMPT, "--output-format", "stream-json", "--verbose", "--strict-mcp-config", "--max-turns", "1", "--tools", "", "--no-session-persistence"],
    });
    if (result.error) {
      const reason = result.errorCode === "ETIMEDOUT"
        ? `Claude Code did not finish starting within ${Number((limit / 1000).toFixed(1))} s and was stopped (a slow start hook in any installed plugin can cause this)`
        : result.error;
      return spawnFailure(result, reason);
    }
    const events = parseStream(result.stdout);
    const init = events.find((event) => event?.type === "system" && event?.subtype === "init");
    const ending = events.find((event) => event?.type === "result");
    if (!init) {
      return { attempted: true, passed: false, reason: `Claude Code printed no session start event (exit ${result.status}: ${redact(firstLine(result.stderr)) || "no message"})`, evidence: { exit_code: result.status } };
    }
    const listed = (Array.isArray(init.plugins) ? init.plugins : []).find((plugin) => plugin?.name === pluginName);
    const seen = new Set([...(Array.isArray(init.skills) ? init.skills : []), ...(Array.isArray(init.slash_commands) ? init.slash_commands : [])].map(String));
    const missing = requiredSkills.filter((skill) => !seen.has(`${pluginName}:${skill}`));
    const fromExpected = Boolean(listed?.path) && (expected.length === 0 || expected.includes(realOr(listed.path)));
    const evidence = {
      host_version: init.claude_code_version ?? null,
      plugin_listed: Boolean(listed),
      plugin_path: listed?.path ?? null,
      from_expected_root: fromExpected,
      missing_skills: missing,
      ended_with: ending?.api_error_status === 401 ? "authentication failure" : ending?.subtype ?? `exit ${result.status}`,
      cost_usd: Number(ending?.total_cost_usd ?? 0),
    };
    const problems = [];
    if (!listed) problems.push(`Claude Code did not list the ${pluginName} plugin`);
    else if (!fromExpected) problems.push(`Claude Code loaded it from ${listed.path}, not the installed copy`);
    if (listed && missing.length) problems.push(`Claude Code did not list ${missing.map((skill) => `${pluginName}:${skill}`).join(", ")}`);
    return { attempted: true, passed: problems.length === 0, reason: problems.join("; ") || null, evidence };
  }
  // Only the plugin's own marketplace is listed: a full listing can wait minutes on Codex's remote stores (hosts.mjs).
  const listing = listHostPlugins({ host, executable, env: hostEnv({ host, home, profile, env }), timeoutMs: limit, marketplace });
  if (!listing.ran) return listing.notFound ? spawnFailure(listing, listing.reason) : { attempted: true, passed: false, reason: `codex plugin list failed (${listing.reason})`, evidence: listing.errorCode ? { error_code: listing.errorCode } : null };
  const record = listing.records.find((entry) => entry.name === pluginName);
  const fromExpected = Boolean(record?.root) && (expected.length === 0 || expected.includes(realOr(record.root)));
  const problems = [];
  if (!record) problems.push(`Codex does not list the ${pluginName} plugin`);
  else {
    if (!record.installed) problems.push("Codex lists it as not installed");
    if (!record.enabled) problems.push("Codex lists it as switched off");
    if (!fromExpected) problems.push(`Codex would load it from ${record.root ?? "an unknown folder"}, not the installed copy`);
  }
  return { attempted: true, passed: problems.length === 0, reason: problems.join("; ") || null, evidence: { plugin_listed: Boolean(record), root: record?.root ?? null, version: record?.version ?? null } };
}

/** The live canary through trigger.runOneCase in the real profile (builder 4's module, loaded lazily). */
async function livePromptDefault({ host, executable, profile, project, env = process.env, canary, pluginName, home }) {
  const trigger = await lazyModule("trigger.mjs");
  if (typeof trigger?.runOneCase !== "function") return { attempted: false, passed: false, routed: null, reason: "the kit's trigger module is not in this copy" };
  const trial = { host, home, profile, cwd: project, env: hostEnv({ host, home, profile, env }), executable, pluginDirs: [], loaded: [], cleanup: () => {} };
  const testCase = {
    schema: "harness-kit/trigger-case@1", id: "tc-doctor-canary", prompt: canary.prompt, kind: "invented",
    expect: { plugin: pluginName, skill: canary.expect_skill }, forbid: [], labels_confirmed: true,
  };
  const result = await trigger.runOneCase({ trial, testCase, limits: { cases: 1 }, probes: {} });
  if (!result || result.outcome === "error") return { attempted: false, passed: false, routed: result?.routed ?? null, reason: result?.error ?? result?.reason ?? "the canary run failed" };
  return { attempted: true, passed: result.outcome === "pass", routed: result.routed ?? null, reason: result.reason ?? null };
}

function binaryVersionDefault({ name, path: file, args }) {
  try {
    const result = spawnSync(file ?? name, args?.length ? args : ["--version"], { input: "", encoding: "utf8", timeout: 15_000 });
    if (result.error) return null;
    return `${result.stdout ?? ""}\n${result.stderr ?? ""}`.match(/\d+(?:\.\d+){0,2}/)?.[0] ?? null;
  } catch {
    return null;
  }
}

function defaultProbes(env) {
  return {
    findExecutable: (name) => findOnPath(name, env),
    hostVersion: ({ host, executable }) => hostVersion({ host, executable }),
    codexInventory: (args) => readCodexHookInventory(args),
    nativeStart: (args) => nativeStartDefault(args),
    livePrompt: (args) => livePromptDefault(args),
    compareWithGitHub: async (args) => {
      const module = await lazyModule("git-compare.mjs");
      if (typeof module?.compareInstalled !== "function") return { relation: "unknown", reason: "the kit's git-compare module is not in this copy" };
      return module.compareInstalled(args);
    },
    selfUpdate: async (args) => {
      const module = await lazyModule("self-update.mjs");
      if (typeof module?.selfUpdate !== "function") return { skipped: true, reason: "the kit's self-update module is not in this copy" };
      return module.selfUpdate(args);
    },
    binaryVersion: (args) => binaryVersionDefault(args),
    readNotices: async ({ env: childEnv }) => {
      const module = await lazyModule("self-update.mjs");
      if (typeof module?.readNotices !== "function") return [];
      return module.readNotices({ env: childEnv, unacknowledged: true }).map((notice) => notice?.message ?? String(notice));
    },
    envReports: async ({ plugin, env: childEnv }) => {
      const module = await lazyModule("report-env.mjs");
      if (typeof module?.listEnvReports !== "function") return [];
      return module.listEnvReports({ plugin, env: childEnv, open: true });
    },
    // taste-fit (DESIGN.md §17.5): a note when this plugin's upgrade cycle is due. Reads the store only.
    tasteDue: async ({ plugin, machine: machineConfig, env: childEnv, now: clock }) => {
      const module = await lazyModule("taste.mjs");
      if (typeof module?.tasteDueNotes !== "function") return [];
      return module.tasteDueNotes({ plugin, machine: machineConfig, env: childEnv, now: clock });
    },
    // Added by B1 (not in DESIGN.md §3.5's list): the managed settings folder is machine-wide, so tests point it at a temp folder.
    managedSettingsDirectory: () => claudeManagedSettingsDirectory(),
  };
}

// ---------------------------------------------------------------------------
// Findings.

const finding = ({ code, severity, message, host, path: where, blocks }) => {
  const out = { code, severity, message: clip(message, 600) };
  if (host !== undefined) out.host = host;
  if (where) out.path = String(where);
  if (blocks?.length) out.blocks = [...new Set(blocks)];
  return out;
};

const pushFinding = (list, entry) => {
  if (!list.some((item) => item.code === entry.code && item.message === entry.message && (item.host ?? null) === (entry.host ?? null))) list.push(entry);
  return entry;
};

/** A finding from an extra check, made safe for the report schema. */
const cleanExtraFinding = (raw, display) => {
  if (!raw || typeof raw !== "object") return null;
  const code = String(raw.code ?? "extra-check").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "extra-check";
  const severity = SEVERITIES.includes(raw.severity) ? raw.severity : "fault";
  const message = clip(raw.message ?? `${display}: a plugin check reported ${code}.`, 600);
  const host = HOSTS.includes(raw.host) ? raw.host : raw.host === null ? null : undefined;
  const blocks = Array.isArray(raw.blocks) ? raw.blocks.filter((skill) => typeof skill === "string" && skill) : undefined;
  return finding({ code: /^[a-z0-9]/.test(code) ? code : `x-${code}`, severity, message: message.length >= 3 ? message : `${display}: ${code}`, host, path: typeof raw.path === "string" ? raw.path : undefined, blocks });
};

/**
 * "Ready" (in any case) and "no fault found" never appear in output whose
 * exit code is not 0 (D13): in the text, in the --json report, in finding
 * messages and notices alike. The word is replaced, not lowercased, keeping
 * its case pattern ("READY" -> "USABLE").
 */
const CLAIM = /\bready\b|no fault found/i;
const matchCase = (word, replacement) => {
  if (word === word.toUpperCase()) return replacement.toUpperCase();
  if (word[0] === word[0].toUpperCase()) return `${replacement[0].toUpperCase()}${replacement.slice(1)}`;
  return replacement;
};
const neutralise = (text) => String(text).replace(/\bready\b/gi, (word) => matchCase(word, "usable")).replace(/no fault found/gi, "no fault reported");

/** Applies neutralise to every finding message, notice and next step of a report whose exit code is not 0. */
const neutraliseReport = (report) => {
  if (report.exit_code === EXIT.ok) return report;
  for (const entry of allFindings(report)) entry.message = neutralise(entry.message);
  report.notices = (report.notices ?? []).map(neutralise);
  for (const host of report.hosts ?? []) if (host.next_step) host.next_step = neutralise(host.next_step);
  report.summary = neutralise(report.summary);
  return report;
};

// ---------------------------------------------------------------------------
// One host's inventory: every plugin it has registered, where it loads from
// and whether it is switched on.

function claudeInventory({ profile, project, home, managedDirectory }) {
  const registry = readClaudePlugins({ profile });
  const marketplaces = readClaudeMarketplaces({ profile });
  const settings = readClaudeSettings({ profile, project, home, managedDirectory });
  const ids = [...new Set(registry.records.map((record) => record.id))];
  const plugins = ids.map((id) => {
    const records = registry.records.filter((record) => record.id === id);
    const roots = claudeLoadedRoots({ profile, id, records: registry.records, marketplaces });
    const state = claudeEnabled({ id, chain: settings.entries });
    return {
      id, name: nameOf(id), marketplace: records[0].marketplace, version: records[0].version, enabled: state.enabled,
      enabled_file: state.file ?? path.join(profile, "settings.json"), roots, loaded_root: roots.find((root) => root.role === "loaded")?.path ?? null,
      commit: records.find((record) => record.gitCommitSha)?.gitCommitSha ?? null, registered_in: registry.file,
    };
  });
  return { host: "claude", registry, settings, plugins, registered_in: registry.file };
}

function codexInventory({ profile }) {
  const config = readCodexConfig({ codexHome: profile });
  const plugins = config.plugins.map((plugin) => {
    const root = codexPluginRoot({ codexHome: profile, id: plugin.id });
    return {
      id: plugin.id, name: plugin.name, marketplace: plugin.marketplace, version: root ? path.basename(root) : null, enabled: plugin.enabled,
      enabled_file: config.file, roots: root ? [{ path: root, role: "loaded" }] : [], loaded_root: root, commit: null, registered_in: config.file,
    };
  });
  return { host: "codex", config, plugins, registered_in: config.file };
}

const hasSkill = (root, skill) => Boolean(root) && isFile(path.join(root, "skills", skill, "SKILL.md"));

// ---------------------------------------------------------------------------
// Host inspection: installed -> enabled -> trusted.

async function inspectHost({ ctx, host, info, inventory, report }) {
  const { config, display, pluginId, skills, env, probes, receipt, supersededReceipt, projectDir } = ctx;
  const name = HOST_NAMES[host];
  const findings = report.findings;
  const levels = report.levels;
  const add = (level, args) => {
    const entry = pushFinding(findings, finding({ host, ...args }));
    if (level && entry.severity === "fault") ctx.levelFaults[host].add(level);
    return entry;
  };

  if (info.elsewhere) {
    add(null, {
      code: "profile-elsewhere", severity: "fault",
      message: `${name}: this check looked at the profile in ${info.profile}, but ${info.elsewhere.variable} is set to ${info.elsewhere.path}, so ${name} started from this shell uses that profile instead. Nothing was checked there, so nothing is claimed for it. Unset ${info.elsewhere.variable}, or run doctor without --home to check the profile it names.`,
    });
  }
  if (host === "claude" && inventory.registry.error) {
    add("installed", { code: "not-installed", severity: "fault", path: inventory.registry.file, message: `${name}: its plugin list ${inventory.registry.file} cannot be read (${inventory.registry.error}), so ${display} cannot be found there. Repair or reinstall ${name}'s plugins.` });
  }

  const mine = inventory.plugins.filter((plugin) => plugin.name === pluginId);
  if (mine.length === 0) {
    if (!inventory.registry?.error) add("installed", { code: "not-installed", severity: "fault", message: `${name}: ${display} is not installed in this profile (${info.profile}). Install it, then run doctor again.` });
    levels.installed = "failed";
    return null;
  }
  const expectedId = config.install?.hosts?.[host]?.plugin_id;
  const enabledOnes = mine.filter((plugin) => plugin.enabled);
  const chosen = enabledOnes.find((plugin) => plugin.id === expectedId) ?? enabledOnes[0] ?? mine.find((plugin) => plugin.id === expectedId) ?? mine[0];

  // installed
  if (enabledOnes.length > 1) {
    const remove = host === "claude" ? "claude plugin uninstall <id>" : "codex plugin remove <id>";
    add("installed", { code: "duplicate-registration", severity: "fault", message: `${name}: ${display} is registered ${timesWord(enabledOnes.length)} (${enabledOnes.map((plugin) => plugin.id).join(", ")}), so each request could be answered ${timesWord(enabledOnes.length)}. Keep one and remove the others with \`${remove}\`.` });
  }
  const root = chosen.loaded_root;
  const digest = { checked: false, matches: null, expected: null, actual: null, reason: null };
  report.plugin = { id: chosen.id, version: chosen.version ?? null, enabled: Boolean(chosen.enabled), roots: chosen.roots.map((entry) => ({ path: entry.path, role: entry.role })), commit: chosen.commit ?? null, digest };
  if (!root || !isDirectory(root)) {
    const where = root ?? (host === "codex" ? path.join(info.profile, "plugins", "cache", chosen.marketplace ?? "", pluginId) : "its install folder");
    add("installed", { code: "install-folder-missing", severity: "fault", path: where, message: `${name}: ${display} is registered (${chosen.id}), but its folder ${where} is missing, so ${name} cannot load it. Install it again.` });
    digest.reason = "the installed folder is missing";
  } else {
    const manifestRelative = config.install?.hosts?.[host]?.manifest ?? DEFAULT_MANIFESTS[host];
    const manifestFile = path.join(root, manifestRelative);
    const manifest = readJson(manifestFile, null);
    if (!manifest || typeof manifest !== "object" || manifest.name !== pluginId) {
      add("installed", { code: "manifest-unreadable", severity: "fault", path: manifestFile, message: `${name}: the plugin manifest ${manifestFile} is missing, unreadable or names another plugin (${manifest?.name ?? "no name"}), so ${name} may not load ${display}. Install it again.` });
    } else if (typeof manifest.version === "string" && chosen.version && manifest.version !== chosen.version) {
      add("installed", { code: "version-mismatch", severity: "fault", path: manifestFile, message: `${name} records ${display} ${chosen.version}, but the installed folder holds ${manifest.version} (${manifestFile}). Install it again so they match.` });
    }
    if (report.plugin.version === null && typeof manifest?.version === "string") report.plugin.version = manifest.version;
    for (const skill of skills.required) {
      if (!hasSkill(root, skill)) {
        add("installed", { code: "required-skill-missing", severity: "fault", blocks: [skill], path: path.join(root, "skills", skill, "SKILL.md"), message: `${name}: the required skill ${skill} is missing from the installed copy (${path.join(root, "skills", skill, "SKILL.md")}). Install ${display} again.` });
      }
    }
    const expected = receipt?.payload?.digest;
    if (receipt && receipt.payload?.digest_kind && receipt.payload.digest_kind !== "git-blob-sha256@1") {
      digest.reason = `the install receipt uses ${receipt.payload.digest_kind}, which the plugin's own check compares`;
    } else if (typeof expected === "string" && /^[a-f0-9]{64}$/.test(expected)) {
      const actual = payloadDigestOfDir({ dir: root, include: config.install?.payload?.include ?? ["**"], exclude: config.install?.payload?.exclude ?? [] });
      Object.assign(digest, { checked: true, expected, actual: actual.digest, matches: actual.digest === expected, reason: null });
      if (!digest.matches && supersededReceipt) {
        digest.reason = `the kit install receipt describes commit ${supersededReceipt.receipt.slice(0, 12)}, and ${display}'s own installer later installed commit ${supersededReceipt.current.slice(0, 12)}, so its digest no longer applies`;
      } else if (!digest.matches) {
        add("installed", { code: "payload-digest-mismatch", severity: "fault", path: root, message: `${name}: the installed files at ${root} differ from the build the installer recorded (expected ${expected.slice(0, 12)}, found ${actual.digest.slice(0, 12)}). Something changed them after the install. Install ${display} again.` });
      }
    } else {
      digest.reason = "no kit install receipt names a payload digest";
    }
  }
  levels.installed = ctx.levelFaults[host].has("installed") ? "failed" : "proved";

  // enabled
  if (!chosen.enabled) {
    add("enabled", {
      code: "plugin-disabled", severity: "fault", path: chosen.enabled_file,
      message: host === "claude"
        ? `${name}: ${display} is switched off in ${chosen.enabled_file}. Switch it on with \`claude plugin enable ${chosen.id}\`, then start a new session.`
        : `${name}: ${display} is switched off in ${chosen.enabled_file} (enabled = false). Set it to true, then start a new session.`,
    });
  }
  if (host === "claude") {
    for (const entry of inventory.settings.unreadable) {
      add("enabled", { code: "managed-settings-unreadable", severity: "fault", path: entry.file, message: `${name}: the managed settings ${entry.file} cannot be read (${entry.reason}), so this check cannot tell whether your organization switches ${display} or its hooks off.` });
    }
    if (config.hooks?.claude) {
      const blocked = claudeHooksBlocked({ chain: inventory.settings.entries, enabledIds: enabledOnes.map((plugin) => plugin.id) });
      if (blocked?.code === "hooks-disabled") {
        add("enabled", {
          code: "hooks-disabled", severity: "fault", path: blocked.file,
          message: blocked.level === "managed"
            ? `${name}: every hook is switched off by "disableAllHooks": true in your organization's managed settings (${blocked.file}), so ${display}'s hooks would never run. Only an administrator can change that.`
            : `${name}: every hook is switched off by "disableAllHooks": true in ${blocked.file}, so ${display}'s hooks would never run. Remove that line or set it to false, then start a new session.`,
        });
      } else if (blocked?.code === "hooks-blocked-by-policy") {
        add("enabled", { code: "hooks-blocked-by-policy", severity: "fault", path: blocked.file, message: `${name}: your organization's managed settings (${blocked.file}) set "allowManagedHooksOnly": true, which blocks every plugin's hooks, so ${display}'s hooks would never run. An administrator can switch ${display} on in the managed settings to exempt it.` });
      }
    }
  }
  levels.enabled = ctx.levelFaults[host].has("enabled") ? "failed" : "proved";

  // trusted (Codex, plugins with Codex hooks)
  if (host === "codex" && config.hooks?.codex) {
    if (!chosen.enabled) levels.trusted = "not-checked";
    else {
      let inventoryResult;
      try {
        inventoryResult = await probes.codexInventory({ executable: info.executable ?? "codex", profile: info.profile, project: projectDir, env });
      } catch (error) {
        inventoryResult = { ran: false, reason: firstLine(error?.message) || "the check crashed" };
      }
      if (!inventoryResult?.ran) {
        add("trusted", { code: "codex-inventory-unavailable", severity: "fault", message: `${name}: Codex did not answer when asked which hooks it would run (${inventoryResult?.reason || "no reason given"}), so trust could not be checked. Start Codex once, then run doctor again.` });
        levels.trusted = "failed";
      } else {
        const belongs = (hook) => nameOf(hook?.pluginId) === pluginId || nameOf(String(hook?.key ?? "").split(":")[0]) === pluginId;
        const listed = (inventoryResult.hooks ?? []).filter(belongs);
        const review = [];
        if (listed.length === 0) {
          add("trusted", { code: "trust-unknown", severity: "fault", message: `${name}: ${display} ships hooks, but Codex lists none of them, so they would not run. Install ${display} again, then run doctor again.` });
        }
        for (const hook of listed) {
          const event = hook.eventName ?? hook.event ?? "an event";
          if (hook.enabled !== true) add("trusted", { code: "codex-hook-disabled", severity: "fault", message: `${name}: the ${display} hook for ${event} is switched off in Codex. Open Codex, type /hooks and switch it on.` });
          if (hook.trustStatus === "modified" || hook.trustStatus === "untrusted") review.push({ event, status: hook.trustStatus });
          else if (hook.trustStatus !== "trusted") add("trusted", { code: "trust-unknown", severity: "fault", message: `${name}: Codex reports the ${display} hook for ${event} in a state this check does not know ("${hook.trustStatus ?? "none"}"). Open Codex and type /hooks to see it.` });
        }
        if (review.length) {
          const modified = review.filter((entry) => entry.status === "modified").length;
          const untrusted = review.length - modified;
          const parts = [modified ? `${plural(modified, `${display} hook`)} changed since your last review` : null, untrusted ? `${plural(untrusted, `${display} hook`)} not yet trusted` : null].filter(Boolean);
          add("trusted", { code: "codex-hooks-pending-review", severity: "pending", message: `${name}: ${parts.join(" and ")}; Codex skips them until you review them. ${codexReviewLine(display)}` });
          report.next_step = codexReviewLine(display);
        }
        levels.trusted = ctx.levelFaults[host].has("trusted") ? "failed" : review.length ? "pending" : "proved";
      }
    }
  }
  return chosen;
}

// ---------------------------------------------------------------------------
// Plugin-wide checks (§3.5.1, second table).

function blockFinding(ctx, skill, because, host) {
  return finding({
    code: "skill-blocked", severity: ctx.skills.required.includes(skill) ? "fault" : "warning", host, blocks: [skill],
    message: `${skill} can't run: ${because}. Install it, or mark ${skill} as not used on this machine.`,
  });
}

async function pluginChecks(ctx) {
  const { config, display, pluginId, inUsePresent, inventories, chosen, moves, home, discovered, probes } = ctx;
  const out = ctx.pluginFindings;
  const hostFindings = (host) => ctx.hostReports[host].findings;
  const pluginIn = (host, id) => (inventories[host]?.plugins ?? []).filter((plugin) => plugin.name === id);

  // Companions.
  for (const companion of config.companions ?? []) {
    for (const host of (companion.hosts ?? HOSTS).filter((candidate) => inUsePresent.includes(candidate))) {
      const records = pluginIn(host, companion.plugin);
      const live = records.filter((plugin) => plugin.enabled);
      const severity = companion.required ? "fault" : "warning";
      let because = null;
      if (live.length === 0) {
        pushFinding(hostFindings(host), finding({ code: "companion-missing", severity, host, message: `${HOST_NAMES[host]}: ${display} works with the ${companion.plugin} plugin, which is not installed and switched on here (${companion.why})` }));
        because = `the ${companion.plugin} plugin is not installed and switched on in ${HOST_NAMES[host]}`;
      } else if (companion.min_version) {
        const version = live[0].version ?? readJson(path.join(live[0].loaded_root ?? "", config.install?.hosts?.[host]?.manifest ?? DEFAULT_MANIFESTS[host]), null)?.version ?? null;
        if (!version || compareVersions(version, companion.min_version) < 0) {
          pushFinding(hostFindings(host), finding({ code: "companion-too-old", severity, host, message: `${HOST_NAMES[host]}: ${display} needs ${companion.plugin} ${companion.min_version} or newer, but ${version ?? "an unknown version"} is installed (${companion.why})` }));
          because = `the ${companion.plugin} plugin in ${HOST_NAMES[host]} is older than ${companion.min_version}`;
        }
      }
      if (because) for (const skill of companion.required_for ?? []) pushFinding(hostFindings(host), blockFinding(ctx, skill, because, host));
    }
  }

  // Conflicts.
  for (const conflict of config.conflicts ?? []) {
    for (const host of inUsePresent) {
      if (pluginIn(host, conflict.plugin).some((plugin) => plugin.enabled)) {
        pushFinding(hostFindings(host), finding({ code: "conflict-installed", severity: conflict.severity === "fault" ? "fault" : "warning", host, message: `${HOST_NAMES[host]}: the ${conflict.plugin} plugin is installed and switched on beside ${display} (${conflict.why})` }));
      }
    }
  }

  // Outside binaries.
  for (const binary of config.binaries ?? []) {
    const found = probes.findExecutable(binary.name);
    let because = null;
    const severity = binary.required ? "fault" : "warning";
    if (!found) {
      pushFinding(out, finding({ code: "binary-missing", severity, host: null, message: `${display} uses the ${binary.name} command (${binary.why}), but it was not found on PATH.` }));
      because = `the ${binary.name} command is not installed`;
    } else if (binary.min_version) {
      let version = null;
      try { version = await probes.binaryVersion({ name: binary.name, path: found, args: binary.version_args ?? ["--version"] }); } catch {}
      if (!version) {
        // An unreadable version is treated as too old, as for companions: a required check is not left open.
        const asked = `${binary.name} ${(binary.version_args?.length ? binary.version_args : ["--version"]).join(" ")}`;
        pushFinding(out, finding({ code: "binary-version-unknown", severity, host: null, path: found, message: `${display} needs ${binary.name} ${binary.min_version} or newer (${binary.why}), but the version of ${found} could not be read, so it is treated as too old. Check that \`${asked}\` prints a version, or install a newer ${binary.name}.` }));
        because = `the version of the ${binary.name} command could not be read, so it may be older than ${binary.min_version}`;
      } else if (compareVersions(version, binary.min_version) < 0) {
        pushFinding(out, finding({ code: "binary-too-old", severity, host: null, path: found, message: `${display} needs ${binary.name} ${binary.min_version} or newer (${binary.why}), but ${found} is ${version}.` }));
        because = `the ${binary.name} command is older than ${binary.min_version}`;
      }
    }
    if (because) for (const skill of binary.required_for ?? []) pushFinding(out, blockFinding(ctx, skill, because, null));
  }

  // Outside skills.
  for (const outside of config.outside_skills ?? []) {
    for (const host of inUsePresent) {
      const info = discovered[host];
      const [owner, skill] = outside.name.includes(":") ? outside.name.split(":", 2) : [null, outside.name];
      let present = false;
      if (owner) present = pluginIn(host, owner).some((plugin) => plugin.enabled && (hasSkill(plugin.loaded_root, skill) || isDirectory(path.join(plugin.loaded_root ?? "", "skills", skill))));
      else {
        const folders = host === "claude"
          ? [path.join(info.profile, "skills")]
          : [path.join(home, ".agents", "skills"), path.join(info.profile, "skills"), path.join(info.profile, "skills", ".system")];
        present = folders.some((folder) => isFile(path.join(folder, skill, "SKILL.md")) || isDirectory(path.join(folder, skill)))
          || (inventories[host]?.plugins ?? []).some((plugin) => plugin.enabled && hasSkill(plugin.loaded_root, skill));
      }
      if (present) continue;
      pushFinding(hostFindings(host), finding({ code: "outside-skill-missing", severity: "warning", host, message: `${HOST_NAMES[host]}: the outside skill ${outside.name} was not found in a standalone skill folder or an installed plugin (${outside.why})` }));
      for (const blocked of outside.required_for ?? []) pushFinding(hostFindings(host), blockFinding(ctx, blocked, `the outside skill ${outside.name} is missing in ${HOST_NAMES[host]}`, host));
    }
  }

  if (!moves || typeof moves !== "object" || !Array.isArray(moves.entries)) {
    // moves.json ships inside the byte-identical kit, so an unreadable one means a broken kit copy: a fault, not a skipped check.
    pushFinding(out, finding({ code: "moves-unreadable", severity: "fault", host: null, message: `${display} doctor could not read the skill move list (harness-kit/moves.json), so old standalone copies and moved skills were not checked. That file ships inside ${display}, so this copy is damaged. Install ${display} again.` }));
    ctx.notChecked.push("check:standalone-copies (moves.json unreadable)");
  } else {
    // Standalone copies: only in the host skill folders moves.json names, never in plugin caches.
    const scope = moves.uninstall_scope ?? {};
    const dirs = standaloneSkillDirs({
      home, claudeProfile: discovered.claude.profile, codexHome: discovered.codex.profile,
      extra: (scope.host_skill_folders ?? []).map((folder) => expandHome(folder, { HOME: home })),
    }).filter((entry) => entry.host === "both" || inUsePresent.includes(entry.host));
    const names = new Map();
    for (const entry of moves.entries) {
      const mine = entry?.target?.plugin === pluginId || (entry?.action === "retire" && entry?.source?.plugin === pluginId);
      if (!mine) continue;
      for (const name of entry.uninstall_names ?? []) if (!names.has(name)) names.set(name, entry);
    }
    for (const [name] of names) {
      for (const hit of findStandaloneSkill({ name, dirs })) {
        const link = hit.kind === "symlink" ? ` (a link to ${hit.target ?? "an unreadable target"}${hit.dangling ? ", which no longer exists" : ""})` : "";
        pushFinding(out, finding({
          code: "standalone-copy", severity: "fault", host: hit.host === "both" ? null : hit.host, path: hit.path,
          message: `An old copy of ${name} is still at ${hit.path}${link}, so two copies answer the same requests. Remove it (the cleanup step does this, with a backup).`,
        }));
      }
    }

    // Moved skills still served by the plugin they left. A retired plugin is left out: updating it fixes
    // nothing, and the retired-plugin check below already says to uninstall it.
    const retiredPlugins = new Set(moves.retired_plugins ?? []);
    for (const entry of moves.entries) {
      const source = entry?.source;
      if (!source?.plugin || !MOVE_ACTIONS.includes(entry.action) || !source.skill_md || !entry.skill) continue;
      const targets = [entry.target, ...(entry.split_parts ?? [])].filter(Boolean);
      const keptBy = (plugin) => targets.some((target) => target.plugin === plugin && target.name === entry.skill);
      const whereTo = entry.action === "retire" ? "was retired" : `moved to ${entry.target?.plugin ?? "another plugin"}`;
      const check = (owner) => {
        if (keptBy(owner)) return;
        for (const host of inUsePresent) {
          for (const plugin of pluginIn(host, owner)) {
            const folder = plugin.loaded_root ? path.join(plugin.loaded_root, "skills", entry.skill) : null;
            if (!folder || !fs.existsSync(folder)) continue;
            pushFinding(hostFindings(host), finding({
              code: "stale-moved-skill", severity: "fault", host, path: folder,
              message: `${HOST_NAMES[host]}: the installed ${owner} still holds ${entry.skill} (${folder}), which ${whereTo}, so two plugins can answer the same requests. Update ${owner}.`,
            }));
          }
        }
      };
      if (source.plugin === pluginId) check(pluginId);
      else if (entry.target?.plugin === pluginId && !retiredPlugins.has(source.plugin)) check(source.plugin);
    }

    // Older version folders of a plugin a skill moved out of, left in a host's plugin cache (kit 1.0.4, C3 part 4).
    // The hosts load only the installed version, so these are warnings: stale copies to remove, never a routing fault.
    // The loaded version (and its cache copy) is left to stale-moved-skill and retired-plugin-installed above.
    const stale = new Map();
    for (const entry of moves.entries) {
      const source = entry?.source;
      if (!source?.plugin || source.plugin === pluginId || !MOVE_ACTIONS.includes(entry.action) || !entry.skill) continue;
      const targets = [entry.target, ...(entry.split_parts ?? [])].filter(Boolean);
      if (!targets.some((target) => target.plugin === pluginId) || targets.some((target) => target.plugin === source.plugin && target.name === entry.skill)) continue;
      for (const host of inUsePresent) {
        const cacheRoot = discovered[host]?.profile ? path.join(discovered[host].profile, "plugins", "cache") : null;
        if (!cacheRoot) continue;
        const current = new Set(pluginIn(host, source.plugin)
          .flatMap((plugin) => [plugin.loaded_root, ...(plugin.roots ?? []).map((root) => root.path)])
          .filter(Boolean).map((dir) => path.resolve(dir)));
        for (const market of subfolders(cacheRoot)) {
          for (const version of subfolders(path.join(cacheRoot, market, source.plugin))) {
            const folder = path.join(cacheRoot, market, source.plugin, version);
            if (current.has(path.resolve(folder)) || !fs.existsSync(path.join(folder, "skills", entry.skill))) continue;
            const key = `${host}\0${folder}`;
            if (!stale.has(key)) stale.set(key, { host, folder, plugin: source.plugin, version, skills: [] });
            if (!stale.get(key).skills.includes(entry.skill)) stale.get(key).skills.push(entry.skill);
          }
        }
      }
    }
    for (const { host, folder, plugin, version, skills: held } of stale.values()) {
      pushFinding(hostFindings(host), finding({
        code: "old-cache-copy", severity: "warning", host, path: folder,
        message: `${HOST_NAMES[host]}: an old ${plugin} ${version} folder in the plugin cache still holds ${held.join(", ")}, which now ${held.length === 1 ? "lives" : "live"} in ${display}. ${HOST_NAMES[host]} does not load that version, but it is a stale copy; remove ${folder}.`,
      }));
    }

    // Retired plugins whose skills this plugin took.
    for (const retired of moves.retired_plugins ?? []) {
      if (retired === pluginId) continue;
      const took = moves.entries.some((entry) => entry?.source?.plugin === retired && [entry.target, ...(entry.split_parts ?? [])].some((target) => target?.plugin === pluginId));
      if (!took) continue;
      for (const host of inUsePresent) {
        if (pluginIn(host, retired).some((plugin) => plugin.enabled)) {
          pushFinding(hostFindings(host), finding({ code: "retired-plugin-installed", severity: "fault", host, message: `${HOST_NAMES[host]}: the retired plugin ${retired} is still installed and switched on, and its skills now live in ${display}, so both answer the same requests. Uninstall ${retired}.` }));
        }
      }
    }
  }

  // Hosts differ.
  const both = HOSTS.filter((host) => inUsePresent.includes(host) && chosen[host]);
  if (both.length === 2) {
    const [claude, codex] = both.map((host) => ctx.hostReports[host].plugin);
    const differentVersion = claude?.version && codex?.version && claude.version !== codex.version;
    const differentFiles = claude?.digest?.actual && codex?.digest?.actual && claude.digest.actual !== codex.digest.actual;
    if (differentVersion || differentFiles) {
      pushFinding(out, finding({
        code: "hosts-differ", severity: "warning", host: null,
        message: differentVersion
          ? `Claude Code holds ${display} ${claude.version} and Codex holds ${codex.version}, so the two hosts answer differently. Install the same version in both.`
          : `Claude Code and Codex hold ${display} ${claude.version ?? ""} with different files, so the two hosts answer differently. Install the same build in both.`,
      }));
    }
  }
}

// ---------------------------------------------------------------------------
// The installed copy, as compareInstalled reads it (DESIGN.md §6.2, §6.3).

/**
 * -> { installed: { commit, version, source, digest }, hostsDiffer }
 * The commit is the kit receipt's when the receipt describes the loaded copy
 * (its git-blob digest equals the loaded root's, or it records another digest
 * kind, which the plugin's own check compares), else the host's own record
 * (Claude Code's gitCommitSha), else null with the loaded copy's digest, so
 * compareInstalled finds the commit by digest. Two hosts with different files
 * are reported as hostsDiffer and not compared, as self-update does.
 */
function installedCopyFor({ config, receipt, installedHosts, hostReports }) {
  const include = config.install?.payload?.include ?? ["**"];
  const exclude = config.install?.payload?.exclude ?? [];
  const digestOf = (entry) => {
    const recorded = hostReports[entry.host]?.plugin?.digest;
    if (recorded?.checked && typeof recorded.actual === "string") return recorded.actual;
    if (!entry.root || !isDirectory(entry.root)) return null;
    try { return payloadDigestOfDir({ dir: entry.root, include, exclude }).digest; } catch { return null; }
  };
  const copies = installedHosts.map((entry) => ({ ...entry, digest: digestOf(entry) }));
  const digests = new Set(copies.map((entry) => entry.digest).filter(Boolean));
  const lead = copies.find((entry) => entry.digest) ?? copies[0] ?? null;
  const gitBlob = receipt?.payload?.digest_kind === undefined || receipt?.payload?.digest_kind === "git-blob-sha256@1";
  const receiptCommit = /^[a-f0-9]{40}$/.test(String(receipt?.commit ?? "")) ? receipt.commit : null;
  let commit = null;
  let source = "unknown";
  if (receiptCommit && (!gitBlob || (lead?.digest && receipt.payload?.digest === lead.digest))) { commit = receiptCommit; source = "receipt"; }
  else if (lead?.commit) { commit = lead.commit; source = "host-record"; }
  return {
    installed: { commit, version: lead?.version ?? receipt?.version ?? null, source, digest: lead?.digest ?? null },
    hostsDiffer: digests.size > 1,
  };
}

// ---------------------------------------------------------------------------
// Levels, exit code, summary.

/** The highest level proved with every lower one proved or not applicable (DESIGN.md §3.5). */
export function settleLevel(levels) {
  let level = null;
  for (const candidate of LEVELS) {
    const state = levels?.[candidate];
    if (state === "proved") level = candidate;
    else if (state === "not-applicable") continue;
    else break;
  }
  return level;
}

const allFindings = (report) => [...(report.hosts ?? []).flatMap((host) => host.findings ?? []), ...(report.plugin_checks ?? [])];

/**
 * The exit code from the report's own contents (§3.5.2): 4 when no host in
 * use is present and none failed; 1 on any fault anywhere; 3 on any pending
 * review; else 0. A host in use that is absent fails only when another host
 * was found, so it counts as considered then.
 */
export function exitCodeFor(report) {
  const considered = (report.hosts ?? []).filter((host) => (host.present && host.outcome !== "not-used") || host.outcome === "failed");
  if (considered.length === 0) return EXIT.noHost;
  const findings = allFindings(report);
  if (findings.some((entry) => entry.severity === "fault")) return EXIT.failed;
  if (findings.some((entry) => entry.severity === "pending")) return EXIT.pendingReview;
  return EXIT.ok;
}

const OUTCOME_FOR_EXIT = Object.freeze({ 0: "ok", 1: "failed", 3: "pending-review", 4: "no-host" });

const summaryFor = (report, display, branch) => {
  if (report.outcome === "no-host") {
    const looked = (report.hosts ?? []).filter((host) => host.outcome !== "not-used").map((host) => host.name);
    return clip(`${display} doctor: ${looked.length === 1 ? `${looked[0]} was not found` : "neither Claude Code nor Codex was found"} for ${report.home}.`, 400);
  }
  if (report.outcome === "failed") {
    const faults = allFindings(report).filter((entry) => entry.severity === "fault");
    const first = faults[0];
    // A message that itself claims readiness (a plugin's own wording) is named by its code instead of quoted.
    const firstText = !first ? "see the findings" : CLAIM.test(first.message) ? `${first.code}${first.host ? ` in ${HOST_NAMES[first.host]}` : ""}; see the findings.` : first.message;
    return clip(neutralise(`${display} doctor: ${plural(faults.length, "problem")}, so ${display} would not work fully. First: ${firstText}`), 400);
  }
  if (report.outcome === "pending-review") return clip(`${display} doctor: installed, waiting for your review in Codex. ${codexReviewLine(display)}`, 400);
  const levels = report.hosts.filter((host) => host.present && host.outcome !== "not-used").map((host) => `${host.name}: ${host.level ?? "not proved"}`);
  const github = report.github?.relation === "equal" && report.github.target_commit ? ` The installed copy matches GitHub ${branch} (${sha7(report.github.target_commit)}).` : "";
  return clip(`${display} doctor: no fault found. ${levels.join(". ")}.${github}`, 400);
};

const LEVEL_WORDS = Object.freeze({
  installed: "installed (the files are in place)",
  enabled: "installed and switched on",
  trusted: "installed, switched on and its hooks trusted",
  starts: "installed, switched on, and the host itself loads it",
  running: "installed, switched on, loaded, and a live prompt reached it",
});

const GITHUB_WORDS = Object.freeze({
  equal: "the installed copy is the newest commit that passed its checks",
  behind: "GitHub has a newer commit that passed its checks",
  ahead: "the installed copy is ahead of the newest commit that passed its checks",
  diverged: "the installed copy and GitHub have each moved on from a shared starting point",
  unknown: "the installed copy could not be compared",
});

/** The report in plain lines. The first line is report.summary. */
export function formatDoctorReport(report) {
  const lines = [report.summary, ""];
  lines.push(`Checked ${report.plugin} ${report.version ?? "(version unknown)"} for home ${report.home}${report.project ? `, project ${report.project}` : ""}, in ${report.mode} mode.`);
  const tag = { fault: "", pending: "waiting: ", warning: "warning: ", note: "note: " };
  const listFindings = (findings) => [...findings]
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
    .forEach((entry) => lines.push(`  - ${tag[entry.severity] ?? ""}${entry.message}`));
  for (const host of report.hosts ?? []) {
    if (host.outcome === "not-used") { lines.push(`${host.name}: not used here, so not checked.`); continue; }
    if (host.outcome === "absent") { lines.push(`${host.name}: not found for this home.`); continue; }
    if (host.outcome === "failed") lines.push(`${host.name}: problems found (profile ${host.profile}).`);
    else if (host.outcome === "pending-review") lines.push(`${host.name}: installed, waiting for your review (profile ${host.profile}).`);
    else lines.push(`${host.name}: ${LEVEL_WORDS[host.level] ?? "not proved"} (profile ${host.profile}).`);
    listFindings(host.findings ?? []);
    if (host.next_step) lines.push(`  Next: ${host.next_step}`);
  }
  if (report.plugin_checks?.length) {
    lines.push("Plugin checks:");
    listFindings(report.plugin_checks);
  }
  const github = report.github ?? {};
  lines.push(github.checked
    ? `GitHub: ${GITHUB_WORDS[github.relation] ?? "not compared"}${github.target_commit ? ` (commit ${sha7(github.target_commit)})` : ""}${github.reason && github.relation === "unknown" ? `: ${github.reason}` : ""}.`
    : `GitHub: not compared (${github.reason ?? "skipped"}).`);
  if (report.not_checked?.length) lines.push(`Not checked: ${report.not_checked.join(", ")}.`);
  if (report.notices?.length) {
    lines.push("Notices:");
    for (const notice of report.notices) lines.push(`  - ${notice}`);
  }
  const text = `${lines.join("\n")}\n`;
  return report.exit_code === EXIT.ok ? text : neutralise(text);
}

// ---------------------------------------------------------------------------
// runDoctor.

const emptyLevels = (host, config) => ({
  installed: "not-checked",
  enabled: "not-checked",
  trusted: host === "codex" && config.hooks?.codex ? "not-checked" : "not-applicable",
  starts: "not-checked",
  running: "not-checked",
});

function readSelfUpdateState(env) {
  return readJson(path.join(kitDataDir(env), "self-update", "state.json"), null);
}

/** True when `homeDir` is the environment's own home (env.HOME), links resolved. */
function isOwnHome(homeDir, env) {
  let own;
  try { own = resolveHome(undefined, env); } catch { return false; }
  return own === homeDir;
}

/**
 * Runs every check and returns the report (schemas/doctor-report.schema.json).
 * See DESIGN.md §3.5 for the parameters and §3.5.3 for the order of work.
 * `startTimeoutMs` (added by B1) caps the keyless start in starts/live mode;
 * the default is START_TIMEOUT_MS per host. A start stopped at the cap is a
 * failed start (a fault), never "not attempted".
 */
export async function runDoctor({
  config,
  machine = {},
  home,
  project = process.cwd(),
  env = process.env,
  mode = "static",
  hosts: only,
  moves,
  extraChecks,
  selfUpdate: runSelfUpdate = true,
  offline = false,
  probes: givenProbes = {},
  now = () => new Date(),
  startTimeoutMs,
  installState,
} = {}) {
  if (!DOCTOR_MODES.includes(mode)) throw new KitError("bad-mode", `Unknown doctor mode: ${mode}. Use static, starts or live.`, { exit: EXIT.usage });
  if (!config?.plugin?.id) throw new KitError("config-missing", "doctor needs a kit.config.json.", { exit: EXIT.usage });
  if (only !== undefined && only !== null && (!Array.isArray(only) || only.length === 0 || only.some((host) => !HOSTS.includes(host)))) {
    throw new KitError("bad-hosts", "Use --hosts with claude, codex or both.", { exit: EXIT.usage });
  }
  machine = machine ?? {};
  const probes = { ...defaultProbes(env), ...givenProbes };
  const pluginId = config.plugin.id;
  const display = config.plugin.display_name ?? pluginId;
  const skills = effectiveSkills(config, machine);
  const homeDir = resolveHome(home, env);
  const projectDir = project ? path.resolve(project) : null;
  const notChecked = [...skills.not_used];
  const nowDate = () => { const value = now(); return value instanceof Date ? value : new Date(value); };

  const report = {
    schema: REPORT_SCHEMA, plugin: pluginId, version: pluginVersion(config), mode, outcome: "ok", exit_code: 0, summary: "-",
    home: homeDir, project: projectDir, hosts: [], plugin_checks: [], github: { checked: false, relation: null, reason: null },
    self_update: null, not_checked: [], notices: [],
  };
  const notices = [];

  // 1. Self-update first (decision 2), unless switched off or checked recently. The doctor never starts self-update:
  // it runs it only for this machine's own home, and only once a self-update run (the daily job or a manual
  // `self-update`) has written its state, so a doctor run never creates that state or starts the report-only clock (C-1).
  const ownHome = isOwnHome(homeDir, env);
  let skipSelfUpdate = null;
  if (!runSelfUpdate) skipSelfUpdate = "switched off for this run";
  else if (offline) skipSelfUpdate = "offline";
  else if (env.HARNESS_KIT_SELF_UPDATE === "off") skipSelfUpdate = "HARNESS_KIT_SELF_UPDATE=off";
  else if (config.self_update?.enabled === false) skipSelfUpdate = "switched off in kit.config.json";
  else if (!ownHome) skipSelfUpdate = "another home; self-update runs only for this machine's own home";
  else if (!readSelfUpdateState(env)) skipSelfUpdate = "not started on this machine yet; a self-update run starts it";
  else {
    const last = Date.parse(readSelfUpdateState(env)?.last_checked?.[pluginId] ?? "");
    const hours = Number(config.self_update?.check_every_hours ?? 0);
    if (Number.isFinite(last) && hours > 0 && nowDate().getTime() - last < hours * 3_600_000) skipSelfUpdate = `checked less than ${hours} hours ago`;
  }
  if (skipSelfUpdate) notChecked.push(`check:self-update (${skipSelfUpdate})`);
  else {
    try {
      const result = await probes.selfUpdate({ configs: [config], machine, home: homeDir, env, trigger: "doctor", now });
      report.self_update = result && typeof result === "object" ? result : null;
      for (const notice of result?.notices ?? []) notices.push(typeof notice === "string" ? notice : notice?.message ?? String(notice));
    } catch (error) {
      report.self_update = { error: clip(redact(error?.message ?? String(error)), 300) };
      report.plugin_checks.push(finding({ code: "self-update-failed", severity: "note", host: null, message: `Self-update could not run before this check (${clip(redact(firstLine(error?.message)), 200) || "no reason given"}). Nothing was changed by it.` }));
    }
  }

  // 2. Hosts.
  const discovered = discoverHosts({ home: home === undefined || home === null ? undefined : homeDir, env, findExecutable: probes.findExecutable, only });
  const inUse = hostsInUse(machine, discovered);
  // The hosts this run looks for: --hosts, then machine.json's list when it has one. One that is looked for but not here is "absent", not "not used".
  const lookedFor = (Array.isArray(machine?.hosts) ? machine.hosts.filter((host) => HOSTS.includes(host)) : HOSTS).filter((host) => discovered[host]?.wanted !== false);
  const inUsePresent = inUse.filter((host) => discovered[host].present);
  let managedDirectory;
  try { managedDirectory = await probes.managedSettingsDirectory(); } catch { managedDirectory = claudeManagedSettingsDirectory(); }
  // The receipt of the home under check: another home's install state lives apart (install.installDataDir), so a
  // doctor run with --home <trial> reads the trial's receipt, not this machine's own. install passes installState.
  let stateDir = typeof installState === "string" && installState ? installState : null;
  if (!stateDir && home !== undefined && home !== null) {
    const install = await lazyModule("install.mjs");
    try { stateDir = install?.installDataDir?.({ config, env, home: homeDir }) ?? null; } catch { stateDir = null; }
  }
  const receiptFile = path.join(stateDir ?? pluginDataDir(pluginId, env), "install", "receipt.json");
  const receipt = readJson(receiptFile, null);
  // A plugin's own installer can install without the kit (Super-outer's `npm run install:github`), and then the kit
  // receipt still describes the install before. The adapter's own record names the commit in charge (installedState
  // reads it the same way). When the two name different commits, the kit receipt's digest is not compared (19 Dec 2026).
  let adapterCommit = null;
  if (receipt) {
    const install = await lazyModule("install.mjs");
    try { adapterCommit = install?.adapterFor?.(config)?.currentCommit?.({ config, home: homeDir, env })?.commit ?? null; } catch { adapterCommit = null; }
  }
  const isCommit = (value) => /^[a-f0-9]{40}$/.test(String(value ?? ""));
  const supersededReceipt = isCommit(adapterCommit) && isCommit(receipt?.commit) && adapterCommit !== receipt.commit ? { receipt: receipt.commit, current: adapterCommit } : null;

  const hostReports = {};
  for (const host of HOSTS) {
    const info = discovered[host];
    hostReports[host] = {
      host, name: HOST_NAMES[host], present: Boolean(info.present), host_version: null,
      profile: info.profile ?? null, profile_source: info.profile_source ?? null,
      outcome: "ok", levels: emptyLevels(host, config), level: null, plugin: null, findings: [], next_step: null,
    };
  }
  const ctx = {
    config, machine, display, pluginId, skills, env, probes, receipt, supersededReceipt, projectDir, home: homeDir, discovered, inUse, inUsePresent,
    hostReports, inventories: {}, chosen: {}, moves: null, pluginFindings: report.plugin_checks, notChecked,
    levelFaults: { claude: new Set(), codex: new Set() },
  };

  for (const host of inUsePresent) {
    const info = discovered[host];
    const hostReport = hostReports[host];
    if (info.executable) {
      try { hostReport.host_version = (await probes.hostVersion({ host, executable: info.executable })) ?? null; } catch { hostReport.host_version = null; }
    }
    ctx.inventories[host] = host === "claude"
      ? claudeInventory({ profile: info.profile, project: projectDir, home: homeDir, managedDirectory })
      : codexInventory({ profile: info.profile });
    ctx.chosen[host] = await inspectHost({ ctx, host, info, inventory: ctx.inventories[host], report: hostReport });
  }
  // A host the machine config says is in use, but which is not here: a fault
  // whenever any host this run looks at is present (§3.5.2 rule 1 counts
  // hosts after --hosts, not after machine.json), so a machine that lists
  // only Codex while only Claude Code is here fails (1) instead of claiming
  // no host was found (4).
  const anyHostPresent = HOSTS.some((host) => discovered[host].present && discovered[host].wanted !== false);
  if (anyHostPresent) {
    for (const host of inUse.filter((candidate) => !discovered[candidate].present)) {
      hostReports[host].levels.installed = "failed";
      pushFinding(hostReports[host].findings, finding({ code: "not-installed", severity: "fault", host, message: `${HOST_NAMES[host]} is listed as in use on this machine, but it was not found for ${homeDir}, so ${display} is not installed there. Install ${HOST_NAMES[host]}, or remove it from hosts in machine.json.` }));
    }
  }

  // 3. Plugin-wide checks.
  let movesData = moves;
  if (movesData === undefined) movesData = readJson(path.join(KIT_DIR, "moves.json"), null);
  ctx.moves = movesData;
  if (inUsePresent.length > 0) await pluginChecks(ctx);

  // 4. Extra checks from the plugin.
  const extraLevels = { claude: {}, codex: {} };
  // Findings an extra check made about a host this run does not check (--hosts, machine.json, or absent): kept visible as notes in plugin_checks, never counted and never hidden under that host's "not used" line.
  const notUsedExtras = [];
  if (typeof extraChecks === "function" && inUsePresent.length > 0) {
    const hostsForExtra = Object.fromEntries(HOSTS.map((host) => [host, { ...discovered[host], report: hostReports[host] }]));
    let result = null;
    try {
      result = await extraChecks({ config, machine, mode, home: homeDir, project: projectDir, env, hosts: hostsForExtra, probes });
    } catch (error) {
      pushFinding(report.plugin_checks, finding({ code: "extra-check-failed", severity: "fault", host: null, message: `${display}'s own checks crashed (${clip(redact(firstLine(error?.message)), 200) || "no reason given"}), so they prove nothing. Run doctor again; if it repeats, report it.` }));
    }
    for (const raw of Array.isArray(result?.findings) ? result.findings : []) {
      const entry = cleanExtraFinding(raw, display);
      if (!entry) continue;
      if (entry.host && hostReports[entry.host] && !inUse.includes(entry.host)) notUsedExtras.push(entry);
      else if (entry.host && hostReports[entry.host]) pushFinding(hostReports[entry.host].findings, entry);
      else pushFinding(report.plugin_checks, entry);
    }
    for (const host of HOSTS) {
      const given = result?.levels?.[host];
      if (!given || typeof given !== "object") continue;
      for (const level of ["trusted", "starts", "running"]) {
        if (!STATES.includes(given[level])) continue;
        extraLevels[host][level] = given[level];
        hostReports[host].levels[level] = given[level];
      }
    }
  }

  // Blocked skills are graded in one place (§3.5.1 "Blocked skills"): a fault only on a required skill not marked not used.
  for (const entry of allFindings(report)) {
    if (entry.code === "skill-blocked" && entry.blocks?.length) entry.severity = entry.blocks.some((skill) => skills.required.includes(skill)) ? "fault" : "warning";
  }
  for (const entry of notUsedExtras) {
    pushFinding(report.plugin_checks, { ...entry, severity: "note", message: clip(`${HOST_NAMES[entry.host]} is not checked in this run, so this ${entry.severity} from ${display}'s own checks does not count: ${entry.message}`, 600) });
  }

  // A stronger level from the plugin's own checks that failed or waits must carry a finding.
  for (const host of inUsePresent) {
    const hostReport = hostReports[host];
    for (const [level, state] of Object.entries(extraLevels[host])) {
      if (state === "failed" && !hostReport.findings.some((entry) => entry.severity === "fault")) {
        pushFinding(hostReport.findings, finding({ code: "extra-check-failed", severity: "fault", host, message: `${HOST_NAMES[host]}: ${display}'s own checks report "${level}" as failed without saying why. Run doctor again; if it repeats, report it.` }));
      }
      if (state === "pending" && !hostReport.findings.some((entry) => entry.severity === "pending")) {
        pushFinding(hostReport.findings, finding({ code: "codex-hooks-pending-review", severity: "pending", host, message: `${HOST_NAMES[host]}: ${display}'s hooks wait for your review. ${codexReviewLine(display)}` }));
        hostReport.next_step = codexReviewLine(display);
      }
    }
  }

  // 5. Start and live checks, only for hosts with no fault so far.
  if (mode === "static") notChecked.push("check:starts (static mode)", "check:running (static mode)");
  else if (mode === "starts") notChecked.push("check:running (starts mode)");
  for (const host of mode === "static" ? [] : inUsePresent) {
    const hostReport = hostReports[host];
    const info = discovered[host];
    const chosenPlugin = ctx.chosen[host];
    const blocked = !chosenPlugin || hostReport.findings.some((entry) => entry.severity === "fault");
    if (extraLevels[host].starts === undefined) {
      if (blocked) hostReport.levels.starts = "not-attempted";
      else {
        let started;
        try {
          started = await probes.nativeStart({
            host, executable: info.executable, profile: info.profile, project: projectDir, env, home: homeDir, pluginName: pluginId,
            marketplace: chosenPlugin.marketplace ?? config.install?.marketplace?.name ?? null,
            expectedRoots: (hostReport.plugin?.roots ?? []).map((entry) => entry.path), requiredSkills: skills.required,
            timeoutMs: startTimeoutMs,
          });
        } catch (error) {
          started = { attempted: true, passed: false, reason: `the start check crashed (${firstLine(error?.message)})` };
        }
        hostReport.evidence = { ...(hostReport.evidence ?? {}), starts: started?.evidence ?? null };
        if (!started?.attempted) {
          hostReport.levels.starts = "not-attempted";
          pushFinding(hostReport.findings, finding({ code: "native-start-not-attempted", severity: "warning", host, message: `${HOST_NAMES[host]}: a start with no key was not attempted (${started?.reason || "no reason given"}), so "starts" is not proved.` }));
        } else if (started.passed) hostReport.levels.starts = "proved";
        else {
          hostReport.levels.starts = "failed";
          pushFinding(hostReport.findings, finding({ code: "native-start-failed", severity: "fault", host, message: `${HOST_NAMES[host]}: started with no key, ${HOST_NAMES[host]} did not load ${display} as installed (${started.reason || "no reason given"}).` }));
        }
      }
    }
    if (mode !== "live" || extraLevels[host].running !== undefined) continue;
    if (blocked || hostReport.levels.starts === "failed") { hostReport.levels.running = "not-attempted"; continue; }
    const canary = config.doctor?.canary;
    const failLive = (code, message) => {
      hostReport.levels.running = code === "live-not-attempted" ? "not-attempted" : "failed";
      pushFinding(hostReport.findings, finding({ code, severity: "fault", host, message }));
    };
    if (!canary?.prompt || !canary?.expect_skill) {
      failLive("live-not-attempted", `${HOST_NAMES[host]}: kit.config.json has no doctor canary prompt, so a live prompt could not be sent and "running" is not proved.`);
      continue;
    }
    let live;
    try {
      live = await probes.livePrompt({ host, executable: info.executable, profile: info.profile, project: projectDir, env, home: homeDir, canary, pluginName: pluginId });
    } catch (error) {
      live = { attempted: false, reason: `the live check crashed (${firstLine(error?.message)})` };
    }
    hostReport.evidence = { ...(hostReport.evidence ?? {}), running: { routed: live?.routed ?? null, reason: live?.reason ?? null } };
    if (!live?.attempted) failLive("live-not-attempted", `${HOST_NAMES[host]}: the live prompt could not be sent (${live?.reason || "no reason given"}), so "running" is not proved.`);
    else if (!live.passed) {
      const routed = live.routed ? `${live.routed.plugin ?? "(no plugin)"}:${live.routed.skill}` : "no skill";
      failLive("live-failed", `${HOST_NAMES[host]}: the canary prompt went to ${routed}, not ${pluginId}:${canary.expect_skill}, so ${display} is not proved to answer${live.reason ? ` (${live.reason})` : ""}.`);
    } else hostReport.levels.running = "proved";
  }

  // 6. GitHub relation: notes and warnings only.
  const installedHosts = inUsePresent.filter((host) => ctx.chosen[host]).map((host) => ({
    host, plugin_id: ctx.chosen[host].id, version: hostReports[host].plugin?.version ?? null, root: ctx.chosen[host].loaded_root,
    commit: ctx.chosen[host].commit ?? null, commit_source: ctx.chosen[host].commit ? "host-record" : null,
  }));
  // What compareInstalled reads (DESIGN.md §6.2): the installed commit and its source, and the loaded copy's digest,
  // chosen as self-update chooses them (kit 1.0.4, DOCTOR-GITHUB-SHAPE). Hosts holding different files are not compared.
  const installedCopy = installedCopyFor({ config, receipt, installedHosts, hostReports });
  if (offline) {
    report.github = { checked: false, relation: null, reason: "offline" };
    notChecked.push("check:github (offline)");
  } else if (config.ci?.status === "planned") {
    report.github = { checked: false, relation: null, reason: "this plugin has no install-grade CI yet (ci.status is planned)" };
    notChecked.push("check:github (CI planned)");
  } else if (installedHosts.length === 0) {
    report.github = { checked: false, relation: null, reason: "not installed in any host in use" };
  } else {
    let compared;
    if (installedCopy.hostsDiffer) compared = { relation: "unknown", reason: "Claude Code and Codex hold different copies" };
    else {
      try {
        compared = await probes.compareWithGitHub({ config, machine, installed: { ...installedCopy.installed, hosts: installedHosts, receipt }, env });
      } catch (error) {
        compared = { relation: "unknown", reason: firstLine(error?.message) || "the comparison failed" };
      }
    }
    const raw = compared?.relation;
    const relation = ["equal", "behind", "ahead", "diverged"].includes(raw) ? raw : "unknown";
    const reason = raw === "offline" ? "GitHub could not be reached" : raw === "no-ci-pass" ? `none of the recent commits on ${config.github?.branch ?? "the branch"} passed their checks` : compared?.reason ?? null;
    const installedSource = ["receipt", "host-record", "digest-match", "unknown"].includes(compared?.installed?.source) ? compared.installed.source : null;
    report.github = {
      checked: true, relation,
      installed_commit: compared?.installed?.commit ?? null, installed_source: installedSource,
      target_commit: compared?.target?.sha ?? null, reason: reason ? clip(redact(reason), 300) : null,
    };
    const branch = config.github?.branch ?? "main";
    const target = compared?.target?.sha ? ` (commit ${sha7(compared.target.sha)})` : "";
    if (relation === "behind") pushFinding(report.plugin_checks, finding({ code: "github-behind", severity: "note", host: null, message: `GitHub ${branch} has a newer version of ${display} that passed its checks${target}. Self-update installs it once it is live.` }));
    else if (relation === "ahead") pushFinding(report.plugin_checks, finding({ code: "github-ahead", severity: "note", host: null, message: `The ${display} installed here is ahead of the newest commit on GitHub ${branch} that passed its checks${target}. Nothing was changed.` }));
    else if (relation === "diverged") pushFinding(report.plugin_checks, finding({ code: "github-diverged", severity: "warning", host: null, message: `This copy and GitHub ${branch} have each moved on from a shared starting point. Nothing was changed.` }));
    else if (relation === "unknown") pushFinding(report.plugin_checks, finding({ code: "github-unknown", severity: "note", host: null, message: `The ${display} installed here could not be compared with GitHub ${branch}${reason ? ` (${clip(redact(reason), 200)})` : ""}. Nothing was changed.` }));
  }

  // Open environment reports and self-update notices: notes.
  try {
    for (const entry of (await probes.envReports({ plugin: pluginId, env })) ?? []) {
      const what = [entry?.kind, entry?.subject].filter(Boolean).join(" ");
      pushFinding(report.plugin_checks, finding({ code: "env-report-open", severity: "note", host: null, message: `An environment problem is still open${entry?.fingerprint ? ` (${entry.fingerprint})` : ""}: ${clip(redact(what || "no detail"), 200)}${entry?.detail ? ` — ${clip(redact(entry.detail), 200)}` : ""}.` }));
    }
  } catch {}
  try {
    for (const message of (await probes.tasteDue({ plugin: pluginId, machine, env, now: nowDate })) ?? []) {
      pushFinding(report.plugin_checks, finding({ code: "taste-fit-due", severity: "note", host: null, message: clip(redact(String(message)), 500) }));
    }
  } catch {}
  try {
    for (const notice of (await probes.readNotices({ env })) ?? []) notices.push(typeof notice === "string" ? notice : notice?.message ?? String(notice));
  } catch {}
  for (const notice of [...new Set(notices.map((text) => clip(redact(text), 500)).filter(Boolean))]) {
    report.notices.push(notice);
    pushFinding(report.plugin_checks, finding({ code: "self-update-notice", severity: "note", host: null, message: notice.length >= 3 ? notice : `Notice: ${notice}` }));
  }

  // The registry the daily self-update job reads (§5.6) is written by an install into this machine's own home, never
  // by the doctor (C-1). A copy missing from it is a note: the daily job will not update it.
  if (config._file && ownHome && !readJson(path.join(kitDataDir(env), "registry.json"), null)?.plugins?.[pluginId]) {
    pushFinding(report.plugin_checks, finding({ code: "self-update-unregistered", severity: "note", host: null, message: `The daily self-update does not list ${display} yet, so it will not update this copy. Installing ${display} from GitHub adds it.` }));
  }

  // 7. Settle levels and outcomes, then the exit code and the summary.
  for (const host of HOSTS) {
    const hostReport = hostReports[host];
    const findings = hostReport.findings;
    if (!inUse.includes(host) && (!lookedFor.includes(host) || hostReport.present)) hostReport.outcome = "not-used";
    else if (findings.some((entry) => entry.severity === "fault")) hostReport.outcome = "failed";
    else if (!hostReport.present) hostReport.outcome = "absent";
    else if (findings.some((entry) => entry.severity === "pending")) hostReport.outcome = "pending-review";
    else hostReport.outcome = "ok";
    if (hostReport.outcome !== "pending-review" && !findings.some((entry) => entry.severity === "pending")) hostReport.next_step = null;
    hostReport.level = settleLevel(hostReport.levels);
    report.hosts.push(hostReport);
  }
  report.exit_code = exitCodeFor(report);
  report.outcome = OUTCOME_FOR_EXIT[report.exit_code];
  report.not_checked = [...new Set(notChecked)];
  report.summary = summaryFor(report, display, config.github?.branch ?? "main");
  neutraliseReport(report);
  try {
    assertValid("doctor-report", report);
  } catch (error) {
    throw new KitError("doctor-report-invalid", `The doctor report does not match its schema: ${(error.errors ?? [error.message]).slice(0, 3).join("; ")}`, { details: error.errors });
  }
  return report;
}

// ---------------------------------------------------------------------------
// The command.

const USAGE = "Use: kit doctor [--starts | --live] [--hosts claude,codex] [--project <dir>] [--home <dir>] [--no-self-update] [--offline] [--json]\n"
  + "Exit codes: 0 no fault found, 1 a fault, 2 usage, 3 installed and waiting for your review in Codex /hooks, 4 no host found.\n";

/** `kit doctor ...` -> exit code. The CLI loads config, machine config and extra checks and passes them in. */
export async function doctorCommand(argv = [], { config, machine, cwd = process.cwd(), env = process.env, stdout = process.stdout, stderr = process.stderr, probes, extraChecks, moves } = {}) {
  const options = { mode: "static", json: false, selfUpdate: true, offline: false };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    const next = () => {
      const given = argv[index + 1];
      if (given === undefined || given.startsWith("--")) throw new KitError("usage", `${value} needs a value.`, { exit: EXIT.usage });
      index += 1;
      return given;
    };
    try {
      if (value === "doctor" && index === 0) continue;
      if (value === "--live") options.mode = "live";
      else if (value === "--starts") options.mode = options.mode === "live" ? "live" : "starts";
      else if (value === "--json") options.json = true;
      else if (value === "--home") options.home = next();
      else if (value === "--project") options.project = next();
      else if (value === "--config") next();
      else if (value === "--hosts") options.hosts = next().split(",").map((host) => host.trim()).filter(Boolean);
      else if (value === "--no-self-update") options.selfUpdate = false;
      else if (value === "--offline") options.offline = true;
      else if (value === "--help" || value === "-h") { stdout.write(USAGE); return EXIT.ok; }
      else throw new KitError("usage", `Unknown option: ${value}.`, { exit: EXIT.usage });
    } catch (error) {
      stderr.write(`${error.message}\n${USAGE}`);
      return EXIT.usage;
    }
  }
  if (options.hosts && (options.hosts.length === 0 || options.hosts.some((host) => !HOSTS.includes(host)))) {
    stderr.write(`Use --hosts with claude, codex or both.\n${USAGE}`);
    return EXIT.usage;
  }
  if (!config?.plugin?.id) {
    stderr.write("doctor needs a kit.config.json (use --config <file>).\n");
    return EXIT.usage;
  }
  let report;
  try {
    report = await runDoctor({
      config, machine, home: options.home, project: options.project ?? cwd, env, mode: options.mode, hosts: options.hosts,
      selfUpdate: options.selfUpdate, offline: options.offline, probes, extraChecks, ...(moves !== undefined ? { moves } : {}),
    });
  } catch (error) {
    stderr.write(`${error?.message ?? String(error)}\n`);
    return Number.isInteger(error?.exit) ? error.exit : EXIT.failed;
  }
  stdout.write(options.json ? `${JSON.stringify(report, null, 2)}\n` : formatDoctorReport(report));
  return report.exit_code;
}
