#!/usr/bin/env node
/**
 * Rewrites the pinned payload digest in the developer update runtime.
 *
 * The digest is what lets an installed plugin be recognised as exactly the
 * reviewed payload rather than something that merely shares a version number.
 * It must therefore stay a real gate. Keeping a one-command fix beside it is
 * what stops that gate from stranding the next contributor: edit source, run
 * this, commit both.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { developerPayloadDigest } from "../developer-update/build.mjs";
import { isMainModule } from "../src/is-main.mjs";

const ROOT = path.dirname(path.dirname(fs.realpathSync(fileURLToPath(import.meta.url))));
const RUNTIME = path.join(ROOT, "developer-update", "runtime", "developer-upgrade.mjs");
const PATTERN = /^export const PAYLOAD_DIGEST = "[a-f0-9]{64}";$/m;

export const syncPayloadDigest = ({ root = ROOT, write = true } = {}) => {
  const actual = developerPayloadDigest(root);
  const source = fs.readFileSync(RUNTIME, "utf8");
  const current = source.match(/PAYLOAD_DIGEST = "([a-f0-9]{64})"/)?.[1] ?? null;
  if (current === actual) return { changed: false, digest: actual };
  if (!PATTERN.test(source)) throw new Error("The payload digest declaration could not be found.");
  if (write) fs.writeFileSync(RUNTIME, source.replace(PATTERN, `export const PAYLOAD_DIGEST = "${actual}";`), "utf8");
  return { changed: true, digest: actual, previous: current };
};

/**
 * New files git does not track yet. The payload is the tracked files, so a
 * digest pinned while one of these exists leaves it out, and the commit that
 * then adds the file no longer matches its own pin. That happened on
 * 29 November 2026 and failed four CI jobs.
 */
export const untrackedFiles = (root = ROOT) => {
  const listed = spawnSync("git", ["ls-files", "--others", "--exclude-standard", "-z"], { cwd: root, encoding: "utf8" });
  if (listed.status !== 0) return [];
  return listed.stdout.split("\0").filter(Boolean);
};

const invokedDirectly = isMainModule(import.meta.url);

if (invokedDirectly) {
  const untracked = untrackedFiles();
  if (untracked.length) {
    process.stderr.write(`The digest was not changed: ${untracked.length} new file(s) are not tracked by git yet, so the digest would leave them out.\n${untracked.slice(0, 20).map((file) => `  ${file}`).join("\n")}\nRun "git add" on them (or ignore them), then run this again.\n`);
    process.exit(1);
  }
  const result = syncPayloadDigest();
  process.stdout.write(result.changed
    ? `Payload digest updated to ${result.digest}. Commit developer-update/runtime/developer-upgrade.mjs with your change.\n`
    : `Payload digest is already current (${result.digest}).\n`);
}
