/**
 * What a healthy Super-outer hook answers, per host and per event (6.8, C9).
 *
 * A check that only asks "did it print JSON" passes a hook that prints nothing
 * useful. So each event has a named expectation:
 *
 *   route     a material request: the route line, and the one-time receipt
 *   quiet     a typo fix: valid JSON and no route
 *   silent    healthy when it prints nothing at all (SessionStart with nothing
 *             due, PostToolUse, Claude Code's PostToolBatch and PostToolUseFailure)
 *   allow     an ordinary read is not refused
 *   no-block  a plain stop is not blocked
 *
 * The SessionStart and UserPromptSubmit payloads are the ones Claude Code
 * 2.1.332 and Codex CLI 0.169.0 really sent to a recording hook in a throwaway
 * profile on 29 November 2026 ("recorded"). No tool turn can be recorded
 * without a model, so the tool and stop payloads follow each host's documented
 * fields ("constructed"). {{PROJECT}}, {{HOME}} and {{SESSION}} are filled in
 * at replay time.
 *
 * The payload comes from here; the command does not. Each case is run with the
 * runtime, the file and the event argument that the installed host
 * registration names for that event, so a registration wired to the wrong
 * event, or to another file, fails the replay instead of being papered over.
 * An answer that stops the host (`continue: false`, a deny, a block decision)
 * fails every case, because none of these cases is a request to stop.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { blockingAnswer, findOnPath, MATERIAL_PROMPT, probeEnvironment, replayHook, ROUTE_LINE, splitCommand, TYPO_PROMPT } from "../src/doctor.mjs";

const claudeBase = {
  session_id: "{{SESSION}}",
  transcript_path: "{{HOME}}/.claude/projects/-project/{{SESSION}}.jsonl",
  cwd: "{{PROJECT}}",
};
const codexBase = {
  session_id: "{{SESSION}}",
  transcript_path: "{{HOME}}/.codex/sessions/2026/11/29/rollout-2026-11-29T13-14-09-{{SESSION}}.jsonl",
  cwd: "{{PROJECT}}",
};
const cursorBase = { conversation_id: "{{SESSION}}", generation_id: "{{SESSION}}-turn", workspace_roots: ["{{PROJECT}}"], cursor_version: "3.24.18" };
const read = { tool_name: "Read", tool_input: { file_path: "{{PROJECT}}/README.md" }, tool_use_id: "toolu_recorded_shape" };

const CASES = Object.freeze({
  claude: [
    { event: "SessionStart", case: "startup", expect: "silent", source: "recorded", payload: { ...claudeBase, hook_event_name: "SessionStart", source: "startup" } },
    { event: "UserPromptSubmit", case: "material", expect: "route", source: "recorded", payload: { ...claudeBase, prompt_id: "812caea7-36d0-489c-8e91-8ce0f3b637c5", permission_mode: "default", hook_event_name: "UserPromptSubmit", prompt: MATERIAL_PROMPT } },
    { event: "UserPromptSubmit", case: "typo", expect: "quiet", source: "recorded-shape", payload: { ...claudeBase, prompt_id: "812caea7-36d0-489c-8e91-8ce0f3b637c6", permission_mode: "default", hook_event_name: "UserPromptSubmit", prompt: TYPO_PROMPT } },
    { event: "PreToolUse", case: "read", expect: "allow", source: "constructed", payload: { ...claudeBase, permission_mode: "default", hook_event_name: "PreToolUse", ...read } },
    { event: "PostToolUse", case: "read", expect: "silent", source: "constructed", payload: { ...claudeBase, permission_mode: "default", hook_event_name: "PostToolUse", ...read, tool_response: { type: "text" } } },
    { event: "PostToolBatch", case: "read", expect: "silent", source: "constructed", payload: { ...claudeBase, permission_mode: "default", hook_event_name: "PostToolBatch", tool_calls: [read] } },
    { event: "PostToolUseFailure", case: "read", expect: "silent", source: "constructed", payload: { ...claudeBase, permission_mode: "default", hook_event_name: "PostToolUseFailure", ...read, error: "File does not exist." } },
    { event: "Stop", case: "plain", expect: "no-block", source: "constructed", payload: { ...claudeBase, permission_mode: "default", hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: "Done." } },
  ],
  codex: [
    { event: "SessionStart", case: "startup", expect: "silent", source: "recorded", payload: { ...codexBase, hook_event_name: "SessionStart", model: "gpt-6.1-sol", permission_mode: "bypassPermissions", source: "startup" } },
    { event: "UserPromptSubmit", case: "material", expect: "route", source: "recorded", payload: { ...codexBase, turn_id: "01a22642-eca5-7522-afb6-f9362e3c974c", hook_event_name: "UserPromptSubmit", model: "gpt-6.1-sol", permission_mode: "bypassPermissions", prompt: MATERIAL_PROMPT } },
    { event: "UserPromptSubmit", case: "typo", expect: "quiet", source: "recorded-shape", payload: { ...codexBase, turn_id: "01a22642-eca5-7522-afb6-f9362e3c974d", hook_event_name: "UserPromptSubmit", model: "gpt-6.1-sol", permission_mode: "bypassPermissions", prompt: TYPO_PROMPT } },
    { event: "PreToolUse", case: "read", expect: "allow", source: "constructed", payload: { ...codexBase, turn_id: "turn-recorded-shape", hook_event_name: "PreToolUse", model: "gpt-6.1-sol", permission_mode: "default", tool_name: "shell", tool_input: { command: "cat README.md" }, tool_use_id: "call_recorded_shape" } },
    { event: "PostToolUse", case: "read", expect: "silent", source: "constructed", payload: { ...codexBase, turn_id: "turn-recorded-shape", hook_event_name: "PostToolUse", model: "gpt-6.1-sol", permission_mode: "default", tool_name: "shell", tool_input: { command: "cat README.md" }, tool_use_id: "call_recorded_shape", tool_response: "ok" } },
    { event: "Stop", case: "plain", expect: "no-block", source: "constructed", payload: { ...codexBase, turn_id: "turn-recorded-shape", hook_event_name: "Stop", model: "gpt-6.1-sol", permission_mode: "default", stop_hook_active: false, last_assistant_message: "Done." } },
  ],
  cursor: [
    { event: "beforeSubmitPrompt", case: "material", expect: "route", source: "constructed", payload: { ...cursorBase, hook_event_name: "beforeSubmitPrompt", prompt: MATERIAL_PROMPT } },
    { event: "beforeSubmitPrompt", case: "typo", expect: "quiet", source: "constructed", payload: { ...cursorBase, hook_event_name: "beforeSubmitPrompt", prompt: TYPO_PROMPT } },
    { event: "preToolUse", case: "read", expect: "allow", source: "constructed", payload: { ...cursorBase, hook_event_name: "preToolUse", tool_name: "Read", tool_input: { file_path: "{{PROJECT}}/README.md" } } },
    { event: "afterAgentResponse", case: "plain", expect: "no-block", source: "constructed", payload: { ...cursorBase, hook_event_name: "afterAgentResponse", text: "Done." } },
    { event: "stop", case: "plain", expect: "no-block", source: "constructed", payload: { ...cursorBase, hook_event_name: "stop", status: "completed", loop_count: 0 } },
  ],
});

/** The cases for one host, each with its host name attached. */
export const contractCases = (host) => (CASES[host] ?? []).map((entry) => ({ host, ...entry }));

const contextOf = (output) => String(output?.hookSpecificOutput?.additionalContext ?? output?.additional_context ?? "");

/**
 * Whether one replay result meets the expectation. Returns `{ pass, why }`;
 * `why` is a plain reason when it fails.
 */
export const judgeReplay = (entry, result) => {
  const fail = (why) => ({ pass: false, why });
  if (result.start_error) return fail(`the hook could not be started (${result.start_error})`);
  if (result.timed_out) return fail(`it answered after ${result.elapsed_ms} ms, past the host's time limit of ${Math.round(result.deadline_ms / 1000)} s`);
  if (result.exit_code !== 0) return fail(`it stopped with exit ${result.exit_code}${result.stderr ? ` (${result.stderr})` : ""}`);
  if (!result.valid_json) return fail("it printed something that is not JSON");
  const output = result.output;
  const context = contextOf(output);
  // No case here asks the hook to stop anything, so an answer that stops the host is never healthy.
  const stopped = blockingAnswer(output);
  if (stopped) {
    const what = { route: "blocked a material request", quiet: "blocked a plain typo fix", silent: "blocked an event that should pass in silence", allow: "refused an ordinary read", "no-block": "blocked a plain stop" }[entry.expect] ?? "blocked the event";
    return fail(`it ${what}: ${stopped}`);
  }
  if (entry.expect === "route") {
    if (!context.includes(ROUTE_LINE)) return fail("it returned no route line for a material request");
    if (entry.host !== "cursor" && output?.hookSpecificOutput?.hookEventName !== entry.event) return fail("the route was not addressed to the prompt event");
    if (entry.receipt && !context.includes(`Host diagnostic receipt: ${entry.receipt}`)) return fail("the route came back without the one-time receipt");
    return { pass: true, why: null };
  }
  if (context.includes(ROUTE_LINE)) return fail(entry.expect === "quiet" ? "it routed a plain typo fix, which should stay quiet" : "it routed an event that carries no request");
  if (entry.expect === "quiet" || entry.expect === "silent") return { pass: true, why: null };
  if (entry.expect === "allow") {
    if (output?.hookSpecificOutput?.permissionDecision === "ask" || output?.permission === "ask") return fail("it made the host ask before an ordinary read");
    if (entry.host === "cursor" && output?.permission !== "allow") return fail("the Cursor bridge did not answer allow for an ordinary read");
    return { pass: true, why: null };
  }
  if (entry.expect === "no-block") {
    if (output?.followup_message) return fail("it blocked a plain stop");
    return { pass: true, why: null };
  }
  return fail(`unknown expectation: ${entry.expect}`);
};

const fill = (payload, values) => JSON.parse(Object.entries(values).reduce(
  (text, [key, value]) => text.split(`{{${key}}}`).join(JSON.stringify(value).slice(1, -1)),
  JSON.stringify(payload),
));

const pascal = (event) => event[0].toUpperCase() + event.slice(1);

/**
 * The hook commands a host has registered, one entry per command:
 * `{ event, command, runtime, script, argument, extra, timeoutMs }`.
 *
 * Claude Code and Cursor read their hook list file, so the file is the
 * registration. Codex is asked which hooks it would run (`hooks/list`), and
 * when that answer is given as `inventory` it is the registration; the plugin's
 * file is only the fallback for a replay with no Codex to ask. `script` is
 * resolved the way the host resolves it: `${CLAUDE_PLUGIN_ROOT}` is the plugin
 * folder, and a relative Cursor path starts at the folder holding hooks.json.
 */
export const registeredHooks = ({ host, manifest, inventory }) => {
  const entries = [];
  const add = (event, command, seconds, base) => {
    const [runtime = "", script = "", argument = "", ...extra] = splitCommand(command);
    entries.push({
      event, command, runtime, argument, extra,
      script: script ? path.resolve(base, script.replaceAll("${CLAUDE_PLUGIN_ROOT}", base)) : "",
      timeoutMs: Number.isFinite(seconds) ? seconds * 1000 : 10_000,
    });
  };
  const pluginRoot = path.dirname(path.dirname(manifest));
  if (host === "codex" && Array.isArray(inventory)) {
    for (const hook of inventory) {
      if (typeof hook?.command === "string" && typeof hook.eventName === "string") add(pascal(hook.eventName), hook.command, hook.timeoutSec, pluginRoot);
    }
    return entries;
  }
  let listed = {};
  try { listed = JSON.parse(fs.readFileSync(manifest, "utf8")).hooks ?? {}; } catch { return entries; }
  for (const [event, groups] of Object.entries(listed)) {
    for (const group of Array.isArray(groups) ? groups : []) {
      if (host === "cursor") {
        if (typeof group?.command === "string") add(event, group.command, group.timeout, path.dirname(manifest));
        continue;
      }
      for (const hook of Array.isArray(group?.hooks) ? group.hooks : []) {
        if (hook?.type === "command" && typeof hook.command === "string") add(event, hook.command, hook.timeout, pluginRoot);
      }
    }
  }
  return entries;
};

const sameFile = (a, b) => {
  const real = (target) => { try { return fs.realpathSync(target); } catch { return path.resolve(target); } };
  return real(a) === real(b);
};

/**
 * Replays every case for the hosts given and judges each answer.
 * `hosts[name]` gives `hookFile` (the installed file the host must run) and
 * `manifest` (the hook list the host reads). Codex may also give
 * `registrations`: the hooks Codex itself listed. Cursor also gives
 * `runtimeRoot` (where its copy of the shared hook lives) and `home`.
 *
 * Each case is run exactly as the host registered it: the runtime, the file
 * and the event argument all come from the registration, never from the case.
 * Each case runs in a fresh session and a fresh project folder under `scratch`.
 */
export const replayContract = ({ hosts, env = process.env, scratch }) => {
  const results = [];
  for (const [host, target] of Object.entries(hosts)) {
    const registered = registeredHooks({ host, manifest: target.manifest, inventory: target.registrations });
    for (const entry of contractCases(host)) {
      const id = crypto.randomBytes(6).toString("hex");
      const project = path.join(scratch, `replay-${host}-${id}`);
      fs.mkdirSync(project, { recursive: true });
      const home = target.home ?? path.join(scratch, "home");
      const receipt = entry.expect === "route" ? crypto.randomBytes(16).toString("hex") : null;
      const row = { host, event: entry.event, case: entry.case, expect: entry.expect, source: entry.source, hook_file: target.hookFile };
      const forEvent = registered.filter((hook) => hook.event === entry.event);
      const hook = forEvent[0];
      // What is wrong with the registration itself. It is still run when it can be, so the report shows what it does.
      let wiring = null;
      if (!hook) wiring = `the installed copy registers no hook for ${entry.event}`;
      else if (forEvent.length > 1) wiring = `the hook for ${entry.event} is registered ${forEvent.length} times, so it would run ${forEvent.length} times`;
      else if (hook.argument !== entry.event) wiring = `the hook registered for ${entry.event} is told it is handling "${hook.argument || "nothing"}", so it would answer the wrong event`;
      else if (!hook.script || !sameFile(hook.script, target.hookFile)) wiring = `the hook registered for ${entry.event} runs ${hook.script || "no file"}, not the installed hook ${target.hookFile}`;
      const runtime = hook ? (path.isAbsolute(hook.runtime) ? (fs.existsSync(hook.runtime) ? hook.runtime : null) : findOnPath(hook.runtime, env)) : null;
      if (hook && !runtime && !wiring) wiring = `the hook registered for ${entry.event} is started by ${hook.runtime || "nothing"}, which was not found`;
      if (!hook || !runtime || !hook.script) {
        results.push({ ...row, pass: false, why: wiring, registered_command: hook?.command ?? null, registered_argument: hook?.argument ?? null, elapsed_ms: 0, deadline_ms: hook?.timeoutMs ?? 0, printed: "nothing" });
        continue;
      }
      const payload = fill(entry.payload, { PROJECT: project, HOME: home, SESSION: `replay-${id}` });
      const result = replayHook({
        runtime,
        file: hook.script,
        event: hook.argument,
        extraArguments: hook.extra,
        payload,
        cwd: project,
        deadlineMs: hook.timeoutMs,
        env: probeEnvironment(env, scratch, {
          SUPER_OUTER_INSTALL_HOME: home,
          ...(host === "cursor" ? { HOME: home, SUPER_OUTER_CURSOR_RUNTIME: target.runtimeRoot } : { SUPER_OUTER_CLIENT: host }),
          ...(receipt ? { SUPER_OUTER_ROUTE_RECEIPT: receipt, SUPER_OUTER_HOOK_PROBE_FILE: path.join(scratch, `probe-${id}.jsonl`) } : {}),
        }),
      });
      const verdict = wiring ? { pass: false, why: wiring } : judgeReplay({ ...entry, receipt }, result);
      results.push({
        ...row,
        pass: verdict.pass,
        why: verdict.why,
        registered_command: hook.command,
        registered_argument: hook.argument,
        elapsed_ms: result.elapsed_ms,
        deadline_ms: result.deadline_ms,
        printed: result.stdout.trim() === "" ? "nothing" : "json",
        ...(receipt ? { receipt_returned: contextOf(result.output).includes(`Host diagnostic receipt: ${receipt}`) } : {}),
      });
    }
  }
  return results;
};
