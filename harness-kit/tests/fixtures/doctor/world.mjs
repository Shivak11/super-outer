/**
 * A throwaway machine for the doctor's tests: a temporary home with Claude
 * Code and Codex host files in the formats of DESIGN.md §3.4.1, plugins
 * installed the way each host installs them, and fake probes for everything
 * that would start a host or reach GitHub. Invented content only.
 *
 *   const world = makeWorld();
 *   world.install({ name: "demo", skills: ["alpha", "beta", "gamma"] });   // both hosts
 *   const report = await world.doctor({ config });
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { runDoctor } from "../../../lib/doctor.mjs";
import { gitBlobSha1, matchesAny, sha256Hex } from "../../../lib/util.mjs";
import { makePluginRoot, writeClaudeInstalled, writeClaudeMarketplaces, writeClaudeSettings, writeCodexConfig } from "../../helpers/host-files.mjs";
import { makeTempHome } from "../../helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES = HERE;
export const readFixture = (name) => JSON.parse(fs.readFileSync(path.join(HERE, name), "utf8"));
export const SHA_A = "a".repeat(40);
export const SHA_B = "b".repeat(40);

/** A fresh copy of the invented demo config, changed by `change(config)` when given. */
export function demoConfig(change) {
  const config = readFixture("kit.config.json");
  delete config.$comment;
  if (change) change(config);
  return config;
}

/** A fresh copy of the invented move list. */
export function demoMoves(change) {
  const moves = readFixture("moves.json");
  if (change) change(moves);
  return moves;
}

/**
 * Payload digest of a folder, written out from DESIGN.md §6.1 independently
 * of lib/doctor.mjs: sha256 over sorted "<path>\0<git blob sha1>\n" lines.
 */
export function independentDigest(dir, { include = ["**"], exclude = [] } = {}) {
  const lines = [];
  const walk = (current) => {
    for (const name of fs.readdirSync(current)) {
      const full = path.join(current, name);
      const relative = path.relative(dir, full).split(path.sep).join("/");
      const stat = fs.lstatSync(full);
      if (stat.isDirectory()) walk(full);
      else if (matchesAny(relative, include) && !matchesAny(relative, exclude) && !matchesAny(relative, [".in_use/**", "**/.DS_Store"])) {
        lines.push(`${relative}\0${gitBlobSha1(stat.isSymbolicLink() ? Buffer.from(fs.readlinkSync(full)) : fs.readFileSync(full))}\n`);
      }
    }
  };
  walk(dir);
  lines.sort((a, b) => Buffer.compare(Buffer.from(a.split("\0")[0]), Buffer.from(b.split("\0")[0])));
  return sha256Hex(lines.join(""));
}

const trap = (name) => () => { throw new Error(`the ${name} probe was called, but this test did not expect it`); };

/**
 * Every probe doctor can call, as a fake. `calls[name]` counts calls and keeps
 * their arguments. An override of "default" leaves that probe out, so the
 * doctor's own default runs (used with fake host executables only). Probes that start a host default to traps, so a test that
 * did not ask for them fails loudly instead of touching a real host.
 */
export function fakeProbes(world, overrides = {}) {
  const calls = {};
  const base = {
    findExecutable: (name) => world.executables[name] ?? null,
    hostVersion: () => "9.9.9",
    codexInventory: async () => ({ ran: true, hooks: [] }),
    nativeStart: trap("nativeStart"),
    livePrompt: trap("livePrompt"),
    compareWithGitHub: async () => ({ relation: "equal", installed: { commit: SHA_A, version: "1.0.0", source: "receipt" }, target: { sha: SHA_A, run_id: 1, version: "1.0.0" }, head: SHA_A, reason: null }),
    selfUpdate: async () => ({ mode: "report-only", entries: [], notices: [], exit_code: 0 }),
    binaryVersion: () => null,
    readNotices: () => [],
    envReports: () => [],
    managedSettingsDirectory: () => world.managedDir,
    registerPlugin: () => true,
  };
  const probes = {};
  for (const [name, fn] of Object.entries({ ...base, ...overrides })) {
    calls[name] = [];
    if (fn === "default") continue; // leave the key out, so runDoctor uses its real default probe
    probes[name] = (...args) => { calls[name].push(args[0]); return fn(...args); };
  }
  return { probes, calls };
}

/**
 * The world. `profiles: false` makes a home with no host folders.
 * install(): { name, version, skills, hosts, market, kind ("directory" | "github"), enabled, hooks, id }
 */
export function makeWorld({ profiles = true } = {}) {
  const temp = makeTempHome({ profiles });
  const project = path.join(temp.home, "project");
  fs.mkdirSync(project, { recursive: true });
  const world = {
    ...temp,
    project,
    managedDir: path.join(temp.home, "managed-settings"),
    executables: {},
    claude: { records: [], marketplaces: {}, enabled: {}, settings: {} },
    codex: { marketplaces: [], plugins: [] },
    roots: {},

    write() {
      if (fs.existsSync(temp.claudeProfile)) {
        writeClaudeInstalled({ profile: temp.claudeProfile, records: world.claude.records });
        writeClaudeMarketplaces({ profile: temp.claudeProfile, marketplaces: world.claude.marketplaces });
        writeClaudeSettings({ profile: temp.claudeProfile, enabledPlugins: world.claude.enabled, settings: world.claude.settings });
      }
      if (fs.existsSync(temp.codexHome)) writeCodexConfig({ codexHome: temp.codexHome, marketplaces: world.codex.marketplaces, plugins: world.codex.plugins });
      return world;
    },

    installClaude({ name, version = "1.0.0", skills = [], market = `${name}-market`, kind = "directory", enabled = true, hooks = null, id = `${name}@${market}` }) {
      const cache = path.join(temp.claudeProfile, "plugins", "cache", market, name, version);
      let loaded = cache;
      if (kind === "directory") {
        const marketDir = path.join(temp.home, "markets", market);
        loaded = path.join(marketDir, "plugins", name);
        makePluginRoot({ dir: loaded, name, version, skills, hooks });
        const listing = path.join(marketDir, ".claude-plugin", "marketplace.json");
        const existing = fs.existsSync(listing) ? JSON.parse(fs.readFileSync(listing, "utf8")) : { name: market, owner: { name: "owner" }, plugins: [] };
        existing.plugins = [...existing.plugins.filter((plugin) => plugin.name !== name), { name, version, source: `./plugins/${name}` }];
        fs.mkdirSync(path.dirname(listing), { recursive: true });
        fs.writeFileSync(listing, `${JSON.stringify(existing, null, 2)}\n`);
        world.claude.marketplaces[market] = { source: { source: "directory", path: marketDir }, installLocation: marketDir };
      } else {
        world.claude.marketplaces[market] = { source: { source: "github", repo: `Owner/${name}` }, installLocation: path.join(temp.claudeProfile, "plugins", "marketplaces", market) };
      }
      makePluginRoot({ dir: cache, name, version, skills, hooks });
      world.claude.records = world.claude.records.filter((record) => record.id !== id);
      world.claude.records.push({ id, installPath: cache, version, ...(kind === "github" ? { gitCommitSha: SHA_A } : {}) });
      world.claude.enabled[id] = enabled;
      (world.roots[name] ??= {}).claude = loaded;
      (world.roots[name].claudeCache ??= cache);
      return loaded;
    },

    installCodex({ name, version = "1.0.0", skills = [], market = `${name}-market`, enabled = true, hooks = null, id = `${name}@${market}` }) {
      const root = path.join(temp.codexHome, "plugins", "cache", market, name, version);
      makePluginRoot({ dir: root, name, version, skills, hooks });
      if (!world.codex.marketplaces.some((entry) => entry.name === market)) world.codex.marketplaces.push({ name: market, source_type: "local", source: path.join(temp.home, "markets", market) });
      world.codex.plugins = world.codex.plugins.filter((plugin) => plugin.id !== id);
      world.codex.plugins.push({ id, enabled });
      (world.roots[name] ??= {}).codex = root;
      return root;
    },

    install({ hosts = ["claude", "codex"], ...options }) {
      if (hosts.includes("claude")) world.installClaude(options);
      if (hosts.includes("codex")) world.installCodex(options);
      return world.write();
    },

    /** The usual healthy demo: skills alpha, beta (required) and gamma (optional), in both hosts. */
    healthy(options = {}) {
      return world.install({ name: "demo", skills: ["alpha", "beta", "gamma"], ...options });
    },

    writeReceipt({ digest, kind = "git-blob-sha256@1" }) {
      const file = path.join(temp.dataHome, "demo", "install", "receipt.json");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `${JSON.stringify({ schema: "harness-kit/install-receipt@1", plugin: "demo", version: "1.0.0", commit: SHA_A, payload: { digest, digest_kind: kind, files: 1 } }, null, 2)}\n`);
      return file;
    },

    /** Runs the doctor on this world. `moves: "kit"` reads the kit's real moves.json; `startTimeoutMs` caps the default start probe. */
    async doctor({ config = demoConfig(), machine = {}, moves = demoMoves(), probes: overrides = {}, mode = "static", hosts, extraChecks, offline, selfUpdate, startTimeoutMs, home = temp.home, env = temp.env } = {}) {
      const fakes = fakeProbes(world, overrides);
      const report = await runDoctor({
        config, machine, home, project, env, mode, hosts, extraChecks, offline, selfUpdate, startTimeoutMs, probes: fakes.probes,
        ...(moves === "kit" ? {} : { moves }),
      });
      report.calls = fakes.calls;
      return report;
    },
  };
  return world;
}

/** The findings with `code` anywhere in a report. */
export const findingsOf = (report, code) => [...report.hosts.flatMap((host) => host.findings), ...report.plugin_checks].filter((entry) => entry.code === code);
export const hostOf = (report, host) => report.hosts.find((entry) => entry.host === host);

/** A copy of a report without the test-only `calls` field, for schema checks. */
export const withoutCalls = (report) => { const { calls, ...rest } = report; return rest; };
