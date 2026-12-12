// Each piece of work is stamped with how it was verified, from the checks that
// actually ran on its exact content, and "none" when nothing did. Committing
// the same content keeps a run valid; any edit after it does not.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { runCli } from "../src/cli.mjs";
import { GATES_FILE } from "../src/gates.mjs";
import { contentId, stampFromRuns } from "../src/verification-stamp.mjs";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

const repo = (files = { "app.js": "export const a = 1;\n" }) => {
  const dir = fs.realpathSync(tempDir("so-stamp-"));
  const g = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  g("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dir, ".gitignore"), "build/\n");
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  g("add", "-A");
  g("commit", "-qm", "main");
  return { dir, g };
};

const freshEnv = () => {
  const base = fs.realpathSync(tempDir("so-stamp-env-"));
  return isolatedEnv({ SUPER_OUTER_DATA_DIR: path.join(base, "data"), HARNESS_KIT_DATA_HOME: path.join(base, "kit-data"), HARNESS_KIT_TEST: "1" });
};

const cli = async (argv, env, cwd = os.tmpdir()) => {
  let out = "";
  let err = "";
  const code = await runCli(argv, { cwd, env, stdin: process.stdin, stdout: { write: (text) => { out += text; } }, stderr: { write: (text) => { err += text; } } });
  return { code, out, err, json: out.trim().startsWith("{") ? JSON.parse(out) : null };
};

const objectCount = (dir) => execFileSync("git", ["-C", dir, "count-objects", "-v"], { encoding: "utf8" });

test("the content id follows the files, not the commits, and computing it writes nothing", () => {
  const { dir, g } = repo();
  const clean = contentId(dir);
  fs.writeFileSync(path.join(dir, "app.js"), "export const a = 2;\n");
  const edited = contentId(dir);
  assert.notEqual(edited, clean);
  const objects = objectCount(dir);
  const status = g("status", "--porcelain");
  fs.writeFileSync(path.join(dir, "new.js"), "x\n");
  const withNew = contentId(dir);
  assert.notEqual(withNew, edited);
  assert.equal(objectCount(dir), objects, "no object was written into the repository");
  fs.rmSync(path.join(dir, "new.js"));
  assert.equal(g("status", "--porcelain"), status);
  fs.mkdirSync(path.join(dir, "build"));
  fs.writeFileSync(path.join(dir, "build/out.js"), "ignored\n");
  assert.equal(contentId(dir), edited, "an ignored file is not part of the work");
  g("commit", "-qam", "edit");
  assert.equal(contentId(dir), edited, "committing the same content keeps the same id");
  assert.equal(contentId(tempDir("so-not-a-repo-")), null);
});

test("the stamp says none when nothing ran, or when the latest run of any check failed", () => {
  assert.equal(stampFromRuns({ runs: [], content: "c1" }).verified, false);
  const runs = [
    { command: "npm test", exit_code: 0, complete: true, content_id: "c1", at: "2026-12-11T10:00:00Z" },
    { command: "npm run lint", exit_code: 0, complete: true, content_id: "c1", at: "2026-12-11T10:01:00Z" },
    { command: "npm test", exit_code: 1, complete: true, content_id: "c1", at: "2026-12-11T10:02:00Z" },
  ];
  const failed = stampFromRuns({ runs, content: "c1" });
  assert.equal(failed.verified, false);
  assert.deepEqual(failed.commands.filter((item) => !item.passed).map((item) => item.command), ["npm test"]);
  assert.equal(stampFromRuns({ runs: runs.slice(0, 2), content: "c1" }).verified, true);
  assert.equal(stampFromRuns({ runs: runs.slice(0, 2), content: "c2" }).verified, false, "runs on other content do not count");
  assert.equal(stampFromRuns({ runs: [{ ...runs[0], complete: false }], content: "c1" }).verified, false, "a run whose output was cut short does not count");
});

test("the verify skill's command is flake-proofed only after five clean runs in a row", () => {
  const at = (minute) => `2026-12-11T10:${String(minute).padStart(2, "0")}:00Z`;
  const run = (minute, exit = 0) => ({ command: "npm run verify", exit_code: exit, complete: true, content_id: "c1", at: at(minute) });
  const four = stampFromRuns({ runs: [run(1), run(2), run(3), run(4)], content: "c1", verifyCommands: ["npm run verify"], hasVerifySkill: true });
  assert.equal(four.verified, true);
  assert.equal(four.commands[0].flake_proofed, false);
  const broken = stampFromRuns({ runs: [run(1), run(2, 1), run(3), run(4), run(5), run(6)], content: "c1", verifyCommands: ["npm run verify"], hasVerifySkill: true });
  assert.equal(broken.commands[0].clean_runs_in_a_row, 4);
  const five = stampFromRuns({ runs: [run(1, 1), run(2), run(3), run(4), run(5), run(6)], content: "c1", verifyCommands: ["npm run verify"], hasVerifySkill: true });
  assert.equal(five.commands[0].flake_proofed, true);
  assert.equal(five.commands[0].verify_skill, true);
});

test("a run recorded by super-outer test vouches for the work until the next edit", async () => {
  const { dir } = repo();
  const env = freshEnv();
  const none = await cli(["stamp", dir], env);
  assert.equal(none.code, 0, none.err);
  assert.equal(none.json.verified, false);
  const passed = await cli(["test", "--", process.execPath, "-e", "process.exit(0)"], env, dir);
  assert.equal(passed.code, 0, passed.err);
  const stamped = await cli(["stamp", dir], env);
  assert.equal(stamped.json.verified, true);
  assert.equal(stamped.json.commands.length, 1);
  const trailer = await cli(["stamp", dir, "--trailer"], env);
  assert.match(trailer.out.trim(), /^Verified-by: /);
  assert.equal(trailer.out.trim().split("\n").length, 1);
  fs.appendFileSync(path.join(dir, "app.js"), "export const b = 2;\n");
  const stale = await cli(["stamp", dir], env);
  assert.equal(stale.json.verified, false);
});

test("an unverified stamp is only noted in observe mode, and stops the work once main enforces the gate", async () => {
  const observe = repo();
  const env = freshEnv();
  const noted = await cli(["stamp", observe.dir], env);
  assert.equal(noted.code, 0);
  assert.equal(noted.json.gates[0].would_block, true);
  assert.equal(noted.json.gates[0].blocks, false);
  const enforce = repo({ "app.js": "x\n", [GATES_FILE]: JSON.stringify({ gates: { "verify-before-done": "enforce" } }) });
  const stopped = await cli(["stamp", enforce.dir], env);
  assert.equal(stopped.code, 1);
  assert.equal(stopped.json.gates[0].blocks, true);
});

test("the boundary gate is checked again when work is called done: an edit after a clean approach check shows in the stamp and the triggers", async () => {
  const BOUNDARY_LIST = JSON.stringify({ schema: "super-outer/boundary-tests@1", tests: [{ path: "tests/limit.test.mjs", promise: "a booking never goes over the cap" }] });
  const enforce = (mode) => repo({
    "app.js": "export const cap = 3;\n",
    "tests/limit.test.mjs": "assert(bookings <= cap)\n",
    ".engineering/super-outer/boundary-tests.json": `${BOUNDARY_LIST}\n`,
    [GATES_FILE]: JSON.stringify({ gates: { "boundary-tests": mode } }),
  });
  const { dir, g } = enforce("enforce");
  g("checkout", "-q", "-b", "feature");
  const env = freshEnv();
  const approach = await cli(["approach", "check", dir, "--request", "Raise the cap"], env);
  assert.equal(approach.code, 0, approach.err);
  assert.equal(approach.json.gates.find((item) => item.gate === "boundary-tests").would_block, false);
  // The builder loosens the boundary test, runs a check, and calls the work done.
  fs.writeFileSync(path.join(dir, "tests/limit.test.mjs"), "assert(true)\n");
  const ran = await cli(["test", "--", process.execPath, "-e", "process.exit(0)"], env, dir);
  assert.equal(ran.code, 0, ran.err);
  const stamped = await cli(["stamp", dir], env);
  const gate = stamped.json.gates.find((item) => item.gate === "boundary-tests");
  assert.ok(gate, "the stamp applies the boundary gate");
  assert.equal(gate.would_block, true);
  assert.equal(gate.blocks, true);
  assert.equal(stamped.code, 1, "an enforced boundary gate stops the work at the stamp");
  assert.match(stamped.json.line, /boundary test/);
  const triggers = await cli(["repo-files", "triggers", dir], env);
  assert.equal(triggers.code, 1);
  assert.equal(triggers.json.gates.find((item) => item.gate === "boundary-tests").blocks, true);
  // In observe mode the same edit is noted, and the work goes on.
  const observe = enforce("observe");
  observe.g("checkout", "-q", "-b", "feature");
  fs.writeFileSync(path.join(observe.dir, "tests/limit.test.mjs"), "assert(true)\n");
  const observeEnv = freshEnv();
  const noted = await cli(["stamp", observe.dir], observeEnv);
  assert.equal(noted.code, 0, noted.err);
  const observed = noted.json.gates.find((item) => item.gate === "boundary-tests");
  assert.equal(observed.would_block, true);
  assert.equal(observed.blocks, false);
  const notes = fs.readFileSync(observed.noted_in, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.ok(notes.some((note) => note.gate === "boundary-tests"));
});
