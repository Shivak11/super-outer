/**
 * Stand-ins for the `claude` and `codex` commands, for installer tests.
 *
 * They answer the plugin commands the installer uses and keep their state in
 * the throwaway config folder, so no real host is started. They are the same
 * stand-ins the installer's own tests use (developer-update/tests), kept here
 * for tests under tests/. They do not lay files out the way the real hosts
 * do, so tests that use them give the installer a stand-in doctor as well.
 */
import fs from "node:fs";
import path from "node:path";

const SOURCE = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const host = path.basename(process.argv[1]).startsWith("claude") ? "claude" : "codex";
const config = host === "claude" ? process.env.CLAUDE_CONFIG_DIR : process.env.CODEX_HOME;
if (!config) { console.error("missing config root"); process.exit(2); }
const stateFile = host === "claude" ? path.join(config, "plugins", "installed_plugins.json") : path.join(config, "config.toml");
const readState = () => {
  try {
    const parsed = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    if (!Array.isArray(parsed.records)) parsed.records = [];
    if (!parsed.marketplaces || typeof parsed.marketplaces !== "object") parsed.marketplaces = {};
    return parsed;
  } catch { return { records: [], marketplaces: {} }; }
};
const writeState = (state) => {
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\\n");
};
const args = process.argv.slice(2);
if (args[0] !== "plugin") { console.error("unsupported command"); process.exit(2); }
const state = readState();
if (args[1] === "list") { console.log(JSON.stringify(state.records)); process.exit(0); }
if (args[1] === "marketplace" && args[2] === "remove") {
  const name = args[3];
  if (!state.marketplaces[name]) { console.error("marketplace not found"); process.exit(1); }
  delete state.marketplaces[name]; writeState(state); console.log("removed"); process.exit(0);
}
if (args[1] === "marketplace" && args[2] === "add") {
  const source = path.resolve(args[3]);
  const manifest = host === "claude"
    ? path.join(source, ".claude-plugin", "marketplace.json")
    : path.join(source, ".agents", "plugins", "marketplace.json");
  const value = JSON.parse(fs.readFileSync(manifest, "utf8"));
  state.marketplaces[value.name] = source; writeState(state); console.log("added"); process.exit(0);
}
if ((host === "claude" && args[1] === "uninstall") || (host === "codex" && args[1] === "remove")) {
  const id = args[2];
  for (const record of state.records.filter((entry) => (entry.id || entry.pluginId) === id)) {
    const folder = record.installPath || record.source?.path;
    if (folder && folder.startsWith(config)) fs.rmSync(folder, { recursive: true, force: true });
  }
  state.records = state.records.filter((record) => (record.id || record.pluginId) !== id);
  writeState(state); console.log("removed"); process.exit(0);
}
if ((host === "claude" && args[1] === "install") || (host === "codex" && args[1] === "add")) {
  if (process.env.SUPER_OUTER_FAKE_FAIL_HOST === host) { console.error("injected host installation failure"); process.exit(1); }
  // The installer is cut off mid-install, the way a closed terminal cuts it off: no cleanup runs.
  if (process.env.SUPER_OUTER_FAKE_KILL_INSTALLER_AT_HOST === host) { process.kill(process.ppid, "SIGKILL"); process.exit(1); }
  const id = args[2];
  const [name, marketplace] = id.split("@");
  const marketplaceRoot = state.marketplaces[marketplace];
  if (!marketplaceRoot) { console.error("marketplace missing"); process.exit(1); }
  const source = path.join(marketplaceRoot, "plugins", name);
  const plugin = JSON.parse(fs.readFileSync(path.join(source, host === "claude" ? ".claude-plugin/plugin.json" : ".codex-plugin/plugin.json"), "utf8"));
  const destination = path.join(config, "plugins", "cache", marketplace, name, plugin.version);
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(source, destination, { recursive: true });
  state.records = state.records.filter((record) => (record.id || record.pluginId) !== id);
  state.records.push(host === "claude"
    ? { id, name, version: plugin.version, scope: "user", enabled: true, installPath: destination }
    : { pluginId: id, name, marketplaceName: marketplace, version: plugin.version, installed: true, enabled: true, source: { source: "local", path: destination } });
  writeState(state); console.log(JSON.stringify({ installed: id })); process.exit(0);
}
console.error("unsupported plugin command: " + args.join(" "));
process.exit(2);
`;

/** Writes the two stand-ins under `directory` and returns their paths. */
export const installFakeHosts = (directory) => {
  const bin = path.join(directory, "fake-bin");
  fs.mkdirSync(bin, { recursive: true });
  const executables = {};
  for (const host of ["claude", "codex"]) {
    executables[host] = path.join(bin, `${host}-fake`);
    fs.writeFileSync(executables[host], SOURCE, { mode: 0o755 });
  }
  return executables;
};

/** Points the installer at the stand-ins for the length of one test. Returns the function that puts the environment back. */
export const useFakeHosts = (executables, extra = {}) => {
  const values = { SUPER_OUTER_ALLOW_TEST_PLATFORM: "1", SUPER_OUTER_CLAUDE_BIN: executables.claude, SUPER_OUTER_CODEX_BIN: executables.codex, ...extra };
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  return () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  };
};

/** The plugin records a stand-in host holds, as `name@marketplace` ids. */
export const fakeRecords = (home, host) => {
  const file = host === "claude" ? path.join(home, ".claude", "plugins", "installed_plugins.json") : path.join(home, ".codex", "config.toml");
  try { return JSON.parse(fs.readFileSync(file, "utf8")).records.map((record) => record.id || record.pluginId).sort(); } catch { return []; }
};
