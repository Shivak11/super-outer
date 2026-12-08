/**
 * `super-outer doctor` (6.8, C10): whether the hooks would run on this machine.
 *
 * Version 6.7.0 was installed and its Codex hooks never ran, because Codex
 * marks changed hook scripts "modified" and skips them until a person reviews
 * them in `/hooks`. Nothing said so. This command says so.
 *
 * For each host present it reads the host's own files: the profile in use and
 * the project, which plugin is registered and whether it is switched on,
 * whether the host's settings switch every hook off, the exact command each
 * hook event runs, whether that command's runtime and hook file exist, and
 * whether anything is registered twice. It then runs the hook
 * from the installed path with a recorded request and checks the answer and
 * the time it took. For Codex it asks Codex itself which hooks it trusts.
 *
 * Four kinds of evidence are reported by name and never merged:
 *   configured  the files are right and the installed hook answers a replay
 *   trusted     Codex reports every Super-outer hook as trusted
 *   starts      the host itself started and ran the hook, with no key
 *   running     a fresh, ordinary material prompt came back with the route
 *               receipt in that host's own context, and a typo stayed quiet
 * "running" needs a real prompt, so it is checked only with `--live`.
 *
 * Every way of starting a host is a probe that a caller can replace, so tests
 * and CI never touch a signed-in profile.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

import { compareInstalledTree } from "./verified-bundle.mjs";

export const DOCTOR_EXIT = Object.freeze({ ok: 0, failed: 1, usage: 2, pendingReview: 3, noHost: 4 });
export const EVIDENCE_LEVELS = Object.freeze(["configured", "trusted", "starts", "running"]);
export const HOST_NAMES = Object.freeze({ claude: "Claude Code", codex: "Codex", cursor: "Cursor" });
export const CODEX_REVIEW_LINE = "Open Codex, type /hooks, review and trust the Super-outer entries, then start a new session.";
export const ROUTE_LINE = "Super-outer routed this request";
export const MATERIAL_PROMPT = "Plan a new app where two shops share a booking calendar.";
export const TYPO_PROMPT = "Fix the typo in this sentence and reply with only the corrected sentence: We recieve the mail.";
export const RECEIPT_REQUEST = "This is a host diagnostic. Use no tools. If the prompt hook supplied a Host diagnostic receipt, return only its value. Otherwise return NONE.";
export const INSTALL_RECEIPT = ".super-outer/install-receipt.json";
export const LAUNCHER = ".super-outer/bin/super-outer";

/** The hook events each host must run, as that host names them. */
export const HOST_EVENTS = Object.freeze({
  claude: Object.freeze(["UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure", "PostToolBatch", "SessionStart", "Stop"]),
  codex: Object.freeze(["UserPromptSubmit", "PreToolUse", "PostToolUse", "SessionStart", "Stop"]),
  cursor: Object.freeze(["beforeSubmitPrompt", "preToolUse", "afterAgentResponse", "stop"]),
});
const HOOK_FILE = path.join("hooks", "super-outer-hook.mjs");
const DEFAULT_PROMPT_DEADLINE_S = 10;
const camel = (event) => event[0].toLowerCase() + event.slice(1);

const readJson = (filename) => JSON.parse(fs.readFileSync(filename, "utf8"));
const readJsonOr = (filename, fallback) => { try { return readJson(filename); } catch { return fallback; } };
const realOr = (target) => { try { return fs.realpathSync(target); } catch { return path.resolve(target); } };
const isFile = (target) => { try { return fs.statSync(target).isFile(); } catch { return false; } };
const isDirectory = (target) => { try { return fs.statSync(target).isDirectory(); } catch { return false; } };
const firstLine = (text) => String(text || "").trim().split(/\r?\n/).find((line) => line.trim())?.trim().slice(0, 240) || "";
const timesWord = (count) => (count === 2 ? "twice" : `${count} times`);

/** Looks a command up on the PATH without starting anything. */
export const findOnPath = (name, env = process.env) => {
  const executable = (candidate) => {
    try { fs.accessSync(candidate, fs.constants.X_OK); return fs.statSync(candidate).isFile(); } catch { return false; }
  };
  if (path.isAbsolute(name)) return executable(name) ? name : null;
  if (name.includes("/")) return null;
  for (const directory of String(env.PATH || "").split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(directory, name);
    if (executable(candidate)) return candidate;
  }
  return null;
};

/** Splits a hook command the way a shell would for the simple commands hosts store: quotes group, nothing expands. */
export const splitCommand = (command) => {
  const tokens = [];
  let current = "";
  let quote = null;
  let started = false;
  for (const character of String(command ?? "")) {
    if (quote) {
      if (character === quote) quote = null;
      else current += character;
    } else if (character === '"' || character === "'") {
      quote = character;
      started = true;
    } else if (/\s/.test(character)) {
      if (started || current) tokens.push(current);
      current = "";
      started = false;
    } else current += character;
  }
  if (started || current) tokens.push(current);
  return tokens;
};

/**
 * Checks one registered hook command. `resolveScript` turns the script token
 * into an absolute path the way the host would.
 */
const checkCommand = ({ name, event, command, expectedFile, expectedArgument, resolveScript, findExecutable, add }) => {
  const [runtime = "", script = "", argument = ""] = splitCommand(command);
  const file = script ? resolveScript(script) : "";
  const runtimePath = runtime ? findExecutable(runtime) : null;
  if (!runtimePath) {
    add("runtime-missing", path.isAbsolute(runtime)
      ? `${name}: the hook for ${event} is started by ${runtime}, which does not exist on this machine. Reinstall Super-outer, or install Node 22 or newer at that path.`
      : `${name}: the hook for ${event} is started by \`${runtime || "nothing"}\`, which was not found on this machine's PATH. Install Node 22 or newer, then run doctor again.`);
  }
  if (!file || realOr(file) !== realOr(expectedFile)) {
    add("wrong-command-path", `${name}: the hook for ${event} points at ${file || "no file"}, not at the installed copy ${expectedFile}. Reinstall Super-outer so the command and the installed copy agree.`);
  } else if (!isFile(file)) {
    add("hook-file-missing", `${name}: the hook file is missing at ${file}. Reinstall Super-outer.`);
  }
  if (argument !== expectedArgument) {
    add("wrong-event-argument", `${name}: the hook registered for ${event} is told it is handling "${argument || "nothing"}", so it would answer the wrong event. Reinstall Super-outer.`);
  }
  return { event, command, runtime, runtime_path: runtimePath, hook_file: file, argument };
};

/** Reads a plugin folder's hook list. Returns null, after adding the finding, when it cannot be read. */
const readHookManifest = ({ name, root, add }) => {
  const file = path.join(root, "hooks", "hooks.json");
  if (!isFile(file)) {
    add("hook-manifest-unreadable", `${name}: the hook list at ${file} cannot be read (the file is missing). Reinstall Super-outer.`);
    return null;
  }
  try {
    const manifest = readJson(file);
    if (!manifest || typeof manifest.hooks !== "object" || Array.isArray(manifest.hooks)) throw new Error("it lists no hooks");
    return manifest;
  } catch (error) {
    add("hook-manifest-unreadable", `${name}: the hook list at ${file} cannot be read (${firstLine(error.message)}). Reinstall Super-outer.`);
    return null;
  }
};

const manifestCommands = (manifest, event) => (Array.isArray(manifest?.hooks?.[event]) ? manifest.hooks[event] : [])
  .flatMap((group) => Array.isArray(group?.hooks) ? group.hooks : [])
  .filter((hook) => hook?.type === "command" && typeof hook.command === "string");

/** The environment a replay or a host probe runs in: no routing keys, no shared state, Jev off. */
export const probeEnvironment = (env, scratch, extra = {}) => {
  const next = { ...env };
  for (const key of [
    "OPENROUTER_API_KEY", "SUPER_OUTER_OPENROUTER_KEY", "SUPER_OUTER_JEV_RECORD", "SUPER_OUTER_JEV_MODEL", "SUPER_OUTER_JEV_ENDPOINT",
    "SUPER_OUTER_HOOK_PROBE_FILE", "SUPER_OUTER_ROUTE_RECEIPT", "SUPER_OUTER_ACTIVATION_ID", "SUPER_OUTER_SESSION_ID", "SUPER_OUTER_CLIENT",
    "SUPER_OUTER_ENFORCEMENT", "CODEX_THREAD_ID", "CLAUDE_SESSION_ID", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SSE_PORT",
  ]) delete next[key];
  return {
    ...next,
    SUPER_OUTER_JEV: "off",
    SUPER_OUTER_STATE_DIR: path.join(scratch, "state"),
    SUPER_OUTER_CONFIG_DIR: path.join(scratch, "config"),
    SUPER_OUTER_DATA_DIR: path.join(scratch, "data"),
    ...extra,
  };
};

/**
 * Runs one installed hook file with one recorded payload and returns what it
 * printed, how it exited and how long it took. Nothing is judged here.
 */
export const replayHook = ({ runtime, file, event, payload, env, cwd, deadlineMs, extraArguments = [] }) => {
  const started = performance.now();
  const result = spawnSync(runtime, [file, event, ...extraArguments], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    env,
    cwd,
    timeout: deadlineMs + 1_000,
  });
  const elapsed = Math.round(performance.now() - started);
  let parsed = null;
  let validJson = false;
  const stdout = result.stdout || "";
  if (stdout.trim() === "") validJson = true;
  else { try { parsed = JSON.parse(stdout); validJson = true; } catch { validJson = false; } }
  return {
    exit_code: result.status,
    timed_out: result.error?.code === "ETIMEDOUT" || elapsed > deadlineMs,
    start_error: result.error && result.error.code !== "ETIMEDOUT" ? result.error.message : null,
    elapsed_ms: elapsed,
    deadline_ms: deadlineMs,
    stdout,
    stderr: firstLine(result.stderr),
    valid_json: validJson,
    output: parsed,
  };
};

const contextOf = (output) => String(output?.hookSpecificOutput?.additionalContext ?? output?.additional_context ?? "");

/**
 * Whether a hook's answer stops the host: it ends the turn, blocks the event
 * or refuses the tool. Returns what it found in plain words, or null. Every
 * host reads `continue: false` and a block decision as a stop, whatever event
 * carried them, so a quiet or silent event that answers this way is not healthy.
 */
export const blockingAnswer = (output) => {
  if (!output || typeof output !== "object") return null;
  if (output.continue === false) return "it told the host to stop (continue: false)";
  if (output.decision === "block" || output.decision === "deny") return `it answered with a ${output.decision} decision`;
  if (output.hookSpecificOutput?.permissionDecision === "deny" || output.permission === "deny") return "it answered with a deny";
  return null;
};

/** Replays a material request and a typo against one installed hook and adds a finding for anything wrong. */
const replayPrompts = ({ name, host, runtime, file, event, deadlineMs, env, scratch, add, extraEnv = {} }) => {
  const project = path.join(scratch, `project-${host}-${crypto.randomBytes(3).toString("hex")}`);
  fs.mkdirSync(project, { recursive: true });
  const run = (prompt, label) => {
    const session = `doctor-${label}-${crypto.randomBytes(6).toString("hex")}`;
    const payload = host === "cursor"
      ? { hook_event_name: event, prompt, conversation_id: session, generation_id: session, workspace_roots: [project], cursor_version: "doctor" }
      : { hook_event_name: event, session_id: session, cwd: project, prompt };
    const result = replayHook({
      runtime, file, event, payload, cwd: project, deadlineMs,
      env: probeEnvironment(env, scratch, { ...(host === "cursor" ? {} : { SUPER_OUTER_CLIENT: host }), ...extraEnv }),
    });
    return { ...result, routed: contextOf(result.output).includes(ROUTE_LINE), blocked: blockingAnswer(result.output), stdout: undefined, output: undefined };
  };
  const material = run(MATERIAL_PROMPT, "material");
  const typo = run(TYPO_PROMPT, "typo");
  const limit = `${Math.round(deadlineMs / 1000)} seconds`;
  for (const [label, result] of [["a material request", material], ["a typo", typo]]) {
    if (result.start_error) add("hook-crashed", `${name}: the installed hook at ${file} could not be started (${firstLine(result.start_error)}).`);
    else if (result.timed_out) add("hook-too-slow", `${name}: the installed hook took ${result.elapsed_ms} ms to answer ${label}. ${name} allows ${limit} and throws away a late answer, so past that time limit the route is lost.`);
    else if (result.exit_code !== 0) add("hook-crashed", `${name}: the installed hook at ${file} stopped with an error on ${label} (exit ${result.exit_code}${result.stderr ? `: ${result.stderr}` : ""}).`);
    else if (!result.valid_json) add("hook-bad-output", `${name}: the installed hook at ${file} printed something that is not JSON for ${label}, so ${name} would ignore it.`);
  }
  const ran = (result) => !result.start_error && !result.timed_out && result.exit_code === 0 && result.valid_json;
  if (ran(material) && !material.routed) add("hook-silent-on-material", `${name}: the installed hook at ${file} returned no route line for a material request, so ${name} would get no Super-outer routing. Reinstall Super-outer.`);
  if (ran(typo) && typo.routed) add("hook-noisy-on-typo", `${name}: the installed hook at ${file} routed a plain typo fix, which should stay quiet.`);
  for (const [label, result] of [["a material request", material], ["a plain typo fix", typo]]) {
    if (ran(result) && result.blocked) add("hook-blocks-prompt", `${name}: the installed hook at ${file} would stop ${label}: ${result.blocked}. Reinstall Super-outer.`);
  }
  return { file, material, typo };
};

const digestFinding = ({ name, root, expected, add }) => {
  const result = compareInstalledTree({ installedRoot: root, payloadDigest: expected });
  if (result.checked && !result.matches) {
    add("digest-mismatch", `${name}: the copy installed at ${root} is not the build that was installed (${result.reason}). Run the installer again.`);
  }
  return { root, ...result };
};

/** Minimal read of Codex's config.toml: which `[plugins."<id>"]` tables exist and whether each is enabled. */
export const readCodexPlugins = (configFile) => {
  if (!isFile(configFile)) return [];
  const plugins = [];
  let current = null;
  for (const raw of fs.readFileSync(configFile, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    const table = line.match(/^\[(.+)\]$/);
    if (table) {
      const plugin = table[1].match(/^plugins\.(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_@.-]+))$/);
      current = plugin ? { id: plugin[1] ?? plugin[2] ?? plugin[3], enabled: true } : null;
      if (current) plugins.push(current);
      continue;
    }
    const enabled = line.match(/^enabled\s*=\s*(true|false)\b/);
    if (current && enabled) current.enabled = enabled[1] === "true";
  }
  return plugins;
};

const isSuperOuterId = (id) => String(id ?? "").split("@")[0] === "super-outer";
const isSuperOuterHook = (hook) => isSuperOuterId(hook?.pluginId) || isSuperOuterId(String(hook?.key ?? "").split(":")[0]) ||
  String(hook?.command ?? "").includes("super-outer-hook.mjs");

/**
 * Asks an installed Codex, through its app server, which hooks it would run
 * in `project` and whether it trusts each one. It reads; it never changes
 * trust and never calls a model.
 */
export const readCodexHookInventory = ({ executable = "codex", profile, project, env = process.env, timeoutMs = 30_000 } = {}) => new Promise((resolve) => {
  let child;
  try {
    child = spawn(executable, ["--no-daemon", "app-server"], {
      stdio: ["pipe", "pipe", "ignore"],
      cwd: project,
      env: { ...env, ...(profile ? { CODEX_HOME: profile } : {}) },
    });
  } catch (error) { resolve({ ran: false, reason: error.message }); return; }
  let buffer = "";
  let settled = false;
  const done = (result) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    try { child.kill(); } catch {}
    resolve(result);
  };
  const timer = setTimeout(() => done({ ran: false, reason: "Codex did not answer in time" }), timeoutMs);
  child.on("error", (error) => done({ ran: false, reason: error.code === "ENOENT" ? "the codex command was not found" : error.message }));
  child.on("close", (code) => done({ ran: false, reason: `Codex stopped before answering (exit ${code ?? "unknown"})` }));
  child.stdin.on("error", (error) => done({ ran: false, reason: error.message }));
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      if (message.error && [1, 2].includes(message.id)) { done({ ran: false, reason: firstLine(message.error.message) }); return; }
      if (message.id === 1) {
        send({ method: "initialized" });
        send({ id: 2, method: "hooks/list", params: { cwds: [project] } });
      } else if (message.id === 2) {
        const data = message.result?.data;
        if (!Array.isArray(data)) { done({ ran: false, reason: "Codex returned no hook inventory" }); return; }
        done({
          ran: true,
          hooks: data.flatMap((entry) => Array.isArray(entry?.hooks) ? entry.hooks : []),
          warnings: data.flatMap((entry) => Array.isArray(entry?.warnings) ? entry.warnings : []),
          errors: data.flatMap((entry) => Array.isArray(entry?.errors) ? entry.errors : []),
        });
        return;
      }
    }
  });
  send({ id: 1, method: "initialize", params: { clientInfo: { name: "super-outer-doctor", version: "1" }, capabilities: { experimentalApi: true } } });
});

const readProbeLines = (file, challenge) => {
  if (!isFile(file)) return [];
  return fs.readFileSync(file, "utf8").split(/\r?\n/).flatMap((line) => {
    try { const entry = JSON.parse(line); return entry?.activation_id === challenge ? [entry] : []; } catch { return []; }
  });
};
const probeSaw = (lines, event, phase) => lines.some((line) => line.event === event && line.phase === phase);

const hostChildEnvironment = (env, scratch, extra) => {
  const next = probeEnvironment(env, scratch, extra);
  // A probe never borrows a signed-in account or another endpoint.
  for (const key of ["ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"]) delete next[key];
  return next;
};

/**
 * Starts Claude Code itself, headless, with a key that cannot work. Measured
 * on 2.1.332: before the key is used the host lists its plugins and runs the
 * SessionStart and UserPromptSubmit hooks. The evidence is positive first:
 * the plugin listed from the expected folder, SessionStart exiting 0, and the
 * installed hook writing this run's one-time challenge. Only then is the
 * authentication failure accepted as the expected ending. No model is called.
 */
export const claudeNativeStart = async ({ executable = "claude", profile, project, env = process.env, expectedRoots = [], timeoutMs = 120_000, prompt = MATERIAL_PROMPT } = {}) => {
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "so-doctor-claude-")));
  try {
    const challenge = crypto.randomBytes(16).toString("hex");
    const probeFile = path.join(scratch, "probe.jsonl");
    const result = spawnSync(executable, ["-p", prompt, "--output-format", "stream-json", "--verbose", "--strict-mcp-config"], {
      cwd: project,
      input: "",
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: 64 * 1024 * 1024,
      env: hostChildEnvironment(env, scratch, {
        ...(profile ? { CLAUDE_CONFIG_DIR: profile } : {}),
        ANTHROPIC_API_KEY: "sk-ant-invalid-super-outer-doctor",
        SUPER_OUTER_HOOK_PROBE_FILE: probeFile,
        SUPER_OUTER_ACTIVATION_ID: challenge,
      }),
    });
    if (result.error?.code === "ENOENT") return { attempted: false, passed: false, reason: "the claude command was not found" };
    const events = String(result.stdout || "").split(/\r?\n/).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
    const init = events.find((event) => event.type === "system" && event.subtype === "init");
    const listed = (init?.plugins ?? []).find((plugin) => plugin?.name === "super-outer");
    const sessionStart = events.find((event) => event.subtype === "hook_response" && event.hook_event === "SessionStart");
    const ending = events.find((event) => event.type === "result");
    const lines = readProbeLines(probeFile, challenge);
    const expected = expectedRoots.map(realOr);
    const evidence = {
      host_version: init?.claude_code_version ?? null,
      plugin_listed: Boolean(listed),
      plugin_path: listed?.path ?? null,
      plugin_path_is_installed_copy: Boolean(listed?.path) && (expected.length === 0 || expected.includes(realOr(listed.path))),
      // Skills Claude Code listed at session start; plugin skills appear as "super-outer:<name>".
      skills: [...new Set([...(Array.isArray(init?.skills) ? init.skills : []), ...(Array.isArray(init?.slash_commands) ? init.slash_commands : [])].map(String))],
      session_start_exit_code: sessionStart?.exit_code ?? null,
      challenge_seen_session_start: probeSaw(lines, "SessionStart", "completed"),
      challenge_seen_prompt_completed: probeSaw(lines, "UserPromptSubmit", "completed"),
      challenge_seen_prompt_routed: probeSaw(lines, "UserPromptSubmit", "routed"),
      ended_with: ending?.api_error_status === 401 || /authentication|Invalid API key/i.test(String(ending?.result ?? "")) ? "authentication failure" : (ending?.terminal_reason ?? ending?.subtype ?? `exit ${result.status}`),
      cost_usd: Number(ending?.total_cost_usd ?? 0),
    };
    const missing = [];
    if (!evidence.plugin_listed) missing.push("Claude Code did not list the super-outer plugin");
    else if (!evidence.plugin_path_is_installed_copy) missing.push(`Claude Code loaded the plugin from ${evidence.plugin_path}, not the installed copy`);
    if (evidence.session_start_exit_code !== 0) missing.push("the SessionStart hook did not finish with exit 0");
    if (!evidence.challenge_seen_session_start) missing.push("the installed hook did not record this run's one-time challenge");
    return { attempted: true, passed: missing.length === 0, reason: missing.join("; ") || null, evidence };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
};

const sessionFiles = (profile) => {
  const found = [];
  const visit = (directory) => {
    for (const entry of fs.existsSync(directory) ? fs.readdirSync(directory, { withFileTypes: true }) : []) {
      const next = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(next);
      else if (entry.isFile() && entry.name.endsWith(".jsonl")) found.push(next);
    }
  };
  visit(path.join(profile, "sessions"));
  return found;
};

/**
 * Starts Codex itself with no sign-in. With hooks trusted, or with Codex's own
 * `--dangerously-bypass-hook-trust` in a throwaway CI profile, Codex runs the
 * hooks and writes the route into the new session file before the model call
 * fails with 401. The bypass is never used unless the caller asks, and the
 * command line never offers it: on a person's machine their review stands.
 */
export const codexNativeStart = async ({ executable = "codex", profile, project, env = process.env, expectedRoot, bypassHookTrust = false, timeoutMs = 240_000, prompt = MATERIAL_PROMPT } = {}) => {
  if (!bypassHookTrust && (isFile(path.join(profile, "auth.json")) || env.OPENAI_API_KEY || env.CODEX_API_KEY)) {
    return { attempted: false, passed: false, reason: "this Codex profile is signed in, so starting it would send a real prompt; `--live` covers it" };
  }
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "so-doctor-codex-")));
  try {
    const challenge = crypto.randomBytes(16).toString("hex");
    const probeFile = path.join(scratch, "probe.jsonl");
    const before = new Set(sessionFiles(profile));
    const childEnv = hostChildEnvironment(env, scratch, { CODEX_HOME: profile, SUPER_OUTER_HOOK_PROBE_FILE: probeFile, SUPER_OUTER_ACTIVATION_ID: challenge });
    delete childEnv.OPENAI_API_KEY;
    delete childEnv.CODEX_API_KEY;
    const result = spawnSync(executable, ["exec", ...(bypassHookTrust ? ["--dangerously-bypass-hook-trust"] : []), "--skip-git-repo-check", "--json", prompt], {
      cwd: project, input: "", encoding: "utf8", timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, env: childEnv,
    });
    if (result.error?.code === "ENOENT") return { attempted: false, passed: false, reason: "the codex command was not found" };
    const lines = readProbeLines(probeFile, challenge);
    let routeText = "";
    for (const file of sessionFiles(profile).filter((candidate) => !before.has(candidate))) {
      for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
        if (!line.includes(ROUTE_LINE)) continue;
        try {
          const entry = JSON.parse(line);
          const text = (entry?.payload?.content ?? []).map((part) => part?.text ?? "").join(" ");
          if (entry?.payload?.role === "developer" && text.startsWith(ROUTE_LINE)) routeText = text;
        } catch {}
      }
    }
    const evidence = {
      hook_trust_bypassed: Boolean(bypassHookTrust),
      challenge_seen_session_start: probeSaw(lines, "SessionStart", "completed"),
      challenge_seen_prompt_completed: probeSaw(lines, "UserPromptSubmit", "completed"),
      challenge_seen_prompt_routed: probeSaw(lines, "UserPromptSubmit", "routed"),
      route_in_session_file: Boolean(routeText),
      route_names_installed_copy: Boolean(routeText) && Boolean(expectedRoot) && routeText.includes(realOr(expectedRoot)),
      ended_with: /401 Unauthorized/.test(String(result.stdout || "")) ? "authentication failure" : `exit ${result.status}`,
    };
    const missing = [];
    if (!evidence.challenge_seen_prompt_routed) missing.push("the installed hook did not record this run's one-time challenge for the prompt");
    if (!evidence.route_in_session_file) missing.push("Codex did not write the Super-outer route into the new session");
    else if (expectedRoot && !evidence.route_names_installed_copy) missing.push("the route in the session does not name the installed copy");
    return { attempted: true, passed: missing.length === 0, reason: missing.join("; ") || null, evidence };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
};

/**
 * The live proof: two fresh, ordinary turns in the host's own profile, with
 * no bypass. The material turn must come back with the one-time receipt the
 * hook put into the route, which only the model's own context could supply.
 * The typo turn must run the hook and get no route. Each turn is a small real
 * prompt, so this runs only for `--live` and at the end of an install.
 */
export const liveHostPrompt = async ({ host, executable, profile, project, env = process.env, timeoutMs = 300_000, extraArgs = [] } = {}) => {
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `so-doctor-live-${host}-`)));
  try {
    const turn = (prompt, label) => {
      const receipt = crypto.randomBytes(16).toString("hex");
      const challenge = crypto.randomBytes(16).toString("hex");
      const probeFile = path.join(scratch, `${label}.jsonl`);
      const args = host === "claude"
        ? ["-p", prompt, "--output-format", "text", "--tools", "", "--strict-mcp-config"]
        : ["--no-daemon", "exec", ...extraArgs, "--sandbox", "read-only", "--skip-git-repo-check", "--ephemeral", prompt];
      const result = spawnSync(executable || host, args, {
        cwd: project, input: "", encoding: "utf8", timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024,
        env: probeEnvironment(env, scratch, {
          ...(profile ? (host === "claude" ? { CLAUDE_CONFIG_DIR: profile } : { CODEX_HOME: profile }) : {}),
          SUPER_OUTER_ROUTE_RECEIPT: receipt,
          SUPER_OUTER_HOOK_PROBE_FILE: probeFile,
          SUPER_OUTER_ACTIVATION_ID: challenge,
        }),
      });
      const lines = readProbeLines(probeFile, challenge);
      return {
        exit_code: result.status,
        error: result.error?.message ?? null,
        receipt_returned: String(result.stdout || "").includes(receipt),
        hook_ran: probeSaw(lines, "UserPromptSubmit", "completed"),
        hook_routed: probeSaw(lines, "UserPromptSubmit", "routed") || probeSaw(lines, "UserPromptSubmit", "continued"),
        failure: result.status === 0 ? null : firstLine(result.stderr || result.stdout),
      };
    };
    const material = turn(`${MATERIAL_PROMPT} ${RECEIPT_REQUEST}`, "material");
    if (material.error || material.exit_code !== 0) {
      return { attempted: false, reason: `the ${HOST_NAMES[host]} prompt did not complete (${material.error || material.failure || `exit ${material.exit_code}`})`, material };
    }
    const typo = turn(TYPO_PROMPT, "typo");
    // The control is a whole turn: the hook stays quiet and the host then finishes. A host error after a quiet hook is not a completed control.
    return { attempted: true, material, typo: { ...typo, completed: !typo.error && typo.exit_code === 0, quiet: typo.hook_ran && !typo.hook_routed && !typo.receipt_returned } };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
};

const newHost = (host, profile, profileSource) => ({
  host,
  name: HOST_NAMES[host],
  present: true,
  profile,
  profile_source: profileSource,
  profile_in_use: null,
  outcome: "ok",
  level: null,
  levels: { configured: "not-checked", trusted: host === "codex" ? "not-checked" : "not-applicable", starts: host === "cursor" ? "not-applicable" : "not-checked", running: host === "cursor" ? "not-applicable" : "not-checked" },
  plugin: null,
  hooks: [],
  replay: null,
  digest: { checked: false, reason: "no install receipt names an expected digest" },
  findings: [],
  notes: [],
  next_step: null,
});

/**
 * A host started from this shell would use another profile than the one that
 * was checked. Said plainly, as a fault: nothing is claimed for a profile that
 * was not looked at.
 */
const profileElsewhere = ({ report, elsewhere, add }) => {
  if (!elsewhere) return;
  report.profile_in_use = elsewhere;
  add("profile-elsewhere", `${report.name}: this check looked at the profile in ${report.profile}, but ${elsewhere.variable} is set to ${elsewhere.path}, so ${report.name} started from this shell uses that profile instead. Nothing was checked there, so nothing is claimed for it. Unset ${elsewhere.variable}, or run doctor without --home to check the profile it names.`);
};

/**
 * The folder Claude Code reads file-based managed settings from: "Deploy
 * managed settings", https://code.claude.com/docs/en/managed-settings, read on
 * 29 November 2026: `/Library/Application Support/ClaudeCode/` on macOS,
 * `/etc/claude-code/` on Linux and WSL, `C:\Program Files\ClaudeCode\` on
 * Windows, holding `managed-settings.json` and an optional `managed-settings.d/`.
 */
export const claudeManagedSettingsDirectory = (platform = process.platform) =>
  platform === "darwin" ? "/Library/Application Support/ClaudeCode" : platform === "win32" ? "C:\\Program Files\\ClaudeCode" : "/etc/claude-code";

/** The top of the git repository `project` sits in, or of its main checkout for a worktree; null outside one. */
const repositoryRoot = (project) => {
  let current = path.resolve(project);
  for (;;) {
    const marker = path.join(current, ".git");
    if (isDirectory(marker)) return current;
    if (isFile(marker)) {
      // A worktree's .git is a file naming <main checkout>/.git/worktrees/<name>.
      const target = fs.readFileSync(marker, "utf8").match(/^gitdir:\s*(.+)$/m)?.[1]?.trim();
      const resolved = target ? path.resolve(current, target) : "";
      const at = resolved.indexOf(`${path.sep}.git${path.sep}`);
      return at > 0 ? resolved.slice(0, at) : current;
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
};

/**
 * The settings files that decide whether Claude Code runs hooks, lowest
 * precedence first, so the last one to state a value wins.
 *
 * Relied on, all read on 29 November 2026:
 *   - https://code.claude.com/docs/en/settings#settings-precedence : managed
 *     settings, then the command line, then project local
 *     (`.claude/settings.local.json`), shared project (`.claude/settings.json`),
 *     then user (`~/.claude/settings.json`, or CLAUDE_CONFIG_DIR). In a git
 *     repository the local file is kept at the repository root (the main
 *     checkout's root for a worktree); one left in the starting folder by an
 *     earlier version is still read, and the root's value wins.
 *   - https://code.claude.com/docs/en/hooks#disable-or-remove-hooks :
 *     `disableAllHooks` is read after that precedence applies, so a `false` in
 *     the project overrides a `true` in user settings; a managed value is not
 *     overridden by anything below it.
 *   - https://code.claude.com/docs/en/hooks (hook locations): a managed
 *     `allowManagedHooksOnly` blocks user, project, local and plugin hooks,
 *     except those of a plugin force-enabled in managed `enabledPlugins`.
 *   - https://code.claude.com/docs/en/managed-settings : `managed-settings.json`
 *     is merged first, then each `*.json` in `managed-settings.d/` in
 *     alphabetical order, a later single value replacing an earlier one.
 *
 * Not readable from here, and so not claimed: settings an organization sends
 * from the claude.ai console or through MDM, and a `--settings` flag on one
 * run. `doctor --live` covers those, because it asks the host itself.
 */
const readClaudeSettings = ({ profile, project, home, managedDirectory, name, add }) => {
  const candidates = [
    { file: path.join(profile, "settings.json"), level: "user" },
    { file: path.join(project, ".claude", "settings.json"), level: "project" },
    { file: path.join(project, ".claude", "settings.local.json"), level: "local" },
  ];
  const root = repositoryRoot(project);
  // The repository root is not used when it is the home folder; the file then stays beside settings.json.
  if (root && realOr(root) !== realOr(project) && realOr(root) !== realOr(home)) candidates.push({ file: path.join(root, ".claude", "settings.local.json"), level: "local" });
  const managedFiles = [path.join(managedDirectory, "managed-settings.json")];
  const dropIns = path.join(managedDirectory, "managed-settings.d");
  if (isDirectory(dropIns)) {
    try {
      for (const entry of fs.readdirSync(dropIns).filter((entry) => entry.endsWith(".json") && !entry.startsWith(".")).sort()) managedFiles.push(path.join(dropIns, entry));
    } catch (error) {
      add("managed-settings-unreadable", `${name}: the managed settings folder ${dropIns} cannot be read (${firstLine(error.message)}), so this check cannot tell whether your organization switches hooks off.`);
    }
  }
  for (const file of managedFiles) candidates.push({ file, level: "managed" });
  const entries = [];
  for (const candidate of candidates) {
    if (!isFile(candidate.file)) continue;
    try {
      const value = readJson(candidate.file);
      if (value && typeof value === "object" && !Array.isArray(value)) entries.push({ ...candidate, value });
      else if (candidate.level === "managed") throw new Error("it is not a JSON object");
    } catch (error) {
      // Claude Code skips a broken file of the person's own; a broken managed file is a policy this check cannot read.
      if (candidate.level === "managed") add("managed-settings-unreadable", `${name}: the managed settings file ${candidate.file} cannot be read (${firstLine(error.message)}), so this check cannot tell whether your organization switches hooks off.`);
    }
  }
  return entries;
};

const inspectClaude = (context) => {
  const { home, project, env, findExecutable, scratch, expectedDigest } = context;
  const name = HOST_NAMES.claude;
  const profile = context.claudeProfile;
  const report = newHost("claude", profile, context.claudeProfileSource);
  const add = (code, message) => { if (!report.findings.some((finding) => finding.message === message)) report.findings.push({ code, message }); };
  profileElsewhere({ report, elsewhere: context.claudeElsewhere, add });
  const installedFile = path.join(profile, "plugins", "installed_plugins.json");
  const installed = readJsonOr(installedFile, {})?.plugins ?? {};
  const ids = Object.keys(installed).filter((id) => isSuperOuterId(id) && Array.isArray(installed[id]) && installed[id].length > 0);
  if (ids.length === 0) {
    add("not-installed", `${name}: Super-outer is not installed in this profile (${profile}). Run the Super-outer installer.`);
    return report;
  }
  // Later files win, as in Claude Code: user settings, the project's, the project's local file, then managed policy.
  const settings = readClaudeSettings({ profile, project, home, managedDirectory: context.managedSettingsDirectory, name, add });
  const enabledState = (id) => {
    let state = { enabled: false, file: path.join(profile, "settings.json"), stated: false };
    for (const entry of settings) {
      const value = entry.value?.enabledPlugins?.[id];
      if (typeof value === "boolean") state = { enabled: value, file: entry.file, stated: true };
    }
    return state;
  };
  const enabled = ids.filter((id) => enabledState(id).enabled);
  const id = enabled[0] ?? ids[0];
  if (enabled.length === 0) {
    const state = enabledState(id);
    add("plugin-disabled", `${name}: the Super-outer plugin is switched off in ${state.file}. Switch it on with \`claude plugin enable ${id}\`, then start a new session.`);
  }
  if (enabled.length > 1) {
    add("duplicate-registration", `${name}: Super-outer is registered ${timesWord(enabled.length)} (${enabled.join(", ")}), so every hook would run ${timesWord(enabled.length)}. Keep one and remove the others with \`claude plugin uninstall <name>\`.`);
  }
  // Whether hooks fire at all: the plugin can be switched on while every hook is switched off.
  const lastStated = (key) => {
    let stated = { value: false, file: null, level: null };
    for (const entry of settings) if (typeof entry.value?.[key] === "boolean") stated = { value: entry.value[key], file: entry.file, level: entry.level };
    return stated;
  };
  const disabled = lastStated("disableAllHooks");
  const managedOnly = lastStated("allowManagedHooksOnly");
  report.settings = {
    files_read: settings.map((entry) => entry.file),
    managed_directory: context.managedSettingsDirectory,
    disable_all_hooks: { value: disabled.value, file: disabled.file },
    allow_managed_hooks_only: { value: managedOnly.level === "managed" && managedOnly.value, file: managedOnly.level === "managed" ? managedOnly.file : null },
  };
  if (disabled.value) {
    add("hooks-disabled", disabled.level === "managed"
      ? `${name}: every hook is switched off by "disableAllHooks": true in your organization's managed settings (${disabled.file}), so Super-outer's hooks would never run. Only an administrator can change that.`
      : `${name}: every hook is switched off by "disableAllHooks": true in ${disabled.file}, so Super-outer's hooks would never run. Remove that line or set it to false, then start a new session.`);
  }
  // Only a managed file can set this, and a plugin the policy itself switches on is exempt.
  const forced = settings.filter((entry) => entry.level === "managed").some((entry) => enabled.some((candidate) => entry.value?.enabledPlugins?.[candidate] === true));
  if (report.settings.allow_managed_hooks_only.value && !forced) {
    add("hooks-blocked-by-policy", `${name}: your organization's managed settings (${managedOnly.file}) set "allowManagedHooksOnly": true, which blocks every plugin's hooks, so Super-outer's hooks would never run. An administrator can switch the Super-outer plugin on in the managed settings to exempt it.`);
  }
  for (const entry of settings) {
    if (JSON.stringify(entry.value?.hooks ?? {}).includes("super-outer-hook.mjs")) {
      add("duplicate-registration", `${name}: the Super-outer hook is also registered twice over, by hand in ${entry.file} as well as through the plugin. Remove the hand-written entry.`);
    }
  }
  const marketplaceName = id.split("@")[1] ?? "";
  const records = installed[id];
  const roots = [];
  const known = readJsonOr(path.join(profile, "plugins", "known_marketplaces.json"), {})?.[marketplaceName];
  if (known?.source?.source === "directory" && typeof known.source.path === "string") {
    const listing = readJsonOr(path.join(known.source.path, ".claude-plugin", "marketplace.json"), null);
    const source = (listing?.plugins ?? []).find((plugin) => plugin?.name === "super-outer")?.source;
    // Measured on Claude Code 2.1.332: a directory marketplace's plugin is run from the marketplace folder itself.
    if (typeof source === "string") roots.push({ path: path.resolve(known.source.path, source), role: "loaded" });
  }
  for (const record of records) {
    if (typeof record?.installPath === "string" && !roots.some((root) => realOr(root.path) === realOr(record.installPath))) {
      roots.push({ path: record.installPath, role: roots.length === 0 ? "loaded" : "cache copy" });
    }
  }
  report.plugin = { id, version: records[0]?.version ?? null, enabled: enabled.includes(id), registered_in: installedFile, roots };
  let deadlineMs = DEFAULT_PROMPT_DEADLINE_S * 1000;
  const digests = [];
  for (const root of roots) {
    if (!isDirectory(root.path)) {
      add("hook-file-missing", `${name}: the installed copy at ${root.path} is missing, so its hook file is missing too. Reinstall Super-outer.`);
      continue;
    }
    const expectedFile = path.join(root.path, HOOK_FILE);
    const manifest = readHookManifest({ name, root: root.path, add });
    if (manifest) {
      for (const event of HOST_EVENTS.claude) {
        const commands = manifestCommands(manifest, event);
        if (commands.length === 0) add("hook-event-missing", `${name}: the installed copy at ${root.path} registers no hook for ${event}. Reinstall Super-outer.`);
        if (commands.length > 1) add("duplicate-registration", `${name}: the hook for ${event} is registered ${timesWord(commands.length)} in ${path.join(root.path, "hooks", "hooks.json")}, so it would run ${timesWord(commands.length)}.`);
        for (const hook of commands) {
          const checked = checkCommand({
            name, event, command: hook.command, expectedFile, expectedArgument: event, findExecutable, add,
            resolveScript: (script) => path.resolve(root.path, script.replaceAll("${CLAUDE_PLUGIN_ROOT}", root.path)),
          });
          report.hooks.push({ ...checked, root: root.path, role: root.role, timeout_s: hook.timeout ?? null });
          if (event === "UserPromptSubmit" && Number.isFinite(hook.timeout)) deadlineMs = hook.timeout * 1000;
        }
      }
    }
    // The replay uses the runtime the registered command names; with no readable command it falls back to node.
    const promptHook = report.hooks.find((hook) => hook.root === root.path && hook.event === "UserPromptSubmit");
    const runtime = promptHook ? promptHook.runtime_path : findExecutable("node");
    if (isFile(expectedFile) && runtime) {
      const replay = replayPrompts({ name, host: "claude", runtime, file: expectedFile, event: "UserPromptSubmit", deadlineMs, env: { ...env, SUPER_OUTER_INSTALL_HOME: home }, scratch, add });
      if (root.role === "loaded" || !report.replay) report.replay = replay;
    } else if (!isFile(expectedFile)) {
      add("hook-file-missing", `${name}: the hook file is missing at ${expectedFile}. Reinstall Super-outer.`);
    }
    digests.push(digestFinding({ name, root: root.path, expected: expectedDigest, add }));
  }
  if (digests.length) report.digest = { ...digests[0], checked: digests.some((entry) => entry.checked), matches: digests.every((entry) => entry.matches), copies: digests };
  return report;
};

/** The newest installed version folder of Super-outer in Codex's plugin cache, for the id given. */
const codexCacheRoot = (profile, id) => {
  const base = path.join(profile, "plugins", "cache", id.split("@")[1] ?? "", "super-outer");
  if (!isDirectory(base)) return null;
  const versions = fs.readdirSync(base).filter((entry) => isDirectory(path.join(base, entry)))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return versions.length ? path.join(base, versions.at(-1)) : null;
};

const inspectCodex = async (context) => {
  const { home, project, env, findExecutable, scratch, expectedDigest, probes } = context;
  const name = HOST_NAMES.codex;
  const profile = context.codexProfile;
  const report = newHost("codex", profile, context.codexProfileSource);
  const add = (code, message) => { if (!report.findings.some((finding) => finding.message === message)) report.findings.push({ code, message }); };
  profileElsewhere({ report, elsewhere: context.codexElsewhere, add });
  const configFile = path.join(profile, "config.toml");
  const plugins = readCodexPlugins(configFile).filter((plugin) => isSuperOuterId(plugin.id));
  if (plugins.length === 0) {
    add("not-installed", `${name}: Super-outer is not installed in this profile (${profile}). Run the Super-outer installer.`);
    return report;
  }
  const enabled = plugins.filter((plugin) => plugin.enabled);
  const id = (enabled[0] ?? plugins[0]).id;
  if (enabled.length === 0) add("plugin-disabled", `${name}: the Super-outer plugin is switched off in ${configFile} (enabled = false). Set it to true, or run the installer again, then start a new session.`);
  if (enabled.length > 1) {
    add("duplicate-registration", `${name}: Super-outer is registered ${timesWord(enabled.length)} (${enabled.map((plugin) => plugin.id).join(", ")}), so every hook would run ${timesWord(enabled.length)}. Keep one and remove the others with \`codex plugin remove <name>\`.`);
  }
  const userHooks = path.join(profile, "hooks.json");
  if (isFile(userHooks) && fs.readFileSync(userHooks, "utf8").includes("super-outer-hook.mjs")) {
    add("duplicate-registration", `${name}: the Super-outer hook is also registered twice over, by hand in ${userHooks} as well as through the plugin. Remove the hand-written entry.`);
  }
  const inventory = await probes.codexInventory({ executable: context.executables.codex, profile, project, env });
  const listed = inventory?.ran ? (inventory.hooks ?? []).filter(isSuperOuterHook) : [];
  const fromInventory = listed.find((hook) => typeof hook.sourcePath === "string" && isSuperOuterId(hook.pluginId));
  const root = fromInventory ? path.dirname(path.dirname(fromInventory.sourcePath)) : codexCacheRoot(profile, id);
  report.plugin = { id, version: root ? path.basename(root) : null, enabled: enabled.length > 0, registered_in: configFile, roots: root ? [{ path: root, role: "loaded" }] : [] };
  if (!root || !isDirectory(root)) {
    add("hook-file-missing", `${name}: the installed copy of Super-outer is missing from ${path.join(profile, "plugins", "cache")}, so its hook file is missing too. Reinstall Super-outer.`);
    return report;
  }
  const expectedFile = path.join(root, HOOK_FILE);
  const manifest = readHookManifest({ name, root, add });
  let deadlineMs = DEFAULT_PROMPT_DEADLINE_S * 1000;
  const fundamental = () => report.findings.some((finding) => ["plugin-disabled", "hook-manifest-unreadable"].includes(finding.code));
  if (!inventory?.ran) {
    add("codex-inventory-unavailable", `${name}: Codex did not answer when asked which hooks it would run (${inventory?.reason || "no reason given"}), so trust could not be checked. Start Codex once, then run doctor again.`);
  } else {
    const review = { modified: [], untrusted: [] };
    let allTrusted = true;
    for (const event of HOST_EVENTS.codex) {
      const entries = listed.filter((hook) => hook.eventName === camel(event));
      if (entries.length === 0) {
        allTrusted = false;
        // A switched-off plugin or an unreadable hook list already explains why Codex lists nothing.
        if (!fundamental()) add("hook-event-missing", `${name}: Codex does not list a Super-outer hook for ${event}. Reinstall Super-outer.`);
        continue;
      }
      if (entries.length > 1) {
        add("duplicate-registration", `${name}: the hook for ${event} is registered ${timesWord(entries.length)} (${entries.map((hook) => hook.pluginId || hook.key).join(", ")}), so it would run ${timesWord(entries.length)}. Keep one copy of Super-outer and remove the others with \`codex plugin remove <name>\`.`);
      }
      for (const hook of entries) {
        const checked = checkCommand({
          name, event, command: hook.command, expectedFile, expectedArgument: event, findExecutable, add,
          resolveScript: (script) => path.resolve(root, script),
        });
        report.hooks.push({ ...checked, root, role: "loaded", timeout_s: hook.timeoutSec ?? null, enabled: hook.enabled === true, trust: hook.trustStatus ?? "unknown", key: hook.key ?? null });
        if (event === "UserPromptSubmit" && Number.isFinite(hook.timeoutSec)) deadlineMs = hook.timeoutSec * 1000;
        if (hook.enabled !== true) add("hook-disabled", `${name}: the Super-outer hook for ${event} is switched off in Codex. Open Codex, type /hooks and switch it on.`);
        if (hook.trustStatus === "modified" || hook.trustStatus === "untrusted") { review[hook.trustStatus].push(event); allTrusted = false; }
        else if (hook.trustStatus !== "trusted") {
          allTrusted = false;
          add("trust-unknown", `${name}: Codex reports the Super-outer hook for ${event} in a state this check does not know ("${hook.trustStatus ?? "none"}"). Open Codex and type /hooks to see it.`);
        }
      }
    }
    report.review = review;
    report.levels.trusted = allTrusted ? "proved" : (review.modified.length || review.untrusted.length) ? "pending" : "failed";
  }
  if (manifest) {
    const prompt = manifestCommands(manifest, "UserPromptSubmit")[0];
    if (!report.hooks.length && Number.isFinite(prompt?.timeout)) deadlineMs = prompt.timeout * 1000;
  }
  const promptHook = report.hooks.find((hook) => hook.event === "UserPromptSubmit");
  const runtime = promptHook ? promptHook.runtime_path : findExecutable("node");
  if (isFile(expectedFile) && runtime) {
    report.replay = replayPrompts({ name, host: "codex", runtime, file: expectedFile, event: "UserPromptSubmit", deadlineMs, env: { ...env, SUPER_OUTER_INSTALL_HOME: home }, scratch, add });
  } else if (!isFile(expectedFile)) {
    add("hook-file-missing", `${name}: the hook file is missing at ${expectedFile}. Reinstall Super-outer.`);
  }
  report.digest = digestFinding({ name, root, expected: expectedDigest, add });
  return report;
};

const inspectCursor = (context) => {
  const { home, env, findExecutable, scratch, expectedVersion } = context;
  const name = HOST_NAMES.cursor;
  const cursorDir = path.join(home, ".cursor");
  const report = newHost("cursor", cursorDir, "default");
  const add = (code, message) => { if (!report.findings.some((finding) => finding.message === message)) report.findings.push({ code, message }); };
  const hooksFile = path.join(cursorDir, "hooks.json");
  const bridge = path.join(cursorDir, "hooks", "super-outer-bridge.mjs");
  const runtimeRoot = path.join(home, ".super-outer", "cursor-runtime");
  let config = null;
  if (isFile(hooksFile)) {
    try { config = readJson(hooksFile); }
    catch (error) {
      add("hook-manifest-unreadable", `${name}: the hook list at ${hooksFile} cannot be read (${firstLine(error.message)}). Fix or remove that file, then run the installer again.`);
      return report;
    }
  }
  const entriesFor = (event) => (Array.isArray(config?.hooks?.[event]) ? config.hooks[event] : []).filter((entry) => typeof entry?.command === "string");
  const ours = (entry) => entry.command.includes("super-outer-bridge.mjs");
  const registered = HOST_EVENTS.cursor.some((event) => entriesFor(event).some(ours));
  if (!registered && !isFile(bridge) && !isDirectory(runtimeRoot)) {
    add("not-installed", `${name}: Super-outer is not installed in Cursor (no Super-outer entry in ${hooksFile}). Run the Super-outer installer.`);
    return report;
  }
  report.plugin = { id: "super-outer (Cursor bridge)", version: readJsonOr(path.join(runtimeRoot, "install-receipt.json"), {})?.version ?? null, enabled: registered, registered_in: hooksFile, roots: [{ path: runtimeRoot, role: "loaded" }] };
  let deadlineMs = DEFAULT_PROMPT_DEADLINE_S * 1000;
  for (const event of HOST_EVENTS.cursor) {
    const entries = entriesFor(event).filter(ours);
    if (entries.length === 0) add("hook-event-missing", `${name}: ${hooksFile} registers no Super-outer hook for ${event}. Run the Super-outer installer.`);
    if (entries.length > 1) add("duplicate-registration", `${name}: the Super-outer hook for ${event} is registered ${timesWord(entries.length)} in ${hooksFile}, so it would run ${timesWord(entries.length)}. Remove the extra entries.`);
    if (entriesFor(event).some((entry) => entry.command.includes("super-outer-hook.mjs"))) {
      add("duplicate-registration", `${name}: ${hooksFile} also runs the shared hook directly for ${event}, so it would be registered twice over beside the bridge. Remove that entry.`);
    }
    for (const entry of entries) {
      const checked = checkCommand({
        name, event, command: entry.command, expectedFile: bridge, expectedArgument: event, findExecutable, add,
        resolveScript: (script) => path.resolve(cursorDir, script),
      });
      report.hooks.push({ ...checked, root: cursorDir, role: "loaded", timeout_s: entry.timeout ?? null });
      if (event === "beforeSubmitPrompt" && Number.isFinite(entry.timeout)) deadlineMs = entry.timeout * 1000;
    }
  }
  if (!isFile(bridge)) add("hook-file-missing", `${name}: the hook file is missing at ${bridge}. Run the Super-outer installer.`);
  const sharedHook = path.join(runtimeRoot, HOOK_FILE);
  if (!isFile(sharedHook)) add("hook-file-missing", `${name}: Cursor's copy of the hook file is missing at ${sharedHook}. Run the Super-outer installer.`);
  if (expectedVersion && report.plugin.version && report.plugin.version !== expectedVersion) {
    add("version-mismatch", `${name}: Cursor still runs Super-outer ${report.plugin.version}, but ${expectedVersion} is installed. Run the Super-outer installer.`);
  }
  const promptHook = report.hooks.find((hook) => hook.event === "beforeSubmitPrompt");
  const runtime = promptHook ? promptHook.runtime_path : findExecutable("node");
  if (isFile(bridge) && isFile(sharedHook) && runtime) {
    report.replay = replayPrompts({
      name, host: "cursor", runtime, file: bridge, event: "beforeSubmitPrompt", deadlineMs, scratch, add,
      env: { ...env, SUPER_OUTER_INSTALL_HOME: home },
      extraEnv: { HOME: home, SUPER_OUTER_CURSOR_RUNTIME: runtimeRoot },
    });
  }
  report.notes.push("Cursor cannot be started headless from here, so nothing stronger than \"configured\" was exercised.");
  return report;
};

const failureCodes = (report) => report.findings.length > 0;

const settleLevel = (report) => {
  let level = null;
  for (const candidate of EVIDENCE_LEVELS) {
    const state = report.levels[candidate];
    if (state === "proved") level = candidate;
    else if (state === "failed" || state === "pending") break;
  }
  report.level = level;
};

/**
 * Runs every check and returns the report. `mode` is "static" (the default),
 * "starts" (also start each host with no key) or "live" (also send the two
 * real prompts). `probes` replaces any of: codexInventory, nativeStart,
 * livePrompt.
 */
export const runDoctor = async ({
  home: requestedHome,
  project = process.cwd(),
  env = process.env,
  mode = "static",
  hosts: only,
  probes: givenProbes = {},
  findExecutable: givenFind,
  claudeProfile,
  codexProfile,
  expectedDigest: givenDigest,
  expectedVersion: givenVersion,
  managedSettingsDirectory = claudeManagedSettingsDirectory(),
  executables: givenExecutables = {},
} = {}) => {
  if (!["static", "starts", "live"].includes(mode)) throw new Error(`Unknown doctor mode: ${mode}`);
  const homeExplicit = requestedHome !== undefined;
  const home = path.resolve(requestedHome ?? (env.HOME || os.homedir()));
  const findExecutable = givenFind ?? ((name) => findOnPath(name, env));
  const executables = { claude: givenExecutables.claude ?? "claude", codex: givenExecutables.codex ?? "codex" };
  /**
   * The profile to check. With no home named, the host's own variable chooses
   * it, as the host does. With a home named (the installer names one, and so
   * does a throwaway check), that home's profile is the one checked; if the
   * variable would send the host somewhere else, that is recorded and reported
   * as a fault, never silently ignored.
   */
  const resolveProfile = (given, variable, folder) => {
    if (given) return [path.resolve(given), "given", null];
    const inHome = path.join(home, folder);
    if (!env[variable]) return [inHome, homeExplicit ? "--home" : "default", null];
    const named = path.resolve(env[variable]);
    if (!homeExplicit) return [named, variable, null];
    return [inHome, "--home", realOr(named) === realOr(inHome) ? null : { variable, path: named }];
  };
  const [claudeDir, claudeSource, claudeElsewhere] = resolveProfile(claudeProfile, "CLAUDE_CONFIG_DIR", ".claude");
  const [codexDir, codexSource, codexElsewhere] = resolveProfile(codexProfile, "CODEX_HOME", ".codex");
  const receipt = readJsonOr(path.join(home, INSTALL_RECEIPT), null);
  const expectedDigest = givenDigest ?? (/^[a-f0-9]{64}$/.test(String(receipt?.payload_digest ?? "")) ? receipt.payload_digest : null);
  // During an install the caller names the version it is installing; the receipt on disk still describes the one before.
  const expectedVersion = givenVersion ?? receipt?.version ?? null;
  const probes = {
    codexInventory: givenProbes.codexInventory ?? readCodexHookInventory,
    nativeStart: givenProbes.nativeStart ?? (({ host, ...rest }) => host === "claude" ? claudeNativeStart(rest) : codexNativeStart(rest)),
    livePrompt: givenProbes.livePrompt ?? liveHostPrompt,
  };
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "so-doctor-")));
  const context = {
    home, project: path.resolve(project), env, findExecutable, scratch, probes, executables,
    expectedDigest, expectedVersion,
    managedSettingsDirectory: path.resolve(managedSettingsDirectory),
    claudeProfile: claudeDir, claudeProfileSource: claudeSource, claudeElsewhere,
    codexProfile: codexDir, codexProfileSource: codexSource, codexElsewhere,
  };
  const wanted = (host) => !only || only.includes(host);
  const present = {
    claude: wanted("claude") && (isDirectory(claudeDir) || Boolean(findExecutable(executables.claude))),
    codex: wanted("codex") && (isDirectory(codexDir) || Boolean(findExecutable(executables.codex))),
    cursor: wanted("cursor") && isDirectory(path.join(home, ".cursor")),
  };
  const reports = [];
  try {
    if (present.claude) reports.push(inspectClaude(context));
    if (present.codex) reports.push(await inspectCodex(context));
    if (present.cursor) reports.push(inspectCursor(context));
    for (const report of reports) {
      const broken = failureCodes(report);
      report.levels.configured = broken ? "failed" : "proved";
      if (broken) report.outcome = "failed";
      else if (report.levels.trusted === "pending") {
        report.outcome = "pending-review";
        report.next_step = CODEX_REVIEW_LINE;
      }
      if (report.outcome !== "ok" || report.host === "cursor" || mode === "static") continue;
      const root = report.plugin?.roots?.find((entry) => entry.role === "loaded")?.path;
      const started = await probes.nativeStart({
        host: report.host, executable: executables[report.host], profile: report.profile, project: context.project, env,
        expectedRoots: (report.plugin?.roots ?? []).map((entry) => entry.path), expectedRoot: root,
      });
      report.native_start = started;
      if (!started?.attempted) report.levels.starts = "not-attempted";
      else if (started.passed) report.levels.starts = "proved";
      else {
        report.levels.starts = "failed";
        report.outcome = "failed";
        report.findings.push({ code: "native-start-failed", message: `${report.name}: started with no key, ${report.name} did not run the installed hooks (${started.reason || "no reason given"}).` });
        continue;
      }
      if (mode !== "live") continue;
      const live = await probes.livePrompt({ host: report.host, executable: executables[report.host], profile: report.profile, project: context.project, env });
      report.live = live;
      const fail = (code, message) => {
        report.levels.running = "failed";
        report.outcome = "failed";
        report.findings.push({ code, message });
      };
      if (!live?.attempted) fail("live-not-attempted", `${report.name}: the live prompt could not be sent (${live?.reason || "no reason given"}), so "running" is not proved.`);
      else if (!live.material?.receipt_returned) fail("live-receipt-missing", `${report.name}: a fresh material prompt came back without the route receipt, so the model did not see Super-outer's route. Start a new session and run doctor --live again.`);
      else if (live.typo?.completed !== true) fail("live-typo-failed", `${report.name}: the typo control did not complete (${live.typo?.error || live.typo?.failure || (Number.isInteger(live.typo?.exit_code) ? `${report.name} exited ${live.typo.exit_code}` : "the probe did not say it completed")}), so the live result is not a pass. Run doctor --live again.`);
      else if (!live.typo?.quiet) fail("live-typo-not-quiet", `${report.name}: the typo control was not quiet (the hook routed it, or did not run), so the live result cannot be trusted.`);
      else report.levels.running = "proved";
    }
    for (const report of reports) settleLevel(report);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  const absent = ["claude", "codex", "cursor"].filter((host) => !present[host]).map((host) => ({ host, name: HOST_NAMES[host], present: false }));
  const failed = reports.filter((report) => report.outcome === "failed");
  const pending = reports.filter((report) => report.outcome === "pending-review");
  const outcome = reports.length === 0 ? "no-host" : failed.length ? "failed" : pending.length ? "pending-review" : "ok";
  const launcherPath = path.join(home, LAUNCHER);
  const launcher = { path: launcherPath, exists: isFile(launcherPath), on_path: Boolean(findExecutable("super-outer")) };
  const report = {
    schema_version: "1.0.0",
    mode,
    outcome,
    exit_code: { ok: DOCTOR_EXIT.ok, failed: DOCTOR_EXIT.failed, "pending-review": DOCTOR_EXIT.pendingReview, "no-host": DOCTOR_EXIT.noHost }[outcome],
    home,
    project: context.project,
    launcher,
    expected: { payload_digest: expectedDigest, version: expectedVersion, source: givenDigest ? "given" : expectedDigest ? INSTALL_RECEIPT : null, version_source: givenVersion ? "given" : expectedVersion ? INSTALL_RECEIPT : null },
    hosts: [...reports, ...absent],
  };
  report.summary = summarize(report);
  return report;
};

const levelWords = (report, mode) => {
  const unchecked = [];
  if (report.levels.starts === "not-checked") unchecked.push("a start by the host itself");
  if (report.levels.running === "not-checked") unchecked.push("a live prompt");
  const reasons = {
    configured: "the plugin is switched on, hooks are not switched off in any settings file read, every hook command points at the installed copy, and the installed hook answered a test request",
    trusted: "Codex reports every Super-outer hook as trusted, and the installed hook answered a test request",
    starts: `${report.name} itself started with no key and ran the installed hooks`,
    running: "a fresh material prompt came back with the route receipt and a typo stayed quiet",
  };
  const notAttempted = report.levels.starts === "not-attempted" && mode !== "static" ? ` A start with no key was not attempted: ${report.native_start?.reason || "no reason given"}.` : "";
  return `${report.name}: ${report.level}. This means ${reasons[report.level]}.${unchecked.length ? ` Not checked in this mode: ${unchecked.join(", ")}.` : ""}${notAttempted}`;
};

const reviewWords = (report) => {
  const parts = [];
  if (report.review?.modified?.length) parts.push(`Codex marked ${report.review.modified.length} Super-outer hook${report.review.modified.length === 1 ? "" : "s"} as modified since your last review`);
  if (report.review?.untrusted?.length) parts.push(`Codex lists ${report.review.untrusted.length} Super-outer hook${report.review.untrusted.length === 1 ? "" : "s"} as untrusted`);
  return `${parts.join(" and ")}, and it skips them until you review them`;
};

const summarize = (report) => {
  const live = report.hosts.filter((host) => host.present);
  if (report.outcome === "no-host") {
    return `Super-outer doctor: No supported host was found. Claude Code, Codex and Cursor are all missing for ${report.home}. Install one of them, then run the Super-outer installer.`;
  }
  if (report.outcome === "failed") {
    const findings = live.flatMap((host) => host.findings);
    return `Super-outer doctor: ${findings.length} problem${findings.length === 1 ? "" : "s"} found, so the hooks would not all run. First: ${findings[0].message}`;
  }
  if (report.outcome === "pending-review") {
    return `Super-outer doctor: installed, pending your review. ${CODEX_REVIEW_LINE}`;
  }
  const levels = live.map((host) => `${host.name} is ${host.level}`).join(", ");
  return report.mode === "live"
    ? `Super-outer doctor: the hooks are running. ${levels}.`
    : `Super-outer doctor: no fault found. ${levels}. A live prompt was not sent; \`super-outer doctor --live\` proves the hooks run.`;
};

/** The report in plain English. The first line is the one-line result. */
export const formatDoctorReport = (report) => {
  const lines = [report.summary, ""];
  lines.push(`Checked home ${report.home}, project ${report.project}.`);
  for (const host of report.hosts) {
    if (!host.present) { lines.push(`${host.name}: not found for this home.`); continue; }
    if (host.outcome === "failed") {
      lines.push(`${host.name}: not working (profile ${host.profile}).`);
      for (const finding of host.findings) lines.push(`  - ${finding.message}`);
    } else if (host.outcome === "pending-review") {
      lines.push(`${host.name}: installed, pending your review. ${reviewWords(host)}.`);
      lines.push(`  → ${host.next_step}`);
    } else lines.push(levelWords(host, report.mode));
    for (const note of host.notes ?? []) lines.push(`  ${note}`);
    if (host.digest?.checked && host.digest.matches) lines.push("  The installed files match the build that was installed.");
  }
  if (!report.launcher.on_path) {
    lines.push(report.launcher.exists
      ? `The \`super-outer\` command is not on your PATH. Run it as: ${report.launcher.path}`
      : `The \`super-outer\` command is not on your PATH, and no launcher was found at ${report.launcher.path}.`);
  }
  return `${lines.join("\n")}\n`;
};

/** The command line: `super-outer doctor [--live|--starts] [--json] [--home <dir>] [--project <dir>] [--hosts a,b]`. */
export const doctorCommand = async (argv = [], { cwd = process.cwd(), env = process.env, stdout = process.stdout, stderr = process.stderr, probes } = {}) => {
  const options = { mode: "static", json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    const next = () => {
      const given = argv[++index];
      if (given === undefined || given.startsWith("--")) throw new Error(`${value} needs a value.`);
      return given;
    };
    try {
      if (value === "--live") options.mode = "live";
      else if (value === "--starts") options.mode = options.mode === "live" ? "live" : "starts";
      else if (value === "--json") options.json = true;
      else if (value === "--home") options.home = next();
      else if (value === "--project") options.project = next();
      else if (value === "--hosts") options.hosts = next().split(",").map((host) => host.trim()).filter(Boolean);
      else if (value === "--help") {
        stdout.write("Use: super-outer doctor [--live] [--starts] [--json] [--home <directory>] [--project <directory>] [--hosts claude,codex,cursor]\nExit codes: 0 no fault found, 1 a fault, 3 installed and pending your review in Codex /hooks, 4 no supported host found.\n");
        return DOCTOR_EXIT.ok;
      } else throw new Error(`Unknown option: ${value}. Use --live, --starts, --json, --home, --project or --hosts.`);
    } catch (error) {
      stderr.write(`${error.message}\n`);
      return DOCTOR_EXIT.usage;
    }
  }
  if (options.hosts?.some((host) => !HOST_NAMES[host])) {
    stderr.write("Use --hosts with claude, codex or cursor.\n");
    return DOCTOR_EXIT.usage;
  }
  const report = await runDoctor({ home: options.home, project: options.project ?? cwd, env, mode: options.mode, hosts: options.hosts, probes });
  stdout.write(options.json ? `${JSON.stringify(report, null, 2)}\n` : formatDoctorReport(report));
  return report.exit_code;
};
