/**
 * `super-outer test -- <command>` (6.9). Super-outer runs the tests itself so
 * pass or fail never depends on what a host passes to its hooks: Codex hands
 * hooks a shortened copy of the output with no exit code. The runner streams
 * the output unchanged, keeps the real exit code and the failures in a private
 * run file, and prints a marker line at the start and the end:
 *
 *   super-outer-test run=<id> started
 *   super-outer-test run=<id> exit=<n> failed=<k> trajectory=<t>
 *
 * The hook finds the run by its id even when the end of the output was cut.
 */

import { execFileSync, spawn } from "node:child_process";
import path from "node:path";

import { contentId } from "../content-id.mjs";
import { adviceFor, baseRef, testChanges } from "./advice.mjs";
import { environmentHint, fallbackFailure, fingerprint, parseFailures, trajectory } from "./fingerprint.mjs";
import { appendHistory, currentHost, gearboxMode, indexFile, newId, readJson, repoKey, runFile, sha, updateJson, writeAtomic } from "./store.mjs";

const CAPTURE_LIMIT = 4 * 1024 * 1024;

export const MARKER = /super-outer-test run=([a-z0-9]+-[a-f0-9]{8})(?: (started)| exit=(-?\d+|signal) failed=(\d+) trajectory=([a-z]+))/g;

export function projectRoot(cwd) {
  try {
    return execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 }).trim() || cwd;
  } catch {
    return cwd;
  }
}

/** The command key groups runs of the same test command so they can be compared. */
// Runs are compared only with earlier runs of the same command, from the same
// folder, in the same agent session: two packages' "npm test" are different suites.
export const sessionId = (env = process.env) => String(env.CODEX_THREAD_ID || env.CLAUDE_CODE_SESSION_ID || env.SUPER_OUTER_SESSION_ID || "");
export const commandKey = (command, { folder = ".", session = "" } = {}) => sha(`${String(command).replace(/\s+/g, " ").trim()}\u0000${folder}\u0000${session}`).slice(0, 16);

/**
 * Record a finished run: failures, fingerprints, trajectory against the last
 * comparable run, test-file changes after a pass, and the advice line.
 */
export function recordRun({ root, command, exitCode, output, complete = true, durationMs = 0, env = process.env, id = newId(), cwd = root, content = null }) {
  const parsed = parseFailures(output);
  const failures = (exitCode !== 0 && !parsed.length ? fallbackFailure(output) : parsed).slice(0, 50);
  const fingerprints = [...new Set(failures.map((f) => fingerprint(f, root)))];
  const key = commandKey(command, { folder: path.relative(root, cwd) || ".", session: sessionId(env) });
  // A failure whose reason could not be read cannot show that the same thing broke again.
  const comparable = failures.every((f) => f.message);
  const host = currentHost(env);
  const mode = gearboxMode(env);
  let run;
  updateJson(indexFile(root, env), `index-${repoKey(root)}`, { commands: {} }, (index) => {
    const commands = index?.commands && typeof index.commands === "object" ? index.commands : {};
    const previous = commands[key] ?? null;
    const shape = trajectory({ exitCode, fingerprints, complete, previous, comparable });
    const repeatCount = shape === "repeated" ? (previous?.repeat_count ?? 0) + 1 : 0;
    run = {
      schema_version: 1,
      id,
      command: String(command).slice(0, 500),
      command_key: key,
      host,
      exit_code: exitCode,
      complete,
      duration_ms: durationMs,
      failed_count: exitCode === 0 ? 0 : Math.max(failures.length, 1),
      failures: failures.map((f, i) => ({ test: f.test.slice(0, 200), type: f.type, message: f.message.slice(0, 300), fingerprint: fingerprints[i] ?? fingerprint(f, root) })),
      fingerprints,
      trajectory: shape,
      repeat_count: repeatCount,
      environment_hint: exitCode === 0 ? null : environmentHint(output),
      test_changes: exitCode === 0 && previous && previous.exit_code !== 0 ? testChanges(root, baseRef(root)) : [],
      // The exact content the command ran on, so `super-outer stamp` counts only runs on the work as it is now.
      content_id: content,
      at: new Date().toISOString(),
    };
    run.advice = adviceFor(run, { mode, host });
    commands[key] = { last_run_id: id, exit_code: exitCode, complete, fingerprints, repeat_count: repeatCount, at: run.at };
    const entries = Object.entries(commands).sort((a, b) => String(b[1].at).localeCompare(String(a[1].at))).slice(0, 50);
    return { schema_version: 1, commands: Object.fromEntries(entries) };
  }, env);
  writeAtomic(runFile(root, id, env), run);
  appendHistory({ kind: "test_run", repo: repoKey(root), host, mode, command_key: key, exit_code: exitCode, failed: run.failed_count, trajectory: run.trajectory, repeat_count: run.repeat_count, environment: Boolean(run.environment_hint), test_changes: run.test_changes.length, advised: Boolean(run.advice) }, env);
  return run;
}

export function readRun(root, id, env = process.env) {
  return readJson(runFile(root, id, env), null);
}

/** Run the command, stream its output, record the result and return the exit code. */
export function runTests(args, { cwd = process.cwd(), env = process.env, stdout = process.stdout, stderr = process.stderr } = {}) {
  if (!args.length) {
    stderr.write("Use: super-outer test -- <test command>   e.g. super-outer test -- npm test\n");
    return Promise.resolve(2);
  }
  const root = projectRoot(cwd);
  const id = newId();
  const command = args.join(" ");
  // Taken before the command starts, so files it writes do not change what it is said to have run on.
  const content = contentId(root);
  // One argument is a shell command line ("pytest -q && ruff ."); several are an argument list.
  const child = args.length === 1
    ? spawn(args[0], { cwd, env, shell: true, stdio: ["inherit", "pipe", "pipe"] })
    : spawn(args[0], args.slice(1), { cwd, env, stdio: ["inherit", "pipe", "pipe"] });
  stdout.write(`super-outer-test run=${id} started\n`);
  const chunks = [];
  let captured = 0;
  let truncated = false;
  const keep = (chunk) => {
    if (captured < CAPTURE_LIMIT) {
      chunks.push(chunk);
      captured += chunk.length;
    } else truncated = true;
  };
  child.stdout.on("data", (chunk) => { stdout.write(chunk); keep(chunk); });
  child.stderr.on("data", (chunk) => { stderr.write(chunk); keep(chunk); });
  const started = Date.now();
  return new Promise((resolve) => {
    let settled = false;
    const finish = (exitCode, spawnError) => {
      if (settled) return;
      settled = true;
      let output = Buffer.concat(chunks).toString("utf8");
      if (spawnError) output += `\n${spawnError.message}\n`;
      // When the capture limit was reached the failure list may be incomplete; the exit code is still real.
      const run = recordRun({ root, command, exitCode, output, complete: !truncated, durationMs: Date.now() - started, env, id, cwd, content });
      stdout.write(`\nsuper-outer-test run=${id} exit=${exitCode} failed=${run.failed_count} trajectory=${run.trajectory}\n`);
      if (run.advice) stdout.write(`${run.advice}\n`);
      resolve(exitCode);
    };
    child.on("error", (error) => finish(127, error));
    child.on("close", (code, signal) => finish(code ?? (signal ? 128 + 15 : 1)));
  });
}
