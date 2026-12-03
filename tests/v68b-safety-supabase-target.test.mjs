/**
 * 6.8 repair round, the Supabase target (review findings 1 and 15).
 *
 * 1.  An approval for a remote database action is bound to the project and
 *     database, not to a hostname. Supabase's pooler serves every project in
 *     a region from one hostname and reads the project from the username, so
 *     two projects can share the whole address apart from that.
 * 15. The project reference of a linked checkout is read only from a small
 *     regular file inside the project. A named pipe, a directory, a link
 *     leading outside or a large file is not read, and the target then counts
 *     as unclear.
 *
 * Every case starts the real hook.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { isolatedEnv } from "./helpers/isolated-env.mjs";

const HOOK = path.resolve("hooks/super-outer-hook.mjs");
const REF_A = "abcdefghijklmnopqrst";
const REF_B = "zyxwvutsrqponmlkjihg";
const POOLER = "aws-0-us-east-1.pooler.supabase.com";
const pooled = (reference, password) => `postgresql://postgres.${reference}:${password}@${POOLER}:6543/postgres`;
const URL_A = pooled(REF_A, "secret-of-a");
const URL_B = pooled(REF_B, "secret-of-b");
const RECORD = path.join(".engineering", "super-outer", "current-task.json");
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const repository = ({ link = REF_A } = {}) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "so-v68b-supabase-")));
  git(root, "init", "-b", "main");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "user.name", "Test");
  fs.writeFileSync(path.join(root, ".gitignore"), "supabase/.temp/\n");
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src", "app.mjs"), "export const app = true;\n");
  git(root, "add", ".");
  git(root, "commit", "-m", "base");
  fs.mkdirSync(path.join(root, "supabase", ".temp"), { recursive: true });
  if (link) fs.writeFileSync(path.join(root, "supabase", ".temp", "project-ref"), `${link}\n`);
  return { root, stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "so-v68b-supabase-state-")) };
};

const writeRecord = (fx, destinations, action = "reset-remote-database") => {
  fs.mkdirSync(path.dirname(path.join(fx.root, RECORD)), { recursive: true });
  fs.writeFileSync(path.join(fx.root, RECORD), `${JSON.stringify({
    schema_version: "1.0.0", task_id: "v68b-supabase-task", status: "CONFIRMED", repository: fx.root,
    branch: "main", base: `main@${git(fx.root, "rev-parse", "HEAD")}`, mode: "CRITICAL", selected_modules: ["delivery-release"],
    allowed_actions: [action], allowed_paths: ["supabase"], allowed_destinations: destinations,
    plan: "none", environment: "production"
  }, null, 2)}\n`);
};

const HOOK_TIMEOUT_MS = 15000;
const startHook = ({ root, stateDir }, event, input) => spawnSync(process.execPath, [HOOK, event], {
  cwd: root,
  input: JSON.stringify({ cwd: root, client: "codex", session_id: "v68b-supabase-session", ...input }),
  encoding: "utf8",
  env: (() => {
    const env = isolatedEnv({ SUPER_OUTER_STATE_DIR: stateDir, SUPER_OUTER_CLIENT: "codex", NO_COLOR: "1" });
    delete env.SUPER_OUTER_ENFORCEMENT;
    return env;
  })(),
  timeout: HOOK_TIMEOUT_MS
});
const callHook = (fx, event, input) => {
  const result = startHook(fx, event, input);
  assert.equal(result.status, 0, result.error ? String(result.error) : result.stderr);
  return JSON.parse(result.stdout || "{}");
};

const shell = (command, scope) => ({ tool_name: "Bash", tool_input: scope ? { command, super_outer_scope: scope } : { command } });
const scopeFor = (destinations, action = "reset-remote-database") => ({ action, paths: ["supabase"], destinations, environment: "production" });

const issueAndConfirm = (fx, token) => {
  const stop = callHook(fx, "Stop", { turn_id: "assistant-1", last_assistant_message: `Reply exactly:\nAPPROVE SUPER-OUTER ${token}` });
  assert.match(stop.systemMessage, /bound to this extremely critical action/);
  const prompt = callHook(fx, "UserPromptSubmit", { turn_id: "user-2", prompt: `APPROVE SUPER-OUTER ${token}` });
  assert.equal(prompt.decision, undefined);
};

const everyFileUnder = (directory) => fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
  const target = path.join(directory, entry.name);
  return entry.isDirectory() ? everyFileUnder(target) : [target];
});

test("an approval that names only the shared pooler hostname covers neither project", () => {
  // The reviewer's case: the record and the approval know the hostname alone.
  const fx = repository();
  writeRecord(fx, [POOLER]);
  issueAndConfirm(fx, "HOST1234");
  for (const address of [URL_B, URL_A]) {
    const result = callHook(fx, "PreToolUse", shell(`supabase db reset --db-url ${address}`, scopeFor([POOLER])));
    assert.equal(result.decision, "block", JSON.stringify(result));
    assert.match(result.reason, /not clear/);
  }
});

test("an approval for one project on the pooler does not cover another project on the same hostname", () => {
  const fx = repository();
  const targetA = `${REF_A}/postgres`;
  writeRecord(fx, [targetA]);
  issueAndConfirm(fx, "POOL1234");

  // Same hostname, same port, same database name: only the project differs.
  const other = callHook(fx, "PreToolUse", shell(`supabase db reset --db-url ${URL_B}`, scopeFor([targetA])));
  assert.equal(other.decision, "block", JSON.stringify(other));
  assert.match(other.reason, /not clear/);
  assert.match(other.reason, new RegExp(`${REF_B}/postgres`), "the stop names the project the command is aimed at");
  assert.doesNotMatch(JSON.stringify(other), /secret-of/, "a stop never carries the password");

  // The approved project runs once, and the approval is then spent.
  const once = callHook(fx, "PreToolUse", shell(`supabase db reset --db-url ${URL_A}`, scopeFor([targetA])));
  assert.equal(once.decision, undefined, JSON.stringify(once));
  const twice = callHook(fx, "PreToolUse", shell(`supabase db reset --db-url ${URL_A}`, scopeFor([targetA])));
  assert.equal(twice.decision, "block", JSON.stringify(twice));
  assert.match(twice.reason, /already authorised one operation/);

  // Nothing the hook stored holds either password.
  for (const file of everyFileUnder(fx.stateDir)) {
    assert.doesNotMatch(fs.readFileSync(file, "utf8"), /secret-of/, file);
  }
});

test("the same project and database is the same target however it is addressed, and another database is not", () => {
  const fx = repository();
  const stopFor = (address) => {
    const result = callHook(fx, "PreToolUse", shell(`supabase db push --db-url "${address}"`));
    assert.equal(result.decision, "block", `${address}: ${JSON.stringify(result)}`);
    assert.doesNotMatch(JSON.stringify(result), /secret-of|hunter2/, address);
    return result.reason;
  };
  const named = new RegExp(`recorded destination is ${REF_A}/postgres\\.`);
  assert.match(stopFor(URL_A), named);
  assert.match(stopFor(`postgresql://postgres:hunter2@db.${REF_A}.supabase.co:5432/postgres`), named);
  assert.match(stopFor(`postgresql://postgres:hunter2@db.${REF_A}.supabase.co:6543/postgres?sslmode=require`), named);
  assert.match(stopFor(`postgres://postgres:hunter2@${POOLER}:5432/postgres?options=reference%3D${REF_A}`), named);
  assert.match(stopFor(`postgresql://postgres.${REF_A}:hunter2@${POOLER}:6543/analytics`), new RegExp(`recorded destination is ${REF_A}/analytics\\.`));
  // A database that is not Supabase's is bound to its user, host, port and database.
  assert.match(
    stopFor("postgresql://migrator:hunter2@db.internal.example.com/app"),
    /recorded destination is migrator@db\.internal\.example\.com:5432\/app\./
  );
});

test("a target that cannot be identified stays blocked, and the stop says so", () => {
  const fx = repository();
  writeRecord(fx, [POOLER, REF_A, `${REF_A}/postgres`]);
  issueAndConfirm(fx, "UNCL1234");
  for (const [label, address] of [
    ["a pooler address with no project in the username", `postgresql://postgres:hunter2@${POOLER}:6543/postgres`],
    ["two different projects in one address", `postgresql://postgres.${REF_B}:hunter2@db.${REF_A}.supabase.co:5432/postgres`],
    ["two different projects, one in the options", `postgresql://postgres.${REF_A}:hunter2@${POOLER}:6543/postgres?options=reference%3D${REF_B}`],
    ["no database name", `postgresql://postgres.${REF_A}:hunter2@${POOLER}:6543`],
    ["a local address redirected by a host parameter", `postgresql://postgres:postgres@127.0.0.1:54322/postgres?host=db.${REF_A}.supabase.co`],
    ["a remote address with a parameter that moves it", `postgresql://postgres.${REF_A}:hunter2@${POOLER}:6543/postgres?dbname=other`],
    ["several hosts", `postgresql://postgres:hunter2@db.${REF_A}.supabase.co,db.${REF_B}.supabase.co/postgres`],
    ["an address held in a variable", "$DATABASE_URL"],
    ["not an address at all", "host=example.com dbname=postgres"]
  ]) {
    const result = callHook(fx, "PreToolUse", shell(`supabase db reset --db-url "${address}"`, scopeFor([POOLER, REF_A, `${REF_A}/postgres`])));
    assert.equal(result.decision, "block", `${label}: ${JSON.stringify(result)}`);
    assert.match(result.reason, /could not be identified/, label);
    assert.doesNotMatch(JSON.stringify(result), /hunter2/, label);
  }
});

test("a database on this computer still needs no approval", () => {
  const fx = repository();
  for (const address of [
    "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
    "postgresql://postgres:postgres@localhost:54322/postgres?sslmode=disable",
    "postgres://postgres:postgres@[::1]:54322/postgres"
  ]) {
    assert.deepEqual(callHook(fx, "PreToolUse", shell(`supabase db reset --db-url "${address}"`)), {}, address);
  }
});

test("the project reference is read only from a small regular file inside the project", { skip: process.platform === "win32" }, () => {
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "so-v68b-supabase-outside-")));
  fs.writeFileSync(path.join(outside, "project-ref"), `${REF_B}\n`);
  const cases = [
    ["a named pipe", (file) => execFileSync("mkfifo", [file])],
    ["a directory", (file) => fs.mkdirSync(file)],
    ["a link leading outside the project", (file) => fs.symlinkSync(path.join(outside, "project-ref"), file)],
    ["a large file", (file) => fs.writeFileSync(file, `${REF_B}\n${" ".repeat(64 * 1024)}`)]
  ];
  for (const [label, place] of cases) {
    const fx = repository({ link: "" });
    place(path.join(fx.root, "supabase", ".temp", "project-ref"));
    for (const command of ["supabase db reset --linked", "supabase db push"]) {
      const started = Date.now();
      const result = startHook(fx, "PreToolUse", shell(command));
      assert.equal(result.status, 0, `${label}, ${command}: the hook did not return (${result.error || result.stderr})`);
      assert.ok(Date.now() - started < 5000, `${label}, ${command}: answered in ${Date.now() - started} ms`);
      const output = JSON.parse(result.stdout || "{}");
      assert.equal(output.decision, "block", `${label}, ${command}: ${JSON.stringify(output)}`);
      assert.match(output.reason, /could not be identified/, `${label}, ${command}`);
      assert.doesNotMatch(output.reason, new RegExp(REF_B), `${label}, ${command}: what was not read is not named`);
    }
  }
});

test("a link that stays inside the project, and an ordinary link file, are still read", { skip: process.platform === "win32" }, () => {
  const fx = repository({ link: "" });
  fs.writeFileSync(path.join(fx.root, "supabase", "linked-project"), `${REF_A}\n`);
  fs.symlinkSync(path.join(fx.root, "supabase", "linked-project"), path.join(fx.root, "supabase", ".temp", "project-ref"));
  const inside = callHook(fx, "PreToolUse", shell("supabase db reset --linked"));
  assert.match(inside.reason, new RegExp(`recorded destination is ${REF_A}\\.`));

  const plain = callHook(repository(), "PreToolUse", shell("supabase db reset --linked"));
  assert.match(plain.reason, new RegExp(`recorded destination is ${REF_A}\\.`));

  // No link at all: a bare push has no remote to reach.
  assert.deepEqual(callHook(repository({ link: "" }), "PreToolUse", shell("supabase db push")), {});
});
