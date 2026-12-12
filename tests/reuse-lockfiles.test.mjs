// 6.8 repair round, review finding 18: the decision-note lookup at session
// start reads only inside the project and reports real drift.
//
// - A lockfile or manifest that is a link leading outside the project is not
//   read, as a linked note folder already was not.
// - A note is compared with the version the project's own dependency resolves
//   (the top-level entry in the lockfile). Another dependency's nested copy of
//   the same package at the old version no longer hides the difference.
//
// The reminder stays generic: no file name, package name or version reaches it.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { decisionDrift, decisionNotes, sessionStartLine } from "../src/session-start.mjs";
import { TOOL_CHECK_PATH, manifestHash, readLock, readPythonLock } from "../src/stack-facts.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

const NOTES = ".engineering/super-outer";
const LEAKS = /desk|zod|left-pad|legacy-forms|httpx|package-lock|yarn|\d+\.\d+\.\d+/i;
const DRIFT = /differs from the lockfile/;

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

/** A throwaway folder holding `project` and, beside it, `outside`. */
function sandbox(t) {
  const base = tempDir("so-v68b-reuse-");
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "project");
  const outside = path.join(base, "outside");
  fs.mkdirSync(path.join(root, NOTES), { recursive: true });
  fs.mkdirSync(outside);
  return { root, outside };
}
const put = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const note = (root, name, text) => put(path.join(root, NOTES, name), text);
// A current tool check, so the only line a session can get is the reminder.
const checked = (root) => put(path.join(root, TOOL_CHECK_PATH), JSON.stringify({ checked_at: new Date().toISOString(), manifest_hash: manifestHash(root) }));

const lockV3 = (packages) => json({ name: "desk", lockfileVersion: 3, requires: true, packages: { "": { name: "desk" }, ...packages } });

test("a package-lock.json that is a link leading outside the project is not read", (t) => {
  const { root, outside } = sandbox(t);
  put(path.join(root, "package.json"), json({ name: "desk", dependencies: { zod: "^4.0.0" } }));
  // The file outside says the project installs zod 4.7.0 and holds left-pad.
  put(path.join(outside, "package-lock.json"), lockV3({
    "node_modules/zod": { version: "4.7.0" },
    "node_modules/left-pad": { version: "1.3.0" },
  }));
  fs.symlinkSync(path.join(outside, "package-lock.json"), path.join(root, "package-lock.json"));
  note(root, "desk.md", "The desk card validates with zod 4.6.7.\n");
  // Names a package that only the file outside holds.
  note(root, "tickets.md", "Ticket numbers are padded with left-pad 1.3.0.\n");
  checked(root);

  // Read through the link, the outside file would report drift for zod and
  // make the second note a decision note.
  assert.deepEqual(decisionDrift(root), []);
  assert.deepEqual(decisionNotes(root).map((item) => item.name), ["desk.md"]);
  const line = sessionStartLine(root);
  assert.match(line, /existing integration/);
  assert.doesNotMatch(line, DRIFT);
  assert.doesNotMatch(line, LEAKS);

  // The reader itself refuses the link when told where the project ends.
  assert.equal(readLock(root, root, { within: root }).size, 0);
  assert.equal(readLock(root, root, { within: root }).all.size, 0);
});

test("a lockfile reached through a link that stays inside the project is still read", (t) => {
  const { root } = sandbox(t);
  put(path.join(root, "package.json"), json({ name: "desk", dependencies: { zod: "^4.0.0" } }));
  put(path.join(root, "locks", "package-lock.json"), lockV3({ "node_modules/zod": { version: "4.7.0" } }));
  fs.symlinkSync(path.join("locks", "package-lock.json"), path.join(root, "package-lock.json"));
  note(root, "desk.md", "The desk card validates with zod 4.6.7.\n");
  checked(root);
  assert.deepEqual(decisionDrift(root), [{ package: "zod", noted: ["4.6.7"], locked: ["4.7.0"] }]);
  assert.match(sessionStartLine(root), DRIFT);
});

test("a yarn.lock, a pnpm-lock.yaml, a uv.lock or a poetry.lock that is a link leading outside is not read", (t) => {
  const yarn = sandbox(t);
  put(path.join(yarn.root, "package.json"), json({ name: "desk", dependencies: { zod: "^4.0.0" } }));
  put(path.join(yarn.outside, "yarn.lock"), '# yarn lockfile v1\n\nzod@^4.0.0:\n  version "4.7.0"\n  resolved "https://registry.yarnpkg.com/zod/-/zod-4.7.0.tgz"\n');
  fs.symlinkSync(path.join(yarn.outside, "yarn.lock"), path.join(yarn.root, "yarn.lock"));
  note(yarn.root, "desk.md", "The desk card validates with zod 4.6.7.\n");
  assert.deepEqual(decisionDrift(yarn.root), []);
  assert.equal(readLock(yarn.root, yarn.root, { within: yarn.root }).all.size, 0);

  const pnpm = sandbox(t);
  put(path.join(pnpm.root, "package.json"), json({ name: "desk", dependencies: { zod: "^4.0.0" } }));
  put(path.join(pnpm.outside, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies:\n      zod:\n        specifier: ^4.0.0\n        version: 4.7.0\n");
  fs.symlinkSync(path.join(pnpm.outside, "pnpm-lock.yaml"), path.join(pnpm.root, "pnpm-lock.yaml"));
  note(pnpm.root, "desk.md", "The desk card validates with zod 4.6.7.\n");
  assert.deepEqual(decisionDrift(pnpm.root), []);
  assert.equal(readLock(pnpm.root, pnpm.root, { within: pnpm.root }).size, 0);

  for (const name of ["uv.lock", "poetry.lock"]) {
    const python = sandbox(t);
    put(path.join(python.root, "pyproject.toml"), '[project]\nname = "desk"\ndependencies = ["httpx>=0.27"]\n');
    put(path.join(python.outside, name), '[[package]]\nname = "httpx"\nversion = "0.28.1"\n');
    fs.symlinkSync(path.join(python.outside, name), path.join(python.root, name));
    note(python.root, "desk.md", "The desk card fetches with httpx 0.27.2.\n");
    assert.deepEqual(decisionDrift(python.root), [], name);
    assert.equal(readPythonLock(python.root, { within: python.root }).size, 0, name);
  }
});

test("a manifest that is a link leading outside the project is not read", (t) => {
  const { root, outside } = sandbox(t);
  put(path.join(outside, "package.json"), json({ name: "elsewhere", dependencies: { zod: "4.7.0" } }));
  fs.symlinkSync(path.join(outside, "package.json"), path.join(root, "package.json"));
  // A real manifest of the project, so the project has dependencies at all.
  put(path.join(root, "requirements.txt"), "httpx==0.28.1\n");
  note(root, "desk.md", "The desk card validates with zod 4.6.7.\n");
  assert.deepEqual(decisionNotes(root), []);
  assert.deepEqual(decisionDrift(root), []);
  // A workspace folder that is a link leading outside is not entered either.
  put(path.join(outside, "app", "package.json"), json({ name: "app", dependencies: { zod: "4.7.0" } }));
  fs.symlinkSync(path.join(outside, "app"), path.join(root, "app"));
  assert.deepEqual(decisionNotes(root), []);
  checked(root);
  assert.equal(sessionStartLine(root), null);
});

test("a note is compared with the version the project itself resolves, not with a nested copy another dependency keeps", (t) => {
  const { root } = sandbox(t);
  put(path.join(root, "package.json"), json({ name: "desk", dependencies: { zod: "^4.6.7", "legacy-forms": "^2.0.0" } }));
  // The application now resolves zod 4.7.0; legacy-forms keeps its own 4.6.7.
  put(path.join(root, "package-lock.json"), lockV3({
    "node_modules/zod": { version: "4.7.0" },
    "node_modules/legacy-forms": { version: "2.1.0" },
    "node_modules/legacy-forms/node_modules/zod": { version: "4.6.7" },
  }));
  note(root, "desk.md", "The desk card validates with zod 4.6.7.\n");
  checked(root);

  assert.deepEqual(decisionDrift(root), [{ package: "zod", noted: ["4.6.7"], locked: ["4.7.0"] }]);
  const line = sessionStartLine(root);
  assert.match(line, DRIFT);
  assert.doesNotMatch(line, LEAKS);

  // A later note that records the resolved version ends the drift.
  note(root, "approach-2026-11-29-desk.md", "# Approach: desk card\n\n`zod` 4.7.0 after the upgrade.\n");
  assert.deepEqual(decisionDrift(root), []);
  assert.doesNotMatch(sessionStartLine(root), DRIFT);
});

test("the same holds for a workspace's own copy, a yarn lock with two copies and a package only another dependency brings in", (t) => {
  // A workspace that resolves its own copy, beside a hoisted older one.
  const workspace = sandbox(t);
  put(path.join(workspace.root, "package.json"), json({ name: "desk", private: true, workspaces: ["packages/*"], dependencies: { "legacy-forms": "^2.0.0" } }));
  put(path.join(workspace.root, "packages", "app", "package.json"), json({ name: "app", dependencies: { zod: "^4.7.0" } }));
  put(path.join(workspace.root, "package-lock.json"), lockV3({
    "node_modules/zod": { version: "4.6.7" },
    "node_modules/legacy-forms": { version: "2.1.0" },
    "packages/app/node_modules/zod": { version: "4.7.0" },
  }));
  note(workspace.root, "desk.md", "The desk card validates with zod 4.6.7.\n");
  assert.deepEqual(decisionDrift(workspace.root), [{ package: "zod", noted: ["4.6.7"], locked: ["4.7.0"] }]);

  // Yarn keeps both copies in one file; the manifest's range says which is the project's.
  const yarn = sandbox(t);
  put(path.join(yarn.root, "package.json"), json({ name: "desk", dependencies: { zod: "^4.6.0" } }));
  put(path.join(yarn.root, "yarn.lock"), [
    "# yarn lockfile v1", "",
    "zod@4.6.7:", '  version "4.6.7"', '  resolved "https://registry.yarnpkg.com/zod/-/zod-4.6.7.tgz"', "",
    "zod@^4.6.0:", '  version "4.7.0"', '  resolved "https://registry.yarnpkg.com/zod/-/zod-4.7.0.tgz"', "",
  ].join("\n"));
  note(yarn.root, "desk.md", "The desk card validates with zod 4.6.7.\n");
  assert.deepEqual(decisionDrift(yarn.root), [{ package: "zod", noted: ["4.6.7"], locked: ["4.7.0"] }]);

  // A package the project does not depend on directly still counts at any
  // version the lockfile holds for it, so a note about it is found and is not drift.
  const nested = sandbox(t);
  put(path.join(nested.root, "package.json"), json({ name: "desk", dependencies: { "legacy-forms": "^2.0.0", "new-forms": "^1.0.0" } }));
  put(path.join(nested.root, "package-lock.json"), lockV3({
    "node_modules/legacy-forms": { version: "2.1.0" },
    "node_modules/new-forms": { version: "1.0.0" },
    "node_modules/zod": { version: "4.7.0" },
    "node_modules/legacy-forms/node_modules/zod": { version: "4.6.7" },
  }));
  note(nested.root, "desk.md", "legacy-forms still brings in zod 4.6.7.\n");
  assert.deepEqual(decisionNotes(nested.root).map((item) => [item.name, item.kind]), [["desk.md", "legacy"]]);
  assert.deepEqual(decisionDrift(nested.root), []);
});
