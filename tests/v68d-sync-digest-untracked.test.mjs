// The payload digest covers tracked files only. Pinning it while a new file is
// still untracked leaves that file out, and the commit that adds the file then
// fails its own digest check in CI (29 November 2026).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { untrackedFiles } from "../scripts/sync-digest.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function repository(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "so-sync-digest-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => assert.equal(spawnSync("git", args, { cwd: dir, encoding: "utf8" }).status, 0, args.join(" "));
  git("init", "-q");
  fs.writeFileSync(path.join(dir, ".gitignore"), "ignored/\n");
  fs.writeFileSync(path.join(dir, "tracked.mjs"), "export const a = 1;\n");
  git("add", ".gitignore", "tracked.mjs");
  return { dir, git };
}

test("a new file git does not track yet is reported; tracked and ignored files are not", (t) => {
  const { dir, git } = repository(t);
  assert.deepEqual(untrackedFiles(dir), []);
  fs.writeFileSync(path.join(dir, "new test.mjs"), "export const b = 2;\n");
  fs.mkdirSync(path.join(dir, "ignored"));
  fs.writeFileSync(path.join(dir, "ignored", "report.md"), "local\n");
  assert.deepEqual(untrackedFiles(dir), ["new test.mjs"]);
  git("add", "new test.mjs");
  assert.deepEqual(untrackedFiles(dir), []);
});

test("the command refuses to pin a digest while a new file is untracked, and changes nothing", (t) => {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), "so-sync-digest-clone-"));
  t.after(() => fs.rmSync(copy, { recursive: true, force: true }));
  assert.equal(spawnSync("git", ["clone", "-q", root, copy], { encoding: "utf8" }).status, 0);
  for (const file of ["scripts/sync-digest.mjs", "src/is-main.mjs"]) fs.copyFileSync(path.join(root, file), path.join(copy, file));
  const runtime = path.join(copy, "developer-update", "runtime", "developer-upgrade.mjs");
  const before = fs.readFileSync(runtime, "utf8");
  fs.writeFileSync(path.join(copy, "tests", "brand-new.test.mjs"), "// new\n");
  const run = spawnSync(process.execPath, [path.join(copy, "scripts", "sync-digest.mjs")], { cwd: copy, encoding: "utf8" });
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /not tracked by git yet/);
  assert.match(run.stderr, /tests\/brand-new\.test\.mjs/);
  assert.equal(fs.readFileSync(runtime, "utf8"), before);
});
