// Shared set-up for the 6.8 repair-round tool-check tests (tests/v68b-tool-check-*.test.mjs).
// Every helper drives the real command (bin/super-outer.mjs tool-check run | shown | answer)
// against registry responses replayed from a folder the test writes. Nothing here touches
// the network or the real home folder.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isolatedEnv } from "./isolated-env.mjs";
import { tempDir } from "./temp-dir.mjs";

export const BIN = fileURLToPath(new URL("../../bin/super-outer.mjs", import.meta.url));
export const RECORD = path.join(".engineering", "super-outer", "tool-check.json");
export const tmp = (prefix) => tempDir(prefix);
const HOME = tmp("so-v68b-home-");

export const UPGRADE = "upgrade:expo:54-to-55";
export const MISMATCH = "mismatch:react-native-reanimated";
export const REACT = "mismatch:react";
export const REQUEST = "deprecated:request";
export const PURCHASES = "behind:react-native-purchases";

/**
 * Registry responses in the shape the command keeps, saved the way its replay
 * folder expects. `expects` is Expo 54's own version table; `omit` names
 * packages whose lookup fails (no saved response).
 */
export function registry({ expoLatest = "58.0.19", expects = { "react-native-reanimated": "~4.1.1" }, omit = [] } = {}) {
  const dir = tmp("so-v68b-registry-");
  const save = (url, body) => fs.writeFileSync(path.join(dir, `${createHash("sha256").update(url).digest("hex").slice(0, 20)}.json`), JSON.stringify({ url, status: 200, body: JSON.stringify(body) }));
  const npm = (name, versions, latest, tags = {}, notices = {}) => {
    if (omit.includes(name)) return;
    save(`https://registry.npmjs.org/${name}`, { name, "dist-tags": { latest, ...tags }, versions: Object.fromEntries(versions.map((version) => [version, notices[version] ? { deprecated: notices[version] } : {}])) });
    // No repository is listed, so the run names no publisher and searches for no skills or servers.
    save(`https://registry.npmjs.org/${name}/latest`, {});
  };
  npm("expo", ["54.0.12", "54.0.38", "55.0.32", expoLatest], expoLatest, { "sdk-55": "55.0.32" });
  npm("react-native-reanimated", ["3.16.1", "3.16.7", "4.1.1", "4.7.1"], "4.7.1");
  npm("react-native-purchases", ["7.28.1", "10.15.1"], "10.15.1");
  npm("react", ["19.1.0", "19.2.0", "19.3.0"], "19.3.0");
  npm("request", ["2.88.2"], "2.88.2", {}, { "2.88.2": "request has been deprecated" });
  save("https://unpkg.com/expo@54.0.38/bundledNativeModules.json", expects);
  save("https://unpkg.com/expo@55.0.32/bundledNativeModules.json", { "react-native-reanimated": "~4.2.0", react: "19.3.0" });
  save(`https://unpkg.com/expo@${expoLatest}/bundledNativeModules.json`, { "react-native-reanimated": "4.7.1", react: "19.3.0" });
  return dir;
}

export const cli = (root, args, { input = "", fixtures = null } = {}) => spawnSync(process.execPath, [BIN, "tool-check", ...args, "--dir", root], {
  input,
  encoding: "utf8",
  env: isolatedEnv({ HOME, ...(fixtures ? { SUPER_OUTER_TOOL_CHECK_FIXTURES: fixtures } : {}) }),
});

/** Runs the check and writes the record; returns the summary the agent reads. */
export const scan = (root, fixtures, extra = []) => {
  const run = cli(root, ["run", "--write", ...extra], { fixtures });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout;
};

/** An Expo 54 project whose check was run and written by the real command. */
export function expoProject(fixtures = registry(), dependencies = { expo: "~54.0.12", "react-native-reanimated": "~3.16.1", "react-native-purchases": "^7.0.0", request: "^2.88.0" }) {
  const root = tmp("so-v68b-app-");
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ dependencies }));
  scan(root, fixtures);
  return root;
}

export const read = (root) => JSON.parse(fs.readFileSync(path.join(root, RECORD), "utf8"));
export const raw = (root) => fs.readFileSync(path.join(root, RECORD), "utf8");
export const item = (root, id) => read(root).findings.find((finding) => finding.id === id);

/** The fingerprint the check's summary prints beside an id: what an agent copies into the block. */
export function printed(summary, id) {
  const line = summary.split("\n").find((text) => text.includes(`[${id}]`));
  assert.ok(line, `${id} is missing from the summary`);
  const found = line.match(/ fingerprint=([0-9a-f]{16})(?:\s|$)/);
  assert.ok(found, `no fingerprint printed for ${id}: ${line}`);
  return found[1];
}

/** Each row with the fingerprint of every id it folds, taken from the record as it is now. */
export const withFingerprints = (root, rows) => {
  const record = read(root);
  return rows.map((row) => ({ ...row, fingerprints: Object.fromEntries(row.ids.map((id) => [id, record.findings.find((finding) => finding.id === id)?.fingerprint])) }));
};

/** Reports a block exactly as given. */
export const shownAs = (root, rows) => cli(root, ["shown"], { input: JSON.stringify({ rows }) });
/** Reports a block the way an agent does straight after a check: each id with its current fingerprint. */
export const shown = (root, rows) => shownAs(root, withFingerprints(root, rows));
export const answer = (root, row, reply, extra = []) => cli(root, ["answer", "--row", row, ...extra], { input: reply });

export const upgradeRow = (over = {}) => ({ label: "Upgrade Expo", ids: [UPGRADE, MISMATCH], kind: "proposal", recommended: "accepted", ...over });
export const requestRow = (over = {}) => ({ label: "Replace request", ids: [REQUEST], kind: "proposal", recommended: "accepted", ...over });
export const purchasesRow = (over = {}) => ({ label: "Update purchases", ids: [PURCHASES], kind: "proposal", recommended: "later", ...over });
export const pinOrMigrate = (over = {}) => ({ label: "Expo: pin now or migrate now", ids: [UPGRADE, MISMATCH], kind: "choice", options: ["migrate now", "pin now"], recommended: "pin now", ...over });
