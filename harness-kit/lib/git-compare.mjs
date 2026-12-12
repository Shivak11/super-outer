/**
 * Git compare: who is installed, what CI proved, and how the two relate
 * (DESIGN.md §3.6, §5.1, §5.2, §6).
 *
 * Builder B2. Every function that reaches GitHub, git or the filesystem takes
 * it as a parameter (`github`, `git`, `run`), so tests drive it with fakes and
 * never touch the network. GitHub is reached only through `gh api` with the
 * configured account's token, which is handed to one child in its environment
 * and never printed, logged, stored or returned.
 *
 * Node >= 20, ESM, no dependencies.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { KitError, envForHome, firstLine, gitBlobSha1, kitDataDir, matchesAny, nowIso, redact, sha256Hex } from "./util.mjs";

/** The payload digest kind this module computes (DESIGN.md §6.1). */
export const DIGEST_KIND = "git-blob-sha256@1";

/**
 * Files hosts add to an installed copy. Mirrors hosts.HOST_ADDED_FILES
 * (DESIGN.md §3.4, builder B1); kept here so this module loads without
 * hosts.mjs. The integration test asserts the two stay equal.
 */
export const HOST_ADDED_FILES = Object.freeze([".in_use/**", "**/.DS_Store"]);

const HEX40 = /^[a-f0-9]{40}$/;
const GH_TOKEN_VARIABLES = Object.freeze(["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"]);
const tokenVariable = (host) => {
  const name = String(host || "github.com").toLowerCase();
  return name === "github.com" || name === "github.localhost" || name.endsWith(".ghe.com") ? "GH_TOKEN" : "GH_ENTERPRISE_TOKEN";
};

// ---------------------------------------------------------------------------
// GitHub through gh

/**
 * The account's token from gh's own store. Environment tokens are removed for
 * the lookup, so a token already exported cannot answer for another account.
 * The value is only ever placed in one child's environment by the caller.
 */
export function readGhToken({ account, host = "github.com", env = process.env, run = spawnSync }) {
  const lookupEnv = { ...env, GH_PROMPT_DISABLED: "1" };
  for (const name of GH_TOKEN_VARIABLES) delete lookupEnv[name];
  const result = run("gh", ["auth", "token", "--hostname", host, "--user", account], { env: lookupEnv, maxBuffer: 1024 * 1024, input: "" });
  if (result.error?.code === "ENOENT") throw new KitError("gh-missing", "The GitHub command gh was not found. Install it and sign in.");
  const value = String(result.stdout ?? "").trim();
  if (result.status !== 0 || !value) {
    throw new KitError("gh-account", `gh has no signed-in account named ${account} on ${host}. Sign in with gh auth login.`);
  }
  return value;
}

/**
 * GitHub = { get(route) -> Promise<json>, getBinary(route) -> Promise<Buffer> } over `gh api <route>`.
 * Errors: KitError gh-missing | gh-account | github-unreachable | github-not-found | artifact-expired.
 */
export function createGitHub({ account, host = "github.com", env = process.env, run = spawnSync } = {}) {
  let childEnv = null;
  const prepare = () => {
    if (childEnv) return childEnv;
    const next = { ...env, GH_PROMPT_DISABLED: "1", GH_HOST: host };
    for (const name of GH_TOKEN_VARIABLES) delete next[name];
    if (account) next[tokenVariable(host)] = readGhToken({ account, host, env, run });
    childEnv = next;
    return next;
  };
  const call = (route, binary) => {
    const clean = String(route).replace(/^\/+/, "");
    const result = run("gh", ["api", "-H", "Accept: application/vnd.github+json", clean], {
      env: prepare(), maxBuffer: 512 * 1024 * 1024, input: "", ...(binary ? {} : { encoding: "utf8" }),
    });
    if (result.error?.code === "ENOENT") throw new KitError("gh-missing", "The GitHub command gh was not found. Install it and sign in.");
    if (result.status !== 0) {
      const said = redact(firstLine(String(result.stderr ?? "")));
      if (/HTTP 404|Not Found/i.test(said)) throw new KitError("github-not-found", `GitHub has nothing at ${clean}: ${said}`);
      if (/HTTP 410|expired/i.test(said)) throw new KitError("artifact-expired", `GitHub says it has expired: ${said}`);
      throw new KitError("github-unreachable", `GitHub did not answer (${said || `gh exited ${result.status}`}).`);
    }
    if (binary) return Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.from(result.stdout ?? "");
    try { return JSON.parse(String(result.stdout)); } catch {
      throw new KitError("github-unreachable", `GitHub returned an answer for ${clean} that could not be read.`);
    }
  };
  return {
    async get(route) { return call(route, false); },
    async getBinary(route) { return call(route, true); },
  };
}

const encodeRef = (ref) => String(ref).split("/").map(encodeURIComponent).join("/");

/** The exact commit a branch, tag or sha names on GitHub. KitError ref-not-found when there is none. */
export async function resolveRef({ github, repo, ref }) {
  if (typeof ref !== "string" || ref === "") throw new KitError("ref-missing", "No branch, tag or commit was given.", { exit: 2 });
  let commit;
  try { commit = await github.get(`repos/${repo}/commits/${encodeRef(ref)}`); } catch (error) {
    if (error?.code === "github-not-found") throw new KitError("ref-not-found", `GitHub has no branch, tag or commit named "${ref}" in ${repo}, or the account cannot see it.`);
    throw error;
  }
  if (!HEX40.test(String(commit?.sha ?? ""))) throw new KitError("ref-not-found", `GitHub did not name an exact commit for "${ref}".`);
  return commit.sha;
}

// ---------------------------------------------------------------------------
// CI verdict (DESIGN.md §5.1)

const verdictCache = new WeakMap();
const minutesBetween = (start, end) => {
  const a = Date.parse(start);
  const b = Date.parse(end);
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? (b - a) / 60000 : null;
};

const failVerdict = (code, reason, run = null, jobs = [], ci_minutes = null) => ({ passed: false, code, reason, run, jobs, ci_minutes });

/**
 * Did CI pass for this exact commit? The rules of DESIGN.md §5.1, in order.
 * A passed verdict is cached in memory for this process only.
 */
export async function ciVerdict({ github, repo, sha, ci }) {
  const short = String(sha).slice(0, 12);
  if (ci?.status === "planned") return failVerdict("ci-planned", "This plugin has no install-grade CI yet (ci.status is planned), so nothing can be installed from GitHub.");
  const cacheKey = `${repo}|${sha}|${ci.workflow_path}|${[...ci.required_jobs].join(",")}|${[...ci.accepted_events].join(",")}`;
  const cached = github && typeof github === "object" ? verdictCache.get(github)?.get(cacheKey) : undefined;
  if (cached) return cached;

  const listed = await github.get(`repos/${repo}/actions/runs?head_sha=${sha}&per_page=100`);
  const runs = (listed?.workflow_runs ?? []).filter((run) => run?.head_sha === sha);
  if (runs.length === 0) return failVerdict("no-run", `GitHub has no CI run for commit ${short}.`);
  const ours = runs.filter((run) => String(run.path ?? "").split("@")[0] === ci.workflow_path);
  if (ours.length === 0) {
    return failVerdict("wrong-workflow", `The runs for commit ${short} come from ${[...new Set(runs.map((run) => run.path))].join(", ")}, not from ${ci.workflow_path}.`);
  }
  const inRepo = ours.filter((run) => run.repository?.full_name === repo && run.head_repository?.full_name === repo);
  if (inRepo.length === 0) return failVerdict("wrong-repository", `The CI run for commit ${short} did not run on a branch of ${repo} itself (a fork run proves nothing).`);
  const accepted = inRepo.filter((run) => ci.accepted_events.includes(run.event));
  if (accepted.length === 0) return failVerdict("wrong-event", `The CI run for commit ${short} was started by "${inRepo[0].event}", which is not an accepted event (${ci.accepted_events.join(", ")}).`);
  const run = [...accepted].sort((a, b) => (b.run_number ?? 0) - (a.run_number ?? 0) || String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")))[0];
  const attempt = run.run_attempt ?? 1;
  const runInfo = {
    id: run.id, attempt, url: run.html_url ?? null, event: run.event,
    workflow_path: String(run.path ?? "").split("@")[0], number: run.run_number ?? null,
  };
  if (run.status !== "completed") return failVerdict("pending", `The checks for commit ${short} are still running (run ${run.id}).`, runInfo);

  const jobsAnswer = await github.get(`repos/${repo}/actions/runs/${run.id}/attempts/${attempt}/jobs?per_page=100`);
  const allJobs = jobsAnswer?.jobs ?? [];
  const jobs = allJobs.map((job) => ({
    name: job.name, conclusion: job.conclusion ?? null, started_at: job.started_at ?? null, completed_at: job.completed_at ?? null,
    os: (Array.isArray(job.labels) && job.labels[0]) || job.runner_name || null,
  }));
  const minutes = allJobs.map((job) => minutesBetween(job.started_at, job.completed_at)).filter((value) => value !== null);
  const ci_minutes = minutes.length ? Math.round(minutes.reduce((sum, value) => sum + value, 0) * 10) / 10 : null;
  for (const name of ci.required_jobs) {
    const job = allJobs.find((candidate) => candidate?.name === name);
    if (!job) return failVerdict("missing-job", `CI did not run the required check "${name}" for commit ${short}.`, runInfo, jobs, ci_minutes);
    if (job.run_attempt !== undefined && job.run_attempt !== attempt) {
      return failVerdict("stale-attempt", `The result for "${name}" is from attempt ${job.run_attempt}, but the run is on attempt ${attempt}.`, runInfo, jobs, ci_minutes);
    }
    if (job.status !== undefined && job.status !== "completed") return failVerdict("pending", `The required check "${name}" is still running for commit ${short}.`, runInfo, jobs, ci_minutes);
    if (job.conclusion === "skipped") return failVerdict("skipped-job", `The required check "${name}" was skipped for commit ${short}, so it proved nothing.`, runInfo, jobs, ci_minutes);
    if (job.conclusion !== "success") return failVerdict("failed-job", `The required check "${name}" did not pass for commit ${short} (it ended as ${job.conclusion}).`, runInfo, jobs, ci_minutes);
  }
  const verdict = { passed: true, code: "passed", reason: `All ${ci.required_jobs.length} required checks passed in run ${run.id} (attempt ${attempt}).`, run: runInfo, jobs, ci_minutes };
  if (github && typeof github === "object") {
    if (!verdictCache.has(github)) verdictCache.set(github, new Map());
    verdictCache.get(github).set(cacheKey, verdict);
  }
  return verdict;
}

export const COMMITS_PER_PAGE = 100;

/**
 * The first-parent chain of `branch`, newest first, up to `limit` commits. GitHub lists a branch's
 * commits by date with each merged branch's own commits mixed in, so one merge can push the next
 * first parent out of the listing: the walk then asks for that parent by sha (commits/<sha>) and
 * goes on. It stops early only at the root or a parent GitHub does not have.
 */
export async function firstParentChain({ github, repo, branch, limit = 50 }) {
  const listed = await github.get(`repos/${repo}/commits?sha=${encodeURIComponent(branch)}&per_page=${COMMITS_PER_PAGE}`);
  const commits = Array.isArray(listed) ? listed : [];
  if (commits.length === 0) return [];
  const bySha = new Map(commits.map((commit) => [commit.sha, commit]));
  const chain = [];
  let current = commits[0];
  while (current && chain.length < limit) {
    chain.push(current);
    if (chain.length >= limit) break;
    const parent = current.parents?.[0]?.sha;
    if (!parent) break;
    let next = bySha.get(parent);
    if (!next) {
      try { next = await github.get(`repos/${repo}/commits/${parent}`); } catch (error) {
        if (error?.code === "github-not-found") break;
        throw error;
      }
      if (next?.sha !== parent) break;
      bySha.set(parent, next);
    }
    current = next;
  }
  return chain;
}

/**
 * The newest commit on the first-parent chain of `branch` whose CI passed,
 * looking back at most `maxCommits`. `checked` lists each commit looked at,
 * newest first, with its verdict code.
 */
export async function newestPassing({ github, repo, branch, ci, maxCommits = 10 }) {
  const chain = await firstParentChain({ github, repo, branch, limit: Math.max(maxCommits, 1) });
  const head = chain[0]?.sha ?? null;
  const checked = [];
  for (const commit of chain.slice(0, maxCommits)) {
    const verdict = await ciVerdict({ github, repo, sha: commit.sha, ci });
    checked.push({ sha: commit.sha, code: verdict.code });
    if (verdict.passed) return { head, target: { sha: commit.sha, verdict }, checked };
    if (verdict.code === "ci-planned") break;
  }
  return { head, target: null, checked };
}

const COMPARE_STATUS = Object.freeze({ identical: "equal", ahead: "behind", behind: "ahead", diverged: "diverged" });

/**
 * How the installed commit relates to the target: "equal" | "behind" (GitHub
 * is newer) | "ahead" (installed descends from the target) | "diverged" |
 * "unknown". Never guesses: anything it cannot prove is "unknown".
 */
export async function relate({ github, repo, installed, target, backend = "api", git }) {
  if (!HEX40.test(String(installed ?? "")) || !HEX40.test(String(target ?? ""))) return "unknown";
  if (installed === target) return "equal";
  if (backend === "git") {
    if (!git) return "unknown";
    try {
      await git.fetch(installed);
      await git.fetch(target);
      if (await git.isAncestor(installed, target)) return "behind";
      if (await git.isAncestor(target, installed)) return "ahead";
      return "diverged";
    } catch { return "unknown"; }
  }
  let answer;
  try { answer = await github.get(`repos/${repo}/compare/${installed}...${target}`); } catch (error) {
    if (error?.code === "github-not-found") return "unknown";
    throw error;
  }
  return COMPARE_STATUS[answer?.status] ?? "unknown";
}

// ---------------------------------------------------------------------------
// Payload digest (DESIGN.md §6.1)

const toPosix = (relative) => relative.split(path.sep).join("/");
const byteOrder = (a, b) => Buffer.compare(Buffer.from(a.path, "utf8"), Buffer.from(b.path, "utf8"));

/** True when a payload-relative POSIX path belongs to the payload. */
export function inPayload(posixPath, { include = ["**"], exclude = [] } = {}) {
  return matchesAny(posixPath, include) && !matchesAny(posixPath, exclude) && !matchesAny(posixPath, HOST_ADDED_FILES);
}

/**
 * Every payload file under `dir`: regular files and symlinks (never followed),
 * `.git` skipped at any depth, then the include/exclude globs and the
 * host-added files applied. -> [{ path, abs, kind: "file"|"symlink" }] in byte order.
 */
export function listPayloadFiles({ dir, include = ["**"], exclude = [] }) {
  const out = [];
  const walk = (current) => {
    for (const name of fs.readdirSync(current)) {
      if (name === ".git") continue;
      const abs = path.join(current, name);
      const stat = fs.lstatSync(abs);
      const rel = toPosix(path.relative(dir, abs));
      if (stat.isSymbolicLink()) { if (inPayload(rel, { include, exclude })) out.push({ path: rel, abs, kind: "symlink" }); }
      else if (stat.isDirectory()) walk(abs);
      else if (stat.isFile() && inPayload(rel, { include, exclude })) out.push({ path: rel, abs, kind: "file" });
    }
  };
  walk(dir);
  return out.sort(byteOrder);
}

/** sha256 over sorted lines "<path>\0<git blob sha1>\n" (DESIGN.md §6.1). */
export function digestOfEntries(entries) {
  const sorted = [...entries].sort(byteOrder);
  return sha256Hex(sorted.map(({ path: p, blob }) => `${p}\0${blob}\n`).join(""));
}

/** Payload digest of an installed folder. -> { digest, files: <count>, entries: [{ path, blob }] } */
export function payloadDigestOfDir({ dir, include = ["**"], exclude = [] }) {
  const entries = listPayloadFiles({ dir, include, exclude }).map((file) => ({
    path: file.path,
    blob: gitBlobSha1(file.kind === "symlink" ? Buffer.from(fs.readlinkSync(file.abs), "utf8") : fs.readFileSync(file.abs)),
  }));
  return { digest: digestOfEntries(entries), files: entries.length, entries };
}

const relativeToRoot = (repoPath, root) => {
  if (!root || root === ".") return repoPath;
  const prefix = `${root.replace(/\/+$/, "")}/`;
  return repoPath.startsWith(prefix) ? repoPath.slice(prefix.length) : null;
};

/**
 * Payload digest of a commit, without fetching content: from the cache
 * clone's tree listing when `git` is given, else from GitHub's recursive tree.
 */
export async function payloadDigestOfCommit({ github, git, repo, sha, root = ".", include = ["**"], exclude = [] }) {
  let listing;
  if (git) {
    listing = (await git.lsTree(sha, root)).map(({ path: p, blob }) => ({ path: p, blob }));
  } else {
    const tree = await github.get(`repos/${repo}/git/trees/${sha}?recursive=1`);
    if (tree?.truncated) throw new KitError("tree-truncated", `GitHub's tree listing for ${String(sha).slice(0, 12)} is truncated; use the git transport.`);
    listing = [];
    for (const entry of tree?.tree ?? []) {
      if (entry.type !== "blob") continue;
      const rel = relativeToRoot(entry.path, root);
      if (rel !== null) listing.push({ path: rel, blob: entry.sha });
    }
  }
  const entries = listing.filter((entry) => !entry.path.split("/").includes(".git") && inPayload(entry.path, { include, exclude }));
  return { digest: digestOfEntries(entries), files: entries.length, entries };
}

/**
 * The commit a legacy install came from: walks at most `maxCommits`
 * first-parent commits of `branch` and returns the first whose payload digest
 * equals `digest`, or null (DESIGN.md §6.3).
 */
export async function discoverInstalledCommit({ github, git, repo, branch, digest, root = ".", include, exclude, maxCommits = 50 }) {
  if (!digest) return null;
  const chain = await firstParentChain({ github, repo, branch, limit: maxCommits });
  if (git) {
    // The cache clone lists a commit's tree only once it holds the commit: fetch the branch once, else use GitHub's tree listing.
    try { await git.fetch(branch); } catch { git = null; }
  }
  for (const commit of chain) {
    let computed;
    try { computed = await payloadDigestOfCommit({ github, git, repo, sha: commit.sha, root, include, exclude }); } catch (error) {
      if (error?.code === "github-unreachable" || error?.code === "gh-missing") throw error;
      continue;
    }
    if (computed.digest === digest) return commit.sha;
  }
  return null;
}

// ---------------------------------------------------------------------------
// The cache clone (DESIGN.md §5.2)

/**
 * The plugin's cache clone for `home`: <kit data of that home>/cache/<plugin>.git. For another home (a --home trial)
 * it is that home's own, never the caller's (C-1); without `home`, the environment's own.
 */
export function gitCacheDir({ config, env = process.env, home } = {}) {
  return path.join(kitDataDir(envForHome(home, env)), "cache", `${config.plugin.id}.git`);
}

/**
 * A bare cache clone per plugin. transports: [{ kind: "ssh"|"https-gh", url }],
 * tried in order. `token` is a string or a function returning one (read only
 * when https-gh is tried); it goes into that git child's environment only.
 * Git { fetch(refOrSha), revParse(rev), isAncestor(a, b), lsTree(sha, subdir), archive(sha, subdir, destDir) }
 */
export function createGit({ cacheDir, transports = [], env = process.env, run = spawnSync, token } = {}) {
  const baseEnv = { ...env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1" };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", ...GH_TOKEN_VARIABLES]) delete baseEnv[name];
  const git = (args, { childEnv = baseEnv, input, binary = false } = {}) => {
    const result = run("git", args, { env: childEnv, maxBuffer: 1024 * 1024 * 1024, input: input ?? "", ...(binary ? {} : { encoding: "utf8" }) });
    if (result.error?.code === "ENOENT") throw new KitError("git-missing", "git was not found.");
    return result;
  };
  const ensure = () => {
    if (fs.existsSync(path.join(cacheDir, "HEAD"))) return;
    fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    const made = git(["init", "--bare", "--quiet", cacheDir]);
    if (made.status !== 0) throw new KitError("git-cache", `Could not make the cache clone at ${cacheDir}: ${redact(firstLine(made.stderr))}`);
  };
  const inCache = (args, options) => git(["-C", cacheDir, ...args], options);
  return {
    cacheDir,
    async fetch(refOrSha) {
      ensure();
      const problems = [];
      for (const transport of transports) {
        let childEnv = baseEnv;
        let args;
        if (transport.kind === "ssh") {
          childEnv = { ...baseEnv, GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o ConnectTimeout=15" };
          args = ["fetch", "--quiet", "--no-tags", transport.url, refOrSha];
        } else if (transport.kind === "https-gh") {
          let value;
          try { value = typeof token === "function" ? token() : token; } catch (error) { problems.push(`${transport.kind}: ${error.message}`); continue; }
          childEnv = value ? { ...baseEnv, GH_TOKEN: value } : baseEnv;
          args = ["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential", "fetch", "--quiet", "--no-tags", transport.url, refOrSha];
        } else continue;
        const result = inCache(args, { childEnv });
        if (result.status === 0) return { transport: transport.kind };
        problems.push(`${transport.kind}: ${redact(firstLine(result.stderr)) || `git exited ${result.status}`}`);
      }
      throw new KitError("fetch-failed", `Could not fetch ${String(refOrSha).slice(0, 12)}: ${problems.join("; ") || "no transport configured"}.`, { details: { problems } });
    },
    async revParse(rev) {
      ensure();
      const result = inCache(["rev-parse", "--verify", "--quiet", rev]);
      if (result.status !== 0) throw new KitError("rev-unknown", `The cache clone has no ${rev}.`);
      return String(result.stdout).trim();
    },
    async isAncestor(a, b) {
      ensure();
      const result = inCache(["merge-base", "--is-ancestor", a, b]);
      if (result.status === 0) return true;
      if (result.status === 1) return false;
      throw new KitError("rev-unknown", `Could not relate ${String(a).slice(0, 12)} and ${String(b).slice(0, 12)}: ${redact(firstLine(result.stderr))}`);
    },
    async lsTree(sha, subdir = ".") {
      ensure();
      const args = ["ls-tree", "-r", "-z", "--full-tree", sha];
      if (subdir && subdir !== ".") args.push("--", subdir);
      const result = inCache(args);
      if (result.status !== 0) throw new KitError("rev-unknown", `Could not list ${String(sha).slice(0, 12)}: ${redact(firstLine(result.stderr))}`);
      const out = [];
      for (const record of String(result.stdout).split("\0")) {
        if (!record) continue;
        const tab = record.indexOf("\t");
        const [, type, blob] = record.slice(0, tab).split(" ");
        if (type !== "blob") continue;
        const rel = relativeToRoot(record.slice(tab + 1), subdir);
        if (rel !== null) out.push({ path: rel, blob });
      }
      return out;
    },
    async archive(sha, subdir, destDir) {
      ensure();
      const treeish = subdir && subdir !== "." ? `${sha}:${subdir}` : sha;
      const tar = inCache(["archive", "--format=tar", treeish], { binary: true });
      if (tar.status !== 0) throw new KitError("archive-failed", `git archive ${String(sha).slice(0, 12)} failed: ${redact(firstLine(String(tar.stderr ?? "")))}`);
      fs.mkdirSync(destDir, { recursive: true, mode: 0o700 });
      const extracted = run("tar", ["-x", "-f", "-", "-C", destDir], { input: tar.stdout, maxBuffer: 64 * 1024 * 1024 });
      if (extracted.status !== 0) throw new KitError("archive-failed", `Could not unpack ${String(sha).slice(0, 12)}: ${redact(firstLine(String(extracted.stderr ?? "")))}`);
      return destDir;
    },
  };
}

// ---------------------------------------------------------------------------
// Installed copy vs GitHub (DESIGN.md §6.2)

/** The gh account for this repo: machine.gh_accounts[owner], else config.github.account. */
export function accountFor(config, machine) {
  const owner = String(config.github.repo).split("/")[0];
  return machine?.gh_accounts?.[owner] ?? config.github.account;
}

/** Fetch transports for the cache clone, in the machine's (or config's) order. github-artifact is the bundle adapter's, not git's. */
export function transportsFor(config, machine) {
  const repo = config.github.repo;
  return (machine?.fetch ?? config.github.fetch)
    .filter((kind) => kind === "ssh" || kind === "https-gh")
    .map((kind) => ({ kind, url: kind === "ssh" ? (config.github.ssh_url ?? `git@github.com:${repo}.git`) : `https://github.com/${repo}.git` }));
}

/** The plugin version at a commit, read through the contents API from the first readable version file. null when none reads. */
export async function versionAtCommit({ github, config, sha }) {
  const root = config.plugin.plugin_root;
  for (const file of config.plugin.version_files) {
    const repoPath = root === "." ? file : `${root}/${file}`;
    try {
      const answer = await github.get(`repos/${config.github.repo}/contents/${encodeRef(repoPath)}?ref=${sha}`);
      const text = Buffer.from(String(answer?.content ?? ""), answer?.encoding === "base64" ? "base64" : "utf8").toString("utf8");
      const version = JSON.parse(text)?.version;
      if (typeof version === "string" && version) return version;
    } catch (error) {
      if (error?.code === "github-unreachable") throw error;
    }
  }
  return null;
}

/**
 * Why a comparison could not be made, as { relation, cause, reason }. gh missing or not signed in
 * means GitHub cannot be asked from this machine ("offline" with that cause: skip and tell the owner);
 * GitHub unreachable is "offline"; anything else GitHub refused is "unknown" with its own cause.
 */
export function compareFailure(error) {
  const code = error?.code ?? "error";
  const text = firstLine(error?.message ?? String(error));
  if (code === "github-unreachable") return { relation: "offline", cause: "github-unreachable", reason: text };
  if (code === "gh-missing" || code === "gh-account") return { relation: "offline", cause: code, reason: text };
  return { relation: "unknown", cause: code, reason: text };
}

const asCompareFailure = (error) => {
  if (!(error instanceof KitError)) throw error;
  return compareFailure(error);
};

/**
 * The relation of an installed copy to the newest CI-passed commit.
 * installed: { commit, version, source, digest? }. When `commit` is null and
 * `digest` is given, the commit is discovered by digest (§6.3).
 * -> { relation, cause, installed, target, head, checked, checked_at, reason }
 * cause names why: ci-planned | no-ci-pass | no-digest-match | commit-unknown-to-github |
 * github-unreachable | gh-missing | gh-account | github-not-found | <other KitError code> | null.
 * With github.compare "git" and no `probes.git`, the plugin's cache clone is used (as install does).
 */
export async function compareInstalled({ config, machine = {}, installed = {}, env = process.env, home, probes = {} }) {
  const now = probes.now ?? (() => new Date());
  const account = accountFor(config, machine);
  const github = probes.github ?? createGitHub({ account, env });
  const backend = config.github.compare ?? "api";
  let git = probes.git ?? null;
  if (probes.git === undefined && backend === "git") {
    git = createGit({
      cacheDir: gitCacheDir({ config, env, home }),
      transports: transportsFor(config, machine),
      env,
      token: () => readGhToken({ account, env }),
    });
  }
  const repo = config.github.repo;
  const branch = config.github.branch;
  const base = {
    installed: { commit: installed.commit ?? null, version: installed.version ?? null, source: installed.source ?? "unknown" },
    target: null, head: null, checked: [], checked_at: nowIso(now),
  };
  if (config.ci.status === "planned") return { ...base, relation: "unknown", cause: "ci-planned", reason: "ci-planned" };
  let found;
  try {
    found = await newestPassing({ github, repo, branch, ci: config.ci, maxCommits: config.self_update?.max_commits ?? 10 });
  } catch (error) {
    return { ...base, ...asCompareFailure(error) };
  }
  const out = { ...base, head: found.head, checked: found.checked };
  if (!found.target) return { ...out, relation: "no-ci-pass", cause: "no-ci-pass", reason: `None of the last ${found.checked.length} commits on ${branch} passed CI.` };
  let version = null;
  try { version = await versionAtCommit({ github, config, sha: found.target.sha }); } catch (error) {
    return { ...out, ...asCompareFailure(error) };
  }
  out.target = { sha: found.target.sha, run_id: found.target.verdict.run?.id ?? null, version, verdict: found.target.verdict };
  let commit = out.installed.commit;
  if (!commit && installed.digest) {
    const { root, include, exclude } = config.install.payload;
    try {
      commit = await discoverInstalledCommit({ github, git, repo, branch, digest: installed.digest, root, include, exclude, maxCommits: 50 });
    } catch (error) {
      return { ...out, ...asCompareFailure(error) };
    }
    if (commit) out.installed = { ...out.installed, commit, source: "digest-match" };
  }
  if (!commit) return { ...out, relation: "unknown", cause: "no-digest-match", reason: "The installed copy matches no recent commit on the branch." };
  try {
    const relation = await relate({ github, repo, installed: commit, target: found.target.sha, backend, git });
    if (relation !== "unknown") return { ...out, relation, cause: null, reason: null };
    return backend === "git"
      ? { ...out, relation, cause: "git-compare-failed", reason: `The cache clone could not relate the installed commit ${commit.slice(0, 12)} to ${found.target.sha.slice(0, 12)}.` }
      : { ...out, relation, cause: "commit-unknown-to-github", reason: `GitHub does not know the installed commit ${commit.slice(0, 12)}.` };
  } catch (error) {
    return { ...out, ...asCompareFailure(error) };
  }
}
