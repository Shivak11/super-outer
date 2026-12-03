// The investigation line names the command file that ships beside the hook.
// A bare "super-outer" on the path can be an older installed copy: in the
// replay of 29 November it answered that it had no "versions" command.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { dependencyLines, hookFixture } from "./helpers/v68-routing.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test("a reported failure is sent the plugin's own command path, and that path runs the versions command", (t) => {
  const { submit } = hookFixture(t);
  const reply = submit("Proofread the FAQ and fix the gallery that keeps freezing");
  assert.deepEqual(dependencyLines(reply), ["INVESTIGATION_LINE"]);
  const named = reply.match(/Run node '([^']+)' tool-check versions/);
  assert.ok(named, "the investigation line names a command file");
  assert.equal(fs.realpathSync(named[1]), fs.realpathSync(path.join(root, "bin", "super-outer.mjs")));

  const project = fs.mkdtempSync(path.join(os.tmpdir(), "so-own-cli-run-"));
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const run = spawnSync(process.execPath, [named[1], "tool-check", "versions", project], { encoding: "utf8" });
  assert.doesNotMatch(run.stdout + run.stderr, /^Use: super-outer/m, "the named file knows the versions command");
});
