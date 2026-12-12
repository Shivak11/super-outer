#!/usr/bin/env node
/**
 * One command that switches Super-outer on for Claude Code and Codex from a
 * fresh clone.
 *
 * Why this file exists: `super-outer install` stages into a throwaway folder
 * and deliberately refuses the real home, which is correct for verification
 * and useless for a developer who just cloned the repository. The only path
 * that actually switches the plugin on lived inside a packaged zip that the
 * documentation never mentioned, so a careful reader concluded installation
 * was blocked on purpose and stopped. It was not blocked; it was unreachable.
 *
 * This builds that same package, unpacks it, and runs it. Nothing here is a
 * second installation mechanism: the artifact installed is byte-for-byte the
 * one a released zip would carry, so both routes carry identical proof.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { buildDeveloperPackage, DEVELOPER_PACKAGE_NAME } from "../developer-update/build.mjs";
import {
  describeReceipt,
  hasRecoveryRecord,
  INSTALL_EXIT,
  installFromGitHub,
  installVerifiedBundle,
  retainedBundleRoot,
  rollbackGitHubInstall,
  writeInstallReceipt,
} from "./install-from-github.mjs";
import { runDoctor } from "../src/doctor.mjs";
import {
  describeComponents,
  hostAvailable,
  installDeveloperUpgrade,
  normalizeComponents,
  rollbackDeveloperUpgrade,
  verifyDeveloperUpgrade,
  VERSION,
} from "../developer-update/runtime/developer-upgrade.mjs";
import { isMainModule } from "../src/is-main.mjs";

const ROOT = path.dirname(path.dirname(fs.realpathSync(fileURLToPath(import.meta.url))));
const MINIMUM_NODE_MAJOR = 22;
const BUNDLE_DIRECTORY = `Super-outer-Developer-Update-${VERSION}`;

const COMMANDS = Object.freeze(["install", "verify", "rollback"]);

/**
 * From 6.8 every install comes from a GitHub branch whose checks passed. A
 * local build installs only for development: with `--from-local-dev`, or into
 * an explicit folder that is not the real home. Its receipt says so.
 */
export const LOCAL_INSTALL_REFUSAL = [
  "Super-outer installs only from a GitHub branch whose checks passed.",
  "Run: npm run install:github -- --ref <branch-or-tag>",
  "For development only, add --from-local-dev, or give --home <throwaway folder> to install this local build somewhere other than your real home.",
].join("\n");

const isRealHome = (home) => {
  if (!home) return true;
  const selected = path.resolve(home);
  return (fs.existsSync(selected) ? fs.realpathSync(selected) : selected) === fs.realpathSync(os.homedir());
};

const parseArguments = (values) => {
  const args = { command: "install", json: false, home: undefined, components: undefined, fromLocalDev: false, ref: undefined, live: true };
  let index = 0;
  if (values[0] && !values[0].startsWith("--")) {
    if (!COMMANDS.includes(values[0])) throw new Error(`Use one of: ${COMMANDS.join(", ")}.`);
    args.command = values[0];
    index = 1;
  }
  for (; index < values.length; index += 1) {
    const value = values[index];
    if (value === "--json") args.json = true;
    else if (value === "--home") args.home = values[++index];
    else if (value === "--from-local-dev") args.fromLocalDev = true;
    else if (value === "--no-live") args.live = false;
    else if (value === "--ref") {
      const ref = values[++index];
      if (ref === undefined || ref.startsWith("--")) throw new Error("Give --ref a branch or tag.");
      args.ref = ref;
    }
    else if (value === "--components") {
      const choice = values[++index];
      if (choice === undefined || choice.trim() === "" || choice.startsWith("--")) throw new Error("Give --components a value: none. This release has no optional part.");
      args.components = normalizeComponents(choice);
    }
    else throw new Error(`Unknown option: ${value}. Use --ref <branch-or-tag>, --components none, --from-local-dev, --home <directory> or --json.`);
  }
  return args;
};

const assertEnvironment = ({ requireHost = true } = {}) => {
  if (!["darwin", "linux"].includes(process.platform) && process.env.SUPER_OUTER_ALLOW_TEST_PLATFORM !== "1") {
    throw new Error("Super-outer installs on macOS and Linux. Windows is not supported.");
  }
  const major = Number(process.versions.node.split(".")[0]);
  if (!Number.isInteger(major) || major < MINIMUM_NODE_MAJOR) {
    throw new Error(`Super-outer needs Node ${MINIMUM_NODE_MAJOR} or newer. This is Node ${process.versions.node}.`);
  }
  if (requireHost && !hostAvailable("claude") && !hostAvailable("codex")) {
    throw new Error(
      "Neither Claude Code nor Codex was found on your PATH. Install at least one of them, then run this again.",
    );
  }
};

/** The package is a zip so that this route and the released route stay identical. */
const unpack = (packageFile) => {
  const destination = fs.mkdtempSync(path.join(os.tmpdir(), "super-outer-setup-"));
  const extracted = spawnSync("unzip", ["-q", packageFile, "-d", destination], { encoding: "utf8" });
  if (extracted.error?.code === "ENOENT") {
    throw new Error("This needs the `unzip` command, which was not found. Install unzip and run this again.");
  }
  if (extracted.status !== 0) throw new Error(`The installer package could not be unpacked: ${extracted.stderr.trim()}`);
  return path.join(destination, BUNDLE_DIRECTORY);
};

/** Removes the temporary folder `unpack` made for a bundle, once nothing needs it. */
const removeUnpacked = (bundleRoot) => {
  const folder = path.dirname(bundleRoot);
  if (path.basename(folder).startsWith("super-outer-setup-")) fs.rmSync(folder, { recursive: true, force: true });
};

/** Build and unpack the same artifact a released zip would carry. */
const prepareBundle = (root) => {
  const built = buildDeveloperPackage({ root, outputDir: path.join(root, "dist", "developer-update") });
  return { built, bundleRoot: unpack(built.package) };
};

const localCommit = (root) => {
  const head = spawnSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" });
  if (head.status !== 0) return { commit: null, dirty: null };
  const status = spawnSync("git", ["-C", root, "status", "--porcelain"], { encoding: "utf8" });
  return { commit: head.stdout.trim(), dirty: status.status === 0 ? status.stdout.trim() !== "" : null };
};

export const setup = async ({ command = "install", home, root = ROOT, components, fromLocalDev = false, ref, live = true, doctor, gh, log } = {}) => {
  // The owner's path: a branch on GitHub whose checks passed.
  if (command === "install" && ref) {
    return { ...(await installFromGitHub({ ref, home, components, live, log, ...(doctor ? { doctor } : {}), ...(gh ? { gh } : {}) })), command, provenance: "github-ci" };
  }
  if (command === "install" && !fromLocalDev && isRealHome(home)) throw new Error(LOCAL_INSTALL_REFUSAL);
  assertEnvironment({ requireHost: command === "install" });
  const selectedHome = fs.realpathSync(path.resolve(home ?? os.homedir()));
  if (command !== "install") {
    // Verify and roll back work offline from the bundle the GitHub install kept; a local build stands in otherwise.
    // Both copies are temporary and go when the command ends, as the GitHub install's own copy does.
    const keptFolder = fs.mkdtempSync(path.join(os.tmpdir(), "super-outer-kept-"));
    let bundleRoot = null;
    try {
      const kept = retainedBundleRoot({ home: selectedHome, destination: keptFolder });
      bundleRoot = kept?.bundleRoot ?? prepareBundle(root).bundleRoot;
      if (command === "verify") return { ...(await verifyDeveloperUpgrade({ home, bundleRoot, components })), command, bundle: kept ? "kept from the GitHub install" : "local build" };
      if (hasRecoveryRecord(selectedHome)) return { ...(await rollbackGitHubInstall({ home: selectedHome, bundleRoot })), command };
      return { ...(await rollbackDeveloperUpgrade({ home, bundleRoot, yes: true })), command };
    } finally {
      if (bundleRoot) removeUnpacked(bundleRoot);
      fs.rmSync(keptFolder, { recursive: true, force: true });
    }
  }
  const { built, bundleRoot } = prepareBundle(root);
  try {
    return await installPrepared({ root, selectedHome, components, doctor, built, bundleRoot, command });
  } finally {
    removeUnpacked(bundleRoot);
  }
};

const installPrepared = async ({ root, selectedHome, components, doctor, built, bundleRoot, command }) => {
  const installed = await installVerifiedBundle({
    home: selectedHome,
    bundleRoot,
    components,
    doctor: doctor ?? ((options) => runDoctor(options)),
    live: false,
    project: process.cwd(),
    payloadDigest: built.payloadDigest,
    rollBackOnHostFault: false,
  });
  if (installed.rolledBack) throw new Error(installed.reason);
  const status = installed.report?.outcome === "ok" ? "installed" : installed.report?.outcome === "pending-review" ? "pending-review" : "installed-unproved";
  const receipt = writeInstallReceipt({
    home: selectedHome,
    status,
    provenance: "local-development",
    ...localCommit(root),
    version: VERSION,
    payloadDigest: built.payloadDigest,
    bundleSha256: built.sha256,
    components: installed.result.components ?? [],
    transaction: installed.result.transaction ?? null,
    record: installed.record,
    report: installed.report,
  });
  const exitCode = { installed: INSTALL_EXIT.ok, "pending-review": INSTALL_EXIT.pendingReview, "installed-unproved": INSTALL_EXIT.unproved }[status];
  return { ...installed.result, command, package: built.package, packageSha256: built.sha256, provenance: "local-development", install_receipt: receipt, exit_code: exitCode };
};

const describe = (result) => {
  const lines = [];
  const hosts = Object.entries(result.hosts ?? {}).filter(([, host]) => host.present).map(([name]) => name);
  if (result.command === "rollback") {
    lines.push(`Super-outer ${VERSION} was removed and the previous files were restored.`);
    lines.push("Restart Claude Code and Codex.");
    return lines.join("\n");
  }
  if (result.command === "verify") {
    lines.push(result.valid
      ? `Super-outer ${VERSION} is switched on for ${hosts.join(" and ") || "no host"}.`
      : `Super-outer is not fully switched on. Unresolved: ${result.failures.join(", ")}.`);
    return lines.join("\n");
  }
  lines.push(result.idempotent
    ? `Super-outer ${VERSION} was already switched on. Nothing needed changing.`
    : `Super-outer ${VERSION} is switched on for ${hosts.join(" and ")}.`);
  lines.push(`Optional parts: ${describeComponents(result.components, { claudePresent: result.hosts?.claude?.present })}.`);
  for (const host of result.receipt?.hosts ?? []) {
    for (const id of host.replaced ?? []) {
      lines.push(`The copy of ${id.split("@")[0]} from ${id.split("@")[1] ?? "another source"} was replaced, so only one copy runs in ${host.host === "claude" ? "Claude Code" : "Codex"}.`);
    }
  }
  for (const entry of result.receipt?.guidance ?? []) {
    if (entry.action === "refuse") {
      lines.push(`Your own "## Super-outer" section in ~/${entry.file} was left exactly as you wrote it.`);
      lines.push("Rename that heading if you would like the installer to keep it up to date for you.");
    }
  }
  for (const note of result.notes ?? []) {
    if (note.endsWith("legacy-guidance-left-to-author")) {
      lines.push(`⚠️ An older Super-outer section in ~/${note.startsWith("claude") ? ".claude/CLAUDE.md" : ".codex/AGENTS.md"} had been edited, so it was left alone.`);
      lines.push("Delete that older section by hand; the new one sits below it.");
    } else if (!note.endsWith("guidance-left-to-author")) {
      lines.push(`⚠️ Worth a look: ${note}`);
    }
  }
  lines.push("Restart Claude Code and Codex, then use /super-outer:super-outer or $super-outer.");
  if (result.install_receipt) lines.push(...describeReceipt(result.install_receipt, result.home));
  return lines.join("\n");
};

const invokedDirectly = isMainModule(import.meta.url);

if (invokedDirectly) {
  try {
    const args = parseArguments(process.argv.slice(2));
    const viaGitHub = args.command === "install" && Boolean(args.ref);
    const result = await setup({
      command: args.command, home: args.home, components: args.components, fromLocalDev: args.fromLocalDev, ref: args.ref, live: args.live,
      // The GitHub path prints its own progress and receipt as it goes.
      ...(viaGitHub && !args.json ? { log: (line) => process.stdout.write(`${line}\n`) } : {}),
    });
    if (args.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    else if (!viaGitHub) process.stdout.write(`${describe(result)}\n`);
    if (Number.isInteger(result.exit_code)) process.exitCode = result.exit_code;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
