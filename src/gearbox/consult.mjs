/**
 * `super-outer consult --stdin` (6.9): one agent asks the other for an
 * independent view, in either direction, with no handover prepared by a person.
 *
 * The consultant works with its normal tools and its owner's normal setup
 * (skills, hooks and the wiki stay on) in its own throwaway copy of the
 * repository: a git worktree at HEAD with the owner agent's uncommitted
 * changes applied and committed there as a snapshot. It may write mockups,
 * prototypes and experiments in that copy; it cannot touch the owner agent's
 * working tree. Its answer is read from an answer file named in the brief, not
 * from its last message, because a person's own Stop hooks can replace that.
 *
 * Guards: no consultation from inside a consultation; one consultation per
 * repository at a time; at most MAX_CONSULTS and MAX_MINUTES per task,
 * reserved before starting; a time limit that ends the whole process group.
 */

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { baseRef, testChanges } from "./advice.mjs";
import { readRun, projectRoot } from "./runner.mjs";
import { acquireLock, appendHistory, currentHost, gearboxDir, gearboxMode, indexFile, newId, readJson, repoKey, updateJson } from "./store.mjs";

export const MAX_CONSULTS = 3;
export const MAX_MINUTES = 30;
// `plan` (7.4, 21 December 2026): the cabinet's test plan, written by a model that did not build the change.
export const PURPOSES = ["diagnose", "review", "alternatives", "plan"];
// From 7.0 the software breaker and the user cabinet can run on the other
// agent. Only `super-outer review run` asks for these purposes: it plans the
// run, reads the answer as JSON and writes the review ledger.
export const REVIEW_PURPOSES = ["breaker", "cabinet"];
// A full run and up to three fix rounds per check per task.
export const MAX_REVIEW_RUNS = 4;
const REVIEW_TIMEOUT_S = { default: 2700, max: 7200 };
const EFFORTS = {
  claude: ["low", "medium", "high", "xhigh", "max"],
  codex: ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"],
};
const OUTPUT_LIMIT = 4 * 1024 * 1024;
const BRIEF_DIR = ".super-outer-consult";

const git = (cwd, args, options = {}) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024, timeout: 60_000, ...options });

const PURPOSE_TEXT = {
  diagnose: "Diagnose the failure independently. Form your own hypotheses from the code and the evidence, test them in this copy (you may run the tests and add experiments), and name the root cause with the evidence for it. If you can, show the smallest fix in this copy.",
  review: "Review the change independently against the requirements and acceptance criteria. Look for wrong behaviour, regressions, test gaming (deleted or weakened tests, skips, hard-coded answers) and real risks a user would feel. Rank findings by practical severity; ignore improbable edge cases unless the damage would be serious.",
  alternatives: "Propose genuinely different approaches or designs, not variations of one idea. You may build quick mockups or prototypes in this copy to show them. For each, say what it is better and worse at, and recommend one.",
  plan: "Write the plan the question asks for, in the format it gives, as your whole answer. Read the code, the screens and any people record in this copy to learn what people do with the product. Do not review the change for bugs and do not change code; the plan is the answer.",
  breaker: "Run Super-outer's break-the-service skill on this copy, as the brief below says: start the service from this checkout, play the breaker persona against that local copy only, and report what breaks. Report only: do not fix anything.",
  cabinet: "Run Super-outer's test-with-a-user-cabinet skill on this copy, as the brief below says: run the named seats against the target the brief names (the staging the owner named for this run, or else a local copy started from this checkout), and report what they found. Do not fix anything; the owner agent fixes after reading your answer.",
};

export const isReviewPurpose = (purpose) => REVIEW_PURPOSES.includes(purpose);

/** Validate and complete the request. Throws with a plain message. */
export function normaliseRequest(input, { host, reviewRun = false }) {
  const request = input && typeof input === "object" ? input : {};
  const to = String(request.to ?? "").toLowerCase() || (host === "codex" ? "claude" : "codex");
  if (!["claude", "codex"].includes(to)) throw new Error('"to" must be "claude" or "codex".');
  const purpose = String(request.purpose ?? "").toLowerCase();
  const review = isReviewPurpose(purpose);
  if (review && !reviewRun) throw new Error(`A ${purpose} run on the other agent starts with super-outer review plan, then super-outer review run --plan <file>.`);
  if (!PURPOSES.includes(purpose) && !review) throw new Error(`"purpose" must be one of ${PURPOSES.join(", ")}.`);
  const stage = String(request.stage ?? "A").toUpperCase();
  if (!["A", "B"].includes(stage)) throw new Error('"stage" must be "A" (independent) or "B" (with earlier hypotheses).');
  const effort = String(request.effort ?? "high").toLowerCase();
  if (!EFFORTS[to].includes(effort)) throw new Error(`${to === "codex" ? "Codex" : "Claude"} accepts effort ${EFFORTS[to].join(", ")}.`);
  const question = String(request.question ?? "").trim();
  if (!question) throw new Error('"question" is required: what the other agent should look at.');
  const list = (value) => (Array.isArray(value) ? value.map((v) => String(v)).filter(Boolean) : []);
  const timeout = Number(request.timeout_s ?? (review ? REVIEW_TIMEOUT_S.default : 900));
  const maxTimeout = review ? REVIEW_TIMEOUT_S.max : 3600;
  return {
    to,
    purpose,
    stage: review ? "A" : stage,
    effort,
    model: request.model ? String(request.model) : null,
    // A review brief carries the surfaces, seats or probes and the earlier findings to re-check.
    question: question.slice(0, review ? 24000 : 8000),
    acceptance: list(request.acceptance).slice(0, 30),
    files: list(request.files).slice(0, 40),
    hypotheses: stage === "B" && !review ? String(request.hypotheses ?? "").slice(0, 8000) : "",
    owner_asked: request.owner_asked === true,
    timeout_s: Number.isFinite(timeout) ? Math.min(Math.max(timeout, 60), maxTimeout) : (review ? REVIEW_TIMEOUT_S.default : 900),
  };
}

const taskKey = (root) => {
  const task = readJson(path.join(root, ".engineering", "super-outer", "current-task.json"), null);
  const id = task?.task_id ?? task?.id;
  if (id) return `task:${id}`;
  let branch = "";
  try { branch = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]).trim(); } catch {}
  return `branch:${branch || "unknown"}:${new Date().toISOString().slice(0, 10)}`;
};

/**
 * Reserve one consultation and its time against the task's budget, atomically.
 * A breaker or cabinet run counts apart from consultations: at most
 * MAX_REVIEW_RUNS per check per task, each bounded by its own time limit.
 */
export function reserveBudget(root, request, env = process.env) {
  const file = path.join(gearboxDir(env), "budget", `${repoKey(root)}.json`);
  const review = isReviewPurpose(request.purpose);
  const key = review ? `${taskKey(root)}#${request.purpose}` : taskKey(root);
  let refused = null;
  updateJson(file, `budget-${repoKey(root)}`, { tasks: {} }, (state) => {
    const tasks = state?.tasks && typeof state.tasks === "object" ? state.tasks : {};
    const used = tasks[key] ?? { count: 0, minutes: 0 };
    const minutes = request.timeout_s / 60;
    if (review) {
      if (used.count >= MAX_REVIEW_RUNS) refused = `This task has already had ${used.count} ${request.purpose} runs on the other agent: a full run and three fix rounds. Ask the owner before another.`;
    } else if (used.count >= MAX_CONSULTS) refused = `This task has already had ${used.count} consultations, the limit. Decide with the owner whether another is worth it.`;
    else if (used.minutes + minutes > MAX_MINUTES + 0.01) refused = `This consultation could take the task past ${MAX_MINUTES} minutes of consultation. Ask with a shorter time limit or ask the owner.`;
    if (refused) return state;
    tasks[key] = { count: used.count + 1, minutes: used.minutes + minutes, at: new Date().toISOString() };
    return { schema_version: 1, tasks };
  }, env);
  return { key, refused };
}

/** Give back a reservation when the consultation never started. */
function refundBudget(root, key, reservedMinutes, env) {
  const file = path.join(gearboxDir(env), "budget", `${repoKey(root)}.json`);
  try {
    updateJson(file, `budget-${repoKey(root)}`, { tasks: {} }, (state) => {
      const used = state?.tasks?.[key];
      if (used) {
        used.count = Math.max(0, used.count - 1);
        used.minutes = Math.max(0, used.minutes - reservedMinutes);
      }
      return state;
    }, env);
  } catch {}
}

/** Settle the reserved minutes to the real duration. */
function settleBudget(root, key, reservedMinutes, actualMinutes, env) {
  const file = path.join(gearboxDir(env), "budget", `${repoKey(root)}.json`);
  try {
    updateJson(file, `budget-${repoKey(root)}`, { tasks: {} }, (state) => {
      const used = state?.tasks?.[key];
      if (used) used.minutes = Math.max(0, used.minutes - reservedMinutes + actualMinutes);
      return state;
    }, env);
  } catch {}
}

/** Repeated failures the runner has seen in this repository, newest first. */
export function knownFailures(root, env = process.env) {
  const index = readJson(indexFile(root, env), { commands: {} });
  const out = [];
  for (const entry of Object.values(index.commands ?? {})) {
    if (entry.exit_code === 0) continue;
    const run = readRun(root, entry.last_run_id, env);
    if (run) out.push(run);
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 3);
}

/** The throwaway copy: HEAD plus the owner's uncommitted changes, committed there as a snapshot. */
export function makeCopy(root, id, env = process.env) {
  const copy = path.join(gearboxDir(env), "copies", repoKey(root), id);
  fs.mkdirSync(path.dirname(copy), { recursive: true, mode: 0o700 });
  git(root, ["worktree", "add", "--detach", "--quiet", copy, "HEAD"]);
  try {
    return { copy, snapshot: fillCopy(root, copy) };
  } catch (error) {
    removeCopy(root, copy);
    throw error;
  }
}

function fillCopy(root, copy) {
  const diff = git(root, ["diff", "HEAD", "--binary"]);
  if (diff.trim()) git(copy, ["apply", "--binary", "--whitespace=nowarn"], { input: diff });
  const untracked = git(root, ["ls-files", "--others", "--exclude-standard", "-z"]).split("\0").filter(Boolean);
  for (const file of untracked.slice(0, 2000)) {
    const from = path.join(root, file);
    try {
      const stat = fs.lstatSync(from);
      if (!stat.isFile() || stat.size > 5 * 1024 * 1024) continue;
      fs.mkdirSync(path.dirname(path.join(copy, file)), { recursive: true });
      fs.copyFileSync(from, path.join(copy, file));
    } catch {}
  }
  git(copy, ["add", "-A"]);
  const identity = ["-c", "user.name=Super-outer", "-c", "user.email=super-outer@localhost", "-c", "commit.gpgsign=false"];
  execFileSync("git", ["-C", copy, ...identity, "commit", "--quiet", "--no-verify", "--allow-empty", "-m", "super-outer: owner snapshot for consultation"], { stdio: "ignore", timeout: 60_000 });
  return git(copy, ["rev-parse", "HEAD"]).trim();
}

export function removeCopy(root, copy) {
  try { git(root, ["worktree", "remove", "--force", copy]); } catch {
    fs.rmSync(copy, { recursive: true, force: true });
    try { git(root, ["worktree", "prune"]); } catch {}
  }
}

/** What the consultant changed in its copy, excluding the brief folder. */
export function consultantChanges(copy, snapshot) {
  const files = new Set();
  try {
    for (const line of git(copy, ["diff", "--name-only", snapshot]).split("\n")) if (line && !line.startsWith(`${BRIEF_DIR}/`)) files.add(line);
    for (const line of git(copy, ["ls-files", "--others", "--exclude-standard"]).split("\n")) if (line && !line.startsWith(`${BRIEF_DIR}/`)) files.add(line);
  } catch {}
  return [...files].sort();
}

export function buildBrief(request, { root, copy, answerFile, failures, diffStat }) {
  const sections = [
    `# Consultation brief (${request.purpose})`,
    "",
    `You are being consulted by another coding agent that owns this task. Work independently. You are in a throwaway copy of the repository at ${copy}; the owner agent's uncommitted changes are already applied and committed here as the latest commit. You may read, run, create and change files in this copy, including mockups, prototypes and experiments. The owner agent will see your changes and decide what to bring across. Do not push, deploy, publish, change anything outside this copy, or start another consultation.`,
    "",
    "## Your job",
    PURPOSE_TEXT[request.purpose],
    "",
    "## Question",
    request.question,
  ];
  if (request.acceptance.length) sections.push("", "## Acceptance criteria", ...request.acceptance.map((a) => `- ${a}`));
  if (request.files.length) sections.push("", "## Start with these files", ...request.files.map((f) => `- ${f}`));
  if (diffStat.trim()) sections.push("", "## What the owner agent has changed so far (against the last commit before the snapshot)", "```", diffStat.trim().slice(0, 4000), "```");
  if (failures.length) {
    sections.push("", "## Failing tests the owner agent keeps hitting (recorded by Super-outer)");
    for (const run of failures) {
      sections.push(`- \`${run.command}\` exited ${run.exit_code}; ${run.trajectory === "repeated" ? `the same failure ${run.repeat_count + 1} runs in a row` : run.trajectory}:`);
      for (const f of run.failures.slice(0, 5)) sections.push(`  - ${f.test}: ${f.type}${f.message ? ` - ${f.message}` : ""}`);
    }
  }
  if (request.stage === "B" && request.hypotheses) sections.push("", "## What the owner agent has already tried and believed", "Read this only after forming your own view; say where you agree and where you do not.", request.hypotheses);
  if (isReviewPurpose(request.purpose)) {
    sections.push(
      "",
      "## How to answer",
      `Write your answer as one JSON object, in the shape the brief gives, to this file: ${answerFile}`,
      `Save the full report and any screenshots in ${path.join(path.dirname(answerFile), "report")}; they are kept after this copy is removed.`,
      "Writing the answer file is required; your final chat message is not read.",
    );
    return `${sections.join("\n")}\n`;
  }
  sections.push(
    "",
    "## How to answer",
    `Write your complete answer, in Markdown, to this file: ${answerFile}`,
    "Lead with the conclusion. Separate what you verified (commands run, results seen) from what you infer. List any files you created or changed in this copy and why.",
    "Writing that file is required; your final chat message is not read.",
  );
  void root;
  return `${sections.join("\n")}\n`;
}

export function commandFor(request, { copy, prompt }) {
  const review = isReviewPurpose(request.purpose);
  if (request.to === "codex") {
    const args = ["exec", "-s", "workspace-write", "-C", copy, "--json", "--skip-git-repo-check", "-c", `model_reasoning_effort=${request.effort}`];
    // A breaker persona or a cabinet seat must reach the app it started on
    // this machine; the workspace sandbox blocks every connection otherwise.
    if (review) args.push("-c", "sandbox_workspace_write.network_access=true");
    if (request.model) args.push("-m", request.model);
    args.push(prompt);
    return { file: "codex", args };
  }
  const tools = ["Bash", "Read", "Edit", "Write", "Glob", "Grep", ...(review ? ["Agent", "Skill"] : [])];
  const args = ["-p", prompt, "--output-format", "json", "--effort", request.effort, "--permission-mode", "acceptEdits", "--allowedTools", ...tools];
  if (request.model) args.push("--model", request.model);
  return { file: "claude", args };
}

/**
 * What the other agent's own output says about the run: the models it used
 * and the cost it reported (Claude Code's JSON result), or the tokens Codex
 * counted. Nothing here is guessed; a missing field stays missing.
 */
export function runUsage(to, stdout) {
  const models = [];
  let cost = { usd: null, source: "unknown" };
  const lines = String(stdout ?? "").split("\n").filter(Boolean);
  if (to === "claude") {
    try {
      const result = JSON.parse(lines.at(-1));
      for (const id of Object.keys(result.modelUsage ?? {})) models.push(id);
      if (typeof result.total_cost_usd === "number" && result.total_cost_usd >= 0) cost = { usd: result.total_cost_usd, source: "reported" };
    } catch {}
    return { models, cost };
  }
  const tokens = { input: 0, output: 0, cached_input: 0 };
  let counted = false;
  for (const line of lines) {
    try {
      const event = JSON.parse(line);
      const model = event.model ?? event.item?.model ?? event.thread?.model;
      if (typeof model === "string" && model && !models.includes(model)) models.push(model);
      const usage = event.type === "turn.completed" ? event.usage : null;
      if (usage && typeof usage === "object") {
        counted = true;
        tokens.input += Number(usage.input_tokens) || 0;
        tokens.output += Number(usage.output_tokens) || 0;
        tokens.cached_input += Number(usage.cached_input_tokens) || 0;
      }
    } catch {}
  }
  if (counted) cost = { usd: null, tokens, source: "unknown" };
  return { models, cost };
}

export function classifyOutcome({ exitCode, timedOut, stderr, stdout, answer }) {
  if (timedOut) return "timeout";
  if (answer) return "ok";
  const text = `${stderr}\n${stdout}`;
  if (/usage limit|rate.?limit|429|too many requests|quota/i.test(text)) return "rate_limited";
  if (/not logged in|login required|unauthori[sz]ed|401|authentication|please run .*login/i.test(text)) return "auth";
  if (exitCode !== 0) return "failed";
  return "invalid_output";
}

/**
 * The consultant's last message from its structured output. It is never taken
 * as the answer: a person's own end-of-turn hook can replace it (a wiki
 * receipt, for example). It is returned beside an invalid_output result so the
 * owner agent can judge it.
 */
export function fallbackAnswer(to, stdout) {
  if (to === "claude") {
    try {
      const parsed = JSON.parse(stdout.trim().split("\n").filter(Boolean).at(-1));
      return typeof parsed.result === "string" ? parsed.result : "";
    } catch {
      return "";
    }
  }
  let last = "";
  for (const line of stdout.split("\n")) {
    try {
      const event = JSON.parse(line);
      const item = event.item ?? {};
      if (event.type === "item.completed" && (item.type === "agent_message" || item.item_type === "assistant_message") && item.text) last = item.text;
    } catch {}
  }
  return last;
}

export function runChild({ file, args, cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    const child = spawn(file, args, { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const bound = (current, chunk) => (current.length < OUTPUT_LIMIT ? current + chunk.toString("utf8") : current);
    child.stdout.on("data", (chunk) => { stdout = bound(stdout, chunk); });
    child.stderr.on("data", (chunk) => { stderr = bound(stderr, chunk); });
    const kill = (signal) => { try { process.kill(-child.pid, signal); } catch {} };
    const timer = setTimeout(() => {
      timedOut = true;
      kill("SIGTERM");
      setTimeout(() => kill("SIGKILL"), 5000).unref();
    }, timeoutMs);
    const stop = () => kill("SIGTERM");
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    let settled = false;
    const finish = (exitCode, extraError = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ exitCode, stdout, stderr: extraError ? `${stderr}\n${extraError}` : stderr, timedOut });
    };
    child.on("error", (error) => finish(127, error.message));
    // The consultant itself has ended. Anything it left running (a preview
    // server, a watcher) ends with it; a background process that still holds
    // the output pipes must not keep the consultation open until the time limit.
    child.on("exit", (code) => {
      kill("SIGTERM");
      setTimeout(() => kill("SIGKILL"), 2000).unref();
      setTimeout(() => finish(code ?? 1), 1500);
    });
    child.on("close", (code) => finish(code ?? 1));
  });
}

/** Copy a review run's report folder out of the throwaway copy before it is removed. */
function keepReport(from, to) {
  try {
    if (!fs.statSync(from).isDirectory()) return null;
    fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
    fs.cpSync(from, to, { recursive: true, dereference: false, errorOnExist: false, force: true });
    return to;
  } catch {
    return null;
  }
}

/**
 * Run one consultation. Returns a result object; never throws for an expected
 * refusal (those come back with outcome "refused" or "budget_exhausted").
 */
export async function consult(input, { cwd = process.cwd(), env = process.env, runner = runChild, copier = makeCopy, reviewRun = false, reportTo = null } = {}) {
  const host = currentHost(env);
  const refuse = (outcome, reason) => ({ outcome, reason });
  if (env.SUPER_OUTER_CONSULT_DEPTH) return refuse("refused", "This agent is itself a consultant; it cannot start another consultation.");
  let request;
  try {
    request = normaliseRequest(input, { host, reviewRun });
  } catch (error) {
    return refuse("refused", error.message);
  }
  const review = isReviewPurpose(request.purpose);
  const mode = gearboxMode(env);
  if ((mode === "solo" || mode === "off") && !request.owner_asked) {
    return refuse("refused", `The owner has set the gearbox to ${mode}, so the other agent is not consulted unless the owner asks for it (send "owner_asked": true).`);
  }
  const root = projectRoot(cwd);
  try { git(root, ["rev-parse", "--verify", "HEAD"]); } catch {
    return refuse("refused", "A consultation needs a git repository with at least one commit.");
  }
  const lock = acquireLock(`consult-${repoKey(root)}`, { env, waitMs: 0, leaseMs: (request.timeout_s + 120) * 1000 });
  if (!lock) return refuse("refused", "Another consultation is already running in this repository; wait for it to finish.");
  const id = newId();
  let copy = null;
  let budgetKey = null;
  let started = false;
  const startedAt = Date.now();
  try {
    const budget = reserveBudget(root, request, env);
    budgetKey = budget.key;
    if (budget.refused) return refuse("budget_exhausted", budget.refused);
    const made = copier(root, id, env);
    copy = made.copy;
    const briefDir = path.join(copy, BRIEF_DIR);
    fs.mkdirSync(briefDir, { recursive: true });
    const answerFile = path.join(briefDir, review ? "answer.json" : "answer.md");
    let diffStat = "";
    try { diffStat = git(copy, ["diff", "--stat", `${made.snapshot}~1`, made.snapshot]); } catch {}
    const brief = buildBrief(request, { root, copy, answerFile, failures: knownFailures(root, env), diffStat });
    const briefFile = path.join(briefDir, "brief.md");
    fs.writeFileSync(briefFile, brief);
    const prompt = `Read the consultation brief at ${briefFile} and follow it. Write your answer to ${answerFile}.`;
    const { file, args } = commandFor(request, { copy, prompt });
    const childEnv = { ...env, SUPER_OUTER_CONSULT_DEPTH: "1" };
    delete childEnv.CODEX_THREAD_ID;
    delete childEnv.CLAUDECODE;
    delete childEnv.CLAUDE_CODE_ENTRYPOINT;
    childEnv.SUPER_OUTER_CLIENT = request.to;
    started = true;
    const result = await runner({ file, args, cwd: copy, env: childEnv, timeoutMs: request.timeout_s * 1000 });
    let answer = "";
    try { answer = fs.readFileSync(answerFile, "utf8").trim(); } catch {}
    const reportDir = review && reportTo ? keepReport(path.join(briefDir, "report"), reportTo) : null;
    const lastMessage = answer ? "" : fallbackAnswer(request.to, result.stdout).trim();
    const outcome = classifyOutcome({ ...result, answer });
    const testChangesSeen = testChanges(root, baseRef(root));
    const changed = consultantChanges(copy, made.snapshot);
    const minutes = (Date.now() - startedAt) / 60000;
    settleBudget(root, budgetKey, request.timeout_s / 60, minutes, env);
    appendHistory({ kind: "consult", repo: repoKey(root), host, mode, to: request.to, purpose: request.purpose, stage: request.stage, effort: request.effort, outcome, answer_source: answer ? "answer_file" : null, minutes: Math.round(minutes * 10) / 10, changed_files: changed.length }, env);
    const keep = changed.length > 0;
    if (!keep) {
      removeCopy(root, copy);
      copy = null;
    }
    return {
      outcome,
      to: request.to,
      purpose: request.purpose,
      stage: request.stage,
      effort: request.effort,
      minutes: Math.round(minutes * 10) / 10,
      answer: answer || null,
      answer_source: answer ? "answer_file" : null,
      ...(lastMessage ? { last_message_unverified: lastMessage.slice(0, 4000) } : {}),
      ...(testChangesSeen.length ? { test_changes: testChangesSeen } : {}),
      changed_files: changed,
      copy: keep ? made.copy : null,
      snapshot: keep ? made.snapshot : null,
      see_changes: keep ? `git -C "${made.copy}" diff ${made.snapshot}` : null,
      note: "A consultation is advice from another agent, not proof. Verify anything you adopt with the tests.",
      ...(review ? { report_dir: reportDir, usage: runUsage(request.to, result.stdout) } : {}),
      ...(outcome === "ok" ? {} : { error_tail: `${result.stderr}`.trim().split("\n").slice(-5).join("\n").slice(0, 1200) }),
    };
  } catch (error) {
    if (copy) removeCopy(root, copy);
    if (budgetKey && !started) refundBudget(root, budgetKey, request.timeout_s / 60, env);
    appendHistory({ kind: "consult", repo: repoKey(root), host, mode, to: request.to, purpose: request.purpose, outcome: "failed" }, env);
    return refuse("failed", error.message);
  } finally {
    lock();
  }
}
