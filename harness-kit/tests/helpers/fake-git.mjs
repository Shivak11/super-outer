/**
 * A fake cache clone over a fake GitHub world (tests/helpers/fake-github.mjs),
 * with the Git interface of git-compare.createGit:
 *   { fetch(refOrSha), revParse(rev), isAncestor(a, b), lsTree(sha, subdir), archive(sha, subdir, destDir) }
 *
 * Planted faults:
 *   archiveFrom(sha) -> another sha   archive() writes that commit's files (I5)
 *   revParseAs(rev)  -> another sha   revParse() lies about the fetched commit
 *   onFetch(sha)                      runs after a fetch (e.g. moves the branch, I4)
 *   failFetch = true                  fetch() throws fetch-failed
 */
import fs from "node:fs";
import path from "node:path";

import { KitError, gitBlobSha1 } from "../../lib/util.mjs";

const underRoot = (repoPath, root) => {
  if (!root || root === ".") return repoPath;
  const prefix = `${root}/`;
  return repoPath.startsWith(prefix) ? repoPath.slice(prefix.length) : null;
};

export function createFakeGit(world, { archiveFrom = (sha) => sha, revParseAs = null, onFetch = null, failFetch = false } = {}) {
  const fetched = new Set();
  const calls = [];
  const known = (sha) => {
    if (!world.commits.has(sha)) throw new KitError("rev-unknown", `The fake cache clone has no ${sha}.`);
    return sha;
  };
  return {
    calls,
    fetched,
    async fetch(refOrSha) {
      calls.push(["fetch", refOrSha]);
      if (failFetch) throw new KitError("fetch-failed", "fake fetch failed");
      const sha = world.commits.has(refOrSha) ? refOrSha : world.branches.get(refOrSha);
      if (!sha) throw new KitError("fetch-failed", `fake: no ${refOrSha} on the remote`);
      fetched.add(sha);
      if (onFetch) await onFetch(sha);
      return { transport: "fake" };
    },
    async revParse(rev) {
      calls.push(["revParse", rev]);
      const plain = String(rev).replace(/\^\{commit\}$/, "");
      if (revParseAs) return revParseAs(plain);
      return known(plain);
    },
    async isAncestor(a, b) {
      calls.push(["isAncestor", a, b]);
      known(a); known(b);
      return world.isAncestor(a, b);
    },
    async lsTree(sha, subdir = ".") {
      calls.push(["lsTree", sha, subdir]);
      const out = [];
      for (const [repoPath, bytes] of Object.entries(world.filesOf(known(sha)))) {
        const rel = underRoot(repoPath, subdir);
        if (rel !== null) out.push({ path: rel, blob: gitBlobSha1(bytes) });
      }
      return out;
    },
    async archive(sha, subdir, destDir) {
      calls.push(["archive", sha, subdir]);
      const source = archiveFrom(known(sha));
      fs.mkdirSync(destDir, { recursive: true });
      for (const [repoPath, bytes] of Object.entries(world.filesOf(source))) {
        const rel = underRoot(repoPath, subdir);
        if (rel === null) continue;
        const target = path.join(destDir, rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, bytes);
      }
      return destDir;
    },
  };
}
