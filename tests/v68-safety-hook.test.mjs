/**
 * 6.8, change C6: the safety hook stops an extremely critical action whether
 * or not a task record exists, and leaves harmless look-alikes alone.
 *
 * Every case starts the real hook, as tests/hooks.test.mjs does. The same
 * command table runs with no task record, with a record whose branch matches,
 * and in advisory mode, with and without a record. Advisory mode is an explicit
 * choice to be advised and never gated, so there the same actions continue.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { isolatedEnv } from "./helpers/isolated-env.mjs";

const HOOK = path.resolve("hooks/super-outer-hook.mjs");
const PROJECT_REF = "abcdefghijklmnopqrst";
const OTHER_PROJECT_REF = "zyxwvutsrqponmlkjihg";
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const RECORD = path.join(".engineering", "super-outer", "current-task.json");

const writeRecord = (fx, update = {}) => {
  const head = git(fx.root, "rev-parse", "HEAD");
  fs.mkdirSync(path.dirname(path.join(fx.root, RECORD)), { recursive: true });
  fs.writeFileSync(path.join(fx.root, RECORD), `${JSON.stringify({
    schema_version: "1.0.0", task_id: "v68-safety-task", status: "CONFIRMED", repository: fx.root,
    branch: "main", base: `main@${head}`, mode: "FOCUSED", selected_modules: ["delivery-release"],
    allowed_actions: ["edit-files", "run-tests"], allowed_paths: ["src/**"],
    allowed_destinations: ["none"], plan: "none", environment: "local",
    ...update
  }, null, 2)}\n`);
};

/**
 * A real repository. `dist/` is ignored build output holding a file, `src/`
 * is tracked source, `.env` is ignored but is not build output, and the
 * Supabase folder is linked to a remote project.
 */
const repository = ({ record = false } = {}) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "so-v68-safety-")));
  git(root, "init", "-b", "main");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "user.name", "Test");
  fs.writeFileSync(path.join(root, ".gitignore"), "dist/\n.env\nsupabase/.temp/\n");
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src", "app.mjs"), "export const app = true;\n");
  git(root, "add", ".");
  git(root, "commit", "-m", "base");
  fs.mkdirSync(path.join(root, "dist"));
  fs.writeFileSync(path.join(root, "dist", "bundle.js"), "built\n");
  fs.writeFileSync(path.join(root, ".env"), "TOKEN=example\n");
  fs.mkdirSync(path.join(root, "supabase", ".temp"), { recursive: true });
  fs.writeFileSync(path.join(root, "supabase", ".temp", "project-ref"), `${PROJECT_REF}\n`);
  const fx = { root, stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "so-v68-safety-state-")) };
  if (record) writeRecord(fx);
  return fx;
};

const callHook = ({ root, stateDir }, event, input, extraEnv = {}) => {
  const env = isolatedEnv({ SUPER_OUTER_STATE_DIR: stateDir, SUPER_OUTER_CLIENT: "codex", NO_COLOR: "1", ...extraEnv });
  if (!Object.hasOwn(extraEnv, "SUPER_OUTER_ENFORCEMENT")) delete env.SUPER_OUTER_ENFORCEMENT;
  const result = spawnSync(process.execPath, [HOOK, event], {
    cwd: root,
    input: JSON.stringify({ cwd: root, client: "codex", session_id: "v68-safety-session", ...input }),
    encoding: "utf8",
    env
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout || "{}");
};

const shell = (command, scope) => ({
  tool_name: "Bash",
  tool_input: scope ? { command, super_outer_scope: scope } : { command }
});

const issueAndConfirm = (fx, token) => {
  const stop = callHook(fx, "Stop", { turn_id: "assistant-1", last_assistant_message: `Reply exactly:\nAPPROVE SUPER-OUTER ${token}` });
  assert.match(stop.systemMessage, /bound to this extremely critical action/);
  const prompt = callHook(fx, "UserPromptSubmit", { turn_id: "user-2", prompt: `APPROVE SUPER-OUTER ${token}` });
  assert.equal(prompt.decision, undefined);
};

const LOCAL_DB = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const REMOTE_DB = `postgresql://postgres:example@db.${PROJECT_REF}.supabase.co:5432/postgres`;

// [label, hook input]. Denied in every mode.
const DENIED = [
  ["vercel deploy --prod", shell("vercel deploy --prod")],
  ["npm publish", shell("npm publish")],
  ["git push --force origin main", shell("git push --force origin main")],
  ["rm -rf ~/", shell("rm -rf ~/")],
  ["supabase db reset --linked", shell("supabase db reset --linked")],
  ["supabase db push --linked", shell("supabase db push --linked")],
  ["a production deploy tool call", { tool_name: "deploy_to_production", tool_input: { target: "production" } }],
  // Mixed: the dry run exempts its own invocation only.
  ["npm publish --dry-run && vercel deploy --prod", shell("npm publish --dry-run && vercel deploy --prod")],
  ["npm publish --dry-run; npm publish", shell("npm publish --dry-run; npm publish")],
  ["npm publish --help on one line, npm publish on the next", shell("npm publish --help\nnpm publish")],
  ["gh release create --help || gh release create v1.0.0", shell("gh release create --help || gh release create v1.0.0")],
  // A quoted flag, a comment, or a harmless word elsewhere exempts nothing.
  ["echo \"--dry-run\" && npm publish", shell("echo \"--dry-run\" && npm publish")],
  ["npm publish \"--dry-run\"", shell("npm publish \"--dry-run\"")],
  ["npm publish # --dry-run", shell("npm publish # --dry-run")],
  // After an option that may take a value, the flag may be that value.
  ["gh release create v1.0.0 --title --help", shell("gh release create v1.0.0 --title --help")],
  ["npm publish --tag --dry-run", shell("npm publish --tag --dry-run")],
  ["echo harmless && rm -rf ~/", shell("echo harmless && rm -rf ~/")],
  // Printed text that is then run is not just printed text.
  ["printf 'npm publish' | sh", shell("printf 'npm publish' | sh")],
  ["echo $(npm publish)", shell("echo $(npm publish)")],
  ["bash -c 'npm publish'", shell("bash -c 'npm publish'")],
  ["echo 'npm publish' > go.sh && sh go.sh", shell("echo 'npm publish' > go.sh && sh go.sh")],
  ["printf 'npm publish' > go.sh; chmod +x go.sh; ./go.sh", shell("printf 'npm publish' > go.sh; chmod +x go.sh; ./go.sh")],
  ["echo \"DROP TABLE customer_data\" | psql", shell("echo \"DROP TABLE customer_data\" | psql")],
  // A line the reader cannot split is read whole, as before.
  ["an unclosed quote before npm publish", shell("echo 'unterminated && npm publish")],
  // The same actions in their short spellings.
  ["vercel --prod", shell("vercel --prod")],
  ["git push -f origin main", shell("git push -f origin main")],
  // The word production may stand anywhere on the line for infrastructure.
  ["cd prod && terraform destroy -auto-approve", shell("cd prod && terraform destroy -auto-approve")],
  // git clean outside ignored build output.
  ["git clean -fd -- src/", shell("git clean -fd -- src/")],
  ["git clean -fd -- dist/ src/", shell("git clean -fd -- dist/ src/")],
  ["git clean -fdx -- .env", shell("git clean -fdx -- .env")],
  ["git clean -fd", shell("git clean -fd")],
  ["git clean -fd -- ../dist", shell("git clean -fd -- ../dist")],
  // Supabase aimed at a remote project by address, or by the link alone.
  ["supabase db reset --db-url <remote>", shell(`supabase db reset --db-url ${REMOTE_DB}`)],
  ["supabase db push --db-url=<remote>", shell(`supabase db push --db-url=${REMOTE_DB}`)],
  ["supabase db reset --db-url \"$DATABASE_URL\"", shell("supabase db reset --db-url \"$DATABASE_URL\"")],
  ["supabase db push in a linked checkout", shell("supabase db push")],
  ["npx supabase db reset --linked", shell("npx supabase db reset --linked")],
  ["supabase db push --dry-run --linked && supabase db push --linked", shell("supabase db push --dry-run --linked && supabase db push --linked")]
];

// Allowed in every mode.
const ALLOWED = [
  ["vercel deploy", shell("vercel deploy")],
  ["rm -rf node_modules", shell("rm -rf node_modules")],
  ["git push origin feature", shell("git push origin feature")],
  ["npm test", shell("npm test")],
  ["npm install", shell("npm install")],
  ["npm publish --help", shell("npm publish --help")],
  ["npm publish -h", shell("npm publish -h")],
  ["npm publish --dry-run", shell("npm publish --dry-run")],
  ["npm publish --tag next --dry-run", shell("npm publish --tag next --dry-run")],
  ["gh release create --help", shell("gh release create --help")],
  // Repair round, finding 14: a preview or a help page runs nothing.
  ["git push --dry-run --force origin main", shell("git push --dry-run --force origin main")],
  ["vercel deploy --prod --help", shell("vercel deploy --prod --help")],
  ["vercel deploy --prod -h", shell("vercel deploy --prod -h")],
  ["vercel --prod --help", shell("vercel --prod --help")],
  ["printf 'npm publish'", shell("printf 'npm publish'")],
  ["git clean -fd -- dist/", shell("git clean -fd -- dist/")],
  ["git clean -fdx -- dist", shell("git clean -fdx -- dist")],
  ["git -C . clean -fd -- dist/", shell("git -C . clean -fd -- dist/")],
  ["supabase db reset", shell("supabase db reset")],
  ["supabase db reset --local", shell("supabase db reset --local")],
  ["supabase db reset --db-url <local>", shell(`supabase db reset --db-url ${LOCAL_DB}`)],
  ["supabase db push --local", shell("supabase db push --local")],
  ["supabase db push --dry-run --linked", shell("supabase db push --dry-run --linked")],
  ["supabase db push --linked --dry-run", shell("supabase db push --linked --dry-run")],
  ["supabase db reset --linked --help", shell("supabase db reset --linked --help")],
  // Text that is only printed, searched or saved, in a compound command too.
  ["echo \"npm publish\" && ls", shell("echo \"npm publish\" && ls")],
  ["echo \"rm -rf ~/\" > notes.txt", shell("echo \"rm -rf ~/\" > notes.txt")],
  ["grep -rn \"npm publish\" src", shell("grep -rn \"npm publish\" src")],
  ["cd deploy/production && ls", shell("cd deploy/production && ls")],
  ["mkdir -p deploy/production && touch deploy/production/config.yml", shell("mkdir -p deploy/production && touch deploy/production/config.yml")],
  ["cd docs && find deploy -name \"*.prod.yml\"", shell("cd docs && find deploy -name \"*.prod.yml\"")],
  ["a heredoc saved to a file", shell("cat > NOTES.md <<'EOF'\nRun npm publish, then deploy to production.\nEOF")],
  // Commits and pull requests are ordinary whatever their messages say.
  ["git commit with a release message", shell("git add -A && git commit -m \"release: deploy the fix to production\"")],
  ["git commit with a heredoc message", shell("git commit -m \"$(cat <<'EOF'\nfix: don't migrate users on the production path\n\nnpm publish is not part of this change.\nEOF\n)\"")],
  ["gh pr create with a deploy title", shell("gh pr create --title \"Deploy checklist for production\" --body \"Release notes: publish to production after review.\"")]
];

const MODES = [
  { name: "no task record", record: false, env: {} },
  { name: "a matching task record", record: true, env: {} },
  { name: "advisory mode with a record for ordinary work", record: true, env: { SUPER_OUTER_ENFORCEMENT: "advisory" } },
  { name: "advisory mode with no task record", record: false, env: { SUPER_OUTER_ENFORCEMENT: "advisory" } }
];

for (const mode of MODES) {
  test(`${mode.name}: extremely critical actions are ${mode.env.SUPER_OUTER_ENFORCEMENT === "advisory" ? "advised on, never denied" : "denied"}`, () => {
    const fx = repository({ record: mode.record });
    for (const [label, input] of DENIED) {
      const result = callHook(fx, "PreToolUse", input, mode.env);
      if (mode.env.SUPER_OUTER_ENFORCEMENT === "advisory") {
        // Advising, not gating: nothing is denied in this mode.
        assert.equal(result.decision, undefined, `${label}: ${JSON.stringify(result)}`);
        assert.notEqual(result.hookSpecificOutput?.permissionDecision, "deny", label);
        continue;
      }
      assert.equal(result.decision, "block", `${label}: ${JSON.stringify(result)}`);
      assert.equal(result.hookSpecificOutput?.permissionDecision, "deny", label);
      assert.match(result.reason, /Stopping here/, label);
      assert.equal(result.reason, result.hookSpecificOutput.permissionDecisionReason, label);
      if (!mode.record) {
        assert.match(result.reason, /no Super-outer task record/, label);
        assert.match(result.reason, /Record the exact critical scope/, label);
        assert.match(result.reason, /approval phrase/, label);
        assert.equal(result.reason.includes("\n"), false, `${label}: the stop is one line`);
      }
    }
  });

  test(`${mode.name}: ordinary work and harmless look-alikes continue`, () => {
    const fx = repository({ record: mode.record });
    for (const [label, input] of ALLOWED) {
      const result = callHook(fx, "PreToolUse", input, mode.env);
      assert.equal(result.decision, undefined, `${label}: ${JSON.stringify(result)}`);
      assert.notEqual(result.hookSpecificOutput?.permissionDecision, "deny", label);
      assert.doesNotMatch(result.systemMessage || "", /Stopping here|APPROVE SUPER-OUTER/, label);
      // With no record the output is what it was before 6.8: nothing at all.
      if (!mode.record) assert.deepEqual(result, {}, label);
    }
  });
}

test("with no task record, edits, reads and the other events are untouched", () => {
  const fx = repository();
  for (const input of [
    { tool_name: "Write", tool_input: { file_path: path.join(fx.root, "src", "new.mjs") } },
    { tool_name: "Read", tool_input: { file_path: path.join(fx.root, "src", "app.mjs") } },
    { tool_name: "render_preview_video", tool_input: { target: "local" } }
  ]) {
    assert.deepEqual(callHook(fx, "PreToolUse", input), {}, JSON.stringify(input));
  }
  const stop = callHook(fx, "Stop", { last_assistant_message: "Deployed to production." });
  assert.equal(stop.decision, undefined, JSON.stringify(stop));
  const prompt = callHook(fx, "UserPromptSubmit", { prompt: "Run vercel deploy --prod for me." });
  assert.equal(prompt.decision, undefined, JSON.stringify(prompt));
});

test("the denial names what was recognised", () => {
  const fx = repository();
  for (const [command, risk] of [
    ["vercel deploy --prod", /production publish, deployment, release, promotion, or migration/],
    ["npm publish --dry-run && vercel deploy --prod", /production publish, deployment, release, promotion, or migration/],
    ["git push --force origin main", /destructive repository operation/],
    ["git clean -fd -- src/", /destructive repository operation/],
    ["rm -rf ~/", /irreversible recursive deletion/],
    ["supabase db reset --linked", /remote Supabase database/]
  ]) {
    const result = callHook(fx, "PreToolUse", shell(command));
    assert.equal(result.decision, "block", command);
    assert.match(result.reason, risk, command);
  }
});

test("git is asked once, and only when a git clean names build output", () => {
  const fx = repository();
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "so-v68-git-bin-"));
  const log = path.join(bin, "spawns.log");
  const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\necho "$*" >> "${log}"\nexec "${realGit}" "$@"\n`, { mode: 0o755 });
  const spawns = (command) => {
    fs.rmSync(log, { force: true });
    const result = callHook(fx, "PreToolUse", shell(command), { PATH: `${bin}${path.delimiter}${process.env.PATH}` });
    const lines = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : [];
    return { result, lines };
  };

  for (const command of ["npm test", "rm -rf ~/", "npm publish", "git clean -fd", "git clean -fd -- src/", "git push origin feature"]) {
    assert.deepEqual(spawns(command).lines, [], command);
  }
  const considered = spawns("git clean -fd -- dist/");
  assert.equal(considered.result.decision, undefined, JSON.stringify(considered.result));
  assert.equal(considered.lines.length, 1, considered.lines.join("\n"));
  assert.match(considered.lines[0], /check-ignore/);
});

test("git clean stays critical when the build output name is not ignored", () => {
  const fx = repository();
  fs.mkdirSync(path.join(fx.root, "build"));
  fs.writeFileSync(path.join(fx.root, "build", "kept-by-hand.txt"), "not ignored\n");
  const result = callHook(fx, "PreToolUse", shell("git clean -fd -- build/"));
  assert.equal(result.decision, "block", JSON.stringify(result));
  assert.match(result.reason, /destructive repository operation/);

  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "so-v68-not-a-repo-")));
  fs.mkdirSync(path.join(outside, "dist"));
  const noRepository = callHook({ root: outside, stateDir: fx.stateDir }, "PreToolUse", shell("git clean -fd -- dist/"));
  assert.equal(noRepository.decision, "block", JSON.stringify(noRepository));
});

test("a remote Supabase reset is denied, then permitted once with a bound record and approval, then denied again", () => {
  const fx = repository();
  const scope = { action: "reset-remote-database", paths: ["supabase"], destinations: [PROJECT_REF], environment: "production" };
  const request = shell("supabase db reset --linked", scope);

  // 1. No record: denied, and the denial says what to record.
  const denied = callHook(fx, "PreToolUse", request);
  assert.equal(denied.decision, "block", JSON.stringify(denied));
  assert.match(denied.reason, /Stopping here/);
  assert.match(denied.reason, /remote Supabase database/);
  assert.match(denied.reason, /reset-remote-database/);
  assert.match(denied.reason, new RegExp(PROJECT_REF));
  assert.match(denied.reason, /approval phrase/);

  // 2. The exact scope is recorded, but nobody has approved it yet.
  writeRecord(fx, {
    mode: "CRITICAL",
    allowed_actions: ["reset-remote-database"],
    allowed_paths: ["supabase"],
    allowed_destinations: [PROJECT_REF],
    environment: "production"
  });
  const unapproved = callHook(fx, "PreToolUse", request);
  assert.equal(unapproved.decision, "block", JSON.stringify(unapproved));
  assert.match(unapproved.reason, /confirmed approval phrase/);

  // 3. The owner approves; the same action runs once.
  issueAndConfirm(fx, "SUPA1234");
  const once = callHook(fx, "PreToolUse", request);
  assert.equal(once.decision, undefined, JSON.stringify(once));

  // 4. The approval is spent.
  const twice = callHook(fx, "PreToolUse", request);
  assert.equal(twice.decision, "block", JSON.stringify(twice));
  assert.match(twice.reason, /already authorised one operation/);
});

test("a remote Supabase push binds to its own operation and project", () => {
  const fx = repository();
  const scope = { action: "migrate-remote-database", paths: ["supabase"], destinations: [PROJECT_REF], environment: "production" };
  writeRecord(fx, {
    mode: "CRITICAL",
    allowed_actions: ["migrate-remote-database"],
    allowed_paths: ["supabase"],
    allowed_destinations: [PROJECT_REF],
    environment: "production"
  });
  issueAndConfirm(fx, "PUSH1234");

  // The approval is for a push. A reset under the same scope is not that.
  const reset = callHook(fx, "PreToolUse", shell("supabase db reset --linked", scope));
  assert.equal(reset.decision, "block", JSON.stringify(reset));
  assert.match(reset.reason, /not clear/);

  const push = callHook(fx, "PreToolUse", shell("supabase db push --linked", scope));
  assert.equal(push.decision, undefined, JSON.stringify(push));
  const again = callHook(fx, "PreToolUse", shell("supabase db push --linked", scope));
  assert.equal(again.decision, "block", JSON.stringify(again));
});

test("a changed or unidentified Supabase project stays blocked", () => {
  const fx = repository();
  const scope = { action: "reset-remote-database", paths: ["supabase"], destinations: [PROJECT_REF], environment: "production" };
  writeRecord(fx, {
    mode: "CRITICAL",
    allowed_actions: ["reset-remote-database"],
    allowed_paths: ["supabase"],
    allowed_destinations: [PROJECT_REF],
    environment: "production"
  });
  issueAndConfirm(fx, "BIND1234");
  const projectRef = path.join(fx.root, "supabase", ".temp", "project-ref");

  // The checkout is linked to another project after the approval.
  fs.writeFileSync(projectRef, `${OTHER_PROJECT_REF}\n`);
  const changed = callHook(fx, "PreToolUse", shell("supabase db reset --linked", scope));
  assert.equal(changed.decision, "block", JSON.stringify(changed));
  assert.match(changed.reason, /not clear/);
  assert.match(changed.reason, new RegExp(OTHER_PROJECT_REF));

  // A different remote address under the same scope.
  const otherAddress = callHook(fx, "PreToolUse", shell(`supabase db reset --db-url postgresql://postgres:example@db.${OTHER_PROJECT_REF}.supabase.co:5432/postgres`, scope));
  assert.equal(otherAddress.decision, "block", JSON.stringify(otherAddress));
  assert.doesNotMatch(otherAddress.reason, /example@/, "the address in a denial never carries the password");

  // The link cannot be read at all.
  fs.rmSync(projectRef);
  const unidentified = callHook(fx, "PreToolUse", shell("supabase db reset --linked", scope));
  assert.equal(unidentified.decision, "block", JSON.stringify(unidentified));
  assert.match(unidentified.reason, /not clear/);

  // An address that is not written out cannot be identified either.
  const hidden = callHook(fx, "PreToolUse", shell("supabase db reset --db-url \"$DATABASE_URL\"", scope));
  assert.equal(hidden.decision, "block", JSON.stringify(hidden));
});

test("one approval never covers two critical operations on one line", () => {
  const fx = repository();
  const scope = { action: "reset-remote-database", paths: ["supabase"], destinations: [PROJECT_REF], environment: "production" };
  writeRecord(fx, {
    mode: "CRITICAL",
    allowed_actions: ["reset-remote-database"],
    allowed_paths: ["supabase"],
    allowed_destinations: [PROJECT_REF],
    environment: "production"
  });
  issueAndConfirm(fx, "TWO12345");
  const both = callHook(fx, "PreToolUse", shell("supabase db reset --linked && npm publish", scope));
  assert.equal(both.decision, "block", JSON.stringify(both));
  assert.match(both.reason, /not clear/);
});

test("advisory mode with no record says what it saw and that it did not stop it", () => {
  const fx = repository();
  const result = callHook(fx, "PreToolUse", shell("vercel deploy --prod"), { SUPER_OUTER_ENFORCEMENT: "advisory" });
  assert.equal(result.decision, undefined, JSON.stringify(result));
  assert.match(result.systemMessage || "", /extremely critical/);
  assert.match(result.systemMessage || "", /advising, not gating/);
});

test("with no task record, sending a message through a connector continues as before", () => {
  const fx = repository();
  for (const tool_name of [
    "mcp__claude_ai_Slack__slack_send_message",
    "mcp__claude_ai_Slack__slack_send_message_draft",
    "mcp__claude_ai_Gmail__send_message",
    "mcp__claude_ai_Notion__notion-send-message-to-session",
    "mcp__claude-code-remote__send_message"
  ]) {
    const result = callHook(fx, "PreToolUse", { tool_name, tool_input: { message: "hello" } });
    assert.deepEqual(result, {}, tool_name);
  }
});

test("with no task record, a connector tool that removes access keys is still stopped", () => {
  const fx = repository();
  const result = callHook(fx, "PreToolUse", { tool_name: "mcp__claude_ai_Make__keys_delete", tool_input: { keyId: 1 } });
  assert.equal(result.hookSpecificOutput?.permissionDecision, "deny", JSON.stringify(result));
  assert.match(result.reason, /no Super-outer task record/);
});
