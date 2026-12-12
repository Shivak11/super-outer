/**
 * Writers for the host files the kit reads (DESIGN.md §3.4.1), for tests in
 * temporary homes only. Formats as observed on the mini, 11 Dec 2026
 * (Claude Code 2.1.345, Codex 0.169.0):
 *
 *   <claude profile>/plugins/installed_plugins.json
 *     { "version": 2, "plugins": { "<name>@<market>": [ { scope, installPath, version, installedAt, lastUpdated, gitCommitSha? } ] } }
 *   <claude profile>/plugins/known_marketplaces.json
 *     { "<name>": { "source": { "source": "directory", "path" } | { "source": "github", "repo" }, "installLocation", "lastUpdated" } }
 *   <claude profile>/settings.json         { "enabledPlugins": { "<id>": true|false }, ... }
 *   <codex home>/config.toml               [marketplaces.<name>] source_type, source; [plugins."<name>@<market>"] enabled
 *
 * Every writer takes explicit paths and returns the file it wrote.
 */
import fs from "node:fs";
import path from "node:path";

const FIXED_TIME = "2026-12-11T00:00:00.000Z";

const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
  return file;
};

/**
 * Claude Code's plugin registry. `records`: [{ id: "<name>@<market>", installPath, version,
 * scope = "user", installedAt, lastUpdated, gitCommitSha, ...extra }]. Two records with one
 * id make the duplicate-registration case.
 */
export function writeClaudeInstalled({ profile, records = [], version = 2 }) {
  const plugins = {};
  for (const { id, scope = "user", installPath, version: pluginVersion, installedAt = FIXED_TIME, lastUpdated = FIXED_TIME, gitCommitSha, ...extra } of records) {
    if (!id || !id.includes("@")) throw new Error(`writeClaudeInstalled needs an id like name@market, got ${JSON.stringify(id)}`);
    const record = { scope, installPath, version: pluginVersion, installedAt, lastUpdated, ...extra };
    if (gitCommitSha !== undefined) record.gitCommitSha = gitCommitSha;
    (plugins[id] ??= []).push(record);
  }
  return writeJson(path.join(profile, "plugins", "installed_plugins.json"), { version, plugins });
}

/**
 * Claude Code's marketplace list. `marketplaces`: { "<name>": { source: { source: "directory", path }
 * | { source: "github", repo }, installLocation, lastUpdated } }.
 */
export function writeClaudeMarketplaces({ profile, marketplaces = {} }) {
  const out = {};
  for (const [name, { source, installLocation, lastUpdated = FIXED_TIME, ...extra }] of Object.entries(marketplaces)) {
    out[name] = { source, installLocation, lastUpdated, ...extra };
  }
  return writeJson(path.join(profile, "plugins", "known_marketplaces.json"), out);
}

/**
 * A Claude Code settings file: `settings` plus `enabledPlugins` when given. Defaults to the
 * user file <profile>/settings.json; pass `file` for a project, local or managed file.
 */
export function writeClaudeSettings({ profile, file, enabledPlugins, settings = {} }) {
  const target = file ?? path.join(profile, "settings.json");
  return writeJson(target, { ...settings, ...(enabledPlugins ? { enabledPlugins } : {}) });
}

const tomlString = (value) => `"${String(value).replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n")}"`;
const tomlKey = (key) => (/^[A-Za-z0-9_-]+$/.test(key) ? key : tomlString(key));
const tomlValue = (value) => (typeof value === "boolean" || typeof value === "number" ? String(value) : tomlString(value));

/**
 * Codex's config.toml. `marketplaces`: [{ name, source_type: "local"|"git", source }];
 * `plugins`: [{ id: "<name>@<market>", enabled = true }]; `extra`: raw TOML appended as is.
 */
export function writeCodexConfig({ codexHome, marketplaces = [], plugins = [], extra = "" }) {
  const lines = [];
  for (const { name, source_type = "local", source, ...rest } of marketplaces) {
    lines.push(`[marketplaces.${tomlKey(name)}]`, `source_type = ${tomlString(source_type)}`, `source = ${tomlString(source)}`);
    for (const [key, value] of Object.entries(rest)) lines.push(`${tomlKey(key)} = ${tomlValue(value)}`);
    lines.push("");
  }
  for (const { id, enabled = true, ...rest } of plugins) {
    lines.push(`[plugins.${tomlString(id)}]`, `enabled = ${enabled ? "true" : "false"}`);
    for (const [key, value] of Object.entries(rest)) lines.push(`${tomlKey(key)} = ${tomlValue(value)}`);
    lines.push("");
  }
  const text = `${lines.join("\n")}${extra ? `${extra.replace(/\n*$/, "")}\n` : ""}`;
  const file = path.join(codexHome, "config.toml");
  fs.mkdirSync(codexHome, { recursive: true });
  fs.writeFileSync(file, text.endsWith("\n") || text === "" ? text : `${text}\n`);
  return file;
}

/** Where each host reads a plugin manifest by default. super-design's Codex manifest is plugin.json at the root: pass { codex: "plugin.json" }. */
export const DEFAULT_MANIFESTS = Object.freeze({ claude: ".claude-plugin/plugin.json", codex: ".codex-plugin/plugin.json" });

/**
 * A plugin root with host manifests, skills and hooks:
 *   dir        the folder to fill (created)
 *   name, version
 *   skills     ["a", { name: "b", description, body, files: { "references/x.md": "..." } }]
 *   hooks      an object written to hooks/hooks.json, or null
 *   manifests  { claude: <relative path> | null, codex: <relative path> | null } (DEFAULT_MANIFESTS)
 *   description
 * Returns { dir, name, version, skills: [names], files: [POSIX relative paths, sorted] }.
 */
export function makePluginRoot({ dir, name, version = "1.0.0", skills = [], hooks = null, manifests = DEFAULT_MANIFESTS, description = `${name} test plugin` }) {
  if (!dir || !name) throw new Error("makePluginRoot needs dir and name");
  const files = [];
  const write = (relative, content) => {
    const file = path.join(dir, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    files.push(relative);
  };
  fs.mkdirSync(dir, { recursive: true });
  for (const relative of new Set(Object.values({ ...DEFAULT_MANIFESTS, ...manifests }).filter(Boolean))) {
    write(relative, `${JSON.stringify({ name, version, description }, null, 2)}\n`);
  }
  const names = [];
  for (const skill of skills) {
    const { name: skillName, description: skillDescription = `Test skill ${typeof skill === "string" ? skill : skill.name}.`, body = "Test body.\n", files: extra = {} } =
      typeof skill === "string" ? { name: skill } : skill;
    names.push(skillName);
    write(`skills/${skillName}/SKILL.md`, `---\nname: ${skillName}\ndescription: ${skillDescription}\n---\n\n${body.endsWith("\n") ? body : `${body}\n`}`);
    for (const [relative, content] of Object.entries(extra)) write(`skills/${skillName}/${relative}`, content);
  }
  if (hooks) write("hooks/hooks.json", `${JSON.stringify(hooks, null, 2)}\n`);
  return { dir, name, version, skills: names, files: files.sort() };
}
