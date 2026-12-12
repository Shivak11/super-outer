/**
 * An install that is cut off, or whose check throws, can still be undone
 * exactly and run again (review round 1, findings 8 and 13).
 *
 * The recovery record used to be written after the live check. Claude Code
 * and Codex had both been changed by then, so closing the installer during
 * that check, or an error thrown by it, left new files in place with the old
 * recovery record in charge. The record is now written before the first host
 * is changed. An upgrade tells doctor the version it is installing. From 7.0
 * the install never changes Cursor's files (owner decision 9), and the homes
 * here keep a Cursor folder so the snapshots prove it.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { INSTALL_EXIT, installFromGitHub, rollbackGitHubInstall } from "../scripts/install-from-github.mjs";
import { doctorSaying } from "./helpers/fake-doctor.mjs";
import { fakeGh } from "./helpers/fake-gh.mjs";
import { fakeRecords, installFakeHosts, useFakeHosts } from "./helpers/fake-hosts.mjs";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { SCRATCH_COMMIT, scratchBundle, scratchFolder } from "./helpers/scratch-bundle.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

// A doctor check with an explicit home reports a CLAUDE_CONFIG_DIR or CODEX_HOME that points elsewhere as a fault.
// These tests name throwaway homes, so the two variables are cleared here; a shell that sets them must not change the result.
delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.CODEX_HOME;

const CORE = "super-outer@super-outer-developer-update";
const RECEIPT = ".super-outer/install-receipt.json";
const LATEST = ".super-outer/latest-github-install.json";
const CHILD = fileURLToPath(new URL("./helpers/fake-install-child.mjs", import.meta.url));
const ALL = { claude: "running", codex: "running" };

/** Every file under the folders an install may change, so "exactly as before" can be checked. */
const snapshot = (home) => {
  const files = {};
  const visit = (current) => {
    for (const entry of fs.existsSync(current) ? fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)) : []) {
      const next = path.join(current, entry.name);
      if (entry.isDirectory()) visit(next);
      else files[path.relative(home, next)] = fs.readFileSync(next).toString("base64");
    }
  };
  for (const folder of [".claude", ".codex", ".cursor", ".agents"]) visit(path.join(home, folder));
  for (const relative of [RECEIPT, ".super-outer/bin/super-outer", ".super-outer/components.json", ".super-outer/active-enforcement.json", ".super-outer/latest-cursor-install.json"]) {
    files[relative] = fs.existsSync(path.join(home, relative)) ? fs.readFileSync(path.join(home, relative)).toString("base64") : null;
  }
  files[".super-outer/cursor-runtime"] = fs.existsSync(path.join(home, ".super-outer", "cursor-runtime"));
  files["cursor-activations"] = fs.existsSync(path.join(home, ".super-outer", "cursor-activations")) ? fs.readdirSync(path.join(home, ".super-outer", "cursor-activations")).length : 0;
  return files;
};

/** A home with the person's own files in each host folder, so a rollback that loses or alters them is caught. */
const seededHome = ({ cursor = true } = {}) => {
  const home = scratchFolder("transaction-home");
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(home, ".claude", "CLAUDE.md"), "# My own rules\n\nKeep me.\n");
  fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
  fs.writeFileSync(path.join(home, ".codex", "AGENTS.md"), "# My Codex notes\n");
  if (cursor) seedCursor(home);
  return home;
};
const seedCursor = (home) => {
  fs.mkdirSync(path.join(home, ".cursor"), { recursive: true });
  fs.writeFileSync(path.join(home, ".cursor", "hooks.json"), `${JSON.stringify({ version: 1, hooks: { stop: [{ command: "node /keep/mine.mjs" }] } }, null, 2)}\n`);
  fs.writeFileSync(path.join(home, ".cursor", "mcp.json"), "cursor must remain exact\n");
};

const arrange = async ({ cursor = true } = {}) => {
  const { artifact } = await scratchBundle();
  const home = seededHome({ cursor });
  const hosts = installFakeHosts(scratchFolder("fake-hosts"));
  const restore = useFakeHosts(hosts);
  const github = fakeGh({ commit: SCRATCH_COMMIT, artifactDirectory: artifact.directory });
  const lines = [];
  const install = (extra = {}) => installFromGitHub({ ref: github.ref, home, gh: github.gh, doctor: doctorSaying(ALL), log: (line) => lines.push(line), ...extra });
  return { home, hosts, github, install, restore, lines, artifact };
};
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
/** The snapshot entries that are Cursor's: its own folder, and what a 6.x Cursor install kept under .super-outer. */
const isCursorKey = (name) => name.startsWith(".cursor/") || name === "cursor-activations" || (name.startsWith(".super-outer/") && name.includes("cursor"));
const latestRecord = (home) => {
  const latest = readJson(path.join(home, LATEST));
  return { latest, record: readJson(path.join(latest.directory, "record.json")) };
};
/** Runs one install in its own process and lets a test cut it off. Returns how the process ended. */
const installInChild = ({ artifact, home, hosts, cut = "none", killAtHost }) => spawnSync(process.execPath, [CHILD, artifact.directory, home, cut], {
  encoding: "utf8",
  env: isolatedEnv({
    SUPER_OUTER_ALLOW_TEST_PLATFORM: "1", SUPER_OUTER_CLAUDE_BIN: hosts.claude, SUPER_OUTER_CODEX_BIN: hosts.codex,
    ...(killAtHost ? { SUPER_OUTER_FAKE_KILL_INSTALLER_AT_HOST: killAtHost } : {}),
    // A process killed part-way never removes its scratch folder, so it makes
    // that folder in a temp folder this test owns and removes.
    TMPDIR: tempDir("so-install-child-tmp-"),
  }),
  timeout: 300_000,
});

test("an error thrown by the live check leaves the install in place, recorded, and exactly undoable", async () => {
  const { home, install, restore, lines } = await arrange();
  try {
    const before = snapshot(home);
    const result = await install({
      doctor: async (options) => {
        if (options.mode === "live") throw new Error("the host stopped answering half-way through the live check");
        return doctorSaying(ALL)(options);
      },
    });
    assert.equal(result.outcome, "installed-unproved", lines.join("\n"));
    assert.equal(result.exit_code, INSTALL_EXIT.unproved);
    assert.deepEqual(fakeRecords(home, "claude").filter((id) => id === CORE), [CORE], "a failed check is not a failed installation");
    // The stages agree: a receipt for this install, and a completed recovery record that belongs to it.
    const receipt = readJson(path.join(home, RECEIPT));
    assert.equal(receipt.status, "installed-unproved");
    assert.equal(receipt.commit, SCRATCH_COMMIT);
    assert.match(receipt.next_steps.join(" "), /live check did not finish.*stopped answering/);
    assert.match(receipt.next_steps.join(" "), /super-outer doctor --live/);
    const { record } = latestRecord(home);
    assert.equal(record.status, "COMPLETED");
    assert.equal(receipt.record, record.id);
    // And rollback returns exactly what was there.
    const rolled = await rollbackGitHubInstall({ home, log: () => {} });
    assert.equal(rolled.rolledBack, true);
    assert.deepEqual(snapshot(home), before);
  } finally { restore(); }
});

test("the recovery record is on disk, naming every backup, before the first host is changed", async () => {
  const { home, hosts, artifact, restore } = await arrange();
  try {
    const before = snapshot(home);
    // Claude Code is the first host installed into. The installer is killed at that moment.
    const child = installInChild({ artifact, home, hosts, killAtHost: "claude" });
    assert.equal(child.signal, "SIGKILL", child.stdout + child.stderr);
    const { latest, record } = latestRecord(home);
    assert.equal(latest.status, "STARTED");
    assert.equal(record.status, "STARTED");
    assert.equal(record.bundle.commit, SCRATCH_COMMIT);
    assert.match(record.bundle.bundle_sha256, /^[a-f0-9]{64}$/);
    assert.ok(fs.existsSync(path.join(record.bundle.retained, "bundle-manifest.json")), "the verified bundle needed to undo it is kept");
    assert.ok(fs.existsSync(path.join(record.developer_upgrade.directory, "record.json")), "Claude Code's and Codex's backups are named");
    assert.equal(record.cursor, undefined, "Cursor is not backed up, because 7.0 never changes it");
    assert.equal(fs.existsSync(path.join(home, RECEIPT)), false, "no receipt claims an install that did not finish");
    // Rollback undoes the half-made install exactly, with no network.
    const rolled = await rollbackGitHubInstall({ home, log: () => {} });
    assert.equal(rolled.rolledBack, true);
    assert.equal(rolled.interrupted, true);
    assert.deepEqual(snapshot(home), before);
    assert.deepEqual(fakeRecords(home, "claude"), []);
  } finally { restore(); }
});

test("an install killed during the live check, after every host was changed, is undone exactly by rollback", async () => {
  const { home, hosts, artifact, restore } = await arrange();
  try {
    const before = snapshot(home);
    const child = installInChild({ artifact, home, hosts, cut: "live-doctor" });
    assert.equal(child.signal, "SIGKILL", child.stdout + child.stderr);
    // Every host really was changed when the installer died.
    assert.deepEqual(fakeRecords(home, "claude").filter((id) => id === CORE), [CORE]);
    assert.deepEqual(fakeRecords(home, "codex").filter((id) => id === CORE), [CORE]);
    assert.ok(!fs.existsSync(path.join(home, ".cursor", "hooks", "super-outer-bridge.mjs")), "Cursor was not installed into");
    const { record } = latestRecord(home);
    assert.equal(record.status, "STARTED");
    const rolled = await rollbackGitHubInstall({ home, log: () => {} });
    assert.equal(rolled.rolledBack, true);
    assert.deepEqual(snapshot(home), before, "Claude Code, Codex and Cursor's files are exactly as they were");
    assert.equal(latestRecord(home).record.status, "ROLLED_BACK");
    // A second rollback has nothing to do.
    assert.equal((await rollbackGitHubInstall({ home, log: () => {} })).rolledBack, false);
  } finally { restore(); }
});

for (const [title, cut] of [["during the live check", { cut: "live-doctor" }], ["part-way through Codex's own install", { killAtHost: "codex" }]]) {
  test(`after an install killed ${title}, running the install again completes, and one rollback returns to the state before either`, async () => {
    const { home, hosts, artifact, install, restore, lines } = await arrange();
    try {
      const before = snapshot(home);
      assert.equal(installInChild({ artifact, home, hosts, ...cut }).signal, "SIGKILL");
      const again = await install();
      assert.equal(again.exit_code, INSTALL_EXIT.ok, lines.join("\n"));
      assert.match(lines.join("\n"), /earlier install was interrupted/i);
      const receipt = readJson(path.join(home, RECEIPT));
      assert.equal(receipt.status, "installed");
      const { record } = latestRecord(home);
      assert.equal(record.status, "COMPLETED");
      assert.equal(receipt.record, record.id);
      assert.deepEqual(fakeRecords(home, "codex").filter((id) => id === CORE), [CORE]);
      const rolled = await rollbackGitHubInstall({ home, log: () => {} });
      assert.equal(rolled.rolledBack, true);
      assert.deepEqual(snapshot(home), before);
    } finally { restore(); }
  });
}

test("a repeat install after Cursor appears leaves Cursor alone, and the first record stays in charge of undoing the version", async () => {
  const { home, install, restore, lines } = await arrange({ cursor: false });
  try {
    const before = snapshot(home);
    assert.equal((await install()).exit_code, INSTALL_EXIT.ok, lines.join("\n"));
    const first = latestRecord(home).record;
    // Cursor arrives afterwards, with the person's own hooks.
    seedCursor(home);
    const cursorBefore = snapshot(home);
    const repeat = await install();
    assert.equal(repeat.exit_code, INSTALL_EXIT.ok, lines.join("\n"));
    assert.ok(!fs.existsSync(path.join(home, ".cursor", "hooks", "super-outer-bridge.mjs")), "Cursor was not installed into");
    const { record } = latestRecord(home);
    assert.equal(record.status, "COMPLETED");
    assert.equal(record.id, first.id, "the install that put this version in place stays in charge of undoing it");
    const rolled = await rollbackGitHubInstall({ home, log: () => {} });
    assert.equal(rolled.rolledBack, true);
    const after = snapshot(home);
    for (const key of Object.keys(cursorBefore).filter(isCursorKey)) {
      assert.deepEqual(after[key], cursorBefore[key], `${key} is exactly as the person left it`);
    }
    assert.deepEqual(fakeRecords(home, "claude"), [], "and the version itself was removed");
    const rest = (files) => Object.fromEntries(Object.entries(files).filter(([name]) => !name.startsWith(".cursor/")));
    assert.deepEqual(rest(after), rest(before), "everything else is as it was before the first install");
  } finally { restore(); }
});

test("a repeat install with Cursor present both times still rolls back to the state before the first", async () => {
  const { home, install, restore, lines } = await arrange();
  try {
    const before = snapshot(home);
    assert.equal((await install()).exit_code, INSTALL_EXIT.ok, lines.join("\n"));
    const first = latestRecord(home).record;
    assert.equal((await install()).exit_code, INSTALL_EXIT.ok, lines.join("\n"));
    assert.equal(latestRecord(home).record.id, first.id);
    assert.equal((await rollbackGitHubInstall({ home, log: () => {} })).rolledBack, true);
    assert.deepEqual(snapshot(home), before);
  } finally { restore(); }
});

test("a repeat install with no earlier recovery record and nothing to change leaves no record and changes nothing", async () => {
  const { home, install, restore, lines } = await arrange();
  try {
    assert.equal((await install()).exit_code, INSTALL_EXIT.ok, lines.join("\n"));
    // The earlier record is gone (an install made another way leaves none).
    const { latest } = latestRecord(home);
    fs.rmSync(latest.directory, { recursive: true, force: true });
    fs.rmSync(path.join(home, LATEST));
    const before = snapshot(home);
    assert.equal((await install()).exit_code, INSTALL_EXIT.ok, lines.join("\n"));
    assert.equal(fs.existsSync(path.join(home, LATEST)), false, "no record claims an install that changed nothing");
    const after = snapshot(home);
    for (const key of Object.keys(before).filter((name) => name !== RECEIPT)) assert.deepEqual(after[key], before[key], key);
    assert.deepEqual(fakeRecords(home, "claude").filter((id) => id === CORE), [CORE], "the installed version is left in place");
  } finally { restore(); }
});

test("an upgrade from an earlier version tells every doctor run the version it is installing, and is not rolled back for the one it replaced", async () => {
  const { home, install, restore, lines } = await arrange();
  try {
    // The receipt an earlier version left behind.
    fs.mkdirSync(path.join(home, ".super-outer"), { recursive: true });
    fs.writeFileSync(path.join(home, RECEIPT), `${JSON.stringify({ schema_version: "1.0.0", status: "installed", provenance: "github-ci", version: "6.7.0", commit: "a".repeat(40), payload_digest: "0".repeat(64) }, null, 2)}\n`);
    const seen = [];
    const doctor = async (options) => {
      seen.push({ mode: options.mode, expectedVersion: options.expectedVersion, expectedDigest: options.expectedDigest });
      return doctorSaying(ALL)(options);
    };
    const result = await install({ doctor });
    assert.equal(result.outcome, "installed", `${result.reason}\n${lines.join("\n")}`);
    assert.equal(result.exit_code, INSTALL_EXIT.ok);
    const receipt = readJson(path.join(home, RECEIPT));
    assert.notEqual(receipt.version, "6.7.0");
    assert.equal(receipt.previous.version, "6.7.0");
    assert.ok(seen.length > 0 && seen.every((call) => call.expectedVersion === receipt.version), "every doctor run was told the version being installed");
  } finally { restore(); }
});
