/**
 * Self-update (owner decision 2; DESIGN.md §3.8, §5.4–§5.6).
 *
 * Builder B2. For each plugin: undo an interrupted install, find what is
 * installed, find the newest commit on the branch whose CI passed, relate the
 * two, and decide by the table in §5.4:
 *   GitHub newer        -> install (live) / would-install (report-only), never a first install
 *   same or local ahead -> keep
 *   diverged, unknown,
 *   no CI pass          -> change nothing and tell the owner
 *   offline, planned    -> skip
 * Report-only for the first 7 days after the first run on a machine (auto
 * mode), then live; the day it switches the owner gets one notice. The kit
 * never runs launchctl: `schedule` prints or writes the plist and the one
 * line for the owner to run.
 *
 * Node >= 20, ESM, no dependencies.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { assertValid } from "./schema.mjs";
import { accountFor, compareInstalled, createGitHub } from "./git-compare.mjs";
import { EXIT, KitError, acquireLock, appendJsonl, envForHome, firstLine, kitDataDir, newId, nowIso, readJson, readJsonl, writeJsonAtomic } from "./util.mjs";

export const REPORT_ONLY_DAYS = 7;
export const ENTRY_SCHEMA = "harness-kit/self-update-entry@1";
export const STATE_SCHEMA = "harness-kit/self-update-state@1";
export const REGISTRY_SCHEMA = "harness-kit/registry@1";
export const LAUNCHD_LABEL = "local.harness-kit.self-update";

const DAY_MS = 24 * 60 * 60 * 1000;
const KIT_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const toMs = (value) => (value instanceof Date ? value.getTime() : typeof value === "string" ? Date.parse(value) : Number(value));
const dayText = (iso) => { const d = new Date(iso); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
const short = (sha) => String(sha ?? "unknown").slice(0, 7);

// ---------------------------------------------------------------------------
// Paths and state

const selfUpdateDir = (env) => path.join(kitDataDir(env), "self-update");
export function statePath(env = process.env) { return path.join(selfUpdateDir(env), "state.json"); }
export function logPath(env = process.env) { return path.join(selfUpdateDir(env), "log.jsonl"); }
export function noticesPath(env = process.env) { return path.join(selfUpdateDir(env), "notices.jsonl"); }
export function registryPath(env = process.env) { return path.join(kitDataDir(env), "registry.json"); }

/** { schema, first_run_at, switch_at, told_switch_at, switch_notice_at, switch_notice_id, last_checked: { [plugin]: iso } } */
export function readState({ env = process.env } = {}) {
  const stored = readJson(statePath(env), null) ?? {};
  return {
    schema: STATE_SCHEMA,
    first_run_at: stored.first_run_at ?? null,
    switch_at: stored.switch_at ?? null,
    told_switch_at: stored.told_switch_at ?? null,
    switch_notice_at: stored.switch_notice_at ?? null,
    switch_notice_id: stored.switch_notice_id ?? null,
    last_checked: stored.last_checked && typeof stored.last_checked === "object" ? stored.last_checked : {},
  };
}

const writeState = (env, state) => writeJsonAtomic(statePath(env), state);

/**
 * The mode in force: the machine's fixed mode, or in auto mode report-only
 * until switch_at and live from then on. switched_today is true on the first
 * run at or after switch_at, until the switch notice has been written.
 */
export function effectiveMode({ state, machine, now = () => new Date() }) {
  const configured = machine?.self_update?.mode ?? "auto";
  if (configured !== "auto") return { mode: configured, switch_at: null, switched_today: false };
  const at = toMs(now());
  if (!state?.switch_at) return { mode: "report-only", switch_at: new Date(at + REPORT_ONLY_DAYS * DAY_MS).toISOString(), switched_today: false };
  if (at < Date.parse(state.switch_at)) return { mode: "report-only", switch_at: state.switch_at, switched_today: false };
  return { mode: "live", switch_at: state.switch_at, switched_today: !state.switch_notice_at };
}

/** Causes (compareInstalled `cause`) that mean GitHub cannot be asked from this machine at all (§5.5 "cannot fetch"). */
export const CANNOT_FETCH = Object.freeze(["gh-missing", "gh-account"]);

/**
 * The decision table of DESIGN.md §5.4. Pure. `cause` refines "offline": gh missing or not signed in
 * is skip-and-tell (the owner must act), while GitHub simply unreachable is a quiet skip.
 */
export function decide({ relation, mode, installed, cause = null }) {
  if (mode === "off") return { decision: "skip", tell_owner: false, reason: "self-update is off" };
  if (relation === "not-installed" || installed === null) return { decision: "skip", tell_owner: false, reason: "not installed here; self-update never makes a first install" };
  switch (relation) {
    case "behind":
      return mode === "live"
        ? { decision: "install", tell_owner: false, reason: "GitHub has a newer commit that passed CI" }
        : { decision: "would-install", tell_owner: true, reason: "GitHub has a newer commit that passed CI; report-only" };
    case "equal": return { decision: "keep", tell_owner: false, reason: "the installed copy is the newest passed commit" };
    case "ahead": return { decision: "keep", tell_owner: false, reason: "the installed copy is ahead of (descends from) the newest passed commit" };
    case "diverged": return { decision: "change-nothing", tell_owner: true, reason: "the installed copy and GitHub have diverged" };
    case "unknown": return { decision: "change-nothing", tell_owner: true, reason: "the installed commit is not known to GitHub" };
    case "no-ci-pass": return { decision: "change-nothing", tell_owner: true, reason: "no recent commit passed CI" };
    case "offline":
      return CANNOT_FETCH.includes(cause)
        ? { decision: "skip", tell_owner: true, reason: "GitHub cannot be asked from this machine (cannot fetch)" }
        : { decision: "skip", tell_owner: false, reason: "GitHub could not be reached" };
    case "ci-planned": case "disabled": return { decision: "skip", tell_owner: false, reason: relation };
    default: return { decision: "change-nothing", tell_owner: true, reason: `unexpected relation ${relation}` };
  }
}

// ---------------------------------------------------------------------------
// Notices and registry

/**
 * Appends an owner notice ({ id, at, plugin, message, kind }) unless an
 * unacknowledged one with the same plugin and message is already open, which
 * is returned instead. Daily runs therefore do not repeat themselves.
 */
export function appendNotice({ env = process.env, plugin, message, kind = "self-update", now = () => new Date() }) {
  const open = readNotices({ env, unacknowledged: true }).find((notice) => notice.plugin === plugin && notice.message === message);
  if (open) return { ...open, repeated: true };
  const notice = { id: newId("N", { now: () => toMs(now()) }), at: nowIso(now), plugin: plugin ?? null, kind, message };
  appendJsonl(noticesPath(env), notice);
  return notice;
}

/** Owner notices, oldest first; by default only those not yet acknowledged. */
export function readNotices({ env = process.env, unacknowledged = true } = {}) {
  const { entries } = readJsonl(noticesPath(env));
  const acked = new Set(entries.filter((entry) => typeof entry.ack === "string").map((entry) => entry.ack));
  return entries
    .filter((entry) => typeof entry.id === "string" && typeof entry.message === "string")
    .filter((entry) => !unacknowledged || !acked.has(entry.id))
    .map(({ id, at, plugin, message, kind }) => ({ id, at, plugin, message, kind }));
}

/** Acknowledges notices by id, or every open one with `all`. Acknowledging the switch notice sets told_switch_at. */
export function acknowledgeNotices({ env = process.env, ids = [], all = false, now = () => new Date() } = {}) {
  const open = readNotices({ env, unacknowledged: true });
  const chosen = all ? open.map((notice) => notice.id) : ids.filter((id) => open.some((notice) => notice.id === id));
  for (const id of chosen) appendJsonl(noticesPath(env), { ack: id, at: nowIso(now) });
  const state = readState({ env });
  if (state.switch_notice_id && chosen.includes(state.switch_notice_id) && !state.told_switch_at) writeState(env, { ...state, told_switch_at: nowIso(now) });
  return chosen;
}

/** Records the installed copy's config and kit for the daily job (DESIGN.md §5.6). */
export function updateRegistry({ env = process.env, plugin, configFile, kitDir, kitVersion, now = () => new Date() }) {
  const file = registryPath(env);
  const release = acquireLock(path.join(kitDataDir(env), "locks", "registry"), { waitMs: 2000 });
  try {
    const current = readJson(file, null);
    const plugins = current?.plugins && typeof current.plugins === "object" ? { ...current.plugins } : {};
    plugins[plugin] = { config_file: path.resolve(configFile), kit_dir: path.resolve(kitDir), kit_version: String(kitVersion), updated_at: nowIso(now) };
    writeJsonAtomic(file, { schema: REGISTRY_SCHEMA, plugins });
    return file;
  } finally {
    release?.();
  }
}

/** Registered plugins whose config file and kit still exist: [{ plugin, config_file, kit_dir, kit_version }]. */
export function registeredConfigs({ env = process.env } = {}) {
  const plugins = readJson(registryPath(env), null)?.plugins ?? {};
  return Object.entries(plugins)
    .filter(([, entry]) => entry && fs.existsSync(entry.config_file) && fs.existsSync(path.join(entry.kit_dir, "bin", "kit.mjs")))
    .map(([plugin, entry]) => ({ plugin, ...entry }));
}

// ---------------------------------------------------------------------------
// Owner-facing lines (DESIGN.md §15: drafts for the owner's review)

const hooksLine = (display) => `Codex skips its changed hooks until you review them: open Codex, type /hooks, trust the ${display} entries, then start a new session. That step stays yours.`;

const HOST_LABEL = Object.freeze({ claude: "Claude Code", codex: "Codex" });

/** Why the installed copy could not be compared (cmp.cause), in the owner's words. Draft wording (DESIGN.md §15). */
function unknownMessage({ config, cmp, account, installed }) {
  const display = config.plugin.display_name;
  const branch = config.github.branch;
  const repo = config.github.repo;
  switch (cmp?.cause) {
    case "hosts-differ": {
      const held = (cmp.hosts ?? []).map((entry) => `${HOST_LABEL[entry.host] ?? entry.host} ${entry.version ?? "version unknown"}${entry.commit ? ` (commit ${short(entry.commit)})` : ""}`).join(", ");
      return `${display}: Claude Code and Codex hold different copies (${held}), so there is no one installed copy to compare with GitHub ${branch}. Nothing was changed. Install it again so both hold the same copy.`;
    }
    case "no-digest-match":
      return `${display}: the installed copy doesn't match any recent commit on GitHub ${branch}, so it can't be compared. Nothing was changed.`;
    case "commit-unknown-to-github":
      return `${display}: the installed commit ${short(installed?.commit)} is not known to GitHub ${repo}, so it can't be compared. Nothing was changed.`;
    case "github-not-found":
      return `${display}: GitHub answered "not found" for ${repo} (branch ${branch}); the account ${account} may not be able to see it. Nothing was changed.`;
    case "git-compare-failed":
      return `${display}: the local cache clone could not compare the installed commit ${short(installed?.commit)} with GitHub ${branch}. Nothing was changed.`;
    default:
      return `${display}: the installed copy could not be compared with GitHub ${branch} (${cmp?.cause ?? "unknown"}: ${firstLine(cmp?.reason ?? "no reason given", 200)}). Nothing was changed.`;
  }
}

function messageFor({ config, decision, relation, installed, target, effective, cmp, installResult, account }) {
  const display = config.plugin.display_name;
  const branch = config.github.branch;
  const codexHooks = Boolean(config.hooks?.codex);
  switch (decision) {
    case "would-install":
      return `${display}: GitHub ${branch} has a newer version that passed its checks (${target?.version ?? "version unknown"}, commit ${short(target?.commit)}). Self-update is in report-only mode${effective.switch_at ? ` until ${dayText(effective.switch_at)}` : ""}, so nothing was installed.`;
    case "keep":
      return relation === "ahead"
        ? `${display}: the copy installed here (commit ${short(installed.commit)}) is ahead of GitHub ${branch}'s newest passed commit (${short(target?.commit)}), so it was kept.`
        : `${display}: the copy installed here is GitHub ${branch}'s newest passed commit (${short(target?.commit)}); nothing to do.`;
    case "change-nothing":
      if (relation === "diverged") {
        return `${display}: the copy installed here (${installed.version ?? "version unknown"}, commit ${short(installed.commit)}) and GitHub ${branch} (commit ${short(target?.commit)}, checks passed) have each moved on from a shared starting point. Nothing was changed. Say which one to keep.${codexHooks ? ` If GitHub's is installed, re-trusting its Codex hooks with /hooks stays your step.` : ""}`;
      }
      if (relation === "no-ci-pass") return `${display}: none of the last ${cmp?.checked?.length ?? config.self_update.max_commits} commits on GitHub ${branch} passed their checks, so nothing was installed.`;
      return unknownMessage({ config, cmp, account, installed });
    case "install": {
      const r = installResult;
      if (r?.outcome === "installed" || r?.outcome === "pending-review") {
        const base = `${display} ${target?.version ?? ""} is installed from GitHub (commit ${short(target?.commit)}, checks passed).`.replace("  ", " ");
        return codexHooks ? `${base} ${hooksLine(display)}` : base;
      }
      if (r?.outcome === "installed-with-problems") {
        // Kept: the faults are this machine's (a workflow blocked by a tool or outside skill), not the install's (SD-ROLLBACK).
        return `${display} ${target?.version ?? ""} is installed from GitHub (commit ${short(target?.commit)}, checks passed), but the doctor found problems on this machine. ${(r.next_steps ?? []).join(" ")}`.replace("  ", " ").trim();
      }
      if (r?.outcome === "installed-unproved") return `${display} ${target?.version ?? ""} is installed from GitHub (commit ${short(target?.commit)}), but the check after install did not run, so it is not proved. Run the doctor.`.replace("  ", " ");
      if (r?.outcome === "rolled-back") {
        return r.undo?.restored === false
          ? `${display}: installing commit ${short(target?.commit)} failed (${r.code}), and putting the previous copy back did not complete. See the notice for the manual steps.`
          : `${display}: installing commit ${short(target?.commit)} failed (${r.code}), so the previous copy was put back.`;
      }
      return `${display}: commit ${short(target?.commit)} was not installed (${r?.code ?? "unknown"}): ${r?.reason ?? ""}`.trim();
    }
    case "skip":
    default:
      if (relation === "offline" && cmp?.cause === "gh-account") return `${display}: cannot reach GitHub as ${account}: gh has no signed-in account by that name on this machine. Sign in with gh auth login, and the next run checks again. Nothing was checked or changed.`;
      if (relation === "offline" && cmp?.cause === "gh-missing") return `${display}: cannot reach GitHub: the gh command is not installed on this machine. Install gh and sign in as ${account} with gh auth login. Nothing was checked or changed.`;
      if (relation === "offline") return `${display}: GitHub could not be reached, so nothing was checked or changed.`;
      if (relation === "not-installed") return `${display}: not installed here, so nothing was checked (self-update never makes a first install).`;
      return `${display}: skipped (${cmp?.reason ?? relation}).`;
  }
}

// ---------------------------------------------------------------------------
// The run

const runExit = (entries, noHostEverywhere) => {
  if (entries.some((entry) => entry.exit_code === EXIT.failed)) return EXIT.failed;
  if (entries.some((entry) => entry.exit_code === EXIT.pendingReview)) return EXIT.pendingReview;
  if (noHostEverywhere) return EXIT.noHost;
  return EXIT.ok;
};

/**
 * One self-update run over `configs` (loaded kit configs).
 * -> { mode, switch_at, entries: [SelfUpdateEntry], notices: [string], exit_code, locked? }
 * probes: { github, git, hosts, hostCli, doctor, ledger, findExecutable, tmpDir, realHomes,
 *           lockWaitMs, installApi: { install, installedState, recoverInterrupted } }
 */
export async function selfUpdate({
  configs, machine = {}, home, env: callerEnv = process.env, trigger = "manual", force = false, mode: forcedMode = null,
  probes = {}, now = () => new Date(), log = () => {},
}) {
  if (!["schedule", "doctor", "manual"].includes(trigger)) throw new KitError("bad-trigger", `trigger must be schedule, doctor or manual, not ${trigger}.`, { exit: EXIT.usage });
  if (forcedMode && !["report-only", "live", "off"].includes(forcedMode)) throw new KitError("bad-mode", `mode must be report-only, live or off.`, { exit: EXIT.usage });
  // State, log, notices and lock belong to the home being updated: a run for another home never writes the caller's (C-1).
  const env = envForHome(home, callerEnv);
  // Only a scheduled or manual run starts self-update on a machine (and with it the report-only clock); a doctor run
  // before that writes nothing at all, not even a lock (C-1).
  if (trigger === "doctor" && !fs.existsSync(statePath(env))) {
    return { mode: null, switch_at: null, entries: [], notices: [], exit_code: EXIT.ok, not_started: true, reason: "not started on this machine yet; a scheduled or manual self-update run starts it" };
  }
  const installApi = probes.installApi ?? await import("./install.mjs");
  const runId = newId("U", { now: () => toMs(now()) });
  const entries = [];
  const notices = [];
  const record = (entry) => {
    // The entry schema caps a message at 600 characters; a long install reason is cut, never a crash.
    if (typeof entry.message === "string" && entry.message.length > 600) entry = { ...entry, message: `${entry.message.slice(0, 599)}…` };
    assertValid("self-update-entry", entry);
    appendJsonl(logPath(env), entry);
    entries.push(entry);
    log(entry.message);
    return entry;
  };
  const baseEntry = (config, effective) => ({
    schema: ENTRY_SCHEMA, at: nowIso(now), run_id: runId, machine: machine?.machine ?? null, trigger,
    mode: effective.mode, switch_at: effective.switch_at ?? null, plugin: config.plugin.id,
  });

  const release = acquireLock(path.join(kitDataDir(env), "locks", "self-update"), { waitMs: probes.lockWaitMs ?? 5000, leaseMs: 60 * 60 * 1000 });
  if (!release) {
    const effective = forcedMode ? { mode: forcedMode, switch_at: null } : effectiveMode({ state: readState({ env }), machine, now });
    for (const config of configs) {
      record({
        ...baseEntry(config, effective), installed: { commit: null, version: null, source: "unknown" }, target: null,
        relation: "unknown", decision: "skip", outcome: "ok", exit_code: EXIT.ok,
        message: `${config.plugin.display_name}: another self-update run is still going, so this one checked nothing.`, notice_id: null, receipt: null,
      });
    }
    return { mode: effective.mode, switch_at: effective.switch_at ?? null, entries, notices, exit_code: EXIT.ok, locked: true };
  }

  try {
    const state = readState({ env });
    const configured = forcedMode ?? machine?.self_update?.mode ?? "auto";
    if (configured === "auto" && !state.first_run_at) {
      state.first_run_at = nowIso(now);
      state.switch_at = new Date(toMs(now()) + REPORT_ONLY_DAYS * DAY_MS).toISOString();
      writeState(env, state);
    }
    const effective = forcedMode ? { mode: forcedMode, switch_at: state.switch_at, switched_today: false } : effectiveMode({ state, machine, now });
    if (effective.switched_today) {
      const message = `Self-update switched from report-only to live today (${dayText(nowIso(now))}). From now on, a newer version that passed its checks on GitHub is installed each morning.`;
      const notice = appendNotice({ env, plugin: null, message, kind: "switch", now });
      state.switch_notice_at = nowIso(now);
      state.switch_notice_id = notice.id;
      writeState(env, state);
      notices.push(message);
    }

    let hostSeen = false;
    for (const config of configs) {
      const display = config.plugin.display_name;
      const base = baseEntry(config, effective);
      const skipEntry = (relation, message, installed = { commit: null, version: null, source: "unknown" }) => record({
        ...base, installed, target: null, relation, decision: "skip", outcome: "ok", exit_code: EXIT.ok, message, notice_id: null, receipt: null,
      });
      if (effective.mode === "off") { hostSeen = true; skipEntry("unknown", `${display}: self-update is off on this machine, so nothing was checked.`); continue; }
      if (!config.self_update?.enabled) { hostSeen = true; skipEntry("unknown", `${display}: self-update is switched off for this plugin.`); continue; }
      if (config.ci.status === "planned") { hostSeen = true; skipEntry("unknown", `${display}: there is no install-grade CI yet, so self-update does nothing.`); continue; }
      const last = state.last_checked[config.plugin.id];
      if (trigger === "doctor" && !force && last && toMs(now()) - Date.parse(last) < config.self_update.check_every_hours * 60 * 60 * 1000) {
        hostSeen = true;
        continue;
      }
      state.last_checked[config.plugin.id] = nowIso(now);

      // GitHub, git and the install itself run with the caller's environment, which holds its gh and ssh sign-ins.
      const github = probes.github ?? createGitHub({ account: accountFor(config, machine), env: callerEnv });
      const installProbes = { ...probes, github };
      delete installProbes.installApi;

      // 1. An install left half-done is undone before anything is decided.
      await installApi.recoverInterrupted({ config, machine, home, env: callerEnv, probes: installProbes, log });

      // 2. What is installed.
      const current = await installApi.installedState({ config, machine, home, env: callerEnv, probes: installProbes });
      if (current.hosts_in_use.length > 0) hostSeen = true;
      const present = current.hosts.filter((entry) => entry.registered > 0 && entry.root);
      if (present.length === 0) {
        skipEntry("not-installed", messageFor({ config, decision: "skip", relation: "not-installed" }), { commit: null, version: null, source: "not-installed", hosts: [] });
        continue;
      }
      const digests = new Set(present.map((entry) => entry.digest));
      const lead = present[0];
      const installed = { commit: lead.commit, version: lead.version, source: lead.commit_source, hosts: present.map((entry) => entry.host) };

      // 3. The newest passed commit and the relation.
      let cmp;
      if (digests.size > 1) {
        cmp = {
          relation: "unknown", cause: "hosts-differ", reason: "Claude Code and Codex hold different copies", installed, target: null, checked: [],
          hosts: present.map(({ host, version, commit }) => ({ host, version, commit })),
        };
      } else {
        // probes.git undefined lets compareInstalled use the cache clone when github.compare is "git".
        cmp = await compareInstalled({ config, machine, installed: { ...installed, digest: lead.digest }, env: callerEnv, home, probes: { github, git: probes.git, now } });
      }
      const installedEntry = {
        commit: cmp.installed?.commit ?? installed.commit, version: installed.version,
        source: cmp.installed?.source ?? installed.source, hosts: installed.hosts,
      };
      const target = cmp.target ? {
        commit: cmp.target.sha, run_id: cmp.target.run_id, version: cmp.target.version ?? null,
        skipped_newer: (cmp.checked ?? []).filter((item) => item.sha !== cmp.target.sha).map((item) => ({ sha: item.sha, code: item.code })),
      } : null;
      const relation = cmp.relation;
      const { decision, tell_owner } = decide({ relation, mode: effective.mode, installed: installedEntry, cause: cmp.cause ?? null });

      // 4. Act.
      let outcome = "ok";
      let exit_code = EXIT.ok;
      let installResult = null;
      let receipt = null;
      if (decision === "install") {
        installResult = await installApi.install({ config, machine, ref: target.commit, home, env: callerEnv, by: "self-update", probes: installProbes, log });
        receipt = installResult.receipt_file ?? null;
        if (installResult.outcome === "installed") { outcome = "installed"; exit_code = EXIT.ok; }
        else if (installResult.outcome === "installed-with-problems") { outcome = "installed"; exit_code = EXIT.failed; }
        else if (installResult.outcome === "pending-review") { outcome = "pending-review"; exit_code = EXIT.pendingReview; }
        else if (installResult.outcome === "installed-unproved") { outcome = "failed"; exit_code = EXIT.failed; }
        else if (installResult.outcome === "rolled-back") { outcome = "rolled-back"; exit_code = EXIT.failed; }
        else { outcome = "refused"; exit_code = EXIT.failed; }
      } else if (decision === "change-nothing" || (decision === "skip" && tell_owner)) exit_code = EXIT.failed;
      const message = messageFor({ config, decision, relation, installed: installedEntry, target, effective, cmp, installResult, account: accountFor(config, machine) });
      let noticeId = null;
      if (tell_owner || exit_code === EXIT.failed || (decision === "install" && config.hooks?.codex)) {
        const notice = appendNotice({ env, plugin: config.plugin.id, message, now });
        noticeId = notice.id;
        if (!notice.repeated) notices.push(message);
      }
      record({
        ...base, installed: installedEntry, target, relation, decision, outcome, exit_code, message,
        notice_id: noticeId, receipt,
      });
    }
    writeState(env, state);
    return { mode: effective.mode, switch_at: effective.switch_at ?? null, entries, notices, exit_code: runExit(entries, !hostSeen && configs.length > 0) };
  } finally {
    release();
  }
}

// ---------------------------------------------------------------------------
// The daily job (never loaded by the kit)

const xml = (value) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");

/** The launchd plist for the daily run, from templates/launchd.plist. Paths must be absolute. */
export function renderLaunchdPlist({
  label = LAUNCHD_LABEL, node, launcher, logDir, hour = 7, minute = 30, pathValue, dataHome, home = os.homedir(),
  template = path.join(KIT_DIR, "templates", "launchd.plist"),
} = {}) {
  for (const [name, value] of Object.entries({ node, launcher, logDir, dataHome: dataHome ?? "/" })) {
    if (typeof value !== "string" || !path.isAbsolute(value)) throw new KitError("bad-path", `${name} must be an absolute path, not ${JSON.stringify(value)}.`, { exit: EXIT.usage });
  }
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new KitError("bad-hour", `The hour must be 0 to 23, not ${hour}.`, { exit: EXIT.usage });
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) throw new KitError("bad-minute", `The minute must be 0 to 59, not ${minute}.`, { exit: EXIT.usage });
  const values = {
    LABEL: label, NODE: node, LAUNCHER: launcher, LOG_DIR: logDir, HOUR: String(hour), MINUTE: String(minute),
    PATH: pathValue ?? [path.join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].join(":"),
    DATA_HOME: dataHome ?? path.join(home, ".local", "share"),
  };
  const text = fs.readFileSync(template, "utf8").replace(/\{\{([A-Z_]+)\}\}/g, (match, key) => {
    if (!(key in values)) throw new KitError("template", `Unknown placeholder ${match} in ${template}.`);
    return xml(values[key]);
  });
  return text;
}

/** Copies templates/kit-launch.mjs to <data>/harness-kit/bin/kit-launch.mjs and returns that path. */
export function writeLauncher({ env = process.env, kitDir = KIT_DIR } = {}) {
  const target = path.join(kitDataDir(env), "bin", "kit-launch.mjs");
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const temporary = `${target}.${process.pid}.tmp`;
  fs.copyFileSync(path.join(kitDir, "templates", "kit-launch.mjs"), temporary);
  fs.chmodSync(temporary, 0o700);
  fs.renameSync(temporary, target);
  return target;
}

/**
 * `kit self-update schedule [--print | --write <path>] [--hour H] [--minute M]`.
 * Writes the launcher, then prints the plist, or writes it and prints the one
 * `launchctl bootstrap` line for the owner. Never runs launchctl.
 */
export async function scheduleCommand({
  write = null, print = !write, env = process.env, probes = {}, machine = {}, hour, minute, kitDir = KIT_DIR,
  stdout = process.stdout, stderr = process.stderr,
} = {}) {
  try {
    const launcher = writeLauncher({ env, kitDir });
    const home = env.HOME || os.homedir();
    const plist = renderLaunchdPlist({
      node: probes.execPath ?? process.execPath,
      launcher,
      logDir: path.join(kitDataDir(env), "self-update"),
      hour: hour ?? machine?.self_update?.schedule?.hour ?? 7,
      minute: minute ?? machine?.self_update?.schedule?.minute ?? 30,
      dataHome: path.dirname(kitDataDir(env)),
      home,
      ...(probes.template ? { template: probes.template } : {}),
    });
    if (write) {
      const target = path.resolve(write);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, plist, { mode: 0o644 });
      const uid = probes.uid ?? (typeof process.getuid === "function" ? process.getuid() : 501);
      const quoted = /\s/.test(target) ? `'${target}'` : target;
      stdout.write(`Wrote ${target}. The kit does not load it. To start the daily job, the owner runs:\nlaunchctl bootstrap gui/${uid} ${quoted}\n`);
    } else if (print) stdout.write(plist);
    return EXIT.ok;
  } catch (error) {
    if (error instanceof KitError) {
      stderr.write(`${error.message}\n`);
      return error.exit;
    }
    throw error;
  }
}
