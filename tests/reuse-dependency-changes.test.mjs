import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { sessionStartLine } from "../src/session-start.mjs";
import { manifestHash, TOOL_CHECK_PATH } from "../src/stack-facts.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

function project(t) {
  const root = tempDir("so-dependency-reuse-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "package.json"), '{"name":"desk"}');
  fs.mkdirSync(path.join(root, ".engineering/super-outer"), { recursive: true });
  return root;
}

function recordScan(root) {
  fs.writeFileSync(path.join(root, TOOL_CHECK_PATH), JSON.stringify({
    checked_at: new Date().toISOString(),
    manifest_hash: manifestHash(root),
  }));
}

for (const name of ["package-lock.json", "skills-lock.json", ".mcp.json", "packages/desk/pnpm-lock.yaml"]) {
  test(`detect edits, additions and removals of ${name} between sessions`, (t) => {
    const root = project(t);
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    recordScan(root);
    fs.writeFileSync(file, '{"version":"1.0.0"}');
    assert.match(sessionStartLine(root), /dependencies changed/);
    recordScan(root);
    assert.equal(sessionStartLine(root), null);
    fs.writeFileSync(file, '{"version":"1.0.1"}');
    assert.match(sessionStartLine(root), /dependencies changed/);
    recordScan(root);
    fs.unlinkSync(file);
    assert.match(sessionStartLine(root), /dependencies changed/);
  });
}

test("scan guidance supports read-only exploration", (t) => {
  assert.match(sessionStartLine(project(t)), /tool-check run`.*read-only/);
});

test("a fresh session can find an existing decision even with a current tool scan", (t) => {
  const root = project(t);
  recordScan(root);
  const folder = path.join(root, ".engineering/super-outer");
  const filename = "approach-2026-11-29-sensitive-name.md";
  fs.writeFileSync(path.join(folder, filename), "private project details");
  const line = sessionStartLine(root);
  assert.match(line, /\.engineering\/super-outer\/approach-\*\.md/);
  assert.doesNotMatch(line, /sensitive-name|private project details/);
});

test("fixture locks and linked records do not trigger an integration check", (t) => {
  const root = project(t);
  recordScan(root);
  fs.mkdirSync(path.join(root, "fixtures"));
  fs.writeFileSync(path.join(root, "fixtures/package-lock.json"), "fixture");
  fs.symlinkSync(path.join(root, "package.json"), path.join(root, ".engineering/super-outer/approach-link.md"));
  assert.equal(sessionStartLine(root), null);
});

test("a Codex project connection can change without a manifest edit; unrelated settings stay quiet", (t) => {
  const root = project(t);
  fs.mkdirSync(path.join(root, ".codex"));
  const file = path.join(root, ".codex/config.toml");
  fs.writeFileSync(file, 'model = "old"\n');
  recordScan(root);
  fs.writeFileSync(file, 'model = "new"\n');
  assert.equal(sessionStartLine(root), null);
  // Distinctive made-up values, so the leak check below matches only this
  // fixture's data and never a word in the checkout's own path.
  const mcp = '[mcp_servers.zqdesk7f3] # project integration\nurl = "https://zq7f3.invalid/zqdesk7f3"\n';
  fs.appendFileSync(file, mcp + '[features] # separate table\nflag = true\n');
  assert.match(sessionStartLine(root), /dependencies changed/);
  recordScan(root);
  fs.writeFileSync(file, 'model = "another"\n' + mcp + '[features]\nflag = false\n');
  assert.equal(sessionStartLine(root), null);
  fs.appendFileSync(file, '[mcp_servers.zqdesk7f3.env]\nZQ_TOKEN_7F3 = "example-zq-value-7f3"\n');
  const message = sessionStartLine(root);
  assert.match(message, /dependencies changed/);
  assert.doesNotMatch(message, /zqdesk7f3|zq7f3\.invalid|ZQ_TOKEN_7F3|example-zq-value-7f3/);
  recordScan(root);
  fs.writeFileSync(file, 'model = "another"\n');
  assert.match(sessionStartLine(root), /dependencies changed/);
});
