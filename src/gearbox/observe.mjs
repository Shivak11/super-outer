/**
 * The after-tool observer (6.9). Hosts hand hooks different shapes: Claude
 * Code gives tool-specific objects, Codex 0.169 a shortened output string with
 * no exit code. The observer does not trust any of them for pass or fail. It
 * looks only for the runner's marker lines:
 *
 * - start and end markers both visible: the agent already saw the result and
 *   any advice, so the observer stays silent;
 * - only the start marker visible (the end was cut off): it reads the run file
 *   by id and repeats the advice, so a shortened output cannot hide it;
 * - a plain test command with no marker: once per session it suggests running
 *   tests through the runner.
 *
 * It never blocks, never throws, and never calls the network.
 */

import path from "node:path";

import { readRun } from "./runner.mjs";
import { gearboxDir, gearboxMode, sha, updateJson } from "./store.mjs";

const START = /super-outer-test run=([a-z0-9]+-[a-f0-9]{8}) started/g;
const END = /super-outer-test run=([a-z0-9]+-[a-f0-9]{8}) exit=/g;
const TEST_COMMAND = /(?:^|[;&|(]\s*|\s)(?:pytest|py\.test|python3? -m (?:pytest|unittest)|node --test|(?:npm|pnpm|yarn|bun)(?: run)? test\b|npx (?:jest|vitest)|jest|vitest|go test|cargo test|swift test|xcodebuild (?:\S+ )*test\b|gradle(?:w)? test|\.\/gradlew test|mvn test|rspec|phpunit)\b/;

const ids = (text, pattern) => new Set([...String(text).matchAll(pattern)].map((m) => m[1]));

/** Tool calls in a hook payload, whatever the host: [{ command, text }]. */
export function toolCalls(input) {
  const calls = Array.isArray(input?.tool_calls) ? input.tool_calls : [input];
  return calls.map((call) => {
    const toolInput = call?.tool_input ?? call?.input ?? {};
    const command = typeof toolInput === "string" ? toolInput : (toolInput?.command ?? toolInput?.cmd ?? "");
    // The whole call is searched, whatever the host names its output field
    // (tool_response, output, result...). JSON escapes leave the markers intact.
    let text;
    try {
      text = JSON.stringify(call ?? "");
    } catch {
      text = "";
    }
    return { command: Array.isArray(command) ? command.join(" ") : String(command ?? ""), text };
  });
}

export function observe(input, { root, env = process.env } = {}) {
  const mode = gearboxMode(env);
  if (mode === "off") return null;
  const lines = [];
  for (const call of toolCalls(input)) {
    const visible = `${call.command}\n${call.text}`;
    const started = ids(visible, START);
    const ended = ids(visible, END);
    for (const id of started) {
      if (ended.has(id)) continue;
      const run = readRun(root, id, env);
      if (run?.advice) lines.push(run.advice);
      else if (run && run.exit_code !== 0) lines.push(`Super-outer: the test output was cut short; the run actually ended with exit code ${run.exit_code} and ${run.failed_count} failing (run ${id}).`);
    }
    if (!started.size && !/super-outer(?:\.mjs)? test\b/.test(call.command) && TEST_COMMAND.test(call.command)) {
      const nudge = onceForSession(input, "runner-nudge", env);
      if (nudge) lines.push("Super-outer: run tests as `super-outer test -- <command>` so a repeated failure is noticed even when the output is cut short.");
    }
  }
  return lines.length ? [...new Set(lines)].join("\n") : null;
}

function onceForSession(input, name, env) {
  const session = String(input?.session_id ?? input?.sessionId ?? env.CODEX_THREAD_ID ?? "");
  if (!session) return false;
  const file = path.join(gearboxDir(env), "sessions", `${sha(session).slice(0, 16)}.json`);
  let first = false;
  try {
    updateJson(file, `session-${sha(session).slice(0, 16)}`, {}, (state) => {
      const shown = Array.isArray(state?.shown) ? state.shown : [];
      first = !shown.includes(name);
      return { shown: first ? [...shown, name] : shown, at: Date.now() };
    }, env);
  } catch {
    return false;
  }
  return first;
}
