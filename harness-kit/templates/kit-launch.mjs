#!/usr/bin/env node
/**
 * Harness kit launcher for the daily self-update job (DESIGN.md §5.6).
 *
 * Copied by `kit self-update schedule` to <data>/harness-kit/bin/kit-launch.mjs,
 * where the launchd plist runs it. Installed plugin paths change with every
 * version, so this file depends on none of them: it reads
 * <data>/harness-kit/registry.json, keeps the entries whose kit.config.json
 * and bin/kit.mjs still exist, and runs bin/kit.mjs from the copy with the
 * highest kit_version, passing its own arguments on (the plist passes
 * `self-update --all --trigger schedule`). It never installs, loads or
 * removes anything itself.
 *
 * <data> is $HARNESS_KIT_DATA_HOME, else $XDG_DATA_HOME, else ~/.local/share.
 * Node >= 20, ESM, no dependencies.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const env = process.env;
const home = env.HOME || os.homedir();
const absolute = (value) => (typeof value === "string" && path.isAbsolute(value) ? value : null);
const dataHome = absolute(env.HARNESS_KIT_DATA_HOME) ?? absolute(env.XDG_DATA_HOME) ?? path.join(home, ".local", "share");
const registryFile = path.join(dataHome, "harness-kit", "registry.json");

const semverParts = (version) => String(version ?? "0.0.0").split(/[-+]/)[0].split(".").map((part) => Number.parseInt(part, 10) || 0);
const compareVersions = (a, b) => {
  const x = semverParts(a);
  const y = semverParts(b);
  for (let i = 0; i < 3; i += 1) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
};

let registry = null;
try { registry = JSON.parse(fs.readFileSync(registryFile, "utf8")); } catch {}
const entries = Object.entries(registry?.plugins ?? {})
  .filter(([, entry]) => entry && fs.existsSync(String(entry.config_file)) && fs.existsSync(path.join(String(entry.kit_dir), "bin", "kit.mjs")))
  .sort(([, a], [, b]) => compareVersions(b.kit_version, a.kit_version));

if (entries.length === 0) {
  process.stdout.write(`${new Date().toISOString()} No installed plugin with the harness kit is registered in ${registryFile}, so there is nothing to update.\n`);
  process.exit(0);
}

const [plugin, chosen] = entries[0];
const kitMain = path.join(chosen.kit_dir, "bin", "kit.mjs");
process.stdout.write(`${new Date().toISOString()} Running ${kitMain} (kit ${chosen.kit_version}, from ${plugin}) ${process.argv.slice(2).join(" ")}\n`);
const result = spawnSync(process.execPath, [kitMain, ...process.argv.slice(2)], { stdio: "inherit", env });
if (result.error) {
  process.stderr.write(`Could not start ${kitMain}: ${result.error.message}\n`);
  process.exit(1);
}
process.exit(result.status ?? 1);
