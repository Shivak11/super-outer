/**
 * lib/hosts.mjs (DESIGN.md §3.4): host discovery, the readers for the host
 * files of §3.4.1, standalone skill folders, the child environment and the
 * host command runner. Temporary homes and fake commands only.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import {
  HOSTS, HOST_ADDED_FILES, HOST_NAMES, claudeEnabled, claudeHooksBlocked, claudeLoadedRoots, claudeManagedSettingsDirectory,
  codexPluginRoot, discoverHosts, findStandaloneSkill, hostEnv, hostVersion, listHostPlugins, readClaudeMarketplaces,
  readClaudePlugins, readClaudeSettings, readCodexConfig, readCodexHookInventory, runHostCli, standaloneSkillDirs,
} from "../lib/hosts.mjs";
import { fakeAppServer, fakeInventory } from "./helpers/fake-inventory.mjs";
import { makePluginRoot, writeClaudeInstalled, writeClaudeMarketplaces, writeClaudeSettings, writeCodexConfig } from "./helpers/host-files.mjs";
import { cleanup, makeTempDir, makeTempHome } from "./helpers/tmp.mjs";

after(cleanup);

const FIXTURES = path.join(path.dirname(new URL(import.meta.url).pathname), "fixtures", "doctor");
const fixtureText = (name, replacements = {}) => Object.entries(replacements).reduce((text, [from, to]) => text.replaceAll(from, to), fs.readFileSync(path.join(FIXTURES, name), "utf8"));
const fakeRun = (result, calls = []) => (command, args, options) => { calls.push({ command, args, options }); return { status: 0, stdout: "", stderr: "", ...result }; };

test("the host list is Claude Code and Codex only, with the files hosts add to a copy", () => {
  assert.deepEqual([...HOSTS], ["claude", "codex"]);
  assert.deepEqual({ ...HOST_NAMES }, { claude: "Claude Code", codex: "Codex" });
  assert.deepEqual([...HOST_ADDED_FILES], [".in_use/**", "**/.DS_Store"]);
  assert.ok(Object.isFrozen(HOSTS) && Object.isFrozen(HOST_NAMES) && Object.isFrozen(HOST_ADDED_FILES));
});

test("discoverHosts: with no home named, the host variables choose the profile; with a home named, a variable elsewhere is recorded", () => {
  const temp = makeTempHome();
  const none = () => null;
  const plain = discoverHosts({ env: temp.env, findExecutable: none });
  assert.equal(plain.claude.profile, temp.claudeProfile);
  assert.equal(plain.claude.profile_source, "default");
  assert.equal(plain.codex.profile_source, "default");
  assert.equal(plain.claude.present, true);
  assert.equal(plain.claude.elsewhere, null);

  const other = makeTempDir("harness-kit-profile-");
  const byVariable = discoverHosts({ env: { ...temp.env, CLAUDE_CONFIG_DIR: other }, findExecutable: none });
  assert.equal(byVariable.claude.profile, other);
  assert.equal(byVariable.claude.profile_source, "CLAUDE_CONFIG_DIR");

  const named = discoverHosts({ home: temp.home, env: { ...temp.env, CODEX_HOME: other, CLAUDE_CONFIG_DIR: temp.claudeProfile }, findExecutable: none });
  assert.equal(named.codex.profile, temp.codexHome);
  assert.equal(named.codex.profile_source, "--home");
  assert.deepEqual(named.codex.elsewhere, { variable: "CODEX_HOME", path: other });
  assert.equal(named.claude.elsewhere, null, "the variable names the same folder");

  const given = discoverHosts({ home: temp.home, env: temp.env, findExecutable: none, claudeProfile: other });
  assert.equal(given.claude.profile, other);
  assert.equal(given.claude.profile_source, "given");
});

test("discoverHosts: a found command alone makes a host present; --hosts leaves the other host unwanted and never looks its command up", () => {
  const temp = makeTempHome({ profiles: false });
  const asked = [];
  const find = (name) => { asked.push(name); return name === "/opt/codex-dev" ? "/opt/codex-dev" : null; };
  const hosts = discoverHosts({ home: temp.home, env: temp.env, findExecutable: find, executables: { codex: "/opt/codex-dev" } });
  assert.equal(hosts.claude.present, false);
  assert.equal(hosts.codex.present, true);
  assert.equal(hosts.codex.executable, "/opt/codex-dev");
  asked.length = 0;
  const limited = discoverHosts({ home: temp.home, env: temp.env, findExecutable: find, only: ["claude"], executables: { codex: "/opt/codex-dev" } });
  assert.equal(limited.codex.wanted, false);
  assert.equal(limited.codex.executable, null);
  assert.deepEqual(asked, ["claude"]);
});

test("discoverHosts refuses the real home under HARNESS_KIT_TEST=1", () => {
  assert.throws(() => discoverHosts({ env: { HARNESS_KIT_TEST: "1", HOME: os.homedir() }, findExecutable: () => null }), (error) => error.code === "real-home-refused");
});

test("hostVersion reads the version from --version with stdin closed, and null when the command fails", () => {
  const calls = [];
  assert.equal(hostVersion({ host: "claude", executable: "/x/claude", run: fakeRun({ stdout: "2.1.345 (Claude Code)\n" }, calls) }), "2.1.345");
  assert.deepEqual(calls[0].args, ["--version"]);
  assert.equal(calls[0].options.input, "");
  assert.equal(hostVersion({ host: "codex", run: fakeRun({ stdout: "codex-cli 0.169.0\n" }, calls) }), "0.169.0");
  assert.equal(calls[1].command, "codex");
  assert.equal(hostVersion({ host: "codex", run: fakeRun({ status: 1, stdout: "0.1.0" }) }), null);
  assert.equal(hostVersion({ host: "codex", run: fakeRun({ status: null, error: Object.assign(new Error("spawn codex ENOENT"), { code: "ENOENT" }) }) }), null);
  assert.equal(hostVersion({ host: "codex", run: () => { throw new Error("boom"); } }), null);
});

test("readClaudePlugins: one record per registration, with commit when present; missing and broken files are told apart", () => {
  const temp = makeTempHome();
  assert.deepEqual(readClaudePlugins({ profile: temp.claudeProfile }), { file: path.join(temp.claudeProfile, "plugins", "installed_plugins.json"), exists: false, records: [] });
  writeClaudeInstalled({
    profile: temp.claudeProfile,
    records: [
      { id: "demo@demo-market", installPath: "/a", version: "1.0.0", gitCommitSha: "c".repeat(40) },
      { id: "demo@demo-market", installPath: "/b", version: "1.0.0", scope: "project" },
      { id: "other@x", installPath: "/c", version: "2.0.0" },
    ],
  });
  const { records, exists } = readClaudePlugins({ profile: temp.claudeProfile });
  assert.equal(exists, true);
  assert.deepEqual(records.map((record) => [record.id, record.name, record.marketplace, record.scope, record.installPath, record.gitCommitSha]), [
    ["demo@demo-market", "demo", "demo-market", "user", "/a", "c".repeat(40)],
    ["demo@demo-market", "demo", "demo-market", "project", "/b", null],
    ["other@x", "other", "x", "user", "/c", null],
  ]);
  fs.writeFileSync(path.join(temp.claudeProfile, "plugins", "installed_plugins.json"), "{");
  assert.equal(readClaudePlugins({ profile: temp.claudeProfile }).error, "the file is not valid JSON");
});

test("readClaudeMarketplaces returns each source and install location", () => {
  const temp = makeTempHome();
  assert.deepEqual(readClaudeMarketplaces({ profile: temp.claudeProfile }), {});
  writeClaudeMarketplaces({ profile: temp.claudeProfile, marketplaces: { local: { source: { source: "directory", path: "/m" }, installLocation: "/m" }, remote: { source: { source: "github", repo: "Owner/r" }, installLocation: "/r" } } });
  assert.deepEqual(readClaudeMarketplaces({ profile: temp.claudeProfile }), {
    local: { source: { source: "directory", path: "/m" }, installLocation: "/m" },
    remote: { source: { source: "github", repo: "Owner/r" }, installLocation: "/r" },
  });
});

test("readClaudeSettings: user < project < local < repository-root local < managed, drop-ins in name order; a broken managed file is unreadable, a broken user file is skipped", () => {
  const temp = makeTempHome();
  const repo = path.join(temp.home, "repo");
  const project = path.join(repo, "sub");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  const managed = path.join(temp.home, "managed");
  writeClaudeSettings({ profile: temp.claudeProfile, settings: { n: "user" } });
  writeClaudeSettings({ profile: temp.claudeProfile, file: path.join(project, ".claude", "settings.json"), settings: { n: "project" } });
  writeClaudeSettings({ profile: temp.claudeProfile, file: path.join(project, ".claude", "settings.local.json"), settings: { n: "local" } });
  writeClaudeSettings({ profile: temp.claudeProfile, file: path.join(repo, ".claude", "settings.local.json"), settings: { n: "root-local" } });
  writeClaudeSettings({ profile: temp.claudeProfile, file: path.join(managed, "managed-settings.json"), settings: { n: "managed" } });
  writeClaudeSettings({ profile: temp.claudeProfile, file: path.join(managed, "managed-settings.d", "20-b.json"), settings: { n: "drop-b" } });
  writeClaudeSettings({ profile: temp.claudeProfile, file: path.join(managed, "managed-settings.d", "10-a.json"), settings: { n: "drop-a" } });
  fs.writeFileSync(path.join(managed, "managed-settings.d", ".hidden.json"), "{}");
  const { entries, unreadable } = readClaudeSettings({ profile: temp.claudeProfile, project, home: temp.home, managedDirectory: managed });
  assert.deepEqual(entries.map((entry) => [entry.level, entry.value.n]), [
    ["user", "user"], ["project", "project"], ["local", "local"], ["local", "root-local"], ["managed", "managed"], ["managed", "drop-a"], ["managed", "drop-b"],
  ]);
  assert.deepEqual(unreadable, []);
  fs.writeFileSync(path.join(temp.claudeProfile, "settings.json"), "{ broken");
  fs.writeFileSync(path.join(managed, "managed-settings.json"), "[1]");
  const broken = readClaudeSettings({ profile: temp.claudeProfile, project, home: temp.home, managedDirectory: managed });
  assert.equal(broken.entries[0].level, "project");
  assert.deepEqual(broken.unreadable.map((entry) => entry.file), [path.join(managed, "managed-settings.json")]);
});

test("readClaudeSettings: in a worktree the local file at the main checkout's root is read; a repository at the home folder is not", () => {
  const temp = makeTempHome();
  const main = path.join(temp.home, "main");
  const worktree = path.join(temp.home, "wt");
  fs.mkdirSync(path.join(main, ".git", "worktrees", "wt"), { recursive: true });
  fs.mkdirSync(worktree, { recursive: true });
  fs.writeFileSync(path.join(worktree, ".git"), `gitdir: ${path.join(main, ".git", "worktrees", "wt")}\n`);
  writeClaudeSettings({ profile: temp.claudeProfile, file: path.join(main, ".claude", "settings.local.json"), settings: { n: "main-local" } });
  const managed = path.join(temp.home, "no-managed");
  const inWorktree = readClaudeSettings({ profile: temp.claudeProfile, project: worktree, home: temp.home, managedDirectory: managed });
  assert.deepEqual(inWorktree.entries.map((entry) => entry.value.n), ["main-local"]);
  fs.mkdirSync(path.join(temp.home, ".git"), { recursive: true });
  const project = path.join(temp.home, "plain");
  fs.mkdirSync(project, { recursive: true });
  writeClaudeSettings({ profile: temp.claudeProfile, file: path.join(temp.home, ".claude", "settings.local.json"), settings: { n: "home-local" } });
  assert.deepEqual(readClaudeSettings({ profile: temp.claudeProfile, project, home: temp.home, managedDirectory: managed }).entries.map((entry) => entry.value.n), []);
});

test("claudeEnabled: the last file to state the plugin wins; not stated is off", () => {
  const chain = [
    { file: "/u", level: "user", value: { enabledPlugins: { "demo@m": true } } },
    { file: "/p", level: "project", value: { enabledPlugins: { "demo@m": false, "x@m": true } } },
    { file: "/l", level: "local", value: {} },
  ];
  assert.deepEqual(claudeEnabled({ id: "demo@m", chain }), { enabled: false, file: "/p", stated: true });
  assert.deepEqual(claudeEnabled({ id: "x@m", chain }), { enabled: true, file: "/p", stated: true });
  assert.deepEqual(claudeEnabled({ id: "nobody@m", chain }), { enabled: false, file: null, stated: false });
});

test("claudeHooksBlocked: disableAllHooks follows precedence; allowManagedHooksOnly counts only from managed files, and a plugin the policy switches on is exempt", () => {
  assert.equal(claudeHooksBlocked({ chain: [], enabledIds: ["demo@m"] }), null);
  assert.equal(claudeHooksBlocked({ chain: [{ file: "/u", level: "user", value: { disableAllHooks: true } }, { file: "/p", level: "project", value: { disableAllHooks: false } }] }), null);
  assert.deepEqual(claudeHooksBlocked({ chain: [{ file: "/u", level: "user", value: { disableAllHooks: true } }] }), { code: "hooks-disabled", file: "/u", level: "user" });
  assert.deepEqual(claudeHooksBlocked({ chain: [{ file: "/p", level: "project", value: { disableAllHooks: false } }, { file: "/m", level: "managed", value: { disableAllHooks: true } }] }), { code: "hooks-disabled", file: "/m", level: "managed" });
  assert.equal(claudeHooksBlocked({ chain: [{ file: "/u", level: "user", value: { allowManagedHooksOnly: true } }], enabledIds: ["demo@m"] }), null);
  const policy = { file: "/m", level: "managed", value: { allowManagedHooksOnly: true } };
  assert.deepEqual(claudeHooksBlocked({ chain: [policy], enabledIds: ["demo@m"] }), { code: "hooks-blocked-by-policy", file: "/m", level: "managed" });
  assert.equal(claudeHooksBlocked({ chain: [policy, { file: "/m2", level: "managed", value: { enabledPlugins: { "demo@m": true } } }], enabledIds: ["demo@m"] }), null);
});

test("claudeLoadedRoots: a directory marketplace's plugin runs from the marketplace folder, its installPath is a cache copy; otherwise installPath is loaded", () => {
  const temp = makeTempHome();
  const market = path.join(temp.home, "market");
  fs.mkdirSync(path.join(market, ".claude-plugin"), { recursive: true });
  fs.writeFileSync(path.join(market, ".claude-plugin", "marketplace.json"), JSON.stringify({ name: "local", plugins: [{ name: "demo", source: "./plugins/demo" }] }));
  const cache = path.join(temp.claudeProfile, "plugins", "cache", "local", "demo", "1.0.0");
  const records = [{ id: "demo@local", installPath: cache }, { id: "web@remote", installPath: "/r/web/2.0.0" }, { id: "lost@local", installPath: "/l/lost" }];
  const marketplaces = { local: { source: { source: "directory", path: market } }, remote: { source: { source: "github", repo: "Owner/web" } } };
  assert.deepEqual(claudeLoadedRoots({ id: "demo@local", records, marketplaces }), [{ path: path.join(market, "plugins", "demo"), role: "loaded" }, { path: cache, role: "cache copy" }]);
  assert.deepEqual(claudeLoadedRoots({ id: "web@remote", records, marketplaces }), [{ path: "/r/web/2.0.0", role: "loaded" }]);
  assert.deepEqual(claudeLoadedRoots({ id: "lost@local", records, marketplaces }), [{ path: "/l/lost", role: "loaded" }], "a plugin the listing does not name runs from installPath");
  writeClaudeInstalled({ profile: temp.claudeProfile, records: [{ id: "demo@local", installPath: cache, version: "1.0.0" }] });
  writeClaudeMarketplaces({ profile: temp.claudeProfile, marketplaces: { local: { source: { source: "directory", path: market }, installLocation: market } } });
  assert.equal(claudeLoadedRoots({ profile: temp.claudeProfile, id: "demo@local" })[0].path, path.join(market, "plugins", "demo"), "reads the host files when not given");
});

test("claudeManagedSettingsDirectory follows the documented folder per system", () => {
  assert.equal(claudeManagedSettingsDirectory("darwin"), "/Library/Application Support/ClaudeCode");
  assert.equal(claudeManagedSettingsDirectory("linux"), "/etc/claude-code");
  assert.equal(claudeManagedSettingsDirectory("win32"), "C:\\Program Files\\ClaudeCode");
});

test("readCodexConfig reads plugin tables (enabled defaults to true) and marketplaces, and ignores everything else", () => {
  const temp = makeTempHome();
  assert.deepEqual(readCodexConfig({ codexHome: temp.codexHome }), { file: path.join(temp.codexHome, "config.toml"), exists: false, plugins: [], marketplaces: [] });
  writeCodexConfig({
    codexHome: temp.codexHome,
    marketplaces: [{ name: "demo-market", source_type: "local", source: "/m/demo" }, { name: "remote", source_type: "git", source: "git@github.com:Owner/r.git" }],
    plugins: [{ id: "demo@demo-market", enabled: false }, { id: "web@remote" }],
    extra: [
      "model = \"gpt\"",
      "[plugins.'single@quoted']",
      "# a comment",
      "enabled = true # trailing comment",
      "[plugins.bare@market]",
      "[plugins.\"x@y\".options]",
      "enabled = false",
      "[profiles.fast]",
      "enabled = false",
      "[marketplaces.\"quoted-market\"]",
      "source = 'literal path'",
    ].join("\n"),
  });
  const config = readCodexConfig({ codexHome: temp.codexHome });
  assert.deepEqual(config.plugins.map((plugin) => [plugin.id, plugin.name, plugin.marketplace, plugin.enabled]), [
    ["demo@demo-market", "demo", "demo-market", false],
    ["web@remote", "web", "remote", true],
    ["single@quoted", "single", "quoted", true],
    ["bare@market", "bare", "market", true],
  ]);
  assert.deepEqual(config.marketplaces, [
    { name: "demo-market", source_type: "local", source: "/m/demo" },
    { name: "remote", source_type: "git", source: "git@github.com:Owner/r.git" },
    { name: "quoted-market", source_type: null, source: "literal path" },
  ]);
});

test("codexPluginRoot picks the newest version folder by number", () => {
  const temp = makeTempHome();
  const base = path.join(temp.codexHome, "plugins", "cache", "m", "demo");
  for (const version of ["1.2.0", "1.10.0", "1.9.3", ".hidden"]) fs.mkdirSync(path.join(base, version), { recursive: true });
  fs.writeFileSync(path.join(base, "2.0.0"), "a file, not a folder");
  assert.equal(codexPluginRoot({ codexHome: temp.codexHome, id: "demo@m" }), path.join(base, "1.10.0"));
  assert.equal(codexPluginRoot({ codexHome: temp.codexHome, id: "demo@other" }), null);
  assert.equal(codexPluginRoot({ codexHome: temp.codexHome, id: "demo" }), null);
});

test("readCodexHookInventory asks Codex's app server for hooks/list in the project, with CODEX_HOME set", async () => {
  const dir = makeTempDir("harness-kit-codex-");
  const project = makeTempDir("harness-kit-project-");
  const hooks = fakeInventory({ root: "/r" }).hooks;
  const server = fakeAppServer({ dir, hooks });
  const result = await readCodexHookInventory({ executable: server.file, profile: "/invented/codex-home", project, env: { PATH: process.env.PATH }, timeoutMs: 10_000 });
  assert.equal(result.ran, true);
  assert.deepEqual(result.hooks, hooks);
  const log = fs.readFileSync(server.log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(log[0].argv, ["--no-daemon", "app-server"]);
  assert.equal(log[0].codex_home, "/invented/codex-home");
  assert.equal(fs.realpathSync(log[0].cwd), fs.realpathSync(project));
  assert.deepEqual(log.filter((entry) => entry.method).map((entry) => entry.method), ["initialize", "initialized", "hooks/list"]);
  assert.deepEqual(log.find((entry) => entry.method === "hooks/list").params, { cwds: [project] });
});

test("readCodexHookInventory reports why it could not read: an error answer, an early exit, silence, no command", async () => {
  const project = makeTempDir("harness-kit-project-");
  const env = { PATH: process.env.PATH };
  const error = await readCodexHookInventory({ executable: fakeAppServer({ dir: makeTempDir("hk-e-"), mode: "error" }).file, project, env });
  assert.deepEqual(error, { ran: false, reason: "hooks/list is not supported" });
  const exited = await readCodexHookInventory({ executable: fakeAppServer({ dir: makeTempDir("hk-x-"), mode: "exit" }).file, project, env });
  assert.equal(exited.ran, false);
  assert.match(exited.reason, /stopped before answering \(exit 3\)/);
  const silent = await readCodexHookInventory({ executable: fakeAppServer({ dir: makeTempDir("hk-s-"), mode: "silent" }).file, project, env, timeoutMs: 300 });
  assert.deepEqual(silent, { ran: false, reason: "Codex did not answer in time" });
  const missing = await readCodexHookInventory({ executable: path.join(project, "no-such-codex"), project, env });
  assert.deepEqual(missing, { ran: false, reason: "the codex command was not found" });
});

test("standaloneSkillDirs: the three host folders, extras from moves.json deduplicated, .system never a candidate", () => {
  const temp = makeTempHome();
  const dirs = standaloneSkillDirs({ home: temp.home, claudeProfile: temp.claudeProfile, codexHome: temp.codexHome, extra: ["~/.claude/skills", "~/.agents/skills", "~/.codex/skills"] });
  assert.deepEqual(dirs, [
    { host: "claude", dir: path.join(temp.claudeProfile, "skills") },
    { host: "codex", dir: temp.agentsSkills },
    { host: "codex", dir: path.join(temp.codexHome, "skills") },
  ]);
  const custom = makeTempDir("harness-kit-claude-profile-");
  const withVariable = standaloneSkillDirs({ home: temp.home, claudeProfile: custom, codexHome: temp.codexHome, extra: ["~/.claude/skills"] });
  assert.deepEqual(withVariable.map((entry) => [entry.host, entry.dir]), [
    ["claude", path.join(custom, "skills")], ["codex", temp.agentsSkills], ["codex", path.join(temp.codexHome, "skills")], ["claude", path.join(temp.home, ".claude", "skills")],
  ]);
  fs.mkdirSync(path.join(temp.codexHome, "skills", ".system", "bundled"), { recursive: true });
  assert.deepEqual(findStandaloneSkill({ name: ".system", dirs }), []);
  assert.deepEqual(findStandaloneSkill({ name: "bundled", dirs }), []);
});

test("findStandaloneSkill finds a folder, a file and a link (dangling too) by exact name", () => {
  const temp = makeTempHome();
  const dirs = standaloneSkillDirs({ home: temp.home, claudeProfile: temp.claudeProfile, codexHome: temp.codexHome });
  fs.mkdirSync(path.join(temp.agentsSkills, "copy"), { recursive: true });
  fs.mkdirSync(path.join(temp.claudeProfile, "skills"), { recursive: true });
  fs.symlinkSync(path.join(temp.agentsSkills, "copy"), path.join(temp.claudeProfile, "skills", "copy"));
  fs.mkdirSync(path.join(temp.codexHome, "skills"), { recursive: true });
  fs.writeFileSync(path.join(temp.codexHome, "skills", "copy"), "a file");
  fs.symlinkSync(path.join(temp.home, "gone"), path.join(temp.claudeProfile, "skills", "ghost"));
  assert.deepEqual(findStandaloneSkill({ name: "copy", dirs }), [
    { host: "claude", dir: path.join(temp.claudeProfile, "skills"), path: path.join(temp.claudeProfile, "skills", "copy"), kind: "symlink", target: path.join(temp.agentsSkills, "copy"), dangling: false },
    { host: "codex", dir: temp.agentsSkills, path: path.join(temp.agentsSkills, "copy"), kind: "dir", target: null, dangling: false },
    { host: "codex", dir: path.join(temp.codexHome, "skills"), path: path.join(temp.codexHome, "skills", "copy"), kind: "file", target: null, dangling: false },
  ]);
  assert.deepEqual(findStandaloneSkill({ name: "ghost", dirs }).map((hit) => [hit.kind, hit.dangling, hit.target]), [["symlink", true, path.join(temp.home, "gone")]]);
  assert.deepEqual(findStandaloneSkill({ name: "Copy-not-here", dirs }), []);
  assert.deepEqual(findStandaloneSkill({ name: "../copy", dirs }), []);
  assert.deepEqual(findStandaloneSkill({ name: "copy", dirs: [path.join(temp.home, ".agents", "skills")] })[0].host, "codex", "a plain folder gets its host from its path");
});

test("hostEnv: profile variable set, nested-session and Super-outer variables removed, routing model off, HOME only for a throwaway home", () => {
  const temp = makeTempHome();
  const env = {
    PATH: "/bin", HOME: "/somewhere", CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_SSE_PORT: "1234", CODEX_THREAD_ID: "t", CLAUDE_SESSION_ID: "s",
    SUPER_OUTER_ACTIVATION_ID: "a", SUPER_OUTER_STATE_DIR: "/s", SUPER_OUTER_JEV: "on", KEEP: "yes",
  };
  const claude = hostEnv({ host: "claude", home: temp.home, profile: temp.claudeProfile, env, extra: { ANTHROPIC_API_KEY: "sk-ant-invalid" } });
  assert.deepEqual(claude, { PATH: "/bin", HOME: temp.home, KEEP: "yes", SUPER_OUTER_JEV: "off", CLAUDE_CONFIG_DIR: temp.claudeProfile, ANTHROPIC_API_KEY: "sk-ant-invalid" });
  const codex = hostEnv({ host: "codex", home: os.homedir(), profile: "/p/codex", env });
  assert.equal(codex.CODEX_HOME, "/p/codex");
  assert.equal(codex.HOME, "/somewhere", "the real home is never written into HOME");
  assert.equal(env.CLAUDECODE, "1", "the caller's environment is not changed");
});

test("runHostCli runs an argument array with stdin closed and names a missing command", () => {
  const calls = [];
  const result = runHostCli({ host: "codex", executable: "/x/codex", args: ["plugin", "list", "--json"], env: { A: "1" }, cwd: "/tmp", run: fakeRun({ stdout: "{}", stderr: "" }, calls) });
  assert.deepEqual(result, { status: 0, stdout: "{}", stderr: "", error: null, errorCode: null, notFound: false });
  assert.deepEqual(calls[0].args, ["plugin", "list", "--json"]);
  assert.equal(calls[0].options.input, "");
  assert.equal(calls[0].options.timeout, 120_000);
  assert.deepEqual(calls[0].options.env, { A: "1" });
  const missing = runHostCli({ host: "claude", args: [], run: fakeRun({ status: null, error: Object.assign(new Error("spawn claude ENOENT"), { code: "ENOENT" }) }) });
  assert.equal(missing.error, "the claude command was not found");
  assert.equal(missing.errorCode, "ENOENT");
  assert.equal(missing.notFound, true);
});

// Real commands in a temporary folder: a hang stopped at the timeout, a script whose interpreter is gone, a file that cannot be executed, and no file at all.
const brokenCommands = () => {
  const dir = makeTempDir("harness-kit-broken-");
  const write = (name, text, mode) => { const file = path.join(dir, name); fs.writeFileSync(file, text, { mode }); return file; };
  return {
    hang: write("hang", `#!${process.execPath}\nsetTimeout(() => {}, 60_000);\n`, 0o755),
    noInterpreter: write("no-interpreter", "#!/nonexistent/harness-kit-interpreter\necho hi\n", 0o755),
    notExecutable: write("not-executable", "#!/bin/sh\necho hi\n", 0o644),
    missing: path.join(dir, "missing"),
  };
};

test("runHostCli: only a command with no file is notFound; a hang stopped at the timeout, a missing interpreter and a file that cannot run are failures", () => {
  const commands = brokenCommands();
  const started = Date.now();
  const hang = runHostCli({ host: "claude", executable: commands.hang, timeoutMs: 300 });
  assert.ok(Date.now() - started < 20_000, "the hang is stopped at the timeout");
  assert.equal(hang.errorCode, "ETIMEDOUT");
  assert.equal(hang.notFound, false);
  assert.equal(hang.status, null);
  assert.equal(hang.error, "the claude command did not finish within 0.3 s and was stopped");
  const noInterpreter = runHostCli({ host: "claude", executable: commands.noInterpreter, timeoutMs: 5_000 });
  assert.equal(noInterpreter.errorCode, "ENOENT");
  assert.equal(noInterpreter.notFound, false, "the file is there; its interpreter is not");
  assert.match(noInterpreter.error, /exists but could not be started/);
  const notExecutable = runHostCli({ host: "codex", executable: commands.notExecutable, timeoutMs: 5_000 });
  assert.equal(notExecutable.errorCode, "EACCES");
  assert.equal(notExecutable.notFound, false);
  assert.ok(notExecutable.error);
  const missing = runHostCli({ host: "codex", executable: commands.missing, timeoutMs: 5_000 });
  assert.equal(missing.errorCode, "ENOENT");
  assert.equal(missing.notFound, true);
  assert.equal(missing.error, "the codex command was not found");
});

test("listHostPlugins passes its timeout on and reports why the command could not run", () => {
  const commands = brokenCommands();
  const calls = [];
  listHostPlugins({ host: "codex", executable: "/x/codex", run: fakeRun({ stdout: "{}" }, calls) });
  assert.equal(calls[0].options.timeout, 60_000);
  listHostPlugins({ host: "codex", executable: "/x/codex", timeoutMs: 1_234, run: fakeRun({ stdout: "{}" }, calls) });
  assert.equal(calls[1].options.timeout, 1_234);
  const hang = listHostPlugins({ host: "codex", executable: commands.hang, timeoutMs: 300 });
  assert.deepEqual({ ran: hang.ran, errorCode: hang.errorCode, notFound: hang.notFound }, { ran: false, errorCode: "ETIMEDOUT", notFound: false });
  const missing = listHostPlugins({ host: "codex", executable: commands.missing });
  assert.deepEqual({ ran: missing.ran, errorCode: missing.errorCode, notFound: missing.notFound }, { ran: false, errorCode: "ENOENT", notFound: true });
});

test("listHostPlugins lists one Codex marketplace when it is named, every marketplace otherwise, and never passes an odd name", () => {
  const calls = [];
  listHostPlugins({ host: "codex", executable: "/x/codex", marketplace: "super-outer-developer-update", run: fakeRun({ stdout: "{}" }, calls) });
  assert.deepEqual(calls[0].args, ["plugin", "list", "--marketplace", "super-outer-developer-update", "--json"]);
  listHostPlugins({ host: "codex", executable: "/x/codex", run: fakeRun({ stdout: "{}" }, calls) });
  assert.deepEqual(calls[1].args, ["plugin", "list", "--json"], "a caller that needs every plugin gets the full list");
  for (const odd of ["--available", "-m", "a b", "", "../x"]) {
    listHostPlugins({ host: "codex", executable: "/x/codex", marketplace: odd, run: fakeRun({ stdout: "{}" }, calls) });
    assert.deepEqual(calls.at(-1).args, ["plugin", "list", "--json"], JSON.stringify(odd));
  }
  listHostPlugins({ host: "claude", executable: "/x/claude", marketplace: "demo-market", run: fakeRun({ stdout: "[]" }, calls) });
  assert.deepEqual(calls.at(-1).args, ["plugin", "list", "--json"], "Claude Code's list has no marketplace filter");

  // A Codex older than the flag refuses it; the full listing follows, so the check still runs.
  const older = [];
  const olderCodex = (command, args, options) => {
    older.push({ command, args, options });
    return args.includes("--marketplace")
      ? { status: 2, stdout: "", stderr: "error: unexpected argument '--marketplace' found\n" }
      : { status: 0, stdout: JSON.stringify({ installed: [{ pluginId: "demo@demo-market", name: "demo", marketplaceName: "demo-market", version: "1.0.0", installed: true, enabled: true }] }), stderr: "" };
  };
  const listing = listHostPlugins({ host: "codex", executable: "/x/codex", marketplace: "demo-market", env: {}, run: olderCodex });
  assert.deepEqual(older.map((call) => call.args), [["plugin", "list", "--marketplace", "demo-market", "--json"], ["plugin", "list", "--json"]]);
  assert.equal(listing.ran, true);
  assert.equal(listing.records[0].name, "demo");
  // Any other failure is reported as it was, with no second run.
  const failing = [];
  const broken = listHostPlugins({ host: "codex", executable: "/x/codex", marketplace: "demo-market", run: fakeRun({ status: 1, stderr: "error: could not read config.toml" }, failing) });
  assert.equal(failing.length, 1);
  assert.equal(broken.ran, false);
});

test("listHostPlugins retries with the full Codex listing when the named marketplace's listing does not hold it", () => {
  const demo = { pluginId: "demo@demo-market", name: "demo", marketplaceName: "demo-market", version: "1.0.0", installed: true, enabled: true };
  // `codex plugin list --marketplace <name> --json` exits 0 when the name is wrong, with nothing from it.
  const calls = [];
  const wrongName = (command, args, options) => {
    calls.push({ command, args, options });
    return args.includes("--marketplace")
      ? { status: 0, stdout: JSON.stringify({ installed: [], available: [] }), stderr: "" }
      : { status: 0, stdout: JSON.stringify({ installed: [demo], available: [] }), stderr: "" };
  };
  const listing = listHostPlugins({ host: "codex", executable: "/x/codex", marketplace: "old-market-name", env: {}, run: wrongName });
  assert.deepEqual(calls.map((call) => call.args), [["plugin", "list", "--marketplace", "old-market-name", "--json"], ["plugin", "list", "--json"]]);
  assert.equal(listing.ran, true);
  assert.deepEqual(listing.records.map((record) => record.name), ["demo"]);

  // A named listing that holds the marketplace is used as it is, with one run.
  const fast = [];
  const right = listHostPlugins({ host: "codex", executable: "/x/codex", marketplace: "demo-market", env: {}, run: fakeRun({ stdout: JSON.stringify({ installed: [demo], available: [] }) }, fast) });
  assert.equal(fast.length, 1);
  assert.deepEqual(right.records.map((record) => record.name), ["demo"]);
});

test("listHostPlugins reads the recorded `claude plugin list --json`: the directory-marketplace plugin runs from readFromFolder", () => {
  const stdout = fixtureText("claude-plugin-list.fixture.json", { "<HOME>": "/h", "<MARKET>": "/m" });
  const calls = [];
  const listing = listHostPlugins({ host: "claude", executable: "/x/claude", env: {}, run: fakeRun({ stdout }, calls) });
  assert.deepEqual(calls[0].args, ["plugin", "list", "--json"]);
  assert.equal(listing.ran, true);
  const demo = listing.records.find((record) => record.name === "demo");
  assert.deepEqual({ ...demo, raw: undefined }, { id: "demo@demo-market", name: "demo", marketplace: "demo-market", version: "1.2.3", enabled: true, installed: true, root: "/m/plugins/demo", raw: undefined });
  assert.ok(listing.records.some((record) => record.marketplace === "builtin" && record.version === "unknown"), "builtin plugins are listed too");
});

test("listHostPlugins reads the recorded `codex plugin list --json`: the cache folder comes from CODEX_HOME, and a switched-off plugin says so", () => {
  const stdout = fixtureText("codex-plugin-list.fixture.json", { "<HOME>": "/h", "<MARKET>": "/m" });
  const listing = listHostPlugins({ host: "codex", executable: "/x/codex", env: { CODEX_HOME: "/h/.codex" }, run: fakeRun({ stdout }) });
  assert.equal(listing.ran, true);
  assert.deepEqual({ ...listing.records[0], raw: undefined }, { id: "demo@demo-market", name: "demo", marketplace: "demo-market", version: "1.2.3", enabled: true, installed: true, root: "/h/.codex/plugins/cache/demo-market/demo/1.2.3", raw: undefined });
  const disabled = listHostPlugins({ host: "codex", env: { CODEX_HOME: "/h/.codex" }, run: fakeRun({ stdout: fixtureText("codex-plugin-list-disabled.fixture.json", { "<HOME>": "/h", "<MARKET>": "/m" }) }) });
  assert.equal(disabled.records[0].enabled, false);
  assert.equal(listHostPlugins({ host: "codex", env: {}, run: fakeRun({ stdout }) }).records[0].root, null, "no CODEX_HOME, no guessed folder");
});

test("listHostPlugins: a failed run, non-JSON output or an unexpected shape is reported, never guessed", () => {
  assert.deepEqual(listHostPlugins({ host: "codex", run: fakeRun({ status: 2, stderr: "error: unknown command plugin\nmore" }) }), { ran: false, reason: "error: unknown command plugin", records: [] });
  assert.deepEqual(listHostPlugins({ host: "claude", run: fakeRun({ stdout: "Installed plugins:\n demo" }) }), { ran: false, reason: "Claude Code did not print JSON", records: [] });
  assert.equal(listHostPlugins({ host: "claude", run: fakeRun({ stdout: "{}" }) }).ran, false);
  assert.equal(listHostPlugins({ host: "codex", run: fakeRun({ stdout: "[]" }) }).ran, false);
  assert.equal(listHostPlugins({ host: "codex", run: fakeRun({ status: null, error: Object.assign(new Error("x"), { code: "ENOENT" }) }) }).reason, "the codex command was not found");
});

test("the doctor-shaped plugin roots made by host-files match what the readers expect", () => {
  const temp = makeTempHome();
  const root = path.join(temp.codexHome, "plugins", "cache", "m", "demo", "1.0.0");
  makePluginRoot({ dir: root, name: "demo", skills: ["alpha"] });
  writeCodexConfig({ codexHome: temp.codexHome, plugins: [{ id: "demo@m" }] });
  const config = readCodexConfig({ codexHome: temp.codexHome });
  assert.equal(codexPluginRoot({ codexHome: temp.codexHome, id: config.plugins[0].id }), root);
  assert.ok(fs.existsSync(path.join(root, "skills", "alpha", "SKILL.md")));
});
