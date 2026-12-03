/**
 * The double-click launchers, run for real under zsh (review round 1, finding 19).
 *
 * Both launchers used to keep the installer's exit code in a variable named
 * `status`, which zsh does not let a script assign. The work had already been
 * done when the launcher stopped with an error of its own, before it printed
 * what happened. These tests run the launcher files themselves, with a
 * stand-in installer that exits with the code a test chooses.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const assets = path.join(root, "developer-update", "assets");
const zsh = ["/bin/zsh", "/usr/bin/zsh", "/usr/local/bin/zsh", "/opt/homebrew/bin/zsh"].find((candidate) => fs.existsSync(candidate));
const skip = zsh ? false : "zsh is not installed on this machine";

/** A folder laid out like an unzipped bundle, holding the real launcher and stand-ins that exit with STUB_EXIT. */
const stage = (launcher) => {
  const bundle = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "so-launcher-")));
  fs.copyFileSync(path.join(assets, launcher), path.join(bundle, launcher));
  const stub = "process.stdout.write(`stub ran: ${process.argv.slice(2).join(\" \")}\\n`);\nprocess.exit(Number(process.env.STUB_EXIT ?? 0));\n";
  for (const relative of ["marketplace/plugins/super-outer/scripts/install-from-github.mjs", "runtime/developer-upgrade.mjs"]) {
    fs.mkdirSync(path.dirname(path.join(bundle, relative)), { recursive: true });
    fs.writeFileSync(path.join(bundle, relative), stub);
  }
  return bundle;
};

const run = (launcher, { answers, exit }) => {
  const bundle = stage(launcher);
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "so-launcher-home-")));
  try {
    const result = spawnSync(zsh, [path.join(bundle, launcher)], {
      encoding: "utf8",
      input: answers,
      // A throwaway home, so the launcher's "saved choice" lookup never reads a real one.
      env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, TERM: "dumb", STUB_EXIT: String(exit) },
      timeout: 60_000,
    });
    return { status: result.status, text: `${result.stdout}\n${result.stderr}` };
  } finally {
    fs.rmSync(bundle, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
};

const installCases = [
  [0, /Done\. Restart Claude Code and Codex before the next task\./],
  [3, /Installed, pending your review\. Open Codex, type \/hooks/],
  [1, /The update did not complete\. The installer restored the prior state\./],
  [5, /Nothing was installed\. See the reason above\./],
  [6, /Installed, but the hooks are not proved to run yet\./],
];
for (const [exit, message] of installCases) {
  test(`the install launcher, when the installer exits ${exit}, prints its own outcome line and exits ${exit}`, { skip }, () => {
    // The public release offers one optional part: 1 is the learning skills.
    const result = run("Install Super-outer.command", { answers: "1\nYES\nx", exit });
    assert.match(result.text, /stub ran: --from-bundle .* --components skills\b/, result.text);
    assert.doesNotMatch(result.text, /read-only variable/, "the launcher itself must not fail after the work is done");
    assert.match(result.text, message, result.text);
    assert.equal(result.status, exit, result.text);
  });
}

for (const exit of [0, 3, 1]) {
  test(`the rollback launcher, when the rollback exits ${exit}, exits ${exit} with no error of its own`, { skip }, () => {
    const result = run("Roll Back Super-outer.command", { answers: "ROLLBACK\nx", exit });
    assert.match(result.text, /stub ran: rollback --from-bundle /, result.text);
    assert.doesNotMatch(result.text, /read-only variable/);
    assert.equal(result.status, exit, result.text);
  });

  test(`the verify launcher, when the check exits ${exit}, exits ${exit} with no error of its own`, { skip }, () => {
    const result = run("Verify Super-outer.command", { answers: "x", exit });
    assert.match(result.text, /stub ran: verify --bundle /, result.text);
    assert.doesNotMatch(result.text, /read-only variable/);
    assert.equal(result.status, exit, result.text);
  });
}

test("a launcher that is told no changes nothing and never starts the installer", { skip }, () => {
  const declined = run("Install Super-outer.command", { answers: "3\nno\nx", exit: 1 });
  assert.doesNotMatch(declined.text, /stub ran/);
  assert.match(declined.text, /Nothing changed\./);
  assert.equal(declined.status, 0);
  const rollback = run("Roll Back Super-outer.command", { answers: "no\nx", exit: 1 });
  assert.doesNotMatch(rollback.text, /stub ran/);
  assert.equal(rollback.status, 0);
});

test("no launcher assigns to a variable zsh reserves", () => {
  for (const name of fs.readdirSync(assets).filter((entry) => entry.endsWith(".command"))) {
    const text = fs.readFileSync(path.join(assets, name), "utf8");
    assert.doesNotMatch(text, /^\s*(status|pipestatus|ERRNO|PPID|EUID|UID|GID|EGID|USERNAME|LINENO|RANDOM|SECONDS|argv)=/m, name);
  }
});
