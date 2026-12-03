import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { isolatedEnv } from "./helpers/isolated-env.mjs";

// Looking up a refund or a charge moves no money. With no task record such a
// read used to be stopped like the refund itself, because the word alone
// decided it.
const HOOK = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "hooks", "super-outer-hook.mjs");
const call = (tool_name) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "so-reads-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  const result = spawnSync(process.execPath, [HOOK, "PreToolUse"], {
    cwd: root, encoding: "utf8",
    input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name, tool_input: {}, cwd: root, session_id: "reads" }),
    env: isolatedEnv({ SUPER_OUTER_STATE_DIR: path.join(root, "state"), SUPER_OUTER_CLIENT: "claude" }),
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout || "{}");
};

for (const name of ["mcp__revenuecat__get_refund", "mcp__payments__list_refunds", "mcp__billing__get_charge", "mcp__billing__search_charges", "mcp__billing__retrieve_refund_status"]) {
  test(`with no task record, reading about money continues: ${name}`, () => {
    assert.deepEqual(call(name), {});
  });
}

for (const name of ["mcp__billing__create_refund", "mcp__billing__refund_customer", "mcp__billing__charge_card", "mcp__billing__issue_refund"]) {
  test(`with no task record, moving money is still stopped: ${name}`, () => {
    assert.equal(call(name).hookSpecificOutput?.permissionDecision, "deny", name);
  });
}
