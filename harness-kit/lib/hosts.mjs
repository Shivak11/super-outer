/**
 * Hosts: where Claude Code and Codex keep their profiles, which plugins they
 * have registered and switched on, where each plugin is loaded from, which
 * standalone skill folders they read, and how to start their command lines
 * safely (DESIGN.md §3.4). Claude Code and Codex only: Cursor is dropped
 * (decision 9).
 *
 * Everything here reads host files or starts a host command that the caller
 * names; nothing writes into a profile. Code moved from Super-outer's
 * src/doctor.mjs keeps its behaviour and its citations.
 *
 * File formats, observed on the mini on 11 Dec 2026 (Claude Code 2.1.345,
 * Codex 0.169.0), are in DESIGN.md §3.4.1. Command outputs B1 recorded in a
 * throwaway home on 11 Dec 2026 (plugin installed from a local directory
 * marketplace) are in tests/fixtures/doctor/*-plugin-list.fixture.json:
 *   claude plugin list --json  -> [ { id, version, scope, enabled, installPath, readFromFolder?, folderVersion?, ... } ]
 *                                 (builtin plugins appear too, with version "unknown")
 *   codex plugin list --json   -> { installed: [ { pluginId, name, marketplaceName, version, installed, enabled,
 *                                   source: { source, path }, marketplaceSource, ... } ], available: [] }
 *                                 (no install path: the cache folder is <CODEX_HOME>/plugins/cache/<market>/<name>/<version>)
 * A keyless `claude -p ... --output-format stream-json` in the same home
 * listed the plugin in init.plugins as { name, path: <marketplace folder>/plugins/<name>, source: "<id>", version }
 * and its skill in init.skills as "<plugin>:<skill>".
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

import { expandHome, findOnPath, firstLine, readJson, resolveHome } from "./util.mjs";

export const HOSTS = Object.freeze(["claude", "codex"]);
export const HOST_NAMES = Object.freeze({ claude: "Claude Code", codex: "Codex" });
/** Files a host adds to an installed copy (measured: Claude Code writes .in_use/<pid>). Never part of a payload. */
export const HOST_ADDED_FILES = Object.freeze([".in_use/**", "**/.DS_Store"]);

const PROFILES = Object.freeze({
  claude: Object.freeze({ variable: "CLAUDE_CONFIG_DIR", folder: ".claude" }),
  codex: Object.freeze({ variable: "CODEX_HOME", folder: ".codex" }),
});

const realOr = (target) => { try { return fs.realpathSync(target); } catch { return path.resolve(target); } };
const isFile = (target) => { try { return fs.statSync(target).isFile(); } catch { return false; } };
const isDirectory = (target) => { try { return fs.statSync(target).isDirectory(); } catch { return false; } };
const splitId = (id) => {
  const text = String(id ?? "");
  const at = text.indexOf("@");
  return at < 0 ? { name: text, marketplace: null } : { name: text.slice(0, at), marketplace: text.slice(at + 1) || null };
};
const realHomes = () => {
  const homes = new Set([realOr(os.homedir())]);
  try { homes.add(realOr(os.userInfo().homedir)); } catch {}
  return homes;
};

/**
 * Which profile each host would use, and whether the host is here at all.
 *
 * The rules are Super-outer's resolveProfile, unchanged: a profile given by
 * the caller wins; with no home named, the host's own variable
 * (CLAUDE_CONFIG_DIR, CODEX_HOME) chooses it, as the host does; with a home
 * named (`--home`, an installer, a throwaway check), that home's profile is
 * the one checked, and if the variable would send the host somewhere else,
 * that is recorded in `elsewhere` (doctor reports it as a fault), never
 * silently ignored. A host is present when its profile folder exists or its
 * command is found. `only` limits the hosts considered: the others are
 * reported with `wanted: false`.
 */
export function discoverHosts({ home, env = process.env, findExecutable, only, claudeProfile, codexProfile, executables = {} } = {}) {
  const homeExplicit = home !== undefined && home !== null;
  const base = resolveHome(homeExplicit ? home : undefined, env);
  const find = findExecutable ?? ((name) => findOnPath(name, env));
  const given = { claude: claudeProfile, codex: codexProfile };
  const out = {};
  for (const host of HOSTS) {
    const { variable, folder } = PROFILES[host];
    const inHome = path.join(base, folder);
    let profile;
    let profile_source;
    let elsewhere = null;
    if (given[host]) [profile, profile_source] = [path.resolve(expandHome(given[host], env)), "given"];
    else if (!env[variable]) [profile, profile_source] = [inHome, homeExplicit ? "--home" : "default"];
    else {
      const named = path.resolve(expandHome(env[variable], env));
      if (!homeExplicit) [profile, profile_source] = [named, variable];
      else {
        [profile, profile_source] = [inHome, "--home"];
        if (realOr(named) !== realOr(inHome)) elsewhere = { variable, path: named };
      }
    }
    const wanted = !only || only.includes(host);
    const command = executables[host] ?? host;
    const executable = wanted ? (find(command) ?? null) : null;
    out[host] = {
      host,
      name: HOST_NAMES[host],
      present: isDirectory(profile) || Boolean(executable),
      wanted,
      executable,
      profile,
      profile_source,
      elsewhere,
      home: base,
    };
  }
  return out;
}

/** `claude --version` -> "2.1.345"; `codex --version` -> "0.169.0". null when the command cannot be run. */
export function hostVersion({ host, executable, run = spawnSync } = {}) {
  try {
    const result = run(executable ?? host, ["--version"], { input: "", encoding: "utf8", timeout: 15_000 });
    if (result?.error || result?.status !== 0) return null;
    return String(result.stdout ?? "").match(/\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/)?.[0] ?? null;
  } catch {
    return null;
  }
}

/**
 * Claude Code's plugin registry, one record per registration (the same id
 * registered at two scopes gives two records). `error` is set when the file
 * exists but cannot be read.
 */
export function readClaudePlugins({ profile } = {}) {
  const file = path.join(profile, "plugins", "installed_plugins.json");
  const exists = isFile(file);
  const BROKEN = Symbol("broken");
  const data = exists ? readJson(file, BROKEN) : null;
  const records = [];
  for (const [id, list] of Object.entries(data !== BROKEN && data?.plugins && typeof data.plugins === "object" ? data.plugins : {})) {
    for (const record of Array.isArray(list) ? list : []) {
      if (!record || typeof record !== "object") continue;
      const { name, marketplace } = splitId(id);
      records.push({
        id,
        name,
        marketplace,
        scope: record.scope ?? null,
        version: typeof record.version === "string" ? record.version : null,
        installPath: typeof record.installPath === "string" ? record.installPath : null,
        gitCommitSha: typeof record.gitCommitSha === "string" ? record.gitCommitSha : null,
        lastUpdated: record.lastUpdated ?? null,
      });
    }
  }
  return { file, exists, records, ...(data === BROKEN ? { error: "the file is not valid JSON" } : {}) };
}

/** Claude Code's known marketplaces: { <name>: { source: { source, path?, repo?, url? }, installLocation } }. */
export function readClaudeMarketplaces({ profile } = {}) {
  const data = readJson(path.join(profile, "plugins", "known_marketplaces.json"), {});
  const out = {};
  for (const [name, value] of Object.entries(data && typeof data === "object" ? data : {})) {
    if (!value || typeof value !== "object") continue;
    out[name] = { source: value.source && typeof value.source === "object" ? value.source : {}, installLocation: value.installLocation ?? null };
  }
  return out;
}

/**
 * The folder Claude Code reads file-based managed settings from: "Deploy
 * managed settings", https://code.claude.com/docs/en/managed-settings, read on
 * 29 November 2026: `/Library/Application Support/ClaudeCode/` on macOS,
 * `/etc/claude-code/` on Linux and WSL, `C:\Program Files\ClaudeCode\` on
 * Windows, holding `managed-settings.json` and an optional `managed-settings.d/`.
 */
export function claudeManagedSettingsDirectory(platform = process.platform) {
  return platform === "darwin" ? "/Library/Application Support/ClaudeCode" : platform === "win32" ? "C:\\Program Files\\ClaudeCode" : "/etc/claude-code";
}

/** The top of the git repository `project` sits in, or of its main checkout for a worktree; null outside one. */
const repositoryRoot = (project) => {
  let current = path.resolve(project);
  for (;;) {
    const marker = path.join(current, ".git");
    if (isDirectory(marker)) return current;
    if (isFile(marker)) {
      // A worktree's .git is a file naming <main checkout>/.git/worktrees/<name>.
      let target = "";
      try { target = fs.readFileSync(marker, "utf8").match(/^gitdir:\s*(.+)$/m)?.[1]?.trim() ?? ""; } catch {}
      const resolved = target ? path.resolve(current, target) : "";
      const at = resolved.indexOf(`${path.sep}.git${path.sep}`);
      return at > 0 ? resolved.slice(0, at) : current;
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
};

/**
 * The settings files that decide whether Claude Code switches a plugin on and
 * runs hooks, lowest precedence first, so the last one to state a value wins.
 *
 * Relied on, all read on 29 November 2026 (moved from Super-outer's doctor):
 *   - https://code.claude.com/docs/en/settings#settings-precedence : managed
 *     settings, then the command line, then project local
 *     (`.claude/settings.local.json`), shared project (`.claude/settings.json`),
 *     then user (`~/.claude/settings.json`, or CLAUDE_CONFIG_DIR). In a git
 *     repository the local file is kept at the repository root (the main
 *     checkout's root for a worktree); one left in the starting folder by an
 *     earlier version is still read, and the root's value wins.
 *   - https://code.claude.com/docs/en/hooks#disable-or-remove-hooks :
 *     `disableAllHooks` is read after that precedence applies, so a `false` in
 *     the project overrides a `true` in user settings; a managed value is not
 *     overridden by anything below it.
 *   - https://code.claude.com/docs/en/hooks (hook locations): a managed
 *     `allowManagedHooksOnly` blocks user, project, local and plugin hooks,
 *     except those of a plugin force-enabled in managed `enabledPlugins`.
 *   - https://code.claude.com/docs/en/managed-settings : `managed-settings.json`
 *     is merged first, then each `*.json` in `managed-settings.d/` in
 *     alphabetical order, a later single value replacing an earlier one.
 *
 * Not readable from here, and so not claimed: settings an organization sends
 * from the claude.ai console or through MDM, and a `--settings` flag on one
 * run. `doctor --live` covers those, because it asks the host itself.
 *
 * A broken file of the person's own is skipped, as Claude Code skips it; a
 * broken managed file is a policy this check cannot read, so it is listed in
 * `unreadable`.
 */
export function readClaudeSettings({ profile, project, home, managedDirectory = claudeManagedSettingsDirectory() } = {}) {
  const candidates = [{ file: path.join(profile, "settings.json"), level: "user" }];
  if (project) {
    candidates.push(
      { file: path.join(project, ".claude", "settings.json"), level: "project" },
      { file: path.join(project, ".claude", "settings.local.json"), level: "local" },
    );
    const root = repositoryRoot(project);
    // The repository root is not used when it is the home folder; the file then stays beside settings.json.
    if (root && realOr(root) !== realOr(project) && (!home || realOr(root) !== realOr(home))) {
      candidates.push({ file: path.join(root, ".claude", "settings.local.json"), level: "local" });
    }
  }
  const unreadable = [];
  const managedFiles = [path.join(managedDirectory, "managed-settings.json")];
  const dropIns = path.join(managedDirectory, "managed-settings.d");
  if (isDirectory(dropIns)) {
    try {
      for (const entry of fs.readdirSync(dropIns).filter((name) => name.endsWith(".json") && !name.startsWith(".")).sort()) managedFiles.push(path.join(dropIns, entry));
    } catch (error) {
      unreadable.push({ file: dropIns, level: "managed", reason: firstLine(error.message) });
    }
  }
  for (const file of managedFiles) candidates.push({ file, level: "managed" });
  const entries = [];
  for (const candidate of candidates) {
    if (!isFile(candidate.file)) continue;
    try {
      const value = JSON.parse(fs.readFileSync(candidate.file, "utf8"));
      if (value && typeof value === "object" && !Array.isArray(value)) entries.push({ ...candidate, value });
      else if (candidate.level === "managed") throw new Error("it is not a JSON object");
    } catch (error) {
      if (candidate.level === "managed") unreadable.push({ file: candidate.file, level: "managed", reason: firstLine(error.message) });
    }
  }
  return { entries, unreadable };
}

/**
 * Whether Claude Code switches plugin `id` on, through the settings chain
 * (lowest precedence first; the last file to state it wins). Not stated
 * anywhere counts as off, as in Super-outer's doctor.
 */
export function claudeEnabled({ id, chain = [] } = {}) {
  let state = { enabled: false, file: null, stated: false };
  for (const entry of chain) {
    const value = entry?.value?.enabledPlugins?.[id];
    if (typeof value === "boolean") state = { enabled: value, file: entry.file, stated: true };
  }
  return state;
}

/**
 * Whether Claude Code would run any of the plugin's hooks at all: the plugin
 * can be switched on while every hook is switched off. `enabledIds` are the
 * plugin's switched-on ids; a plugin the managed policy itself switches on is
 * exempt from `allowManagedHooksOnly`.
 */
export function claudeHooksBlocked({ chain = [], enabledIds = [] } = {}) {
  const lastStated = (key) => {
    let stated = { value: false, file: null, level: null };
    for (const entry of chain) if (typeof entry?.value?.[key] === "boolean") stated = { value: entry.value[key], file: entry.file, level: entry.level };
    return stated;
  };
  const disabled = lastStated("disableAllHooks");
  if (disabled.value) return { code: "hooks-disabled", file: disabled.file, level: disabled.level };
  // Only a managed file can set allowManagedHooksOnly.
  let managedOnly = { value: false, file: null };
  for (const entry of chain) {
    if (entry?.level === "managed" && typeof entry.value?.allowManagedHooksOnly === "boolean") managedOnly = { value: entry.value.allowManagedHooksOnly, file: entry.file };
  }
  if (!managedOnly.value) return null;
  const forced = chain.filter((entry) => entry?.level === "managed").some((entry) => enabledIds.some((id) => entry.value?.enabledPlugins?.[id] === true));
  return forced ? null : { code: "hooks-blocked-by-policy", file: managedOnly.file, level: "managed" };
}

/**
 * Where Claude Code runs plugin `id` from. Measured on 2.1.332 and again on
 * 2.1.345 (B1, 11 Dec 2026: init.plugins[].path and `plugin list` readFromFolder):
 * a directory marketplace's plugin runs from <marketplace folder>/<source in
 * its marketplace.json>; otherwise from the record's installPath. Every other
 * installPath is a cache copy.
 */
export function claudeLoadedRoots({ profile, id, records, marketplaces } = {}) {
  const { name, marketplace } = splitId(id);
  const all = (records ?? readClaudePlugins({ profile }).records).filter((record) => record.id === id);
  const known = (marketplaces ?? readClaudeMarketplaces({ profile }))[marketplace ?? ""];
  const roots = [];
  if (known?.source?.source === "directory" && typeof known.source.path === "string") {
    const listing = readJson(path.join(known.source.path, ".claude-plugin", "marketplace.json"), null);
    const source = (Array.isArray(listing?.plugins) ? listing.plugins : []).find((plugin) => plugin?.name === name)?.source;
    if (typeof source === "string") roots.push({ path: path.resolve(known.source.path, source), role: "loaded" });
  }
  for (const record of all) {
    if (typeof record.installPath === "string" && !roots.some((root) => realOr(root.path) === realOr(record.installPath))) {
      roots.push({ path: record.installPath, role: roots.length === 0 ? "loaded" : "cache copy" });
    }
  }
  return roots;
}

/** One TOML value as Codex writes it: "string", 'literal', true/false or a number. */
const tomlValue = (raw) => {
  const text = raw.trim();
  if (text.startsWith('"')) {
    let out = "";
    for (let i = 1; i < text.length; i += 1) {
      const character = text[i];
      if (character === "\\") {
        const next = text[i + 1];
        out += { n: "\n", t: "\t", r: "\r", '"': '"', "\\": "\\" }[next] ?? next ?? "";
        i += 1;
      } else if (character === '"') return out;
      else out += character;
    }
    return out;
  }
  if (text.startsWith("'")) return text.slice(1, text.indexOf("'", 1) > 0 ? text.indexOf("'", 1) : undefined);
  const bare = text.replace(/\s+#.*$/, "");
  if (bare === "true" || bare === "false") return bare === "true";
  return Number.isFinite(Number(bare)) && bare !== "" ? Number(bare) : bare;
};

/** The dotted parts of a TOML table header: plugins."a@b" -> ["plugins", "a@b"]. Bare parts also accept "@", as Super-outer's reader did. null when unreadable. */
const tableName = (inside) => {
  const parts = [];
  const text = inside.trim();
  let i = 0;
  const skipSpaces = () => { while (text[i] === " " || text[i] === "\t") i += 1; };
  while (i < text.length) {
    skipSpaces();
    if (text[i] === '"') {
      let out = "";
      i += 1;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === "\\") i += 1;
        out += text[i] ?? "";
        i += 1;
      }
      if (text[i] !== '"') return null;
      i += 1;
      parts.push(out);
    } else if (text[i] === "'") {
      const end = text.indexOf("'", i + 1);
      if (end < 0) return null;
      parts.push(text.slice(i + 1, end));
      i = end + 1;
    } else {
      const bare = /^[A-Za-z0-9_@-]+/.exec(text.slice(i));
      if (!bare) return null;
      parts.push(bare[0]);
      i += bare[0].length;
    }
    skipSpaces();
    if (i < text.length) {
      if (text[i] !== ".") return null;
      i += 1;
    }
  }
  return parts;
};

/**
 * Codex's config.toml, read only as far as the kit needs: every
 * `[plugins."<name>@<market>"]` table with `enabled` (a table with no
 * `enabled` line counts as switched on, as in Super-outer's doctor) and every
 * `[marketplaces.<name>]` table with `source_type` and `source`.
 */
export function readCodexConfig({ codexHome } = {}) {
  const file = path.join(codexHome, "config.toml");
  const plugins = [];
  const marketplaces = [];
  let text = "";
  try { text = fs.readFileSync(file, "utf8"); } catch { return { file, exists: false, plugins, marketplaces }; }
  let current = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const table = line.match(/^\[([^[\]]+)\]\s*(?:#.*)?$/);
    if (table) {
      const parts = tableName(table[1]);
      current = null;
      if (parts?.length === 2 && parts[0] === "plugins") {
        const { name, marketplace } = splitId(parts[1]);
        current = { kind: "plugin", entry: { id: parts[1], name, marketplace, enabled: true } };
        plugins.push(current.entry);
      } else if (parts?.length === 2 && parts[0] === "marketplaces") {
        current = { kind: "marketplace", entry: { name: parts[1], source_type: null, source: null } };
        marketplaces.push(current.entry);
      }
      continue;
    }
    if (line.startsWith("[")) { current = null; continue; }
    const pair = line.match(/^([A-Za-z0-9_-]+)\s*=\s*(.+)$/);
    if (!current || !pair) continue;
    const value = tomlValue(pair[2]);
    if (current.kind === "plugin" && pair[1] === "enabled" && typeof value === "boolean") current.entry.enabled = value;
    if (current.kind === "marketplace" && (pair[1] === "source_type" || pair[1] === "source") && typeof value === "string") current.entry[pair[1]] = value;
  }
  return { file, exists: true, plugins, marketplaces };
}

const compareVersions = (a, b) => {
  const left = String(a).split(/[.+-]/);
  const right = String(b).split(/[.+-]/);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const x = left[i] ?? "";
    const y = right[i] ?? "";
    const nx = /^\d+$/.test(x) ? Number(x) : NaN;
    const ny = /^\d+$/.test(y) ? Number(y) : NaN;
    if (!Number.isNaN(nx) && !Number.isNaN(ny)) { if (nx !== ny) return nx - ny; continue; }
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
};

/** The newest version folder under <codexHome>/plugins/cache/<market>/<name>/ (numeric sort: 1.10.0 after 1.9.0), or null. */
export function codexPluginRoot({ codexHome, id } = {}) {
  const { name, marketplace } = splitId(id);
  if (!name || !marketplace) return null;
  const base = path.join(codexHome, "plugins", "cache", marketplace, name);
  let versions;
  try { versions = fs.readdirSync(base).filter((entry) => !entry.startsWith(".") && isDirectory(path.join(base, entry))); } catch { return null; }
  versions.sort(compareVersions);
  return versions.length ? path.join(base, versions.at(-1)) : null;
}

/**
 * Asks an installed Codex, through its app server, which hooks it would run
 * in `project` and whether it trusts each one. It reads; it never changes
 * trust and never calls a model. Moved from Super-outer's doctor.
 */
export function readCodexHookInventory({ executable = "codex", profile, project, env = process.env, timeoutMs = 30_000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(executable, ["--no-daemon", "app-server"], {
        stdio: ["pipe", "pipe", "ignore"],
        cwd: project,
        env: { ...env, ...(profile ? { CODEX_HOME: profile } : {}) },
      });
    } catch (error) { resolve({ ran: false, reason: error.message }); return; }
    let buffer = "";
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill(); } catch {}
      resolve(result);
    };
    const timer = setTimeout(() => done({ ran: false, reason: "Codex did not answer in time" }), timeoutMs);
    child.on("error", (error) => done({ ran: false, reason: error.code === "ENOENT" ? "the codex command was not found" : error.message }));
    child.on("close", (code) => done({ ran: false, reason: `Codex stopped before answering (exit ${code ?? "unknown"})` }));
    child.stdin.on("error", (error) => done({ ran: false, reason: error.message }));
    const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        if (message.error && [1, 2].includes(message.id)) { done({ ran: false, reason: firstLine(message.error.message) }); return; }
        if (message.id === 1) {
          send({ method: "initialized" });
          send({ id: 2, method: "hooks/list", params: { cwds: [project] } });
        } else if (message.id === 2) {
          const data = message.result?.data;
          if (!Array.isArray(data)) { done({ ran: false, reason: "Codex returned no hook inventory" }); return; }
          done({
            ran: true,
            hooks: data.flatMap((entry) => (Array.isArray(entry?.hooks) ? entry.hooks : [])),
            warnings: data.flatMap((entry) => (Array.isArray(entry?.warnings) ? entry.warnings : [])),
            errors: data.flatMap((entry) => (Array.isArray(entry?.errors) ? entry.errors : [])),
          });
          return;
        }
      }
    });
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "harness-kit-doctor", version: "1" }, capabilities: { experimentalApi: true } } });
  });
}

const hostOfFolder = (dir) => {
  const parts = path.normalize(dir).split(path.sep);
  if (parts.includes(".claude")) return "claude";
  if (parts.includes(".codex") || parts.includes(".agents")) return "codex";
  return "both";
};

/**
 * The standalone skill folders the hosts read: <claudeProfile>/skills
 * (Claude Code), <home>/.agents/skills and <codexHome>/skills (Codex; its
 * bundled `.system` folder is never a standalone copy), plus `extra` folders
 * (moves.json uninstall_scope.host_skill_folders, expanded). Duplicates are
 * removed by real path; the first entry for a folder keeps its host.
 */
export function standaloneSkillDirs({ home, claudeProfile, codexHome, extra = [] } = {}) {
  const base = path.resolve(home);
  const listed = [
    { host: "claude", dir: path.join(claudeProfile ?? path.join(base, ".claude"), "skills") },
    { host: "codex", dir: path.join(base, ".agents", "skills") },
    { host: "codex", dir: path.join(codexHome ?? path.join(base, ".codex"), "skills") },
    ...extra.map((entry) => {
      const dir = path.resolve(expandHome(typeof entry === "string" ? entry : entry.dir, { HOME: base }));
      return { host: typeof entry === "string" ? hostOfFolder(dir) : entry.host ?? hostOfFolder(dir), dir };
    }),
  ];
  const seen = new Set();
  const out = [];
  for (const entry of listed) {
    const key = realOr(entry.dir);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

/**
 * Every standalone copy of skill `name` in `dirs`: a folder, a file or a link
 * (a dangling link counts) named exactly `name`. Links are reported with
 * their target and never followed into.
 */
export function findStandaloneSkill({ name, dirs = [] } = {}) {
  const found = [];
  if (typeof name !== "string" || name === "" || name.includes("/") || name.startsWith(".")) return found;
  for (const entry of dirs) {
    const dir = typeof entry === "string" ? entry : entry.dir;
    const host = typeof entry === "string" ? hostOfFolder(dir) : entry.host ?? hostOfFolder(dir);
    const candidate = path.join(dir, name);
    let stat;
    try { stat = fs.lstatSync(candidate); } catch { continue; }
    if (stat.isSymbolicLink()) {
      let target = null;
      try { target = fs.readlinkSync(candidate); } catch {}
      found.push({ host, dir, path: candidate, kind: "symlink", target, dangling: !fs.existsSync(candidate) });
    } else {
      found.push({ host, dir, path: candidate, kind: stat.isDirectory() ? "dir" : "file", target: null, dangling: false });
    }
  }
  return found;
}

const SESSION_VARIABLES = ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SSE_PORT", "CODEX_THREAD_ID", "CLAUDE_SESSION_ID"];

/**
 * The environment for a host child: the profile variable set to `profile`,
 * HOME set to `home` unless that is the real home, the variables of the
 * session this runs inside removed (so the child is a fresh session, not a
 * nested one), every SUPER_OUTER_* session variable removed and
 * SUPER_OUTER_JEV=off (nothing sends a prompt to the routing model), then
 * `extra` on top.
 */
export function hostEnv({ host, home, profile, env = process.env, extra = {} } = {}) {
  const next = { ...env };
  for (const key of SESSION_VARIABLES) delete next[key];
  for (const key of Object.keys(next)) if (key.startsWith("SUPER_OUTER_")) delete next[key];
  next.SUPER_OUTER_JEV = "off";
  if (profile) next[PROFILES[host]?.variable ?? "CLAUDE_CONFIG_DIR"] = profile;
  if (home && !realHomes().has(realOr(home))) next.HOME = home;
  return { ...next, ...extra };
}

const seconds = (ms) => `${Number((Number(ms) / 1000).toFixed(1))} s`;

/**
 * Runs a host command with an argument array (no shell) and stdin closed:
 * the MacBook's Codex hangs over SSH otherwise.
 *
 * `error` is a plain reason when the command could not be run to the end;
 * `errorCode` is the spawn error code (ENOENT, EACCES, ETIMEDOUT, ...) or
 * null. `notFound` is true only when there is no command at all: ENOENT
 * with no file at `executable`. ENOENT for a file that exists (a script
 * whose interpreter is gone), a command that cannot be executed, and a run
 * stopped at `timeoutMs` are not "not found": the command is there and
 * broken, and callers treat that as a failure.
 */
export function runHostCli({ host, executable, args = [], env = process.env, cwd, timeoutMs = 120_000, run = spawnSync } = {}) {
  const result = run(executable ?? host, args, { cwd, env, input: "", encoding: "utf8", timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
  const errorCode = result?.error ? (result.error.code ?? "unknown") : null;
  const notFound = errorCode === "ENOENT" && !(executable && fs.existsSync(executable));
  let error = null;
  if (errorCode === "ENOENT") {
    error = notFound ? `the ${host} command was not found` : `the ${host} command at ${executable} exists but could not be started (${result.error.message}); its interpreter may be missing`;
  } else if (errorCode === "ETIMEDOUT") {
    error = `the ${host} command did not finish within ${seconds(timeoutMs)} and was stopped`;
  } else if (errorCode) {
    error = result.error.message || `the ${host} command could not be run (${errorCode})`;
  }
  return {
    status: result?.status ?? null,
    stdout: String(result?.stdout ?? ""),
    stderr: String(result?.stderr ?? ""),
    error,
    errorCode,
    notFound,
  };
}

/**
 * `claude plugin list --json` / `codex plugin list --json`, as records:
 * { id, name, marketplace, version, enabled, installed, root, raw }. `root`
 * is where the host loads the plugin from: Claude Code's readFromFolder (a
 * directory marketplace) or installPath; for Codex the cache folder
 * <CODEX_HOME>/plugins/cache/<market>/<name>/<version>, from `env.CODEX_HOME`.
 * When the command could not be run, the result also carries runHostCli's
 * `errorCode` and `notFound`.
 *
 * `marketplace` (Codex only) lists one marketplace's plugins with
 * `codex plugin list --marketplace <name>` (codex-cli 0.177.3, `-m`). Without
 * it Codex lists every marketplace and may first refresh its remote plugin
 * stores: on 19 Dec 2026 that took about two minutes, the 60-second limit
 * stopped it, and the install it was checking was rolled back. With the
 * marketplace named it took 0.1 s. A caller that checks one plugin passes its
 * marketplace; a caller that needs every plugin leaves it out. A name that is
 * not a plain marketplace name is not passed.
 */
export const MARKETPLACE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const UNKNOWN_FLAG = /unexpected argument|unrecognized (?:option|argument)|unknown (?:option|argument|flag)|wasn't expected/i;

/** True when a Codex listing prints valid JSON whose installed plugins include one from `marketplace`; an unreadable listing counts as true, so its own error is reported. */
function listsMarketplace(stdout, marketplace) {
  let data;
  try { data = JSON.parse(stdout); } catch { return true; }
  if (!Array.isArray(data?.installed)) return true;
  return data.installed.some((entry) => entry && typeof entry.pluginId === "string" && (entry.marketplaceName ?? splitId(entry.pluginId).marketplace) === marketplace);
}

export function listHostPlugins({ host, executable, env = process.env, run = spawnSync, timeoutMs = 60_000, marketplace = null } = {}) {
  const only = host === "codex" && typeof marketplace === "string" && MARKETPLACE_NAME.test(marketplace) ? ["--marketplace", marketplace] : [];
  let result = runHostCli({ host, executable, args: ["plugin", "list", ...only, "--json"], env, run, timeoutMs });
  // A Codex older than the flag refuses it as an unknown argument; it then gets the full listing, as before.
  if (only.length && !result.error && result.status !== 0 && UNKNOWN_FLAG.test(`${result.stderr ?? ""}\n${result.stdout ?? ""}`)) {
    result = runHostCli({ host, executable, args: ["plugin", "list", "--json"], env, run, timeoutMs });
  } else if (only.length && !result.error && result.status === 0 && !listsMarketplace(result.stdout, marketplace)) {
    // Codex exits 0 for a marketplace name it does not know and lists nothing from it, so a
    // named listing with no plugin from that marketplace is followed by the full listing.
    result = runHostCli({ host, executable, args: ["plugin", "list", "--json"], env, run, timeoutMs });
  }
  if (result.error) return { ran: false, reason: result.error, records: [], errorCode: result.errorCode, notFound: result.notFound };
  if (result.status !== 0) return { ran: false, reason: firstLine(result.stderr || result.stdout) || `exit ${result.status}`, records: [] };
  let data;
  try { data = JSON.parse(result.stdout); } catch { return { ran: false, reason: `${HOST_NAMES[host] ?? host} did not print JSON`, records: [] }; }
  if (host === "claude") {
    if (!Array.isArray(data)) return { ran: false, reason: "Claude Code printed an unexpected plugin list", records: [] };
    return {
      ran: true,
      records: data.filter((entry) => entry && typeof entry.id === "string").map((entry) => {
        const { name, marketplace } = splitId(entry.id);
        return {
          id: entry.id, name, marketplace,
          version: typeof entry.version === "string" ? entry.version : null,
          enabled: entry.enabled === true,
          installed: true,
          root: typeof entry.readFromFolder === "string" ? entry.readFromFolder : typeof entry.installPath === "string" ? entry.installPath : null,
          raw: entry,
        };
      }),
    };
  }
  const installed = Array.isArray(data?.installed) ? data.installed : null;
  if (!installed) return { ran: false, reason: "Codex printed an unexpected plugin list", records: [] };
  const codexHome = env.CODEX_HOME ? path.resolve(env.CODEX_HOME) : null;
  return {
    ran: true,
    records: installed.filter((entry) => entry && typeof entry.pluginId === "string").map((entry) => {
      const { name, marketplace } = splitId(entry.pluginId);
      const pluginName = entry.name ?? name;
      const market = entry.marketplaceName ?? marketplace;
      return {
        id: entry.pluginId, name: pluginName, marketplace: market,
        version: typeof entry.version === "string" ? entry.version : null,
        enabled: entry.enabled === true,
        installed: entry.installed !== false,
        root: codexHome && market && pluginName && entry.version ? path.join(codexHome, "plugins", "cache", market, pluginName, entry.version) : null,
        raw: entry,
      };
    }),
  };
}
