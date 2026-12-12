/**
 * Temporary folders for tests. Every test makes its folders here, and each
 * one is removed when the test file's process ends (or when its test ends,
 * with tempDirFor).
 *
 * Until 7.0 the tests made folders straight under the system temp folder and
 * half the files never removed them: one full run left 1,764 folders, 3.3 GB,
 * and on 11 December 2026 a machine running several suites at once filled its
 * disk. tests/temp-cleanup.test.mjs holds every test to this helper and runs
 * a sample of the suite to prove nothing is left behind.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const made = new Set();
let registered = false;

/**
 * Removes a folder and everything in it. A test that took away its own
 * permissions to make a folder unreadable gets them back first, so the
 * folder still goes.
 */
export function removeTree(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true });
    return;
  } catch {}
  const reopen = (entry) => {
    let stat;
    try { stat = fs.lstatSync(entry); } catch { return; }
    if (!stat.isDirectory()) return;
    try { fs.chmodSync(entry, 0o700); } catch {}
    let names = [];
    try { names = fs.readdirSync(entry); } catch {}
    for (const name of names) reopen(path.join(entry, name));
  };
  reopen(target);
  try { fs.rmSync(target, { recursive: true, force: true }); } catch {}
}

const removeAll = () => {
  for (const folder of made) removeTree(folder);
  made.clear();
};

/** A new folder under the system temp folder, removed when this process ends. */
export function tempDir(prefix = "so-test-") {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.add(folder);
  if (!registered) {
    registered = true;
    process.on("exit", removeAll);
  }
  return folder;
}

/** A new folder removed as soon as test `t` ends, and at exit if that never runs. */
export function tempDirFor(t, prefix) {
  const folder = tempDir(prefix);
  t.after(() => {
    removeTree(folder);
    made.delete(folder);
  });
  return folder;
}
