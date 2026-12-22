/**
 * Breaker and cabinet runs (7.0): which agent runs them, on which model, over
 * which part of the product, and what they leave in the review ledger.
 *
 *   super-outer review plan    decide the runner, the seat model and delta or
 *                              full, and write the brief both runners follow
 *   super-outer review run     hand a plan to the other agent through consult
 *                              (a throwaway copy, the answer read from a file)
 *   super-outer review record  merge an answer into the ledger
 *   super-outer review escaped record a problem a run missed, found later
 *   super-outer review ledger  every finding of a check, with its latest status
 *   super-outer review grade   recall per stage on the answer keys (src/review-grade.mjs)
 *
 * The rules that decide delta or full, and the formats, come from the harness
 * kit (harness-kit/lib/delta.mjs, ledger.mjs, report-env.mjs and the schemas
 * delta-input, delta-output, ledger-line and env-report). This module only
 * gathers what they need from the project and the ledger, and chooses the
 * runner. Environment problems never become findings: they go to the kit's
 * report-env store, and a run they stopped is written as environment-blocked.
 *
 * Node ESM, no dependencies. Git, the clock, the kit and the other agent are
 * injectable so tests make no model call and touch no real home.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { assertValid, loadSchema, validate } from "../harness-kit/lib/schema.mjs";
import { configHome, firstLine, newId, pluginDataDir, readJson, redact, writeJsonAtomic } from "../harness-kit/lib/util.mjs";
import { consult } from "./gearbox/consult.mjs";
import { maxTier, readFiles } from "./review-ladder.mjs";
import { currentHost } from "./gearbox/store.mjs";

export const PLUGIN = "super-outer";
export const CHECKS = Object.freeze({
  breaker: Object.freeze({ skill: "break-the-service", label: "breaker", units: "probes" }),
  cabinet: Object.freeze({ skill: "test-with-a-user-cabinet", label: "cabinet", units: "seats" }),
});
export const RUNNERS = Object.freeze(["claude", "codex", "auto"]);
export const TIERS = Object.freeze(["T0", "T1", "T2", "T3"]);
/** Delta runs after a full run before the next run must be full (the kit's N), which is also the cabinet's fix-round limit. */
export const MAX_DELTAS = 3;
export const SURFACES_FILE = ".engineering/super-outer/review-surfaces.json";
export const DEFAULT_IGNORE = Object.freeze([".engineering/**"]);
export const CLAUDE_SEATS = Object.freeze({
  reading: Object.freeze({ alias: "sonnet", model: "claude-sonnet-5-5", name: "Sonnet 5.5", effort: "medium" }),
  deep: Object.freeze({ alias: "opus", model: "claude-opus-5-5", name: "Opus 5.5", effort: "high" }),
});
const PLAN_SCHEMA = "super-outer/review-plan@1";
const KIT_LIB = new URL("../harness-kit/lib/", import.meta.url);
const KIT_MODULES = Object.freeze(["ledger.mjs", "delta.mjs", "report-env.mjs"]);
const ANSWER_FIELDS = Object.freeze(["model", "completed", "earlier", "new_findings", "env_reports", "minutes", "report"]);
const ENV_KINDS = Object.freeze([...loadSchema("env-report").properties.kind.enum]);

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

export class ReviewError extends Error {
  constructor(code, message, { exit = 1, details } = {}) {
    super(message);
    this.name = "ReviewError";
    this.code = code;
    this.exit = exit;
    if (details !== undefined) this.details = details;
  }
}

// ---------------------------------------------------------------------------
// The harness kit's ledger, delta and report-env modules.

/** True when this copy carries the kit modules a review run needs. */
export const kitPresent = () => KIT_MODULES.every((name) => fs.existsSync(fileURLToPath(new URL(name, KIT_LIB))));

export async function loadKit() {
  if (!kitPresent()) {
    throw new ReviewError("kit-missing", "This copy of Super-outer lacks the harness kit's review ledger (harness-kit/lib/ledger.mjs, delta.mjs and report-env.mjs), so a breaker or cabinet run cannot be planned or recorded. Install Super-outer again from GitHub.");
  }
  const [ledger, delta, reportEnv] = await Promise.all(KIT_MODULES.map((name) => import(new URL(name, KIT_LIB).href)));
  return { ledger, delta, reportEnv };
}

// ---------------------------------------------------------------------------
// The review ladder (T0-T3) as it applies to the breaker and the cabinet.

const LADDER = Object.freeze({
  T0: Object.freeze({ runs: false, scope: "none", other_model: false, says: "Wording, style, a rename, a config value or docs: the ladder calls for no breaker or cabinet. Run one only because the owner asked." }),
  T1: Object.freeze({ runs: true, scope: "delta", other_model: false, says: "A follow-up inside reviewed scope: re-run only the seats or probes on the surfaces the change touched, and re-check earlier findings." }),
  T2: Object.freeze({ runs: true, scope: "new-surface", other_model: false, says: "New behaviour: run on the new or changed surface; add the new surface to the surface map first." }),
  T3: Object.freeze({ runs: true, scope: "full", other_model: true, says: "Release, overhaul or a protected path: a full run on the other agent's model." }),
});

/** A protected path is always T3, whatever tier was given; no tier given means T2. */
export function effectiveTier({ tier, protectedPath = false } = {}) {
  if (tier !== undefined && tier !== null && !TIERS.includes(tier)) throw new ReviewError("bad-tier", `The tier must be one of ${TIERS.join(", ")}.`, { exit: 2 });
  if (protectedPath) return "T3";
  return tier ?? "T2";
}

export function ladderStep(tier) {
  return { tier, ...LADDER[tier] };
}

// ---------------------------------------------------------------------------
// Choosing the runner.

// "on codex", "via codex", "through codex" and "use codex" ask for a runner on
// their own. "in", "with", "using" and "by" ask only after a run word within a
// few words ("run it in codex", "test the login page with codex"), and never
// across "I built" or "made": "the flow I built in codex" says where something
// was made, not who should test it.
const RUN_WORD = String.raw`(?:run|running|rerun|re-run|do|start|break|test|try|review|check|cabinet|breaker|seats?)\b`;
const NOT_BETWEEN = String.raw`(?:i|we|you|they|he|she|built|made|wrote|written|created|coded|developed|generated|designed|shipped|started|fixed|changed|edited|updated)`;
const AFTER_RUN_WORD = String.raw`(?<=\b${RUN_WORD}(?:\s+(?!${NOT_BETWEEN}\b)[\w'-]+){0,4}\s+)`;
const runnerAsk = (agent, tail = "") => new RegExp([
  String.raw`\b(?:on|via|through|use)\s+(?:the\s+)?${agent}\b${tail}`,
  String.raw`${AFTER_RUN_WORD}(?:in|with|using|by)\s+(?:the\s+)?${agent}\b${tail}`,
  String.raw`\b(?:have|let)\s+${agent}\b${tail}`,
].join("|"), "gi");
const CODEX_ASK = new RegExp(`${runnerAsk("codex").source}|\\bcodex\\s+(?:runner|seats?)\\b`, "gi");
const CLAUDE_ASK = runnerAsk("claude", String.raw`(?!\s*code)`);
const CLAUDE_LOW = /\bclaude(?:'s)?\s+(?:budget|credits?|quota|usage|allowance|limits?|tokens?|plan)\s+(?:is\s+|are\s+|has\s+|have\s+)?(?:low|running\s+low|running\s+out|nearly\s+out|almost\s+out|out|gone|used\s+up|exhausted|maxed(?:\s+out)?)\b|\b(?:low|short|out)\s+on\s+claude\b|\bclaude\s+is\s+(?:low|running\s+low|out|maxed(?:\s+out)?)\b|\b(?:save|spare)\s+(?:my\s+)?claude\b/i;
const NEGATION = /\b(?:not|don't|dont|do\s+not|never|without|no)\b[^.,;!?]{0,20}$/i;

const asks = (pattern, text) => [...text.matchAll(pattern)].map((match) => ({
  index: match.index,
  said: match[0],
  negated: NEGATION.test(text.slice(Math.max(0, match.index - 24), match.index)),
}));

/**
 * Which runner the owner's own words ask for, if any. "Claude is low" or "run
 * the cabinet on codex" ask for Codex; "on claude" asks for Claude; a negated
 * ask ("not on codex") counts for the other one. When both are asked, the
 * later words win. Returns { runner, said } or { runner: null }.
 */
export function requestRunnerWords(text) {
  const words = String(text ?? "");
  const low = CLAUDE_LOW.exec(words);
  if (low) return { runner: "codex", said: low[0] };
  const votes = [
    ...asks(CODEX_ASK, words).map((ask) => ({ ...ask, runner: ask.negated ? "claude" : "codex" })),
    ...asks(CLAUDE_ASK, words).map((ask) => ({ ...ask, runner: ask.negated ? "codex" : "claude" })),
  ].sort((a, b) => a.index - b.index);
  const last = votes.at(-1);
  return last ? { runner: last.runner, said: last.said } : { runner: null };
}

const CLAUDE_LIMIT = /\brate[ _-]?limit|\b429\b|usage[ _-]?limit|\blimit\s+(?:reached|exceeded)|hit\s+your\s+(?:usage\s+)?limit|out\s+of\s+(?:extra\s+)?usage|\bquota\b|credit\s+balance\s+is\s+too\s+low|too\s+many\s+requests/i;

/** True when Claude's error says its plan or rate limit stopped it (not a crash, not an outage). */
export const isClaudeLimitError = (text) => CLAUDE_LIMIT.test(String(text ?? ""));

/**
 * The owner's settings for review runs in the private machine config
 * (<config>/harness-kit/machine.json): `"claude_budget": "low"`, and
 * `runners.codex` / `runners.claude` with the model and effort for each host.
 * A file that is missing, unreadable or off its schema counts as "ok" with no
 * runner settings, with the problem said.
 */
export function readMachineSetting({ env = process.env } = {}) {
  const file = path.join(configHome(env), "harness-kit", "machine.json");
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return { claude_budget: "ok", runners: {}, file, present: false };
    return { claude_budget: "ok", runners: {}, file, present: true, problem: `The machine config is not readable JSON (${firstLine(error.message, 120)}), so its settings were ignored.` };
  }
  const errors = validate(loadSchema("machine-config"), raw);
  if (errors.length) return { claude_budget: "ok", runners: {}, file, present: true, problem: `The machine config does not match its schema (${errors[0]}), so its settings were ignored.` };
  return { claude_budget: raw.claude_budget ?? "ok", runners: raw.runners ?? {}, file, present: true };
}

/** The host this process runs in, as the ledger names hosts. */
export function ledgerHost(env = process.env) {
  const host = currentHost(env);
  return host === "claude" || host === "codex" ? host : "local";
}

/**
 * runner claude | codex | auto. auto uses Claude unless the owner's words ask
 * otherwise, the machine config says Claude is low, or Claude returned a rate
 * or usage limit; then Codex. In a Codex session auto stays on Codex. A T3
 * run (release, overhaul, protected path) goes to the other agent, so a
 * different model checks the work. The runner the owner named, by flag or in
 * words, is never switched.
 */
export function resolveRunner({ requested = "auto", tier = "T2", host = "local", requestText = "", machine = { claude_budget: "ok" }, claudeError = "" } = {}) {
  if (!RUNNERS.includes(requested)) throw new ReviewError("bad-runner", `The runner must be one of ${RUNNERS.join(", ")}.`, { exit: 2 });
  const pick = (runner, reason, said = null) => ({ runner, reason, ...(said ? { said } : {}), via: runner === host ? "this-session" : "consult", host });
  if (requested !== "auto") return pick(requested, "asked");
  const words = requestRunnerWords(requestText);
  if (words.runner) return pick(words.runner, "owner-words", words.said);
  if (claudeError && isClaudeLimitError(claudeError)) return pick("codex", "claude-limit", firstLine(redact(claudeError), 160));
  if (machine?.claude_budget === "low") return pick("codex", "claude-low-setting");
  if (tier === "T3") return pick(host === "codex" ? "claude" : "codex", "ladder-T3");
  if (host === "codex") return pick("codex", "host");
  return pick("claude", "default");
}

/** The model Codex is set to use, from its own config.toml, or null. */
export function codexConfiguredModel(env = process.env) {
  const home = env.CODEX_HOME || path.join(env.HOME || os.homedir(), ".codex");
  let text;
  try { text = fs.readFileSync(path.join(home, "config.toml"), "utf8"); } catch { return null; }
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) break;
    const match = /^\s*model\s*=\s*"([^"]{1,80})"/.exec(line);
    if (match) return match[1];
  }
  return null;
}

/**
 * The seats' model by tier, never a fixed pin: T0-T1 changes read on Sonnet
 * 5.5, T2-T3 and protected changes on Opus 5.5. On Codex the seats use the
 * model and effort the machine config names for Codex (runners.codex); what
 * it leaves out is the model in Codex's own config.toml and medium or high
 * effort by the same tiers. The model is passed to Codex with -m and the effort with
 * -c model_reasoning_effort, so the run cannot fall back to another default.
 */
export function seatPlan({ runner, tier, env = process.env, machine = readMachineSetting({ env }) } = {}) {
  const deep = tier === "T2" || tier === "T3";
  if (runner === "claude") {
    const seat = deep ? CLAUDE_SEATS.deep : CLAUDE_SEATS.reading;
    return { runner, model: seat.model, alias: seat.alias, name: seat.name, effort: seat.effort, why: deep ? "T2-T3 and protected changes run on Opus." : "T0-T1 changes run on Sonnet." };
  }
  const pinned = machine?.runners?.codex ?? {};
  const model = pinned.model ?? codexConfiguredModel(env);
  const effort = pinned.effort ?? (deep ? "high" : "medium");
  const fromMachine = Boolean(pinned.model || pinned.effort);
  const why = fromMachine
    ? `The machine config sets Codex's ${[pinned.model ? "model" : null, pinned.effort ? "effort" : null].filter(Boolean).join(" and ")} for review runs.`
    : deep ? "T2-T3 and protected changes run at high effort." : "T0-T1 changes run at medium effort.";
  return { runner, model, alias: null, name: model ?? "Codex's default model", effort, source: fromMachine ? "machine-config" : "tier", why };
}

// ---------------------------------------------------------------------------
// Git and the project.

export const defaultGit = (root, args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024, timeout: 60_000 });

/** The checkout's top folder. */
export function projectRoot(cwd, git = defaultGit) {
  try { return fs.realpathSync(git(cwd, ["rev-parse", "--show-toplevel"]).trim()); } catch {
    throw new ReviewError("no-repository", "A breaker or cabinet run needs a git repository with at least one commit; the ledger ties each run to a commit.");
  }
}

/** The project's ledger name: GitHub owner/repo from origin, else the folder name. */
export function projectName(root, git = defaultGit) {
  let url = "";
  try { url = git(root, ["remote", "get-url", "origin"]).trim(); } catch {}
  const github = /github\.com[:/]+([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(url);
  if (github) return `${github[1]}/${github[2]}`;
  return path.basename(root).replace(/[^A-Za-z0-9._@-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 120) || "project";
}

const STATUS_LETTER = { M: "M", A: "A", D: "D", R: "R", C: "C", T: "T", U: "M", "?": "A" };

/** Uncommitted changes, so a fix not yet committed still selects its surfaces. */
export function uncommittedFiles(root, git = defaultGit) {
  let text = "";
  try { text = git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]); } catch { return []; }
  const tokens = text.split("\0");
  const files = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.length < 4) continue;
    const code = token.slice(0, 2);
    const file = token.slice(3);
    const letter = code[0] !== " " && code[0] !== "?" ? code[0] : code[1];
    if (letter === "R" || letter === "C") {
      files.push({ path: file, status: letter, old_path: tokens[i + 1] });
      i += 1;
    } else files.push({ path: file, status: STATUS_LETTER[letter] ?? "M" });
  }
  return files;
}

const PATCH_LIMIT = 2 * 1024 * 1024;
/**
 * The change's diff for the protected-path floor: from the last run's head
 * (or HEAD) to the working tree. Empty when git cannot say; a diff can only
 * add a floor (a destructive migration, a sign-in screen whose code acts).
 */
function changePatch(root, base, git) {
  try {
    const patch = git(root, ["diff", "--no-color", "--no-renames", base && /^[a-f0-9]{40}$/.test(base) ? base : "HEAD"]);
    return String(patch ?? "").slice(0, PATCH_LIMIT);
  } catch { return ""; }
}

/**
 * Where this branch left the main branch, found as `super-outer ladder` finds
 * it (src/review-ladder-command.mjs mainRef): origin's default, then main,
 * then master. Null when there is no main branch or git cannot say.
 */
function mainBranchBase(root, head, git) {
  const quiet = (args) => { try { return String(git(root, args) ?? "").trim(); } catch { return ""; } };
  const remoteHead = quiet(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  for (const ref of [remoteHead, "origin/main", "main", "origin/master", "master"].filter(Boolean)) {
    if (!quiet(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])) continue;
    const base = quiet(["merge-base", ref, head]);
    return /^[a-f0-9]{40}$/.test(base) ? base : null;
  }
  return null;
}

const mergeFiles = (committed, uncommitted) => {
  const byPath = new Map();
  for (const file of [...committed, ...uncommitted]) if (file.path && !byPath.has(file.path)) byPath.set(file.path, file);
  return [...byPath.values()];
};

/** True when `base` is an ancestor of `head`; false when it is not or git cannot tell. */
export function isAncestor(root, base, head, git = defaultGit) {
  try {
    git(root, ["merge-base", "--is-ancestor", base, head]);
    return true;
  } catch {
    return false;
  }
}

/**
 * The project's surface map: which paths belong to which part of the product,
 * with the cabinet seats, breaker probes and journeys that cover each. Shape:
 * { "surfaces": [{ id, name, paths, seats?, probes?, journeys? }], "shared_core": [globs], "ignore": [globs] },
 * each part as in the kit's delta-input schema.
 */
export function readSurfaceMap(root) {
  const file = path.join(root, SURFACES_FILE);
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, "utf8")); } catch (error) {
    if (error.code === "ENOENT") return { file: SURFACES_FILE, present: false, map: null };
    return { file: SURFACES_FILE, present: true, map: null, problem: `The surface map is not readable JSON (${firstLine(error.message, 120)}).` };
  }
  const schema = loadSchema("delta-input");
  const errors = isObject(raw) ? [
    ...validate(schema.properties.surfaces, raw.surfaces, { root: schema, at: "$.surfaces" }),
    ...validate(schema.properties.shared_core, raw.shared_core ?? [], { root: schema, at: "$.shared_core" }),
    ...validate(schema.properties.ignore, raw.ignore ?? [], { root: schema, at: "$.ignore" }),
  ] : ["$: the surface map must be a JSON object"];
  const ids = (raw?.surfaces ?? []).map((surface) => surface?.id);
  if (new Set(ids).size !== ids.length) errors.push("$.surfaces: a surface id appears twice");
  if (errors.length) return { file: SURFACES_FILE, present: true, map: null, problem: `The surface map does not match its shape: ${errors[0]}` };
  return { file: SURFACES_FILE, present: true, map: { surfaces: raw.surfaces, shared_core: raw.shared_core ?? [], ignore: raw.ignore ?? [] } };
}

// Without a surface map every changed path is unmapped, so the kit plans a
// full run (reason unmapped-paths, or no-previous on a first run). This one
// placeholder surface only satisfies the input's shape.
const NO_MAP_SURFACE = Object.freeze({ id: "no-surface-map", name: "No surface map yet", paths: [SURFACES_FILE] });

// ---------------------------------------------------------------------------
// The ledger's history of one check on one project (pure; lines in file order).

const isFullRun = (line) => line.kind === "review" || (line.kind === "delta-review" && line.delta?.mode === "full");
const isDeltaRun = (line) => line.kind === "delta-review" && line.delta?.mode !== "full";

/**
 * What the ledger knows about each finding of this check on this project: its
 * latest real status (a carried finding keeps the status it was carried
 * with), whether it escaped a run and was found later, and the runs since the
 * last full one. `lines` are valid ledger lines in file order.
 */
export function checkHistory(lines, { project, check }) {
  const mine = lines.filter((line) => line.project === project && line.check === check);
  const runs = mine.filter((line) => line.kind !== "grade" && line.outcome === "completed");
  const last = runs.at(-1) ?? null;
  let deltas = 0;
  let lastFull = null;
  for (const line of runs) {
    if (isFullRun(line)) { lastFull = line; deltas = 0; } else if (isDeltaRun(line)) deltas += 1;
  }
  const findings = new Map();
  for (const line of mine) {
    const completedRun = line.kind !== "grade" && line.outcome === "completed";
    if (line.kind !== "grade" && !completedRun) continue;
    for (const finding of line.findings) {
      const entry = findings.get(finding.id) ?? { id: finding.id, title: finding.title, severity: finding.severity, surface: finding.surface ?? null, real: finding.real ?? null, p99: finding.p99 ?? null, status: null, first_seen: line.id, last_run: null, escaped: false };
      entry.title = finding.title;
      entry.severity = finding.severity;
      entry.surface = finding.surface ?? entry.surface;
      if (finding.real !== null && finding.real !== undefined) entry.real = finding.real;
      if (finding.p99 !== null && finding.p99 !== undefined) entry.p99 = finding.p99;
      if (line.kind === "grade") {
        if (finding.escaped) {
          entry.escaped = true;
          entry.escaped_line = line.id;
          if (!entry.status || entry.status === "fixed") entry.status = "open";
        }
      } else {
        entry.last_run = line.id;
        if (finding.status !== "carried") entry.status = finding.status;
        if (finding.regressed) entry.regressed = true;
      }
      findings.set(finding.id, entry);
    }
  }
  for (const entry of findings.values()) if (!entry.status) entry.status = "open";
  // Problems found later that the last run did not list yet.
  const lastIndex = last ? mine.indexOf(last) : -1;
  const escapedSince = mine.slice(lastIndex + 1).filter((line) => line.kind === "grade")
    .flatMap((line) => line.findings.filter((finding) => finding.escaped).map((finding) => finding.id));
  return { runs, last, last_full: lastFull, deltas_since_full: deltas, findings, escaped_since_last: [...new Set(escapedSince)] };
}

/** The earlier findings a new run starts from, in the delta-input's shape. */
export function previousFindings(history) {
  if (!history.last) return [];
  const ids = [...history.last.findings.map((finding) => finding.id), ...history.escaped_since_last];
  return [...new Set(ids)].map((id) => history.findings.get(id)).filter(Boolean).map((entry) => ({
    id: entry.id,
    title: entry.title,
    severity: entry.severity,
    status: entry.status,
    surface: entry.surface,
    real: entry.real,
    p99: entry.p99,
  }));
}

// ---------------------------------------------------------------------------
// The plan.

/** The delta-input for one run, schema-checked. */
export function buildDeltaInput({ project, check, tier, head, history, diffFiles = [], baseIsAncestor = true, surfaceMap = null, force = false }) {
  const previous = history.last && /^[a-f0-9]{40}$/.test(history.last.head ?? "")
    ? { ledger_line: history.last.id, findings: previousFindings(history) }
    : null;
  const map = surfaceMap ?? { surfaces: [NO_MAP_SURFACE], shared_core: [], ignore: [] };
  const input = {
    schema: "harness-kit/delta-input@1",
    project,
    check,
    tier,
    base: previous ? history.last.head : head,
    head,
    base_is_ancestor: previous ? baseIsAncestor : true,
    previous,
    diff: { files: diffFiles },
    surfaces: map.surfaces,
    surfaces_map_file: SURFACES_FILE,
    shared_core: map.shared_core,
    ignore: [...new Set([...DEFAULT_IGNORE, ...map.ignore])],
    history: { deltas_since_full: history.deltas_since_full, last_full: history.last_full?.id ?? null },
    policy: { max_deltas: MAX_DELTAS, ...(force ? { force_full: true } : {}) },
  };
  return assertValid("delta-input", input);
}

const plansDir = (env) => path.join(pluginDataDir(PLUGIN, env), "reviews", "plans");
export const reportsDir = (env) => path.join(pluginDataDir(PLUGIN, env), "reviews", "reports");

const bullet = (items) => items.map((item) => `- ${item}`);
export const REQUEST_LIMIT = 6000;
const ownerRequest = (text) => {
  const clean = redact(String(text ?? "")).replace(/\r\n?/g, "\n").trim();
  if (!clean) return null;
  return clean.length > REQUEST_LIMIT ? `${clean.slice(0, REQUEST_LIMIT)}\n[cut at ${REQUEST_LIMIT} characters]` : clean;
};

/** The brief both runners follow: the scope, the findings to re-check and the answer's shape. */
export function renderBrief(plan) {
  const { check, input, plan: delta, seats, root } = plan;
  const about = CHECKS[check];
  const lines = [
    `# ${about.label === "breaker" ? "Breaker" : "Cabinet"} run: ${input.project}, tier ${input.tier}, ${delta.mode === "delta" ? "follow-up (delta)" : "full"} run`,
    "",
    `Use Super-outer's ${about.skill} skill, and its safety rule: a local copy or a staging the owner named, never production, test accounts and made-up data only.`,
    `Run ${check === "cabinet" ? "every seat" : "the persona"} on ${seats.runner === "claude" ? `${seats.name} (model ${seats.alias}, ${seats.effort} effort)` : `${seats.name} at ${seats.effort} effort`}, and name the model you ran on in the answer.`,
  ];
  if (plan.request) lines.push("", "## What the owner asked", "Test what this asks for; the scope below says which parts to cover.", "", ...plan.request.split("\n").map((line) => `> ${line}`), "");
  if (check === "cabinet") lines.push(`The saved cabinet, if there is one: ${path.join(root, ".engineering", "super-outer", "cabinet", "cabinet.md")}. Use its people.`);
  if (check === "cabinet") lines.push(`The test plan, if there is one: ${path.join(root, ".engineering", "super-outer", "cabinet", "test-plan.md")}. Each seat takes the journeys in its Covers column and signs in with its own seeded test account; do not write a new plan.`);
  if (check === "breaker") lines.push("If the project keeps a breaker ledger (docs/<service>/breaker/LEDGER.md), play the persona it records and read its open entries.");
  if (plan.previous?.report) lines.push(`The previous run's report: ${plan.previous.report}`);
  lines.push("", "## Scope");
  if (delta.mode === "delta") {
    if (delta.brief.surfaces.length) {
      lines.push(`A follow-up run: test only these surfaces. Everything else is carried, not re-tested; do not test it or report on it.`);
      for (const surface of delta.brief.surfaces) {
        const covered = [
          surface.seats.length ? `seats ${surface.seats.join(", ")}` : null,
          surface.probes.length ? `probes ${surface.probes.join(", ")}` : null,
          surface.journeys.length ? `journeys ${surface.journeys.join(", ")}` : null,
        ].filter(Boolean).join("; ");
        lines.push(`- ${surface.name} (${surface.id})${covered ? `: ${covered}` : ""}. Changed: ${surface.because.slice(0, 8).join(", ")}`);
      }
    } else lines.push("Nothing the surface map covers has changed since the last run. Re-check the earlier findings listed below, if any, and test nothing else.");
  } else {
    lines.push(`A full run (${delta.full_reason}): test the whole thing, every ${check === "cabinet" ? "seat" : "probe"} and journey.`);
    if (!plan.surface_map.present) lines.push(`This project has no surface map yet. Name its surfaces in the answer's surface_map_draft (id, name, paths as globs, and the ${about.units} that cover each), so the next run can be a follow-up run.`);
  }
  lines.push("", "## Earlier findings to re-check");
  if (delta.brief.recheck.length) {
    lines.push("Give each one status fixed, partly-fixed or open, with one line saying which step, seat or probe you re-ran.");
    lines.push(...bullet(delta.brief.recheck.map((finding) => `${finding.id}: ${finding.title} (surface ${finding.surface ?? "none"}, was ${finding.status})`)));
  } else lines.push("None.");
  if (delta.carried.length) lines.push("", `${delta.carried.length} other earlier finding(s) are carried, not re-tested. Leave them out of the answer.`);
  lines.push("", plan.surface_map.present
    ? "Give every new finding the id of the surface it sits on, from the surface map; a finding with no surface is re-checked only on full runs."
    : "Give every new finding the id of the surface it sits on, from your surface_map_draft; a finding with no surface is re-checked only on full runs.");
  lines.push(
    "",
    "## Problems with this machine, not the product",
    "A missing browser or tool, a dead key, a sign-in that fails, a tool that exits without doing its job: put it in env_reports, never in new_findings. If one stopped the run, set completed to false.",
    "",
    "## The answer",
    "One JSON object:",
    "```json",
    JSON.stringify({
      model: "the model you ran on",
      completed: true,
      minutes: 0,
      report: "/absolute/path/to/the/full/report.md",
      earlier: [{ id: "F-0123456789", status: "fixed | partly-fixed | open", evidence: "one line: what you re-ran and saw" }],
      new_findings: [{ title: "one plain line naming the defect", severity: "important | nit | pre-existing", surface: plan.surface_map.present ? delta.brief.surfaces[0]?.id ?? input.surfaces[0]?.id ?? null : null, real: true, p99: true, paths: ["src/where/it/is.js"] }],
      env_reports: [{ kind: ENV_KINDS.join(" | "), subject: "what is broken, e.g. agent-browser", detail: "one or two plain sentences", severity: "blocking | degraded", seat: "who hit it" }],
      ...(plan.surface_map.present ? {} : { surface_map_draft: { surfaces: [{ id: "checkout", name: "Checkout", paths: ["src/checkout/**"], [about.units]: ["who or what covers it"] }], shared_core: ["src/lib/**"], ignore: ["docs/**"] } }),
    }, null, 2),
    "```",
    "severity important means the owner would meet it in about one session in a hundred, or it leaves something stuck; at most five nits.",
  );
  return `${lines.join("\n")}\n`;
}

/**
 * Plan one run: the tier and its ladder step, the runner and the seat model,
 * and delta or full from the ledger, the diff and the surface map. Writes the
 * plan and the brief to the private data folder and returns the plan.
 */
export async function planReview({
  cwd = process.cwd(), env = process.env, check, tier, protectedPath = false, runner = "auto", requestText = "", claudeError = "", full = false,
  kit, git = defaultGit, now = () => new Date(), host = ledgerHost(env),
} = {}) {
  if (!CHECKS[check]) throw new ReviewError("bad-check", "The check must be breaker or cabinet.", { exit: 2 });
  if (env.SUPER_OUTER_CONSULT_DEPTH) throw new ReviewError("nested", "This agent is running a delegated review; it follows the brief it was given and plans no run of its own.");
  const kitModules = kit ?? await loadKit();
  const root = projectRoot(cwd, git);
  let head;
  try { head = git(root, ["rev-parse", "HEAD"]).trim(); } catch {
    throw new ReviewError("no-commit", "A breaker or cabinet run needs at least one commit; the ledger ties each run to one.");
  }
  const project = projectName(root, git);
  const given = effectiveTier({ tier, protectedPath });

  const { lines } = kitModules.ledger.readLedger({ name: PLUGIN, env, filter: { project, check } });
  const history = checkHistory(lines, { project, check });
  const surface = readSurfaceMap(root);
  let diffFiles = [];
  let baseIsAncestor = true;
  if (history.last?.head && /^[a-f0-9]{40}$/.test(history.last.head)) {
    baseIsAncestor = isAncestor(root, history.last.head, head, git);
    if (baseIsAncestor) {
      try { diffFiles = kitModules.delta.changedFiles({ root, base: history.last.head, head }); } catch { baseIsAncestor = false; }
    }
  }
  diffFiles = mergeFiles(diffFiles, uncommittedFiles(root, git));
  // The ladder's protected floor, read from the files this plan collected: a
  // protected path is T3 whatever tier was given (BRK-2). The tier given and
  // --protected can only raise it. With no earlier run to diff from, the
  // floor also reads the branch's own commits since it left the main branch,
  // as `super-outer ladder` does, so a committed change is not missed.
  // A renamed file counts under its old path too, as the ladder's
  // --no-renames diff reads it: moving a protected file away is protected.
  const sinceRun = baseIsAncestor && /^[a-f0-9]{40}$/.test(history.last?.head ?? "") ? history.last.head : null;
  const branchBase = sinceRun ? null : mainBranchBase(root, head, git);
  let floorFiles = diffFiles;
  if (branchBase && branchBase !== head) {
    try { floorFiles = mergeFiles(kitModules.delta.changedFiles({ root, base: branchBase, head }), diffFiles); } catch { /* the collected files still count */ }
  }
  floorFiles = floorFiles.flatMap((file) => (file.old_path ? [file, { path: file.old_path, status: "D" }] : [file]));
  const floorRead = readFiles(floorFiles, { patch: changePatch(root, sinceRun ?? branchBase, git) });
  const effective = maxTier(given, floorRead.floor);
  const machine = readMachineSetting({ env });
  const chosen = resolveRunner({ requested: runner, tier: effective, host, requestText, machine, claudeError });
  const seats = seatPlan({ runner: chosen.runner, tier: effective, env, machine });
  const input = buildDeltaInput({ project, check, tier: effective, head, history, diffFiles, baseIsAncestor, surfaceMap: surface.map, force: full });
  const deltaPlan = kitModules.delta.planDelta(input);

  const id = newId("P", { now: () => now().getTime() });
  const dir = plansDir(env);
  const plan = {
    schema: PLAN_SCHEMA,
    id,
    created_at: now().toISOString(),
    root,
    project,
    check,
    skill: CHECKS[check].skill,
    tier: effective,
    tier_given: tier ?? null,
    floor: floorRead.floor,
    protected_paths: floorRead.protected,
    protected: Boolean(protectedPath),
    ladder: ladderStep(effective),
    runner: chosen,
    runner_inputs: { requested: runner, request_words: requestRunnerWords(requestText).said ?? null, claude_budget: machine.claude_budget, ...(machine.problem ? { machine_problem: machine.problem } : {}) },
    seats,
    // What the owner asked, for the brief: the runner tests what was asked
    // for. Kept with the private plan, with anything shaped like a key
    // removed, and never written to the ledger.
    request: ownerRequest(requestText),
    surface_map: { file: surface.file, present: surface.present, ...(surface.problem ? { problem: surface.problem } : {}) },
    previous: history.last ? { ledger_line: history.last.id, at: history.last.at, runner: history.last.runner, model: history.last.model, report: history.last.refs?.report ?? null } : null,
    fix_rounds: { used: Math.min(history.deltas_since_full, MAX_DELTAS), limit: MAX_DELTAS },
    input,
    plan: deltaPlan,
    plan_file: path.join(dir, `${id}.json`),
    brief_file: path.join(dir, `${id}.brief.md`),
  };
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(plan.brief_file, renderBrief(plan), { mode: 0o600 });
  writeJsonAtomic(plan.plan_file, plan);
  return plan;
}

/** What `review plan` prints: enough for the session to act, without the whole input. */
export function planSummary(plan) {
  const recordHint = `super-outer review record --plan ${plan.plan_file} --input <answer.json>`;
  return {
    plan_file: plan.plan_file,
    brief_file: plan.brief_file,
    check: plan.check,
    project: plan.project,
    tier: plan.tier,
    tier_given: plan.tier_given ?? null,
    floor: plan.floor ?? null,
    protected_paths: (plan.protected_paths ?? []).slice(0, 20),
    ladder: plan.ladder,
    runner: plan.runner,
    seats: plan.seats,
    mode: plan.plan.mode === "delta" ? "delta" : "full",
    full_reason: plan.plan.full_reason,
    touched_surfaces: plan.plan.touched_surfaces.map((surface) => surface.id).filter((id) => id !== NO_MAP_SURFACE.id),
    recheck: plan.plan.recheck,
    carried: plan.plan.carried.length,
    unplaced_findings: (plan.input.previous?.findings ?? []).filter((finding) => finding.surface === null).length,
    unmapped_paths: plan.plan.unmapped_paths.slice(0, 20),
    fix_rounds: plan.fix_rounds,
    surface_map: plan.surface_map,
    previous: plan.previous,
    ...(plan.runner_inputs.machine_problem ? { machine_problem: plan.runner_inputs.machine_problem } : {}),
    next: plan.runner.via === "this-session"
      ? `Run the ${plan.check} in this session as the brief says, then: ${recordHint}`
      : `Run: super-outer review run --plan ${plan.plan_file}`,
  };
}

export function readPlan(file) {
  const plan = readJson(file, null);
  if (!isObject(plan) || plan.schema !== PLAN_SCHEMA || !CHECKS[plan.check] || !isObject(plan.input) || !isObject(plan.plan)) {
    throw new ReviewError("bad-plan", `${file} is not a review plan from super-outer review plan.`, { exit: 2 });
  }
  return plan;
}

// ---------------------------------------------------------------------------
// The answer, environment reports and the ledger line.

/** The answer in the brief's shape; unknown fields are dropped with a note. */
export function normaliseAnswer(answer, problems = []) {
  if (!isObject(answer)) throw new ReviewError("answer-invalid", "The answer must be one JSON object, in the shape the brief gives.");
  for (const key of Object.keys(answer)) if (!ANSWER_FIELDS.includes(key) && key !== "surface_map_draft") problems.push(`the answer's field ${key} is not part of a review answer and was ignored`);
  const list = (key) => {
    if (answer[key] === undefined || answer[key] === null) return [];
    if (!Array.isArray(answer[key])) throw new ReviewError("answer-invalid", `The answer's ${key} must be a list.`);
    return answer[key];
  };
  const model = typeof answer.model === "string" && answer.model.trim() ? answer.model.trim().slice(0, 80) : null;
  const minutes = Number(answer.minutes);
  let report = null;
  if (typeof answer.report === "string" && answer.report.trim()) {
    if (/^(~\/|\/)/.test(answer.report.trim()) && answer.report.length <= 400) report = answer.report.trim();
    else problems.push("the answer's report is not an absolute path on this machine, so it was not linked");
  }
  return {
    model,
    completed: answer.completed !== false,
    earlier: list("earlier"),
    new_findings: list("new_findings"),
    env_reports: list("env_reports"),
    minutes: Number.isFinite(minutes) && minutes >= 0 ? minutes : null,
    report,
    surface_map_draft: isObject(answer.surface_map_draft) ? answer.surface_map_draft : null,
  };
}

const EVIDENCE_FIELDS = Object.freeze(["command", "exit_code", "stderr_head", "path", "http_status", "silent"]);

/** One environment report in the kit's env-report shape, or a problem line. */
export function toEnvReport(item, { plan, runner, lineId }) {
  if (!isObject(item)) return { problem: "an environment report was not an object and was skipped" };
  const clip = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  const evidence = isObject(item.evidence)
    ? Object.fromEntries(Object.entries(item.evidence).filter(([key]) => EVIDENCE_FIELDS.includes(key)))
    : null;
  const report = {
    schema: "harness-kit/env-report@1",
    kind: ENV_KINDS.includes(item.kind) ? item.kind : "other",
    subject: clip(item.subject, 200) || "not named",
    detail: clip(item.detail, 500),
    severity: item.severity === "degraded" ? "degraded" : "blocking",
    host: runner,
    reporter: { plugin: PLUGIN, skill: CHECKS[plan.check].skill, check: plan.check, ...(item.seat ? { seat: clip(item.seat, 80) } : {}) },
    project: plan.project,
    ...(lineId ? { ledger_line: lineId } : {}),
    blocks: [CHECKS[plan.check].skill],
    ...(evidence && Object.keys(evidence).length ? { evidence } : {}),
    ...(item.fix ? { fix: clip(item.fix, 300) } : {}),
  };
  const errors = validate(loadSchema("env-report"), report);
  if (errors.length) return { problem: `an environment report was skipped because ${errors[0]}` };
  return { report };
}

/** A ledger line for a run that did not complete: what it found, and nothing claimed about earlier findings. */
function unfinishedLine({ plan, kit, lineId, outcome, findings, run }) {
  const { input, plan: delta } = plan;
  const fullMode = delta.mode !== "delta";
  return {
    schema: "harness-kit/ledger-line@1",
    id: lineId,
    at: run.at,
    project: input.project,
    plugin: PLUGIN,
    kind: fullMode ? "review" : "delta-review",
    tier: input.tier,
    check: input.check,
    model: run.model,
    host: run.host,
    runner: run.runner,
    base: input.base,
    head: input.head,
    outcome,
    findings: findings.map((finding) => ({
      id: finding.id ?? kit.ledger.newFindingId({ check: input.check, surface: finding.surface ?? null, title: finding.title, seed: `${input.project}|${input.head}` }),
      title: finding.title,
      severity: finding.severity,
      real: finding.real ?? null,
      p99: finding.p99 ?? null,
      status: "new",
      surface: finding.surface ?? null,
    })),
    minutes: run.minutes,
    cost: run.cost,
    ci_minutes: null,
    delta: { of: input.previous?.ledger_line ?? null, mode: fullMode ? "full" : "delta", full_reason: delta.full_reason, deltas_since_full: input.history.deltas_since_full },
    ...(run.env_reports.length ? { env_reports: run.env_reports } : {}),
    ...(run.refs ? { refs: run.refs } : {}),
    ...(run.note ? { note: run.note } : {}),
  };
}

const SEVERITIES = new Set(["important", "nit", "pre-existing"]);
const usableNewFinding = (item) => isObject(item) && typeof item.title === "string" && item.title.trim().length >= 3 && SEVERITIES.has(item.severity);

const runnerName = (runner) => (runner === "codex" ? "Codex" : "Claude");
const MODEL_NAMES = Object.freeze(Object.fromEntries(Object.values(CLAUDE_SEATS).map((seat) => [seat.model, seat.name])));
const modelName = (model) => (model ? MODEL_NAMES[model] ?? model : "model not reported");

/** The ledger note and the owner's line when a T3 run moved to Claude because Codex ran out of usage. */
export const QUOTA_WAIVER_NOTE = "Codex ran out of usage, so this T3 run moved to a fresh Claude session; the rule that a T3 run goes to the other agent's model was waived for quota.";
const QUOTA_WAIVER_SAID = "Codex ran out of usage, so it ran on Claude in a fresh session instead; the rule that a release, overhaul or protected change is checked by the other agent's model was waived for this run.";

/** One plain sentence for the owner about what the run did. Draft wording; see the wording review list. */
export function sayResult({ plan, line, output, envKinds = [] }) {
  const label = plan.check === "cabinet" ? "The user cabinet" : "The breaker";
  const where = `${runnerName(line.runner)} (${modelName(line.model)})`;
  const runner = runnerName(line.runner);
  const other = line.runner === "codex" ? "claude" : "codex";
  // The run already moved here from the other agent, which was out of usage: neither can run it now.
  const movedFrom = plan.switched_from?.runner && plan.switched_from.runner !== line.runner ? runnerName(plan.switched_from.runner) : "";
  if (line.outcome === "environment-blocked" && envKinds.includes("quota") && movedFrom) {
    return `${label} did not run: ${movedFrom} was out of usage, so it moved to ${runner}, and ${runner} ran out of usage too. Nothing about the product was judged. Run it again when either one's usage resets.`;
  }
  if (line.outcome === "environment-blocked" && envKinds.includes("quota")) {
    return `${label} did not run: ${runner} ran out of usage, so nothing about the product was judged. Run it again when ${runner}'s usage resets, or plan it again with --runner ${other} to run it on ${runnerName(other)} now.`;
  }
  if (line.outcome === "environment-blocked") return `${label} on ${where} could not finish because of a problem with this computer, not with the product. It is kept apart from the product's problems.`;
  if (line.outcome === "aborted") return `${label} on ${where} stopped before it finished. Nothing it did not reach was judged.`;
  if (line.outcome === "failed") return `${label} on ${where} ran, but its answer could not be read, so nothing was recorded as found or fixed.`;
  const count = (status) => line.findings.filter((finding) => finding.status === status).length;
  const parts = [];
  if (output?.earlier?.length) {
    const fixed = output.earlier.filter((entry) => entry.status === "fixed").length;
    const partly = output.earlier.filter((entry) => entry.status === "partly-fixed").length;
    const open = output.earlier.filter((entry) => entry.status === "open").length;
    parts.push(`of ${output.earlier.length} earlier problem(s) it checked again, ${fixed} fixed, ${partly} partly fixed and ${open} still open`);
  }
  if (count("carried")) parts.push(`${count("carried")} earlier problem(s) carried over without testing again, because nothing they sit on changed`);
  parts.push(`${count("new")} new problem(s)`);
  const ran = `${label} ran on ${where} as a ${line.kind === "delta-review" ? "follow-up run on the changed parts only" : "full run"}: ${parts.join("; ")}.`;
  return plan.waived?.because === "codex-quota" ? `${ran} ${QUOTA_WAIVER_SAID}` : ran;
}

/**
 * Merge one answer into the ledger. Environment reports go to the kit's
 * report-env store first; the run's line names their fingerprints. A
 * completed run goes through the kit's delta merge, so every earlier finding
 * ends fixed, partly fixed, open or carried, never silently dropped.
 */
export function recordReview({ plan, answer, kit, env = process.env, now = () => new Date(), run = {} }) {
  const problems = [];
  const normal = normaliseAnswer(answer, problems);
  const lineId = run.lineId ?? kit.ledger.newLineId({ now });
  const runner = run.runner ?? plan.runner.runner;
  // What the runner's own output reported comes first, then what the answer says, then the plan.
  const model = run.model ?? normal.model ?? plan.seats.model ?? null;
  const storedEnv = [];
  for (const item of normal.env_reports) {
    const { report, problem } = toEnvReport(item, { plan, runner, lineId });
    if (problem) { problems.push(problem); continue; }
    try { storedEnv.push(kit.reportEnv.recordEnvReport({ plugin: PLUGIN, report, env, now })); } catch (error) { problems.push(`an environment report could not be stored: ${firstLine(error.message, 200)}`); }
  }
  const fingerprints = [...new Set(storedEnv.map((report) => report.fingerprint).filter(Boolean))];
  const startedAt = Date.parse(plan.created_at);
  const minutes = run.minutes ?? normal.minutes ?? (Number.isFinite(startedAt) ? Math.max(0, Math.round(((now().getTime() - startedAt) / 60000) * 10) / 10) : 0);
  const report = run.report ?? normal.report;
  const refs = report ? { report } : undefined;
  const meta = { id: lineId, at: now().toISOString(), model, host: run.host ?? ledgerHost(env), runner, minutes, cost: run.cost ?? { usd: null, source: "unknown" }, plugin: PLUGIN, env_reports: fingerprints, ...(refs ? { refs } : {}), ...(run.note ? { note: run.note } : {}), now };

  let output = null;
  let line;
  if (!normal.completed) {
    const outcome = storedEnv.some((stored) => stored.severity === "blocking") ? "environment-blocked" : "aborted";
    line = unfinishedLine({ plan, kit, lineId, outcome, findings: normal.new_findings.filter(usableNewFinding), run: meta });
  } else {
    try {
      output = kit.delta.mergeDelta({ input: plan.input, plan: plan.plan, reviewer: { earlier: normal.earlier, new_findings: normal.new_findings } });
      line = kit.delta.toLedgerLine({ input: plan.input, output, run: meta });
    } catch (error) {
      const details = Array.isArray(error.details) ? error.details : [];
      line = unfinishedLine({ plan, kit, lineId, outcome: "failed", findings: [], run: { ...meta, note: firstLine(`The answer could not be merged: ${details[0] ?? error.message}`, 280) } });
      const written = kit.ledger.appendLine({ name: PLUGIN, line, env, now });
      throw new ReviewError("answer-invalid", `The answer could not be merged into the ledger: ${error.message}`, { details: { problems: details, ledger_line: written.id } });
    }
  }
  const written = kit.ledger.appendLine({ name: PLUGIN, line, env, now });
  if (output?.problems?.length) problems.push(...output.problems);
  return {
    ledger_line: written.id,
    outcome: written.outcome,
    runner: written.runner,
    model: written.model,
    kind: written.kind,
    said: sayResult({ plan, line: written, output, envKinds: storedEnv.map((report) => report.kind) }),
    earlier: output?.earlier ?? [],
    carried: output?.carried?.map((entry) => entry.id) ?? [],
    new_findings: written.findings.filter((finding) => finding.status === "new").map(({ id, title, severity, surface }) => ({ id, title, severity, surface })),
    off_surface: output?.off_surface?.map((finding) => finding.id) ?? [],
    env_reports: storedEnv.map(({ fingerprint, kind, subject, severity }) => ({ fingerprint, kind, subject, severity })),
    ...(normal.surface_map_draft ? { surface_map_draft: normal.surface_map_draft } : {}),
    ...(refs ? { report: refs.report } : {}),
    problems,
  };
}

// ---------------------------------------------------------------------------
// Running on the other agent.

const CONSULT_ENV_KIND = { rate_limited: "quota", auth: "auth", invalid_output: "tool-silent-failure", failed: "tool-crash" };

function consultEnvReport(result, plan) {
  const tail = redact(String(result.error_tail ?? result.reason ?? ""));
  const missing = /ENOENT|not found|No such file/i.test(tail);
  const kind = missing ? "missing-binary" : CONSULT_ENV_KIND[result.outcome] ?? "other";
  const name = runnerName(plan.runner.runner);
  const detail = {
    "missing-binary": `${name} is not installed on this machine, so the ${plan.check} could not run there.`,
    quota: `${name} returned a rate or usage limit, so the ${plan.check} could not run there.`,
    auth: `${name} is not signed in on this machine, so the ${plan.check} could not run there.`,
    "tool-silent-failure": `${name} finished without writing its answer file, so the ${plan.check} run left nothing to record.`,
  }[kind] ?? `${name} stopped with an error before the ${plan.check} finished.`;
  return { kind, subject: plan.runner.runner, detail, severity: "blocking", evidence: { command: `${plan.runner.runner} (super-outer review run)`, stderr_head: tail.slice(0, 400) } };
}

/** Move a plan to Codex after Claude hit its limit; the scope and the brief stay the same. */
export function switchToCodex(plan, claudeError, env = process.env) {
  const runner = resolveRunner({ requested: "auto", tier: plan.tier, host: plan.runner.host, requestText: "", machine: { claude_budget: "ok" }, claudeError });
  if (runner.runner !== "codex") return null;
  const seats = seatPlan({ runner: "codex", tier: plan.tier, env, machine: readMachineSetting({ env }) });
  const id = newId("P");
  const dir = path.dirname(plan.plan_file);
  const next = { ...plan, id, runner, seats, switched_from: { plan: plan.id, runner: plan.runner.runner }, plan_file: path.join(dir, `${id}.json`), brief_file: path.join(dir, `${id}.brief.md`) };
  fs.writeFileSync(next.brief_file, renderBrief(next), { mode: 0o600 });
  writeJsonAtomic(next.plan_file, next);
  return next;
}

/**
 * Move a T3 plan to Claude after Codex ran out of usage. It runs in a fresh
 * Claude session through consult, never in this one, and the plan records
 * that the rule sending a T3 run to the other agent's model was waived for
 * quota (SE-2). The scope and the brief stay the same.
 */
export function switchToClaudeForQuota(plan, env = process.env) {
  const runner = { runner: "claude", reason: "codex-limit", via: "consult", host: plan.runner.host };
  const seats = seatPlan({ runner: "claude", tier: plan.tier, env });
  const id = newId("P");
  const dir = path.dirname(plan.plan_file);
  const next = {
    ...plan, id, runner, seats, switched_from: { plan: plan.id, runner: plan.runner.runner },
    waived: { rule: "other-agent", because: "codex-quota" },
    plan_file: path.join(dir, `${id}.json`), brief_file: path.join(dir, `${id}.brief.md`),
  };
  fs.writeFileSync(next.brief_file, renderBrief(next), { mode: 0o600 });
  writeJsonAtomic(next.plan_file, next);
  return next;
}

/**
 * Hand a plan to the other agent through consult: a throwaway copy of the
 * checkout, the brief, and the answer read from answer.json. Under runner
 * auto, Claude's rate or usage limit moves the run to Codex once. A run the
 * other agent could not do is written as environment-blocked, never as a
 * product finding.
 */
export async function runReview({ plan, env = process.env, kit, consultFn = consult, childRunner, now = () => new Date(), allowSwitch = true }) {
  if (env.SUPER_OUTER_CONSULT_DEPTH) throw new ReviewError("nested", "This agent is running a delegated review; it cannot start another.");
  if (plan.runner.via !== "consult") {
    throw new ReviewError("runs-here", `This plan runs in this session on ${runnerName(plan.runner.runner)}. Follow its brief (${plan.brief_file}), then record the answer with super-outer review record --plan ${plan.plan_file}.`, { exit: 2 });
  }
  const lineId = kit.ledger.newLineId({ now });
  const reportTo = path.join(reportsDir(env), lineId);
  const request = {
    to: plan.runner.runner,
    purpose: plan.check,
    question: fs.readFileSync(plan.brief_file, "utf8"),
    effort: plan.seats.effort,
    ...(plan.seats.runner === "claude" ? { model: plan.seats.alias } : {}),
    // Codex gets the machine config's model with -m (consult's commandFor).
    ...(plan.seats.runner === "codex" && plan.seats.model ? { model: plan.seats.model } : {}),
    owner_asked: true,
  };
  const result = await consultFn(request, { cwd: plan.root, env, reviewRun: true, reportTo, ...(childRunner ? { runner: childRunner } : {}) });
  if (result.outcome === "refused" || result.outcome === "budget_exhausted") {
    throw new ReviewError(result.outcome, result.reason ?? "The other agent was not started.");
  }
  if (result.outcome === "rate_limited" && allowSwitch && plan.runner.runner === "claude" && !["asked", "owner-words"].includes(plan.runner.reason)) {
    const moved = switchToCodex(plan, "usage limit (the consultation came back rate_limited)", env);
    if (moved) {
      const second = await runReview({ plan: moved, env, kit, consultFn, childRunner, now, allowSwitch: false });
      return { ...second, switched: { from: "claude", to: "codex", because: "Claude returned a rate or usage limit." } };
    }
  }
  // A T3 run went to Codex only because the ladder sends it to the other agent; with Codex out of usage it runs on Claude.
  if (result.outcome === "rate_limited" && allowSwitch && plan.runner.runner === "codex" && plan.runner.reason === "ladder-T3") {
    const moved = switchToClaudeForQuota(plan, env);
    const second = await runReview({ plan: moved, env, kit, consultFn, childRunner, now, allowSwitch: false });
    return { ...second, switched: { from: "codex", to: "claude", because: "Codex ran out of usage.", waived: "other-agent" } };
  }
  const usage = result.usage ?? { models: [], cost: { usd: null, source: "unknown" } };
  const reportFile = result.report_dir ? firstReport(result.report_dir) : null;
  // The model the run reported, else the one Codex was started on with -m:
  // either beats the answer's own claim.
  const reported = reportedModel(usage.models, plan.seats) ?? (plan.seats.runner === "codex" && request.model ? request.model : null);
  const base = { lineId, runner: plan.runner.runner, host: ledgerHost(env), minutes: result.minutes ?? 0, cost: usage.cost, ...(reported ? { model: reported } : {}), ...(reportFile ? { report: reportFile } : {}), note: plan.waived?.because === "codex-quota" ? QUOTA_WAIVER_NOTE : runNote(plan) };
  if (result.outcome !== "ok" || !result.answer) {
    const timedOut = result.outcome === "timeout";
    const blocked = { completed: false, env_reports: timedOut ? [] : [consultEnvReport(result, plan)] };
    const recorded = recordReview({ plan, answer: blocked, kit, env, now, run: { ...base, ...(timedOut ? { note: `Stopped at the run's time limit. ${base.note}`.slice(0, 280) } : {}) } });
    return { ...recorded, consult_outcome: result.outcome, report_dir: result.report_dir ?? null };
  }
  let answer;
  try {
    answer = JSON.parse(result.answer);
  } catch (error) {
    const kept = keepRawAnswer(reportTo, result.answer);
    throw new ReviewError("answer-invalid", `${runnerName(plan.runner.runner)} wrote an answer that is not JSON (${firstLine(error.message, 120)}); it is kept at ${kept} for the owner agent to read.`);
  }
  const recorded = recordReview({ plan, answer, kit, env, now, run: base });
  return { ...recorded, consult_outcome: result.outcome, report_dir: result.report_dir ?? null };
}

/** The effort the run was started at, and where it came from, for the ledger line's note. */
function runNote(plan) {
  if (plan.seats.runner !== "codex") return `Started at ${plan.seats.effort} effort.`;
  const from = plan.seats.source === "machine-config" ? " (from the machine config's runners.codex)" : "";
  return `Started on Codex${plan.seats.model ? ` with -m ${plan.seats.model}` : ""} at ${plan.seats.effort} effort${from}.`.slice(0, 200);
}

/** The seat model among the models a run reported (a host may also use a small model for its own chores). */
function reportedModel(models = [], seats = {}) {
  if (!models.length) return null;
  return models.find((model) => seats.alias && model.includes(seats.alias)) ?? models.find((model) => seats.model && model === seats.model) ?? models[0];
}

function firstReport(dir) {
  try {
    const candidate = fs.readdirSync(dir).find((name) => /report.*\.md$/i.test(name)) ?? fs.readdirSync(dir).find((name) => name.endsWith(".md"));
    return candidate ? path.join(dir, candidate) : null;
  } catch {
    return null;
  }
}

function keepRawAnswer(dir, text) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, "answer.raw.txt");
  fs.writeFileSync(file, String(text), { mode: 0o600 });
  return file;
}

// ---------------------------------------------------------------------------
// Misses found later, and the lasting ledger view.

/**
 * A problem a run missed and someone found later: one grade line with the
 * finding marked escaped, naming the run that should have caught it. The next
 * run of the check starts with it as an open finding.
 */
export function recordEscaped({ cwd = process.cwd(), env = process.env, kit, git = defaultGit, check, title, finding, surface = null, severity = "important", p99 = null, of, now = () => new Date() }) {
  if (!CHECKS[check]) throw new ReviewError("bad-check", "The check must be breaker or cabinet.", { exit: 2 });
  if (typeof title !== "string" || title.trim().length < 3) throw new ReviewError("bad-title", "Name the problem in one line of at least three characters (--title).", { exit: 2 });
  if (!SEVERITIES.has(severity)) throw new ReviewError("bad-severity", "The severity must be important, nit or pre-existing.", { exit: 2 });
  const root = projectRoot(cwd, git);
  const project = projectName(root, git);
  const { lines } = kit.ledger.readLedger({ name: PLUGIN, env, filter: { project, check } });
  const history = checkHistory(lines, { project, check });
  const missedBy = of ? history.runs.find((line) => line.id === of) : history.last;
  if (!missedBy) throw new ReviewError("no-run", of ? `There is no completed ${check} run ${of} for ${project} in the ledger.` : `There is no completed ${check} run for ${project} in the ledger yet, so nothing could have missed this.`);
  const clean = title.replace(/\s+/g, " ").trim().slice(0, 160);
  const id = finding ?? kit.ledger.newFindingId({ check, surface, title: clean, seed: `${project}|${missedBy.head ?? ""}|escaped` });
  const line = {
    schema: "harness-kit/ledger-line@1",
    id: kit.ledger.newLineId({ now }),
    at: now().toISOString(),
    project,
    plugin: PLUGIN,
    kind: "grade",
    tier: missedBy.tier ?? null,
    check,
    model: missedBy.model ?? null,
    host: ledgerHost(env),
    runner: missedBy.runner,
    base: missedBy.base ?? null,
    head: missedBy.head ?? null,
    outcome: "completed",
    findings: [{ id, title: clean, severity, real: true, p99, status: "open", surface, escaped: true }],
    minutes: 0,
    cost: { usd: null, source: "unknown" },
    ci_minutes: null,
    note: `escaped: missed by ${missedBy.id} and found later`,
  };
  const written = kit.ledger.appendLine({ name: PLUGIN, line, env, now });
  return { ledger_line: written.id, finding: id, missed_by: missedBy.id, runner: missedBy.runner, model: missedBy.model };
}

/** Every finding of a check on this project with its latest status: the lasting ledger. */
export function ledgerView({ cwd = process.cwd(), env = process.env, kit, git = defaultGit, check }) {
  const root = projectRoot(cwd, git);
  const project = projectName(root, git);
  const { lines, bad_lines } = kit.ledger.readLedger({ name: PLUGIN, env, filter: { project } });
  const checks = check ? [check] : Object.keys(CHECKS);
  const order = { open: 0, "partly-fixed": 1, new: 2, fixed: 3 };
  return {
    project,
    ledger: kit.ledger.ledgerPath({ name: PLUGIN, env }),
    ...(bad_lines.length ? { unreadable_lines: bad_lines } : {}),
    checks: checks.map((name) => {
      const history = checkHistory(lines, { project, check: name });
      return {
        check: name,
        runs: history.runs.length,
        last_run: history.last ? { ledger_line: history.last.id, at: history.last.at, kind: history.last.kind, runner: history.last.runner, model: history.last.model } : null,
        deltas_since_full: history.deltas_since_full,
        findings: [...history.findings.values()].sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9)),
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// The command line.

const readAll = async (stream) => {
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return Buffer.concat(chunks).toString("utf8");
};

function parseFlags(argv) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) { positionals.push(arg); continue; }
    const [name, inline] = arg.slice(2).split(/=(.*)/s);
    if (["protected", "full", "help"].includes(name)) flags[name] = true;
    else if (inline !== undefined) flags[name] = inline;
    else { flags[name] = argv[i + 1]; i += 1; }
  }
  return { flags, positionals };
}

export const REVIEW_HELP = [
  "super-outer review plan --check breaker|cabinet [--tier T0|T1|T2|T3] [--protected] [--runner claude|codex|auto] [--request <the owner's words> | --request-file <file>] [--claude-error <text>] [--full]",
  "super-outer review run --plan <file>",
  "super-outer review record --plan <file> (the answer JSON on stdin, or --input <file>)",
  "super-outer review escaped --check breaker|cabinet --title <one line> [--finding F-...] [--surface <id>] [--severity important|nit|pre-existing] [--of L-...]",
  "super-outer review ledger [--check breaker|cabinet]",
  "super-outer review grade [--keys <dir>] [--replays <dir or file>] [--check <name>]",
].join("\n");

export async function reviewCommand(argv, { cwd = process.cwd(), env = process.env, stdin = process.stdin, stdout = process.stdout, stderr = process.stderr, kit, git, consultFn, childRunner, now } = {}) {
  const [action, ...rest] = argv;
  const { flags } = parseFlags(rest);
  if (!action || action === "help" || action === "--help" || flags.help) {
    stdout.write(`${REVIEW_HELP}\n`);
    return 0;
  }
  const print = (value) => stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  try {
    // Grading reads the local answer keys and replay records only; it needs no ledger.
    if (action === "grade") {
      for (const name of ["keys", "replays", "check"]) {
        if (name in flags && (typeof flags[name] !== "string" || !flags[name] || flags[name].startsWith("--"))) throw new ReviewError("usage", `--${name} needs a value.\n${REVIEW_HELP}`, { exit: 2 });
      }
      const { gradeAnswerKeys } = await import("./review-grade.mjs");
      print(gradeAnswerKeys({ keys: flags.keys ? path.resolve(cwd, flags.keys) : undefined, replays: flags.replays ? path.resolve(cwd, flags.replays) : undefined, check: flags.check, env }));
      return 0;
    }
    const modules = kit ?? await loadKit();
    const options = { env, kit: modules, ...(git ? { git } : {}), ...(now ? { now } : {}) };
    if (action === "plan") {
      if (!flags.check) throw new ReviewError("usage", "Name the check: --check breaker or --check cabinet.", { exit: 2 });
      const requestText = flags["request-file"] ? fs.readFileSync(path.resolve(cwd, flags["request-file"]), "utf8") : flags.request ?? "";
      const plan = await planReview({ ...options, cwd, check: flags.check, tier: flags.tier, protectedPath: Boolean(flags.protected), runner: flags.runner ?? "auto", requestText, claudeError: flags["claude-error"] ?? "", full: Boolean(flags.full) });
      print(planSummary(plan));
      return 0;
    }
    if (action === "run") {
      if (!flags.plan) throw new ReviewError("usage", "Give the plan: --plan <file> from super-outer review plan.", { exit: 2 });
      const result = await runReview({ ...options, plan: readPlan(path.resolve(cwd, flags.plan)), ...(consultFn ? { consultFn } : {}), ...(childRunner ? { childRunner } : {}) });
      print(result);
      return result.outcome === "completed" ? 0 : 1;
    }
    if (action === "record") {
      if (!flags.plan) throw new ReviewError("usage", "Give the plan: --plan <file> from super-outer review plan.", { exit: 2 });
      const raw = flags.input ? fs.readFileSync(path.resolve(cwd, flags.input), "utf8") : await readAll(stdin);
      let answer;
      try { answer = JSON.parse(raw); } catch (error) { throw new ReviewError("answer-invalid", `The answer is not JSON: ${firstLine(error.message, 160)}`, { exit: 2 }); }
      const result = recordReview({ ...options, plan: readPlan(path.resolve(cwd, flags.plan)), answer });
      print(result);
      return result.outcome === "completed" ? 0 : 1;
    }
    if (action === "escaped") {
      print(recordEscaped({ ...options, cwd, check: flags.check, title: flags.title, finding: flags.finding, surface: flags.surface ?? null, severity: flags.severity ?? "important", of: flags.of }));
      return 0;
    }
    if (action === "ledger") {
      print(ledgerView({ ...options, cwd, check: flags.check }));
      return 0;
    }
    throw new ReviewError("usage", `Unknown review action: ${action}.\n${REVIEW_HELP}`, { exit: 2 });
  } catch (error) {
    stderr.write(`${JSON.stringify({ error: error.code ?? "failed", message: error.message, ...(error.details ? { details: error.details } : {}) }, null, 2)}\n`);
    return Number.isInteger(error.exit) ? error.exit : 1;
  }
}
