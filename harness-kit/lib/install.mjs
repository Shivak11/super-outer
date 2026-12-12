/**
 * Install the exact commit CI tested, with a receipt and rollback
 * (DESIGN.md §3.7, §5.1–§5.3).
 *
 * Builder B2. Other builders' modules are reached only by the signatures in
 * DESIGN.md and only through `probes`, loaded lazily when not injected:
 *   probes.hosts    hosts.mjs (discoverHosts, hostEnv, runHostCli, readClaudePlugins,
 *                   readClaudeMarketplaces, readClaudeSettings, claudeEnabled,
 *                   claudeLoadedRoots, readCodexConfig, codexPluginRoot)
 *   probes.hostCli  hosts.runHostCli
 *   probes.doctor   doctor.runDoctor
 *   probes.ledger   ledger.mjs (ciLine, appendLine)
 *   probes.github / probes.git   git-compare.createGitHub / createGit
 *
 * Order of work (each step changes nothing until the record says STARTED):
 *   resolve + CI verdict -> fetch into scratch -> payload digest vs the proved
 *   commit's tree -> run and ref read again -> lock -> undo any interrupted
 *   install -> stage -> snapshot a non-kit previous copy -> record STARTED with
 *   byte backups -> apply per host -> verify -> provisional receipt -> doctor
 *   -> receipt, record COMPLETED, registry, ledger line, prune.
 * Any failure after STARTED undoes the transaction.
 *
 * Node >= 20, ESM, no dependencies.
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { assertValid } from "./schema.mjs";
import {
  DIGEST_KIND, accountFor, ciVerdict, createGit, createGitHub, gitCacheDir, listPayloadFiles, payloadDigestOfCommit, payloadDigestOfDir,
  readGhToken, resolveRef, transportsFor,
} from "./git-compare.mjs";
import { appendNotice, updateRegistry } from "./self-update.mjs";
import {
  EXIT, KitError, acquireLock, configHome, envForHome, expandHome, firstLine, newId, nowIso, pluginDataDir, readJson, redact, resolveHome,
  sha256Hex, writeJsonAtomic,
} from "./util.mjs";

export const RECEIPT_SCHEMA = "harness-kit/install-receipt@1";
export const RECORD_SCHEMA = "harness-kit/install-record@1";
export const RECORD_STATUS = Object.freeze({ started: "STARTED", completed: "COMPLETED", rolledBack: "ROLLED_BACK", incomplete: "ROLLBACK_INCOMPLETE" });

const HOST_NAMES = Object.freeze({ claude: "Claude Code", codex: "Codex" });
const CLAUDE_FILES = Object.freeze(["settings.json", "plugins/installed_plugins.json", "plugins/known_marketplaces.json"]);
const LOCK_LEASE_MS = 30 * 60 * 1000;
const HOST_TIMEOUT_MS = 120_000;

/** The Codex review line (DESIGN.md §15, draft wording for the owner's review). */
export function codexReviewLine(display) {
  return `Codex skips its changed hooks until you review them: open Codex, type /hooks, trust the ${display} entries, then start a new session. That step stays yours.`;
}

// ---------------------------------------------------------------------------
// Adapters

const adapters = new Map();

/** Registers an install adapter (Super-outer registers "super-outer-bundle" at integration). */
export function registerAdapter(id, adapter) {
  if (typeof id !== "string" || !adapter || typeof adapter.resolve !== "function" || typeof adapter.fetch !== "function"
    || typeof adapter.apply !== "function" || typeof adapter.undo !== "function") {
    throw new KitError("bad-adapter", `An install adapter needs an id and resolve, fetch, apply and undo functions.`, { exit: EXIT.usage });
  }
  adapters.set(id, { ...adapter, id });
}

/** The adapter named by config.install.adapter. KitError adapter-missing when none is registered. */
export function adapterFor(config) {
  const id = config?.install?.adapter;
  const adapter = adapters.get(id);
  if (!adapter) throw new KitError("adapter-missing", `No install adapter named ${JSON.stringify(id)} is registered.`);
  return adapter;
}

// ---------------------------------------------------------------------------
// Paths and receipts

const exists = (target) => { try { fs.lstatSync(target); return true; } catch { return false; } };
const isInside = (child, parent) => {
  const relative = path.relative(parent, child);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
};
const toMs = (value) => (value instanceof Date ? value.getTime() : Number(value));
const safeName = (value) => String(value ?? "unknown").replace(/[^0-9A-Za-z.+_-]/g, "_");
// realpathSync.native gives the on-disk spelling, so "/users/x" and "/Users/x" on a case-insensitive disk are one home.
const realOr = (target) => { try { return fs.realpathSync.native(target); } catch { return path.resolve(target); } };
const canonicalHome = (home, env) => realOr(path.resolve(expandHome(home, env)));
const envHomeOf = (env) => canonicalHome(env.HOME || os.homedir(), env);
const sameHome = (a, b, env = process.env) => typeof a === "string" && typeof b === "string" && canonicalHome(a, env) === canonicalHome(b, env);
const dataDirVariable = (pluginId) => `${pluginId.toUpperCase().replaceAll("-", "_")}_DATA_DIR`;

/**
 * The plugin data folder that holds the install state (receipt, transaction records, install lock) of `home`.
 * For the environment's own home it is <pluginDataDir>. Any other home (a --home trial, a CI proof) keeps its
 * own: that home's data folder, or, when the data folder is set explicitly and so would be shared,
 * <pluginDataDir>/homes/<name>-<hash>. An install into one home therefore never reads, undoes or replaces
 * another home's install state.
 */
export function installDataDir({ config, env = process.env, home } = {}) {
  const base = pluginDataDir(config.plugin.id, env);
  if (typeof home !== "string" || home === "") return base;
  const target = canonicalHome(home, env);
  if (target === envHomeOf(env)) return base;
  const own = pluginDataDir(config.plugin.id, { ...env, HOME: target });
  if (path.resolve(own) !== path.resolve(base)) return own;
  return path.join(base, "homes", `${safeName(path.basename(target))}-${sha256Hex(target).slice(0, 12)}`);
}

/** True when `home` is not the environment's own home, so its install state lives apart (installDataDir). */
export function isOtherHome({ env = process.env, home }) {
  return typeof home === "string" && home !== "" && canonicalHome(home, env) !== envHomeOf(env);
}

/** `env` with this plugin's data folder pointed at `home`'s install state, for modules (doctor) that read the receipt from env alone. */
function stateEnvFor({ config, env, home }) {
  const dir = installDataDir({ config, env, home });
  return dir === pluginDataDir(config.plugin.id, env) ? env : { ...env, [dataDirVariable(config.plugin.id)]: dir };
}

const installDir = (config, env, home) => path.join(installDataDir({ config, env, home }), "install");
const recordsDir = (config, env, home) => path.join(installDir(config, env, home), "records");

/** <installDataDir(home)>/install/receipt.json; without `home`, the environment's own home. */
export function receiptPath({ config, env = process.env, home } = {}) {
  return path.join(installDir(config, env, home), "receipt.json");
}

/** The latest kit install receipt for `home` (default: the environment's own home), or null. */
export function readReceipt({ config, env = process.env, home } = {}) {
  return readJson(receiptPath({ config, env, home }), null);
}

/** <stage_root>, with "~" meaning the install home. */
export function stageRootFor({ config, home, env = process.env }) {
  return path.resolve(expandHome(config.install.marketplace.stage_root, { ...env, HOME: home }));
}

/** Copies `from` over `to` through a temporary file and a rename, so a crash never leaves `to` half written (kit rule 6). */
function copyFileAtomic(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const temporary = `${to}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  try {
    fs.copyFileSync(from, temporary);
    fs.renameSync(temporary, to);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

function isRealHome(home, env, realHomes) {
  let candidates = realHomes;
  if (!candidates) {
    candidates = [os.homedir()];
    try { candidates.push(os.userInfo().homedir); } catch {}
  }
  const given = canonicalHome(home, env);
  return candidates.filter(Boolean).map(realOr).includes(given);
}

// ---------------------------------------------------------------------------
// Probes

async function importOrFail(specifier, what) {
  try { return await import(specifier); } catch (error) {
    throw new KitError("module-missing", `The kit's ${what} module could not be loaded: ${firstLine(error.message)}`);
  }
}

/** Probes for an install into `home`. Its cache clone is that home's own (C-1); git and gh still run with the caller's `env`, for its sign-ins. */
async function loadProbes({ config, machine, env, home, probes, needs = {} }) {
  const hosts = probes.hosts ?? await importOrFail("./hosts.mjs", "hosts");
  const account = () => accountFor(config, machine);
  return {
    hosts,
    hostCli: probes.hostCli ?? hosts.runHostCli,
    github: probes.github ?? (needs.github === false ? null : createGitHub({ account: account(), env })),
    git: probes.git ?? (needs.git === false ? null : createGit({
      cacheDir: gitCacheDir({ config, env, home }),
      transports: transportsFor(config, machine),
      env,
      token: () => readGhToken({ account: account(), env }),
    })),
    doctor: probes.doctor ?? null,
    ledger: probes.ledger ?? null,
    findExecutable: probes.findExecutable,
    now: probes.now ?? (() => new Date()),
    tmpDir: probes.tmpDir ?? os.tmpdir(),
    lockWaitMs: probes.lockWaitMs ?? 10_000,
    run: probes.run ?? spawnSync,
  };
}

// ---------------------------------------------------------------------------
// Hosts in use and what each holds

function hostContexts({ config, machine, home, env, P, only }) {
  const configured = Object.keys(config.install.hosts);
  const discovered = P.hosts.discoverHosts({ home, env, findExecutable: P.findExecutable, ...(only ? { only } : {}) }) ?? {};
  let inUse = Array.isArray(machine?.hosts)
    ? machine.hosts.filter((host) => configured.includes(host))
    : configured.filter((host) => discovered[host]?.present);
  if (only) inUse = inUse.filter((host) => only.includes(host));
  return inUse.map((host) => ({
    host,
    name: HOST_NAMES[host],
    profile: discovered[host]?.profile ?? path.join(home, host === "claude" ? ".claude" : ".codex"),
    executable: discovered[host]?.executable ?? null,
    plugin_id: config.install.hosts[host].plugin_id,
    hostConfig: config.install.hosts[host],
  }));
}

const manifestVersion = (root, manifest) => {
  if (!root || !manifest) return null;
  const version = readJson(path.join(root, manifest), null)?.version;
  return typeof version === "string" ? version : null;
};

const claudeSource = (entry) => {
  if (!entry) return null;
  const source = entry.source ?? {};
  if (source.source === "directory") return { kind: "directory", location: source.path };
  if (source.source === "github") return { kind: "github", location: source.repo };
  return { kind: "git", location: String(source.url ?? source.repo ?? entry.installLocation ?? "") };
};

const codexSource = (entry) => {
  if (!entry) return null;
  return { kind: entry.source_type === "local" ? "local" : "git", location: String(entry.source ?? "") };
};

/** What one host holds for this plugin: registrations, loaded root, version, marketplace source, enabled. */
function readHostState({ ctx, P, home }) {
  const market = ctx.plugin_id.split("@")[1];
  if (ctx.host === "claude") {
    const records = (P.hosts.readClaudePlugins({ profile: ctx.profile })?.records ?? []).filter((record) => record.id === ctx.plugin_id);
    const marketplaces = P.hosts.readClaudeMarketplaces({ profile: ctx.profile }) ?? {};
    const roots = records.length ? P.hosts.claudeLoadedRoots({ profile: ctx.profile, id: ctx.plugin_id, records, marketplaces }) ?? [] : [];
    const root = roots.find((entry) => entry.role === "loaded")?.path ?? null;
    let enabled = null;
    try {
      const settings = P.hosts.readClaudeSettings({ profile: ctx.profile, home });
      enabled = P.hosts.claudeEnabled({ id: ctx.plugin_id, chain: settings?.entries ?? [] })?.enabled ?? null;
    } catch { enabled = null; }
    const hostCommit = records[0]?.gitCommitSha ?? null;
    return {
      registered: records.length, root, enabled,
      version: manifestVersion(root, ctx.hostConfig.manifest) ?? records[0]?.version ?? null,
      host_commit: /^[a-f0-9]{40}$/.test(String(hostCommit ?? "")) ? hostCommit : null,
      source: claudeSource(marketplaces[market]),
    };
  }
  const config = P.hosts.readCodexConfig({ codexHome: ctx.profile }) ?? {};
  const entries = (config.plugins ?? []).filter((entry) => entry.id === ctx.plugin_id);
  const root = entries.length ? P.hosts.codexPluginRoot({ codexHome: ctx.profile, id: ctx.plugin_id }) : null;
  return {
    registered: entries.length, root, enabled: entries.length ? entries[0].enabled !== false : null,
    version: manifestVersion(root, ctx.hostConfig.manifest), host_commit: null,
    source: codexSource((config.marketplaces ?? []).find((entry) => entry.name === market)),
  };
}

const rootDigest = (root, config) => {
  if (!root || !exists(root)) return null;
  const { include, exclude } = config.install.payload;
  return payloadDigestOfDir({ dir: root, include, exclude }).digest;
};

/**
 * What is installed now, per host in use: { hosts: [{ host, plugin_id, version, root, commit, commit_source, digest,
 * registered, enabled }], receipt, hosts_in_use }. The commit comes from the kit receipt (when its digest matches the
 * loaded root), the adapter's own record, or the host record (gitCommitSha); otherwise null ("unknown").
 */
export async function installedState({ config, machine = {}, home, env = process.env, probes = {} }) {
  const homeDir = resolveHome(home, env);
  const P = await loadProbes({ config, machine, env, probes, needs: { github: false, git: false } });
  const ctxs = hostContexts({ config, machine, home: homeDir, env, P, only: probes.only });
  const receipt = readReceipt({ config, env, home: homeDir });
  let adapterCommit = null;
  try { adapterCommit = adapterFor(config).currentCommit?.({ config, home: homeDir, env }) ?? null; } catch { adapterCommit = null; }
  const hosts = ctxs.map((ctx) => {
    const state = readHostState({ ctx, P, home: homeDir });
    const digest = rootDigest(state.root, config);
    let commit = null;
    let source = "unknown";
    if (receipt && digest && receipt.payload?.digest_kind === DIGEST_KIND && receipt.payload.digest === digest) { commit = receipt.commit; source = "receipt"; }
    else if (receipt && receipt.payload?.digest_kind !== DIGEST_KIND && state.registered) { commit = receipt.commit; source = "receipt"; }
    else if (adapterCommit?.commit && state.registered) { commit = adapterCommit.commit; source = "receipt"; }
    else if (state.host_commit) { commit = state.host_commit; source = "host-record"; }
    return {
      host: ctx.host, plugin_id: ctx.plugin_id, version: state.version, root: state.root, commit, commit_source: source,
      digest, registered: state.registered, enabled: state.enabled,
    };
  });
  return { hosts, receipt, hosts_in_use: ctxs.map((ctx) => ctx.host) };
}

// ---------------------------------------------------------------------------
// Payload, stage and snapshots

/** Copies the payload files of `from` into `to` (created), symlinks as symlinks, file modes kept. */
export function copyPayload({ from, to, include, exclude }) {
  fs.mkdirSync(to, { recursive: true, mode: 0o755 });
  for (const file of listPayloadFiles({ dir: from, include, exclude })) {
    const target = path.join(to, file.path);
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 });
    if (file.kind === "symlink") fs.symlinkSync(fs.readlinkSync(file.abs), target);
    else {
      fs.copyFileSync(file.abs, target);
      fs.chmodSync(target, fs.statSync(file.abs).mode & 0o777);
    }
  }
  return to;
}

/** The plugin version from the first readable version file in a plugin folder. */
export function payloadVersion({ dir, config }) {
  for (const file of config.plugin.version_files) {
    const version = readJson(path.join(dir, file), null)?.version;
    if (typeof version === "string" && /^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$/.test(version)) return version;
  }
  throw new KitError("version-unreadable", `None of ${config.plugin.version_files.join(", ")} gives a version in the fetched payload.`);
}

/**
 * Writes the two marketplace manifests of a local marketplace folder: Claude Code's
 * .claude-plugin/marketplace.json and Codex's .agents/plugins/marketplace.json (DESIGN.md §5.3 step 1).
 */
export function writeMarketplaceManifests({ dir, config, machine = {}, version }) {
  const name = config.plugin.id;
  const market = config.install.marketplace.name;
  const category = config.install.marketplace.category ?? "Productivity";
  const write = (relative, value) => {
    const file = path.join(dir, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o755 });
    fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o644 });
  };
  write(".claude-plugin/marketplace.json", {
    name: market, owner: { name: machine?.owner_display_name ?? "owner" },
    plugins: [{ name, version, source: `./plugins/${name}`, category }],
  });
  write(".agents/plugins/marketplace.json", {
    name: market, interface: { displayName: config.plugin.display_name },
    plugins: [{ name, source: { source: "local", path: `./plugins/${name}` }, policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" }, category }],
  });
}

/** Builds (or reuses) a local marketplace folder holding exactly the payload of `from`, checked against `digest`. */
function stageFolder({ dir, from, config, machine, version, digest }) {
  const plugin = path.join(dir, "plugins", config.plugin.id);
  if (exists(dir)) {
    if (rootDigest(plugin, config) === digest) return { dir, reused: true };
    // Stage folders never change; one that no longer matches is set aside, not edited.
    fs.renameSync(dir, `${dir}.mismatch-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`);
  }
  const temporary = `${dir}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  try {
    const { include, exclude } = config.install.payload;
    copyPayload({ from, to: path.join(temporary, "plugins", config.plugin.id), include, exclude });
    writeMarketplaceManifests({ dir: temporary, config, machine, version });
    const staged = rootDigest(path.join(temporary, "plugins", config.plugin.id), config);
    if (staged !== digest) throw new KitError("stage-mismatch", `The staged copy hashes to ${staged}, not ${digest}.`);
    fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
    fs.renameSync(temporary, dir);
  } catch (error) {
    fs.rmSync(temporary, { recursive: true, force: true });
    throw error;
  }
  return { dir, reused: false };
}

// ---------------------------------------------------------------------------
// Transaction records

const recordFileOf = (config, env, home, id) => path.join(recordsDir(config, env, home), id, "record.json");

function persistRecord(record, now) {
  record.updated_at = nowIso(now);
  writeJsonAtomic(record.file, record);
}

function backupHostFiles({ ctx, recordDir }) {
  const files = ctx.host === "claude"
    ? CLAUDE_FILES.map((relative) => ({ relative, kind: "host" }))
    : [{ relative: "config.toml", kind: "host" }, ...(ctx.hostConfig.extra_files ?? []).map((entry) => ({ relative: entry.to, kind: "extra" }))];
  return files.map(({ relative, kind }) => {
    const file = path.join(ctx.profile, relative);
    const backup = path.join(recordDir, "backup", ctx.host, relative);
    let existed = false;
    let sha256 = null;
    if (exists(file)) {
      fs.mkdirSync(path.dirname(backup), { recursive: true, mode: 0o700 });
      fs.copyFileSync(file, backup);
      existed = true;
      sha256 = sha256Hex(fs.readFileSync(file));
    }
    return { file, backup, existed, sha256, kind };
  });
}

function restoreBackups(backups) {
  for (const entry of backups) {
    if (entry.existed) copyFileAtomic(entry.backup, entry.file);
    else fs.rmSync(entry.file, { force: true });
  }
}

// ---------------------------------------------------------------------------
// Host commands

function makeCli({ ctx, P, home, env, log }) {
  const childEnv = typeof P.hosts.hostEnv === "function"
    ? P.hosts.hostEnv({ host: ctx.host, home, profile: ctx.profile, env })
    : { ...env, HOME: home, [ctx.host === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME"]: ctx.profile, SUPER_OUTER_JEV: "off" };
  return async (args, { okToFail = false } = {}) => {
    log(`${ctx.name}: ${ctx.host} ${args.join(" ")}`);
    const result = await P.hostCli({ host: ctx.host, executable: ctx.executable, args, env: childEnv, cwd: home, timeoutMs: HOST_TIMEOUT_MS });
    const failed = !result || result.error || result.status !== 0;
    if (failed && !okToFail) {
      const why = result?.error ? firstLine(result.error.message) : `exit ${result?.status}`;
      throw new KitError("host-cli-failed", `${ctx.name}: "${ctx.host} ${args.join(" ")}" failed (${why}): ${redact(firstLine(result?.stderr))}`);
    }
    return result;
  };
}

/** Registered once, enabled, and the loaded root hashes to `digest`. Throws KitError otherwise. */
function verifyHost({ ctx, P, home, config, digest }) {
  const state = readHostState({ ctx, P, home });
  if (state.registered === 0) throw new KitError("not-installed", `${ctx.name} does not list ${ctx.plugin_id} after the install.`);
  if (state.registered > 1) throw new KitError("duplicate-registration", `${ctx.name} lists ${ctx.plugin_id} ${state.registered} times.`);
  if (state.enabled === false) throw new KitError("plugin-disabled", `${ctx.name} has ${ctx.plugin_id} switched off after the install.`);
  if (!state.root || !exists(state.root)) throw new KitError("install-folder-missing", `${ctx.name} loads ${ctx.plugin_id} from a folder that does not exist.`);
  const got = rootDigest(state.root, config);
  if (got !== digest) throw new KitError("payload-digest-mismatch", `${ctx.name} loads a copy of ${ctx.plugin_id} that differs from the proved commit (${got} != ${digest}).`);
  return state;
}

/** The folder undo re-adds: the kit's snapshot of the previous copy, else a local folder source. Never a GitHub head. */
function undoSource(hostRecord) {
  const before = hostRecord.source_before;
  if (before?.snapshot && exists(before.snapshot)) return before.snapshot;
  if (before && (before.kind === "directory" || before.kind === "local") && exists(before.location)) return before.location;
  const market = hostRecord.marketplace_before;
  if (!before && market && (market.kind === "directory" || market.kind === "local") && exists(market.location)) return market.location;
  return null;
}

// ---------------------------------------------------------------------------
// The built-in adapter: host-marketplace (shva, super-writer, super-design)

const hostMarketplace = {
  id: "host-marketplace",

  async resolve({ config, ref, github }) {
    if (config.ci.status === "planned") throw new KitError("ci-planned", `${config.plugin.display_name} has no install-grade CI yet (ci.status is planned), so nothing is installed from GitHub.`);
    const commit = await resolveRef({ github, repo: config.github.repo, ref });
    const verdict = await ciVerdict({ github, repo: config.github.repo, sha: commit, ci: config.ci });
    if (!verdict.passed) throw new KitError(verdict.code, verdict.reason, { details: { verdict } });
    return { commit, verdict };
  },

  async fetch({ config, commit, github, git, scratch }) {
    const { root, include, exclude } = config.install.payload;
    await git.fetch(commit);
    const parsed = String(await git.revParse(`${commit}^{commit}`)).trim();
    if (parsed !== commit) throw new KitError("payload-mismatch", `The cache clone names ${parsed.slice(0, 12)} for ${commit.slice(0, 12)}.`);
    const tree = path.join(scratch, "tree");
    await git.archive(commit, root, tree);
    const payloadDir = copyPayload({ from: tree, to: path.join(scratch, "payload"), include, exclude });
    const got = payloadDigestOfDir({ dir: payloadDir, include, exclude });
    let expected;
    try { expected = await payloadDigestOfCommit({ github, repo: config.github.repo, sha: commit, root, include, exclude }); } catch (error) {
      if (error?.code !== "tree-truncated") throw error;
      expected = await payloadDigestOfCommit({ git, repo: config.github.repo, sha: commit, root, include, exclude });
    }
    if (got.digest !== expected.digest) {
      throw new KitError("payload-mismatch", `The fetched files of ${config.plugin.id} do not match commit ${commit.slice(0, 12)} (${got.digest.slice(0, 12)} != ${expected.digest.slice(0, 12)}); nothing was installed.`);
    }
    return { payloadDir, digest: got.digest, digest_kind: DIGEST_KIND, files: got.files, version: payloadVersion({ dir: payloadDir, config }) };
  },

  async apply({ config, home, env, ctxs, record, P, log, persist }) {
    const market = config.install.marketplace.name;
    for (const hostRecord of record.hosts) {
      const ctx = ctxs.find((candidate) => candidate.host === hostRecord.host);
      hostRecord.applied = "started";
      persist();
      const cli = makeCli({ ctx, P, home, env, log });
      const id = ctx.plugin_id;
      if (ctx.host === "claude") {
        await cli(["plugin", "uninstall", id, "--scope", "user", "--keep-data", "--yes"], { okToFail: true });
        await cli(["plugin", "marketplace", "remove", market, "--scope", "user"], { okToFail: true });
        await cli(["plugin", "marketplace", "add", record.stage_dir, "--scope", "user"]);
        await cli(["plugin", "install", id, "--scope", "user"]);
      } else {
        await cli(["plugin", "remove", id, "--json"], { okToFail: true });
        await cli(["plugin", "marketplace", "remove", market, "--json"], { okToFail: true });
        await cli(["plugin", "marketplace", "add", record.stage_dir, "--json"]);
        await cli(["plugin", "add", id, "--json"]);
        hostRecord.extra_files = [];
        for (const entry of ctx.hostConfig.extra_files ?? []) {
          const from = path.join(record.stage_dir, "plugins", config.plugin.id, entry.from);
          const to = path.join(ctx.profile, entry.to);
          copyFileAtomic(from, to);
          hostRecord.extra_files.push({ path: to, sha256: sha256Hex(fs.readFileSync(to)) });
        }
      }
      hostRecord.applied = "done";
      persist();
      const state = verifyHost({ ctx, P, home, config, digest: record.digest });
      hostRecord.loaded_root = state.root;
      persist();
    }
    return { hosts: record.hosts };
  },

  async undo({ config, home, env, ctxs, record, P, log }) {
    const problems = [];
    let restored = true;
    const market = config.install.marketplace.name;
    const applied = [...record.hosts].reverse().filter((hostRecord) => hostRecord.applied);
    // Every previous copy is found before anything is removed: a host that held a copy before is never
    // emptied when that copy can no longer be put back (a pruned stage folder, a deleted snapshot).
    const sources = new Map(applied.map((hostRecord) => [hostRecord.host, undoSource(hostRecord)]));
    const gone = applied.filter((hostRecord) => hostRecord.source_before && !sources.get(hostRecord.host));
    if (gone.length) {
      return {
        restored: false, untouched: true, code: "previous-copy-gone",
        problems: gone.map((hostRecord) => `${HOST_NAMES[hostRecord.host]}: the copy that was there before (${hostRecord.version_before ?? "version unknown"}, ${hostRecord.source_before.snapshot ?? hostRecord.source_before.location}) is no longer on this machine, so nothing was changed.`),
      };
    }
    for (const hostRecord of applied) {
      const ctx = ctxs.find((candidate) => candidate.host === hostRecord.host)
        ?? { host: hostRecord.host, name: HOST_NAMES[hostRecord.host], profile: hostRecord.profile, executable: hostRecord.executable, plugin_id: hostRecord.plugin_id, hostConfig: config.install.hosts[hostRecord.host] };
      const cli = makeCli({ ctx, P, home, env, log });
      const id = ctx.plugin_id;
      const source = sources.get(hostRecord.host);
      try {
        if (ctx.host === "claude") {
          await cli(["plugin", "uninstall", id, "--scope", "user", "--keep-data", "--yes"], { okToFail: true });
          await cli(["plugin", "marketplace", "remove", market, "--scope", "user"], { okToFail: true });
          if (source) {
            await cli(["plugin", "marketplace", "add", source, "--scope", "user"]);
            if (hostRecord.source_before) await cli(["plugin", "install", id, "--scope", "user"]);
            if (hostRecord.source_before && hostRecord.enabled_before === false) await cli(["plugin", "disable", id, "--scope", "user"], { okToFail: true });
          }
        } else {
          await cli(["plugin", "remove", id, "--json"], { okToFail: true });
          await cli(["plugin", "marketplace", "remove", market, "--json"], { okToFail: true });
          if (source) {
            await cli(["plugin", "marketplace", "add", source, "--json"]);
            if (hostRecord.source_before) await cli(["plugin", "add", id, "--json"]);
          }
          restoreBackups(hostRecord.backups.filter((entry) => entry.kind === "extra"));
        }
      } catch (error) {
        problems.push(`${ctx.name}: ${error.message}`);
      }
      const check = () => {
        const state = readHostState({ ctx, P, home });
        if (!hostRecord.source_before) return state.registered === 0;
        return state.registered === 1 && (hostRecord.digest_before === null || rootDigest(state.root, config) === hostRecord.digest_before);
      };
      let ok = check();
      if (!ok && ctx.host === "claude") {
        // The CLI path did not bring the previous copy back; Claude Code's own files are restored byte for byte.
        restoreBackups(hostRecord.backups.filter((entry) => entry.kind === "host"));
        ok = check();
      }
      if (!ok) {
        restored = false;
        problems.push(`${ctx.name}: the previous copy of ${id} could not be confirmed after the undo.`);
      }
    }
    return { restored, problems };
  },

  currentCommit() { return null; },
};

registerAdapter("host-marketplace", hostMarketplace);

// ---------------------------------------------------------------------------
// Undo of a transaction record, and recovery of interrupted installs

function manualSteps(config, record) {
  const lines = [`${config.plugin.display_name}: an install could not be fully undone (transaction ${record.id}).`];
  for (const hostRecord of record.hosts) {
    if (!hostRecord.applied) continue;
    const source = hostRecord.source_before?.snapshot ?? hostRecord.source_before?.location;
    if (source) lines.push(`${HOST_NAMES[hostRecord.host]}: remove ${hostRecord.plugin_id}, then add the marketplace at ${source} and install ${hostRecord.plugin_id} again.`);
    else lines.push(`${HOST_NAMES[hostRecord.host]}: remove ${hostRecord.plugin_id}; it was not installed before.`);
  }
  lines.push(`Backups of the host files are in ${path.dirname(record.file)}/backup.`);
  return lines.join(" ");
}

/**
 * Undoes one transaction record in the home it was made in: the host commands run with the record's own
 * home and the profiles it names, never with contexts rebuilt from the caller's home.
 * -> { restored, untouched?, code?, problems, record, notice }
 * The previous receipt comes back only when the undo was confirmed. When the adapter changed nothing
 * (untouched: a previous copy is gone), a rollback leaves the record and the receipt as they were.
 */
async function undoRecord({ record, config, machine, env, P, log, reason, rollback: isRollback = false }) {
  const adapter = adapterFor(config);
  const home = record.home;
  let discovered = {};
  try { discovered = P.hosts.discoverHosts({ home, env, findExecutable: P.findExecutable }) ?? {}; } catch { discovered = {}; }
  const ctxs = record.hosts.map((hostRecord) => ({
    host: hostRecord.host,
    name: HOST_NAMES[hostRecord.host],
    profile: hostRecord.profile,
    // A host command the discovery no longer finds falls back to the one the install used.
    executable: discovered[hostRecord.host]?.executable ?? hostRecord.executable ?? null,
    plugin_id: hostRecord.plugin_id,
    hostConfig: config.install.hosts[hostRecord.host],
  }));
  log(`Undoing ${record.id} (${reason}).`);
  const result = await adapter.undo({ config, machine, home, env, ctxs, record, P, log, hostCli: P.hostCli });
  if (result.untouched && isRollback) return { ...result, record: record.file, notice: null };
  if (record.receipt_touched && result.restored) {
    const file = receiptPath({ config, env, home });
    if (record.previous_receipt && exists(record.previous_receipt)) copyFileAtomic(record.previous_receipt, file);
    else fs.rmSync(file, { force: true });
  }
  record.status = result.restored ? RECORD_STATUS.rolledBack : RECORD_STATUS.incomplete;
  record.undo = { reason, at: nowIso(P.now), problems: result.problems, ...(result.code ? { code: result.code } : {}) };
  persistRecord(record, P.now);
  let notice = null;
  // A throwaway home's failed undo is reported in the result only; owner notices are for the machine's own home.
  if (!result.restored && !isOtherHome({ env, home })) {
    try { notice = appendNotice({ env, plugin: config.plugin.id, message: manualSteps(config, record), now: P.now }); } catch {}
  }
  return { ...result, record: record.file, notice };
}

function startedRecords({ config, env, home }) {
  const dir = recordsDir(config, env, home);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.sort()
    .map((name) => {
      const record = readJson(path.join(dir, name, "record.json"), null);
      return record ? { ...record, file: path.join(dir, name, "record.json") } : null;
    })
    .filter((record) => record?.schema === RECORD_SCHEMA && record.status === RECORD_STATUS.started);
}

/**
 * Every transaction record of `home` (default: the environment's own home) left STARTED by a stopped install.
 * A record made for another home, or one that names no home, is never listed, so it is never undone here.
 */
export function interruptedRecords({ config, env = process.env, home } = {}) {
  const current = home ?? env.HOME ?? os.homedir();
  return startedRecords({ config, env, home }).filter((record) => sameHome(record.home, current, env));
}

async function recoverUnlocked({ config, machine, home, env, P, log }) {
  const done = [];
  for (const record of interruptedRecords({ config, env, home })) {
    done.push({ id: record.id, ...(await undoRecord({ record, config, machine, env, P, log, reason: "interrupted install" })) });
  }
  return done;
}

/**
 * Undoes every install of `home` left STARTED, under that home's install lock.
 * -> { recovered: [{ id, restored, problems }], skipped: [{ id, home }], locked }
 * `skipped` lists STARTED records in the same folder that belong to another home (or name none); they are left alone.
 */
export async function recoverInterrupted({ config, machine = {}, home, env = process.env, probes = {}, log = () => {} }) {
  const homeDir = resolveHome(home, env);
  const skipped = startedRecords({ config, env, home: homeDir })
    .filter((record) => !sameHome(record.home, homeDir, env))
    .map((record) => ({ id: record.id, home: record.home ?? null }));
  if (interruptedRecords({ config, env, home: homeDir }).length === 0) return { recovered: [], skipped, locked: false };
  const P = await loadProbes({ config, machine, env, probes, needs: { github: false, git: false } });
  const release = acquireLock(path.join(installDir(config, env, homeDir), "lock"), { waitMs: P.lockWaitMs, leaseMs: LOCK_LEASE_MS });
  if (!release) return { recovered: [], skipped, locked: true };
  try { return { recovered: await recoverUnlocked({ config, machine, home: homeDir, env, P, log }), skipped, locked: false }; } finally { release(); }
}

// ---------------------------------------------------------------------------
// Receipt

const DOCTOR_OUTCOMES = new Set(["ok", "failed", "pending-review", "no-host"]);

function buildReceipt({ config, ref, commit, verdict, fetched, record, report, status, checkMode, previousReceipt, by, now, nextSteps }) {
  const reportHost = (host) => (Array.isArray(report?.hosts) ? report.hosts.find((entry) => entry.host === host) : null);
  const first = record.hosts.find((entry) => entry.source_before);
  const previous = previousReceipt
    ? { commit: previousReceipt.commit ?? null, version: previousReceipt.version ?? null, provenance: "github-ci", marketplace_dir: previousReceipt.marketplace?.dir ?? null }
    : first
      ? { commit: first.host_commit_before ?? null, version: first.version_before ?? null, provenance: "legacy", marketplace_dir: first.source_before.snapshot ?? first.source_before.location ?? null }
      : null;
  const receipt = {
    schema: RECEIPT_SCHEMA,
    plugin: config.plugin.id,
    version: fetched.version,
    repo: config.github.repo,
    branch: config.github.branch ?? null,
    ref,
    commit,
    provenance: "github-ci",
    ci: {
      workflow_path: config.ci.workflow_path,
      run_id: verdict.run.id,
      run_attempt: verdict.run.attempt,
      run_url: verdict.run.url ?? null,
      event: verdict.run.event,
      required_jobs: config.ci.required_jobs.map((name) => ({ name, conclusion: "success" })),
      ci_minutes: verdict.ci_minutes ?? null,
      checked_at: nowIso(now),
    },
    payload: { digest: fetched.digest, digest_kind: fetched.digest_kind, files: fetched.files },
    adapter: config.install.adapter,
    marketplace: { name: config.install.marketplace.name, dir: record.stage_dir },
    hosts: record.hosts.map((hostRecord) => {
      const fromDoctor = reportHost(hostRecord.host);
      const pending = fromDoctor?.outcome === "pending-review" || (status === "pending-review" && hostRecord.host === "codex" && config.hooks.codex);
      const outcome = pending ? "pending-review" : fromDoctor?.outcome === "failed" ? "failed" : status === "installed-unproved" ? "skipped" : "ok";
      const entry = {
        host: hostRecord.host,
        plugin_id: hostRecord.plugin_id,
        profile: hostRecord.profile,
        source_before: hostRecord.source_before,
        loaded_root: hostRecord.loaded_root ?? null,
        outcome,
        level: fromDoctor?.level ?? null,
        next_step: pending ? codexReviewLine(config.plugin.display_name) : null,
      };
      if (hostRecord.extra_files?.length) entry.extra_files = hostRecord.extra_files;
      return entry;
    }),
    status,
    doctor: {
      mode: checkMode,
      outcome: DOCTOR_OUTCOMES.has(report?.outcome) ? report.outcome : "failed",
      exit_code: [0, 1, 3, 4].includes(report?.exit_code) ? report.exit_code : 1,
    },
    transaction: { id: record.id, record: record.file },
    previous,
    by,
    installed_at: nowIso(now),
    next_steps: nextSteps,
  };
  return assertValid("install-receipt", receipt);
}

// ---------------------------------------------------------------------------
// The check after install: which faults undo it (kit 1.0.4, SD-ROLLBACK)

/**
 * Doctor fault codes that mean the install itself did not land as built: only
 * these undo an install. Any other fault (a workflow blocked by a tool or an
 * outside skill this machine lacks, a hook switched off by policy, an old
 * standalone copy) belongs to the machine: putting the previous copy back
 * would not fix it, so the install is kept and the owner is told.
 */
export const ROLLBACK_CODES = Object.freeze([
  "not-installed", "install-folder-missing", "manifest-unreadable", "version-mismatch", "required-skill-missing",
  "payload-digest-mismatch", "duplicate-registration", "plugin-disabled", "native-start-failed",
]);

/** Every fault in a doctor report, as { code, message, blocks }; a bare string finding (a stand-in doctor's) is a fault code. */
const faultsOf = (report) => [...(report?.hosts ?? []).flatMap((host) => host?.findings ?? []), ...(report?.plugin_checks ?? [])]
  .map((entry) => (typeof entry === "string" ? { code: entry, severity: "fault", message: entry } : entry))
  .filter((entry) => entry && entry.severity === "fault");

/**
 * What the check after install means for the install:
 *   { undo: false } passed, pending or not run;
 *   { undo: true, detail } a host is missing or an integrity fault (ROLLBACK_CODES), or a failure that names no fault;
 *   { undo: false, kept: { faults, blocked } } only faults of the machine: the install stays, exit 1.
 */
function checkVerdict(report) {
  if (!report) return { undo: false };
  if (report.outcome === "no-host") return { undo: true, detail: firstLine(report.summary ?? report.outcome) };
  if (report.outcome !== "failed") return { undo: false };
  const faults = faultsOf(report);
  const integrity = faults.filter((entry) => ROLLBACK_CODES.includes(entry.code));
  if (integrity.length || faults.length === 0) return { undo: true, detail: firstLine(integrity[0]?.message ?? report.summary ?? report.outcome) };
  const blocked = [...new Set(faults.flatMap((entry) => (Array.isArray(entry.blocks) ? entry.blocks : [])).filter((skill) => typeof skill === "string" && skill))];
  return { undo: false, kept: { faults, blocked } };
}

/** DRAFT owner wording (DESIGN.md §15): how to stop counting workflows this machine does not use. */
export function notUsedHint({ config, env, blocked }) {
  if (!blocked?.length) return null;
  const file = path.join(configHome(env), "harness-kit", "machine.json");
  const them = blocked.length === 1 ? "it" : "them";
  return `If you do not use ${blocked.join(", ")} on this machine, list ${them} under not_used."${config.plugin.id}" in ${file}, and the doctor stops counting ${them}.`;
}

// ---------------------------------------------------------------------------
// Install

const refuse = (code, reason, exit_code = EXIT.failed, extra = {}) => ({ outcome: "refused", exit_code, code, reason, ...extra });

async function fetchLocalBuild({ config, localBuild, scratch, P }) {
  const repoDir = path.resolve(localBuild.dir);
  const { root, include, exclude } = config.install.payload;
  const source = path.join(repoDir, root);
  if (!exists(source)) throw new KitError("local-build-missing", `There is no ${root} folder in ${repoDir}.`, { exit: EXIT.usage });
  const payloadDir = copyPayload({ from: source, to: path.join(scratch, "payload"), include, exclude });
  const digest = payloadDigestOfDir({ dir: payloadDir, include, exclude });
  let commit = null;
  try {
    const head = P.run("git", ["-C", repoDir, "rev-parse", "HEAD"], { encoding: "utf8", input: "" });
    if (head.status === 0 && /^[a-f0-9]{40}$/.test(String(head.stdout).trim())) commit = String(head.stdout).trim();
  } catch {}
  return { payloadDir, digest: digest.digest, digest_kind: DIGEST_KIND, files: digest.files, version: payloadVersion({ dir: payloadDir, config }), commit };
}

/** The run and the ref are read again after the fetch, so a re-run or a moved branch cannot slip in between. */
async function recheckAfterFetch({ config, ref, commit, verdict, github }) {
  if (verdict?.run?.id) {
    const now = await github.get(`repos/${config.github.repo}/actions/runs/${verdict.run.id}`);
    if ((now?.run_attempt ?? 1) !== verdict.run.attempt || now?.status !== "completed") {
      throw new KitError("stale-attempt", `The checks were re-run while this was installing (attempt ${verdict.run.attempt} was checked; the run is now on attempt ${now?.run_attempt ?? "unknown"}).`);
    }
  }
  if (ref !== commit) {
    const again = await resolveRef({ github, repo: config.github.repo, ref });
    if (again !== commit) throw new KitError("ref-moved", `${ref} moved from ${commit.slice(0, 12)} to ${again.slice(0, 12)} while this was installing. Run the install again for the new commit.`);
  }
}

function pruneStages({ stageRootDir, keep }) {
  let names = [];
  try { names = fs.readdirSync(stageRootDir); } catch { return []; }
  const removed = [];
  for (const name of names) {
    const dir = path.join(stageRootDir, name);
    if (name.startsWith("previous-") || keep.has(dir)) continue;
    if (!/^[0-9A-Za-z.+_-]+-[a-f0-9]{12}$/.test(name)) continue;
    fs.rmSync(dir, { recursive: true, force: true });
    removed.push(dir);
  }
  return removed;
}

async function runCheck({ P, config, machine, home, env, project, mode, hosts }) {
  const runDoctor = typeof P.doctor === "function" ? P.doctor : (await importOrFail("./doctor.mjs", "doctor")).runDoctor;
  // The doctor is pointed at that home's install state twice over: installState names the folder the receipt is in,
  // and env carries it for modules that read their state from env alone.
  return runDoctor({
    config, machine, home, project: project ?? home, env: stateEnvFor({ config, env, home }), mode, hosts, selfUpdate: false, offline: true,
    installState: installDataDir({ config, env, home }),
  });
}

async function writeCiLedgerLine({ P, config, env, commit, verdict, log }) {
  try {
    const ledger = P.ledger ?? await import("./ledger.mjs");
    if (typeof ledger?.ciLine !== "function" || typeof ledger?.appendLine !== "function") return "ledger module has no ciLine/appendLine";
    const line = await ledger.ciLine({ config, github: P.github, sha: commit, runId: verdict.run.id, now: P.now });
    await ledger.appendLine({ name: config.ledger.name, line, env, now: P.now });
    return null;
  } catch (error) {
    log(`The CI ledger line was not written: ${firstLine(error.message)}`);
    return `ci ledger line not written: ${firstLine(error.message)}`;
  }
}

/**
 * Installs `ref` (branch, tag or sha) after CI passed for that exact commit,
 * or a working tree with `localBuild: { dir }` into a throwaway home only.
 * -> { outcome: "installed"|"pending-review"|"installed-unproved"|"refused"|"rolled-back"|"no-host",
 *      exit_code: 0|1|2|3|4, code?, reason?, receipt?, receipt_file?, transaction?, recovered?, warnings? }
 */
export async function install({
  config, machine = {}, ref, home, env = process.env, project, check, by = "manual", localBuild = null, hosts: only,
  probes = {}, log = () => {},
}) {
  const display = config.plugin.display_name;
  if (by !== "manual" && by !== "self-update") return refuse("bad-by", `"by" must be manual or self-update.`, EXIT.usage);
  if (localBuild) {
    if (!home) return refuse("local-build-needs-home", "A local build installs only into a throwaway home: give --home <dir>.", EXIT.usage);
    if (isRealHome(home, env, probes.realHomes)) return refuse("local-build-real-home", "A local build is never installed into the real home; give a throwaway --home.", EXIT.usage);
  } else if (typeof ref !== "string" || ref === "") return refuse("ref-missing", "Give the branch, tag or commit to install (--ref).", EXIT.usage);
  const mode = check ?? config.install.after_install_check;
  if (!["static", "starts", "live"].includes(mode)) return refuse("bad-check", `--check must be static, starts or live, not ${mode}.`, EXIT.usage);

  let homeDir;
  let P;
  let ctxs;
  let adapter;
  try {
    homeDir = resolveHome(home, env);
    P = await loadProbes({ config, machine, env, home: homeDir, probes });
    ctxs = hostContexts({ config, machine, home: homeDir, env, P, only });
    adapter = adapterFor(config);
  } catch (error) {
    if (error instanceof KitError) return refuse(error.code, error.message, error.exit === EXIT.usage ? EXIT.usage : EXIT.failed);
    throw error;
  }
  if (ctxs.length === 0) return { outcome: "no-host", exit_code: EXIT.noHost, code: "no-host", reason: `Neither Claude Code nor Codex is in use for ${homeDir}.` };
  const noCli = ctxs.filter((ctx) => !ctx.executable);
  if (noCli.length) return refuse("host-cli-missing", `${noCli.map((ctx) => ctx.name).join(" and ")} is in use but its command was not found, so ${display} cannot be installed there.`);

  const scratch = fs.mkdtempSync(path.join(P.tmpDir, "harness-kit-install-"));
  let release = null;
  try {
    // 1. Resolve, prove and fetch. Nothing outside scratch changes here.
    let commit;
    let verdict = null;
    let fetched;
    try {
      if (localBuild) {
        fetched = await fetchLocalBuild({ config, localBuild, scratch, P });
        commit = fetched.commit;
      } else {
        ({ commit, verdict } = await adapter.resolve({ config, ref, github: P.github }));
        log(`${ref} is commit ${commit.slice(0, 12)}; ${verdict.reason}`);
        fetched = await adapter.fetch({ config, commit, verdict, github: P.github, git: P.git, scratch });
        await recheckAfterFetch({ config, ref, commit, verdict, github: P.github });
      }
    } catch (error) {
      if (error instanceof KitError) return refuse(error.code, error.message, error.exit === EXIT.usage ? EXIT.usage : EXIT.failed, error.details?.verdict ? { verdict: error.details.verdict } : {});
      throw error;
    }

    // 2. One install at a time; an interrupted one is undone first.
    // The lock, the records and the receipt are the install home's own (installDataDir), never another home's.
    release = acquireLock(path.join(installDir(config, env, homeDir), "lock"), { waitMs: P.lockWaitMs, leaseMs: LOCK_LEASE_MS });
    if (!release) return refuse("install-locked", `Another install of ${display} is running, so this one changed nothing. Try again when it has finished.`);
    const recovered = await recoverUnlocked({ config, machine, home: homeDir, env, P, log });

    // 3. Stage, snapshot what was there, record STARTED with byte backups.
    const stageRootDir = stageRootFor({ config, home: homeDir, env });
    const stageName = localBuild ? `${safeName(fetched.version)}-local-${fetched.digest.slice(0, 12)}` : `${safeName(fetched.version)}-${commit.slice(0, 12)}`;
    const stageDir = path.join(stageRootDir, stageName);
    stageFolder({ dir: stageDir, from: fetched.payloadDir, config, machine, version: fetched.version, digest: fetched.digest });

    const id = newId("X", { now: () => toMs(P.now()) });
    const file = recordFileOf(config, env, homeDir, id);
    const recordDir = path.dirname(file);
    const ownReceipt = receiptPath({ config, env, home: homeDir });
    const previousReceipt = readReceipt({ config, env, home: homeDir });
    const record = {
      schema: RECORD_SCHEMA, id, file, plugin: config.plugin.id, home: homeDir, status: RECORD_STATUS.started,
      started_at: nowIso(P.now), updated_at: nowIso(P.now), by, ref: ref ?? null, commit: commit ?? null, version: fetched.version,
      digest: fetched.digest, local_build: Boolean(localBuild), stage_dir: stageDir, marketplace: config.install.marketplace.name,
      receipt_touched: false, previous_receipt: null, hosts: [], problems: [],
    };
    for (const ctx of ctxs) {
      const state = readHostState({ ctx, P, home: homeDir });
      const digestBefore = rootDigest(state.root, config);
      let sourceBefore = null;
      if (state.registered > 0) {
        const source = state.source ?? { kind: "directory", location: state.root ?? "" };
        sourceBefore = { kind: source.kind, location: source.location, version: state.version ?? null, digest: digestBefore };
        const kitManaged = source.location && isInside(path.resolve(source.location), stageRootDir);
        if (state.root && digestBefore && !kitManaged) {
          // Not a kit stage folder (a legacy directory or a GitHub marketplace): keep an exact local copy, so undo never needs the source.
          const snapshot = path.join(stageRootDir, `previous-${safeName(state.version)}-${digestBefore.slice(0, 12)}`);
          stageFolder({ dir: snapshot, from: state.root, config, machine, version: state.version ?? fetched.version, digest: digestBefore });
          sourceBefore.snapshot = snapshot;
        }
      }
      record.hosts.push({
        host: ctx.host, plugin_id: ctx.plugin_id, profile: ctx.profile, executable: ctx.executable, applied: false,
        source_before: sourceBefore, marketplace_before: state.source, root_before: state.root, digest_before: digestBefore,
        version_before: state.version, enabled_before: state.enabled, host_commit_before: state.host_commit,
        backups: backupHostFiles({ ctx, recordDir }), loaded_root: null, extra_files: [],
      });
    }
    const persist = () => persistRecord(record, P.now);
    persist();

    // 4. Apply per host, then the check. Any failure from here on undoes the transaction.
    // A first install has no previous copy to put back: the new one is removed again.
    const hadPrevious = record.hosts.some((hostRecord) => hostRecord.source_before);
    const undo = async (code, what, detail) => {
      const undone = await undoRecord({ record, config, machine, env, P, log, reason: what });
      const reason = hadPrevious
        ? (undone.restored
          ? `${what}, so the previous copy was put back: ${detail}`
          : `${what}, and the previous copy could not be fully put back (${undone.problems.join(" ")}): ${detail}`)
        : (undone.restored
          ? `${what}, so it was removed again (there was no copy before): ${detail}`
          : `${what}, and removing it again did not complete (${undone.problems.join(" ")}): ${detail}`);
      return {
        outcome: "rolled-back", exit_code: EXIT.failed, code, reason,
        undo: { restored: undone.restored, problems: undone.problems }, transaction: record.file, recovered,
      };
    };
    try {
      // A fresh home (a new CI runner, a --home trial) has no host profile yet, and Codex refuses a CODEX_HOME that
      // does not exist; each host in use gets its profile folder before any host command runs (C-1).
      for (const ctx of ctxs) fs.mkdirSync(ctx.profile, { recursive: true, mode: 0o700 });
      await adapter.apply({ config, machine, home: homeDir, env, hostCli: P.hostCli, fetched, record, log, ctxs, P, persist });
    } catch (error) {
      return await undo(error.code ?? "apply-failed", `Installing ${display} failed`, firstLine(error.message));
    }

    let report = null;
    let checkError = null;
    let receipt = null;
    try {
      record.receipt_touched = true;
      if (previousReceipt) {
        record.previous_receipt = path.join(recordDir, "previous-receipt.json");
        fs.copyFileSync(ownReceipt, record.previous_receipt);
      }
      persist();
      if (localBuild) fs.rmSync(ownReceipt, { force: true });
      else {
        // Provisional receipt: doctor compares the loaded copy with the receipt, so the new one must be in place first.
        receipt = buildReceipt({
          config, ref, commit, verdict, fetched, record, report: null, status: "installed-unproved", checkMode: mode,
          previousReceipt, by, now: P.now, nextSteps: ["The check after install has not finished."],
        });
        writeJsonAtomic(ownReceipt, receipt);
      }
      try {
        report = await runCheck({ P, config, machine, home: homeDir, env, project, mode, hosts: ctxs.map((ctx) => ctx.host) });
      } catch (error) {
        checkError = error;
      }
      const checked = checkVerdict(report);
      if (checked.undo) {
        return await undo("check-failed", `${display} was installed, but the check after install found a problem with the install`, checked.detail);
      }
      const kept = checked.kept ?? null;
      const hint = kept ? notUsedHint({ config, env, blocked: kept.blocked }) : null;
      const status = !report ? "installed-unproved" : report.outcome === "pending-review" ? "pending-review" : "installed";
      const reviewWaits = kept && (report.hosts ?? []).some((entry) => entry?.outcome === "pending-review");
      const nextSteps = kept ? [firstLine(report.summary ?? "The doctor found problems on this machine; run the doctor."), ...(hint ? [hint] : []), ...(reviewWaits ? [codexReviewLine(display)] : [])]
        : status === "pending-review" ? [codexReviewLine(display)]
          : status === "installed-unproved" ? [`The check after install could not run (${firstLine(checkError?.message ?? "unknown")}); run the doctor.`] : [];
      if (!localBuild) {
        receipt = buildReceipt({ config, ref, commit, verdict, fetched, record, report, status, checkMode: mode, previousReceipt, by, now: P.now, nextSteps });
        writeJsonAtomic(ownReceipt, receipt);
      }
      record.status = RECORD_STATUS.completed;
      record.check = report ? { outcome: report.outcome, exit_code: report.exit_code } : { outcome: "not-run", error: firstLine(checkError?.message ?? "") };
      persist();

      const warnings = [];
      if (!localBuild) {
        const pluginDir = path.join(stageDir, "plugins", config.plugin.id);
        const configFile = path.join(pluginDir, "kit.config.json");
        const kitDir = path.join(pluginDir, "harness-kit");
        if (isOtherHome({ env, home: homeDir })) {
          warnings.push(`This install went into ${homeDir}, not this machine's own home, so the self-update registry was not changed.`);
        } else if (exists(configFile) && exists(path.join(kitDir, "VERSION"))) {
          updateRegistry({ env, plugin: config.plugin.id, configFile, kitDir, kitVersion: fs.readFileSync(path.join(kitDir, "VERSION"), "utf8").trim(), now: P.now });
        } else warnings.push("The installed copy carries no harness-kit or kit.config.json, so it was not added to the self-update registry.");
        // The CI ledger line is the install home's: another home's line never lands in the caller's ledger (C-1).
        const ledgerProblem = await writeCiLedgerLine({ P, config, env: envForHome(homeDir, env), commit, verdict, log });
        if (ledgerProblem) warnings.push(ledgerProblem);
        const keep = new Set([stageDir, ...record.hosts.map((entry) => entry.source_before?.location).filter(Boolean).map((location) => path.resolve(location))]);
        pruneStages({ stageRootDir, keep });
      }
      const exit_code = kept ? EXIT.failed : status === "installed" ? EXIT.ok : status === "pending-review" ? EXIT.pendingReview : EXIT.failed;
      const outcome = kept ? "installed-with-problems" : status;
      const from = `${commit ? ` from commit ${commit.slice(0, 12)}` : ""}${verdict ? " (checks passed)" : " (local build)"}`;
      const reason = kept
        ? `${display} ${fetched.version} is installed${from} and was kept: the problems the check found are on this machine, not in the install. ${nextSteps.join(" ")}`
        : status === "installed"
          ? `${display} ${fetched.version} is installed${from}.`
          : status === "pending-review" ? `${display} ${fetched.version} is installed. ${codexReviewLine(display)}`
            : `${display} ${fetched.version} is installed, but the check after install did not run, so it is not proved.`;
      return {
        outcome, exit_code, reason, receipt, receipt_file: localBuild ? null : ownReceipt, transaction: record.file,
        stage_dir: stageDir, hosts: record.hosts.map(({ host, plugin_id, loaded_root }) => ({ host, plugin_id, loaded_root })),
        report: report ? { outcome: report.outcome, exit_code: report.exit_code } : null, recovered, warnings,
        next_steps: nextSteps,
      };
    } catch (error) {
      return await undo(error.code ?? "install-failed", `Finishing the install of ${display} failed`, firstLine(error.message));
    }
  } finally {
    if (release) release();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * `kit install rollback`: undoes the latest kit install in `home`. The previous source is
 * re-added (a kit stage folder or a previous-* snapshot), the loaded root is checked against
 * the recorded previous digest, and the previous receipt is restored. Only one step back is
 * kept: when the copy before the current one is gone, nothing is changed (previous-copy-gone).
 * -> { rolledBack, exit_code: 0|1|2, code?, reason?, receipt?, problems?, recovered? }
 */
export async function rollback(options) {
  const result = await rollbackOnce(options);
  return { ...result, exit_code: result.exit_code ?? (result.rolledBack ? EXIT.ok : EXIT.failed) };
}

async function rollbackOnce({ config, machine = {}, home, env = process.env, probes = {}, log = () => {} }) {
  const display = config.plugin.display_name;
  let homeDir;
  let P;
  try {
    homeDir = resolveHome(home, env);
    P = await loadProbes({ config, machine, env, probes, needs: { github: false, git: false } });
  } catch (error) {
    if (error instanceof KitError) return { rolledBack: false, reason: error.message, code: error.code, exit_code: error.exit === EXIT.usage ? EXIT.usage : EXIT.failed };
    throw error;
  }
  const release = acquireLock(path.join(installDir(config, env, homeDir), "lock"), { waitMs: P.lockWaitMs, leaseMs: LOCK_LEASE_MS });
  if (!release) return { rolledBack: false, code: "install-locked", reason: `Another install of ${display} is running.` };
  try {
    const recovered = await recoverUnlocked({ config, machine, home: homeDir, env, P, log });
    const receipt = readReceipt({ config, env, home: homeDir });
    if (!receipt) return { rolledBack: recovered.length > 0, code: "no-receipt", reason: "There is no kit install receipt, so there is nothing to roll back.", recovered };
    const record = readJson(receipt.transaction?.record, null);
    if (!record || record.schema !== RECORD_SCHEMA) return { rolledBack: false, code: "record-missing", reason: `The transaction record ${receipt.transaction?.record} is missing.`, recovered };
    if (!sameHome(record.home, homeDir, env)) {
      return { rolledBack: false, code: "other-home", reason: `The latest install record was made for ${record.home ?? "an unnamed home"}, not ${homeDir}, so nothing was changed.`, recovered };
    }
    record.file = receipt.transaction.record;
    const undone = await undoRecord({ record, config, machine, env, P, log, reason: "rollback", rollback: true });
    if (undone.untouched) {
      return {
        rolledBack: false, code: undone.code ?? "previous-copy-gone",
        reason: `${display} cannot go back from ${receipt.version}: only the one copy before each install is kept, and the copy before this one is no longer on this machine. Nothing was changed. ${undone.problems.join(" ")}`,
        receipt, problems: undone.problems, recovered,
      };
    }
    return {
      rolledBack: undone.restored, code: undone.restored ? null : "rollback-incomplete",
      reason: undone.restored ? null : undone.problems.join(" "), receipt: readReceipt({ config, env, home: homeDir }), problems: undone.problems, recovered,
    };
  } finally {
    release();
  }
}
