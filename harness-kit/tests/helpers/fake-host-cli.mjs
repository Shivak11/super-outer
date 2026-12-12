/**
 * Fake Claude Code and Codex for install and self-update tests (builder B2).
 * Nothing here starts a real host or touches the real home.
 *
 *   createFakeHostCli()   a runHostCli({ host, executable, args, env, cwd }) that edits the host
 *                         files of the profile named in env (CLAUDE_CONFIG_DIR / CODEX_HOME), in
 *                         the formats of DESIGN.md §3.4.1. Like the real Claude Code, every
 *                         marketplace add and plugin install stamps a later time (lastUpdated,
 *                         installedAt), so a remove-then-re-add is never byte-identical; compare
 *                         profiles with profileContract(). `clock: <iso>` fixes the time instead.
 *   profileContract()     a profile snapshot with those host timestamps left out.
 *   createFakeHosts()     the hosts.mjs readers install.mjs calls (B1's signatures, DESIGN.md §3.4).
 *   createFakeDoctor()    a runDoctor stand-in: loaded root present, enabled, digest equal to the
 *                         kit receipt; Codex inventory "modified"/"untrusted" -> pending-review.
 *   createFakeLedger()    ciLine/appendLine stand-ins that record what they were given.
 *   seedLegacy()          a pre-kit install (directory marketplace, or GitHub/git marketplace).
 *
 * Commands understood (args after the executable):
 *   claude plugin marketplace add <dir> --scope user | marketplace remove <name> --scope user
 *          plugin install <id> --scope user | uninstall <id> --scope user --keep-data --yes | enable/disable <id>
 *   codex  plugin marketplace add <dir> --json | marketplace remove <name> --json
 *          plugin add <id> --json | plugin remove <id> --json
 * failOn: [{ host, args: [prefix...], status = 1, stderr, times = Infinity, exit }] plants a failure;
 * `exit: <code>` ends the whole process at that command (a crash, for the child-process tests).
 */
import fs from "node:fs";
import path from "node:path";

import { payloadDigestOfDir } from "../../lib/git-compare.mjs";
import { pluginDataDir, readJson } from "../../lib/util.mjs";
import { writeCodexConfig } from "./host-files.mjs";
import { snapshotTree } from "./tmp.mjs";

const CLOCK = "2026-12-11T00:00:00.000Z";
let ticks = 0;
/** One second later on every call in this process, as the hosts' own clocks move between commands. */
const movingClock = () => new Date(Date.parse(CLOCK) + (ticks += 1) * 1000).toISOString();

/** The timestamps Claude Code writes on each marketplace add and plugin install. */
export const HOST_STAMP_KEYS = Object.freeze(["lastUpdated", "installedAt"]);
const CLAUDE_STAMPED_FILES = Object.freeze(["plugins/installed_plugins.json", "plugins/known_marketplaces.json"]);

/**
 * snapshotTree(profile), except that Claude Code's two plugin JSON files are compared by content
 * with HOST_STAMP_KEYS left out: undo promises the same registrations, sources and enabled state,
 * not the same clock (the CLI path re-adds, so the hosts stamp new times; DESIGN.md §5.3).
 */
export function profileContract(profile) {
  const snapshot = snapshotTree(profile);
  for (const relative of CLAUDE_STAMPED_FILES) {
    if (!snapshot[relative]) continue;
    const value = readJson(`${profile}/${relative}`, null);
    snapshot[relative] = { type: "file", mode: snapshot[relative].mode, json: JSON.parse(JSON.stringify(value, (key, inner) => (HOST_STAMP_KEYS.includes(key) ? undefined : inner))) };
  }
  return snapshot;
}
const exists = (target) => { try { fs.lstatSync(target); return true; } catch { return false; } };
const writeJson = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`); };

export function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) {
    const source = path.join(from, name);
    const target = path.join(to, name);
    const stat = fs.lstatSync(source);
    if (stat.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(source), target);
    else if (stat.isDirectory()) copyTree(source, target);
    else fs.copyFileSync(source, target);
  }
}

// ---------------------------------------------------------------------------
// Codex config.toml (the subset writeCodexConfig writes)

const unquote = (value) => {
  const text = value.trim();
  if (text === "true") return true;
  if (text === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  if (text.startsWith('"')) return JSON.parse(text);
  return text;
};

export function parseCodexConfig(text) {
  const marketplaces = [];
  const plugins = [];
  const extra = [];
  let current = null;
  for (const line of String(text).split("\n")) {
    if (line.trim() === "") continue;
    const header = line.match(/^\[(marketplaces|plugins)\.(?:"((?:[^"\\]|\\.)*)"|([A-Za-z0-9_-]+))\]$/);
    if (header) {
      const name = header[2] !== undefined ? JSON.parse(`"${header[2]}"`) : header[3];
      current = header[1] === "marketplaces" ? { name } : { id: name };
      (header[1] === "marketplaces" ? marketplaces : plugins).push(current);
      continue;
    }
    if (/^\[/.test(line)) { current = null; extra.push(line); continue; }
    const pair = line.match(/^([A-Za-z0-9_-]+)\s*=\s*(.+)$/);
    if (pair && current) current[pair[1]] = unquote(pair[2]);
    else extra.push(line);
  }
  return { marketplaces, plugins, extra: extra.join("\n") };
}

const readCodex = (codexHome) => {
  try { return parseCodexConfig(fs.readFileSync(path.join(codexHome, "config.toml"), "utf8")); } catch { return { marketplaces: [], plugins: [], extra: "" }; }
};
const writeCodex = (codexHome, state) => writeCodexConfig({ codexHome, marketplaces: state.marketplaces, plugins: state.plugins, extra: state.extra });

// ---------------------------------------------------------------------------
// The fake CLI

const ok = (stdout = "") => ({ status: 0, stdout, stderr: "", error: undefined });
const fail = (stderr, status = 1) => ({ status, stdout: "", stderr, error: undefined });

const marketplacePluginDir = (marketDir, manifestRelative, name) => {
  const manifest = readJson(path.join(marketDir, manifestRelative), null);
  const entry = manifest?.plugins?.find((plugin) => plugin.name === name);
  if (!entry) return null;
  const source = typeof entry.source === "string" ? entry.source : entry.source?.path;
  return source ? path.resolve(marketDir, source) : null;
};

export function createFakeHostCli({ failOn = [], clock = null } = {}) {
  const stamp = () => clock ?? movingClock();
  const calls = [];
  const remaining = failOn.map((rule) => ({ ...rule, left: rule.times ?? Infinity }));

  const claude = (profile, args) => {
    const installedFile = path.join(profile, "plugins", "installed_plugins.json");
    const marketsFile = path.join(profile, "plugins", "known_marketplaces.json");
    const settingsFile = path.join(profile, "settings.json");
    const installed = readJson(installedFile, null) ?? { version: 2, plugins: {} };
    const markets = readJson(marketsFile, null) ?? {};
    const settings = readJson(settingsFile, null) ?? {};
    const [, verb, ...rest] = args;
    if (verb === "marketplace") {
      const [action, target] = rest;
      if (action === "add") {
        const dir = path.resolve(target);
        const name = readJson(path.join(dir, ".claude-plugin", "marketplace.json"), null)?.name;
        if (!name) return fail(`No marketplace.json in ${dir}`);
        if (markets[name] && markets[name].source?.path !== dir) return fail(`Marketplace ${name} already exists`);
        markets[name] = { source: { source: "directory", path: dir }, installLocation: dir, lastUpdated: stamp() };
        writeJson(marketsFile, markets);
        return ok(`Added marketplace ${name}`);
      }
      if (action === "remove") {
        const entry = markets[target];
        if (!entry) return fail(`Marketplace ${target} not found`);
        for (const id of Object.keys(installed.plugins)) {
          if (id.endsWith(`@${target}`)) {
            delete installed.plugins[id];
            if (settings.enabledPlugins) delete settings.enabledPlugins[id];
          }
        }
        // Claude Code deletes its own clone of a GitHub marketplace.
        const clones = path.join(profile, "plugins", "marketplaces");
        if (entry.source?.source !== "directory" && entry.installLocation && path.resolve(entry.installLocation).startsWith(`${clones}${path.sep}`)) {
          fs.rmSync(entry.installLocation, { recursive: true, force: true });
        }
        delete markets[target];
        writeJson(marketsFile, markets);
        writeJson(installedFile, installed);
        writeJson(settingsFile, settings);
        return ok(`Removed marketplace ${target}`);
      }
      return fail(`unknown marketplace action ${action}`, 2);
    }
    const id = rest[0];
    const [name, market] = String(id).split("@");
    if (verb === "install") {
      const entry = markets[market];
      if (!entry) return fail(`Marketplace ${market} not found`);
      const marketDir = entry.source?.source === "directory" ? entry.source.path : entry.installLocation;
      const pluginDir = marketplacePluginDir(marketDir, ".claude-plugin/marketplace.json", name);
      if (!pluginDir || !exists(pluginDir)) return fail(`Plugin ${name} not found in ${market}`);
      const version = readJson(path.join(pluginDir, ".claude-plugin", "plugin.json"), null)?.version ?? "0.0.0";
      const cache = path.join(profile, "plugins", "cache", market, name, version);
      fs.rmSync(cache, { recursive: true, force: true });
      copyTree(pluginDir, cache);
      const at = stamp();
      installed.plugins[id] = [{ scope: "user", installPath: cache, version, installedAt: at, lastUpdated: at }];
      settings.enabledPlugins = { ...(settings.enabledPlugins ?? {}), [id]: true };
      writeJson(installedFile, installed);
      writeJson(settingsFile, settings);
      return ok(`Installed ${id}`);
    }
    if (verb === "uninstall") {
      if (!installed.plugins[id]) return fail(`Plugin ${id} is not installed`);
      for (const record of installed.plugins[id]) if (record.installPath) fs.rmSync(path.dirname(record.installPath), { recursive: true, force: true });
      delete installed.plugins[id];
      if (settings.enabledPlugins) delete settings.enabledPlugins[id];
      writeJson(installedFile, installed);
      writeJson(settingsFile, settings);
      return ok(`Uninstalled ${id}`);
    }
    if (verb === "enable" || verb === "disable") {
      settings.enabledPlugins = { ...(settings.enabledPlugins ?? {}), [id]: verb === "enable" };
      writeJson(settingsFile, settings);
      return ok();
    }
    return fail(`unknown command ${args.join(" ")}`, 2);
  };

  const codex = (codexHome, args) => {
    const state = readCodex(codexHome);
    const [, verb, ...rest] = args;
    if (verb === "marketplace") {
      const [action, target] = rest;
      if (action === "add") {
        const dir = path.resolve(target);
        const name = readJson(path.join(dir, ".agents", "plugins", "marketplace.json"), null)?.name;
        if (!name) return fail(`No .agents/plugins/marketplace.json in ${dir}`);
        if (state.marketplaces.some((entry) => entry.name === name)) return fail(`Marketplace ${name} already exists`);
        state.marketplaces.push({ name, source_type: "local", source: dir });
        writeCodex(codexHome, state);
        return ok(JSON.stringify({ added: name }));
      }
      if (action === "remove") {
        if (!state.marketplaces.some((entry) => entry.name === target)) return fail(`Marketplace ${target} not found`);
        state.marketplaces = state.marketplaces.filter((entry) => entry.name !== target);
        writeCodex(codexHome, state);
        return ok(JSON.stringify({ removed: target }));
      }
      return fail(`unknown marketplace action ${action}`, 2);
    }
    const id = rest[0];
    const [name, market] = String(id).split("@");
    if (verb === "add") {
      const entry = state.marketplaces.find((candidate) => candidate.name === market);
      if (!entry) return fail(`Marketplace ${market} not found`);
      if (entry.source_type !== "local") return fail("fake codex cannot clone a git marketplace");
      const pluginDir = marketplacePluginDir(entry.source, ".agents/plugins/marketplace.json", name);
      if (!pluginDir || !exists(pluginDir)) return fail(`Plugin ${name} not found in ${market}`);
      const version = readJson(path.join(pluginDir, ".codex-plugin", "plugin.json"), null)?.version ?? readJson(path.join(pluginDir, "plugin.json"), null)?.version ?? "0.0.0";
      const cache = path.join(codexHome, "plugins", "cache", market, name, version);
      fs.rmSync(cache, { recursive: true, force: true });
      copyTree(pluginDir, cache);
      state.plugins = state.plugins.filter((plugin) => plugin.id !== id);
      state.plugins.push({ id, enabled: true });
      writeCodex(codexHome, state);
      return ok(JSON.stringify({ installed: id, version }));
    }
    if (verb === "remove") {
      if (!state.plugins.some((plugin) => plugin.id === id)) return fail(`Plugin ${id} is not installed`);
      state.plugins = state.plugins.filter((plugin) => plugin.id !== id);
      // Codex's remove deletes the plugin's cache (DESIGN.md §5.3).
      fs.rmSync(path.join(codexHome, "plugins", "cache", market, name), { recursive: true, force: true });
      writeCodex(codexHome, state);
      return ok(JSON.stringify({ removed: id }));
    }
    return fail(`unknown command ${args.join(" ")}`, 2);
  };

  const run = ({ host, executable, args, env = {}, cwd } = {}) => {
    const profile = host === "claude" ? env.CLAUDE_CONFIG_DIR : env.CODEX_HOME;
    calls.push({ host, executable, args: [...args], profile, home: env.HOME, cwd });
    if (!profile) return fail(`fake ${host}: no ${host === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME"} in the environment`, 2);
    if (env.SUPER_OUTER_JEV !== "off") return fail(`fake ${host}: SUPER_OUTER_JEV is not off`, 2);
    for (const rule of remaining) {
      if (rule.host !== host || rule.left <= 0) continue;
      if (rule.args.every((part, index) => args[index] === part)) {
        rule.left -= 1;
        if (rule.exit !== undefined) process.exit(rule.exit);
        return fail(rule.stderr ?? `planted failure: ${args.join(" ")}`, rule.status ?? 1);
      }
    }
    // Like Codex 0.169.0: a CODEX_HOME that does not exist is refused ("failed to resolve CODEX_HOME").
    if (host === "codex" && !exists(profile)) return fail(`Error: failed to resolve CODEX_HOME\n\nCaused by:\n    CODEX_HOME points to "${profile}", but that path does not exist`, 1);
    if (args[0] !== "plugin") return fail(`fake ${host}: unknown command ${args.join(" ")}`, 2);
    return host === "claude" ? claude(profile, args) : codex(profile, args);
  };
  return { run, calls };
}

// ---------------------------------------------------------------------------
// The hosts.mjs readers install.mjs uses

export function createFakeHosts({ executables = { claude: "/fake/bin/claude", codex: "/fake/bin/codex" } } = {}) {
  const hosts = {
    HOST_ADDED_FILES: Object.freeze([".in_use/**", "**/.DS_Store"]),
    calls: [],
    discoverHosts({ home, env = {}, only } = {}) {
      const out = {};
      for (const host of ["claude", "codex"]) {
        const variable = host === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
        const profile = env[variable] ?? path.join(home, host === "claude" ? ".claude" : ".codex");
        const executable = executables[host] ?? null;
        const wanted = !only || only.includes(host);
        out[host] = {
          host, name: host === "claude" ? "Claude Code" : "Codex", present: wanted && (exists(profile) || Boolean(executable)),
          executable: wanted ? executable : null, profile, profile_source: env[variable] ? variable : "--home", elsewhere: null,
        };
      }
      return out;
    },
    hostEnv({ host, home, profile, env = {}, extra = {} }) {
      const out = { ...env, HOME: home, SUPER_OUTER_JEV: "off", ...extra };
      if (host === "claude") out.CLAUDE_CONFIG_DIR = profile; else out.CODEX_HOME = profile;
      return out;
    },
    readClaudePlugins({ profile }) {
      const file = path.join(profile, "plugins", "installed_plugins.json");
      const data = readJson(file, null) ?? { plugins: {} };
      const records = [];
      for (const [id, list] of Object.entries(data.plugins ?? {})) {
        const [name, marketplace] = id.split("@");
        for (const entry of list) records.push({ id, name, marketplace, scope: entry.scope, version: entry.version, installPath: entry.installPath, gitCommitSha: entry.gitCommitSha ?? null, lastUpdated: entry.lastUpdated ?? null });
      }
      return { file, records };
    },
    readClaudeMarketplaces({ profile }) {
      return readJson(path.join(profile, "plugins", "known_marketplaces.json"), null) ?? {};
    },
    readClaudeSettings({ profile }) {
      const file = path.join(profile, "settings.json");
      const value = readJson(file, null);
      return { entries: value ? [{ file, level: "user", value }] : [], unreadable: [] };
    },
    claudeEnabled({ id, chain = [] }) {
      let result = { enabled: false, file: null, stated: false };
      for (const entry of chain) {
        const stated = entry.value?.enabledPlugins?.[id];
        if (stated !== undefined) result = { enabled: stated === true, file: entry.file, stated: true };
      }
      return result;
    },
    claudeLoadedRoots({ profile, id, records, marketplaces }) {
      const out = [];
      const [name, market] = id.split("@");
      for (const record of records.filter((entry) => entry.id === id)) {
        const entry = marketplaces[market];
        if (entry?.source?.source === "directory") {
          const dir = marketplacePluginDir(entry.source.path, ".claude-plugin/marketplace.json", name);
          if (dir) out.push({ path: dir, role: "loaded" });
          if (record.installPath) out.push({ path: record.installPath, role: "cache copy" });
        } else if (record.installPath) out.push({ path: record.installPath, role: "loaded" });
      }
      void profile;
      return out;
    },
    readCodexConfig({ codexHome }) {
      const state = readCodex(codexHome);
      return {
        file: path.join(codexHome, "config.toml"),
        plugins: state.plugins.map((plugin) => ({ id: plugin.id, name: plugin.id.split("@")[0], marketplace: plugin.id.split("@")[1], enabled: plugin.enabled !== false })),
        marketplaces: state.marketplaces.map(({ name, source_type, source }) => ({ name, source_type, source })),
      };
    },
    codexPluginRoot({ codexHome, id }) {
      const [name, market] = id.split("@");
      const dir = path.join(codexHome, "plugins", "cache", market, name);
      let versions = [];
      try { versions = fs.readdirSync(dir).filter((entry) => fs.statSync(path.join(dir, entry)).isDirectory()); } catch { return null; }
      if (versions.length === 0) return null;
      const parts = (version) => version.split(/[-+]/)[0].split(".").map(Number);
      versions.sort((a, b) => { const x = parts(a); const y = parts(b); for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return y[i] - x[i]; return 0; });
      return path.join(dir, versions[0]);
    },
  };
  return hosts;
}

// ---------------------------------------------------------------------------
// Doctor and ledger stand-ins

/**
 * runDoctor stand-in. For every host asked about: the plugin is registered once, enabled,
 * its loaded root exists, and (when a kit receipt exists) the root's payload digest equals
 * receipt.payload.digest. codexInventory: "trusted" (default) | "modified" | "untrusted"
 * makes a hooks plugin pending-review in Codex. `throws` makes it throw.
 */
export function createFakeDoctor({ hosts, codexInventory = "trusted", throws = null } = {}) {
  const calls = [];
  const doctor = async ({ config, home, env, mode, hosts: only, selfUpdate, offline }) => {
    calls.push({ mode, hosts: only, selfUpdate, offline, home });
    if (throws) throw throws;
    const receipt = readJson(path.join(pluginDataDir(config.plugin.id, env), "install", "receipt.json"), null);
    const discovered = hosts.discoverHosts({ home, env });
    const reportHosts = [];
    let failed = false;
    let pending = false;
    for (const host of only) {
      const id = config.install.hosts[host].plugin_id;
      const profile = discovered[host].profile;
      let root = null;
      let enabled = false;
      let registered = 0;
      if (host === "claude") {
        const records = hosts.readClaudePlugins({ profile }).records.filter((record) => record.id === id);
        registered = records.length;
        root = hosts.claudeLoadedRoots({ profile, id, records, marketplaces: hosts.readClaudeMarketplaces({ profile }) }).find((entry) => entry.role === "loaded")?.path ?? null;
        enabled = hosts.claudeEnabled({ id, chain: hosts.readClaudeSettings({ profile }).entries }).enabled;
      } else {
        const entries = hosts.readCodexConfig({ codexHome: profile }).plugins.filter((plugin) => plugin.id === id);
        registered = entries.length;
        enabled = entries[0]?.enabled === true;
        root = registered ? hosts.codexPluginRoot({ codexHome: profile, id }) : null;
      }
      const findings = [];
      if (registered !== 1) findings.push(registered ? "duplicate-registration" : "not-installed");
      if (!enabled) findings.push("plugin-disabled");
      if (!root || !exists(root)) findings.push("install-folder-missing");
      else if (receipt?.payload?.digest) {
        const { include, exclude } = config.install.payload;
        if (payloadDigestOfDir({ dir: root, include, exclude }).digest !== receipt.payload.digest) findings.push("payload-digest-mismatch");
      }
      let outcome = findings.length ? "failed" : "ok";
      if (outcome === "ok" && host === "codex" && config.hooks.codex && codexInventory !== "trusted") outcome = "pending-review";
      failed ||= outcome === "failed";
      pending ||= outcome === "pending-review";
      reportHosts.push({ host, outcome, level: outcome === "ok" ? (mode === "static" ? "enabled" : "starts") : outcome === "pending-review" ? "enabled" : null, findings });
    }
    const outcome = failed ? "failed" : pending ? "pending-review" : "ok";
    return { outcome, exit_code: failed ? 1 : pending ? 3 : 0, mode, hosts: reportHosts, summary: `fake doctor: ${outcome}` };
  };
  doctor.calls = calls;
  return doctor;
}

export function createFakeLedger() {
  const lines = [];
  const envs = [];
  return {
    lines,
    /** The environment each appendLine got, in order: it decides which home's ledger the line goes to. */
    envs,
    async ciLine({ sha, runId }) { return { kind: "ci", head: sha, run_id: runId }; },
    appendLine({ name, line, env }) { lines.push({ name, line }); envs.push(env); return line; },
  };
}

// ---------------------------------------------------------------------------
// Pre-kit installs

/** Writes payload files ({ relative: content }) into `dir`. */
export function writeFiles(dir, files) {
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(dir, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
}

/**
 * A pre-kit install of `pluginFiles` (payload-relative) in both hosts:
 *   kind "directory": a local marketplace folder at `dir`, added and installed through the fake CLI;
 *   kind "github":    Claude Code from a GitHub marketplace (clone under <profile>/plugins/marketplaces/<market>),
 *                     Codex from a git marketplace (cache copy only), written directly.
 * `writeManifests` is install.writeMarketplaceManifests.
 */
export function seedLegacy({ kind = "directory", dir, config, machine = {}, files, version, home, cli, hosts, writeManifests, gitCommitSha, only = ["claude", "codex"] }) {
  const name = config.plugin.id;
  const market = config.install.marketplace.name;
  const claudeProfile = path.join(home, ".claude");
  const codexHome = path.join(home, ".codex");
  if (kind === "directory") {
    writeFiles(path.join(dir, "plugins", name), files);
    writeManifests({ dir, config, machine, version });
    for (const host of only) {
      const profile = host === "claude" ? claudeProfile : codexHome;
      const env = hosts.hostEnv({ host, home, profile, env: {} });
      const steps = host === "claude"
        ? [["plugin", "marketplace", "add", dir, "--scope", "user"], ["plugin", "install", config.install.hosts.claude.plugin_id, "--scope", "user"]]
        : [["plugin", "marketplace", "add", dir, "--json"], ["plugin", "add", config.install.hosts.codex.plugin_id, "--json"]];
      for (const args of steps) {
        const result = cli.run({ host, executable: `/fake/bin/${host}`, args, env });
        if (result.status !== 0) throw new Error(`seedLegacy: ${host} ${args.join(" ")}: ${result.stderr}`);
      }
    }
    return;
  }
  if (only.includes("claude")) {
    const clone = path.join(claudeProfile, "plugins", "marketplaces", market);
    writeFiles(path.join(clone, "plugins", name), files);
    writeManifests({ dir: clone, config, machine, version });
    writeJson(path.join(claudeProfile, "plugins", "known_marketplaces.json"), {
      [market]: { source: { source: "github", repo: config.github.repo }, installLocation: clone, lastUpdated: CLOCK },
    });
    const id = config.install.hosts.claude.plugin_id;
    const cache = path.join(claudeProfile, "plugins", "cache", market, name, version);
    writeFiles(cache, files);
    writeJson(path.join(claudeProfile, "plugins", "installed_plugins.json"), {
      version: 2, plugins: { [id]: [{ scope: "user", installPath: cache, version, installedAt: CLOCK, lastUpdated: CLOCK, ...(gitCommitSha ? { gitCommitSha } : {}) }] },
    });
    writeJson(path.join(claudeProfile, "settings.json"), { enabledPlugins: { [id]: true } });
  }
  if (only.includes("codex")) {
    const id = config.install.hosts.codex.plugin_id;
    writeFiles(path.join(codexHome, "plugins", "cache", market, name, version), files);
    writeCodexConfig({ codexHome, marketplaces: [{ name: market, source_type: "git", source: `git@github.com:${config.github.repo}.git` }], plugins: [{ id, enabled: true }] });
  }
}
