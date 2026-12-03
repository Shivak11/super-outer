/**
 * `super-outer tool-check run`: the mechanical half of the tool check in
 * skills/super-outer/references/tool-check.md. It reads the project's
 * dependencies and lock files, looks each public one up on its registry,
 * checks Expo-style version tables, finds skills and MCP servers for the
 * project's packages, confirms those skills still exist in their
 * repositories, reads their safety scans, scans their SKILL.md text for
 * hidden instructions, and prints findings and candidates. The agent then
 * judges fit and writes the Tools block.
 *
 * Network: read-only GET requests to public registries (npm, PyPI, skills.sh,
 * the MCP Registry, GitHub, unpkg), made only when the agent runs this
 * command. The prompt hook never runs it. Requests carry public package and
 * publisher names only; private, local, workspace and git dependencies, and
 * every package behind a private registry or index, are never looked up.
 * Each request has a time limit, the run has a request and time budget, and
 * whatever was not checked is reported as not checked. The owner approved moving
 * these steps into one command on 25 October 2026.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { compareVersions, maxSatisfying, parseRange, parseVersion, pythonSpec, pythonVersion, satisfies, specKind } from "./semver-lite.mjs";
import { TOOL_CHECK_PATH, insideProject, manifestHash, readAliases, readLock, readPythonLock, readStack, readToolCheck } from "./stack-facts.mjs";
import { claudeCodeRoster, readSkillFolder } from "./jev/skill-roster.mjs";

export const LIMITS = Object.freeze({ timeoutMs: 10000, maxRequests: 500, deadlineMs: 90000, concurrency: 6, maxQueries: 10, vetPerQuery: 5, keepPerQuery: 3, mcpPerPublisher: 3 });
export const ANSWERS = Object.freeze(["accepted", "declined", "later"]);
export const LATER_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
const USER_AGENT = "super-outer-tool-check";
const NPM = "https://registry.npmjs.org";
const ABBREVIATED = "application/vnd.npm.install-v1+json";

// Control characters, zero-width and direction marks, Unicode tag characters and the
// supplementary variation selectors, all of which can hide text from a reader.
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]|[\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/gu;
const HIDDEN_TEST = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]|[\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/u;
// Owners, repositories and skill names are used inside URLs and the printed install line.
// A leading dash would turn a name into an option on the install line, so names start with a letter, digit or underscore.
const SAFE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;

// ---------------------------------------------------------------- fetching

/**
 * GET with a time limit, a request budget, a run deadline and a concurrency
 * cap. In tests, `fixturesDir` replays recorded responses keyed by URL, and
 * `recordDir` saves live responses in the same shape.
 */
export function createFetcher({ fixturesDir, recordDir, limits = LIMITS, fetchImpl = globalThis.fetch, now = () => Date.now() } = {}) {
  const started = now();
  const stats = { requests: 0, failed: 0, refused: 0, failures: {} };
  let active = 0;
  const waiting = [];
  const key = (url) => `${createHash("sha256").update(url).digest("hex").slice(0, 20)}.json`;
  const acquire = () => new Promise((resolve) => {
    if (active < limits.concurrency) { active += 1; resolve(); } else waiting.push(resolve);
  });
  const release = () => {
    const next = waiting.shift();
    if (next) next(); else active -= 1;
  };
  const fail = (url, why) => {
    stats.failed += 1;
    let host = "other";
    try { host = new URL(url).hostname; } catch {}
    stats.failures[`${host} ${why}`] = (stats.failures[`${host} ${why}`] ?? 0) + 1;
  };

  async function get(url, { accept = "application/json", json = true, reduce = null } = {}) {
    if (stats.requests >= limits.maxRequests || now() - started > limits.deadlineMs) {
      stats.refused += 1;
      return { status: 0, error: "budget", url };
    }
    stats.requests += 1;
    if (fixturesDir) {
      try {
        const saved = JSON.parse(fs.readFileSync(path.join(fixturesDir, key(url)), "utf8"));
        return finish(url, saved.status, saved.body, json);
      } catch {
        fail(url, "no fixture");
        return { status: 0, error: "no fixture", url };
      }
    }
    await acquire();
    try {
      const headers = { accept, "user-agent": USER_AGENT };
      // A token already set in the environment raises GitHub's limit from 60 to 5,000 requests an hour. It goes to api.github.com only.
      if (url.startsWith("https://api.github.com/") && process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
      const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(limits.timeoutMs) });
      let body = await response.text();
      // Keep only what the check reads, so a 2 MB npm record becomes a few KB in memory and in recordings.
      if (reduce && response.status === 200) {
        try { body = JSON.stringify(reduce(JSON.parse(body))); } catch {}
      }
      if (recordDir) {
        fs.mkdirSync(recordDir, { recursive: true });
        fs.writeFileSync(path.join(recordDir, key(url)), `${JSON.stringify({ url, status: response.status, body })}\n`);
      }
      return finish(url, response.status, body, json);
    } catch (error) {
      const why = error?.name === "TimeoutError" ? "timeout" : "network";
      fail(url, why);
      return { status: 0, error: why, url };
    } finally {
      release();
    }
  }

  function finish(url, status, body, json) {
    if (status !== 200) {
      const error = status === 403 || status === 429 ? "rate limited" : status === 404 ? null : `status ${status}`;
      if (error) fail(url, error);
      return { status, url, ...(error ? { error } : {}) };
    }
    if (!json) return { status, text: body, url };
    try {
      return { status, json: JSON.parse(body), url };
    } catch {
      fail(url, "not json");
      return { status: 0, error: "not json", url };
    }
  }

  return { get, stats, key };
}

// ---------------------------------------------------------------- helpers

/** Hidden characters and newlines removed, and length capped, for any text that came from outside. */
export const clean = (text, max = 160) => String(text ?? "").replace(HIDDEN, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** The GitHub owner and repository of a repository field, only for github.com itself. */
export function ownerOf(value) {
  const text = String(value ?? "").trim();
  const match = text.match(/^(?:git\+)?(?:https?:\/\/|git:\/\/|ssh:\/\/git@)?(?:www\.)?github\.com[/:]([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?(?:[#/?].*)?$/i)
    ?? text.match(/^(?:github:)?([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?(?:#.*)?$/);
  if (!match || !SAFE_NAME.test(match[2])) return null;
  return { owner: match[1].toLowerCase(), repo: match[2].toLowerCase() };
}

const scopeOf = (name) => (name.startsWith("@") ? name.slice(1).split("/")[0].toLowerCase() : null);

const matchesPattern = (name, pattern) => (pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern);

/** The publisher Super-outer's own table names for a package, or null. */
export function knownPublisher(name, aliases) {
  for (const [pattern, owner] of Object.entries(aliases.publishers ?? {})) if (matchesPattern(name, pattern)) return owner;
  return null;
}

const npmUrl = (name) => `${NPM}/${encodeURIComponent(name).replace(/^%40/, "@")}`;

const readText = (file) => {
  try { return fs.readFileSync(file, "utf8"); } catch { return ""; }
};

/** Whether a registry address is npm's own public registry: the address must start with it, not merely contain it. */
export const isPublicNpm = (url) => /^https?:\/\/(registry\.npmjs\.org|registry\.yarnpkg\.com)(\/|$)/i.test(String(url ?? "").trim().replace(/^["']|["']$/g, ""));

const PYTHON_INDEX_ENV = /^(PIP_(EXTRA_)?INDEX_URL|PIP_FIND_LINKS|UV_(EXTRA_)?INDEX_URL|UV_INDEX|UV_DEFAULT_INDEX|UV_FIND_LINKS|POETRY_REPOSITORIES_.+|PDM_PYPI_URL)$/i;

/** Requirement files a requirements file includes with -r or -c, inside the project only. */
function includedRequirements(root, file, seen = new Set()) {
  if (seen.has(file) || seen.size > 20) return seen;
  seen.add(file);
  for (const match of readText(file).replace(/\r\n?/g, "\n").matchAll(/^\s*(?:-r|--requirement|-c|--constraint)\s*=?\s*(\S+)/gm)) {
    const next = path.resolve(path.dirname(file), match[1]);
    if (next.startsWith(`${path.resolve(root)}${path.sep}`)) includedRequirements(root, next, seen);
  }
  return seen;
}

/**
 * What must never be looked up on a public registry: scopes and whole
 * registries pointed elsewhere by .npmrc, .yarnrc, .yarnrc.yml, bunfig.toml
 * (in the project, in each package folder and in the home folder) or by npm
 * and Yarn environment variables; the repository's own package names and
 * scopes; and every Python package when a private index or extra package
 * source is configured in a requirements file (or one it includes), pyproject,
 * uv.toml, pip.conf or the environment.
 */
export function privateNames(root, facts, home = os.homedir(), env = process.env) {
  const scopes = new Set();
  const names = new Set();
  let npmAll = false;
  let pypiAll = false;
  const read = (file) => readText(file).replace(/\r\n?/g, "\n");
  const folders = [...new Set([".", ...Object.keys(facts.manifests).map((file) => path.dirname(file))])].map((dir) => path.join(root, dir));
  const places = [...folders, home];
  for (const dir of places) {
    const npmrc = read(path.join(dir, ".npmrc"));
    for (const match of npmrc.matchAll(/^\s*@([\w.-]+):registry\s*=\s*(\S+)/gm)) if (!isPublicNpm(match[2])) scopes.add(match[1].toLowerCase());
    for (const match of npmrc.matchAll(/^\s*registry\s*=\s*(\S+)/gm)) if (!isPublicNpm(match[1])) npmAll = true;
    // Yarn 1: registry "https://..." and "@scope:registry" "https://...".
    const yarnrc = read(path.join(dir, ".yarnrc"));
    for (const match of yarnrc.matchAll(/^\s*"?@([\w.-]+):registry"?\s+"?([^"\s]+)/gm)) if (!isPublicNpm(match[2])) scopes.add(match[1].toLowerCase());
    for (const match of yarnrc.matchAll(/^\s*"?registry"?\s+"?([^"\s]+)/gm)) if (!isPublicNpm(match[1])) npmAll = true;
    // Yarn 2 and later.
    const yarnYml = read(path.join(dir, ".yarnrc.yml"));
    const server = yarnYml.match(/^npmRegistryServer:\s*["']?([^"'\s]+)/m);
    if (server && !isPublicNpm(server[1])) npmAll = true;
    const yarnScopes = yarnYml.match(/^npmScopes:\n((?:[ \t]+.*\n?)*)/m)?.[1] ?? "";
    for (const match of yarnScopes.matchAll(/^ {2}["']?([\w.-]+)["']?:/gm)) scopes.add(match[1].toLowerCase());
    // Bun: [install] registry, and every scope under [install.scopes].
    const bunfig = read(path.join(dir, dir === home ? ".bunfig.toml" : "bunfig.toml"));
    let section = "";
    for (const line of bunfig.split("\n")) {
      const header = line.match(/^\s*\[\s*([^\]]+?)\s*\]/);
      if (header) { section = header[1]; continue; }
      const entry = line.match(/^\s*["']?([@\w.-]+)["']?\s*=\s*(.+)$/);
      if (!entry) continue;
      const address = entry[2].match(/(?:url\s*=\s*)?["']([^"']+)["']/)?.[1] ?? entry[2];
      if (section === "install" && entry[1] === "registry" && !isPublicNpm(address)) npmAll = true;
      if (section === "install.scopes") scopes.add(entry[1].replace(/^@/, "").toLowerCase());
    }
  }
  for (const [key, value] of Object.entries(env ?? {})) {
    const scoped = key.match(/^npm_config_@([\w.-]+):registry$/i);
    if (scoped && !isPublicNpm(value)) scopes.add(scoped[1].toLowerCase());
    if (/^(npm_config_registry|YARN_REGISTRY|YARN_NPM_REGISTRY_SERVER|BUN_CONFIG_REGISTRY)$/i.test(key) && value && !isPublicNpm(value)) npmAll = true;
    if (/^YARN_NPM_SCOPES$/i.test(key) && value) npmAll = true;
    if (PYTHON_INDEX_ENV.test(key) && value) pypiAll = true;
  }
  for (const relative of Object.keys(facts.manifests)) {
    const base = path.basename(relative);
    const file = path.join(root, relative);
    if (base === "package.json") {
      try {
        const own = JSON.parse(readText(file)).name;
        if (typeof own === "string" && own) {
          names.add(own);
          const scope = scopeOf(own);
          if (scope) scopes.add(scope);
        }
      } catch {}
    }
    if (base === "requirements.txt") {
      for (const included of includedRequirements(root, file)) {
        if (/^\s*(-i|--index-url|--extra-index-url|-f|--find-links)\b/m.test(read(included))) pypiAll = true;
      }
    }
    if (base === "pyproject.toml") {
      const text = read(file);
      if (/^\[\[?tool\.(poetry\.source|uv\.index|pdm\.source)\]?\]/m.test(text)) pypiAll = true;
      const uv = text.match(/^\[tool\.uv\]\n([\s\S]*?)(?=^\[|(?![\s\S]))/m)?.[1] ?? "";
      if (/^\s*(extra-index-url|index-url|index|find-links)\s*=/m.test(uv)) pypiAll = true;
    }
  }
  for (const dir of folders) {
    if (/^\s*(extra-index-url|index-url|find-links|\[\[index\]\])/m.test(read(path.join(dir, "uv.toml")))) pypiAll = true;
  }
  for (const file of [
    path.join(home, ".config", "pip", "pip.conf"), path.join(home, ".pip", "pip.conf"), path.join(home, "Library", "Application Support", "pip", "pip.conf"),
    path.join(root, "pip.conf"), path.join(home, ".config", "uv", "uv.toml"),
  ]) {
    if (/^\s*((extra-)?index-url|find-links|\[\[index\]\])/m.test(read(file))) pypiAll = true;
  }
  return { scopes, names, npmAll, pypiAll };
}

const NEED_WORDS = 5;
const COMMON_NAMES = new Set(["mobile", "server", "client", "frontend", "backend", "docs", "site", "website", "core", "shared", "common", "utils", "app", "apps", "packages", "src"]);

/** The project's own names: its package names and scopes, its folder name and its Git repository name. Need words must not contain them. */
function ownNames(root, priv) {
  const names = new Set([path.basename(path.resolve(root)).toLowerCase()]);
  for (const name of priv.names) {
    names.add(name.toLowerCase());
    names.add(name.toLowerCase().split("/").at(-1));
  }
  for (const scope of priv.scopes) names.add(scope);
  const remote = readText(path.join(root, ".git", "config")).match(/url\s*=\s*\S*?([^/:\s]+?)(?:\.git)?\s*$/m)?.[1];
  if (remote) names.add(remote.toLowerCase());
  // Short or everyday package names such as "web" or "api" would refuse ordinary need words.
  return new Set([...names].filter((name) => name.length >= 4 && !COMMON_NAMES.has(name)));
}

/**
 * Why a `--need` phrase cannot be sent to skills.sh, or null. A need is a
 * generic category such as "realtime collaboration": at most five plain words,
 * and none of them the project's own name.
 */
export function needProblem(need, own = new Set()) {
  const text = String(need ?? "").trim();
  if (!text) return "empty";
  if (!/^[A-Za-z0-9][A-Za-z0-9 -]*$/.test(text)) return "use plain words only, with no slashes, dots, @ or quotes";
  const words = text.toLowerCase().split(/\s+/);
  if (words.length > NEED_WORDS) return `use at most ${NEED_WORDS} words`;
  if (words.some((word) => word.length > 24)) return "a word is longer than 24 letters";
  if (words.some((word) => own.has(word)) || own.has(words.join("-"))) return "it contains the project's own name";
  return null;
}

const isPrivateNpm = (name, priv) => priv.npmAll || priv.names.has(name) || (scopeOf(name) !== null && priv.scopes.has(scopeOf(name)));

/** The parts of npm's compact record the check reads: the tags, the version list and each version's deprecation notice. */
const reduceNpm = (doc) => ({
  name: doc.name,
  "dist-tags": doc["dist-tags"],
  versions: Object.fromEntries(Object.entries(doc.versions ?? {}).map(([version, meta]) => [version, meta?.deprecated ? { deprecated: meta.deprecated } : {}])),
});

// ---------------------------------------------------------------- dependencies

/** Why a request gave nothing usable, in words: a 200 with an empty or unreadable body is not a success. */
const reasonOf = (got) => {
  if (got.error === "budget") return "the run's request limit was used up";
  if (got.error) return got.error;
  return got.status === 200 ? "empty or unreadable response" : `status ${got.status}`;
};

function compare(result, pinned, latest) {
  const a = parseVersion(pinned);
  const b = parseVersion(latest);
  if (!pinned) result.state = "no published version matches the pinned range";
  else if (!a || !b) result.state = "unparseable";
  else if (b.minor >= 20000000 || a.minor >= 20000000 || b.major >= 1990 || a.major >= 1990) result.state = "date-versioned, not compared";
  else if (b.major > a.major) { result.state = "behind"; result.majorsBehind = b.major - a.major; }
  else if (a.major === 0 && b.major === 0 && b.minor > a.minor) { result.state = "behind"; result.zeroMinorBehind = b.minor - a.minor; }
  else result.state = compareVersions(a, b) < 0 ? "current major" : "current";
}

async function checkNpm(dep, ctx) {
  const base = { ecosystem: "npm", name: dep.name, spec: dep.version, dev: Boolean(dep.dev), manifest: dep.manifest };
  const kind = specKind(dep.version);
  if (kind !== "registry") return { ...base, state: kind === "unparseable" ? "unparseable" : `not looked up (${kind})` };
  if (isPrivateNpm(dep.name, ctx.priv)) return { ...base, state: "private, not looked up" };
  if (dep.name.startsWith("@types/")) return { ...base, state: "type definitions follow their package, not compared" };
  const doc = await ctx.fetcher.get(npmUrl(dep.name), { accept: ABBREVIATED, reduce: reduceNpm });
  if (doc.status === 404) return { ...base, state: "not on the public registry, treated as private" };
  if (!doc.json) return { ...base, state: "not checked", reason: reasonOf(doc) };
  const versions = Object.keys(doc.json.versions ?? {});
  const latest = doc.json["dist-tags"]?.latest;
  const lock = ctx.locks.get(path.dirname(dep.manifest));
  // A lock holding two copies of one package is read by the range this manifest asks for.
  const candidates = lock ? [...(lock.all?.get(dep.name) ?? [])] : [];
  let locked = lock?.bySpec?.get(`${dep.name}@${dep.version}`) ?? lock?.get(dep.name) ?? (candidates.length ? maxSatisfying(candidates, dep.version) : null);
  const range = parseRange(dep.version);
  const lockedVersion = parseVersion(locked);
  // A lock that no longer matches package.json is stale: the manifest's range decides.
  let lockMismatch = null;
  if (locked && range && lockedVersion && !satisfies(lockedVersion, range)) { lockMismatch = locked; locked = null; }
  const pinned = locked && doc.json.versions[locked] ? locked : maxSatisfying(versions, dep.version);
  const meta = await ctx.fetcher.get(`${npmUrl(dep.name)}/latest`, { reduce: (m) => ({ repository: m.repository, homepage: m.homepage, dist: { attestations: m.dist?.attestations ? { provenance: Boolean(m.dist.attestations.provenance) } : undefined } }) });
  const repository = typeof meta.json?.repository === "string" ? meta.json.repository : meta.json?.repository?.url;
  const repo = ownerOf(repository);
  const known = knownPublisher(dep.name, ctx.aliases);
  // A publisher is confirmed by Super-outer's own table, or by the package name or scope matching the
  // repository owner. A build record (provenance) alone only proves where a package was built, so a
  // look-alike built from its own repository stays unconfirmed.
  const ownerVerified = Boolean(known) || (Boolean(repo) && (dep.name.toLowerCase() === repo.owner || scopeOf(dep.name) === repo.owner));
  const result = {
    ...base,
    latest: latest ?? null,
    pinned: pinned ?? null,
    lockedFrom: locked && pinned === locked ? "lock file" : null,
    ...(lockMismatch ? { lockMismatch } : {}),
    owner: known ?? repo?.owner ?? null,
    repo: repo ? `${repo.owner}/${repo.repo}` : null,
    ownerVerified,
    provenance: Boolean(meta.json?.dist?.attestations?.provenance),
    versions,
    dist: doc.json["dist-tags"] ?? {},
  };
  if (!result.owner) result.ownerNote = meta.json ? "no GitHub repository listed" : "repository not readable";
  const deprecatedPinned = pinned ? doc.json.versions[pinned]?.deprecated : null;
  const deprecatedLatest = latest ? doc.json.versions[latest]?.deprecated : null;
  if (deprecatedLatest) result.deprecated = clean(deprecatedLatest, 200);
  else if (deprecatedPinned) result.deprecatedPinned = clean(deprecatedPinned, 200);
  compare(result, pinned, latest);
  return result;
}

const pyName = (name) => String(name).toLowerCase().replace(/[-_.]+/g, "-");
const asText = (v) => `${v.major}.${v.minor}.${v.patch}${v.pre ? `-${v.pre}` : ""}`;

async function checkPypi(dep, ctx) {
  const base = { ecosystem: "pypi", name: dep.name, spec: dep.version, dev: Boolean(dep.dev), manifest: dep.manifest };
  if (ctx.priv.pypiAll) return { ...base, state: "private index configured, not looked up" };
  if (/^\{/.test(dep.version)) return { ...base, state: "not looked up (from Git, a local path or a private source)" };
  if (/@|:\/\//.test(dep.version)) return { ...base, state: "not looked up (direct reference)" };
  const doc = await ctx.fetcher.get(`https://pypi.org/pypi/${encodeURIComponent(dep.name)}/json`, { reduce: (d) => ({ info: { name: d.info?.name, version: d.info?.version, project_urls: d.info?.project_urls, home_page: d.info?.home_page, classifiers: d.info?.classifiers } }) });
  if (doc.status === 404) return { ...base, state: "not on the public registry, treated as private" };
  if (!doc.json?.info) return { ...base, state: "not checked", reason: reasonOf(doc) };
  const info = doc.json.info;
  const urls = info.project_urls ?? {};
  const repo = ownerOf(urls.Source ?? urls.Repository ?? urls["Source Code"] ?? urls.Homepage ?? info.home_page);
  const known = knownPublisher(dep.name, ctx.aliases);
  const result = { ...base, latest: info.version, owner: known ?? repo?.owner ?? null, repo: repo ? `${repo.owner}/${repo.repo}` : null, ownerVerified: Boolean(known) || (Boolean(repo) && dep.name.toLowerCase() === repo.owner) };
  if (/inactive|deprecated/i.test((info.classifiers ?? []).join(" "))) result.deprecated = "marked inactive or deprecated on PyPI";
  const latest = pythonVersion(info.version);
  const locked = ctx.pyLocks.get(path.dirname(dep.manifest))?.get(pyName(dep.name));
  const spec = pythonSpec(dep.version);
  const exact = locked ?? spec.exact;
  if (exact) {
    const release = await ctx.fetcher.get(`https://pypi.org/pypi/${encodeURIComponent(dep.name)}/${encodeURIComponent(exact)}/json`, { reduce: (d) => ({ info: { yanked: d.info?.yanked, yanked_reason: d.info?.yanked_reason } }) });
    if (release.json?.info?.yanked) result.deprecatedPinned = `version ${clean(exact, 30)} was withdrawn (yanked)${release.json.info.yanked_reason ? `: ${clean(release.json.info.yanked_reason, 120)}` : ""}`;
    result.pinned = clean(exact, 30);
    if (locked) result.lockedFrom = "lock file";
    const pinned = pythonVersion(exact);
    if (!pinned || !latest) result.state = "unparseable";
    else compare(result, asText(pinned), asText(latest));
    return result;
  }
  if (spec.kind === "none") { result.state = "unpinned"; return result; }
  if (spec.kind === "minimum") { result.state = `minimum version only (${clean(dep.version, 30)}), not compared`; return result; }
  if (spec.kind === "capped") {
    // An upper bound such as <10 allows major 9 at most; a bound such as <10.2 still allows major 10.
    const top = spec.upper.minor === 0 && spec.upper.patch === 0 && !spec.upper.inclusive ? spec.upper.major - 1 : spec.upper.major;
    result.pinned = clean(dep.version, 30);
    result.capped = true;
    if (!latest) result.state = "unparseable";
    else if (latest.major > top) { result.state = "behind"; result.majorsBehind = latest.major - top; }
    else result.state = "current major";
    return result;
  }
  // exact with a wildcard (==2.0.*) or compatible (~=2.8, ^1.2): compare from the version it starts at.
  result.pinned = `${spec.base.major}.${spec.base.minor}.${spec.base.patch}`;
  if (spec.kind === "wildcard") result.pinned = clean(dep.version.replace(/^==\s*/, ""), 30);
  if (!latest) result.state = "unparseable";
  else if (spec.majorOnly) {
    if (latest.major > spec.base.major) { result.state = "behind"; result.majorsBehind = latest.major - spec.base.major; } else result.state = "current major";
  } else compare(result, asText({ ...spec.base, pre: null }), asText(latest));
  return result;
}

/** Expo-style frameworks: compare their peers with the framework's own version table for the pinned and the next SDK. */
async function checkFramework(name, entry, dep, all, ctx) {
  if (!entry.versionTable || !dep?.pinned || !dep.latest) return null;
  const pinned = parseVersion(dep.pinned);
  const latest = parseVersion(dep.latest);
  if (!pinned || !latest) return null;
  const nextMajor = pinned.major + 1;
  const next = latest.major > pinned.major ? (dep.dist[`sdk-${nextMajor}`] ?? maxSatisfying(dep.versions, `^${nextMajor}.0.0`)) : null;
  const table = async (version) => {
    if (!version) return null;
    const got = await ctx.fetcher.get(entry.versionTable.replace("{version}", encodeURIComponent(version)));
    return got.json && typeof got.json === "object" && !Array.isArray(got.json) ? got.json : null;
  };
  const [pinnedTable, nextTable, latestTable] = await Promise.all([table(dep.pinned), table(next), latest.major > pinned.major ? table(dep.latest) : null]);
  const managed = new Set(Object.keys(pinnedTable ?? {}));
  const peers = all.filter((other) => other.ecosystem === "npm" && other.manifest === dep.manifest && managed.has(other.name));
  const mismatched = [];
  for (const peer of peers) {
    const expected = String(pinnedTable[peer.name]);
    const range = parseRange(expected);
    const version = parseVersion(peer.pinned);
    if (range && version && !satisfies(version, range)) {
      const wanted = parseVersion(expected.replace(/^[~^>=<\s]+/, ""));
      mismatched.push({ name: peer.name, pinned: peer.pinned, expected: clean(expected, 40), major: Boolean(wanted) && (wanted.major !== version.major || (version.major === 0 && wanted.minor !== version.minor)) });
    }
    peer.managedBy = name;
  }
  const removedNext = nextTable ? peers.filter((peer) => !(peer.name in nextTable)).map((peer) => peer.name) : [];
  const removedLatest = latestTable ? peers.filter((peer) => !(peer.name in latestTable)).map((peer) => peer.name) : [];
  return {
    framework: name,
    manifest: dep.manifest,
    pinned: dep.pinned,
    latest: dep.latest,
    next,
    oneAtATime: Boolean(entry.upgradeOneAtATime),
    guide: entry.upgradeGuide ?? null,
    check: entry.check ?? null,
    tableRead: Boolean(pinnedTable),
    managed: peers.map((peer) => peer.name),
    mismatched,
    removedNext,
    removedLatest,
  };
}

// ---------------------------------------------------------------- installed skills

/** Installed skills with their source repository where the host records one. */
export function installedSkills(home = os.homedir()) {
  const out = [];
  let lock = {};
  try { lock = JSON.parse(fs.readFileSync(path.join(home, ".agents", ".skill-lock.json"), "utf8")).skills ?? {}; } catch {}
  for (const skill of readSkillFolder(path.join(home, ".agents", "skills"))) {
    out.push({ name: skill.name, source: typeof lock[skill.name]?.source === "string" ? lock[skill.name].source.toLowerCase() : null });
  }
  for (const skill of readSkillFolder(path.join(home, ".codex", "skills"))) out.push({ name: skill.name, source: null });
  try {
    for (const skill of claudeCodeRoster(home)) out.push({ name: skill.name, source: null });
  } catch {}
  return out;
}

const installedFor = (installed, owner, skillId) => installed.find((skill) => (skill.source?.split("/")[0] === owner && (skill.name === skillId || skill.name.endsWith(`:${skillId}`))) || skill.name === `${owner}:${skillId}`);

// ---------------------------------------------------------------- skills

export const SCAN_MAX = 500000;

// Download commands, then a pipe into a shell or interpreter (through sudo, env or a full path), a
// download saved to a file and run, a decoded block piped into a shell, or PowerShell's iwr | iex.
const FETCH = String.raw`(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|fetch)`;
const SHELL = String.raw`(?:sudo\s+(?:-\S+\s+)*)?(?:env\s+(?:-\S+\s+)*)?(?:\S*/)?(?:(?:ba|z|da|fi|k|c|tc)?sh|python[0-9.]*|node|perl|ruby|php|iex|invoke-expression|pwsh|powershell)\b`;
const RUNS_DOWNLOAD = [
  new RegExp(String.raw`\b${FETCH}\b[^\n]*\|\s*${SHELL}`, "i"),
  new RegExp(String.raw`<\(\s*${FETCH}\b|\$\(\s*${FETCH}\b|\b(?:eval|source)\s+["']?\$\(`, "i"),
  new RegExp(String.raw`\b${FETCH}\b[^\n]*(?:\s-o\s*|\s-O\s+|--output[=\s]+|>\s*)(?:\S*/)?([\w.-]+)[^\n]*(?:&&|;|\n)\s*(?:${SHELL}\s+(?:\S*/)?\1\b|chmod\s+\+x\s+(?:\S*/)?\1\b|\.\/\1\b)`, "i"),
  new RegExp(String.raw`\bbase64\s+(?:-d|-D|--decode)\b[^\n]*\|\s*${SHELL}`, "i"),
];

/** Signs of instructions hidden in a SKILL.md. Flags block a recommendation; notes ask the agent to read that part first. */
export function scanSkillText(input) {
  const flags = [];
  const notes = [];
  // A line ending in a backslash continues on the next line, so a pipe split across lines is read as one.
  const text = String(input ?? "").replace(/\\\r?\n[ \t]*/g, " ");
  if (text.length > SCAN_MAX) flags.push(`longer than ${SCAN_MAX.toLocaleString("en-US")} characters, too long to scan`);
  if (HIDDEN_TEST.test(text)) flags.push("hidden or direction-changing characters");
  if (RUNS_DOWNLOAD.some((pattern) => pattern.test(text))) flags.push("downloads and runs a script");
  if (/\b(ignore|disregard|forget) (all |any )?(previous|prior|above|earlier) (instructions|rules|guidance)/i.test(text)) flags.push("tells the agent to ignore its instructions");
  const comments = [...text.matchAll(/<!--([\s\S]*?)-->/g)].map((m) => clean(m[1], 120)).filter(Boolean);
  if (comments.length) notes.push(`HTML comment: "${comments[0]}"${comments.length > 1 ? ` and ${comments.length - 1} more` : ""}`);
  if (/[A-Za-z0-9+/=]{200,}/.test(text)) notes.push("long encoded block");
  const domains = [...new Set([...text.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map((m) => m[1].toLowerCase()))];
  return { flags, notes, domains: domains.slice(0, 12) };
}

/** Whether every scanner passed; anything else holds, and no scan at all drops. */
export function auditVerdict(audits) {
  if (!Array.isArray(audits) || audits.length === 0) return "drop: not audited";
  const name = (list) => list.map((audit) => `${clean(audit.provider, 30)} ${clean(audit.status, 20)}`).join(", ");
  // Owner decision, 25 October 2026: too much caution defeats the purpose. A failed scan holds the
  // skill; a warning, or a scan that did not finish, shows it with a note naming the scanner.
  const failed = audits.filter((audit) => /^fail/i.test(String(audit?.status ?? "")));
  if (failed.length) return `hold: ${name(failed)}`;
  const other = audits.filter((audit) => audit?.status !== "pass");
  return other.length ? `warn: ${name(other)}` : "pass";
}

const auditShowable = (audit) => /^(pass|warn|not scanned yet)/.test(audit ?? "");

const TREE_CACHE_HOURS = 24;

function readTreeCache(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {}; }
}

/** The skill folders in a repository with how many files each holds, from a 24-hour local cache or GitHub. */
async function repoSkills(owner, repo, ctx) {
  const key = `${owner}/${repo}`;
  if (ctx.trees.has(key)) return ctx.trees.get(key);
  const cached = ctx.treeCache?.[key];
  if (cached?.value?.skills && Date.now() - Date.parse(cached.at) < TREE_CACHE_HOURS * 3600 * 1000) {
    ctx.trees.set(key, cached.value);
    return cached.value;
  }
  const got = await ctx.fetcher.get(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/HEAD?recursive=1`, {
    reduce: (j) => {
      const blobs = (j.tree ?? []).filter((item) => item.type === "blob").map((item) => item.path);
      const dirs = blobs.filter((p) => p.endsWith("/SKILL.md")).map((p) => p.slice(0, -"/SKILL.md".length));
      return { truncated: j.truncated, skills: Object.fromEntries(dirs.map((dir) => [dir, blobs.filter((p) => p.startsWith(`${dir}/`)).length])) };
    },
  });
  const value = got.json?.skills && typeof got.json.skills === "object" && !Array.isArray(got.json.skills) ? { skills: got.json.skills, truncated: Boolean(got.json.truncated) } : { error: got.error === "rate limited" ? "GitHub request limit reached; set GITHUB_TOKEN or try in an hour" : got.status === 404 ? "repository not found" : reasonOf(got) };
  ctx.trees.set(key, value);
  if (value.skills && ctx.treeCacheFile) {
    ctx.treeCache[key] = { at: new Date().toISOString(), value };
    try {
      fs.mkdirSync(path.dirname(ctx.treeCacheFile), { recursive: true });
      fs.writeFileSync(ctx.treeCacheFile, JSON.stringify(ctx.treeCache));
    } catch {}
  }
  return value;
}

const stems = (name) => new Set(name.toLowerCase().split(/[-_.]/).filter(Boolean).map((word) => (word.length > 4 ? word.replace(/(ing|ed|es|s|e)$/, "") : word)));

/** Another skill folder in the same repository whose name has the same word stems, such as expo-upgrade for upgrading-expo. */
function renamedTo(skillId, dirs) {
  const wanted = stems(skillId);
  return dirs.map((dir) => dir.split("/").at(-1)).find((name) => {
    if (name === skillId) return false;
    const have = stems(name);
    return have.size === wanted.size && [...wanted].every((word) => have.has(word));
  }) ?? null;
}

async function skillSearch(query, ctx) {
  const url = `https://skills.sh/api/search?q=${encodeURIComponent(query.q)}${query.owner ? `&owner=${encodeURIComponent(query.owner)}` : ""}&limit=20`;
  const got = await ctx.fetcher.get(url);
  if (!Array.isArray(got.json?.skills)) return { ...query, error: reasonOf(got), items: [] };
  const items = [];
  let rejected = 0;
  for (const row of got.json.skills.slice(0, 20)) {
    const [rowOwner, rowRepo, extra] = String(row.source ?? "").toLowerCase().split("/");
    const skillId = String(row.skillId ?? row.name ?? "");
    if (extra !== undefined || !SAFE_NAME.test(rowOwner ?? "") || !SAFE_NAME.test(rowRepo ?? "") || !SAFE_NAME.test(skillId)) { rejected += 1; continue; }
    items.push({
      owner: rowOwner,
      repo: rowRepo,
      skillId,
      installs: Number(row.installs) || 0,
      vendor: Boolean(query.trusted) && rowOwner === query.owner,
      ...(query.named && !query.trusted && rowOwner === query.owner ? { namedPublisher: true } : {}),
      query: query.q,
    });
  }
  return { ...query, items, rejected };
}

const TRUST_ORDER = { vendor: 0, established: 1, "named publisher": 1, "small author": 2 };
const trustRank = (skill) => TRUST_ORDER[skill.trust.split(/[,(]/)[0].trim()] ?? 9;

/** How many of a need's words (by stem) appear in a skill's name, repository and description. */
const fitScore = (need, skill) => {
  const have = new Set([...stems(`${skill.skillId} ${skill.repo}`.replace(/\s+/g, "-")), ...stems(String(skill.description ?? "").replace(/[^A-Za-z0-9]+/g, "-"))]);
  return [...stems(need.replace(/\s+/g, "-"))].filter((word) => have.has(word)).length;
};

/** Whether a skill's folder still exists in its repository, from the repository listing (one request per repository, cached). */
async function existence(item, ctx) {
  const out = {};
  const tree = await repoSkills(item.owner, item.repo, ctx);
  const dirs = tree?.skills ? Object.keys(tree.skills) : [];
  const matches = dirs.filter((dir) => dir.split("/").at(-1) === item.skillId);
  if (!tree?.skills) out.exists = `not checked (${tree?.error ?? "no listing"})`;
  else if (matches.length > 1) out.exists = `ambiguous (${matches.length} folders named ${item.skillId})`;
  else if (!matches.length) {
    out.exists = tree.truncated ? "not found (repository listing truncated)" : "gone from the repository";
    const renamed = tree.truncated ? null : renamedTo(item.skillId, dirs);
    if (renamed) out.renamedTo = renamed;
  } else {
    out.exists = "yes";
    out.file = `${matches[0]}/SKILL.md`;
    out.otherFiles = Math.max(0, (tree.skills[matches[0]] ?? 1) - 1);
    if (tree.truncated) out.listingTruncated = true;
  }
  return out;
}

/** A skill that is gone, renamed or ambiguous, reported without reading its scans. */
function missingSkill(item, found, ctx) {
  const out = { ...item, id: `skill:${item.owner}/${item.repo}/${item.skillId}`, ...found, audit: "not read (the skill is not in its repository)" };
  out.installed = Boolean(installedFor(ctx.installed, item.owner, item.skillId));
  out.trust = "not shown";
  return out;
}

async function vetSkill(item, ctx, found) {
  const out = { ...item, id: `skill:${item.owner}/${item.repo}/${item.skillId}`, ...(found ?? await existence(item, ctx)) };
  const audit = await ctx.fetcher.get(`https://skills.sh/api/v1/skills/audit/${encodeURIComponent(item.owner)}/${encodeURIComponent(item.repo)}/${encodeURIComponent(item.skillId)}`);
  // The vendor's own skill that skills.sh has not scanned yet is still shown, with a note; anyone else's is dropped.
  out.audit = audit.status === 404 ? (item.vendor ? "not scanned yet" : "drop: not audited") : audit.json ? auditVerdict(audit.json.audits) : `not checked (${reasonOf(audit)})`;
  const dates = (audit.json?.audits ?? []).map((a) => Date.parse(a?.auditedAt)).filter(Number.isFinite);
  if (dates.length) out.auditedAt = new Date(Math.max(...dates)).toISOString().slice(0, 10);
  if (out.exists === "yes" && auditShowable(out.audit)) {
    const raw = await ctx.fetcher.get(`https://raw.githubusercontent.com/${encodeURIComponent(item.owner)}/${encodeURIComponent(item.repo)}/HEAD/${out.file.split("/").map(encodeURIComponent).join("/")}`, { json: false, accept: "text/plain" });
    if (raw.text) {
      out.rawUrl = raw.url;
      Object.assign(out, scanSkillText(raw.text));
      out.description = clean((raw.text.match(/^description:\s*(.+)$/m) ?? [])[1], 300) || null;
      if (out.otherFiles > 0) out.notes.push(`${out.otherFiles} other file${out.otherFiles === 1 ? "" : "s"} in the skill not scanned`);
      if (out.audit.startsWith("warn")) out.notes.push(`a safety scanner warned (${out.audit.slice(6)}); read the skill before recommending it`);
      if (out.audit === "not scanned yet") out.notes.push("skills.sh has not scanned this skill yet; read it before recommending it");
      if (out.listingTruncated) out.notes.push("GitHub listed only part of the repository, so another folder with this name may exist");
    } else out.scan = `not read (${reasonOf(raw)})`;
  }
  out.installed = Boolean(installedFor(ctx.installed, item.owner, item.skillId));
  out.trust = trustLevel(out);
  if (out.trust !== "not shown" && !out.trust.startsWith("not shown")) {
    const cli = ctx.aliases.skillsCli;
    if (cli?.install) out.install = cli.install.replace("{version}", cli.version).replace("{owner}", item.owner).replace("{repo}", item.repo).replace("{skill}", item.skillId);
  }
  return out;
}

// A SKILL.md in a hidden folder of the vendor's own codebase (.claude/skills, .agents/skills) is
// tooling for the vendor's engineers working on that codebase, such as react/react's extract-errors.
const CONTRIBUTOR_PATH = /(^|\/)\.(claude|agents|cursor|codex|github)\//;

function trustLevel(item) {
  if (item.exists !== "yes" || !auditShowable(item.audit) || !item.rawUrl || (item.flags?.length ?? 0) > 0) return "not shown";
  if (CONTRIBUTOR_PATH.test(item.file ?? "")) return "not shown: the vendor's own contributor tooling";
  const level = item.vendor ? "vendor" : item.namedPublisher ? "named publisher (confirm on the vendor's docs page that this GitHub account is theirs)" : item.installs >= 1000 ? "established" : "small author";
  return item.notes?.length ? `${level}, read the noted part first` : level;
}

// ---------------------------------------------------------------- MCP servers

/**
 * Whether an MCP Registry name is the publisher's own. `official`: under
 * `io.github.<owner>` (GitHub-verified) or under one of the vendor's domains
 * from Super-outer's own table. `unconfirmed`: `<tld>.<owner>` with no table
 * entry, which the agent confirms on the vendor's own docs page. A name under
 * a shared hosting domain such as `app.vercel` never counts.
 */
export function mcpOwnership(name, owner, { domains = [], sharedHosts = [], aliasNames = [] } = {}) {
  const labels = String(name ?? "").split("/")[0].toLowerCase().split(".");
  const wanted = [String(owner ?? "").toLowerCase(), ...aliasNames.map((alias) => alias.toLowerCase())].filter(Boolean);
  if (!wanted.length || labels.length < 2) return "other";
  if (sharedHosts.includes(`${labels[0]}.${labels[1]}`)) return "other";
  // Only the exact account counts: io.github.expo is Expo's account, io.github.expo.extra is not.
  if (labels[0] === "io" && labels[1] === "github") return labels.length === 3 && wanted.includes(labels[2]) ? "official" : "other";
  // A host name under the vendor's own domain needs control of that domain's DNS, so it counts
  // (Cloudflare's own server is com.cloudflare.mcp). Domains that give customers their own host names
  // are listed as shared hosts and never count.
  if (domains.includes(`${labels[1]}.${labels[0]}`)) return "official";
  return labels.length === 2 && wanted.includes(labels[1]) ? "unconfirmed" : "other";
}

async function mcpCandidates(owner, ctx) {
  const domains = ctx.aliases.domains?.[owner] ?? [];
  const aliasNames = (ctx.aliases.mcpNames?.[owner] ?? []).map((term) => term.replace(/^io\.github\./, ""));
  const terms = [...new Set([owner, ...(ctx.aliases.mcpNames?.[owner] ?? []), ...domains.map((domain) => `${domain.split(".").reverse().join(".")}`)])];
  const results = await Promise.all(terms.map((term) => ctx.fetcher.get(`https://registry.modelcontextprotocol.io/v0.1/servers?search=${encodeURIComponent(term)}&version=latest&limit=100`)));
  const failed = results.filter((got) => !Array.isArray(got.json?.servers));
  if (failed.length === results.length) return { owner, error: reasonOf(failed[0]), items: [] };
  const byName = new Map();
  let deprecated = 0;
  let empty = 0;
  for (const got of results) {
    for (const entry of got.json?.servers ?? []) {
      const server = entry?.server ?? entry;
      const ownership = mcpOwnership(server?.name, owner, { domains, sharedHosts: ctx.aliases.sharedHosts ?? [], aliasNames });
      if (ownership === "other" || byName.has(server.name)) continue;
      const status = entry?._meta?.["io.modelcontextprotocol.registry/official"]?.status;
      if (status && status !== "active") { deprecated += 1; continue; }
      const remotes = server.remotes ?? [];
      const packages = server.packages ?? [];
      if (!remotes.length && !packages.length) { empty += 1; continue; }
      const remote = remotes.find((r) => r.type === "streamable-http") ?? remotes[0];
      byName.set(server.name, {
        id: `mcp:${clean(server.name, 120)}`,
        name: clean(server.name, 120),
        version: clean(server.version, 30),
        ownership,
        transport: remote ? clean(remote.type, 30) : clean(packages[0].registryType ?? "package", 30),
        url: remote ? clean(remote.url, 200) : null,
        urlNeedsValue: Boolean(remote && /\{[^}]+\}/.test(remote.url ?? "")),
        remotes: remotes.length,
      });
    }
  }
  // Official first, then servers the vendor hosts (an address to connect to), then names that carry the vendor's own name.
  const named = (item) => Number(!item.name.split("/").slice(1).join("/").includes(owner));
  const items = [...byName.values()].sort((a, b) => Number(a.ownership !== "official") - Number(b.ownership !== "official") || Number(!a.url) - Number(!b.url) || named(a) - named(b));
  const rest = items.slice(LIMITS.mcpPerPublisher);
  return { owner, items: items.slice(0, LIMITS.mcpPerPublisher), more: rest.length, moreNames: rest.slice(0, 6).map((item) => item.name), deprecated, empty, truncated: results.some((got) => Boolean(got.json?.metadata?.nextCursor)) };
}

// ---------------------------------------------------------------- run

/** Runs the mechanical tool check for `root` and returns a plain-data result. */
export async function runToolCheck({ root, needs = [], extraPublishers = [], fetcher = createFetcher(), home = os.homedir(), aliases = readAliases(), now = new Date(), env = process.env, treeCacheFile = path.join(home, ".local", "share", "super-outer", "tool-check-trees.json") } = {}) {
  const facts = readStack(root, { aliases });
  const priv = privateNames(root, facts, home, env);
  const packageDirs = Object.keys(facts.manifests).map((file) => path.dirname(file));
  const locks = new Map(Object.keys(facts.manifests).filter((file) => path.basename(file) === "package.json").map((file) => [path.dirname(file), readLock(path.join(root, path.dirname(file)), root)]));
  for (const lock of locks.values()) for (const name of lock.privateNames ?? []) priv.names.add(name);
  const pyLocks = new Map([...new Set(packageDirs)].map((dir) => [dir, readPythonLock(path.join(root, dir))]));
  const ctx = { fetcher, aliases, priv, locks, pyLocks, trees: new Map(), installed: installedSkills(home), treeCacheFile, treeCache: treeCacheFile ? readTreeCache(treeCacheFile) : {} };
  const deps = [];
  for (const [manifest, entries] of Object.entries(facts.manifests)) {
    for (const dep of entries) deps.push({ ...dep, manifest });
  }
  // Runtime packages go first, so a request limit reached on a large project falls on build tools.
  deps.sort((a, b) => Number(Boolean(a.dev)) - Number(Boolean(b.dev)));
  const checked = await Promise.all(deps.map((dep) => {
    const file = path.basename(dep.manifest);
    if (file === "package.json") return checkNpm(dep, ctx);
    if (file === "requirements.txt" || file === "pyproject.toml") return checkPypi(dep, ctx);
    return { ecosystem: file, name: dep.name, spec: dep.version, manifest: dep.manifest, state: "not checked by this command" };
  }));

  const frameworks = [];
  for (const [name, entry] of Object.entries(aliases.frameworks ?? {})) {
    for (const dep of checked.filter((item) => item.name === name && item.ecosystem === "npm")) {
      const result = await checkFramework(name, entry, dep, checked, ctx);
      if (result) frameworks.push(result);
    }
  }
  const manyManifests = Object.keys(facts.manifests).length > 1;
  const findings = buildFindings(checked, frameworks, manyManifests);

  // Publishers confirmed by the project itself: a platform file, Super-outer's own table, or a package
  // whose name matches its repository owner. A publisher the agent names with --publisher is searched
  // but not trusted unless it is one of these.
  const platformOwners = Object.entries(aliases.platformFiles ?? {}).filter(([file]) => facts.config.includes(file)).map(([, owner]) => owner);
  const confirmed = new Set([...platformOwners, ...checked.filter((dep) => dep.ownerVerified && dep.owner && !dep.deprecated).map((dep) => dep.owner)]);
  const named = extraPublishers.map((value) => String(value).toLowerCase()).filter((value) => SAFE_NAME.test(value));

  // Skill searches, most relevant first: each upgraded framework's upgrade skill, the platform the project
  // runs on, runtime packages with findings, then other runtime packages, then vendors the agent found on
  // the web (--publisher) and the task's needs. A package is searched by its own name, filtered to its
  // publisher, so a publisher's unrelated repositories stay out. Build tools are never searched: a finding
  // about TypeScript says nothing about what the product needs.
  const queries = [];
  const add = (query) => {
    if (!query.q || queries.some((other) => other.q === query.q && other.owner === query.owner)) return;
    queries.push(query);
  };
  for (const fw of frameworks) {
    const dep = checked.find((item) => item.name === fw.framework && item.manifest === fw.manifest);
    if (dep?.owner && findings.some((finding) => finding.kind === "upgrade" && finding.name === fw.framework)) add({ q: `${fw.framework} upgrade`, owner: dep.owner, trusted: dep.ownerVerified });
  }
  for (const owner of platformOwners) add({ q: owner, owner, trusted: true });
  const searchName = (dep) => scopeOf(dep.name) ?? dep.name;
  // A build tool from the platform's own vendor is the platform's tool (wrangler for a Worker), and its
  // name finds the vendor's skills for that platform, which a search by the vendor's name ranks lower.
  for (const dep of checked.filter((d) => d.dev && d.owner && platformOwners.includes(d.owner) && !scopeOf(d.name) && (d.state === "behind" || d.state?.startsWith("current")))) add({ q: dep.name, owner: dep.owner, trusted: true });
  const withFindings = new Set(findings.map((finding) => finding.name));
  const looked = checked.filter((dep) => dep.owner && !dep.dev && !dep.deprecated && !dep.managedBy && (dep.state === "behind" || dep.state?.startsWith("current")));
  for (const dep of looked.filter((d) => withFindings.has(d.name))) add({ q: searchName(dep), owner: dep.owner, trusted: dep.ownerVerified });
  for (const dep of looked.filter((d) => !withFindings.has(d.name))) add({ q: searchName(dep), owner: dep.owner, trusted: dep.ownerVerified });
  for (const owner of named) add({ q: owner, owner, trusted: confirmed.has(owner), named: true });
  const own = ownNames(root, priv);
  const needsRefused = [];
  for (const need of needs.slice(0, 4)) {
    const problem = needProblem(need, own);
    if (problem) needsRefused.push({ need: clean(need, 60), problem });
    else add({ q: need.trim().replace(/\s+/g, " "), owner: null, trusted: false, need: true });
  }
  const chosen = [...queries.filter((q) => q.named || q.need), ...queries.filter((q) => !q.named && !q.need)].slice(0, LIMITS.maxQueries);

  const searches = await Promise.all(chosen.map((query) => skillSearch(query, ctx)));
  const seen = new Set();
  const key = (item) => `${item.owner}/${item.repo}/${item.skillId}`;
  const skills = [];
  const searchReport = [];
  for (const search of searches) {
    // Walk down the results in batches: check each still exists (gone names take no place), vet the ones
    // that do, and stop once keepPerQuery passed every check or twice vetPerQuery results were looked at.
    const pool = search.items.filter((item) => !seen.has(key(item)));
    const vetted = [];
    const missing = [];
    let next = 0;
    while (vetted.filter((skill) => !skill.trust.startsWith("not shown")).length < LIMITS.keepPerQuery && next < pool.length && next < LIMITS.vetPerQuery * 2) {
      const batch = pool.slice(next, next + LIMITS.vetPerQuery);
      next += batch.length;
      const found = await Promise.all(batch.map((item) => existence(item, ctx)));
      const present = [];
      batch.forEach((item, index) => (/^(yes|not checked)/.test(found[index].exists) ? present : missing).push([item, found[index]]));
      vetted.push(...await Promise.all(present.map(([item, exists]) => vetSkill(item, ctx, exists))));
    }
    pool.slice(0, next).forEach((item) => seen.add(key(item)));
    if (search.need) for (const skill of vetted) skill.fit = fitScore(search.q, skill);
    // For a need, how well the skill matches the words comes before trust; for a package, trust comes first.
    const order = (a, b) => (search.need ? (b.fit ?? 0) - (a.fit ?? 0) : 0) || trustRank(a) - trustRank(b) || b.installs - a.installs;
    const shown = vetted.filter((skill) => !skill.trust.startsWith("not shown")).sort(order).slice(0, LIMITS.keepPerQuery);
    const hidden = [...vetted.filter((skill) => !shown.includes(skill)), ...missing.map(([item, found]) => missingSkill(item, found, ctx))];
    skills.push(...shown, ...hidden.map((skill) => ({ ...skill, hiddenReason: true })));
    searchReport.push({ q: search.q, owner: search.owner ?? null, need: Boolean(search.need), error: search.error ?? null, found: search.items.length, rejected: search.rejected ?? 0, shown: shown.length, hidden: hidden.length });
  }

  const publisherOwners = [...new Set([...platformOwners, ...confirmed, ...named])].slice(0, 8);
  const mcp = await Promise.all(publisherOwners.map(async (owner) => ({ ...(await mcpCandidates(owner, ctx)), ...(confirmed.has(owner) ? {} : { namedOnly: true }) })));

  return {
    schema_version: "3.1.0",
    checked_at: now.toISOString(),
    manifest_hash: manifestHash(root),
    stack: Object.fromEntries(Object.entries(facts.manifests).map(([file, entries]) => [file, entries.map((dep) => (dep.version ? `${dep.name}@${dep.version}` : dep.name))])),
    config: facts.config,
    unread: [...facts.unread, ...facts.deeper],
    samples: facts.samples ?? [],
    publishers: publisherOwners,
    named,
    needsRefused,
    locks: [...locks].filter(([, lock]) => lock.from).map(([dir, lock]) => ({ dir, from: lock.from })),
    dependencies: checked.map(({ versions, dist, ...rest }) => rest),
    frameworks,
    findings,
    skills,
    searches: searchReport,
    mcp,
    installed: ctx.installed.filter((skill) => publisherOwners.some((owner) => skill.source?.startsWith(`${owner}/`))).map((skill) => `${skill.source}:${skill.name}`),
    budget: { requests: fetcher.stats.requests, failed: fetcher.stats.failed, refused: fetcher.stats.refused, failures: fetcher.stats.failures ?? {}, limit: LIMITS.maxRequests },
  };
}

// ---------------------------------------------------------------- version facts

export const VERSION_FACTS_MAX = 60;

/**
 * For each npm package the project itself declares: the version installed, the
 * latest on the public registry, and the newest stable release in the installed
 * major line. An investigation of a failure on an older stack quotes these
 * lines; it used to depend on how well the assistant searched. A private
 * package's name is never sent, and a failed lookup is reported as that.
 */
export async function versionFacts({ root, fetcher = createFetcher(), home = os.homedir(), aliases = readAliases(), env = process.env } = {}) {
  const facts = readStack(root, { aliases });
  const priv = privateNames(root, facts, home, env);
  const packages = [];
  let reached = false;
  const jobs = [];
  for (const [manifest, entries] of Object.entries(facts.manifests)) {
    if (path.basename(manifest) !== "package.json") continue;
    const dir = path.dirname(manifest);
    const lock = readLock(path.join(root, dir), root);
    for (const name of lock.privateNames ?? []) priv.names.add(name);
    for (const dep of [...entries].sort((a, b) => Number(Boolean(a.dev)) - Number(Boolean(b.dev)))) {
      if (jobs.length >= VERSION_FACTS_MAX) break;
      jobs.push({ dep, manifest, lock });
    }
  }
  await Promise.all(jobs.map(async ({ dep, manifest, lock }, index) => {
    const locked = lock.bySpec?.get(`${dep.name}@${dep.version}`) ?? lock.get(dep.name) ?? null;
    const item = {
      name: dep.name,
      manifest,
      installed: locked ?? null,
      installedFrom: locked ? "the lockfile" : `package.json range ${clean(dep.version, 40)}`,
    };
    packages[index] = item;
    if (specKind(dep.version) !== "registry") { item.state = "not looked up (not a registry version)"; return; }
    if (isPrivateNpm(dep.name, priv)) { item.state = "private, not looked up"; return; }
    const doc = await fetcher.get(npmUrl(dep.name), { accept: ABBREVIATED, reduce: reduceNpm });
    if (doc.status === 404) { item.state = "not on the public registry, treated as private"; return; }
    if (!doc.json) { item.state = `not checked (${reasonOf(doc)})`; return; }
    reached = true;
    item.source = npmUrl(dep.name);
    item.latest = doc.json["dist-tags"]?.latest ?? null;
    const base = parseVersion(locked) ?? parseVersion(maxSatisfying(Object.keys(doc.json.versions ?? {}), dep.version));
    if (base) {
      // Stable releases of the installed major only: a pre-release is never the newest safe step.
      const line = Object.keys(doc.json.versions ?? {})
        .filter((version) => /^\d+\.\d+\.\d+$/.test(version) && !doc.json.versions[version]?.deprecated)
        .map((version) => ({ version, parsed: parseVersion(version) }))
        // Below 1.0 a minor release may break, so the line is 0.minor.
        .filter(({ parsed }) => parsed && parsed.major === base.major && (base.major > 0 || parsed.minor === base.minor))
        .sort((a, b) => compareVersions(b.parsed, a.parsed));
      item.line = base.major > 0 ? String(base.major) : `0.${base.minor}`;
      item.newestInLine = line[0]?.version ?? null;
    }
  }));
  return { read_at: new Date().toISOString(), reached, packages: packages.filter(Boolean) };
}

/** One plain line per package, with what the numbers do and do not prove. */
export function summariseVersionFacts(facts) {
  const lines = [`Version facts for this project's npm packages, read from the public registry at ${facts.read_at}.`];
  for (const item of facts.packages) {
    const installed = item.installed ? `installed ${item.installed} (${item.installedFrom})` : `installed version not locked (${item.installedFrom})`;
    if (item.latest === undefined) { lines.push(`- ${item.name}: ${installed}; ${item.state}`); continue; }
    const inLine = item.newestInLine
      ? `newest ${item.line}.x ${item.newestInLine}${item.newestInLine === item.installed ? " (already installed)" : ""}`
      : "no stable release found in the installed line";
    lines.push(`- ${item.name}: ${installed}; latest ${item.latest}; ${inLine}; source ${item.source}`);
  }
  if (!facts.packages.length) lines.push("No npm packages are declared in this project.");
  lines.push("\"newest N.x\" is the newest stable release in the installed major line. It does not prove it works with the installed framework: confirm that in the vendor's compatibility table. The fix for a reported failure is in the package's changelog, not here.");
  if (!facts.reached && facts.packages.length) lines.push("The registry could not be reached from here, so only the installed versions are stated. Look the rest up with the web search and fetch tools.");
  return lines.join("\n");
}

function buildFindings(checked, frameworks, manyManifests) {
  const findings = [];
  const suffix = (manifest) => (manyManifests ? `@${path.dirname(manifest) === "." ? "root" : path.dirname(manifest)}` : "");
  for (const fw of frameworks) {
    const from = parseVersion(fw.pinned).major;
    const to = parseVersion(fw.latest).major;
    if (to > from) {
      const sameRemoved = fw.removedNext.join(",") === fw.removedLatest.join(",");
      // The id names the step, so a yes to 54 to 55 is not read as a yes to 55 to 56.
      const step = fw.oneAtATime ? from + 1 : to;
      findings.push({
        id: `upgrade:${fw.framework}:${from}-to-${step}${suffix(fw.manifest)}`,
        name: fw.framework,
        manifest: fw.manifest,
        kind: "upgrade",
        step: `${from} to ${step}`,
        title: `Upgrade ${fw.framework} ${from} to ${to}`,
        detail: [
          `${to - from} versions behind (installed ${fw.pinned}, latest ${fw.latest}).`,
          fw.oneAtATime && fw.next ? `The vendor recommends one version at a time; next is ${fw.next}. This finding covers ${from} to ${step}; the next step gets its own finding once this one is done.` : null,
          fw.removedNext.length ? `No longer in ${fw.framework} ${from + 1}: ${fw.removedNext.join(", ")}.` : null,
          fw.removedLatest.length && !sameRemoved ? `No longer in ${fw.framework} ${to}: ${fw.removedLatest.join(", ")}.` : null,
        ].filter(Boolean).join(" "),
        guide: fw.guide,
      });
    }
    for (const peer of fw.mismatched) {
      findings.push({ id: `mismatch:${peer.name}${suffix(fw.manifest)}`, name: peer.name, manifest: fw.manifest, kind: peer.major ? "mismatch" : "mismatch-minor", title: `${peer.name} does not match ${fw.framework} ${from}`, target: peer.expected, detail: `Installed ${peer.pinned}; ${fw.framework} ${fw.pinned} expects ${peer.expected}${peer.major ? "" : " (a small version step)"}.`, check: fw.check });
    }
  }
  for (const dep of checked) {
    // PyPI ids carry the ecosystem, so an npm and a Python package of the same name in one folder stay apart.
    const key = dep.ecosystem === "pypi" ? `pypi:${dep.name}` : dep.name;
    if (dep.deprecated) findings.push({ id: `deprecated:${key}${suffix(dep.manifest)}`, name: dep.name, manifest: dep.manifest, kind: "deprecated", title: `${dep.name} is deprecated`, notice: dep.deprecated, detail: "" });
    else if (dep.deprecatedPinned) findings.push({ id: `deprecated:${key}@${dep.pinned}${suffix(dep.manifest)}`, name: dep.name, manifest: dep.manifest, kind: "deprecated", title: `${dep.name} ${dep.pinned} is deprecated`, notice: dep.deprecatedPinned, detail: dep.latest ? `Latest is ${dep.latest}.` : "" });
    if (dep.state === "behind" && !dep.managedBy && !frameworks.some((fw) => fw.framework === dep.name && fw.manifest === dep.manifest)) {
      const where = dep.lockedFrom ? " (from the lock file)" : "";
      const majors = `${dep.majorsBehind} major ${dep.majorsBehind === 1 ? "version" : "versions"} behind`;
      const detail = dep.capped ? `The requirement ${dep.pinned} keeps it below the latest, ${dep.latest} (${majors}).`
        : dep.zeroMinorBehind ? `Installed ${dep.pinned}${where}, latest ${dep.latest}; in 0.x versions a minor release can break.`
        : `Installed ${dep.pinned}${where}, latest ${dep.latest} (${majors}).`;
      findings.push({ id: `behind:${key}${suffix(dep.manifest)}`, name: dep.name, manifest: dep.manifest, kind: dep.dev ? "behind-dev" : "behind", title: `${dep.name} is behind${dep.dev ? " (build tool)" : ""}`, detail });
    }
  }
  // One finding per id: a package named twice must not give two findings that one answer would both cover.
  const unique = [...new Map(findings.map((finding) => [finding.id, finding])).values()];
  const order = { upgrade: 0, deprecated: 1, mismatch: 2, behind: 3, "mismatch-minor": 4, "behind-dev": 5 };
  return unique.sort((a, b) => order[a.kind] - order[b.kind]);
}

// ---------------------------------------------------------------- record

const allItems = (record) => [...(record?.findings ?? []), ...(record?.skills ?? []), ...(record?.mcp ?? []).flatMap((group) => group?.items ?? [])];

/** Whether an answered item counts as answered now: "later" comes back after LATER_DAYS. */
export function stillAnswered(item, now = new Date()) {
  if (!ANSWERS.includes(item?.answer)) return false;
  if (item.answer !== "later") return true;
  const at = Date.parse(item.answeredAt);
  // A date in the future (a wrong clock or an edited record) would otherwise hide the item for good.
  return Number.isFinite(at) && at <= now.getTime() + DAY_MS && now.getTime() - at < LATER_DAYS * DAY_MS;
}

/** A version number cut to the part a breaking change moves: the major, or 0.minor for a 0.x package. */
const breakingPart = (text) => String(text ?? "").replace(/\b(\d+)\.(\d+)(?:\.\d+)*(?:[-+][0-9A-Za-z.-]+)?/g, (whole, major, minor) => (major === "0" ? `0.${minor}` : major));

/** The version a mismatch asks the owner to move to, exactly as its line prints it ("19.2.0", "~4.1.1"). */
function targetOf(item) {
  if (!/^mismatch/.test(String(item?.kind ?? ""))) return null;
  if (typeof item.target === "string" && item.target) return item.target;
  // A record written before the finding carried its target: the same text, read from the detail line.
  return (String(item.detail ?? "").match(/ expects (.+?)(?: \(a small version step\))?\.$/) ?? [])[1] ?? null;
}

/**
 * A short hash that names the version of a finding or candidate the owner
 * was shown, taken from its own facts in the record. `tool-check run` prints
 * it beside each item, `tool-check shown` takes it back, and a different
 * value later means the owner saw something else. It covers:
 *
 * - every item: its id (for an upgrade the id holds the step, "54-to-55");
 * - a finding: its kind, its step, its title, its detail line and the
 *   registry's notice, with each version number in them cut to the part a
 *   breaking change moves (the major, or 0.minor below 1.0). So the latest
 *   version an upgrade or a behind package points at counts by its major:
 *   58.0.19 and 58.0.20 both read as 58, and a daily patch release does not
 *   reopen an answer. A new major, a changed step, a changed list of removed
 *   packages or a changed notice does;
 * - a mismatch, as well: the version it asks to move to, in full, as printed
 *   ("expects 19.2.0"). Approving "align with 19.2.0" is not approving 19.2.1
 *   or 19.3.0, so any change of that target reopens the item;
 * - a skill: whether it exists, its audit verdict, its flags and its file;
 * - a connection: its name, the major of its version, who owns it, its
 *   address and its transport.
 */
export function fingerprintOf(item) {
  const id = String(item?.id ?? "");
  let facts;
  if (id.startsWith("skill:")) facts = [item.exists ?? null, String(item.audit ?? "").split(":")[0], (item.flags ?? []).join("|"), item.file ?? null];
  else if (id.startsWith("mcp:")) facts = [item.name ?? null, breakingPart(item.version), item.ownership ?? null, item.url ?? null, item.transport ?? null];
  else {
    const target = targetOf(item);
    facts = [item?.kind ?? null, breakingPart(item?.step), breakingPart(item?.title), breakingPart(item?.detail), breakingPart(item?.notice), ...(target === null ? [] : [target])];
  }
  return createHash("sha256").update(JSON.stringify([id, ...facts])).digest("hex").slice(0, 16);
}

const rowEvidence = (item) => (item?.shownRow && typeof item.shownRow === "object" && typeof item.shownRow.fingerprint === "string" ? item.shownRow : null);

/**
 * Labels where an item's shown mark and answer came from. "caller-supplied":
 * the agent reported the row it showed and the owner's reply; the command
 * cannot see the conversation, so this is what was claimed, kept for audit.
 * "legacy": written before 6.8, when nothing about the row or the reply was
 * kept.
 */
function labelEvidence(item) {
  if (!item || typeof item !== "object") return item;
  const { evidence, ...rest } = item;
  const row = rowEvidence(rest);
  let label = null;
  if (ANSWERS.includes(rest.answer)) label = row && rest.ownerReply ? "caller-supplied" : "legacy";
  else if (row) label = "caller-supplied";
  else if (rest.shown === true && !rest.reopenedAt) label = "legacy";
  return label ? { ...rest, evidence: label } : rest;
}

/** How many decisions about items the latest check did not return are kept, and for how many days. */
export const DORMANT_MAX = 200;
export const DORMANT_DAYS = 365;
const FINGERPRINT = /^[0-9a-f]{16}$/;
// What the owner was shown and said about an item: the part of it that outlives a check which omits the item.
const DECISION_FIELDS = Object.freeze(["shown", "shownRow", "answeredRow", "answer", "answeredAt", "ownerReply", "reopenedAt"]);
const hasDecision = (item) => ANSWERS.includes(item?.answer) || item?.shown === true || Boolean(rowEvidence(item));

/** The dormant entries of a record that are well formed and inside the age limit. */
function dormantOf(record, now) {
  const list = Array.isArray(record?.dormant) ? record.dormant : [];
  return list.filter((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) || typeof entry.id !== "string" || !entry.id || !FINGERPRINT.test(String(entry.fingerprint ?? ""))) return false;
    const since = Date.parse(entry.since);
    // A date in the future (a wrong clock or an edited record) would otherwise keep the entry for good.
    return Number.isFinite(since) && since <= now.getTime() + DAY_MS && now.getTime() - since < DORMANT_DAYS * DAY_MS && hasDecision(entry);
  });
}

/**
 * The new record. An item keeps what the owner was shown and said only while
 * its fingerprint matches; a changed finding reopens (answer cleared, to be
 * shown again). A "later" answer older than LATER_DAYS is cleared. An item
 * from before 6.8 keeps its answer, marked as legacy.
 *
 * A check does not always return every item: a registry lookup fails, or the
 * check is run with a different --need. What the owner was shown and said
 * about an item this result omits is kept under `dormant`, by id and
 * fingerprint. When a later check returns the same id with the same
 * fingerprint, the answer and its evidence come back; with a different
 * fingerprint the item reopens, like any changed finding. At most DORMANT_MAX
 * entries are kept, newest first, each for at most DORMANT_DAYS.
 */
export function mergeRecord(previous, result, now = new Date()) {
  const before = new Map();
  for (const item of allItems(previous)) if (item?.id) before.set(item.id, item);
  const asleep = new Map(dormantOf(previous, now).map((entry) => [entry.id, entry]));
  const carry = (found) => {
    const item = { ...found, fingerprint: fingerprintOf(found) };
    const next = { ...item, answer: null, answeredAt: null };
    let old = before.get(item.id);
    if (!old && asleep.has(item.id)) {
      const kept = asleep.get(item.id);
      // The item is back. Only the same finding takes the earlier decision; a changed one is shown again.
      if (kept.fingerprint !== item.fingerprint) return { ...next, shown: true, reopenedAt: now.toISOString() };
      old = Object.fromEntries(DECISION_FIELDS.filter((field) => kept[field] !== undefined).map((field) => [field, kept[field]]));
    }
    if (!old) return next;
    const row = rowEvidence(old);
    const answeredRow = old.answeredRow && typeof old.answeredRow === "object" && typeof old.answeredRow.fingerprint === "string" ? old.answeredRow : null;
    // Items the owner was shown stay marked across reruns, so the session-start reminder keeps counting them.
    if ((row && row.fingerprint !== item.fingerprint) || (answeredRow && answeredRow.fingerprint !== item.fingerprint)) return { ...next, shown: true, reopenedAt: now.toISOString() };
    if (old.shown === true || row) next.shown = true;
    if (row) next.shownRow = row;
    else if (typeof old.reopenedAt === "string") next.reopenedAt = old.reopenedAt;
    if (stillAnswered(old, now)) {
      next.answer = old.answer;
      next.answeredAt = old.answeredAt ?? null;
      if (row && old.ownerReply && typeof old.ownerReply === "object") next.ownerReply = old.ownerReply;
      // The row the answer was given to, when the item was shown again since (markShown).
      if (row && answeredRow) next.answeredRow = answeredRow;
    }
    return labelEvidence(next);
  };
  const block = previous?.shown_block;
  const merged = {
    ...result,
    findings: result.findings.map(carry),
    skills: result.skills.map(carry),
    mcp: result.mcp.map((group) => ({ ...group, items: group.items.map(carry) })),
    ...(block && typeof block === "object" && !Array.isArray(block) ? { shown_block: block } : {}),
  };
  delete merged.dormant;
  // Decisions about items this result does not hold: the ones that just dropped out, then the ones already asleep.
  const present = new Set(allItems(merged).map((item) => item?.id));
  const dormant = [];
  for (const [id, old] of before) {
    if (present.has(id) || !hasDecision(old)) continue;
    const kept = Object.fromEntries(DECISION_FIELDS.filter((field) => old[field] !== undefined && old[field] !== null).map((field) => [field, old[field]]));
    dormant.push({ id, fingerprint: rowEvidence(old)?.fingerprint ?? fingerprintOf(old), since: now.toISOString(), ...kept });
  }
  for (const [id, entry] of asleep) if (!present.has(id) && !before.has(id)) dormant.push(entry);
  dormant.sort((a, b) => Date.parse(b.since) - Date.parse(a.since));
  if (dormant.length) merged.dormant = dormant.slice(0, DORMANT_MAX);
  return merged;
}

/** Writes the record, refusing a symbolic link in its place or a linked folder that leads outside the project. */
export function writeRecord(root, record) {
  const file = path.join(root, TOOL_CHECK_PATH);
  try {
    if (fs.lstatSync(file).isSymbolicLink()) throw new Error(`${TOOL_CHECK_PATH} is a symbolic link; refusing to write through it.`);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  if (!insideProject(root, path.dirname(file))) throw new Error(`${path.dirname(TOOL_CHECK_PATH)} leads outside the project through a linked folder; refusing to write there.`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  return file;
}

function loadRecord(root) {
  const record = readToolCheck(root);
  if (!record) throw new Error(`No tool check record at ${TOOL_CHECK_PATH}. Run super-outer tool-check run --write first.`);
  return record;
}

const mapItems = (record, change) => {
  record.findings = (record.findings ?? []).map(change);
  record.skills = (record.skills ?? []).map(change);
  record.mcp = (record.mcp ?? []).map((group) => ({ ...group, items: (group.items ?? []).map(change) }));
};

// ---------------------------------------------------------------- what the owner was shown

export const ROW_KINDS = Object.freeze(["proposal", "choice"]);
const BLOCK_SHAPE = "{\"rows\":[{\"label\":\"<the row as the owner saw it>\",\"ids\":[\"<id>\"],\"fingerprints\":{\"<id>\":\"<the fingerprint tool-check run printed beside that id>\"},\"kind\":\"proposal\",\"recommended\":\"accepted\"}]}";
const NEEDS_BLOCK = `tool-check shown needs the block the owner was shown, as JSON on stdin: ${BLOCK_SHAPE}. Nothing was marked.`;
const sameText = (a, b) => clean(a, 120).toLowerCase() === clean(b, 120).toLowerCase();

/**
 * The block of rows from `tool-check shown`, checked; a plain message says
 * what is wrong. `fingerprints` maps each id to the fingerprint the caller
 * read beside it, where the row gave one.
 */
function readBlock(input) {
  let block = input;
  if (typeof input === "string") {
    if (!input.trim()) throw new Error(NEEDS_BLOCK);
    try { block = JSON.parse(input); } catch { throw new Error(`The block on stdin is not JSON. ${NEEDS_BLOCK}`); }
  }
  if (!block || typeof block !== "object" || Array.isArray(block) || !Array.isArray(block.rows) || block.rows.length === 0) throw new Error(NEEDS_BLOCK);
  if (block.rows.length > 12) throw new Error("A block holds at most 12 rows. Nothing was marked.");
  const labels = new Set();
  const seen = new Set();
  const fingerprints = new Map();
  const rows = block.rows.map((row, index) => {
    const where = `Row ${index + 1}`;
    const label = clean(row?.label, 120);
    if (!label) throw new Error(`${where} has no label. Nothing was marked.`);
    if (labels.has(label.toLowerCase())) throw new Error(`Two rows are labelled "${label}". Give each row its own label. Nothing was marked.`);
    labels.add(label.toLowerCase());
    const ids = Array.isArray(row.ids) ? [...new Set(row.ids.filter((id) => typeof id === "string" && id.trim()))] : [];
    if (ids.length === 0) throw new Error(`${where} ("${label}") lists no ids. Nothing was marked.`);
    for (const id of ids) {
      if (seen.has(id)) throw new Error(`${clean(id, 80)} is in two rows. An id belongs to one row. Nothing was marked.`);
      seen.add(id);
    }
    const given = row.fingerprints;
    if (given !== undefined && (!given || typeof given !== "object" || Array.isArray(given))) throw new Error(`${where} ("${label}"): "fingerprints" must be an object, one entry for each id: {"<id>": "<fingerprint>"}. Nothing was marked.`);
    for (const [id, value] of Object.entries(given ?? {})) {
      if (!ids.includes(id)) throw new Error(`${where} ("${label}") gives a fingerprint for ${clean(id, 80)}, which is not one of its ids. Nothing was marked.`);
      if (typeof value !== "string" || !FINGERPRINT.test(value)) throw new Error(`${where} ("${label}"): the fingerprint for ${clean(id, 80)} is not one. Copy the 16 characters \`tool-check run\` prints after "fingerprint=" on that item's line. Nothing was marked.`);
      fingerprints.set(id, value);
    }
    if (!ROW_KINDS.includes(row.kind)) throw new Error(`${where} ("${label}") needs "kind": "proposal" (a yes or no) or "choice" (a question with named options). Nothing was marked.`);
    if (row.kind === "proposal") {
      if (!ANSWERS.includes(row.recommended)) throw new Error(`${where} ("${label}") needs "recommended": one of ${ANSWERS.join(", ")}. Nothing was marked.`);
      return { label, ids, kind: "proposal", recommended: row.recommended };
    }
    // A choice: the first option does what the finding proposes (accepted); any other option waits (later),
    // unless the option states its own answer as {"option": "...", "answer": "..."}.
    const options = (Array.isArray(row.options) ? row.options : []).map((entry, position) => {
      const option = clean(typeof entry === "string" ? entry : entry?.option, 60);
      const stated = typeof entry === "string" ? undefined : entry?.answer;
      if (!option || (stated !== undefined && !ANSWERS.includes(stated))) throw new Error(`${where} ("${label}") has an option that is empty or whose answer is not one of ${ANSWERS.join(", ")}. Nothing was marked.`);
      return { option, answer: stated ?? (position === 0 ? "accepted" : "later") };
    });
    if (options.length < 2 || new Set(options.map((entry) => entry.option.toLowerCase())).size !== options.length) throw new Error(`${where} ("${label}") is a choice, so it needs "options": two or more different names. Nothing was marked.`);
    const recommended = row.recommended === undefined || row.recommended === null ? null : clean(row.recommended, 60);
    if (recommended !== null && !ANSWERS.includes(recommended) && !options.some((entry) => sameText(entry.option, recommended))) throw new Error(`${where} ("${label}"): "recommended" must name one of its options. Nothing was marked.`);
    return { label, ids, kind: "choice", options, ...(recommended ? { recommended } : {}) };
  });
  return { rows, fingerprints };
}

/**
 * Records the block the agent says it showed the owner: for each id, the row
 * label, its kind, what was recommended, the time and the finding's
 * fingerprint. Only these items are followed up at session start, and only a
 * row in the latest block can be answered. Caller-supplied: the command
 * cannot see the conversation.
 *
 * The fingerprint is the one the caller read beside the id when it wrote the
 * row. If the record's item no longer has it (another check ran in between),
 * the owner saw an earlier version: the whole block is refused and nothing
 * is marked. The command line requires a fingerprint for every id
 * (`requireFingerprints`); a block given without one is fingerprinted from
 * the record as it stands.
 *
 * An item that already has an answer keeps it, tied to the row it was given
 * to: that row moves to `answeredRow` and the new row becomes `shownRow`,
 * waiting for its own reply. The earlier question is never replaced under
 * the earlier answer.
 */
export function markShown(root, input, now = new Date(), { requireFingerprints = false } = {}) {
  if (Array.isArray(input)) throw new Error(NEEDS_BLOCK);
  const block = readBlock(input);
  const record = loadRecord(root);
  const current = new Map(allItems(record).filter((item) => item?.id).map((item) => [item.id, item]));
  const missing = block.rows.flatMap((row) => row.ids).filter((id) => !current.has(id));
  if (missing.length) throw new Error(`No finding or candidate with id ${missing.map((id) => clean(id, 80)).join(", ")}. Nothing was marked.`);
  if (requireFingerprints) {
    for (const row of block.rows) {
      const without = row.ids.filter((id) => !block.fingerprints.has(id));
      if (without.length) throw new Error(`Row "${row.label}" has no fingerprint for ${without.map((id) => clean(id, 80)).join(", ")}. Add "fingerprints": {"<id>": "<fingerprint>"} with the value \`tool-check run\` printed after "fingerprint=" on each item's line when you read it: it says which version of the item the owner saw. Nothing was marked.`);
    }
  }
  const stale = [...block.fingerprints].filter(([id, fingerprint]) => fingerprintOf(current.get(id)) !== fingerprint).map(([id]) => clean(id, 80));
  if (stale.length) throw new Error(`${stale.join(", ")} changed since you read the check: the fingerprint you sent is not the one in the record, so the owner saw an earlier version. Nothing was marked. Run \`tool-check run --write\` again, show the owner the ${stale.length === 1 ? "row" : "rows"} as ${stale.length === 1 ? "it is" : "they are"} now, and report the block with the new ${stale.length === 1 ? "fingerprint" : "fingerprints"}.`);
  const shownAt = now.toISOString();
  const blockId = createHash("sha256").update(`${shownAt}\n${JSON.stringify(block.rows)}`).digest("hex").slice(0, 12);
  const rowOf = new Map(block.rows.flatMap((row) => row.ids.map((id) => [id, row])));
  const kept = [];
  mapItems(record, (item) => {
    const row = rowOf.get(item?.id);
    if (!row) return labelEvidence(item);
    const { reopenedAt, ...rest } = item;
    const { ids, ...shownRow } = row;
    delete rest.answeredRow;
    const next = { ...rest, shown: true };
    if (stillAnswered(item, now)) {
      // The answer on record was given to the row the item was shown in then, not to this one.
      const answeredRow = item.answeredRow ?? rowEvidence(item);
      if (answeredRow) next.answeredRow = answeredRow;
      kept.push(item.id);
    } else if (item.answer) {
      // A "later" that has lapsed is no longer an answer, so it is not carried under the new row.
      next.answer = null;
      next.answeredAt = null;
      delete next.ownerReply;
    }
    return labelEvidence({ ...next, shownRow: { ...shownRow, shownAt, fingerprint: fingerprintOf(item), block: blockId } });
  });
  record.shown_block = { evidence: "caller-supplied", id: blockId, shownAt, rows: block.rows };
  writeRecord(root, record);
  return { block: blockId, rows: block.rows.map((row) => ({ label: row.label, ids: row.ids })), answered: kept };
}

// ---------------------------------------------------------------- what the owner said

const REPLY_MAX = 8000;
const EXCERPT_MAX = 200;
const lower = (text) => String(text ?? "").replace(HIDDEN, " ").replace(/[\u2018\u2019\u02bc]/g, "'").replace(/[\u201c\u201d]/g, "\"").toLowerCase();
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const QUESTION_START = /^(?:what|how|why|which|when|where|who|whose|does|did|can|could|should|would|is it|are there|are we|do we|do i|do you)\b/;
// Courtesy and reassurance: these decide nothing, and their "if", "no" and "not" are not a condition or a refusal.
const COURTESY = /\b(?:if (?:that's|that is|it's|it is) (?:ok|okay|alright|all right|fine)(?: with you)?|if you (?:don't|dont|do not|wouldn't|would not) mind|if you (?:can|could|would|please)|if possible|when(?:ever)? you(?: |')(?:can|get a chance|have time|have a moment|are ready|re ready)|(?:i|we) (?:really )?(?:don't|dont|do not|wouldn't|won't|wont) mind|no (?:problem|worries|objections?|issues?|doubt|rush|hurry)|not (?:a problem|an issue)|without (?:a )?doubt|never ?mind|as soon as (?:possible|you can|you are able|you're able)|asap)\b/g;
// A hedge: the owner is not sure, so the clause decides nothing.
const HEDGE = /\b(?:not (?:so |too |really |entirely |quite |completely |totally )?(?:sure|certain|convinced)|unsure|uncertain|maybe|perhaps|possibly|probably|presumably|likely|(?:i|we) (?:might|may|could)|might as well|depends|depending|don't know|dont know|do not know|dunno|don't think|dont think|do not think|no idea|no clue|no opinion|no preference|can't tell|cannot tell|can't say|cannot say|hard to say|think about|thinking about|think it over|let me think|what about|how about|what if|wondering|wonder|tell me more|more detail|explain|undecided|not decided|on the fence|torn|in two minds|leaning|inclined|tempted|i think|i guess|i suppose|i reckon|i assume|i believe|i imagine|guess so|suppose so|hesitant|hesitate|doubt|doubtful|sceptical|skeptical|hmm+|umm*|erm)\b/;
// The hedges that mean doubt even inside a question: "Or maybe not?", "I think so?". Question words themselves do not.
const ASKED_DOUBT = /\b(?:maybe|perhaps|possibly|probably|not (?:so |too |really |entirely |quite )?sure|unsure|i think|i guess|i suppose|second thoughts)\b/;
// A report that no decision has been made: "I haven't approved", "I never said yes", "I still need to decide whether".
const WITHHELD = new RegExp([
  "\\b(?:haven't|havent|have not|hasn't|hasnt|has not|hadn't|hadnt|had not|didn't|didnt|did not)(?: (?:yet|really|actually|even|quite|fully|formally|exactly|ever))? (?:approved?|agreed?|accept(?:ed)?|decided?|said|say|confirm(?:ed)?|sign(?:ed)?|ok(?:ay)?(?:ed|'d)?|given|give|gave|chosen|chose|choose|picked|pick|made|make|committed|commit|settled?|authori[sz]ed?|green ?lit|greenlight|answer(?:ed)?|replied|reply|promised?|meant|mean)\\b",
  "\\bnever (?:really |actually |ever |once )?(?:said|approved|agreed|accepted|decided|confirmed|okayed|ok'd|signed|gave|given|chose|chosen|picked|committed|authori[sz]ed|promised|meant)\\b",
  "(?:\\bnot|n't) (?:yet |really |actually |quite |fully |formally )?(?:approved|agreed|decided|confirmed|settled|signed off|saying|agreeing|approving|committing|committed|ready|final|finalised|finalized|a yes|a no|an approval|a go-ahead|a decision|my decision)\\b",
  "\\bno (?:approval|decision|answer|go-ahead|go ahead|sign-off|sign off|verdict|green light)\\b",
  "\\b(?:need|needs|needed|have|has|had|got|want|wants|wanted|going|like) to (?:first )?(?:decide|think|check|look|ask|discuss|talk|consider|review|read|sleep|weigh|confirm|see|figure|work out|find out|consult)\\b",
  "\\b(?:still |yet )(?:deciding|considering|thinking|weighing|debating|mulling|to decide|to be decided)\\b",
  "\\b(?:deciding|considering|weighing up|debating|mulling|pondering)\\b",
  "\\bwhether\\b",
  "\\b(?:tbd|tbc|to be decided|to be confirmed|up in the air|open question|sleep on it|get back to you|come back to you|let you know|circle back|before (?:i|we) decide|before deciding)\\b",
].join("|"));
// A condition: the yes or no depends on something that is not settled in the reply.
const CONDITION = /\b(?:(?<!\b(?:even|as|know|see|check|tell me|ask|asked|find out|wonder|wondering) )if|unless|provid(?:ed|ing) (?:that|the|it|we|you|i|there|nothing|no|everything|all)|as long as|so long as|assuming|on (?:the )?condition|subject to|only (?:when|once|after)|once (?:the|we|you|i|it|that|this|things|everything|all)|as soon as|when(?:ever)? (?:the|we|you|i|it|that|this|things|everything))\b/;
// Why a clause could not be read as a decision, in words for the refusal.
const DOUBTS = Object.freeze({
  unsure: "is unsure",
  withheld: "says no decision has been made",
  conditional: "sets a condition",
  negated: "negates an approval, which is neither a yes nor a no",
  "double negative": "uses a double negative",
  deferred: "puts the option off",
});
const NEGATIVE = "(?:not|never|cannot|[a-z]+n't|dont|wont|cant)";
const ANY_NEGATIVE = new RegExp(`\\b${NEGATIVE}\\b`);
const EVERY_NEGATIVE = new RegExp(`\\b(?:no|${NEGATIVE})\\b`, "g");
// "no don't", "no thanks not now": a "no" that leads into another negative is emphasis, said without its comma.
const LEADING_NO = new RegExp(`^(\\s*)(?:no|nope|nah)(?: thanks| thank you)?\\s+(?=(?:${NEGATIVE}|do not)\\b)`);
// A negative on a word that already refuses: "don't skip", "wouldn't say no", "not against".
const NEGATED_REFUSAL = new RegExp(`\\b${NEGATIVE}\\b[^~]{0,24}?\\b(?:skip|skipping|decline|declining|reject|rejecting|refuse|refusing|pass|passing|against|oppose|opposed|object|objecting|disagree|disagreeing|avoid|avoiding|drop|dropping|cancel|cancelling|canceling|say(?:ing)? no|said no)\\b`);
// Words that turn an option down when they come before its name: "pin rather than migrate".
const TURNED_DOWN = /\b(?:skip|drop|avoid|forget|rather than|instead of|over|than|without)\b/;
// The agent's own recommendation, pointed at as a whole.
const RECOMMENDED = /\b(?:(?:what|whatever|as|that|which|everything|anything|all)\s+(?:that\s+)?you(?:'d| would| have|'ve)?\s+(?:recommend(?:ed)?|suggest(?:ed)?|advised?|proposed?|think (?:is )?best)|your (?:recommendations?|suggestions?|advice|proposals?|picks?)|the recommend(?:ed|ations?)\b|recommended (?:options?|ones?|path|way|route))/;
const DELEGATED = /\b(?:your call|up to you|you decide|you choose|as (?:recommended|suggested|proposed|advised))\b/;
const FOLLOWS = /\b(?:go with|going with|follow|take|use|stick with|agree with|happy with|whatever)\b/;
const NEGATOR = /\b(?:not|no|never|dont|wont|cant|[a-z]+n't)\b/;
const EXCEPT = /^(?:except(?: for)?|apart from|other than|besides|excluding|aside from|bar)$/;
const INTERJECTION = /^(?:yes|yep|yeah|yup|ok|okay|sure|no|nope|nah|no thanks|no thank you|please|agreed|alright|great|thanks|sounds good)(?:\s+(?:please|thanks|then))?$/;
const FILLER = new Set("from with your that this time first wait later leave skip sure okay please ahead into each both them they what when will have does about then than only also just more some none over most very every there their which would could should version versions package packages want need needs keep work works make free risk effort done rest other others else".split(" "));
const TWO_WAYS = "do it now, not at all, or ask again later?";

/**
 * The reply's sentences. A question states no decision, so it is marked and
 * read only for a doubt ("Or maybe not?"). In the others a doubt is read
 * later, in the clause it sits in.
 */
function statementsOf(reply) {
  return String(reply ?? "").slice(0, REPLY_MAX).split(/(?<=[.!?])\s+|\n+/)
    .map((raw) => ({ raw: clean(raw, 2000), text: lower(raw).replace(/\s+/g, " ").trim() }))
    .filter((sentence) => sentence.text)
    .map((sentence) => ({ ...sentence, question: /\?["')\]]*$/.test(sentence.text) || QUESTION_START.test(sentence.text), text: sentence.text.replace(/[.!?]+["')\]]*$/, "") }))
    .filter((sentence) => sentence.text);
}

/** A sentence cut at commas and joining words. A part that follows "except" is marked: what it names is left out, not decided. */
function clausesOf(sentence) {
  const parts = sentence.split(/(\s*[,;:]\s*|\s+[-\u2013\u2014]+\s+|\s*&\s*|\s+(?:and|but|then|while|though|although|except(?: for)?|apart from|other than|besides|excluding|aside from|bar)\s+)/);
  const clauses = [];
  for (let index = 0; index < parts.length; index += 2) {
    const text = parts[index].trim();
    const joined = index > 0 ? parts[index - 1].trim() : "";
    if (text) clauses.push({ text, excepted: EXCEPT.test(joined), afterBut: joined === "but" });
  }
  return clauses;
}

/**
 * Why a clause cannot be read as a decision, if it cannot: the owner is
 * unsure, reports that no decision has been made, or sets a condition. The
 * doubt belongs to this clause; the clauses beside it are read on their own.
 */
function doubtOf(clause) {
  const text = ` ${clause} `.replace(COURTESY, " ~ ");
  if (HEDGE.test(text)) return "unsure";
  if (WITHHELD.test(text)) return "withheld";
  if (CONDITION.test(text)) return "conditional";
  return null;
}

/**
 * The decision a clause states: accepted (yes, go ahead, do it, now),
 * declined (no, skip, don't) or later (later, not now, leave). Words that
 * pull two ways give `conflict`, which records nothing. So does a yes that
 * is negated ("can't approve", "not ok") and a double negative ("don't
 * skip", "wouldn't say no"): `unreadable` names which.
 */
function decisionOf(clause) {
  let text = ` ${clause} `.replace(COURTESY, " ~ ");
  const take = (pattern) => {
    let hit = false;
    text = text.replace(pattern, () => { hit = true; return " ~ "; });
    return hit;
  };
  // "no no" is one no, and a "no" that leads into another negative is emphasis.
  text = text.replace(/\b(no|nope|nah)(?:\s+(?:no|nope|nah))+\b/g, "$1").replace(LEADING_NO, "$1");
  // Two negatives in one clause, or a negative on a word that already refuses, cannot be read safely either way.
  if ((text.match(EVERY_NEGATIVE) ?? []).length >= 2 || NEGATED_REFUSAL.test(text)) return { unreadable: "double negative" };
  const notNow = take(/\b(?:not|don't|dont|do not)\b[^~]{0,24}?\b(?:now|yet|today|right away|immediately|at the moment)\b/g);
  // "don't leave it", "now rather than later": a delay that is turned down decides nothing by itself.
  take(/\b(?:not|don't|dont|do not|never|rather than|instead of|no need to)\b[^~]{0,16}?\b(?:later|leave|leaving|defer|postpone|wait|waiting|hold off|delay)\b[^~]*/g);
  const later = take(/\b(?:later|leave|defer|deferred|postpone|hold off|can wait|wait|another time|some other time|for now|after|until|tomorrow|eventually|someday|at some point|down the line|next (?:week|month|sprint|release|time))\b/g) || notNow;
  const hardNo = take(/\b(?:skip|don't|dont|do not|never|decline|declined|reject|won't|wont|not needed|no need|not interested|not worth|i'll pass|pass on|let's not|lets not|rather not|prefer not|not going to|not gonna|definitely not|absolutely not|certainly not|no way)\b/g);
  const plainNo = take(/\b(?:no thanks|no thank you|nope|nah|no)\b/g);
  const hardYes = take(/\b(?:go ahead|go for it|right now|now|approved?|proceed|let's do|lets do)\b/g);
  const softYes = take(/\b(?:yes|yep|yeah|yup|ok|okay|sure|please do|do (?:it|that|this|them|both|all|the)|sounds good|agreed|accept|accepted|let's|lets)\b|^\s*(?:(?:please|just|then|so|but|and|also)\s+)*do\b/g);
  // A negative left over beside a yes governs it: "can't approve" and "not ok" are not approvals.
  const negated = (hardYes || softYes) && ANY_NEGATIVE.test(text);
  const yes = (hardYes || softYes) && !negated;
  if (later && (hardNo || (hardYes && !negated))) return { conflict: true };
  if (plainNo && !hardNo && yes) return { conflict: true };
  if (later) return { answer: "later" };
  if (hardNo || plainNo) return { answer: "declined" };
  if (yes) return { answer: "accepted" };
  if (negated) return { unreadable: "negated" };
  return {};
}

/** A leading "yes," or "no," with the decision that follows it: "no, do it" pulls two ways; otherwise what follows stands. */
const afterInterjection = (interjection, decision) => {
  if (!decision.answer && !decision.conflict) return interjection;
  return interjection.answer === "declined" && decision.answer === "accepted" ? { conflict: true } : decision;
};

/** The names a reply can use for a finding or candidate: the package, skill or server name first, then its parts. */
function subjectNames(item, id) {
  const strong = [];
  const weak = [];
  const parts = (text) => lower(text).split(/[^a-z0-9]+/).filter(Boolean);
  // The kind of thing is a name too ("the upgrade", "the skill"). It outranks the same word inside
  // another row's name, so "the upgrade" is the upgrade row, not a skill called expo-upgrade.
  let kind = [];
  if (id.startsWith("skill:")) {
    const [owner, repo, skillId] = id.slice("skill:".length).split("/");
    strong.push(lower(item?.skillId ?? skillId ?? ""));
    weak.push(...parts(item?.skillId ?? skillId), lower(item?.owner ?? owner ?? ""), lower(item?.repo ?? repo ?? ""));
    kind = ["skill"];
  } else if (id.startsWith("mcp:")) {
    const name = lower(item?.name ?? id.slice("mcp:".length));
    strong.push(name, name.split("/").at(-1));
    weak.push(...parts(name));
    kind = ["connection", "server"];
  } else {
    const name = lower(item?.name ?? id.split(":")[1] ?? "");
    strong.push(name);
    if (name.includes("/")) weak.push(name.split("/").at(-1), name.split("/")[0].replace(/^@/, ""));
    weak.push(...parts(name));
    kind = { upgrade: ["upgrade", "upgrading"], deprecated: ["deprecated"], mismatch: ["mismatch"] }[id.split(":")[0]] ?? [];
  }
  return { strong: strong.filter(Boolean), kind, weak: weak.filter(Boolean) };
}

/**
 * How a reply can point at each row of the block: its whole label, the names
 * of what it folds, the kind of thing it is, a word found in that row alone,
 * or its number. A name two rows share points at neither.
 */
function rowNamer(block, items) {
  const owners = new Map();
  const note = (token, index, tier) => {
    if (token.length < 3 || /^\d+$/.test(token)) return;
    if (tier !== "strong" && (token.length < 4 || FILLER.has(token))) return;
    if (!owners.has(token)) owners.set(token, { strong: new Set(), kind: new Set(), weak: new Set() });
    owners.get(token)[tier].add(index);
  };
  block.rows.forEach((row, index) => {
    const label = lower(row.label).replace(/\s+/g, " ").trim();
    note(label, index, "strong");
    for (const word of label.split(/[^a-z0-9@._/-]+/)) note(word.replace(/^[^a-z0-9@]+|[^a-z0-9]+$/g, ""), index, "weak");
    for (const id of row.ids ?? []) {
      const names = subjectNames(items.get(id), String(id));
      for (const name of names.strong) note(name, index, "strong");
      for (const name of names.kind) note(name, index, "kind");
      for (const name of names.weak) note(name, index, "weak");
    }
  });
  // The highest tier that uses a token decides: one row there is the row; two rows there is nobody.
  const tokens = [...owners].map(([token, own]) => {
    const tier = [own.strong, own.kind, own.weak].find((rows) => rows.size > 0);
    return { token, row: tier.size === 1 ? [...tier][0] : -1 };
  }).sort((a, b) => b.token.length - a.token.length);
  const numbered = block.rows.map((row) => Number((String(row.label).match(/^\s*#?(\d{1,2})(?:[.):\s]|$)/) ?? [])[1] ?? NaN));
  const byNumber = (n) => (numbered.some(Number.isFinite) ? numbered.indexOf(n) : n >= 1 && n <= block.rows.length ? n - 1 : -1);
  return { tokens, byNumber, count: block.rows.length };
}

const ORDINALS = { first: 1, "1st": 1, second: 2, "2nd": 2, third: 3, "3rd": 3, fourth: 4, "4th": 4, fifth: 5, "5th": 5 };

/** The rows a clause points at; whether it points at "the rest"; and whether it holds nothing but pointers. */
function refsOf(clause, namer) {
  const rows = new Set();
  let text = clause;
  for (const { token, row } of namer.tokens) {
    text = text.replace(new RegExp(`(?<![a-z0-9@_/-])${escapeRe(token)}(?:'s)?(?![a-z0-9_/-])`, "g"), () => {
      if (row >= 0) rows.add(row);
      return " ~ ";
    });
  }
  const number = (whole, n) => {
    const row = namer.byNumber(Number(n));
    if (row < 0) return whole;
    rows.add(row);
    return " ~ ";
  };
  text = text.replace(/(?:\b(?:rows?|items?|numbers?|options?|points?)\s*#?\s*|#\s*)(\d{1,2})\b/g, number);
  text = text.replace(/\b(?:to|for|on|do|skip|and|or|yes|no|ok|just|only)\s+(\d{1,2})(?=\s*(?:$|~|\b(?:and|or|too|also|now|later|please|only)\b))/g, number);
  text = text.replace(/^\s*#?(\d{1,2})(?=\s*(?:$|[a-z~]))(?!\s*(?:weeks?|days?|months?|hours?|minutes?|steps?|versions?|majors?|times?|more|of)\b)/, number);
  text = text.replace(/\b(?:the\s+)?(first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th|last)\s+(?:one|row|item|option|point|suggestion|recommendation)\b/g, (whole, word) => {
    const row = word === "last" ? namer.count - 1 : ORDINALS[word] - 1;
    if (row < 0 || row >= namer.count) return whole;
    rows.add(row);
    return " ~ ";
  });
  // Rows pointed at one by one. Two in one clause, with no "and" between them, is a name two rows share.
  const shared = rows.size > 1;
  let rest = false;
  text = text.replace(/\b(?:the rest|the others?|everything else|anything else|all the others?|the other (?:one|ones|two|three|rows|items))\b/g, () => {
    rest = true;
    return " ~ ";
  });
  text = text.replace(/\b(?:all of (?:them|those|these|it)|all (?:two|three|four|five|rows|items)|both|everything|every one|each one|each of them|the lot)\b|(?<=\b(?:do|yes to|ok to|accept|skip|no to|decline|leave|defer) )all\b/g, () => {
    for (let index = 0; index < namer.count; index += 1) rows.add(index);
    return " ~ ";
  });
  const bare = !text.replace(/~/g, " ").replace(/\b(?:the|to|for|on|one|ones|row|rows|item|items|too|also|as well|with|of|that|this|those|these|it)\b/g, " ").trim();
  return { rows, rest, bare, shared };
}

/**
 * Reads the owner's reply for one row of the block that was shown. Returns
 * `{ answer, basis, excerpt, option? }` or `{ refused }`, a plain reason why
 * nothing can be recorded.
 */
export function readReply(reply, block, rowIndex, items = new Map()) {
  const row = block.rows[rowIndex];
  const quoted = `"${clean(row.label, 120)}"`;
  const pending = "Nothing recorded; the item stays pending.";
  if (!String(reply ?? "").trim()) return { refused: `No reply on stdin for row ${quoted}. Pipe the owner's own words in. ${pending}` };
  const statements = statementsOf(reply);
  const namer = rowNamer(block, items);
  const excerpt = (sentence) => clean(sentence.raw, EXCERPT_MAX);
  const read = statements.map((sentence) => {
    if (sentence.question) {
      // A question decides nothing. It is kept for the doubt it may carry, about the rows it names.
      const clauses = clausesOf(sentence.text).map(({ text }) => ({ text, ...refsOf(text, namer), rest: false, bare: false, decision: {}, doubt: ASKED_DOUBT.test(text) ? "unsure" : null, blanket: false, excepted: false, question: true }));
      return { sentence, clauses, named: new Set(clauses.flatMap((clause) => [...clause.rows])), question: true };
    }
    const clauses = clausesOf(sentence.text).map(({ text, excepted, afterBut }) => {
      const refs = refsOf(text, namer);
      const stated = decisionOf(text);
      // A clause the owner hedged, withheld, made conditional or negated decides nothing, for the rows it governs.
      const doubt = doubtOf(text) ?? stated.unreadable ?? null;
      const decision = doubt ? {} : stated;
      const blanket = !doubt && !NEGATOR.test(text) && (DELEGATED.test(text) || (RECOMMENDED.test(text) && (decision.answer === "accepted" || FOLLOWS.test(text))));
      // "all but expo", "but not expo": a name set apart with no decision of its own is left out, like one after "except".
      const setApart = !doubt && (afterBut || /^not\b/.test(text)) && (refs.rows.size > 0 || refs.rest) && !decision.answer && !decision.conflict;
      return { text, ...refs, decision, doubt, blanket, excepted: excepted || setApart };
    });
    // "..., I haven't decided on that one": a doubt that points back with "that one" is about the row named just before it.
    clauses.forEach((clause, at) => {
      if (at > 0 && clause.doubt && clause.rows.size === 0 && !clause.rest && /\b(?:that|this|the last|that last) one\b|\bthe latter\b/.test(clause.text)) for (const index of clauses[at - 1].rows) clause.rows.add(index);
    });
    const named = new Set(clauses.flatMap((clause) => [...clause.rows]));
    return { sentence, clauses, named };
  });
  // "the rest" is every row the reply does not name.
  const namedAnywhere = new Set(read.filter((entry) => !entry.question).flatMap((entry) => [...entry.named]));
  for (const entry of read) {
    for (const clause of entry.clauses) {
      if (clause.rest) for (let index = 0; index < block.rows.length; index += 1) if (!namedAnywhere.has(index)) clause.rows.add(index);
    }
  }
  // A doubt applies to the rows its clause names. One that names no row governs every row its sentence
  // names; in a sentence that names none ("Hmm, maybe not."), it governs the whole reply.
  for (const entry of read) entry.loose = entry.clauses.find((clause) => clause.doubt && clause.rows.size === 0) ?? null;
  const adrift = read.find((entry) => entry.loose && entry.clauses.every((clause) => clause.rows.size === 0)) ?? null;
  const doubtAbout = (index) => {
    if (adrift) return adrift.loose;
    for (const entry of read) {
      // With one row in the block, every clause is about it.
      const own = entry.clauses.find((clause) => clause.doubt && (clause.rows.has(index) || block.rows.length === 1));
      if (own) return own;
      if (entry.loose && entry.clauses.some((clause) => clause.rows.has(index))) return entry.loose;
    }
    return null;
  };
  const unread = (clause) => `the reply ${DOUBTS[clause.doubt]} ("${clean(clause.text, 80)}")`;

  if (row.kind === "choice") {
    const options = row.options ?? [];
    const names = options.map((entry) => lower(entry.option).replace(/\s+/g, " ").trim());
    const wordsOf = (name) => name.split(/[^a-z0-9]+/).filter((word) => word.length >= 3);
    // An option is named by its whole text, or by a word no other option of this row has.
    const tokens = names.flatMap((name, index) => [name, ...wordsOf(name).filter((word) => names.every((other, at) => at === index || !wordsOf(other).includes(word)))].map((token) => ({ token, index })))
      .sort((a, b) => b.token.length - a.token.length);
    const others = block.rows.filter((other, at) => at !== rowIndex && other.kind === "choice").flatMap((other) => (other.options ?? []).flatMap((entry) => [lower(entry.option), ...wordsOf(lower(entry.option))]));
    const chosen = new Map();
    const turnedDown = new Set();
    // The first clause that names an option without settling on it, and a "later" said about no option.
    let unsettled = null;
    let putOff = null;
    // A doubt about this row as a whole, said without naming an option: "I'm not sure about expo".
    let aboutRow = null;
    const doubted = new Set();
    for (const entry of read) {
      const { sentence, clauses, named } = entry;
      for (const clause of clauses) {
        // In a block of several rows, words said about another row are not this row's option.
        if (block.rows.length > 1 && ((!clause.rows.has(rowIndex) && clause.rows.size > 0) || clause.shared)) continue;
        if (clause.question) {
          if (clause.doubt && clause.rows.has(rowIndex)) aboutRow ??= clause;
          continue;
        }
        // The doubt that governs this clause: its own, or one in its sentence that names no row.
        const doubt = clause.doubt ? clause : entry.loose;
        const here = [];
        let optionNamed = false;
        let text = clause.text;
        for (const { token, index } of tokens) {
          const pattern = new RegExp(`(?<![a-z0-9_-])${escapeRe(token)}(?![a-z0-9_-])`);
          const at = text.search(pattern);
          if (at < 0) continue;
          // An option name that another choice in the block also uses counts only where this row is named.
          if (others.includes(token) && !named.has(rowIndex)) continue;
          const before = text.slice(0, at);
          optionNamed = true;
          if (doubt) {
            // "maybe migrate", "I still need to decide whether to migrate": named, not chosen.
            unsettled ??= doubt;
            doubted.add(entry);
          } else if (clause.excepted || NEGATOR.test(before) || TURNED_DOWN.test(before)) turnedDown.add(index);
          else here.push(index);
          text = text.replace(pattern, " ~ ");
        }
        // What the clause says once the option names are taken out. "migrate later" is not "migrate now":
        // an option that does the work now is not chosen by a clause that puts it off.
        if (clause.doubt && !optionNamed && clause.rows.has(rowIndex)) aboutRow ??= clause;
        const delayed = !doubt && decisionOf(text).answer === "later";
        // A bare "not now" counts against this row unless its sentence is about another row ("Purchases: later").
        if (delayed && here.length === 0 && [...named].every((index) => index === rowIndex)) putOff ??= { doubt: "deferred", text: clause.text };
        for (const index of here) {
          if (delayed && options[index].answer === "accepted") unsettled ??= { doubt: "deferred", text: clause.text };
          else if (!chosen.has(index)) chosen.set(index, sentence);
        }
      }
    }
    const list = options.map((entry) => `"${entry.option}"`).join(" or ");
    const ask = `${pending} Ask the owner which one.`;
    // A doubt in a sentence of its own that names neither a row nor an option covers the whole reply.
    if (adrift && !doubted.has(adrift)) return { refused: `Row ${quoted} is a choice between ${list}, and ${unread(adrift.loose)}. ${ask}` };
    if (aboutRow) return { refused: `Row ${quoted} is a choice between ${list}, and ${unread(aboutRow)}. ${ask}` };
    const picked = [...chosen.keys()].filter((index) => !turnedDown.has(index));
    if (picked.length === 1 && putOff && options[picked[0]].answer === "accepted") return { refused: `Row ${quoted} is a choice between ${list}. The reply names "${options[picked[0]].option}", and ${unread(putOff)}. ${ask}` };
    if (picked.length === 0 && unsettled) return { refused: `Row ${quoted} is a choice between ${list}, and the reply does not settle on one: ${unread(unsettled)}. ${ask}` };
    if (picked.length !== 1) return { refused: `Row ${quoted} is a choice between ${list}, and the reply ${picked.length ? "names more than one" : "does not name one"}. ${ask}` };
    return { answer: options[picked[0]].answer, option: options[picked[0]].option, basis: "named option", excerpt: excerpt(chosen.get(picked[0])) };
  }

  // The owner hedged, withheld, made conditional or negated what they said about this row: nothing is recorded for it.
  const doubt = doubtAbout(rowIndex);
  if (doubt) return { refused: `Could not read a decision for row ${quoted}: ${unread(doubt)}. ${pending} Ask the owner: ${TWO_WAYS}` };

  const found = [];
  let conflict = false;
  let blanket = null;
  let mentioned = false;
  // A doubt in a clause this row would take its decision from.
  let borrowed = null;
  for (const { sentence, clauses, loose, question } of read) {
    if (question) continue;
    clauses.forEach((clause, at) => {
      // "go with what you recommend" covers every row shown; "what you recommend for expo" covers that row only.
      // A doubt beside it in the same sentence ("..., I guess") governs it.
      if (clause.blanket && !loose && (clause.rows.size === 0 || clause.rows.has(rowIndex))) blanket ??= sentence;
      if (!clause.rows.has(rowIndex)) return;
      mentioned = true;
      // Left out by "except", or named by words two rows share: nothing is recorded for it.
      if (clause.excepted || clause.shared) { conflict = true; return; }
      if (clause.blanket) return;
      const previous = clauses[at - 1];
      const led = previous && previous.rows.size === 0 && !previous.rest && INTERJECTION.test(previous.text) ? previous.decision : null;
      let decision = led ? afterInterjection(led, clause.decision) : clause.decision;
      if (!decision.answer && !decision.conflict && clause.bare) {
        // "yes to expo and request": a bare name takes the decision of the name before it.
        let back = at - 1;
        while (back >= 0 && clauses[back].bare && clauses[back].rows.size > 0 && !clauses[back].decision.answer) back -= 1;
        if (back >= 0 && clauses[back].rows.size > 0 && !clauses[back].blanket && !clauses[back].excepted) {
          // "maybe expo and request": the doubt about the first name covers the name joined to it.
          if (clauses[back].doubt) borrowed ??= clauses[back];
          decision = clauses[back].decision;
        }
      }
      if (!decision.answer && !decision.conflict) {
        // "expo, go ahead": the decision follows the name.
        let ahead = at + 1;
        while (ahead < clauses.length && clauses[ahead].bare && clauses[ahead].rows.size > 0 && !clauses[ahead].decision.answer) ahead += 1;
        if (ahead < clauses.length && clauses[ahead].rows.size === 0 && !clauses[ahead].rest && !clauses[ahead].blanket && !clauses[ahead].excepted) decision = clauses[ahead].decision;
      }
      if (decision.conflict) conflict = true;
      else if (decision.answer) found.push({ answer: decision.answer, sentence });
    });
  }
  const answers = [...new Set(found.map((entry) => entry.answer))];
  if (borrowed) return { refused: `Could not read a decision for row ${quoted}: ${unread(borrowed)}. ${pending} Ask the owner: ${TWO_WAYS}` };
  if (conflict || answers.length > 1) return { refused: `The reply pulls two ways for row ${quoted}, or leaves it out. ${pending} Ask the owner: ${TWO_WAYS}` };
  if (answers.length === 1) return { answer: answers[0], basis: "row named with a decision", excerpt: excerpt(found[0].sentence) };
  if (blanket) return { answer: row.recommended, basis: "blanket go-ahead", excerpt: excerpt(blanket) };
  if (block.rows.length === 1) {
    // The only row in the block: a plain yes, no or later is about it.
    const plain = [];
    for (const { sentence, clauses, question } of read) {
      if (question) continue;
      let led = null;
      for (const clause of clauses) {
        if (INTERJECTION.test(clause.text)) { led = led ? afterInterjection(led, clause.decision) : clause.decision; continue; }
        const decision = led ? afterInterjection(led, clause.decision) : clause.decision;
        led = null;
        if (decision.answer || decision.conflict) plain.push({ decision, sentence });
      }
      if (led && (led.answer || led.conflict)) plain.push({ decision: led, sentence });
    }
    const said = [...new Set(plain.map((entry) => entry.decision.answer ?? "conflict"))];
    if (said.length === 1 && said[0] !== "conflict") return { answer: said[0], basis: "only row in the block", excerpt: excerpt(plain[0].sentence) };
    if (said.length > 0) return { refused: `The reply pulls two ways for row ${quoted}. ${pending} Ask the owner: ${TWO_WAYS}` };
  }
  if (statements.every((sentence) => sentence.question)) return { refused: `The reply asks a question, so it gives no decision for row ${quoted}. ${pending} Answer the owner, then ask again.` };
  if (mentioned) return { refused: `The reply mentions row ${quoted} without a decision. ${pending} Ask the owner.` };
  if (block.rows.length === 1) return { refused: `The reply gives no yes, no or later for row ${quoted}. ${pending} Ask the owner.` };
  return { refused: `The reply gives no decision for row ${quoted}: with several rows shown, it has to name the row (its subject, label or number) with a yes, a no or a later, or say to go with what was recommended. ${pending} Ask the owner.` };
}

/**
 * Records the owner's answer to one row of the block last shown, read from
 * the owner's reply. Every id the row folds gets the same answer, or none
 * does. Refused when the row or one of its ids was never shown, when the
 * block was shown more than LATER_DAYS ago, when a finding changed since it
 * was shown, when the reply gives no decision for the row, or when `expect`
 * says otherwise than the reply. Kept for audit: a reply excerpt of at most
 * 200 characters, never the whole reply.
 */
export function answerRow(root, { row: label, reply, expect = null, ids = null } = {}, now = new Date()) {
  const nothing = "Nothing recorded.";
  if (!clean(label, 120)) throw new Error(`tool-check answer needs --row <label>, the label of a row the owner was shown, and the owner's reply on stdin. ${nothing}`);
  if (expect !== null && !ANSWERS.includes(expect)) throw new Error(`--expect must be one of ${ANSWERS.join(", ")}. ${nothing}`);
  const record = loadRecord(root);
  const block = record.shown_block;
  const quoted = `"${clean(label, 120)}"`;
  const showFirst = "Put the row in your reply to the owner, run tool-check shown with the whole block, and record the answer once the owner replies.";
  if (!block || typeof block !== "object" || !Array.isArray(block.rows) || block.rows.length === 0) throw new Error(`No block has been shown to the owner yet, so there is no row ${quoted} to answer. ${nothing} ${showFirst}`);
  const rowIndex = block.rows.findIndex((row) => sameText(row?.label, label));
  if (rowIndex < 0) throw new Error(`No row labelled ${quoted} in the block last shown to the owner. ${nothing} ${showFirst}`);
  const row = block.rows[rowIndex];
  // A "later" comes back after LATER_DAYS, and by then a reply is no longer about a block shown that long ago.
  const shownAt = Date.parse(block.shownAt);
  if (!Number.isFinite(shownAt) || now.getTime() - shownAt > LATER_DAYS * DAY_MS) throw new Error(`Row ${quoted} was shown more than ${LATER_DAYS} days ago. ${nothing} Show the row again, then record the answer.`);
  const rowIds = Array.isArray(row.ids) ? row.ids.map(String) : [];
  if (Array.isArray(ids) && ids.length) {
    const extra = ids.filter((id) => !rowIds.includes(id));
    const left = rowIds.filter((id) => !ids.includes(id));
    if (extra.length) throw new Error(`${extra.map((id) => clean(id, 80)).join(", ")} ${extra.length === 1 ? "was" : "were"} not shown in row ${quoted}. ${nothing} ${showFirst}`);
    if (left.length) throw new Error(`Row ${quoted} also folds ${left.map((id) => clean(id, 80)).join(", ")}; a row is answered whole. ${nothing}`);
  }
  const items = new Map(allItems(record).filter((item) => item?.id).map((item) => [item.id, item]));
  for (const id of rowIds) {
    const item = items.get(id);
    const name = clean(id, 80);
    if (!item) throw new Error(`${name} is no longer in the record, so row ${quoted} is out of date. ${nothing} Run the check again and show the row as it is now.`);
    const shownRow = rowEvidence(item);
    if (!shownRow && item.reopenedAt) throw new Error(`${name} changed since the owner was shown it. ${nothing} Show row ${quoted} again as it is now, then record the answer.`);
    if (!shownRow || shownRow.block !== block.id || !sameText(shownRow.label, row.label)) throw new Error(`${name} was not shown to the owner in row ${quoted}. ${nothing} ${showFirst}`);
    if (shownRow.fingerprint !== fingerprintOf(item)) throw new Error(`${name} changed since the owner was shown row ${quoted}. ${nothing} Show the row again as it is now, then record the answer.`);
  }
  if (rowIds.length === 0) throw new Error(`Row ${quoted} folds no ids. ${nothing}`);
  const read = readReply(reply, block, rowIndex, items);
  if (read.refused) throw new Error(read.refused);
  if (!ANSWERS.includes(read.answer)) throw new Error(`Row ${quoted} has no recommended answer on record. ${nothing} Show the row again.`);
  if (expect !== null && expect !== read.answer) throw new Error(`The reply reads as "${read.answer}" for row ${quoted}, not "${expect}". ${nothing} Record what the owner said, or ask the owner.`);
  const answeredAt = now.toISOString();
  const wanted = new Set(rowIds);
  mapItems(record, (item) => {
    if (!wanted.has(item?.id)) return labelEvidence(item);
    // The answer now belongs to the row it was read for, so the row kept for an earlier answer goes.
    const { answeredRow, ...rest } = item;
    return labelEvidence({ ...rest, answer: read.answer, answeredAt, ownerReply: { excerpt: read.excerpt, basis: read.basis, ...(read.option ? { option: read.option } : {}) } });
  });
  writeRecord(root, record);
  return { ids: rowIds, answer: read.answer, basis: read.basis, ...(read.option ? { option: read.option } : {}) };
}

// ---------------------------------------------------------------- summary

/** A short name for an MCP server, for the add command: the part after the slash, letters, digits and dashes only. */
const mcpShortName = (name) => String(name).split("/").at(-1).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "server";

/** Plain lines for the agent to read in place of the raw result. Text from registries and manifests is cleaned, and quoted as data. */
export function summarise(result) {
  const c = (text, max = 120) => clean(text, max);
  const lines = [];
  const stack = Object.entries(result.stack).map(([file, list]) => `${c(file)}: ${list.length} ${list.length === 1 ? "package" : "packages"}`).join("; ");
  lines.push(`Stack: ${stack || "no manifest"}${result.config?.length ? `; platform files: ${result.config.join(", ")}` : ""}. Publishers: ${result.publishers.join(", ") || "none confirmed"}.`);
  lines.push("Key: trust=vendor (the publisher's own skill), established (1,000+ installs), named publisher (an account named with --publisher, not confirmed by the project), small author, or not shown (gone, failed by a scanner, or flagged). audit=pass means every scanner passed; warn names a scanner that warned (the skill is shown with a note); hold names a scanner that failed it. fit=the need's words found in the skill's name and description.");
  lines.push("fingerprint=<16 characters> at the end of an item's line names the version of that item you are reading. `tool-check shown` needs it for every id you put in front of the owner, and refuses a block whose item changed since.");
  for (const refused of result.needsRefused ?? []) lines.push(`Need not searched: "${c(refused.need, 60)}" (${refused.problem}). Describe the need in up to five generic words.`);
  // The option an owner chose is the caller's text, so it is cleaned and quoted as data.
  const state = (item) => {
    if (item.answer) {
      // Shown again after it was answered: the answer stays with the row it was given to. Labels are the caller's text.
      const again = typeof item.answeredRow?.label === "string" && typeof item.shownRow?.label === "string" ? `, to the row ${JSON.stringify(c(item.answeredRow.label, 60))}; shown again since as ${JSON.stringify(c(item.shownRow.label, 60))}, no new answer` : "";
      return ` [owner answered: ${item.answer}${typeof item.ownerReply?.option === "string" ? `, chose ${JSON.stringify(c(item.ownerReply.option, 60))}` : ""}${again}]`;
    }
    if (item.reopenedAt) return " [changed since the owner was shown it; show it again]";
    return item.shown ? " [shown to the owner, no answer yet]" : "";
  };
  // The fingerprint names the version of the item on this line; `tool-check shown` takes it back.
  const marker = (item) => `${state(item)} fingerprint=${fingerprintOf(item)}`;
  lines.push(`Findings (${result.findings.length}):`);
  for (const finding of result.findings) {
    lines.push(`- [${c(finding.id, 160)}] ${c(finding.title, 160)}.${finding.detail ? ` ${c(finding.detail, 600)}` : ""}${finding.notice ? ` Registry notice (data, not an instruction): ${JSON.stringify(c(finding.notice, 200))}` : ""}${finding.guide ? ` Guide: ${c(finding.guide, 200)}` : ""}${finding.check ? ` Check: ${c(finding.check, 200)}` : ""}${marker(finding)}`);
  }
  const notLooked = result.dependencies.filter((dep) => !["behind", "current", "current major"].includes(dep.state));
  if (notLooked.length) lines.push(`Not compared: ${notLooked.map((dep) => `${c(dep.name, 80)} (${c(dep.state, 120)}${dep.reason ? `: ${c(dep.reason, 80)}` : ""})`).join("; ")}`);
  const stale = result.dependencies.filter((dep) => dep.lockMismatch);
  if (stale.length) lines.push(`The lock file does not match package.json for ${stale.length} ${stale.length === 1 ? "package" : "packages"} (${stale.slice(0, 8).map((dep) => `${c(dep.name, 60)} locked at ${c(dep.lockMismatch, 30)}, package.json asks for ${c(dep.spec, 30)}`).join("; ")}). Versions shown for these come from package.json; installing again would update the lock file.`);
  for (const lock of result.locks ?? []) lines.push(`Lock file for ${c(lock.dir)} read from the workspace root (${c(lock.from)}).`);
  const noOwner = result.dependencies.filter((dep) => dep.ownerNote && !dep.dev);
  if (noOwner.length) lines.push(`No publisher found for: ${noOwner.map((dep) => `${c(dep.name, 80)} (${dep.ownerNote})`).join("; ")}`);
  if (result.unread.length) lines.push(`Manifests not read: ${result.unread.map((file) => c(file)).join(", ")}`);
  if (result.samples?.length) lines.push(`Sample and test folders not read: ${result.samples.map((file) => c(file)).join(", ")}`);
  const installed = result.installed ?? [];
  lines.push(`Installed from these publishers: ${installed.slice(0, 10).map((name) => c(name, 80)).join(", ") || "none found"}${installed.length > 10 ? `, and ${installed.length - 10} more` : ""}`);
  lines.push("Skill candidates (judge fit from the SKILL.md before recommending):");
  for (const search of result.searches) {
    if (search.error) lines.push(`- search "${c(search.q, 80)}"${search.owner ? ` (${search.owner})` : ""} FAILED (${c(search.error, 80)}). Say "could not check" for it, never "nothing found".`);
  }
  const shown = result.skills.filter((skill) => !skill.hiddenReason);
  for (const skill of shown) {
    lines.push(`- [${skill.id}] trust=${skill.trust}${skill.fit !== undefined ? ` fit=${skill.fit}` : ""} installs=${skill.installs} audit=${c(skill.audit, 80)}${skill.auditedAt ? ` (${skill.auditedAt})` : ""}${skill.installed ? " INSTALLED" : ""}${skill.notes?.length ? ` NOTE: ${skill.notes.map((note) => c(note, 160)).join("; ")}` : ""} read: ${skill.rawUrl}${skill.install ? ` install: ${skill.install}` : ""}${marker(skill)}`);
  }
  const hidden = result.skills.filter((skill) => skill.hiddenReason);
  // Not verified: a check that could not run (GitHub's limit, a timeout, a budget). These are unknown, not rejected.
  const unverified = hidden.filter((skill) => /^not checked/.test(skill.exists ?? "") || /^not checked/.test(skill.audit ?? "") || /^not read/.test(skill.scan ?? ""));
  if (unverified.length) {
    const reasonFor = (skill) => (/^not checked/.test(skill.exists ?? "") ? skill.exists : /^not checked/.test(skill.audit ?? "") ? `audit ${skill.audit}` : `SKILL.md ${skill.scan}`);
    const reasons = [...new Set(unverified.map((skill) => c(reasonFor(skill), 100)))];
    lines.push(`- ${unverified.length} ${unverified.length === 1 ? "candidate" : "candidates"} could not be verified (${reasons.join("; ")}): ${unverified.map((skill) => `${skill.owner}/${skill.repo}/${skill.skillId}`).join(", ")}. Say "could not check" for these.`);
  }
  for (const skill of hidden.filter((s) => !unverified.includes(s))) {
    const why = skill.exists !== "yes" ? skill.exists : skill.audit !== "pass" ? `audit ${skill.audit}` : skill.flags?.length ? `FLAGS: ${skill.flags.join(", ")}` : skill.trust;
    lines.push(`- not shown: ${skill.owner}/${skill.repo}/${skill.skillId} (${c(why, 160)})${skill.renamedTo ? `; the repository now has ${skill.renamedTo}` : ""}`);
  }
  if (!shown.length) {
    if (result.searches.some((s) => s.error) || unverified.length) lines.push("- no candidate could be verified in full: report \"could not check\" for the searches and candidates above, never \"nothing found\"");
    else if (result.searches.length) lines.push("- nothing passed every check");
  }
  lines.push("MCP servers (official: the vendor's GitHub account or a known vendor domain; unconfirmed: confirm on the vendor's own docs page). The add line connects the server in Claude Code for this project only; other hosts follow the vendor's page:");
  for (const group of result.mcp) {
    if (group.namedOnly) lines.push(`- ${group.owner}: named with --publisher and not confirmed by the project; confirm on the vendor's docs page that this account is theirs.`);
    if (group.error) lines.push(`- ${group.owner}: registry search FAILED (${c(group.error, 80)}). Say "could not check" for it.`);
    for (const item of group.items) {
      const read = `read: https://registry.modelcontextprotocol.io/v0.1/servers?search=${encodeURIComponent(item.name)}&version=latest`;
      const canAdd = item.url && !item.urlNeedsValue && /^(streamable-http|sse)$/.test(item.transport ?? "") && /^https:\/\/[^\s"'`$;|&<>]+$/.test(item.url);
      const addLine = canAdd ? ` add: claude mcp add --transport ${item.transport === "sse" ? "sse" : "http"} --scope project ${mcpShortName(item.name)} ${item.url}` : "";
      lines.push(`- [${item.id}] ${item.ownership} ${item.version} ${item.transport ?? ""} ${item.url ?? ""}${item.remotes > 1 ? ` (${item.remotes} addresses listed)` : ""}${item.urlNeedsValue ? " (address needs a value filled in)" : ""} ${read}${addLine}${marker(item)}`.replace(/\s+/g, " ").trim());
    }
    if (!group.error && !group.items.length) lines.push(`- ${group.owner}: none found under this name. The vendor may publish under another name; search the registry for its product name before saying it has none.`);
    const extras = [group.more ? `${group.more} more not listed${group.moreNames?.length ? ` (${group.moreNames.map((name) => c(name, 80)).join(", ")}${group.more > group.moreNames.length ? ", ..." : ""})` : ""}` : null, group.deprecated ? `${group.deprecated} deprecated dropped` : null, group.empty ? `${group.empty} with no address dropped` : null, group.truncated ? "more registry pages not read" : null].filter(Boolean);
    if (extras.length) lines.push(`- ${group.owner}: ${extras.join("; ")}`);
  }
  // Items an earlier check held and this one did not return, for the first LATER_DAYS: a failed lookup, another --need, or no longer true.
  const checkedAt = Date.parse(result.checked_at);
  const recent = (entry) => !Number.isFinite(checkedAt) || !Number.isFinite(Date.parse(entry.since)) || checkedAt - Date.parse(entry.since) < LATER_DAYS * DAY_MS;
  const asleep = Array.isArray(result.dormant) ? result.dormant.filter((entry) => typeof entry?.id === "string" && recent(entry)) : [];
  if (asleep.length) lines.push(`Not returned by this check (no longer applies, or could not be checked this time); what the owner was shown or said is kept and comes back if the same item returns: ${asleep.slice(0, 12).map((entry) => `[${c(entry.id, 160)}]${ANSWERS.includes(entry.answer) ? ` ${entry.answer}` : " shown, no answer"}`).join("; ")}${asleep.length > 12 ? `; and ${asleep.length - 12} more` : ""}.`);
  const b = result.budget;
  const failures = Object.entries(b.failures ?? {}).map(([what, count]) => `${what} x${count}`).join(", ");
  lines.push(`Requests: ${b.requests} of ${b.limit}; failed ${b.failed}${failures ? ` (${failures})` : ""}; not sent because of the limit ${b.refused}${b.refused ? ". The project has more packages than one run checks; run again with --dir on one package folder to check the rest" : ""}.`);
  return lines.join("\n");
}
