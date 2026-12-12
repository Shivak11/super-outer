/**
 * Test rig for install, self-update and git-compare (builder B2): the invented
 * example config, repo files, a standard fake world, and the probes that wire
 * the fakes together. Shared by the tests and by crash-install.mjs (a child
 * process), so both build identical worlds (commit shas come from content).
 * Every value here is invented.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createFakeWorld, pluginFiles } from "../../helpers/fake-github.mjs";
import { createFakeGit } from "../../helpers/fake-git.mjs";
import { createFakeDoctor, createFakeHostCli, createFakeHosts, createFakeLedger } from "../../helpers/fake-host-cli.mjs";
import { makeTempDir } from "../../helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The example kit config, deep-copied, with `patch(config)` applied. */
export function exampleConfig(patch = () => {}) {
  const config = JSON.parse(fs.readFileSync(path.join(HERE, "example.kit.config.json"), "utf8"));
  patch(config);
  return config;
}

/** Every file of the example repo at one version: the plugin, its kit copy, and files the payload excludes. */
export function repoFiles({ version, skills = ["one"], marker = "", hooks = null } = {}) {
  return {
    ...pluginFiles({ name: "example", version, skills, hooks, extra: { [`skills/${skills[0]}/notes.md`]: `Invented notes ${version}${marker}\n` } }),
    "kit.config.json": `${JSON.stringify({ invented: true, version }, null, 2)}\n`,
    "harness-kit/VERSION": "1.0.0\n",
    "harness-kit/bin/kit.mjs": "// invented kit stub\n",
    "harness-kit/tests/kit.test.mjs": "// excluded from the payload\n",
    "tests/plugin.test.mjs": "// excluded from the payload\n",
    ".github/workflows/ci.yml": "name: CI\n",
  };
}

/** Payload-relative files (what the hosts load) for a version, without the excluded ones. */
export function payloadFiles(options) {
  const out = {};
  for (const [file, content] of Object.entries(repoFiles(options))) {
    if (file.startsWith("tests/") || file.startsWith(".github/") || file.startsWith("harness-kit/tests/")) continue;
    out[file] = content;
  }
  return out;
}

/** main: v1 -> v2, both with passed CI. */
export function standardWorld(config, { hooks = null } = {}) {
  const world = createFakeWorld({ repo: config.github.repo, branch: config.github.branch, workflowPath: config.ci.workflow_path, requiredJobs: config.ci.required_jobs });
  const v1 = world.commit({ files: repoFiles({ version: "1.0.0", hooks }), message: "v1" });
  world.passCI(v1);
  const v2 = world.commit({ files: repoFiles({ version: "1.1.0", hooks }), message: "v2" });
  world.passCI(v2);
  return { world, v1, v2 };
}

/** The fakes and the probes object install() and selfUpdate() take. */
export function makeRig({ world, failOn = [], codexInventory = "trusted", lockWaitMs = 100, gitOptions = {}, doctorThrows = null, executables } = {}) {
  const cli = createFakeHostCli({ failOn });
  const hosts = createFakeHosts(executables ? { executables } : {});
  const doctor = createFakeDoctor({ hosts, codexInventory, throws: doctorThrows });
  const ledger = createFakeLedger();
  const git = createFakeGit(world, gitOptions);
  const probes = { github: world.github(), git, hosts, hostCli: cli.run, doctor, ledger, lockWaitMs };
  return { cli, hosts, doctor, ledger, git, probes };
}

/**
 * Runs crash-install.mjs: installs `ref` (or the `localBuild` repo dir) into `home` (default
 * `tmp.home`) with `tmp.env`, and dies (exit 70) at the planted
 * host command. The child's own HOME is another scratch folder, never the real home and never
 * the test home (with HARNESS_KIT_TEST=1, util.resolveHome refuses the child's own home).
 * The child's TMPDIR is a scratch folder of its own too, returned as `tmpDir`: the child dies
 * before install()'s finally block removes its harness-kit-install-* scratch, and cleanup()
 * removes this folder with that scratch inside, so a crash test leaves nothing in the temp folder.
 */
export function runCrashChild({ tmp, ref, crash, hooks = false, home = tmp.home, localBuild = null }) {
  const childHome = makeTempDir("harness-kit-child-home-");
  const childTmp = makeTempDir("harness-kit-child-tmp-");
  const result = spawnSync(process.execPath, [path.join(HERE, "crash-install.mjs"), JSON.stringify({ home, env: tmp.env, ref, crash, hooks, localBuild })], {
    encoding: "utf8", env: { PATH: process.env.PATH, HOME: childHome, TMPDIR: childTmp },
  });
  return { ...result, tmpDir: childTmp };
}
