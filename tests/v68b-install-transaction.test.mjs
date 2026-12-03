/**
 * An install that is cut off, or whose check throws, can still be undone
 * exactly and run again (review round 1, findings 8 and 13).
 *
 * The recovery record used to be written after the live check. Claude Code,
 * Codex and Cursor had all been changed by then, so closing the installer
 * during that check, or an error thrown by it, left new files in place with
 * the old recovery record in charge. The record is now written before the
 * first host is changed. A repeat install where only Cursor changes keeps
 * Cursor's backup. And an upgrade tells doctor the version it is installing.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { INSTALL_EXIT, installFromGitHub, rollbackGitHubInstall } from "../scripts/install-from-github.mjs";
import { runDoctor } from "../src/doctor.mjs";
import { doctorSaying } from "./helpers/fake-doctor.mjs";
import { fakeGh } from "./helpers/fake-gh.mjs";
import { fakeRecords, installFakeHosts, useFakeHosts } from "./helpers/fake-hosts.mjs";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { SCRATCH_COMMIT, scratchBundle, scratchFolder } from "./helpers/scratch-bundle.mjs";

// A doctor check with an explicit home reports a CLAUDE_CONFIG_DIR or CODEX_HOME that points elsewhere as a fault.
// These tests name throwaway homes, so the two variables are cleared here; a shell that sets them must not change the result.
delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.CODEX_HOME;

const CORE = "super-outer@super-outer-developer-update";
const RECEIPT = ".super-outer/install-receipt.json";
const LATEST = ".super-outer/latest-github-install.json";
const CHILD = fileURLToPath(new URL("./helpers/fake-install-child.mjs", import.meta.url));
const ALL = { claude: "running", codex: "running", cursor: "configured" };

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
/** The snapshot entries that are Cursor's: its own folder, and what the Cursor installer keeps under .super-outer. */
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
    assert.equal(record.cursor.present, true);
    assert.ok(record.cursor.targets.some((entry) => entry.relative === ".cursor/hooks.json" && entry.existed), "Cursor's files were backed up as well");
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
    assert.ok(fs.existsSync(path.join(home, ".cursor", "hooks", "super-outer-bridge.mjs")));
    const { record } = latestRecord(home);
    assert.equal(record.status, "STARTED");
    assert.equal(record.cursor.installed, true, "Cursor's change was recorded when it happened");
    const rolled = await rollbackGitHubInstall({ home, log: () => {} });
    assert.equal(rolled.rolledBack, true);
    assert.deepEqual(snapshot(home), before, "Claude Code, Codex and Cursor are exactly as they were");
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

test("a repeat install where the core is already installed and Cursor is new keeps Cursor's backup, so rollback restores Cursor too", async () => {
  const { home, install, restore, lines } = await arrange({ cursor: false });
  try {
    const before = snapshot(home);
    assert.equal((await install({ doctor: doctorSaying({ claude: "running", codex: "running" }) })).exit_code, INSTALL_EXIT.ok, lines.join("\n"));
    const first = latestRecord(home).record;
    // Cursor arrives afterwards, with the person's own hooks.
    seedCursor(home);
    const cursorBefore = snapshot(home);
    const repeat = await install();
    assert.equal(repeat.exit_code, INSTALL_EXIT.ok, lines.join("\n"));
    assert.ok(fs.existsSync(path.join(home, ".cursor", "hooks", "super-outer-bridge.mjs")), "Cursor was installed into on the repeat");
    const receipt = readJson(path.join(home, RECEIPT));
    assert.equal(receipt.cursor.installed, true);
    const { record } = latestRecord(home);
    assert.equal(record.status, "COMPLETED");
    assert.equal(record.id, first.id, "the install that put this version in place stays in charge of undoing it");
    assert.equal(record.cursor.present, true);
    assert.ok(record.cursor.targets.some((entry) => entry.relative === ".cursor/hooks.json" && entry.existed), "Cursor's backup was kept, not discarded");
    const rolled = await rollbackGitHubInstall({ home, log: () => {} });
    assert.equal(rolled.rolledBack, true);
    const after = snapshot(home);
    for (const key of Object.keys(cursorBefore).filter(isCursorKey)) {
      assert.deepEqual(after[key], cursorBefore[key], `${key} is exactly as it was before the repeat install`);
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

test("a repeat install with no earlier recovery record keeps a record of Cursor's change on its own", async () => {
  const { home, install, restore, lines } = await arrange({ cursor: false });
  try {
    assert.equal((await install({ doctor: doctorSaying({ claude: "running", codex: "running" }) })).exit_code, INSTALL_EXIT.ok, lines.join("\n"));
    // The earlier record is gone (an install made another way leaves none).
    const { latest } = latestRecord(home);
    fs.rmSync(latest.directory, { recursive: true, force: true });
    fs.rmSync(path.join(home, LATEST));
    seedCursor(home);
    const cursorBefore = snapshot(home);
    assert.equal((await install()).exit_code, INSTALL_EXIT.ok, lines.join("\n"));
    const { record } = latestRecord(home);
    assert.equal(record.status, "COMPLETED");
    assert.equal(record.developer_upgrade, null, "Claude Code and Codex were not changed by this install");
    assert.ok(record.cursor.targets.length > 0);
    const rolled = await rollbackGitHubInstall({ home, log: () => {} });
    assert.equal(rolled.rolledBack, true);
    const after = snapshot(home);
    for (const key of Object.keys(cursorBefore).filter(isCursorKey)) assert.deepEqual(after[key], cursorBefore[key], key);
    assert.deepEqual(fakeRecords(home, "claude").filter((id) => id === CORE), [CORE], "the hosts this install did not change are left alone");
  } finally { restore(); }
});

test("an upgrade from an earlier version, with Cursor present and the real doctor, is not rolled back for a version it has just replaced", async () => {
  const { home, install, restore, lines } = await arrange();
  try {
    // The receipt an earlier version left behind.
    fs.mkdirSync(path.join(home, ".super-outer"), { recursive: true });
    fs.writeFileSync(path.join(home, RECEIPT), `${JSON.stringify({ schema_version: "1.0.0", status: "installed", provenance: "github-ci", version: "6.7.0", commit: "a".repeat(40), payload_digest: "0".repeat(64) }, null, 2)}\n`);
    const seen = [];
    // The real doctor judges Cursor, which the bundle's own Cursor installer lays out for real.
    // Claude Code and Codex are stand-ins the real doctor cannot read, so they are left to the stand-in.
    const doctor = async (options) => {
      seen.push({ mode: options.mode, expectedVersion: options.expectedVersion, expectedDigest: options.expectedDigest });
      const real = await runDoctor({ ...options, hosts: ["cursor"], env: isolatedEnv({ PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` }), managedSettingsDirectory: scratchFolder("no-policy") });
      const stand = await doctorSaying({ claude: "running", codex: "running" })(options);
      const hosts = [...stand.hosts, ...real.hosts.filter((host) => host.present)];
      const outcome = hosts.some((host) => host.outcome === "failed") ? "failed" : "ok";
      return { ...real, outcome, hosts };
    };
    const result = await install({ doctor });
    assert.equal(result.outcome, "installed", `${result.reason}\n${lines.join("\n")}`);
    assert.equal(result.exit_code, INSTALL_EXIT.ok);
    const receipt = readJson(path.join(home, RECEIPT));
    assert.notEqual(receipt.version, "6.7.0");
    assert.equal(receipt.previous.version, "6.7.0");
    assert.deepEqual(receipt.hosts.find((host) => host.host === "cursor").problems, []);
    assert.equal(receipt.hosts.find((host) => host.host === "cursor").level, "configured");
    assert.ok(seen.every((call) => call.expectedVersion === receipt.version), "every doctor run was told the version being installed");
    assert.ok(fs.existsSync(path.join(home, ".cursor", "hooks", "super-outer-bridge.mjs")), "the upgraded Cursor stays");
  } finally { restore(); }
});
