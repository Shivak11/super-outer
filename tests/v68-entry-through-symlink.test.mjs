import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { verifyPackage } from "../scripts/build-package.mjs";
import { isMainModule } from "../src/is-main.mjs";

// Every temporary folder on macOS sits behind a linked path (/tmp and /var
// point into /private). A script started through such a path used to compare
// the path as typed with its real location, decide it had been imported, and
// do nothing while exiting 0. These checks start each script through a linked
// folder and require the same visible result as a direct start.

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const env = { ...process.env, LC_ALL: "C", SUPER_OUTER_JEV: "off" };

const scratch = (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "so-entry-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const linkedRoot = (dir) => {
  const link = path.join(dir, "linked-checkout");
  fs.symlinkSync(root, link, "dir");
  return link;
};

const run = (script, args, options = {}) =>
  spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env, ...options });

test("isMainModule compares real locations, so a linked path still counts as a direct start", (t) => {
  const dir = scratch(t);
  const real = path.join(dir, "tool.mjs");
  fs.writeFileSync(real, "export {};\n");
  const linkDir = path.join(dir, "via-link");
  fs.symlinkSync(dir, linkDir, "dir");
  const url = new URL(`file://${real}`).href;
  assert.equal(isMainModule(url, real), true);
  assert.equal(isMainModule(url, path.join(linkDir, "tool.mjs")), true);
  assert.equal(isMainModule(url, path.join(dir, "other.mjs")), false);
  assert.equal(isMainModule(url, undefined), false);
});

test("the Codex hook checker answers when started through a linked folder", (t) => {
  const link = linkedRoot(scratch(t));
  const result = run(path.join(link, "scripts/check-codex-hooks.mjs"), []);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Usage: node scripts\/check-codex-hooks\.mjs/);
});

test("the Codex hook checker reports a package it cannot load, through a linked folder", (t) => {
  const dir = scratch(t);
  const link = linkedRoot(dir);
  const emptyPlugin = path.join(dir, "empty-plugin");
  fs.mkdirSync(emptyPlugin);
  const result = run(path.join(link, "scripts/check-codex-hooks.mjs"), ["--package-only", emptyPlugin]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Codex would load no Super-outer hooks/);
});

test("the package builder writes a verifiable package from the parent folder through a link", (t) => {
  const dir = scratch(t);
  const link = linkedRoot(dir);
  const output = path.join(dir, "built.zip");
  const result = run(path.join(link, "scripts/build-package.mjs"), ["--output", output], { cwd: dir });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.match(report.sha256, /^[a-f0-9]{64}$/);
  assert.equal(fs.existsSync(output), true);
  const verified = verifyPackage({ packageFile: report.package, checksumFile: report.checksumFile });
  assert.equal(verified.sha256, report.sha256);
});

test("the CI identity check prints its line through a linked folder", (t) => {
  const link = linkedRoot(scratch(t));
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const result = run(path.join(link, "scripts/verify-ci-head.mjs"), [], { cwd: root, env: { ...env, SUPER_OUTER_CI_HEAD: head } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), `Remote checks are running against the exact candidate ${head}.`);
});

// The remaining entry points change files under a home folder, so each gets a
// disposable one. A start through the link must give the same status and the
// same output as a direct start, and that output must not be empty.
const sameAsDirect = (name, script, argsFor, envFor = () => ({})) => {
  test(`${name} behaves the same through a linked folder as when started directly`, (t) => {
    const dir = scratch(t);
    const link = linkedRoot(dir);
    const homes = ["direct", "linked"].map((label) => {
      const home = path.join(dir, `home-${label}`);
      fs.mkdirSync(home);
      return home;
    });
    const direct = run(path.join(root, script), argsFor(homes[0]), { env: { ...env, ...envFor(homes[0]) } });
    const linked = run(path.join(link, script), argsFor(homes[1]), { env: { ...env, ...envFor(homes[1]) } });
    const normalise = (text, home) => text
      .replaceAll(home, "<home>")
      .replaceAll(link, "<root>")
      .replaceAll(root, "<root>")
      .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, "<time>")
      .replace(/\b[a-z0-9]{8}-[a-f0-9]{10}\b/g, "<transaction>")
      .replace(/\b\d{10,}\b/g, "<n>");
    assert.equal(linked.status, direct.status);
    assert.notEqual((direct.stdout + direct.stderr).trim(), "", "the direct start itself printed nothing");
    assert.notEqual((linked.stdout + linked.stderr).trim(), "", "started through a link, the script printed nothing");
    assert.equal(normalise(linked.stdout, homes[1]), normalise(direct.stdout, homes[0]));
    assert.equal(normalise(linked.stderr, homes[1]), normalise(direct.stderr, homes[0]));
  });
};

sameAsDirect("the stager", "scripts/install.mjs", (home) => ["--home", home, "--source", root]);
sameAsDirect("the Cursor installer", "scripts/install-cursor.mjs", () => [], (home) => ({ SUPER_OUTER_INSTALL_HOME: home }));
sameAsDirect("rollback", "scripts/rollback.mjs", (home) => [home]);
sameAsDirect("the older-version inventory", "scripts/migrate-v3.mjs", (home) => [home]);

test("importing a script runs nothing", (t) => {
  const dir = scratch(t);
  const scripts = ["check-codex-hooks", "build-package", "install", "install-cursor", "rollback", "migrate-v3", "verify-ci-head", "sync-digest", "setup"];
  for (const name of scripts) {
    const importer = path.join(dir, `import-${name}.mjs`);
    fs.writeFileSync(importer, `await import(${JSON.stringify(path.join(root, "scripts", `${name}.mjs`))});\n`);
    const result = run(importer, [], { env: { ...env, SUPER_OUTER_INSTALL_HOME: path.join(dir, "unused-home") } });
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
    assert.equal(result.stdout, "", `${name} printed on import`);
    assert.equal(result.stderr, "", `${name} wrote errors on import`);
  }
  assert.equal(fs.existsSync(path.join(dir, "unused-home")), false);
});
