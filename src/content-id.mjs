/**
 * The identity of the exact content of a working tree, for tying a test run
 * to what it ran on (src/verification-stamp.mjs). Kept apart so the test
 * runner loads nothing else.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const gitText = (root, args, input) => execFileSync("git", ["-C", root, ...args], {
  encoding: "utf8", input, maxBuffer: 256 * 1024 * 1024, timeout: 30_000,
  stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
});

/**
 * A digest of the content git sees in the working tree: every path that is
 * tracked or untracked-but-not-ignored, with its blob id. Two working trees
 * with the same files give the same id whatever is committed. Null outside a
 * git repository.
 */
export function contentId(root) {
  try {
    const blobs = new Map();
    for (const record of gitText(root, ["ls-files", "-s", "-z"]).split("\0")) {
      if (!record) continue;
      const tab = record.indexOf("\t");
      const [, blob] = record.slice(0, tab).split(" ");
      blobs.set(record.slice(tab + 1), blob);
    }
    const changed = new Set([
      ...gitText(root, ["diff", "--name-only", "-z"]).split("\0"),
      ...gitText(root, ["ls-files", "--others", "--exclude-standard", "-z"]).split("\0"),
    ].filter(Boolean));
    const present = [];
    for (const file of changed) {
      let stat = null;
      try { stat = fs.lstatSync(path.join(root, file)); } catch { stat = null; }
      if (stat && (stat.isFile() || stat.isSymbolicLink())) present.push(file);
      else blobs.delete(file);
    }
    if (present.length) {
      const ids = gitText(root, ["hash-object", "--stdin-paths"], `${present.join("\n")}\n`).trim().split("\n");
      present.forEach((file, index) => blobs.set(file, ids[index]));
    }
    const hash = createHash("sha256");
    for (const file of [...blobs.keys()].sort()) hash.update(`${file}\0${blobs.get(file)}\n`);
    return hash.digest("hex");
  } catch {
    return null;
  }
}
