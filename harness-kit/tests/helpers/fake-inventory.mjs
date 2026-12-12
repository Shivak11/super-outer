/**
 * Fake Codex hook inventories for the doctor's tests (DESIGN.md §14.2, B1).
 *
 * The shape is what Codex 0.169.0's app server returned from `hooks/list`
 * on 29 November 2026 (recorded in Super-outer's tests/helpers/fake-host-home.mjs):
 *   { key: "<plugin>@<market>:hooks/hooks.json:<snake_event>:0:0", eventName: "<camelEvent>",
 *     handlerType: "command", command, timeoutSec, sourcePath: <root>/hooks/hooks.json, source: "plugin",
 *     pluginId: "<plugin>@<market>", displayOrder, enabled, isManaged, currentHash, trustStatus }
 * trustStatus is "trusted", "modified" (changed since the last /hooks review) or "untrusted".
 *
 * fakeAppServer() writes a small Node script that answers like
 * `codex --no-daemon app-server` (initialize, then hooks/list), so
 * hosts.readCodexHookInventory can be tested without a real Codex.
 */
import fs from "node:fs";
import path from "node:path";

export const CODEX_HOOK_EVENTS = Object.freeze({
  preToolUse: "pre_tool_use",
  postToolUse: "post_tool_use",
  sessionStart: "session_start",
  userPromptSubmit: "user_prompt_submit",
  stop: "stop",
});

/**
 * A successful inventory for one plugin.
 *   trust    "trusted" | "modified" | "untrusted" | anything else, or { <eventName>: status }
 *   enabled  true | false, or { <eventName>: boolean }
 *   events   event names to list (default: all five)
 *   others   extra hooks from other plugins, appended as given
 */
export function fakeInventory({ plugin = "demo", market = "demo-market", root = "/fake/root", trust = "trusted", enabled = true, events = Object.keys(CODEX_HOOK_EVENTS), others = [] } = {}) {
  const id = `${plugin}@${market}`;
  const pick = (value, event, fallback) => (value !== null && typeof value === "object" ? (event in value ? value[event] : fallback) : value);
  return {
    ran: true,
    hooks: [
      ...events.map((eventName, index) => ({
        key: `${id}:hooks/hooks.json:${CODEX_HOOK_EVENTS[eventName] ?? eventName}:0:0`,
        eventName,
        handlerType: "command",
        command: `node "${path.join(root, "hooks", "hook.mjs")}" ${eventName}`,
        timeoutSec: 10,
        sourcePath: path.join(root, "hooks", "hooks.json"),
        source: "plugin",
        pluginId: id,
        displayOrder: index,
        enabled: pick(enabled, eventName, true),
        isManaged: false,
        currentHash: "sha256:definition/sha256:content",
        trustStatus: pick(trust, eventName, "trusted"),
      })),
      ...others,
    ],
    warnings: [],
    errors: [],
  };
}

/** What readCodexHookInventory returns when Codex cannot be asked. */
export const unavailableInventory = (reason = "Codex did not answer in time") => ({ ran: false, reason });

/** A codexInventory probe that returns `result` and records each call's arguments in `calls`. */
export function inventoryProbe(result, calls = []) {
  return async (args) => {
    calls.push(args);
    return typeof result === "function" ? result(args) : result;
  };
}

/**
 * Writes an executable Node script into `dir` that behaves like
 * `codex --no-daemon app-server` for the doctor: it answers `initialize`
 * (id 1), then `hooks/list` (id 2) with `{ data: [{ cwd, hooks, warnings, errors }] }`.
 * `mode`: "ok" | "error" (hooks/list fails) | "exit" (stops before answering) | "silent" (never answers).
 * The script also appends what it was asked, and its CODEX_HOME, to <dir>/app-server-calls.jsonl.
 */
export function fakeAppServer({ dir, hooks = [], mode = "ok" } = {}) {
  const file = path.join(dir, "fake-codex");
  const log = path.join(dir, "app-server-calls.jsonl");
  const script = `#!${process.execPath}
const fs = require("node:fs");
const log = ${JSON.stringify(log)};
const mode = ${JSON.stringify(mode)};
const hooks = ${JSON.stringify(hooks)};
fs.appendFileSync(log, JSON.stringify({ argv: process.argv.slice(2), codex_home: process.env.CODEX_HOME ?? null, cwd: process.cwd() }) + "\\n");
if (mode === "exit") process.exit(3);
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    fs.appendFileSync(log, JSON.stringify({ method: message.method ?? null, id: message.id ?? null, params: message.params ?? null }) + "\\n");
    if (mode === "silent") continue;
    if (message.id === 1) process.stdout.write(JSON.stringify({ id: 1, result: { userAgent: "fake" } }) + "\\n");
    if (message.id === 2) {
      if (mode === "error") process.stdout.write(JSON.stringify({ id: 2, error: { code: -32601, message: "hooks/list is not supported\\nmore" } }) + "\\n");
      else process.stdout.write(JSON.stringify({ id: 2, result: { data: [{ cwd: message.params.cwds[0], hooks, warnings: [], errors: [] }] } }) + "\\n");
    }
  }
});
`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, script, { mode: 0o755 });
  return { file, log };
}
