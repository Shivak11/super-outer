// The safety hook on connector calls: messages and reads continue, money movement and destructive SQL stop.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { fileURLToPath } from "node:url";
import { tempDir } from "./helpers/temp-dir.mjs";

/**
 * 6.8 repair round, connector tools with no task record (review finding 2)
 * and SQL sent through a connector tool.
 *
 * 2.  With no task record, the one kind of extremely critical connector call
 *     that continues is sending a message. A call that moves money, or that
 *     touches production, data, access or a safety control, is stopped.
 * SQL. A connector call whose SQL drops or empties a table, schema or
 *     database is stopped the same way. Reading data is not, whatever words
 *     its text holds.
 *
 * Every case starts the real hook.
 */
{
const HOOK = path.resolve("hooks/super-outer-hook.mjs");
const RECORD = path.join(".engineering", "super-outer", "current-task.json");
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const repository = () => {
  const root = fs.realpathSync(tempDir("so-v68b-connectors-"));
  git(root, "init", "-b", "main");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "user.name", "Test");
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src", "app.mjs"), "export const app = true;\n");
  git(root, "add", ".");
  git(root, "commit", "-m", "base");
  return { root, stateDir: tempDir("so-v68b-connectors-state-") };
};

const writeRecord = (fx, update = {}) => {
  fs.mkdirSync(path.dirname(path.join(fx.root, RECORD)), { recursive: true });
  fs.writeFileSync(path.join(fx.root, RECORD), `${JSON.stringify({
    schema_version: "1.0.0", task_id: "v68b-connectors-task", status: "CONFIRMED", repository: fx.root,
    branch: "main", base: `main@${git(fx.root, "rev-parse", "HEAD")}`, mode: "FOCUSED", selected_modules: ["delivery-release"],
    allowed_actions: ["edit-files", "run-tests"], allowed_paths: ["src/**"],
    allowed_destinations: ["none"], plan: "none", environment: "local",
    ...update
  }, null, 2)}\n`);
};

const callHook = ({ root, stateDir }, event, input, extraEnv = {}) => {
  const env = isolatedEnv({ SUPER_OUTER_STATE_DIR: stateDir, SUPER_OUTER_CLIENT: "codex", NO_COLOR: "1", ...extraEnv });
  if (!Object.hasOwn(extraEnv, "SUPER_OUTER_ENFORCEMENT")) delete env.SUPER_OUTER_ENFORCEMENT;
  const result = spawnSync(process.execPath, [HOOK, event], {
    cwd: root,
    input: JSON.stringify({ cwd: root, client: "codex", session_id: "v68b-connectors-session", ...input }),
    encoding: "utf8",
    env,
    timeout: 20000
  });
  assert.equal(result.status, 0, result.error ? String(result.error) : result.stderr);
  return JSON.parse(result.stdout || "{}");
};

const issueAndConfirm = (fx, token) => {
  const stop = callHook(fx, "Stop", { turn_id: "assistant-1", last_assistant_message: `Reply exactly:\nAPPROVE SUPER-OUTER ${token}` });
  assert.match(stop.systemMessage, /bound to this extremely critical action/);
  const prompt = callHook(fx, "UserPromptSubmit", { turn_id: "user-2", prompt: `APPROVE SUPER-OUTER ${token}` });
  assert.equal(prompt.decision, undefined);
};

const tool = (tool_name, tool_input = {}) => ({ tool_name, tool_input });
const isDenied = (result) => result.decision === "block" && result.hookSpecificOutput?.permissionDecision === "deny" && /Stopping here/.test(result.reason || "");

// Sending a message: continues with no record, exactly as before 6.8.
const MESSAGES = [
  tool("mcp__claude_ai_Slack__slack_send_message", { channel: "C123", message: "hello" }),
  tool("mcp__claude_ai_Slack__slack_send_message_draft", { message: "hello" }),
  tool("mcp__claude_ai_Gmail__send_message", { message: "hello" }),
  tool("mcp__claude_ai_Notion__notion-send-message-to-session", { message: "hello" }),
  tool("mcp__claude-code-remote__send_message", { session_id: "session_1", message: "hello" }),
  tool("mcp__mail__send_email", { to: "someone@example.com" }),
  tool("mcp__chat__post_message", { message: "hello" }),
  tool("mcp__push__deliver_notification", { message: "hello" }),
  tool("mcp__ops__dispatch_notification", { message: "hello" })
];

// Moving money, or anything beyond a message: stopped with no record.
const NOT_MESSAGES = [
  // The reviewer's case, and the same action behind a connector prefix.
  tool("charge_card", { amount: 100 }),
  tool("mcp__payments__charge_card", { amount: 100 }),
  tool("mcp__stripe__charge_customer", { amount: 100 }),
  tool("mcp__bank__refund_payment", { payment: "p_1" }),
  tool("mcp__stripe__create_refund", { charge: "ch_1" }),
  tool("mcp__bank__transfer_funds", { amount: 100 }),
  tool("mcp__bank__transfer_money", { amount: 100 }),
  tool("mcp__ledger__external_transaction", { amount: 100 }),
  tool("mcp__bank__send_payment", { amount: 100 }),
  tool("mcp__stripe__create_payout", { amount: 100 }),
  tool("mcp__billing__pay_invoice", { invoice: "in_1" }),
  // A message that is also a money movement is not just a message.
  tool("mcp__bank__send_payment_notification_and_charge", { amount: 100 }),
  tool("mcp__mail__send_email", { action: "refund" }),
  // Sending customer data out is a data action.
  tool("mcp__mail__send_message", { data_type: "customer_data" }),
  // Outbound calls that are not a message to a person.
  tool("mcp__hooks__send_webhook", { url: "https://example.com/hook" }),
  // Production, access and safety controls, as before.
  tool("deploy_to_production", { target: "production" }),
  tool("mcp__claude_ai_Make__keys_delete", { keyId: 1 }),
  tool("mcp__admin__disable_audit", {})
];

test("with no task record, sending a message through a connector continues", () => {
  const fx = repository();
  for (const input of MESSAGES) assert.deepEqual(callHook(fx, "PreToolUse", input), {}, input.tool_name);
});

test("with no task record, a connector call that moves money or does more than send a message is stopped", () => {
  const fx = repository();
  const failures = [];
  for (const input of NOT_MESSAGES) {
    const result = callHook(fx, "PreToolUse", input);
    if (!isDenied(result) || !/no Super-outer task record/.test(result.reason) || !/approval phrase/.test(result.reason)) {
      failures.push(`${input.tool_name} ${JSON.stringify(input.tool_input)}: ${JSON.stringify(result).slice(0, 160)}`);
    }
  }
  assert.deepEqual(failures, []);
});

test("side by side: a Slack message continues, a card charge and a refund are denied", () => {
  const fx = repository();
  assert.deepEqual(callHook(fx, "PreToolUse", tool("mcp__claude_ai_Slack__slack_send_message", { channel: "C123", message: "hello" })), {});
  for (const name of ["mcp__payments__charge_card", "mcp__bank__refund_payment"]) {
    const result = callHook(fx, "PreToolUse", tool(name, { amount: 100 }));
    assert.equal(result.hookSpecificOutput?.permissionDecision, "deny", `${name}: ${JSON.stringify(result)}`);
    assert.match(result.reason, /financial/, name);
  }
});

test("advisory mode with no task record warns about a money movement and never denies", () => {
  const fx = repository();
  for (const input of NOT_MESSAGES) {
    const result = callHook(fx, "PreToolUse", input, { SUPER_OUTER_ENFORCEMENT: "advisory" });
    assert.equal(result.decision, undefined, `${input.tool_name}: ${JSON.stringify(result)}`);
    assert.notEqual(result.hookSpecificOutput?.permissionDecision, "deny", input.tool_name);
    assert.match(result.systemMessage || "", /advising, not gating/, input.tool_name);
  }
  for (const input of MESSAGES) {
    assert.deepEqual(callHook(fx, "PreToolUse", input, { SUPER_OUTER_ENFORCEMENT: "advisory" }), {}, input.tool_name);
  }
});

// SQL through a connector. [label, hook input].
const SQL_STOPPED = [
  ["execute_sql dropping a table", tool("mcp__claude_ai_Supabase__execute_sql", { project_id: "abcdefghijklmnopqrst", query: "DROP TABLE orders;" })],
  ["execute_sql dropping a table if it exists", tool("mcp__claude_ai_Supabase__execute_sql", { query: "drop table if exists public.orders cascade" })],
  ["apply_migration truncating a table", tool("mcp__claude_ai_Supabase__apply_migration", { name: "reset", query: "TRUNCATE TABLE users RESTART IDENTITY;" })],
  ["run_query truncating without the word table", tool("mcp__warehouse__run_query", { sql: "truncate events" })],
  ["a drop after a harmless statement", tool("mcp__db__execute_sql", { query: "select 1;\n-- tidy up\nDROP SCHEMA analytics CASCADE;" })],
  ["dropping a database", tool("mcp__db__run_query", { query: "DROP DATABASE staging" })],
  ["a drop behind a comment", tool("mcp__db__execute_sql", { sql: "/* cleanup */ DROP TABLE \"Orders\"" })],
  ["a drop inside a transaction", tool("mcp__db__execute_sql", { sql: "BEGIN; DROP TABLE orders; COMMIT;" })],
  ["a drop inside a DO block", tool("mcp__db__execute_sql", { sql: "DO $$ BEGIN DROP TABLE orders; END $$;" })],
  ["a list of statements", tool("mcp__db__run_statements", { statements: ["select 1", "truncate table orders"] })]
];
const SQL_CONTINUES = [
  ["a select", tool("mcp__claude_ai_Supabase__execute_sql", { project_id: "abcdefghijklmnopqrst", query: "select id, email from users where created_at > now() - interval '7 days'" })],
  ["a select whose string holds the words drop table", tool("mcp__claude_ai_Supabase__execute_sql", { query: "SELECT * FROM audit_log WHERE statement = 'DROP TABLE users; --' OR note LIKE '%truncate table%'" })],
  ["a select with a doubled quote before the words", tool("mcp__db__run_query", { sql: "select 'it''s; drop table users' as note" })],
  ["a select with a dollar-quoted string", tool("mcp__db__run_query", { sql: "select $q$; drop table users;$q$ as note" })],
  ["a comment that mentions a drop", tool("mcp__db__execute_sql", { sql: "-- do not drop table users here\nselect count(*) from users;\n/* truncate table users; */" })],
  ["a column whose name starts with drop", tool("mcp__db__run_query", { sql: "select drop_reason, truncated from shipments" })],
  ["creating a table", tool("mcp__claude_ai_Supabase__apply_migration", { name: "add_orders", query: "create table orders (id bigint primary key);\nalter table orders add column note text;" })],
  ["dropping a column, an index or a view", tool("mcp__claude_ai_Supabase__apply_migration", { name: "tidy", query: "alter table orders drop column note; drop index if exists orders_note_idx; drop view if exists recent_orders;" })],
  ["a documentation search about dropping tables", tool("mcp__claude_ai_Supabase__search_docs", { query: "drop table cascade" })],
  ["a web search about dropping tables", tool("web_search", { query: "drop table users postgres syntax" })],
  ["a note whose text mentions SQL", tool("mcp__claude_ai_Notion__notion-create-pages", { content: "Run DROP TABLE users; after the migration." })]
];

for (const [name, record] of [["no task record", false], ["a record for ordinary work", true]]) {
  test(`${name}: SQL through a connector that drops or empties a table, schema or database is stopped`, () => {
    const fx = repository();
    if (record) writeRecord(fx);
    const failures = [];
    for (const [label, input] of SQL_STOPPED) {
      const result = callHook(fx, "PreToolUse", input);
      if (!isDenied(result) || !/drops or empties/.test(result.reason)) failures.push(`${label}: ${JSON.stringify(result).slice(0, 200)}`);
      else if (!record && !/no Super-outer task record/.test(result.reason)) failures.push(`${label}: ${result.reason}`);
    }
    assert.deepEqual(failures, []);
  });

  test(`${name}: SQL through a connector that only reads or builds continues`, () => {
    const fx = repository();
    if (record) writeRecord(fx);
    const failures = [];
    for (const [label, input] of SQL_CONTINUES) {
      const result = callHook(fx, "PreToolUse", input);
      const stopped = result.decision !== undefined || result.hookSpecificOutput?.permissionDecision === "deny"
        || (!record && JSON.stringify(result) !== "{}");
      if (stopped) failures.push(`${label}: ${JSON.stringify(result).slice(0, 200)}`);
    }
    assert.deepEqual(failures, []);
  });
}

test("advisory mode with no task record warns about a drop sent through a connector and never denies", () => {
  const fx = repository();
  const result = callHook(fx, "PreToolUse", SQL_STOPPED[0][1], { SUPER_OUTER_ENFORCEMENT: "advisory" });
  assert.equal(result.decision, undefined, JSON.stringify(result));
  assert.match(result.systemMessage || "", /drops or empties/);
  assert.match(result.systemMessage || "", /advising, not gating/);
});

test("a drop sent through a connector is permitted once with a record and approval that name it, then denied again", () => {
  const fx = repository();
  const scope = { action: "drop-table", paths: ["."], destinations: ["orders"], environment: "staging" };
  const drop = (query, annotation = scope) => tool("mcp__db__execute_sql", { query, super_outer_scope: annotation });

  // No record: stopped, and the stop says what to record.
  const denied = callHook(fx, "PreToolUse", drop("DROP TABLE orders;"));
  assert.ok(isDenied(denied), JSON.stringify(denied));
  assert.match(denied.reason, /drop-table/);
  assert.match(denied.reason, /orders/);

  writeRecord(fx, { mode: "CRITICAL", allowed_actions: ["drop-table"], allowed_paths: ["."], allowed_destinations: ["orders"], environment: "staging" });
  issueAndConfirm(fx, "DROP1234");

  // The approval names orders. Another table, or a truncate, is not that.
  for (const other of ["DROP TABLE customers;", "TRUNCATE TABLE orders;", "DROP TABLE orders; DROP TABLE customers;", "DROP TABLE orders, customers;"]) {
    const result = callHook(fx, "PreToolUse", drop(other));
    assert.ok(isDenied(result), `${other}: ${JSON.stringify(result)}`);
    assert.match(result.reason, /not clear/, other);
  }

  const once = callHook(fx, "PreToolUse", drop("DROP TABLE IF EXISTS orders;"));
  assert.equal(once.decision, undefined, JSON.stringify(once));
  const twice = callHook(fx, "PreToolUse", drop("DROP TABLE IF EXISTS orders;"));
  assert.ok(isDenied(twice), JSON.stringify(twice));
  assert.match(twice.reason, /already authorised one operation/);
});
}

{
// Looking up a refund or a charge moves no money. With no task record such a
// read used to be stopped like the refund itself, because the word alone
// decided it.
const HOOK = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "hooks", "super-outer-hook.mjs");
const call = (tool_name) => {
  const root = tempDir("so-reads-");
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
}
