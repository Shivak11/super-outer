#!/usr/bin/env node
/**
 * Runs one verified install in a process of its own, so a test can cut it off
 * the way a closed terminal does: with a kill, and no cleanup.
 *
 *   node fake-install-child.mjs <artifact folder> <home> <cut>
 *
 * `cut` is "live-doctor" (the process kills itself when the live check
 * starts, after every host has been changed) or "none". A kill part-way
 * through a host's own install is staged by the parent through the stand-in
 * hosts (SUPER_OUTER_FAKE_KILL_INSTALLER_AT_HOST). Uses the stand-in gh, the
 * stand-in hosts named in the environment and a stand-in doctor: no network,
 * no real host, no real profile.
 */
import { installFromGitHub } from "../../scripts/install-from-github.mjs";
import { doctorSaying } from "./fake-doctor.mjs";
import { fakeGh } from "./fake-gh.mjs";
import { SCRATCH_COMMIT } from "./scratch-bundle.mjs";

const [artifactDirectory, home, cut = "none"] = process.argv.slice(2);
const github = fakeGh({ commit: SCRATCH_COMMIT, artifactDirectory });
const saying = doctorSaying({ claude: "running", codex: "running", cursor: "configured" });
const result = await installFromGitHub({
  ref: github.ref,
  home,
  gh: github.gh,
  doctor: async (options) => {
    if (cut === "live-doctor" && options.mode === "live") process.kill(process.pid, "SIGKILL");
    return saying(options);
  },
});
process.stdout.write(`${JSON.stringify({ outcome: result.outcome, exit_code: result.exit_code, reason: result.reason })}\n`);
process.exitCode = result.exit_code;
