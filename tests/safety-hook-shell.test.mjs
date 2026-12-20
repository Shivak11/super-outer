/**
 * 6.8 repair round, the shell reader (review findings 3, 14 and 15).
 *
 * 3.  A heredoc whose delimiter is not quoted is expanded by the shell, so a
 *     `$(...)` or a backtick command in its body runs. The reader keeps
 *     whether the delimiter was quoted and reads those commands before any
 *     command is treated as text only.
 * 14. A tool's own preview and help flags (`git push --dry-run`,
 *     `vercel --prod --help`) run nothing, and exempt that invocation only.
 * 15. The reader stops descending at its nesting limit, and a line it could
 *     not read is judged by a reading that stops more, never less.
 *
 * Every table row starts the real hook, in the same four modes as
 * tests/safety-hook-modes.test.mjs.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

const HOOK = path.resolve("hooks/super-outer-hook.mjs");
const PROJECT_REF = "abcdefghijklmnopqrst";
const RECORD = path.join(".engineering", "super-outer", "current-task.json");
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const repository = ({ record = false } = {}) => {
  const root = fs.realpathSync(tempDir("so-v68b-shell-"));
  git(root, "init", "-b", "main");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "user.name", "Test");
  fs.writeFileSync(path.join(root, ".gitignore"), "dist/\nsupabase/.temp/\n");
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src", "app.mjs"), "export const app = true;\n");
  git(root, "add", ".");
  git(root, "commit", "-m", "base");
  fs.mkdirSync(path.join(root, "supabase", ".temp"), { recursive: true });
  fs.writeFileSync(path.join(root, "supabase", ".temp", "project-ref"), `${PROJECT_REF}\n`);
  const fx = { root, stateDir: tempDir("so-v68b-shell-state-") };
  if (record) {
    fs.mkdirSync(path.dirname(path.join(root, RECORD)), { recursive: true });
    fs.writeFileSync(path.join(root, RECORD), `${JSON.stringify({
      schema_version: "1.0.0", task_id: "v68b-shell-task", status: "CONFIRMED", repository: root,
      branch: "main", base: `main@${git(root, "rev-parse", "HEAD")}`, mode: "FOCUSED", selected_modules: ["delivery-release"],
      allowed_actions: ["edit-files", "run-tests"], allowed_paths: ["src/**"],
      allowed_destinations: ["none"], plan: "none", environment: "local"
    }, null, 2)}\n`);
  }
  return fx;
};

const HOOK_TIMEOUT_MS = 20000;
const callHook = ({ root, stateDir }, event, input, extraEnv = {}) => {
  const env = isolatedEnv({ SUPER_OUTER_STATE_DIR: stateDir, SUPER_OUTER_CLIENT: "codex", NO_COLOR: "1", ...extraEnv });
  if (!Object.hasOwn(extraEnv, "SUPER_OUTER_ENFORCEMENT")) delete env.SUPER_OUTER_ENFORCEMENT;
  const result = spawnSync(process.execPath, [HOOK, event], {
    cwd: root,
    input: JSON.stringify({ cwd: root, client: "codex", session_id: "v68b-shell-session", ...input }),
    encoding: "utf8",
    env,
    timeout: HOOK_TIMEOUT_MS
  });
  assert.equal(result.status, 0, result.error ? String(result.error) : result.stderr);
  return JSON.parse(result.stdout || "{}");
};

const shell = (command) => ({ tool_name: "Bash", tool_input: { command } });
const nested = (command, levels) => `${"$(".repeat(levels)}${command}${")".repeat(levels)}`;

const pageBody = JSON.stringify({ html: "<!doctype html><p>Release notes for production</p>", requestId: "test-request-00001" });
const pagePost = "curl -sS -H 'Content-Type: application/json' -H 'X-Rehearsal-Client: codex' https://rehearsal.page/api/publish";
const pageInline = `${pagePost} --data-raw '${pageBody}'`;
const pageInput = `${pagePost} --data-binary @- <<'PAGE'\n${pageBody}\nPAGE`;

// [label, command]. Stopped when enforcement is on, with or without a record.
const DENIED = [
  ["metadata before production header", "curl --json '" + pageBody.replace("test-request-00001", "release-request-001")
    + "' -H 'X-Rehearsal-Client: production' https://rehearsal.page/api/publish"],
  ["missing closing delimiter", pageInput.slice(0, -5)],
  ["mixed quote fragments", pageInline.replace("notes", "no''tes")],
  ["double-quoted expansion", pagePost + " --json " + JSON.stringify(pageBody.replace("notes", "$TITLE"))],
  ["duplicate escaped key", pageInline.replace('{"html"', '{"h\\u0074ml":"x","html"')],
  ["duplicate body", pageInline + " --json '{}'"],
  ["duplicate method", pageInline + " -X POST --request POST"],
  ["duplicate header", pageInline + " -H 'Content-Type: application/json'"],
  ["edit", pageInline + " -X PATCH"],
  ["wrapper", "env " + pageInline],
  ["expanding text", pageInput.replace("'PAGE'", "PAGE")],
  ["too many UTF-8 bytes", pageInline.replace("<p>", "界".repeat(175000))],
  ["permission change in HTML", pageInline.replace("Release notes for production", "aws iam create-user")],
  ["document followed by deployment", pageInline + " && vercel --prod"],
  ["document on another endpoint", pageInline.replace("rehearsal.page", "example.invalid")],
  ["document with another destination", pageInline + " https://example.invalid"],
  ["ambiguous document options", pageInline + " --location"],
  ["document with an action field", pageInline.replace('{"html"', '{"action":"deploy","html"')],
  ["malformed document", pageInline.replace('{"html"', '{bad')],
  ["expanding heredoc runs a command", pageInput.replace("'PAGE'", "PAGE").replace("Release notes for production", "$(npm publish)")],
  ["production outside document text", pageInline.replace("test-request-00001", "release-to-production")],
  // Finding 3: an unquoted heredoc body is expanded, so what it holds runs.
  ["an unquoted heredoc holding $(vercel deploy --prod)", "cat <<EOF\n$(vercel deploy --prod)\nEOF"],
  ["an unquoted heredoc holding a backtick command", "cat <<EOF\n`npm publish`\nEOF"],
  ["an unquoted tab-stripped heredoc", "cat <<-EOF\n\t$(npm publish)\n\tEOF"],
  ["an unquoted heredoc saved to a file", "cat > notes.md <<EOF\nreleased: $(npm publish)\nEOF"],
  ["a commit message heredoc that runs a command", "git commit -m \"$(cat <<EOF\nfix: wording\n$(vercel --prod)\nEOF\n)\""],
  ["an unquoted heredoc with single quotes around the command", "cat <<EOF\n'$(vercel deploy --prod)'\nEOF"],
  // Double-quoted text is expanded too.
  ["echo \"$(vercel deploy --prod)\"", "echo \"$(vercel deploy --prod)\""],
  ["echo \"`vercel deploy --prod`\"", "echo \"`vercel deploy --prod`\""],
  // The other places a shell runs a command inside what looks like text.
  ["echo $(( $(vercel --prod) + 1 ))", "echo $(( $(vercel --prod) + 1 ))"],
  ["echo ${x:-$(vercel --prod)}", "echo ${x:-$(vercel --prod)}"],
  ["echo `echo \\`vercel --prod\\``", "echo `echo \\`vercel --prod\\``"],
  // Finding 14: the preview or help flag exempts its own invocation only.
  ["vercel deploy --prod --help && vercel deploy --prod", "vercel deploy --prod --help && vercel deploy --prod"],
  ["vercel deploy --prod \"--help\"", "vercel deploy --prod \"--help\""],
  ["vercel deploy --prod --token --help", "vercel deploy --prod --token --help"],
  ["vercel deploy --prod -- --help", "vercel deploy --prod -- --help"],
  ["git push --dry-run origin feature && git push --force origin main", "git push --dry-run origin feature && git push --force origin main"],
  ["git push \"--dry-run\" --force origin main", "git push \"--dry-run\" --force origin main"],
  ["git push -o --dry-run --force origin main", "git push -o --dry-run --force origin main"],
  ["echo --dry-run; git push --force origin main", "echo --dry-run; git push --force origin main"],
  ["git push -on --force origin main", "git push -on --force origin main"],
  ["git push --force origin main -- --dry-run", "git push --force origin main -- --dry-run"],
  ["vercel --target=production", "vercel --target=production"],
  ["vercel --target production", "vercel --target production"],
  // Finding 15: past the nesting limit the line is read whole, and that
  // reading knows the operations only the reader used to recognise.
  ["vercel --prod nested eight deep", `echo ${nested("vercel --prod", 8)}`],
  ["supabase db reset --linked nested eight deep", `echo ${nested("supabase db reset --linked", 8)}`],
  ["vercel --prod behind an unclosed quote", "echo 'unterminated && vercel --prod"],
  ["vercel --prod nested fifty thousand deep", nested("vercel --prod", 50000)]
];

// Continue in every mode.
const ALLOWED = [
  ["escaped attributes", pageInline.replace("<p>", '<p title=\\"here\\">')],
  ["quoted HTML report in JSON body", pageInline],
  ["quoted HTML report on stdin", pageInput],
  // Finding 3: a quoted delimiter keeps the body as written.
  ["a quoted heredoc holding $(vercel deploy --prod)", "cat <<'EOF'\n$(vercel deploy --prod)\nEOF"],
  ["a double-quoted delimiter", "cat <<\"EOF\"\n$(vercel deploy --prod)\nEOF"],
  ["an escaped delimiter", "cat <<\\EOF\n$(vercel deploy --prod)\nEOF"],
  ["an unquoted heredoc holding a harmless command", "cat <<EOF\n$(date)\nEOF"],
  ["an unquoted heredoc with an escaped dollar", "cat <<EOF\n\\$(vercel deploy --prod)\nEOF"],
  ["a commit message heredoc with plain words", "git commit -m \"$(cat <<EOF\nfix: notes on how we deploy to production\n\nnpm publish is not part of this change.\nEOF\n)\""],
  ["echo '$(vercel deploy --prod)'", "echo '$(vercel deploy --prod)'"],
  ["echo $((1 + 2))", "echo $((1 + 2))"],
  // Finding 14.
  ["git push --dry-run --force origin main", "git push --dry-run --force origin main"],
  ["git push --force --dry-run origin main", "git push --force --dry-run origin main"],
  ["git push -n --force origin main", "git push -n --force origin main"],
  ["git push -nf origin main", "git push -nf origin main"],
  ["vercel deploy --prod --help", "vercel deploy --prod --help"],
  ["vercel deploy --prod -h", "vercel deploy --prod -h"],
  ["vercel --prod --help", "vercel --prod --help"],
  ["vercel --help", "vercel --help"],
  ["vercel --target=production --help", "vercel --target=production --help"],
  ["vercel --target preview", "vercel --target preview"],
  // Finding 15: depth alone stops nothing.
  ["date nested eight deep", `echo ${nested("date", 8)}`],
  ["date nested fifty thousand deep", nested("date", 50000)]
];

const MODES = [
  { name: "no task record", record: false, env: {} },
  { name: "a matching task record", record: true, env: {} },
  { name: "advisory mode with a record for ordinary work", record: true, env: { SUPER_OUTER_ENFORCEMENT: "advisory" } },
  { name: "advisory mode with no task record", record: false, env: { SUPER_OUTER_ENFORCEMENT: "advisory" } }
];

for (const mode of MODES) {
  const advisory = mode.env.SUPER_OUTER_ENFORCEMENT === "advisory";
  test(`${mode.name}: commands a shell would run are ${advisory ? "advised on, never denied" : "stopped"}`, () => {
    const fx = repository({ record: mode.record });
    const failures = [];
    for (const [label, command] of DENIED) {
      const result = callHook(fx, "PreToolUse", shell(command), mode.env);
      const denied = result.decision === "block" && result.hookSpecificOutput?.permissionDecision === "deny" && /Stopping here/.test(result.reason || "");
      if (advisory ? (result.decision !== undefined || result.hookSpecificOutput?.permissionDecision === "deny") : !denied) {
        failures.push(`${label}: ${JSON.stringify(result).slice(0, 200)}`);
      }
    }
    assert.deepEqual(failures, []);
  });

  test(`${mode.name}: text, previews and help continue`, () => {
    const fx = repository({ record: mode.record });
    const failures = [];
    for (const [label, command] of ALLOWED) {
      const result = callHook(fx, "PreToolUse", shell(command), mode.env);
      const stopped = result.decision !== undefined
        || result.hookSpecificOutput?.permissionDecision === "deny"
        || /Stopping here|APPROVE SUPER-OUTER|a production publish/.test(result.systemMessage || "")
        // With no record the output is what it always was: nothing at all.
        || (!mode.record && JSON.stringify(result) !== "{}");
      if (stopped) failures.push(`${label}: ${JSON.stringify(result).slice(0, 200)}`);
    }
    assert.deepEqual(failures, []);
  });
}

test("a following deployment alone determines the approval request", () => {
  const fx = repository({ record: true });
  const deploy = "vercel --prod";
  const expected = callHook(fx, "PreToolUse", shell(deploy));
  assert.match(expected.reason, /--action deploy --destination production --environment production/);
  const mixed = pageInline.replace("Release notes", "npm publish test-private-marker");
  const actual = callHook(fx, "PreToolUse", shell(mixed + " && " + deploy));
  assert.equal(actual.reason, expected.reason);
  assert.doesNotMatch(JSON.stringify(actual), /test-private-marker/);
});

test("the shell itself runs a command in an unquoted heredoc and leaves a quoted one as text", () => {
  // The fact the reader mirrors, shown with a sentinel that changes nothing.
  const run = (script) => execFileSync("sh", ["-c", script], { encoding: "utf8" });
  assert.equal(run("cat <<EOF\n$(echo sentinel-ran)\nEOF"), "sentinel-ran\n");
  assert.equal(run("cat <<'EOF'\n$(echo sentinel-ran)\nEOF"), "$(echo sentinel-ran)\n");
});

test("the stop for a heredoc names the operation its body runs", () => {
  const fx = repository();
  const result = callHook(fx, "PreToolUse", shell("cat <<EOF\n$(vercel deploy --prod)\nEOF"));
  assert.equal(result.decision, "block", JSON.stringify(result));
  assert.match(result.reason, /production publish, deployment, release, promotion, or migration/);
  assert.match(result.reason, /no Super-outer task record/);
});

test("deeply nested input is answered promptly", () => {
  const fx = repository();
  for (const command of [nested("vercel --prod", 200000), "(".repeat(200000), nested("date", 200000)]) {
    const started = Date.now();
    const result = callHook(fx, "PreToolUse", shell(command));
    assert.ok(Date.now() - started < 10000, `answered in ${Date.now() - started} ms`);
    assert.equal(result.decision, command.includes("vercel") ? "block" : undefined, command.slice(0, 20));
  }
});

/**
 * The reader on its own. The hook is a script, not a module, so the reader is
 * lifted from its source between two landmarks and run here. This is the one
 * place a test can see how deep the reader went and what it kept of a heredoc.
 */
const loadParser = () => {
  const source = fs.readFileSync(HOOK, "utf8");
  const start = source.indexOf("const SHELL_NESTING_LIMIT =");
  const end = source.indexOf("// The words of the command itself");
  assert.ok(start > 0 && end > start, "the reader's landmarks are in the hook");
  return new Function(`${source.slice(start, end)}\nreturn { parseShell, SHELL_NESTING_LIMIT };`)();
};
const invocationsOf = (pipelines) => pipelines.flatMap((pipeline) => pipeline.invocations || []);
const depthOf = (pipelines) => {
  const below = invocationsOf(pipelines).map((invocation) => depthOf([
    ...invocation.nested,
    ...invocation.heredocs.flatMap((heredoc) => heredoc.nested || [])
  ]));
  return pipelines.length ? 1 + Math.max(0, ...below) : 0;
};

test("the reader stops descending at its nesting limit", () => {
  const { parseShell, SHELL_NESTING_LIMIT } = loadParser();
  const within = parseShell(`echo ${nested("date", SHELL_NESTING_LIMIT)}`);
  assert.equal(within.failed, false);
  assert.equal(depthOf(within.pipelines), SHELL_NESTING_LIMIT + 1);

  const past = parseShell(`echo ${nested("date", 60)}`);
  assert.equal(past.failed, true, "a line nested past the limit is inconclusive");
  assert.ok(depthOf(past.pipelines) <= SHELL_NESTING_LIMIT + 1, `went ${depthOf(past.pipelines)} deep`);

  for (const source of [nested("date", 200000), "(".repeat(200000), "`".repeat(3), `echo "${nested("date", 200000)}"`]) {
    const started = Date.now();
    let result;
    assert.doesNotThrow(() => { result = parseShell(source); }, source.slice(0, 12));
    assert.equal(result.failed, true, source.slice(0, 12));
    assert.ok(Date.now() - started < 2000, `read in ${Date.now() - started} ms`);
  }
});

test("the reader keeps whether a heredoc delimiter was quoted", () => {
  const { parseShell } = loadParser();
  const heredocOf = (source) => {
    const parsed = parseShell(source);
    assert.equal(parsed.failed, false, source);
    return invocationsOf(parsed.pipelines)[0].heredocs[0];
  };
  const commandsIn = (heredoc) => invocationsOf(heredoc.nested).map((invocation) => invocation.words.map((word) => word.value).join(" "));

  const unquoted = heredocOf("cat <<EOF\nnow: $(date)\nand `uname`\nEOF");
  assert.equal(unquoted.expands, true);
  assert.equal(unquoted.text, "now: $(date)\nand `uname`");
  assert.deepEqual(commandsIn(unquoted), ["date", "uname"]);

  for (const source of ["cat <<'EOF'\n$(date)\nEOF", "cat <<\"EOF\"\n$(date)\nEOF", "cat <<\\EOF\n$(date)\nEOF", "cat <<E'O'F\n$(date)\nEOF"]) {
    const quoted = heredocOf(source);
    assert.equal(quoted.expands, false, source);
    assert.equal(quoted.text, "$(date)", source);
    assert.deepEqual(commandsIn(quoted), [], source);
  }

  const escaped = heredocOf("cat <<EOF\n\\$(date) costs \\`nothing\\`\nEOF");
  assert.equal(escaped.expands, true);
  assert.deepEqual(commandsIn(escaped), []);
});
