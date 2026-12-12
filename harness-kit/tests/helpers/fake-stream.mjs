/**
 * Fake host streams and fake host children for the trigger test's own tests
 * (DESIGN.md §8, §13 T1–T11). Everything here is invented: no real prompt,
 * session record or model output is used.
 *
 * Event shapes follow what the hosts print:
 *   Claude Code `-p --output-format stream-json --verbose`: one JSON object per
 *   line; `system/init` (plugins [{ name, path }], skills, slash_commands,
 *   model, claude_code_version), `assistant` (message.content[] with
 *   tool_use blocks, e.g. { name: "Skill", input: { skill: "<plugin>:<skill>" } }),
 *   `user` (tool results), `result` (subtype, is_error, total_cost_usd,
 *   num_turns, api_error_status). Shapes as Super-outer's doctor and
 *   scripts/jev-picker-eval.mjs read them.
 *   Codex `exec --json`: thread.started, turn.started, item.started /
 *   item.completed ({ item: { id, type, ... } }), turn.completed ({ usage }),
 *   error (DESIGN.md §8.3, measured on 0.169.0).
 */
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

let counter = 0;
/** Every FakeChild that has not ended (stopFakeChildren ends them). */
const running = new Set();
const nextId = (prefix) => `${prefix}_${(counter += 1).toString().padStart(4, "0")}`;

/** Claude Code stream-json events. */
export const claude = {
  init({ plugins = [], skills = [], slashCommands = [], model = "claude-test-model", version = "2.1.345", cwd = "/tmp/trial/cwd" } = {}) {
    return {
      type: "system", subtype: "init", cwd, session_id: "00000000-0000-4000-8000-000000000000",
      tools: ["Skill"], mcp_servers: [], model, permissionMode: "default", slash_commands: slashCommands,
      apiKeySource: "ANTHROPIC_API_KEY", claude_code_version: version, output_style: "default", agents: [],
      skills, plugins,
    };
  },
  hookResponse({ hookEvent = "SessionStart", exitCode = 0 } = {}) {
    return { type: "system", subtype: "hook_response", hook_event: hookEvent, exit_code: exitCode };
  },
  toolCall(name, input = {}, { parent = null, id = nextId("toolu") } = {}) {
    return {
      type: "assistant", parent_tool_use_id: parent, session_id: "00000000-0000-4000-8000-000000000000",
      message: { id: nextId("msg"), type: "message", role: "assistant", model: "claude-test-model", content: [{ type: "tool_use", id, name, input }] },
    };
  },
  skillCall(skill, options = {}) {
    return claude.toolCall("Skill", { skill }, options);
  },
  text(text) {
    return {
      type: "assistant", parent_tool_use_id: null,
      message: { id: nextId("msg"), type: "message", role: "assistant", model: "claude-test-model", content: [{ type: "text", text }] },
    };
  },
  toolResult(content = "Launching skill") {
    return { type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_x", content }] } };
  },
  result({ subtype = "success", isError = false, cost = 0.05, numTurns = 1, apiErrorStatus } = {}) {
    return {
      type: "result", subtype, is_error: isError, duration_ms: 900, duration_api_ms: 800, num_turns: numTurns,
      total_cost_usd: cost, usage: { input_tokens: 10, output_tokens: 5 },
      ...(apiErrorStatus !== undefined ? { api_error_status: apiErrorStatus } : {}),
    };
  },
};

/**
 * A whole Claude case: init, then a Skill call (`routeTo` = "<plugin>:<skill>" or a bare
 * skill) ending at the one-turn limit, or a plain answer when `routeTo` is null.
 */
export function claudeCaseEvents({ plugins = [], skills = [], routeTo = null, cost = 0.05, model, version, firstTool = null } = {}) {
  const events = [claude.init({ plugins, skills, model, version })];
  if (firstTool) events.push(claude.toolCall(firstTool, {}));
  if (routeTo) {
    events.push(claude.skillCall(routeTo), claude.toolResult(), claude.result({ subtype: "error_max_turns", isError: true, cost, numTurns: 2 }));
  } else {
    events.push(claude.text("An invented answer with no skill."), claude.result({ cost }));
  }
  return events;
}

/** The keyless pre-flight: init, then the 401 ending, no cost. */
export function claudePreflightEvents({ plugins = [], skills = [], version } = {}) {
  return [claude.init({ plugins, skills, version }), claude.hookResponse(), claude.result({ subtype: "success", isError: true, cost: 0, numTurns: 1, apiErrorStatus: 401 })];
}

/** Codex `exec --json` events. */
export const codex = {
  threadStarted() { return { type: "thread.started", thread_id: "0199aaaa-bbbb-7ccc-8ddd-eeeeffff0000" }; },
  turnStarted() { return { type: "turn.started" }; },
  reasoning(text, { id = nextId("item"), phase = "completed" } = {}) {
    return { type: `item.${phase}`, item: { id, type: "reasoning", text } };
  },
  command(command, { id = nextId("item"), phase = "started", output = "", exitCode = null } = {}) {
    return {
      type: `item.${phase}`,
      item: { id, type: "command_execution", command, aggregated_output: output, exit_code: phase === "completed" ? (exitCode ?? 0) : null, status: phase === "completed" ? "completed" : "in_progress" },
    };
  },
  readFile(file, options = {}) {
    return codex.command(`/bin/zsh -lc "sed -n '1,200p' ${file}"`, options);
  },
  agentMessage(text, { id = nextId("item"), phase = "completed" } = {}) {
    return { type: `item.${phase}`, item: { id, type: "agent_message", text } };
  },
  errorItem(message, { id = nextId("item") } = {}) {
    return { type: "item.completed", item: { id, type: "error", message } };
  },
  turnCompleted(usage = { input_tokens: 1200, cached_input_tokens: 800, output_tokens: 90 }) {
    return { type: "turn.completed", usage };
  },
  error(message) { return { type: "error", message }; },
};

/** A whole Codex case: reads `skillFile` when given, else answers in text. */
export function codexCaseEvents({ skillFile = null, usage } = {}) {
  const events = [codex.threadStarted(), codex.turnStarted()];
  if (skillFile) events.push(codex.readFile(skillFile), codex.readFile(skillFile, { phase: "completed", output: "---\nname: x\n---" }));
  events.push(codex.agentMessage("An invented answer."), codex.turnCompleted(usage));
  return events;
}

export const toLines = (events) => events.map((event) => (typeof event === "string" ? event : JSON.stringify(event)));

/**
 * A stand-in for a ChildProcess: stdout/stderr streams, kill(), and the
 * "error" / "exit" / "close" events. It writes `lines` one per `intervalMs`
 * (0 = all at once on the next tick), then, when `keepStreaming(i)` is given,
 * keeps writing its lines until it is killed. It ends with `exitCode` unless
 * killed first. `ignoreSigterm` makes it survive SIGTERM (only SIGKILL ends it).
 * `ignoreSigkill` makes it survive SIGKILL too, as a wrapper whose own child
 * holds the pipes open does (codex's bin/codex.js and its native binary): it
 * keeps streaming until the reader destroys its stdout.
 * `spawnError` emits "error" with no pid, as spawn does for a missing binary.
 */
export class FakeChild extends EventEmitter {
  constructor({ lines = [], intervalMs = 0, keepStreaming = null, keepIntervalMs = 20, exitCode = 0, ignoreSigterm = false, ignoreSigkill = false, stderr = "", spawnError = null, onLine = null } = {}) {
    super();
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.pid = spawnError ? undefined : 40000 + (counter += 1);
    this.signals = [];
    this.written = [];
    this.ended = false;
    this.exitCode = null;
    this.options = { lines: toLines(lines), intervalMs, keepStreaming, keepIntervalMs, exitCode, ignoreSigterm, ignoreSigkill, stderr, spawnError, onLine };
    this.timers = new Set();
    running.add(this);
    setImmediate(() => this.start());
  }

  later(fn, ms) {
    const timer = setTimeout(() => { this.timers.delete(timer); fn(); }, ms);
    this.timers.add(timer);
    return timer;
  }

  /** True once the child has ended or its reader closed the pipe. */
  get gone() { return this.ended || this.stdout.destroyed; }

  write(line) {
    if (this.gone) return;
    this.written.push({ line, at: Date.now() });
    this.options.onLine?.(line, this);
    if (this.gone) return; // onLine may have killed it
    this.stdout.write(`${line}\n`);
  }

  start() {
    const { lines, intervalMs, keepStreaming, keepIntervalMs, exitCode, stderr, spawnError } = this.options;
    if (spawnError) {
      const error = Object.assign(new Error(`spawn ${spawnError} ENOENT`), { code: "ENOENT" });
      this.emit("error", error);
      this.finish(null, null, false);
      return;
    }
    if (stderr) this.stderr.write(stderr);
    const afterLines = () => {
      if (this.ended) return;
      if (keepStreaming) {
        let i = 0;
        const tick = () => {
          if (this.gone) return;
          this.write(keepStreaming(i));
          i += 1;
          this.later(tick, keepIntervalMs);
        };
        this.later(tick, keepIntervalMs);
      } else {
        this.finish(exitCode, null);
      }
    };
    if (intervalMs <= 0) {
      for (const line of lines) this.write(line);
      afterLines();
    } else {
      let i = 0;
      const step = () => {
        if (this.gone) return;
        if (i >= lines.length) { afterLines(); return; }
        this.write(lines[i]);
        i += 1;
        this.later(step, intervalMs);
      };
      step();
    }
  }

  kill(signal = "SIGTERM") {
    this.signals.push({ signal, at: Date.now() });
    if (this.ended) return false;
    if (signal === "SIGTERM" && (this.options.ignoreSigterm || this.options.ignoreSigkill)) return true;
    if (signal === "SIGKILL" && this.options.ignoreSigkill) return true;
    this.finish(null, signal);
    return true;
  }

  finish(code, signal, emitExit = true) {
    if (this.ended) return;
    this.ended = true;
    running.delete(this);
    this.exitCode = code;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.stdout.end();
    this.stderr.end();
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      if (emitExit) this.emit("exit", code, signal);
      this.emit("close", code, signal);
    };
    this.stdout.once("end", () => setImmediate(close));
    setTimeout(close, 100).unref();
  }
}

/**
 * Ends every FakeChild still running, as SIGKILL would. Register it with
 * after(): a test that times out (a stop that never comes) then fails
 * instead of leaving a child streaming that keeps the test file alive.
 */
export function stopFakeChildren() {
  for (const child of [...running]) child.finish(null, "SIGKILL");
}

/** The prompt a host child was given (Claude: after -p; Codex: the last argument), leading space trimmed. */
export function promptOf(host, args) {
  if (host === "claude") return String(args[args.indexOf("-p") + 1] ?? "").trimStart();
  return String(args[args.length - 1] ?? "").trimStart();
}

/**
 * A spawnHost probe that records every call (with the `sandbox` the kit asked
 * the spawner to start it under) and returns the FakeChild that
 * `script({ host, args, env, cwd, prompt, call })` describes (FakeChild
 * options, or a FakeChild).
 */
export function fakeSpawnHost(script) {
  const calls = [];
  const spawnHost = (host, args, { env, cwd, sandbox = null } = {}) => {
    const call = { host, args: [...args], env: { ...env }, cwd, sandbox, prompt: promptOf(host, args) };
    calls.push(call);
    const made = script({ ...call, call });
    const child = made instanceof FakeChild ? made : new FakeChild(made ?? {});
    call.child = child;
    return child;
  };
  return { spawnHost, calls };
}
