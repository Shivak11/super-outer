/**
 * A throwaway home that looks the way Claude Code 2.1.332, Codex 0.169.0 and
 * the Cursor installer leave one, built without starting any host.
 *
 * The file shapes were read from real installs into throwaway homes on
 * 29 November 2026: Claude Code keeps `plugins/installed_plugins.json`,
 * `plugins/known_marketplaces.json` and `enabledPlugins` in `settings.json`,
 * and runs a directory marketplace's plugin from the marketplace folder; Codex
 * keeps `[plugins."<id>"]` in `config.toml` and the plugin under
 * `plugins/cache/<marketplace>/<name>/<version>`. The hook copied in is the
 * repository's real hook, so a replay from the installed path is a real run.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
export const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
export const MARKETPLACE = "super-outer-developer-update";
export const PLUGIN_ID = `super-outer@${MARKETPLACE}`;

const realTemp = (name) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `so-${name}-`)));

/** The files the hook needs to answer a prompt, copied once and reused. */
let miniPayload = null;
const payload = () => {
  if (miniPayload) return miniPayload;
  const base = realTemp("mini-payload");
  process.on("exit", () => fs.rmSync(base, { recursive: true, force: true }));
  for (const relative of ["hooks", "src", "bin", "scripts", ".claude-plugin", ".codex-plugin", path.join("skills", "super-outer"), path.join("adapters", "cursor")]) {
    fs.cpSync(path.join(ROOT, relative), path.join(base, relative), { recursive: true });
  }
  fs.copyFileSync(path.join(ROOT, "package.json"), path.join(base, "package.json"));
  miniPayload = base;
  return base;
};

const writeJson = (filename, value) => {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  fs.writeFileSync(filename, `${JSON.stringify(value, null, 2)}\n`);
};

export const claudePaths = (home) => ({
  profile: path.join(home, ".claude"),
  settings: path.join(home, ".claude", "settings.json"),
  cache: path.join(home, ".claude", "plugins", "cache", MARKETPLACE, "super-outer", VERSION),
  loaded: path.join(home, ".super-outer", "developer-marketplace", VERSION, "plugins", "super-outer"),
});
export const codexPaths = (home) => ({
  profile: path.join(home, ".codex"),
  config: path.join(home, ".codex", "config.toml"),
  root: path.join(home, ".codex", "plugins", "cache", MARKETPLACE, "super-outer", VERSION),
});

const installClaude = (home) => {
  const paths = claudePaths(home);
  fs.cpSync(payload(), paths.cache, { recursive: true });
  fs.cpSync(payload(), paths.loaded, { recursive: true });
  const marketplace = path.join(home, ".super-outer", "developer-marketplace", VERSION);
  writeJson(path.join(marketplace, ".claude-plugin", "marketplace.json"), {
    name: MARKETPLACE,
    plugins: [{ name: "super-outer", version: VERSION, source: "./plugins/super-outer" }],
  });
  writeJson(paths.settings, { enabledPlugins: { [PLUGIN_ID]: true } });
  writeJson(path.join(paths.profile, "plugins", "installed_plugins.json"), {
    version: 2,
    plugins: { [PLUGIN_ID]: [{ scope: "user", installPath: paths.cache, version: VERSION }] },
  });
  writeJson(path.join(paths.profile, "plugins", "known_marketplaces.json"), {
    [MARKETPLACE]: { source: { source: "directory", path: marketplace }, installLocation: marketplace },
  });
};

const installCodex = (home) => {
  const paths = codexPaths(home);
  fs.cpSync(payload(), paths.root, { recursive: true });
  fs.mkdirSync(paths.profile, { recursive: true });
  fs.writeFileSync(paths.config, [
    `[marketplaces.${MARKETPLACE}]`,
    'source_type = "local"',
    `source = "${path.join(home, ".super-outer", "developer-marketplace", VERSION)}"`,
    "",
    `[plugins."${PLUGIN_ID}"]`,
    "enabled = true",
    "",
  ].join("\n"));
};

const installCursor = (home) => {
  const runtime = path.join(home, ".super-outer", "cursor-runtime");
  fs.cpSync(payload(), runtime, { recursive: true });
  writeJson(path.join(runtime, "install-receipt.json"), { schema_version: "1.0.0", host: "cursor", version: VERSION });
  const cursor = path.join(home, ".cursor");
  fs.mkdirSync(path.join(cursor, "hooks"), { recursive: true });
  fs.copyFileSync(path.join(ROOT, "adapters", "cursor", "bridge.mjs"), path.join(cursor, "hooks", "super-outer-bridge.mjs"));
  fs.copyFileSync(path.join(ROOT, "adapters", "cursor", "hooks.json"), path.join(cursor, "hooks.json"));
};

/** `hosts` chooses which hosts the home has Super-outer installed in. */
export const fakeHostHome = ({ hosts = ["claude", "codex"] } = {}) => {
  const home = realTemp("doctor-home");
  const project = path.join(home, "project");
  fs.mkdirSync(project, { recursive: true });
  if (hosts.includes("claude")) installClaude(home);
  if (hosts.includes("codex")) installCodex(home);
  if (hosts.includes("cursor")) installCursor(home);
  fs.mkdirSync(path.join(home, ".super-outer", "bin"), { recursive: true });
  fs.writeFileSync(path.join(home, ".super-outer", "bin", "super-outer"), "#!/bin/sh\n", { mode: 0o755 });
  return { home, project };
};

const EVENTS = Object.freeze({
  preToolUse: ["PreToolUse", "pre_tool_use", 5],
  postToolUse: ["PostToolUse", "post_tool_use", 5],
  sessionStart: ["SessionStart", "session_start", 5],
  userPromptSubmit: ["UserPromptSubmit", "user_prompt_submit", 10],
  stop: ["Stop", "stop", 15],
});

/**
 * What Codex's app server returns from `hooks/list` for an installed
 * Super-outer, in the shape Codex 0.169.0 returned on 29 November 2026.
 * `trust` is the trust status for every event, or a map per event.
 */
export const codexInventory = (home, { trust = "trusted", root = codexPaths(home).root, change = (hook) => hook } = {}) => ({
  ran: true,
  hooks: Object.entries(EVENTS).map(([eventName, [argument, key, timeoutSec]], index) => change({
    key: `${PLUGIN_ID}:hooks/hooks.json:${key}:0:0`,
    eventName,
    handlerType: "command",
    command: `node "${path.join(root, "hooks", "super-outer-hook.mjs")}" ${argument}`,
    timeoutSec,
    sourcePath: path.join(root, "hooks", "hooks.json"),
    source: "plugin",
    pluginId: PLUGIN_ID,
    displayOrder: index,
    enabled: true,
    isManaged: false,
    currentHash: "sha256:definition/sha256:content",
    trustStatus: typeof trust === "string" ? trust : (trust[eventName] ?? "trusted"),
  })),
});
