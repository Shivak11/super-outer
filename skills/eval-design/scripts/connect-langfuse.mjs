#!/usr/bin/env node
// Connects one Langfuse project: reads its keys from the clipboard, decides
// where they may be sent, asks Langfuse which project they open, saves them in
// ~/.config/langfuse/<profile>.env readable only by the owner, and clears the
// clipboard. It never prints a key, and never takes a key as an argument.
//
//   node connect-langfuse.mjs [--profile <name>] [--host <address>]
//                             [--confirm-host <address>] [--replace]
//                             [--wait-seconds 180]
//
// --host            the address the product's code already uses, when known
// --confirm-host    the owner confirmed this self-hosted address in the chat
// --replace         the owner agreed to replace a profile saved for another project
// --wait-seconds    when the clipboard holds only one key, how long to wait for
//                   the owner to copy the other (default 180, at most 540)
//
// A single key is held in memory only, for the life of this one run. It is
// never written to disk; when the second key does not arrive in time, the run
// stops and the held key is gone.
//
// Exit codes: 0 connected, 2 nothing usable on the clipboard or a bad input,
// 3 an address the owner must confirm, 4 Langfuse refused the keys or could
// not be reached, 5 the profile could not be saved safely.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  CLOUD_ORIGINS, UserError, checkProfileName, holdsKey, isLink, parseArgs, parseEnvText,
  profileDirectory, profileNameFor, profilePath, profileText, startFromCommandLine, writePrivateFile,
} from "./langfuse-common.mjs";

// Earlier builds kept a single key in this file. It is deleted on every run.
const LEGACY_PENDING_FILE = ".eval-design-pending.json";
const DEFAULT_WAIT_SECONDS = 180;
const MAX_WAIT_SECONDS = 540;
const POLL_MS = 2000;
const realSleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Reads and clears the clipboard with the platform's own commands. */
export const systemClipboard = (platform = process.platform) => {
  const run = (command, args, input) => spawnSync(command, args, { encoding: "utf8", input, timeout: 10_000 });
  if (platform === "darwin") {
    return { read: () => run("pbpaste", []).stdout ?? "", clear: () => { run("pbcopy", [], ""); } };
  }
  if (platform === "win32") {
    return {
      read: () => run("powershell", ["-NoProfile", "-Command", "Get-Clipboard -Raw"]).stdout ?? "",
      clear: () => { run("powershell", ["-NoProfile", "-Command", "Set-Clipboard -Value ' '"]); },
    };
  }
  return {
    read: () => {
      const wayland = run("wl-paste", ["--no-newline"]);
      if (wayland.status === 0) return wayland.stdout ?? "";
      return run("xclip", ["-selection", "clipboard", "-o"]).stdout ?? "";
    },
    clear: () => {
      if (run("wl-copy", ["--clear"]).status !== 0) run("xclip", ["-selection", "clipboard"], "");
    },
  };
};

/** Finds at most one public key, one secret key and one address in clipboard text. */
export const readKeys = (text) => {
  const value = String(text ?? "");
  const publicKeys = [...new Set(value.match(/\bpk-lf-[A-Za-z0-9_-]+/g) ?? [])];
  const secretKeys = [...new Set(value.match(/\bsk-lf-[A-Za-z0-9_-]+/g) ?? [])];
  const named = /LANGFUSE_(?:BASE_URL|HOST|BASEURL)\s*[=:]\s*["']?([^\s"'<>]+)/.exec(value)?.[1];
  const anyUrl = value.match(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi) ?? [];
  return {
    publicKey: publicKeys.length === 1 ? publicKeys[0] : null,
    secretKey: secretKeys.length === 1 ? secretKeys[0] : null,
    severalKeys: publicKeys.length > 1 || secretKeys.length > 1,
    address: named ?? (anyUrl.length === 1 ? anyUrl[0] : null),
    severalAddresses: !named && anyUrl.length > 1,
  };
};

/**
 * Turns an address into the base the keys would be sent to, or explains why
 * it cannot be used. Only https, with no user name, query or fragment.
 */
export const normaliseAddress = (raw) => {
  let url;
  try { url = new URL(String(raw).trim()); } catch { return { error: "is not a web address" }; }
  if (url.protocol !== "https:") return { error: "does not use https" };
  if (url.username || url.password) return { error: "carries a user name or password" };
  if (url.search || url.hash) return { error: "carries extra parameters" };
  const base = `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  return { base, cloud: CLOUD_ORIGINS.includes(base) };
};

/**
 * Asks Langfuse which project the keys open. A redirect of any kind is
 * refused, so the keys never follow one to another address.
 */
export const checkKeys = async ({ base, publicKey, secretKey, fetchImpl }) => {
  const authorization = `Basic ${Buffer.from(`${publicKey}:${secretKey}`).toString("base64")}`;
  let response;
  try {
    response = await fetchImpl(`${base}/api/public/projects`, { method: "GET", headers: { authorization, accept: "application/json" }, redirect: "manual" });
  } catch {
    return { ok: false, reason: `Langfuse at ${base} could not be reached` };
  }
  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    return { ok: false, redirect: true, reason: `Langfuse at ${base} answered with a redirect to another address, which was not followed` };
  }
  if (response.status === 401 || response.status === 403) return { ok: false, rejected: true, reason: `Langfuse at ${base} did not accept these keys` };
  if (response.status < 200 || response.status >= 300) return { ok: false, reason: `Langfuse at ${base} answered with HTTP ${response.status}` };
  let body;
  try { body = await response.json(); } catch { return { ok: false, reason: `Langfuse at ${base} sent a reply that could not be read` }; }
  const projects = Array.isArray(body?.data) ? body.data : [];
  if (projects.length !== 1 || !projects[0]?.id) {
    return { ok: false, reason: "These keys do not open exactly one project. Create a key inside the product's own project (Settings, then API Keys)" };
  }
  return { ok: true, project: { id: String(projects[0].id), name: String(projects[0].name ?? projects[0].id) } };
};

/**
 * Prepares ~/.config/langfuse, readable only by the owner. Every folder below
 * the resolved home folder is checked on its own: a link at .config or at
 * .config/langfuse is refused, so no folder or key is written through a link.
 */
const prepareDirectory = (root) => {
  let directory = root;
  for (const part of path.relative(root, profileDirectory(root)).split(path.sep)) {
    directory = path.join(directory, part);
    if (isLink(directory)) throw new UserError(`${directory} is a link to another place, so no key was written there.`, 5);
    if (!fs.existsSync(directory)) fs.mkdirSync(directory, { mode: 0o700 });
    if (isLink(directory) || !fs.lstatSync(directory).isDirectory()) throw new UserError(`${directory} is not a plain folder, so no key was written there.`, 5);
  }
  return directory;
};

/** The home folder with any link in its own path resolved, so the checks below it see real folders. */
const resolveHome = (home) => {
  try { return fs.realpathSync(home); } catch { return path.resolve(home); }
};

/** Writes a file through a new temporary file and a rename, never through a link. */
const writePrivate = (directory, target, text) => {
  if (isLink(target)) throw new UserError(`${target} is a link to another place, so it was not replaced.`, 5);
  try {
    writePrivateFile(target, text);
  } catch {
    throw new UserError("The profile could not be saved.", 5);
  }
};

const removeLegacyPending = (directory) => {
  const file = path.join(directory, LEGACY_PENDING_FILE);
  if (!isLink(file)) fs.rmSync(file, { force: true });
};

/**
 * Waits for the key that is still missing, reading the clipboard every two
 * seconds. The key already found stays in this function's memory only.
 */
const waitForOtherKey = async ({ clipboard, sleep, waitSeconds, held, out }) => {
  const have = held.publicKey ? "public key" : "secret key";
  const need = held.publicKey ? "secret key" : "public key";
  const missing = held.publicKey ? "secretKey" : "publicKey";
  const kept = held.publicKey ? "publicKey" : "secretKey";
  await clipboard.clear();
  out(`The clipboard held only the ${have}. It is kept in memory by this run only, and the clipboard was cleared. Copy the ${need} from the same Langfuse project within ${waitSeconds} seconds.`);
  const tries = Math.max(1, Math.ceil((waitSeconds * 1000) / POLL_MS));
  for (let attempt = 0; attempt < tries; attempt += 1) {
    await sleep(POLL_MS);
    const next = readKeys(await clipboard.read());
    if (next.severalKeys) throw new UserError("The clipboard holds more than one Langfuse key of the same kind. Nothing was saved. Copy the keys of one project only, then run this again.");
    if (next[kept] && next[kept] !== held[kept]) {
      throw new UserError(`The clipboard now holds a different ${have}, so the two keys may come from different projects. Nothing was saved. Copy both keys of one project together, then run this again.`);
    }
    if (next[missing]) {
      await clipboard.clear();
      return { ...held, [missing]: next[missing], address: held.address ?? next.address, severalAddresses: held.severalAddresses || next.severalAddresses };
    }
  }
  await clipboard.clear();
  throw new UserError(`No ${need} was copied within ${waitSeconds} seconds. Nothing was saved, and the ${have} was dropped. Copy both keys together, or run this again and copy the ${need} while it waits.`);
};

export const main = async ({ argv, out, clipboard = systemClipboard(), fetchImpl = globalThis.fetch, home: givenHome = os.homedir(), sleep = realSleep }) => {
  const home = resolveHome(givenHome);
  if (argv.some(holdsKey)) {
    throw new UserError("A Langfuse key was typed into the command, where other programs and the conversation record can see it. Nothing was saved. In Langfuse, open the project, then Settings, then API Keys: create a new key, delete the one that was typed, then copy the new keys and run this again.");
  }
  const options = parseArgs(argv, { flags: ["replace"] });
  if (options.profile !== undefined) checkProfileName(options.profile);
  const waitSeconds = options.waitSeconds === undefined ? DEFAULT_WAIT_SECONDS : Number(options.waitSeconds);
  if (!Number.isInteger(waitSeconds) || waitSeconds < 1 || waitSeconds > MAX_WAIT_SECONDS) {
    throw new UserError(`--wait-seconds must be a whole number from 1 to ${MAX_WAIT_SECONDS}.`);
  }
  if (options.profile !== undefined && isLink(profilePath(home, options.profile))) {
    throw new UserError(`${profilePath(home, options.profile)} is a link to another place, so it was not replaced.`, 5);
  }

  let found = readKeys(await clipboard.read());
  if (found.severalKeys) throw new UserError("The clipboard holds more than one Langfuse key of the same kind. Copy the keys of one project only, then run this again.");

  const directory = prepareDirectory(home);
  removeLegacyPending(directory);
  if (!found.publicKey && !found.secretKey) {
    throw new UserError("No Langfuse keys were found on the clipboard. In Langfuse, open the product's project, then Settings, then API Keys, create a key, copy the keys, then run this again.");
  }
  if (!found.publicKey || !found.secretKey) found = await waitForOtherKey({ clipboard, sleep, waitSeconds, held: found, out });
  const { publicKey, secretKey, address } = found;

  // Where the keys may go.
  const candidates = [];
  const given = options.host ? normaliseAddress(options.host) : null;
  if (given?.error) throw new UserError(`The address given with --host ${given.error}, so the keys were not sent anywhere.`);
  if (found.severalAddresses && !given) throw new UserError("The clipboard holds more than one web address, so the keys were not sent anywhere. Copy only the keys and the project's Langfuse address, then run this again.");
  const fromClipboard = address ? normaliseAddress(address) : null;
  if (fromClipboard?.error) throw new UserError(`The address that came with the keys ${fromClipboard.error}, so the keys were not sent anywhere.`);
  if (given && fromClipboard && given.base !== fromClipboard.base) {
    throw new UserError(`The address that came with the keys (${fromClipboard.base}) differs from the one the product uses (${given.base}), so the keys were not sent anywhere.`, 3);
  }
  const chosen = given ?? fromClipboard;
  if (chosen && !chosen.cloud) {
    const confirmed = options.confirmHost ? normaliseAddress(options.confirmHost) : null;
    if (!confirmed || confirmed.base !== chosen.base) {
      throw new UserError(`The keys came with the address ${chosen.base}, which is not Langfuse's own cloud. Nothing was sent. If this is the owner's own Langfuse server, show the owner this address, and after they confirm it run this again with --confirm-host ${chosen.base}`, 3);
    }
  }
  if (chosen) candidates.push(chosen.base);
  else candidates.push(...CLOUD_ORIGINS);

  let result = null;
  let base = null;
  for (const candidate of candidates) {
    result = await checkKeys({ base: candidate, publicKey, secretKey, fetchImpl });
    base = candidate;
    if (result.ok || !result.rejected) break;
  }
  if (!result.ok) throw new UserError(`${result.reason}. Nothing was saved, and any profile that already exists is unchanged.`, 4);

  // Save, replacing an existing profile only for the same project or with the owner's agreement.
  const profile = options.profile ?? profileNameFor(result.project.name);
  checkProfileName(profile);
  const target = profilePath(home, profile);
  if (isLink(target)) throw new UserError(`${target} is a link to another place, so it was not replaced.`, 5);
  if (fs.existsSync(target)) {
    const existing = parseEnvText(fs.readFileSync(target, "utf8"));
    if (existing.LANGFUSE_PROJECT_ID !== result.project.id && !options.replace) {
      const holds = existing.LANGFUSE_PROJECT_NAME ? `the project "${existing.LANGFUSE_PROJECT_NAME}"` : "keys for a project this script did not record";
      throw new UserError(`A profile named ${profile} already holds ${holds}. Nothing was changed. Choose another name with --profile, or run again with --replace if the owner agrees to replace it.`, 5);
    }
  }
  writePrivate(directory, target, profileText({ projectId: result.project.id, projectName: result.project.name, host: base, publicKey, secretKey }));
  await clipboard.clear();
  out(`Connected to the Langfuse project "${result.project.name}" at ${base}.`);
  out(`Saved as the profile ${profile} (${target}). The clipboard was cleared.`);
  return 0;
};

startFromCommandLine(import.meta.url, main);
