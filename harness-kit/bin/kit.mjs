#!/usr/bin/env node
/**
 * The harness kit's one command (DESIGN.md §12, builder 5).
 *
 *   node <kit>/bin/kit.mjs <command> [subcommand] [options]
 *
 * Every argument is checked before any module loads, so a usage error is
 * exit 2 even while a builder's module is missing. Modules load lazily
 * through a module map (`main(argv, { modules })`), so the CLI runs before
 * every part of the kit has landed: a missing module is a plain error and
 * exit 1 for that command only.
 *
 * Exit codes (DESIGN.md §2 rule 1): 0 ok, 1 failed, 2 usage, 3 installed and
 * waiting for the owner's Codex /hooks review, 4 no host found.
 *
 * Node >= 20, ESM, no dependencies.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { EXIT, KitError, firstLine, readJson, resolveHome } from "../lib/util.mjs";

const KIT_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** Module map keys -> lib file names. Every one loads lazily. */
export const MODULE_NAMES = Object.freeze([
  "config", "check-copy", "ci-plan", "doctor", "hosts", "install", "self-update", "git-compare", "ledger", "delta", "report-env", "trigger",
  "host-versions", "taste", "taste-backup",
]);

const HOSTS = ["claude", "codex"];
const PLUGIN_ID = /^[a-z0-9][a-z0-9-]*$/;
const FINGERPRINT = /^E-[0-9a-f]{16}$/;
const TOOL_NAME = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

// ---------------------------------------------------------------------------
// Argument specs. Option kinds:
//   flag            boolean, no value
//   value           one value (may not start with "--" unless given as --name=value)
//   value-or-empty  like value, but "" is allowed (ci-plan --base on a push with no "before")
//   ["a","b"]       one of these values
//   hosts           comma list of claude,codex
//   int:<min>:<max>, number:<min>:<max>, date, plugin-id
//   plugins         self | installed | <id>=<dir>,...
//   upstream        bare, or followed by the word "required"
// ---------------------------------------------------------------------------

const GLOBAL_OPTIONS = Object.freeze({ config: "value", json: "flag", home: "value", input: "value", help: "flag" });

const SPEC = Object.freeze({
  doctor: {
    summary: "Check that the plugin is installed, enabled, trusted and starts, in Claude Code and Codex.",
    subs: { "": { starts: "flag", live: "flag", hosts: "hosts", project: "value", "no-self-update": "flag", offline: "flag" } },
    usage: ["doctor [--starts | --live] [--hosts claude,codex] [--project <dir>] [--no-self-update] [--offline]"],
  },
  install: {
    summary: "Install the exact commit CI tested, with a receipt and rollback.",
    subs: {
      "": { ref: "value", hosts: "hosts", check: ["static", "starts", "live"], "local-build": "value" },
      rollback: {},
    },
    usage: [
      "install --ref <branch|tag|sha> [--hosts claude,codex] [--check static|starts|live]",
      "install --local-build <repo dir> --home <throwaway dir> [--check ...]   (refused for the real home)",
      "install rollback",
    ],
  },
  "self-update": {
    summary: "Install a newer version that passed CI, or report that one exists.",
    subs: {
      "": { all: "flag", plugin: "plugin-id", "report-only": "flag", live: "flag", trigger: ["schedule", "doctor", "manual"], force: "flag" },
      schedule: { print: "flag", write: "value", hour: "int:0:23", minute: "int:0:59" },
      notices: { ack: "value", "ack-all": "flag" },
    },
    usage: [
      "self-update [--all] [--plugin <id>] [--report-only | --live] [--trigger schedule|doctor|manual] [--force]",
      "self-update schedule [--print | --write <path>] [--hour H] [--minute M]",
      "self-update notices [--ack <id> | --ack-all]",
    ],
  },
  ledger: {
    summary: "Append to and read the review ledger.",
    needsSub: true,
    subs: {
      append: {},
      list: { project: "value", check: "value", kind: "value", since: "date" },
      summary: { project: "value" },
      ci: { sha: "value", run: "value" },
    },
    usage: [
      "ledger append                (one ledger line on stdin or --input)",
      "ledger list [--project p] [--check c] [--kind k] [--since <date>]",
      "ledger summary [--project p]",
      "ledger ci (--sha <sha> | --run <id>)",
    ],
  },
  delta: {
    summary: "Plan a delta review, then merge the reviewer's answer.",
    needsSub: true,
    subs: { plan: {}, merge: { plan: "value", append: "flag" } },
    usage: [
      "delta plan                   (delta-input on stdin; save the --json output as the plan file)",
      "delta merge --plan <file> [--append]   (reviewer answer on stdin; --append writes the ledger line)",
    ],
  },
  "report-env": {
    summary: "Report a broken environment (not a product finding), list or resolve reports.",
    subs: { "": {}, list: { all: "flag" }, resolve: { note: "value", $args: 1 } },
    usage: [
      "report-env                   (env-report on stdin or --input)",
      "report-env list [--all]",
      "report-env resolve <fingerprint> [--note <text>]",
    ],
  },
  "trigger-test": {
    summary: "Check that prompts route to the right plugin and skill in clean sessions.",
    subs: {
      "": {
        hosts: "hosts", corpus: "value", public: "flag", plugins: "plugins", "max-cases": "int:1:100000", "budget-usd": "number:0:100",
        "per-case-usd": "number:0:5", concurrency: "int:1:16", "codex-auth": ["api-key", "copy", "none"], "with-owner-instructions": "flag",
        "gate-min-pass": "number:0:1",
      },
      "validate-corpus": { corpus: "value", public: "flag", plugins: "plugins" },
    },
    usage: [
      "trigger-test [--hosts claude,codex] [--corpus <file> | --public] [--plugins self|installed|<id>=<dir>,...]",
      "             [--max-cases n] [--budget-usd x] [--per-case-usd x] [--concurrency n] [--codex-auth api-key|copy|none]",
      "             [--with-owner-instructions] [--gate-min-pass 0.9] [--home <throwaway dir for the trials>]",
      "trigger-test validate-corpus [--corpus <file> | --public] [--plugins self|installed|<id>=<dir>,...]",
    ],
  },
  taste: {
    summary: "Learn the owner's taste per plugin and situation: record showings, harvest verdicts, report, import labelled sets.",
    needsSub: true,
    subs: {
      record: { plugin: "plugin-id", skill: "value", situation: "value", artifact: "value" },
      harvest: { plugin: "plugin-id", all: "flag", since: "date", until: "date", hosts: "hosts", "dry-run": "flag" },
      report: { plugin: "plugin-id", all: "flag", since: "date", until: "date", split: ["all", "train", "holdout"] },
      status: { plugin: "plugin-id", all: "flag" },
      import: { plugin: "plugin-id", format: ["labelled", "routing"], "dry-run": "flag", "from-backup": "flag", $args: "*" },
      cycle: { plugin: "plugin-id", outcome: ["shipped", "declined"], summary: "value", version: "value", cases: "int:0:1000000", note: "value" },
    },
    usage: [
      "taste record [--plugin <id>]           (one taste event on stdin or --input: situation and artifact paths, never content)",
      "taste record --plugin <id> --skill <name> --situation '<json>' [--artifact <path>]   (the same event from flags; stdin is not read)",
      "taste harvest [--plugin <id> | --all] [--since <date>] [--until <date>] [--hosts claude,codex] [--dry-run]",
      "taste report [--plugin <id> | --all] [--since <date>] [--until <date>] [--split all|train|holdout]",
      "taste status [--plugin <id> | --all]",
      "taste import --format labelled|routing [--plugin <id>] [--dry-run] <file> [<file> ...]",
      "taste import --from-backup [--plugin <id>]",
      "taste cycle --outcome shipped|declined [--plugin <id>] [--summary <path>] [--version <v>] [--cases n] [--note <text>]",
    ],
  },
  "check-copy": {
    summary: "Check this kit copy against its manifest (and the published upstream manifest).",
    subs: { "": { "kit-dir": "value", upstream: "upstream" } },
    usage: ["check-copy [--kit-dir <dir>] [--upstream [required]]"],
  },
  manifest: {
    summary: "Write harness-kit/manifest.json (upstream repo only).",
    subs: { "": { write: "flag", "kit-dir": "value" } },
    usage: ["manifest --write [--kit-dir <dir>]"],
  },
  "host-versions": {
    summary: "Print the Claude Code and Codex releases ci/host-versions.json pins, and any extra tool it pins (the one source CI installs from).",
    subs: { "": { npm: "flag", tool: "value" } },
    usage: [
      "host-versions [--npm]   (--npm: the two host package specs on one line, for npm install --global; never the tools)",
      "host-versions --tool <name>   (one extra tool's pin as <name>@<version>, such as a browser library; exit 1 when it is not pinned)",
    ],
  },
  "ci-plan": {
    summary: "Pick the tests for the changed area and run a CI lane.",
    subs: { "": { base: "value-or-empty", head: "value", run: ["required", "release", "nightly"], print: "flag" } },
    usage: ["ci-plan [--base <sha>] [--head <sha>] [--run required|release|nightly] [--print]"],
  },
});

export const COMMANDS = Object.freeze(Object.keys(SPEC));

const usageError = (message) => new KitError("usage", message, { exit: EXIT.usage });

const GLOBAL_USAGE = [
  "Global: --config <file>   kit.config.json (default: <kit>/../kit.config.json)",
  "        --json            machine output; otherwise plain lines",
  "        --home <dir>      home for host profiles (default: the real home)",
  "        --input <file>    JSON input for commands that read it (default: stdin)",
  "        --help            this text",
];

/** The help text: every command, or one command's lines. */
export function usageText(command) {
  if (command && SPEC[command]) {
    return [`kit ${command}: ${SPEC[command].summary}`, "", ...SPEC[command].usage.map((line) => `  node <kit>/bin/kit.mjs ${line}`), "", ...GLOBAL_USAGE, ""].join("\n");
  }
  const width = Math.max(...COMMANDS.map((name) => name.length));
  return [
    "Harness kit: one command for every plugin's doctor, install, self-update, review ledger, delta reviews,",
    "environment reports, routing test, kit copy check and lean CI.",
    "",
    "Usage: node <kit>/bin/kit.mjs <command> [subcommand] [options]",
    "",
    ...COMMANDS.map((name) => `  ${name.padEnd(width)}  ${SPEC[name].summary}`),
    "",
    ...GLOBAL_USAGE,
    "",
    "Exit codes: 0 ok, 1 failed, 2 usage, 3 installed and waiting for the Codex /hooks review, 4 no host found.",
    "",
  ].join("\n");
}

const checkValue = (name, kind, value) => {
  if (Array.isArray(kind)) {
    if (!kind.includes(value)) throw usageError(`--${name} must be one of ${kind.join(", ")}; got ${JSON.stringify(value)}.`);
    return value;
  }
  if (kind === "value") {
    if (value === "") throw usageError(`--${name} needs a value.`);
    return value;
  }
  if (kind === "value-or-empty") return value;
  if (kind === "hosts") {
    const list = value.split(",").map((part) => part.trim()).filter(Boolean);
    if (!list.length || list.some((host) => !HOSTS.includes(host)) || new Set(list).size !== list.length) {
      throw usageError(`--${name} takes a comma list of ${HOSTS.join(", ")}; got ${JSON.stringify(value)}.`);
    }
    return HOSTS.filter((host) => list.includes(host));
  }
  if (kind === "plugin-id") {
    if (!PLUGIN_ID.test(value)) throw usageError(`--${name} must be a plugin id; got ${JSON.stringify(value)}.`);
    return value;
  }
  if (kind === "date") {
    if (Number.isNaN(Date.parse(value))) throw usageError(`--${name} must be a date such as 2026-12-11; got ${JSON.stringify(value)}.`);
    return value;
  }
  if (kind === "plugins") {
    if (value === "self" || value === "installed") return value;
    const pairs = value.split(",").map((part) => part.trim()).filter(Boolean);
    const out = [];
    for (const pair of pairs) {
      const at = pair.indexOf("=");
      const id = pair.slice(0, at);
      const dir = pair.slice(at + 1);
      if (at <= 0 || !PLUGIN_ID.test(id) || !dir) throw usageError(`--${name} takes self, installed, or <id>=<dir>,...; got ${JSON.stringify(value)}.`);
      out.push({ id, dir });
    }
    if (!out.length) throw usageError(`--${name} needs a value.`);
    return out;
  }
  const numeric = /^(int|number):([0-9.]+):([0-9.]+)$/.exec(kind);
  if (numeric) {
    const [, type, min, max] = numeric;
    const parsed = Number(value);
    const ok = value.trim() !== "" && Number.isFinite(parsed) && (type === "number" || Number.isInteger(parsed)) && parsed >= Number(min) && parsed <= Number(max);
    if (!ok) throw usageError(`--${name} must be ${type === "int" ? "a whole number" : "a number"} from ${min} to ${max}; got ${JSON.stringify(value)}.`);
    return parsed;
  }
  throw new Error(`Unknown option kind ${kind}`);
};

/**
 * Parses argv into { command, sub, opts, args, passthrough }. Throws
 * KitError exit 2 for anything it cannot place. `--help` anywhere gives
 * { help: true } so the caller prints usage and exits 0.
 * `passthrough` is the command's argv without --config and --input (for
 * doctor.doctorCommand, which receives the loaded config instead).
 */
export function parseArgs(argv) {
  const list = [...argv];
  if (!list.length) throw usageError("No command given.");
  const first = list[0];
  if (first === "--help" || first === "-h" || first === "help") return { help: true, command: list[1] && SPEC[list[1]] ? list[1] : null };
  if (!SPEC[first]) throw usageError(`Unknown command ${JSON.stringify(first)}. Commands: ${COMMANDS.join(", ")}.`);
  const command = first;
  const spec = SPEC[command];
  const rest = list.slice(1);
  if (rest.includes("--help") || rest.includes("-h")) return { help: true, command };

  let sub = "";
  let index = 0;
  if (rest[0] !== undefined && !rest[0].startsWith("--") && Object.hasOwn(spec.subs, rest[0]) && rest[0] !== "") {
    sub = rest[0];
    index = 1;
  } else if (spec.needsSub) {
    throw usageError(`kit ${command} needs a subcommand: ${Object.keys(spec.subs).join(", ")}.`);
  }
  const options = { ...GLOBAL_OPTIONS, ...spec.subs[sub] };
  delete options.$args;
  const variadic = spec.subs[sub].$args === "*";
  const wantArgs = variadic ? Infinity : spec.subs[sub].$args ?? 0;
  const opts = {};
  const args = [];
  const passthrough = [];
  while (index < rest.length) {
    const token = rest[index];
    index += 1;
    if (!token.startsWith("--")) {
      if (args.length >= wantArgs) {
        const subs = Object.keys(spec.subs).filter(Boolean);
        throw usageError(`Unexpected argument ${JSON.stringify(token)} for kit ${command}${sub ? ` ${sub}` : ""}.${!sub && subs.length ? ` Subcommands: ${subs.join(", ")}.` : ""}`);
      }
      args.push(token);
      passthrough.push(token);
      continue;
    }
    const eq = token.indexOf("=");
    const name = eq === -1 ? token.slice(2) : token.slice(2, eq);
    const inline = eq === -1 ? undefined : token.slice(eq + 1);
    const kind = Object.hasOwn(options, name) ? options[name] : undefined;
    if (kind === undefined) throw usageError(`Unknown option --${name} for kit ${command}${sub ? ` ${sub}` : ""}.`);
    if (Object.hasOwn(opts, name)) throw usageError(`--${name} is given twice.`);
    const keep = name !== "config" && name !== "input";
    if (kind === "flag") {
      if (inline !== undefined) throw usageError(`--${name} takes no value.`);
      opts[name] = true;
      if (keep) passthrough.push(token);
      continue;
    }
    if (kind === "upstream") {
      if (inline !== undefined) {
        if (inline !== "required") throw usageError(`--upstream takes only the word required; got ${JSON.stringify(inline)}.`);
        opts.upstream = "required";
      } else if (rest[index] === "required") {
        opts.upstream = "required";
        index += 1;
      } else opts.upstream = true;
      continue;
    }
    let value = inline;
    if (value === undefined) {
      value = rest[index];
      if (value === undefined || (value.startsWith("--") && value !== "")) throw usageError(`--${name} needs a value.`);
      index += 1;
    }
    opts[name] = checkValue(name, kind, value);
    if (keep) passthrough.push(`--${name}`, value);
  }
  if (!variadic && args.length < wantArgs) throw usageError(`kit ${command} ${sub} needs ${wantArgs} argument(s).`);
  checkCombination(command, sub, opts, args);
  return { help: false, command, sub, opts, args, passthrough };
}

/** Rules between options that the per-option kinds cannot express. */
function checkCombination(command, sub, opts, args) {
  const both = (a, b) => { if (opts[a] !== undefined && opts[b] !== undefined) throw usageError(`--${a} and --${b} cannot be used together.`); };
  if (command === "doctor") both("starts", "live");
  if (command === "install" && sub === "") {
    both("ref", "local-build");
    if (opts.ref === undefined && opts["local-build"] === undefined) throw usageError("kit install needs --ref <branch|tag|sha>, or --local-build <dir> with --home <throwaway dir>.");
    if (opts["local-build"] !== undefined && opts.home === undefined) throw usageError("--local-build needs --home <throwaway dir>; it never installs into the real home.");
  }
  if (command === "self-update" && sub === "") { both("report-only", "live"); both("all", "plugin"); }
  if (command === "self-update" && sub === "schedule") both("print", "write");
  if (command === "self-update" && sub === "notices") both("ack", "ack-all");
  if (command === "ledger" && sub === "ci") {
    both("sha", "run");
    if (opts.sha === undefined && opts.run === undefined) throw usageError("kit ledger ci needs --sha <sha> or --run <id>.");
  }
  if (command === "delta" && sub === "merge" && opts.plan === undefined) throw usageError("kit delta merge needs --plan <file> (the saved output of kit delta plan --json).");
  if (command === "report-env" && sub === "resolve" && !FINGERPRINT.test(args[0])) throw usageError(`Not a report fingerprint: ${JSON.stringify(args[0])} (expected E- and 16 hex digits).`);
  if (command === "trigger-test") both("corpus", "public");
  if (command === "manifest" && !opts.write) throw usageError("kit manifest needs --write.");
  if (command === "host-versions") {
    both("npm", "tool");
    if (opts.tool !== undefined && (!TOOL_NAME.test(opts.tool) || opts.tool.length > 214)) throw usageError(`Not a tool name: ${JSON.stringify(opts.tool)} (an npm package name, such as playwright-core).`);
  }
  if (command === "taste") {
    if (["harvest", "report", "status"].includes(sub)) both("plugin", "all");
    if (sub === "import") {
      if (opts["from-backup"]) {
        if (opts.format !== undefined || args.length) throw usageError("kit taste import --from-backup takes no --format and no files.");
      } else {
        if (opts.format === undefined) throw usageError("kit taste import needs --format labelled or routing (or --from-backup).");
        if (!args.length) throw usageError("kit taste import needs at least one file.");
      }
    }
    if (sub === "cycle" && opts.outcome === undefined) throw usageError("kit taste cycle needs --outcome shipped or declined.");
  }
  if (command === "ci-plan" && opts.run !== undefined && opts.json && !opts.print) {
    throw usageError("--json cannot be used with --run: the lane's tests write to the same output, so it could never be one JSON object. Use --print --json for the plan.");
  }
}

// ---------------------------------------------------------------------------
// Context helpers.
// ---------------------------------------------------------------------------

const defaultLoader = (name) => import(pathToFileURL(path.join(KIT_DIR, "lib", `${name}.mjs`)).href);

function makeContext(parsed, options) {
  const env = options.env ?? process.env;
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const cwd = options.cwd ?? process.cwd();
  const probes = options.probes ?? {};
  const modules = options.modules ?? {};
  const kitDirectory = options.kitDir ?? KIT_DIR;
  const label = `kit ${parsed.command}${parsed.sub ? ` ${parsed.sub}` : ""}`;
  const cache = new Map();

  const load = async (name) => {
    if (cache.has(name)) return cache.get(name);
    const entry = modules[name];
    let loaded;
    try {
      if (typeof entry === "function") loaded = await entry(name);
      else if (entry && typeof entry === "object") loaded = entry;
      else loaded = await defaultLoader(name);
    } catch (error) {
      if (error?.code === "ERR_MODULE_NOT_FOUND" || error?.code === "MODULE_NOT_FOUND") {
        throw new KitError("module-missing", `${label} cannot run yet: lib/${name}.mjs is not in this kit copy (${firstLine(error.message, 160)}). Other commands still work.`);
      }
      throw error;
    }
    cache.set(name, loaded);
    return loaded;
  };
  const fn = async (name, exportName) => {
    const mod = await load(name);
    if (typeof mod?.[exportName] !== "function") {
      throw new KitError("module-incomplete", `${label} cannot run: lib/${name}.mjs has no ${exportName}() yet. Other commands still work.`);
    }
    return mod[exportName].bind(mod);
  };

  const ctx = {
    ...parsed, env, stdout, stderr, cwd, probes, modules, kitDir: kitDirectory, label, load, fn,
    json: Boolean(parsed.opts.json),
    say: (line = "") => stdout.write(`${line}\n`),
    log: (line) => (parsed.opts.json ? stderr : stdout).write(`${line}\n`),
    emit(value, lines) {
      if (this.json) stdout.write(`${JSON.stringify(value, null, 2)}\n`);
      else for (const line of (typeof lines === "function" ? lines(value) : lines) ?? []) stdout.write(`${line}\n`);
    },
    async config({ optional = false } = {}) {
      if (this._config !== undefined) return this._config;
      const findConfig = await fn("config", "findConfig");
      const loadConfig = await fn("config", "loadConfig");
      try {
        const file = findConfig({ explicit: parsed.opts.config, kitDir: kitDirectory, cwd });
        this._config = loadConfig({ file, env });
      } catch (error) {
        if (optional && error?.code === "config-missing" && parsed.opts.config === undefined) this._config = null;
        else throw error;
      }
      return this._config;
    },
    async machine(config) {
      if (this._machine !== undefined) return this._machine;
      const loadMachineConfig = await fn("config", "loadMachineConfig");
      this._machine = loadMachineConfig({ env, config });
      return this._machine;
    },
    home() {
      const given = parsed.opts.home;
      return resolveHome(given === undefined || given.startsWith("~") ? given : path.resolve(cwd, given), env);
    },
    async input() {
      let text;
      if (parsed.opts.input !== undefined) {
        const file = path.resolve(cwd, parsed.opts.input);
        try { text = fs.readFileSync(file, "utf8"); } catch (error) {
          throw usageError(`--input ${file} cannot be read: ${error.code ?? error.message}.`);
        }
      } else {
        text = await readStdin(options.stdin ?? process.stdin);
      }
      if (text === null || text.trim() === "") throw usageError(`${label} reads JSON on stdin or from --input <file>; none was given.`);
      try { return JSON.parse(text); } catch (error) {
        throw usageError(`${label}: the input is not valid JSON (${firstLine(error.message, 120)}).`);
      }
    },
  };
  return ctx;
}

async function readStdin(stdin) {
  if (stdin === null || stdin === undefined) return null;
  if (typeof stdin === "string") return stdin;
  if (Buffer.isBuffer(stdin)) return stdin.toString("utf8");
  if (stdin.isTTY) return null;
  const chunks = [];
  for await (const chunk of stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return Buffer.concat(chunks).toString("utf8");
}

const realOr = (target) => { try { return fs.realpathSync(target); } catch { return path.resolve(target); } };

/** True when `dir` is this user's real home (by os.homedir() or the passwd entry), links resolved. */
export function isRealHome(dir) {
  let passwdHome = null;
  try { passwdHome = os.userInfo().homedir; } catch {}
  const real = new Set([os.homedir(), passwdHome].filter(Boolean).map(realOr));
  return real.has(realOr(dir));
}

const withHosts = (machine, hosts) => (hosts ? { ...machine, hosts } : machine);
const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

// ---------------------------------------------------------------------------
// Commands.
// ---------------------------------------------------------------------------

async function loadExtraChecks(ctx, config) {
  if (!config.extra_checks) return undefined;
  const file = path.resolve(config._pluginRoot, config.extra_checks);
  if (!fs.existsSync(file)) {
    throw new KitError("extra-checks-missing", `The plugin's extra doctor checks (${config.extra_checks}) are missing from ${config._pluginRoot}, so the install is incomplete.`);
  }
  const mod = await import(pathToFileURL(file).href);
  if (typeof mod.doctorChecks !== "function") throw new KitError("extra-checks-missing", `${config.extra_checks} has no doctorChecks() export.`);
  return mod.doctorChecks;
}

async function doctorCmd(ctx) {
  const config = await ctx.config();
  const machine = withHosts(await ctx.machine(config), ctx.opts.hosts);
  const extraChecks = ctx.probes.extraChecks ?? await loadExtraChecks(ctx, config);
  const doctor = await ctx.load("doctor");
  if (typeof doctor?.doctorCommand === "function") {
    return doctor.doctorCommand(ctx.passthrough, {
      config, machine, cwd: ctx.cwd, env: ctx.env, stdout: ctx.stdout, stderr: ctx.stderr, probes: ctx.probes.doctor ?? {}, extraChecks,
    });
  }
  const runDoctor = await ctx.fn("doctor", "runDoctor");
  const report = await runDoctor({
    config, machine, home: ctx.home(), project: ctx.opts.project ? path.resolve(ctx.cwd, ctx.opts.project) : ctx.cwd, env: ctx.env,
    mode: ctx.opts.live ? "live" : ctx.opts.starts ? "starts" : "static", hosts: ctx.opts.hosts, extraChecks,
    selfUpdate: !ctx.opts["no-self-update"], offline: Boolean(ctx.opts.offline), probes: ctx.probes.doctor ?? {},
  });
  const format = typeof doctor.formatDoctorReport === "function" ? doctor.formatDoctorReport : (value) => value.summary;
  ctx.emit(report, (value) => [format(value)]);
  return typeof doctor.exitCodeFor === "function" ? doctor.exitCodeFor(report) : report.exit_code;
}

async function installCmd(ctx) {
  const config = await ctx.config();
  const machine = withHosts(await ctx.machine(config), ctx.opts.hosts);
  if (ctx.sub === "rollback") {
    const rollback = await ctx.fn("install", "rollback");
    const result = await rollback({ config, machine, home: ctx.home(), env: ctx.env, probes: ctx.probes.install ?? {}, log: ctx.log });
    ctx.emit(result, (value) => [value.rolledBack ? "Rolled back to the previous install." : `Nothing was rolled back${value.reason ? `: ${value.reason}` : "."}`]);
    return result.rolledBack ? EXIT.ok : EXIT.failed;
  }
  let localBuild = null;
  if (ctx.opts["local-build"] !== undefined) {
    const home = path.resolve(ctx.cwd, ctx.opts.home);
    if (isRealHome(home)) throw new KitError("local-build-real-home", "--local-build installs a working tree only into a throwaway --home, never the real home.", { exit: EXIT.usage });
    localBuild = { dir: path.resolve(ctx.cwd, ctx.opts["local-build"]) };
  }
  const home = ctx.home();
  if (localBuild && isRealHome(home)) throw new KitError("local-build-real-home", "--local-build installs a working tree only into a throwaway --home, never the real home.", { exit: EXIT.usage });
  const install = await ctx.fn("install", "install");
  const result = await install({
    config, machine, ref: ctx.opts.ref, home, env: ctx.env, project: ctx.cwd, check: ctx.opts.check, by: "manual", localBuild,
    probes: ctx.probes.install ?? {}, log: ctx.log,
  });
  ctx.emit(result, (value) => [`Install: ${value.outcome}${value.reason ? `. ${value.reason}` : "."}`]);
  return typeof result.exit_code === "number" ? result.exit_code : EXIT.failed;
}

/**
 * The configs of the registered plugins: { configs, skipped }. A registered
 * plugin whose config cannot be loaded is not dropped quietly: it comes back
 * in `skipped` ({ plugin, config_file, reason }), and the caller turns it
 * into an owner notice and exit 1 (DESIGN.md §5.4, change-nothing with a
 * notice).
 */
async function registryConfigs(ctx, { current, only }) {
  const registryPath = await ctx.fn("self-update", "registryPath");
  const loadConfig = await ctx.fn("config", "loadConfig");
  const registry = readJson(registryPath(ctx.env), null) ?? {};
  const configs = [];
  const skipped = [];
  for (const [id, entry] of Object.entries(registry.plugins ?? {})) {
    if (only && id !== only) continue;
    if (current && id === current.plugin.id) continue;
    try {
      configs.push(loadConfig({ file: entry?.config_file, env: ctx.env }));
    } catch (error) {
      skipped.push({ plugin: id, config_file: entry?.config_file ?? null, reason: firstLine(error?.message ?? String(error), 300) });
    }
  }
  if (current && (!only || current.plugin.id === only)) configs.unshift(current);
  return { configs, skipped };
}

/**
 * One owner notice per skipped plugin, through the self-update module's
 * appendNotice when it has one (it keeps one open notice per plugin and
 * message, so the daily run does not repeat itself). Returns the lines.
 * Wording: draft for the owner's review (DESIGN.md §15).
 */
async function noticeSkipped(ctx, skipped) {
  if (!skipped.length) return [];
  const selfUpdateModule = await ctx.load("self-update");
  const lines = [];
  for (const entry of skipped) {
    const message = `${entry.plugin}: self-update checked nothing, because its registered config cannot be loaded (${entry.reason}). Reinstall the plugin to register it again.`;
    lines.push(message);
    if (typeof selfUpdateModule?.appendNotice !== "function") continue;
    try {
      selfUpdateModule.appendNotice({ env: ctx.env, plugin: entry.plugin, message });
    } catch (error) {
      ctx.stderr.write(`The notice for ${entry.plugin} could not be recorded: ${firstLine(error?.message ?? String(error), 200)}\n`);
    }
  }
  return lines;
}

async function selfUpdateCmd(ctx) {
  if (ctx.sub === "schedule") {
    const scheduleCommand = await ctx.fn("self-update", "scheduleCommand");
    return scheduleCommand({
      write: ctx.opts.write ? path.resolve(ctx.cwd, ctx.opts.write) : undefined, print: !ctx.opts.write, env: ctx.env, probes: ctx.probes["self-update"] ?? {},
      hour: ctx.opts.hour, minute: ctx.opts.minute, stdout: ctx.stdout, stderr: ctx.stderr,
    });
  }
  if (ctx.sub === "notices") {
    if (ctx.opts.ack !== undefined || ctx.opts["ack-all"]) {
      const acknowledgeNotices = await ctx.fn("self-update", "acknowledgeNotices");
      const result = ctx.opts["ack-all"] ? acknowledgeNotices({ env: ctx.env, all: true }) : acknowledgeNotices({ env: ctx.env, ids: [ctx.opts.ack] });
      ctx.emit(result ?? { acknowledged: true }, ["Acknowledged."]);
      return EXIT.ok;
    }
    const readNotices = await ctx.fn("self-update", "readNotices");
    const notices = readNotices({ env: ctx.env, unacknowledged: true });
    ctx.emit(notices, (list) => (list.length ? list.map((notice) => `${notice.id}  ${notice.at}  ${notice.plugin}: ${notice.message}`) : ["No notices."]));
    return EXIT.ok;
  }
  const many = Boolean(ctx.opts.all || ctx.opts.plugin);
  const current = await ctx.config({ optional: many });
  const { configs, skipped } = many ? await registryConfigs(ctx, { current, only: ctx.opts.plugin }) : { configs: [current], skipped: [] };
  const skippedLines = await noticeSkipped(ctx, skipped);
  const report = (lines) => lines.map((line) => `  ${line}`);
  if (!configs.length) {
    if (skipped.length) {
      ctx.emit({ entries: [], notices: skippedLines, skipped, exit_code: EXIT.failed }, ["Self-update:", ...report(skippedLines)]);
      return EXIT.failed;
    }
    if (ctx.opts.plugin) throw new KitError("plugin-not-registered", `No registered plugin ${ctx.opts.plugin} on this machine.`);
    ctx.emit({ entries: [], notices: [], exit_code: 0 }, ["No plugin is registered for self-update here; nothing to do."]);
    return EXIT.ok;
  }
  let machine = await ctx.machine(current ?? configs[0]);
  const mode = ctx.opts["report-only"] ? "report-only" : ctx.opts.live ? "live" : null;
  if (mode) machine = { ...machine, self_update: { ...machine.self_update, mode } };
  const selfUpdate = await ctx.fn("self-update", "selfUpdate");
  const ran = await selfUpdate({
    configs, machine, home: ctx.home(), env: ctx.env, trigger: ctx.opts.trigger ?? "manual", force: Boolean(ctx.opts.force),
    probes: ctx.probes["self-update"] ?? {}, log: ctx.log,
  });
  // A skipped plugin is change-nothing with a notice: exit 1, ahead of 3 and 4 (DESIGN.md §5.4).
  const result = skipped.length ? { ...ran, notices: [...(ran.notices ?? []), ...skippedLines], skipped, exit_code: EXIT.failed } : { ...ran };
  // The daily job also harvests taste verdicts (DESIGN.md §17.5): report-only, never edits a plugin, never changes the exit code.
  if ((ctx.opts.trigger ?? "manual") === "schedule") result.taste = await scheduledTaste(ctx, configs, machine);
  ctx.emit(result, (value) => [
    value.not_started ? `Self-update: ${value.reason}.` : `Self-update (${value.mode}):`,
    ...(value.entries ?? []).map((entry) => `  ${entry.plugin}: ${entry.decision}. ${entry.message ?? ""}`.trimEnd()),
    ...report(value.notices ?? []),
    ...report(value.taste?.lines ?? []),
  ]);
  return typeof result.exit_code === "number" ? result.exit_code : EXIT.failed;
}

/** The daily taste harvest after a scheduled self-update. Never throws and never changes the exit code. */
async function scheduledTaste(ctx, configs, machine) {
  try {
    const taste = await ctx.load("taste");
    if (typeof taste?.scheduledHarvest !== "function") return { ran: false, reason: "this kit copy has no taste module", lines: [] };
    const outcome = await taste.scheduledHarvest({ configs, machine, env: ctx.env, home: ctx.home(), now: ctx.probes.now, probes: ctx.probes.taste ?? {}, log: ctx.log });
    return { ran: outcome.ran, reason: outcome.reason ?? null, added: outcome.result?.added ?? {}, lines: outcome.lines ?? [] };
  } catch (error) {
    return { ran: false, reason: firstLine(error?.message ?? String(error), 200), lines: [`taste-fit: the harvest did not run (${firstLine(error?.message ?? String(error), 160)}).`] };
  }
}

async function ledgerCmd(ctx) {
  const config = await ctx.config();
  const name = config.ledger.name;
  if (ctx.sub === "append") {
    const appendLine = await ctx.fn("ledger", "appendLine");
    const line = appendLine({ name, line: await ctx.input(), env: ctx.env });
    ctx.emit(line, (value) => [`Ledger line ${value.id} written.`]);
    return EXIT.ok;
  }
  if (ctx.sub === "list" || ctx.sub === "summary") {
    const readLedger = await ctx.fn("ledger", "readLedger");
    const filter = Object.fromEntries(["project", "check", "kind", "since"].filter((key) => ctx.opts[key] !== undefined).map((key) => [key, ctx.opts[key]]));
    const { lines = [], bad_lines = [] } = readLedger({ name, env: ctx.env, filter }) ?? {};
    if (bad_lines.length) ctx.stderr.write(`${plural(bad_lines.length, "ledger line")} could not be read (line ${bad_lines.join(", ")}).\n`);
    if (ctx.sub === "list") {
      ctx.emit(lines, (list) => (list.length ? list.map((line) => `${line.at}  ${line.kind}  ${line.check}  ${line.project}  ${plural(line.findings?.length ?? 0, "finding")}`) : ["No ledger lines."]));
      return EXIT.ok;
    }
    const summarize = await ctx.fn("ledger", "summarize");
    const rows = summarize({ lines });
    ctx.emit(rows, (list) => (list.length ? list.map((row) => `${row.check} (${row.tier}): ${plural(row.runs, "run")}, ${plural(row.findings, "finding")}, ${row.real} real, ${row.p99} p99, ${row.minutes} min`) : ["No ledger lines."]));
    return EXIT.ok;
  }
  // ci
  const machine = await ctx.machine(config);
  const ciLine = await ctx.fn("ledger", "ciLine");
  const appendLine = await ctx.fn("ledger", "appendLine");
  let github = ctx.probes.github;
  if (!github) {
    const createGitHub = await ctx.fn("git-compare", "createGitHub");
    const ghAccount = await ctx.fn("config", "ghAccount");
    github = createGitHub({ account: ghAccount(config, machine), env: ctx.env });
  }
  const line = await ciLine({ config, github, sha: ctx.opts.sha, runId: ctx.opts.run, now: ctx.probes.now });
  const written = appendLine({ name, line, env: ctx.env });
  ctx.emit(written, (value) => [`CI line ${value.id} written: ${value.ci_minutes} CI minutes.`]);
  return EXIT.ok;
}

async function deltaCmd(ctx) {
  if (ctx.sub === "plan") {
    const planDelta = await ctx.fn("delta", "planDelta");
    const input = await ctx.input();
    const plan = planDelta(input);
    // The plan file carries its input, so `delta merge --plan <file>` has both.
    const out = { ...plan, input };
    ctx.emit(out, (value) => [
      `Delta plan: ${value.mode}${value.full_reason ? ` (${value.full_reason})` : ""}.`,
      `Touched surfaces: ${(value.touched_surfaces ?? []).map((entry) => entry.id ?? entry).join(", ") || "none"}.`,
      `Re-check: ${(value.recheck ?? []).join(", ") || "none"}. Carried: ${(value.carried ?? []).join(", ") || "none"}.`,
      "Save the --json output as the plan file for kit delta merge.",
    ]);
    return EXIT.ok;
  }
  const file = path.resolve(ctx.cwd, ctx.opts.plan);
  const saved = readJson(file, null);
  if (!saved || typeof saved !== "object") throw usageError(`--plan ${file} cannot be read as JSON.`);
  const { input, ...plan } = saved;
  if (!input) throw usageError(`--plan ${file} holds no input; save the output of kit delta plan --json and pass that.`);
  const answer = await ctx.input();
  if (!answer || typeof answer !== "object" || Array.isArray(answer)) throw usageError("kit delta merge reads the reviewer's answer as one JSON object.");
  const { run: runInfo = {}, ...reviewer } = answer;
  const mergeDelta = await ctx.fn("delta", "mergeDelta");
  const output = mergeDelta({ input, plan, reviewer });
  let line = null;
  if (ctx.opts.append) {
    const config = await ctx.config();
    const toLedgerLine = await ctx.fn("delta", "toLedgerLine");
    const appendLine = await ctx.fn("ledger", "appendLine");
    line = appendLine({ name: config.ledger.name, line: toLedgerLine({ input, output, run: { plugin: config.plugin.id, ...runInfo } }), env: ctx.env });
  }
  ctx.emit(output, () => [`Delta merged${line ? `; ledger line ${line.id} written` : ""}.`]);
  return EXIT.ok;
}

async function reportEnvCmd(ctx) {
  const config = await ctx.config();
  const plugin = config.plugin.id;
  if (ctx.sub === "list") {
    const listEnvReports = await ctx.fn("report-env", "listEnvReports");
    const reports = listEnvReports({ plugin, env: ctx.env, open: !ctx.opts.all });
    ctx.emit(reports, (list) => (list.length ? list.map((report) => `${report.fingerprint}  ${report.kind}  ${report.subject}: ${report.detail}`) : ["No environment reports."]));
    return EXIT.ok;
  }
  if (ctx.sub === "resolve") {
    const resolveEnvReport = await ctx.fn("report-env", "resolveEnvReport");
    const resolved = resolveEnvReport({ plugin, fingerprint: ctx.args[0], env: ctx.env, note: ctx.opts.note });
    ctx.emit({ fingerprint: ctx.args[0], resolved: Boolean(resolved) }, [resolved ? `Resolved ${ctx.args[0]}.` : `No open report ${ctx.args[0]}.`]);
    return resolved ? EXIT.ok : EXIT.failed;
  }
  const recordEnvReport = await ctx.fn("report-env", "recordEnvReport");
  const stored = recordEnvReport({ plugin, report: await ctx.input(), env: ctx.env });
  ctx.emit(stored, (value) => [`Environment report ${value.fingerprint ?? ""} recorded.`.replace("  ", " ")]);
  return EXIT.ok;
}

async function triggerPlugins(ctx, config, choice) {
  if (choice === "self") return [{ id: config.plugin.id, dir: config._pluginRoot }];
  if (Array.isArray(choice)) return choice.map(({ id, dir }) => ({ id, dir: path.resolve(ctx.cwd, dir) }));
  const registryPath = await ctx.fn("self-update", "registryPath");
  const registry = readJson(registryPath(ctx.env), null) ?? {};
  const plugins = Object.entries(registry.plugins ?? {}).map(([id, entry]) => ({ id, dir: path.dirname(entry.config_file) }));
  if (!plugins.length) throw new KitError("no-installed-plugins", "No plugin is registered on this machine; pass --plugins self or <id>=<dir>,...");
  return plugins;
}

async function triggerCmd(ctx) {
  const config = await ctx.config();
  const loadCorpus = await ctx.fn("trigger", "loadCorpus");
  const corpusFile = async () => {
    if (ctx.opts.public) {
      if (!config.trigger?.public_corpus) throw usageError("--public needs trigger.public_corpus in the kit config.");
      return path.resolve(config._repoRoot, config.trigger.public_corpus);
    }
    if (ctx.opts.corpus) return path.resolve(ctx.cwd, ctx.opts.corpus);
    const corpusPath = await ctx.fn("trigger", "corpusPath");
    return corpusPath(ctx.env);
  };
  const file = await corpusFile();
  if (ctx.sub === "validate-corpus") {
    // validateCorpus also names every label whose skill the plugins under test lack, which a run refuses (DESIGN.md §8.5).
    const validateCorpus = (await ctx.load("trigger")).validateCorpus;
    const plugins = await triggerPlugins(ctx, config, ctx.opts.plugins ?? "self");
    const corpus = validateCorpus ? validateCorpus({ file, env: ctx.env, plugins }) : loadCorpus({ file, env: ctx.env });
    const total = corpus.counts?.total ?? corpus.cases?.length ?? 0;
    ctx.emit({ file, problems: corpus.problems, counts: corpus.counts, sha256: corpus.sha256, notes: corpus.notes ?? [] }, () => [
      `Corpus ${file}: ${plural(total, "case")}, ${plural(corpus.problems?.length ?? 0, "problem")}.`,
      ...(corpus.problems ?? []).slice(0, 20).map((problem) => `  ${describeCorpusProblem(problem)}`),
      ...(corpus.notes ?? []).map((note) => `  Note: ${note}`),
    ]);
    return corpus.problems?.length ? EXIT.failed : EXIT.ok;
  }
  // --home names where the throwaway trial homes are made (default: TMPDIR); the real home never.
  let trialDir;
  if (ctx.opts.home !== undefined) {
    const given = ctx.opts.home === "~" || ctx.opts.home.startsWith("~/") ? path.join(ctx.env.HOME ?? os.homedir(), ctx.opts.home.slice(1)) : path.resolve(ctx.cwd, ctx.opts.home);
    if (isRealHome(given)) throw usageError("trigger-test --home names the folder the throwaway trials are made in, never the real home. Give a throwaway folder, or leave --home out (trials go under TMPDIR).");
    trialDir = given;
  }
  let machine = await ctx.machine(config);
  if (ctx.opts["codex-auth"]) machine = { ...machine, trigger: { ...machine.trigger, codex_auth: ctx.opts["codex-auth"] } };
  const trigger = await ctx.load("trigger");
  const runTriggerTest = await ctx.fn("trigger", "runTriggerTest");
  const corpus = loadCorpus({ file, env: ctx.env });
  const result = await runTriggerTest({
    corpus,
    hosts: ctx.opts.hosts ?? (Array.isArray(machine.hosts) ? machine.hosts : HOSTS),
    plugins: await triggerPlugins(ctx, config, ctx.opts.plugins ?? "self"),
    env: ctx.env,
    machine,
    budget: {
      budget_usd: ctx.opts["budget-usd"] ?? machine.trigger.budget_usd,
      per_case_usd: ctx.opts["per-case-usd"] ?? machine.trigger.per_case_usd,
      codex_max_cases: machine.trigger.codex_max_cases,
      max_cases: ctx.opts["max-cases"] ?? null,
    },
    gate: { ...(trigger.DEFAULT_GATE ?? {}), ...(ctx.opts["gate-min-pass"] !== undefined ? { min_pass_rate: ctx.opts["gate-min-pass"] } : {}) },
    concurrency: ctx.opts.concurrency ?? 3,
    ownerInstructions: Boolean(ctx.opts["with-owner-instructions"]),
    // The public lane loads one plugin: cases for other plugins pass when they route to none of the loaded ones (§8.7).
    onlyLoaded: Boolean(ctx.opts.public),
    ...(trialDir ? { trialDir } : {}),
    probes: ctx.probes.trigger ?? {},
    log: ctx.log,
  });
  ctx.emit(result.summary ?? result, (summary) => [
    ctx.opts["with-owner-instructions"] ? "Trigger test: a report only (the owner's instructions were loaded), never the gate."
      : `Trigger test: ${summary?.gate_met ? "gate met" : "gate not met"}.`,
    ...(summary?.gate_problems ?? []).slice(0, 20).map((problem) => `  ${problem}`),
  ]);
  return typeof result.exit_code === "number" ? result.exit_code : EXIT.failed;
}

const describeCorpusProblem = (problem) => {
  if (typeof problem === "string") return problem;
  const where = problem?.line ? `line ${problem.line}: ` : problem?.id ? `${problem.id}: ` : "";
  return problem?.message ? `${where}${problem.message}` : JSON.stringify(problem);
};

const describeProblem = (problem) => {
  const detail = problem.code === "changed" && problem.expected && problem.actual
    ? ` (manifest ${String(problem.expected).slice(0, 12)}, found ${String(problem.actual).slice(0, 12)})`
    : problem.code === "version-mismatch" ? ` (manifest ${problem.expected ?? "?"}, found ${problem.actual ?? "?"})`
      : problem.actual && problem.code !== "extra" && problem.code !== "missing" ? ` (${problem.actual})` : "";
  return `  ${problem.code} ${problem.path}${detail}`;
};

async function checkCopyCmd(ctx) {
  const checkCopy = await ctx.fn("check-copy", "checkCopy");
  const dir = path.resolve(ctx.cwd, ctx.opts["kit-dir"] ?? ctx.kitDir);
  const config = ctx.opts.config !== undefined || ctx.opts.upstream ? await ctx.config() : null;
  const local = checkCopy({ kitDir: dir });
  let upstream = null;
  if (ctx.opts.upstream) {
    if (config.kit.role === "upstream") upstream = { skipped: true, ok: true, reason: "this repo is the kit's upstream" };
    else {
      const checkUpstream = await ctx.fn("check-copy", "checkUpstream");
      upstream = await checkUpstream({ kitDir: dir, upstream: config.kit.upstream, fetchText: ctx.probes.fetchText, required: ctx.opts.upstream === "required" });
    }
  }
  const ok = local.ok && (upstream?.ok ?? true);
  ctx.emit({ ok, kit_dir: dir, local, upstream }, () => {
    const lines = local.ok
      ? [`Kit copy: identical to its manifest (kit ${local.kit_version}, ${plural(local.files, "file")}).`]
      : [`Kit copy: ${plural(local.problems.length, "problem")} against its manifest in ${dir}.`, ...local.problems.map(describeProblem)];
    if (upstream?.skipped) lines.push("Upstream check skipped: this repo is the kit's upstream.");
    else if (upstream?.published === true) {
      lines.push(upstream.ok ? `Upstream manifest: identical (${upstream.url}).` : `Upstream manifest: ${plural(upstream.problems.length, "difference")} (${upstream.url}).`);
      if (!upstream.ok) lines.push(...upstream.problems.map(describeProblem));
    } else if (upstream?.published === false) {
      lines.push(`Note: no upstream manifest is published yet at ${upstream.url}, so there is nothing to compare.${upstream.ok ? "" : " This run requires one, so it fails."}`);
    } else if (upstream) {
      lines.push(`Upstream manifest could not be checked${upstream.url ? ` (${upstream.url})` : ""}: ${upstream.problems.map((problem) => problem.actual ?? problem.code).join("; ")}.${upstream.ok ? "" : " This run requires it, so it fails."}`);
    }
    return lines;
  });
  return ok ? EXIT.ok : EXIT.failed;
}

async function manifestCmd(ctx) {
  const config = await ctx.config();
  const writeManifest = await ctx.fn("check-copy", "writeManifest");
  const dir = path.resolve(ctx.cwd, ctx.opts["kit-dir"] ?? ctx.kitDir);
  const manifest = writeManifest({ kitDir: dir, config, ...(ctx.probes.run ? { run: ctx.probes.run } : {}) });
  ctx.emit(manifest, (value) => [`Wrote ${path.join(dir, "manifest.json")} (kit ${value.kit_version}, ${plural(Object.keys(value.files).length, "file")}).`]);
  return EXIT.ok;
}

async function ciPlanCmd(ctx) {
  const config = await ctx.config();
  const run = ctx.probes.run ?? spawnSync;
  const lane = ctx.opts.run;
  if (lane && !ctx.opts.print) {
    const runLane = await ctx.fn("ci-plan", "runLane");
    return runLane({
      lane, config, root: config._repoRoot, base: ctx.opts.base, head: ctx.opts.head, env: ctx.env, run,
      now: ctx.probes.now ?? Date.now, stdout: ctx.stdout,
    });
  }
  const shown = lane ?? "required";
  if (shown !== "required") {
    const command = shown === "release" ? config.ci.commands.full : config.ci.lanes.nightly.command ?? null;
    ctx.emit({ lane: shown, command }, [`${shown === "release" ? "Release" : "Nightly"} lane runs: ${command ?? "nothing (no lanes.nightly.command)"}`]);
    return EXIT.ok;
  }
  const planRequired = await ctx.fn("ci-plan", "planRequired");
  const { changed, selection } = planRequired({ config, root: config._repoRoot, base: ctx.opts.base, head: ctx.opts.head, run });
  ctx.emit({ lane: shown, changed, selection, lint: config.ci.commands.lint ?? null }, () => [
    changed.paths === null ? `Changed paths: cannot tell (${changed.reason}).` : `Changed paths since ${String(changed.base_used).slice(0, 7)}: ${changed.paths.length} (${changed.reason}).`,
    selection.all ? `Tests: all (${selection.reasons.join(", ")}).` : `Tests: ${selection.groups.join(", ") || "none"} (${plural(selection.files.length, "file")}).`,
    ...selection.files.map((file) => `  ${file}`),
    ...selection.warnings.map((warning) => `Warning: ${warning}`),
  ]);
  return EXIT.ok;
}

async function hostVersionsCmd(ctx) {
  const config = await ctx.config();
  const readHostVersions = await ctx.fn("host-versions", "readHostVersions");
  const npmSpecs = await ctx.fn("host-versions", "npmSpecs");
  const pins = readHostVersions({ root: config._repoRoot });
  if (ctx.opts.tool !== undefined) {
    const toolPin = await ctx.fn("host-versions", "toolPin");
    const pin = toolPin(pins, ctx.opts.tool);
    ctx.emit(pin, (value) => [value.spec]);
    return EXIT.ok;
  }
  if (ctx.opts.npm && !ctx.json) {
    ctx.say(npmSpecs(pins).join(" "));
    return EXIT.ok;
  }
  const toolPins = await ctx.fn("host-versions", "toolPins");
  ctx.emit(pins, (value) => [
    ...["claude", "codex"].map((host) => `${host === "claude" ? "Claude Code" : "Codex"}: ${value.hosts[host].package}@${value.hosts[host].version}`),
    ...toolPins(value).map((tool) => `Tool: ${tool.name}@${tool.version} (${tool.why})`),
  ]);
  return EXIT.ok;
}

/** The plugins a taste command covers: --plugin, else --all (registered plugins and this one), else this plugin. */
async function tastePlugins(ctx, config) {
  if (ctx.opts.plugin) return [ctx.opts.plugin];
  const own = config?.plugin?.id ? [config.plugin.id] : [];
  if (!ctx.opts.all) {
    if (!own.length) throw usageError(`kit taste ${ctx.sub} needs --plugin <id> or --all here (no kit.config.json was found).`);
    return own;
  }
  const registryPath = await ctx.fn("self-update", "registryPath");
  const registry = readJson(registryPath(ctx.env), null) ?? {};
  return [...new Set([...own, ...Object.keys(registry.plugins ?? {})])];
}

/** The host session a record is made from, from the host's own environment variables (no content). */
const sessionFromEnv = (env) => {
  if (env.CODEX_THREAD_ID) return { host: "codex", id: String(env.CODEX_THREAD_ID).slice(0, 120) };
  const claude = env.CLAUDE_CODE_SESSION_ID ?? env.CLAUDE_SESSION_ID;
  if (claude) return { host: "claude", id: String(claude).slice(0, 120) };
  if (env.CLAUDECODE === "1") return { host: "claude", id: null };
  return null;
};

/**
 * The record's input: JSON on stdin or --input, or the flags the plugins'
 * skills use (--skill, --situation '<json>', --artifact <path>). With any of
 * those flags and no --input, stdin is not read, so a call from a skill never
 * waits on it. Flags fill what the JSON leaves out.
 */
async function recordInput(ctx) {
  const flags = ["skill", "situation", "artifact"].filter((name) => ctx.opts[name] !== undefined);
  const input = flags.length && ctx.opts.input === undefined ? {} : await ctx.input();
  if (!flags.length) return input;
  if (!input || typeof input !== "object" || Array.isArray(input)) throw usageError("kit taste record reads one JSON object.");
  const out = { ...input };
  if (ctx.opts.skill !== undefined) out.skill = ctx.opts.skill;
  if (ctx.opts.situation !== undefined) {
    let parsed;
    try { parsed = JSON.parse(ctx.opts.situation); } catch (error) {
      throw usageError(`kit taste record --situation takes a JSON object of short labels (${firstLine(error.message, 120)}).`);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw usageError("kit taste record --situation takes a JSON object of short labels.");
    out.situation = { ...(input.situation ?? {}), ...parsed };
  }
  if (ctx.opts.artifact !== undefined) out.artifacts = [...(input.artifacts ?? []), path.resolve(ctx.cwd, ctx.opts.artifact)];
  return out;
}

const percent = (value) => (value === null || value === undefined ? "no threads yet" : `${Math.round(value * 100)}%`);

async function tasteCmd(ctx) {
  const taste = await ctx.load("taste");
  const config = await ctx.config({ optional: true });
  const machine = await ctx.machine(config ?? undefined);
  if (ctx.sub === "record") {
    const input = await recordInput(ctx);
    const plugin = ctx.opts.plugin ?? input?.plugin ?? config?.plugin?.id;
    if (!plugin) throw usageError("kit taste record needs --plugin <id> (no kit.config.json was found).");
    const settings = taste.tasteSettings(machine);
    const event = taste.recordShown({
      plugin, input: { ...input, cwd: input?.cwd ?? ctx.cwd, session: input?.session ?? sessionFromEnv(ctx.env) },
      settings, env: ctx.env, now: ctx.probes.now,
    });
    ctx.emit(event, (value) => [`Recorded a showing for ${value.plugin} (${value.id}).`]);
    return EXIT.ok;
  }
  if (ctx.sub === "import" && !ctx.opts["from-backup"]) {
    const result = taste.importSet({
      format: ctx.opts.format, files: ctx.args.map((file) => path.resolve(ctx.cwd, file)), plugin: ctx.opts.plugin ?? null,
      machine, env: ctx.env, now: ctx.probes.now, dryRun: Boolean(ctx.opts["dry-run"]),
    });
    ctx.emit(result, (value) => [
      `Taste import${value.dry_run ? " (dry run, nothing written)" : ""}: ${Object.entries(value.added).map(([id, count]) => `${id} ${count} new`).join(", ") || "nothing new"}; ${value.already} already there; ${plural(value.skipped.length, "row")} skipped.`,
      ...summariseSkips(value.skipped),
    ]);
    return EXIT.ok;
  }
  const plugins = await tastePlugins(ctx, config);
  if (ctx.sub === "import") {
    const backup = await ctx.load("taste-backup");
    const settings = taste.tasteSettings(machine);
    const restored = [];
    for (const plugin of plugins) {
      const result = await backup.restoreStore({ plugin, dir: taste.storeDir({ plugin, settings, env: ctx.env }), settings, probes: ctx.probes.tasteBackup ?? {} });
      restored.push({ plugin, ...result });
    }
    ctx.emit(restored, (list) => list.map((entry) => `${entry.plugin}: ${entry.restored.reduce((sum, file) => sum + file.added, 0)} entries restored from the backup (${plural(entry.restored.length, "file")}).`));
    return EXIT.ok;
  }
  if (ctx.sub === "harvest") {
    const result = await taste.harvest({
      targets: plugins, machine, env: ctx.env, home: ctx.home(), since: ctx.opts.since, until: ctx.opts.until, hosts: ctx.opts.hosts ?? ["claude", "codex"],
      dryRun: Boolean(ctx.opts["dry-run"]), now: ctx.probes.now, roots: ctx.probes.tasteRoots ?? {}, probes: ctx.probes.taste ?? {}, log: ctx.log,
    });
    ctx.emit(result, (value) => [
      `Taste harvest ${value.window.since.slice(0, 10)} to ${value.window.until.slice(0, 10)}${value.dry_run ? " (dry run, nothing written)" : ""}: ${plural(value.files.claude, "Claude Code session")}, ${plural(value.files.codex, "Codex session")}; ${plural(value.counts.owner_turns, "owner turn")}, ${plural(value.counts.verdicts, "verdict")} for these plugins.`,
      ...Object.entries(value.added).map(([plugin, count]) => `  ${plugin}: ${plural(count, "new case")}.`),
      ...(value.already ? [`  ${plural(value.already, "case")} already stored.`] : []),
      ...(value.counts.unattributed ? [`  ${plural(value.counts.unattributed, "verdict")} followed output that no plugin can be credited with, so ${value.counts.unattributed === 1 ? "it was" : "they were"} left out.`] : []),
      ...(value.errors.length ? [`  ${plural(value.errors.length, "session file")} could not be read.`] : []),
      ...Object.entries(value.backup ?? {}).filter(([, entry]) => entry?.error).map(([, entry]) => `  ${entry.error}`),
    ]);
    return EXIT.ok;
  }
  if (ctx.sub === "report") {
    const settings = taste.tasteSettings(machine);
    const reports = plugins.map((plugin) => {
      const store = taste.readStore({ plugin, settings, env: ctx.env });
      return taste.tasteReport({ plugin, store, since: ctx.opts.since, until: ctx.opts.until, split: ctx.opts.split ?? "all" });
    });
    ctx.emit(reports, (list) => list.flatMap((value) => [
      `${value.plugin}: ${plural(value.verdicts, "verdict")} (${VERDICT_LINE(value.by_verdict)}), ${plural(value.threads, "piece")}${value.split !== "all" ? `, ${value.split} cases only` : ""}.`,
      `  Approved at first showing: ${percent(value.first_showing_acceptance)}. Rounds to approval: ${value.rounds_to_approval.mean ?? "none approved yet"}${value.rounds_to_approval.median !== null ? ` (median ${value.rounds_to_approval.median})` : ""}.`,
      ...(value.rejection_reasons.length ? [`  Why the owner said no or asked for changes: ${value.rejection_reasons.slice(0, 6).map((row) => `${row.reason} ${row.count}`).join(", ")}.`] : []),
      ...(value.misroutes.length ? [`  Sent to the wrong plugin: ${value.misroutes.map((row) => `${row.count} to ${row.to}`).join(", ")}.`] : []),
      ...value.lessons.slice(0, 5).map((lesson) => `  Lesson candidate: ${lesson.reason} (${lesson.count}), ${lesson.scope === "plugin" ? `recurs in ${lesson.situations.length} situations` : lesson.scoped_to ? `only in ${lesson.scoped_to}` : "situation unknown, so it stays with its cases"}${lesson.scoped_to && lesson.unknown_situation ? ` (${lesson.unknown_situation} more in an unknown situation)` : ""}.`),
    ]));
    return EXIT.ok;
  }
  if (ctx.sub === "status") {
    const statuses = plugins.map((plugin) => taste.tasteStatus({ plugin, machine, env: ctx.env, now: ctx.probes.now }));
    ctx.emit(statuses, (list) => list.flatMap((value) => [
      `${value.plugin}: ${value.store.kind} store at ${value.store.dir}${value.store.exists ? "" : " (empty)"}; ${plural(value.counts.cases, "case")} (${plural(value.counts.holdout, "holdout")}), ${plural(value.counts.events, "recorded showing")}, ${plural(value.counts.cycles, "cycle")}.`,
      `  Upgrade cycle: ${value.cadence.next_due ? `${value.cadence.due ? "due since" : "next due"} ${value.cadence.next_due.slice(0, 10)}` : "not scheduled yet (no cases)"}. Last harvest: ${value.last_harvest ? value.last_harvest.slice(0, 10) : "never"}. Daily harvest: ${value.daily_harvest ? "on" : "off"}. Backup: ${value.backup}.`,
      ...(value.conflicts.length ? [`  Sync conflict copies here (not read): ${value.conflicts.join(", ")}.`] : []),
      ...(value.bad_lines ? [`  ${plural(value.bad_lines, "line")} could not be read.`] : []),
    ]));
    return EXIT.ok;
  }
  // cycle
  if (plugins.length !== 1) throw usageError("kit taste cycle records one plugin's cycle; pass --plugin <id>.");
  const cycle = taste.recordCycle({
    plugin: plugins[0], machine, env: ctx.env, now: ctx.probes.now,
    input: { outcome: ctx.opts.outcome, summary: ctx.opts.summary ? path.resolve(ctx.cwd, ctx.opts.summary) : null, version: ctx.opts.version ?? null, cases: ctx.opts.cases ?? null, note: ctx.opts.note ?? null },
  });
  ctx.emit(cycle, (value) => [`Recorded a ${value.outcome} upgrade cycle for ${value.plugin}; the next one is counted from today.`]);
  return EXIT.ok;
}

const VERDICT_LINE = (counts) => ["approve", "reject", "correct", "redirect"].map((kind) => `${counts[kind] ?? 0} ${kind}`).join(", ");

const summariseSkips = (skipped) => {
  const reasons = new Map();
  for (const entry of skipped) reasons.set(entry.reason, (reasons.get(entry.reason) ?? 0) + 1);
  return [...reasons].map(([reason, count]) => `  Skipped ${count}: ${reason}.`);
};

const RUNNERS = Object.freeze({
  doctor: doctorCmd, install: installCmd, "self-update": selfUpdateCmd, ledger: ledgerCmd, delta: deltaCmd, "report-env": reportEnvCmd,
  "trigger-test": triggerCmd, "check-copy": checkCopyCmd, manifest: manifestCmd, "ci-plan": ciPlanCmd, "host-versions": hostVersionsCmd,
  taste: tasteCmd,
});

/**
 * Runs one kit command and resolves its exit code. Nothing here calls
 * process.exit, so tests and the launcher can call it in-process.
 *
 * options: { modules, env, stdout, stderr, stdin, cwd, probes, kitDir }
 *   modules  { <name>: module object | () => Promise<module> } overriding lib/<name>.mjs
 *   probes   per-command fakes: doctor, install, self-update, trigger (objects passed
 *            to that module as `probes`), github, fetchText, run, now, extraChecks
 */
export async function main(argv = process.argv.slice(2), options = {}) {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    if (error?.exit === EXIT.usage) {
      stderr.write(`kit: ${error.message}\n\n${usageText(SPEC[argv[0]] ? argv[0] : null)}`);
      return EXIT.usage;
    }
    throw error;
  }
  if (parsed.help) {
    stdout.write(usageText(parsed.command));
    return EXIT.ok;
  }
  const ctx = makeContext(parsed, options);
  try {
    const code = await RUNNERS[parsed.command](ctx);
    return Number.isInteger(code) ? code : EXIT.failed;
  } catch (error) {
    const exit = Number.isInteger(error?.exit) ? error.exit : EXIT.failed;
    stderr.write(`${ctx.label}: ${error?.message ?? error}\n`);
    const details = Array.isArray(error?.errors) ? error.errors : Array.isArray(error?.details?.errors) ? error.details.errors : null;
    if (details) for (const line of details.slice(0, 10)) stderr.write(`  ${line}\n`);
    if (ctx.env.HARNESS_KIT_DEBUG === "1" && error?.stack) stderr.write(`${error.stack}\n`);
    return exit;
  }
}

const invokedDirectly = (() => {
  try { return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();

if (invokedDirectly) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (error) => { process.stderr.write(`kit: ${error?.stack ?? error}\n`); process.exitCode = EXIT.failed; },
  );
}
