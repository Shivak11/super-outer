/**
 * Major-version detection (plan §9): every major version is also a CI
 * overhaul.
 *
 * A major bump is found in the project's own version (package.json,
 * pyproject.toml, Cargo.toml, plugin.json, .claude-plugin/plugin.json), in a
 * direct dependency or in a runtime or SDK pin, read from every lockfile,
 * manifest and pin src/version-sources.mjs knows (npm, pnpm, yarn, Python,
 * Rust, Go, Ruby, PHP, Swift, CocoaPods, Dart, Gradle and Android), comparing
 * the main branch with the working tree. Under 1.0 the minor number is the
 * breaking one (0.4 -> 0.5 is major), as semantic versioning has it; for
 * Python and Ruby themselves the minor number always is (3.11 -> 3.12).
 *
 * A version file that changed but could not be read is named in the result,
 * and the release check then says to check it by hand rather than claiming
 * no overhaul is needed.
 *
 *   super-outer release check [dir] [--base <ref>]
 *
 * On a major bump the release check adds the CI overhaul to the release
 * record as a required step: a proof obligation in
 * `.engineering/super-outer/proof-obligations.json`, which stays open (and
 * keeps the work from closing as proved) until the overhaul is evidenced.
 * The same id is recorded once however often the check runs.
 */

import fs from "node:fs";
import path from "node:path";

import { defaultGit, mainRef, readFromRef } from "./gates.mjs";
import { readObligations, recordObligation } from "./sequencing.mjs";
import { UNREAD_VERSION_FILES, VERSION_SOURCES, isRequirementsFile, readRequirements, readSide, schemeFor } from "./version-sources.mjs";

const VERSION_FILES = Object.freeze(["package.json", "pyproject.toml", "Cargo.toml", "plugin.json", ".claude-plugin/plugin.json"]);

/** The CI overhaul's steps, in order (plan §9). */
export const CI_OVERHAUL_STEPS = Object.freeze([
  "Inventory every test: runtime, last real failure, flakiness, and what it protects",
  "Regroup tests by the behaviour they protect, never under release names; merge duplicates; turn clusters of examples on one promise into a property test",
  "Remove a test only with proof: the slimmed suite catches every answer key and kills at least as many mutants as the old one",
  "Lanes: a required lane on every push within 5 minutes, a release lane within 15, and a nightly lane",
  "Flaky tests: find the root cause or delete the test and record why; no retries, no sleeps",
]);

const readText = (root, file) => {
  try { return fs.readFileSync(path.join(root, file), "utf8"); } catch { return null; }
};

/** The project's own version in one version file's text, or null. */
export function projectVersion(file, text) {
  if (!text) return null;
  if (file.endsWith(".json")) {
    try { const value = JSON.parse(text)?.version; return typeof value === "string" ? value : null; } catch { return null; }
  }
  const section = file === "Cargo.toml" ? /^\[package\]/m : /^\[(?:project|tool\.poetry)\]/m;
  const start = text.search(section);
  if (start === -1) return null;
  const rest = text.slice(start).split("\n").slice(1);
  for (const line of rest) {
    if (/^\s*\[/.test(line)) break;
    const match = line.match(/^\s*version\s*=\s*"([^"]+)"/);
    if (match) return match[1];
  }
  return null;
}

/** A version with missing parts as zero: "19" -> 19.0.0, "3.12" -> 3.12.0, "^18.2" -> 18.2.0; null when there is no number. */
export function looseVersion(text) {
  const match = String(text ?? "").trim().replace(/^[~^>=<!\s]+/, "").match(/^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2] ?? 0), patch: Number(match[3] ?? 0) };
}

/** The breaking part of a version: the major number, or under 1.0 the minor (0.0.x: the patch). */
export function breakingPart(version) {
  const parsed = looseVersion(version);
  if (!parsed) return null;
  if (parsed.major > 0) return `${parsed.major}`;
  if (parsed.minor > 0) return `0.${parsed.minor}`;
  return `0.0.${parsed.patch}`;
}

/**
 * True when `to` crosses a breaking boundary above `from`. With the "minor"
 * scheme (Python and Ruby themselves) a new minor number is breaking too.
 */
export function isMajorBump(from, to, { scheme = "semver" } = {}) {
  const a = looseVersion(from);
  const b = looseVersion(to);
  if (!a || !b) return false;
  if (b.major !== a.major) return b.major > a.major;
  if (scheme === "minor") return b.minor > a.minor;
  if (a.major > 0) return false;
  if (b.minor !== a.minor) return b.minor > a.minor;
  if (a.minor > 0) return false;
  return b.patch > a.patch;
}

const highest = (list) => list.reduce((best, entry) => {
  const a = looseVersion(best.version);
  const b = looseVersion(entry.version);
  if (!a || !b) return best;
  for (const key of ["major", "minor", "patch"]) if (a[key] !== b[key]) return b[key] > a[key] ? entry : best;
  return best;
});

/** Entries grouped by what they name: one runtime, or one ecosystem's dependency. */
const byKey = (entries) => {
  const out = new Map();
  for (const entry of entries) {
    const key = `${entry.kind}\u0000${entry.ecosystem}\u0000${entry.name}`;
    if (!out.has(key)) out.set(key, []);
    out.get(key).push(entry);
  }
  return out;
};

/**
 * Compare one name on both sides: from the same file when both sides have
 * one (a lockfile before a manifest's range), else the best each side has.
 */
function compareKey(before, now) {
  const files = (list) => new Map([...new Set(list.map((entry) => entry.file))].map((file) => [file, highest(list.filter((entry) => entry.file === file))]));
  const was = files(before);
  const is = files(now);
  const common = [...is.keys()].filter((file) => was.has(file)).sort((a, b) => Number(is.get(b).lock) - Number(is.get(a).lock));
  if (common.length) return { from: was.get(common[0]), to: is.get(common[0]) };
  const pick = (map) => [...map.values()].sort((a, b) => Number(b.lock) - Number(a.lock))[0];
  return { from: pick(was), to: pick(is) };
}

/**
 * What crossed a major version between `ref` (the main branch, or `--base`)
 * and the working tree: the project's own version, direct dependencies and
 * runtimes. `not_read` names version files no reader understands that
 * changed; `unparsed` names known ones that changed but could not be read.
 */
export function detectMajorBump(root, { base, git = defaultGit } = {}) {
  const ref = mainRef(root, { base, git });
  const memo = (read) => {
    const cache = new Map();
    return (file) => {
      if (!cache.has(file)) cache.set(file, read(file));
      return cache.get(file);
    };
  };
  const before = memo((file) => readFromRef(root, ref, file, { git }));
  const current = memo((file) => readText(root, file));
  const project = [];
  for (const file of VERSION_FILES) {
    const from = projectVersion(file, before(file));
    const to = projectVersion(file, current(file));
    if (from && to && isMajorBump(from, to)) project.push({ file, from, to });
  }
  let rootNow = [];
  try { rootNow = fs.readdirSync(root); } catch { rootNow = []; }
  let rootThen = [];
  if (ref) { try { rootThen = String(git(root, ["ls-tree", "--name-only", ref]) ?? "").split("\n").filter(Boolean); } catch { rootThen = []; } }
  const requirements = [...new Set([...rootNow, ...rootThen].filter(isRequirementsFile))].sort();
  const sources = [...VERSION_SOURCES, ...requirements.map((file) => ({ file, read: readRequirements }))];
  const then = readSide(sources, before);
  const now = readSide(sources, current);
  const changed = (file) => before(file) !== current(file);
  const dependencies = [];
  const thenByKey = byKey(then.entries);
  for (const [key, list] of byKey(now.entries)) {
    const earlier = thenByKey.get(key);
    if (!earlier) continue;
    const { from, to } = compareKey(earlier, list);
    if (from && to && isMajorBump(from.version, to.version, { scheme: schemeFor(to) })) {
      dependencies.push({ name: to.name, from: from.version, to: to.version, file: to.file, ...(to.kind === "runtime" ? { kind: "runtime" } : {}) });
    }
  }
  dependencies.sort((a, b) => a.name.localeCompare(b.name));
  const unparsed = [...new Set([...then.unreadable, ...now.unreadable])].filter(changed).sort();
  const notRead = UNREAD_VERSION_FILES.filter((file) => (current(file) !== null || before(file) !== null) && changed(file));
  const read = [...new Set([...then.present, ...now.present])].filter((file) => !unparsed.includes(file)).sort();
  return {
    main: ref,
    major: project.length > 0 || dependencies.length > 0,
    project,
    dependencies,
    read,
    ...(notRead.length ? { not_read: notRead } : {}),
    ...(unparsed.length ? { unparsed } : {}),
  };
}

/** Version files that changed but could not be read, so a person checks them. */
export const uncheckedFiles = (bump) => [...(bump.not_read ?? []), ...(bump.unparsed ?? [])];

const describe = (bump) => [
  ...bump.project.map((item) => `the project's own version ${item.from} → ${item.to} (${item.file})`),
  ...bump.dependencies.map((item) => `${item.name} ${item.from} → ${item.to}`),
].join("; ");

/** The obligation id for a bump: one per version reached, so a second run records nothing new. */
export const overhaulId = (bump) => {
  const target = bump.project[0]?.to ?? bump.dependencies.map((item) => `${item.name}-${breakingPart(item.to)}`).join("-");
  return `ci-overhaul-${String(target).replace(/[^A-Za-z0-9.]+/g, "-").replace(/^-+|-+$/g, "")}`.slice(0, 120);
};

/**
 * The release check: on a major bump, add the CI overhaul to the release
 * record as a required step. Writes only on a major bump, and only when the
 * obligation is not already there.
 */
export function releaseCheck(root, { base, git = defaultGit, now = () => new Date() } = {}) {
  const bump = detectMajorBump(root, { base, git });
  const unchecked = uncheckedFiles(bump);
  const byHand = unchecked.length ? ` Could not read ${unchecked.join(", ")}, which changed: check ${unchecked.length === 1 ? "it" : "them"} for a major upgrade by hand, since a major upgrade there also needs the CI overhaul.` : "";
  if (!bump.major) {
    if (!bump.main) return { ...bump, required_steps: [], says: "This repository has no main branch to compare with, so no version change can be seen." };
    return {
      ...bump,
      required_steps: [],
      ...(unchecked.length ? { check_by_hand: unchecked } : {}),
      says: unchecked.length
        ? `No major version change in the files read against ${bump.main}.${byHand}`
        : `No major version change against ${bump.main}, so this release needs no CI overhaul.`,
    };
  }
  const id = overhaulId(bump);
  const existing = readObligations(root).obligations.find((entry) => entry.id === id);
  if (!existing) {
    recordObligation(root, {
      id,
      decision: `A major version (${describe(bump)}) is also a CI overhaul`,
      answer: "required before this release is called done",
      provenBy: `The CI overhaul: ${CI_OVERHAUL_STEPS.join("; ")}`,
      now: now().toISOString(),
    });
  }
  const entry = readObligations(root).obligations.find((item) => item.id === id);
  return {
    ...bump,
    release_record: ".engineering/super-outer/proof-obligations.json",
    required_steps: [{ id, status: entry?.status ?? "UNPROVEN", steps: CI_OVERHAUL_STEPS, recorded: !existing }],
    ...(unchecked.length ? { check_by_hand: unchecked } : {}),
    says: `This is a major version (${describe(bump)}), so the CI overhaul is a required step of the release. It stays open until the overhaul is evidenced.${byHand}`,
  };
}
