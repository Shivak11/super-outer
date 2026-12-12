/**
 * Kit copy check (DESIGN.md §3.14 and §11, builder 5).
 *
 * harness-kit/manifest.json lists the sha256 of the raw bytes of every file
 * under harness-kit/ except itself and .DS_Store. The upstream repo writes it
 * (`kit manifest --write`); every copy checks itself against it
 * (`kit check-copy`), and optionally against the manifest published at the
 * kit's release tag in the public upstream repo.
 *
 * Node >= 20, ESM, no dependencies. The network is reached only through the
 * injectable `fetchText`; git only through the injectable `run` (spawnSync's
 * signature, argument arrays, no shell).
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { assertValid } from "./schema.mjs";
import { EXIT, KitError, sha256Hex, stableStringify } from "./util.mjs";

export const MANIFEST_FILE = "manifest.json";
export const IGNORED = Object.freeze([".DS_Store"]);
export const MANIFEST_SCHEMA = "harness-kit/manifest@1";

const byteOrder = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const toPosix = (relative) => relative.split(path.sep).join("/");

/** Every entry under kitDir: regular files and symlinks, as sorted POSIX paths. */
function walk(kitDir) {
  const files = [];
  const symlinks = [];
  const visit = (dir) => {
    for (const name of fs.readdirSync(dir).sort(byteOrder)) {
      if (IGNORED.includes(name)) continue;
      const full = path.join(dir, name);
      const relative = toPosix(path.relative(kitDir, full));
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) symlinks.push(relative);
      else if (stat.isDirectory()) visit(full);
      else if (stat.isFile()) { if (relative !== MANIFEST_FILE) files.push(relative); }
    }
  };
  visit(kitDir);
  return { files: files.sort(byteOrder), symlinks: symlinks.sort(byteOrder) };
}

/**
 * Every file under kitDir except manifest.json and .DS_Store, as sorted
 * POSIX relative paths. A symlink anywhere is refused (KitError "symlink"),
 * because its bytes depend on what it points at.
 */
export function listKitFiles(kitDir) {
  const { files, symlinks } = walk(kitDir);
  if (symlinks.length) {
    throw new KitError("symlink", `The kit holds symlinks, which a copy cannot carry byte for byte: ${symlinks.join(", ")}`, { details: { paths: symlinks } });
  }
  return files;
}

const readVersion = (kitDir) => {
  let text;
  try { text = fs.readFileSync(path.join(kitDir, "VERSION"), "utf8"); } catch {
    throw new KitError("version-missing", `No VERSION file in ${kitDir}.`, { details: { kitDir } });
  }
  return text.trim();
};

/** The manifest this kit folder should carry: kit version and sha256 of every file, keys sorted. */
export function buildManifest({ kitDir }) {
  const files = {};
  for (const relative of listKitFiles(kitDir)) files[relative] = sha256Hex(fs.readFileSync(path.join(kitDir, relative)));
  const manifest = { schema: MANIFEST_SCHEMA, kit_version: readVersion(kitDir), files };
  return assertValid("kit-manifest", manifest);
}

/** The exact bytes manifest.json holds for `manifest`: sorted keys, two-space indent, one final newline. */
export function manifestText(manifest) {
  return `${stableStringify(manifest, 2)}\n`;
}

/**
 * Kit files (listKitFiles) that git does not track, that is, files not in
 * its index: ignored or never added. null when kitDir is not inside a git
 * work tree or git cannot start, because then there is no checkout to differ
 * from. A git failure inside a work tree throws (KitError "git-failed").
 */
export function untrackedKitFiles({ kitDir, files, run = spawnSync }) {
  const git = (args) => run("git", args, { cwd: kitDir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const inside = git(["rev-parse", "--is-inside-work-tree"]);
  if (inside?.error || inside?.status !== 0 || String(inside?.stdout ?? "").trim() !== "true") return null;
  const listed = git(["ls-files", "-z", "--cached", "--", "."]);
  if (listed?.error || listed?.status !== 0) {
    throw new KitError("git-failed", `git could not list the tracked kit files in ${kitDir}: ${String(listed?.error?.message ?? listed?.stderr ?? "").trim() || `exit ${listed?.status}`}`, { details: { kitDir } });
  }
  const tracked = new Set(String(listed.stdout ?? "").split("\0").filter(Boolean));
  return (files ?? listKitFiles(kitDir)).filter((file) => !tracked.has(file));
}

/**
 * Writes harness-kit/manifest.json. Only the upstream repo may
 * (config.kit.role == "upstream"); a copy is refused with exit 2. Inside a
 * git work tree, a kit file git does not track (an ignored *.log, a file
 * never added) is refused with exit 1 and nothing is written: the manifest
 * would list a file no clean checkout has, so every copy would fail
 * check-copy with "missing". The same folder always gives the same bytes.
 * `run` (spawnSync's signature) reaches git; an addition to the §3.14
 * signature.
 */
export function writeManifest({ kitDir, config, run = spawnSync }) {
  if (config?.kit?.role !== "upstream") {
    throw new KitError("manifest-in-copy", "Only the kit's upstream repo writes manifest.json; this repo carries a copy, so it only checks it (kit check-copy).", { exit: EXIT.usage });
  }
  const untracked = untrackedKitFiles({ kitDir, files: listKitFiles(kitDir), run });
  if (untracked?.length) {
    const shown = untracked.slice(0, 10).join(", ") + (untracked.length > 10 ? ` (and ${untracked.length - 10} more)` : "");
    throw new KitError("untracked-kit-files", `manifest.json was not written: ${untracked.length} kit file(s) are not tracked by git, so a clean checkout would not have them and every copy would fail check-copy: ${shown}. Delete them or git add them, then run kit manifest --write again.`, { details: { paths: untracked } });
  }
  const manifest = buildManifest({ kitDir });
  const file = path.join(kitDir, MANIFEST_FILE);
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(temporary, manifestText(manifest), { mode: 0o644 });
    fs.renameSync(temporary, file);
  } catch (error) {
    try { fs.rmSync(temporary, { force: true }); } catch {}
    throw error;
  }
  return manifest;
}

/** The manifest.json in kitDir, parsed and checked: { manifest } or { problem }. */
function readManifest(kitDir) {
  const file = path.join(kitDir, MANIFEST_FILE);
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(file, "utf8")); } catch (error) {
    return { problem: { code: "manifest-unreadable", path: MANIFEST_FILE, actual: error.code === "ENOENT" ? "missing" : "not valid JSON" } };
  }
  try { assertValid("kit-manifest", manifest); } catch (error) {
    if (error.code !== "schema-invalid") throw error;
    return { problem: { code: "manifest-unreadable", path: MANIFEST_FILE, actual: `does not match its schema: ${error.errors[0]}` } };
  }
  return { manifest };
}

const sortProblems = (problems) => problems.sort((a, b) => byteOrder(a.path, b.path) || byteOrder(a.code, b.code));

/**
 * Checks this kit folder against its own manifest.json:
 *   changed           a listed file's bytes differ (expected and actual sha256)
 *   missing           a listed file is gone
 *   extra             a file the manifest does not list
 *   version-mismatch  VERSION differs from the manifest's kit_version
 *   manifest-unreadable, symlink
 * Returns { ok, problems, kit_version, files } with problems sorted by path.
 */
export function checkCopy({ kitDir }) {
  const problems = [];
  const { manifest, problem } = readManifest(kitDir);
  if (problem) return { ok: false, problems: [problem], kit_version: null, files: 0 };
  let listing;
  try { listing = walk(kitDir); } catch (error) {
    return { ok: false, problems: [{ code: "missing", path: ".", actual: `the kit folder cannot be read: ${error.code ?? error.message}` }], kit_version: manifest.kit_version, files: 0 };
  }
  const present = new Set(listing.files);
  const linked = new Set(listing.symlinks);
  for (const link of listing.symlinks) problems.push({ code: "symlink", path: link });
  for (const [relative, expected] of Object.entries(manifest.files)) {
    if (linked.has(relative)) continue;
    if (!present.has(relative)) { problems.push({ code: "missing", path: relative, expected }); continue; }
    const actual = sha256Hex(fs.readFileSync(path.join(kitDir, relative)));
    if (actual !== expected) problems.push({ code: "changed", path: relative, expected, actual });
  }
  for (const relative of listing.files) {
    if (!(relative in manifest.files)) problems.push({ code: "extra", path: relative, actual: sha256Hex(fs.readFileSync(path.join(kitDir, relative))) });
  }
  let version = null;
  try { version = readVersion(kitDir); } catch {}
  if (version !== manifest.kit_version) problems.push({ code: "version-mismatch", path: "VERSION", expected: manifest.kit_version, actual: version ?? "missing" });
  return { ok: problems.length === 0, problems: sortProblems(problems), kit_version: manifest.kit_version, files: Object.keys(manifest.files).length };
}

/** The raw URL of the manifest published at this kit version's tag. */
export function upstreamUrl({ upstream, version }) {
  return `https://raw.githubusercontent.com/${upstream.repo}/${upstream.tag_prefix}${version}/${upstream.manifest_path}`;
}

/** Default probe: GET a public URL with no token. Resolves { status, text }; rejects when the network fails. */
export async function fetchPublicText(url, { timeoutMs = 15_000 } = {}) {
  const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(timeoutMs), headers: { "user-agent": "harness-kit" } });
  return { status: response.status, text: await response.text() };
}

/**
 * Compares the local manifest with the one published at
 * <upstream.repo>/<tag_prefix><VERSION>/<manifest_path> (public, no token).
 *
 *   published: true   the tag holds a manifest; ok when it equals the local one exactly
 *   published: false  the tag or file is missing (404): ok unless `required`
 *   published: null   the network failed or answered oddly: ok unless `required`
 *
 * `required` (an addition to the §3.14 signature) is `--upstream required`.
 * Returns { ok, published, url, problems }.
 */
export async function checkUpstream({ kitDir, upstream, fetchText = fetchPublicText, required = false }) {
  if (!upstream?.repo || !upstream?.tag_prefix || !upstream?.manifest_path) {
    throw new KitError("upstream-missing", "The kit config names no upstream (kit.upstream).", { exit: EXIT.usage });
  }
  let version;
  try { version = readVersion(kitDir); } catch (error) {
    return { ok: false, published: null, url: null, problems: [{ code: "version-mismatch", path: "VERSION", actual: "missing" }] };
  }
  const url = upstreamUrl({ upstream, version });
  const local = readManifest(kitDir);
  if (local.problem) return { ok: false, published: null, url, problems: [local.problem] };

  let answer;
  try { answer = await fetchText(url); } catch (error) {
    return { ok: !required, published: null, url, problems: [{ code: "upstream-unreachable", path: MANIFEST_FILE, actual: String(error?.message ?? error) }] };
  }
  if (answer?.status === 404) {
    return { ok: !required, published: false, url, problems: required ? [{ code: "upstream-unpublished", path: MANIFEST_FILE, actual: `no ${upstream.tag_prefix}${version} manifest at ${url}` }] : [] };
  }
  if (answer?.status !== 200) {
    return { ok: !required, published: null, url, problems: [{ code: "upstream-unreachable", path: MANIFEST_FILE, actual: `HTTP ${answer?.status}` }] };
  }
  let published;
  try { published = assertValid("kit-manifest", JSON.parse(answer.text)); } catch {
    return { ok: false, published: true, url, problems: [{ code: "upstream-unreadable", path: MANIFEST_FILE }] };
  }
  const mine = local.manifest;
  const problems = [];
  if (published.kit_version !== mine.kit_version) problems.push({ code: "version-mismatch", path: "VERSION", expected: published.kit_version, actual: mine.kit_version });
  for (const [relative, expected] of Object.entries(published.files)) {
    if (!(relative in mine.files)) problems.push({ code: "missing", path: relative, expected });
    else if (mine.files[relative] !== expected) problems.push({ code: "changed", path: relative, expected, actual: mine.files[relative] });
  }
  for (const [relative, actual] of Object.entries(mine.files)) if (!(relative in published.files)) problems.push({ code: "extra", path: relative, actual });
  if (!problems.length && !isDeepStrictEqual(published, mine)) problems.push({ code: "changed", path: MANIFEST_FILE });
  return { ok: problems.length === 0, published: true, url, problems: sortProblems(problems) };
}
