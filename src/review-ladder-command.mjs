/**
 * `super-outer ladder`: the review tier of a change, read from its diff, the
 * files it touches, the owner's words and the REVIEW.md triggers on the main
 * branch (a change never edits its own checks). Read-only: it runs git and
 * writes nothing.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { routeTask } from "./router.mjs";
import { classifyChange, parseReviewTriggers } from "./review-ladder.mjs";

export const LADDER_HELP = [
  "super-outer ladder [--request <the owner's words> | --request-file <file>] [--base <ref>] [--head <ref>] [--follow-up] [--adds-behaviour] [--root <directory>]",
  "  Prints the review tier of the change from --base (default: where this branch left the main branch) to --head (default: the working tree, uncommitted changes included).",
  "  --follow-up: the change continues work already reviewed. --adds-behaviour: the change adds behaviour (a T1 becomes T2).",
].join("\n");

const PATCH_LIMIT = 2 * 1024 * 1024;
const git = (cwd, args, { limit = PATCH_LIMIT } = {}) => {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: limit * 2, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
  return result.status === 0 ? result.stdout : null;
};

/** The main branch to read REVIEW.md from and to diff against: origin's default, then main, then master. */
export function mainRef(root) {
  const remoteHead = git(root, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"])?.trim();
  for (const ref of [remoteHead, "origin/main", "main", "origin/master", "master"].filter(Boolean)) {
    if (git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])) return ref;
  }
  return null;
}

const parseNameStatus = (text) => String(text ?? "").split("\n").filter(Boolean).map((line) => {
  const [status, ...rest] = line.split("\t");
  return { status: status[0], path: rest.at(-1) };
}).filter((file) => file.path);

/** Untracked files count as added: a new file is part of the change before it is committed. */
const untracked = (root) => String(git(root, ["ls-files", "--others", "--exclude-standard"]) ?? "")
  .split("\n").filter(Boolean).map((file) => ({ status: "A", path: file }));

export function readChange({ root, base, head }) {
  const main = mainRef(root);
  const from = base ?? (main ? git(root, ["merge-base", main, head ?? "HEAD"])?.trim() || main : null);
  const range = from ? (head ? [from, head] : [from]) : (head ? [`${head}^`, head] : ["HEAD"]);
  const files = parseNameStatus(git(root, ["diff", "--no-renames", "--name-status", ...range]));
  if (!head) for (const file of untracked(root)) if (!files.some((known) => known.path === file.path)) files.push(file);
  let patch = git(root, ["diff", "--no-renames", "--no-color", ...range]) ?? "";
  const truncated = patch.length > PATCH_LIMIT;
  if (truncated) patch = patch.slice(0, PATCH_LIMIT);
  const reviewMd = main ? git(root, ["show", `${main}:REVIEW.md`]) : null;
  return { main, base: from, head: head ?? "working tree", files, patch, truncated, reviewMd };
}

export async function ladderCommand(parsed, cwd) {
  if (parsed.has("help") || parsed.has("h")) return { usage: LADDER_HELP };
  const explicitRoot = parsed.get("root");
  const root = path.resolve(explicitRoot && explicitRoot !== true ? explicitRoot : (git(cwd, ["rev-parse", "--show-toplevel"])?.trim() || cwd));
  const requestFile = parsed.get("request-file");
  const request = requestFile && requestFile !== true
    ? fs.readFileSync(path.resolve(cwd, requestFile), "utf8")
    : (typeof parsed.get("request") === "string" ? parsed.get("request") : "");
  const base = typeof parsed.get("base") === "string" ? parsed.get("base") : undefined;
  const head = typeof parsed.get("head") === "string" ? parsed.get("head") : undefined;
  const change = readChange({ root, base, head });
  const route = request.trim() ? routeTask({ description: request }) : null;
  const triggers = parseReviewTriggers(change.reviewMd ?? "");
  const result = classifyChange({
    request,
    route,
    files: change.files,
    patch: change.patch,
    triggers,
    followUp: parsed.has("follow-up"),
    addsBehaviour: parsed.has("adds-behaviour"),
  });
  return {
    ...result,
    review_plan_flags: result.tier ? `--tier ${result.tier}${result.floor ? " --protected" : ""}` : null,
    change: {
      base: change.base,
      head: change.head,
      files: change.files.length,
      diff_read: change.patch.length > 0,
      diff_truncated: change.truncated,
      review_md: change.reviewMd === null ? null : `${change.main}:REVIEW.md`,
      review_md_triggers: triggers.length,
    },
  };
}
