/**
 * The harness kit's `super-outer-bundle` install adapter (harness-kit/DESIGN.md
 * §3.7, §14.4 step 7.4). The kit runs the transaction (lock, record, receipt,
 * the check after install, undo on failure, self-update); Super-outer's own
 * installer does each step it already proves:
 *
 *   resolve        the kit's CI verdict for the commit, with the required jobs
 *                  read from kit.config.json (ci.required_jobs)
 *   fetch          scripts/install-from-github.mjs fetchVerifiedBundle: the
 *                  artifact both Hosts checks tested (ci.artifact.name), its
 *                  bytes and contents checked against what they tested
 *   apply          installFetchedBundle: the bundle's own installer, its doctor
 *                  and its receipt, with the bundle kept for an offline rollback
 *   undo           rollbackGitHubInstall, only for the install this
 *                  transaction's apply made while it is still the latest
 *   currentCommit  Super-outer's install receipt
 *
 * Importing this module registers the adapter. `createSuperOuterBundleAdapter`
 * takes the installer functions as `deps`, so tests run it with fakes.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { ciVerdict, payloadDigestOfDir, resolveRef, DIGEST_KIND } from "../harness-kit/lib/git-compare.mjs";
import { registerAdapter } from "../harness-kit/lib/install.mjs";
import { KitError } from "../harness-kit/lib/util.mjs";

const HOSTS = Object.freeze(["claude", "codex"]);

const defaultDeps = async () => {
  const installer = await import("../scripts/install-from-github.mjs");
  const doctor = await import("./doctor.mjs");
  const bundle = await import("./verified-bundle.mjs");
  return {
    ARTIFACT_NAME: installer.ARTIFACT_NAME,
    REQUIRED_JOBS: installer.REQUIRED_JOBS,
    INSTALL_RECEIPT: doctor.INSTALL_RECEIPT,
    InstallRefusal: installer.InstallRefusal,
    createGhRunner: installer.createGhRunner,
    fetchVerifiedBundle: installer.fetchVerifiedBundle,
    installFetchedBundle: installer.installFetchedBundle,
    latestRecoveryRecord: installer.latestRecoveryRecord,
    rollbackGitHubInstall: installer.rollbackGitHubInstall,
    extractVerifiedBundle: bundle.extractVerifiedBundle,
    runDoctor: doctor.runDoctor,
  };
};

/** kit.config.json must name what Super-outer's installer proves: its artifact and its required jobs. */
function checkConfig(config, deps) {
  const artifact = config.ci?.artifact?.name;
  if (artifact !== deps.ARTIFACT_NAME) {
    throw new KitError("config-mismatch", `kit.config.json names the CI artifact ${JSON.stringify(artifact)}, but Super-outer's installer installs only ${deps.ARTIFACT_NAME}; nothing was installed.`);
  }
  const jobs = [...(config.ci?.required_jobs ?? [])].sort();
  const proved = [...deps.REQUIRED_JOBS].sort();
  if (JSON.stringify(jobs) !== JSON.stringify(proved)) {
    throw new KitError("config-mismatch", `kit.config.json requires the jobs ${jobs.join(", ")}, but Super-outer's installer proves ${proved.join(", ")}; nothing was installed. Change both in the same commit.`);
  }
}

const refusal = (deps, error) => (deps.InstallRefusal && error instanceof deps.InstallRefusal ? new KitError(error.code ?? "refused", error.message) : error);

export function createSuperOuterBundleAdapter(givenDeps = {}) {
  let loaded = null;
  const deps = async () => {
    loaded ??= { ...(await defaultDeps()), ...givenDeps };
    return loaded;
  };

  return {
    id: "super-outer-bundle",

    async resolve({ config, ref, github }) {
      const d = await deps();
      checkConfig(config, d);
      if (config.ci.status === "planned") throw new KitError("ci-planned", `${config.plugin.display_name} has no install-grade CI yet, so nothing is installed from GitHub.`);
      const commit = await resolveRef({ github, repo: config.github.repo, ref });
      const verdict = await ciVerdict({ github, repo: config.github.repo, sha: commit, ci: config.ci });
      if (!verdict.passed) throw new KitError(verdict.code, verdict.reason, { details: { verdict } });
      return { commit, verdict };
    },

    async fetch({ config, commit, scratch }) {
      const d = await deps();
      checkConfig(config, d);
      const gh = d.gh ?? d.createGhRunner({ env: process.env });
      let fetched;
      try {
        fetched = d.fetchVerifiedBundle({ ref: commit, gh, repository: config.github.repo, scratch });
      } catch (error) {
        throw refusal(d, error);
      }
      if (fetched.commit !== commit) throw new KitError("payload-mismatch", `The verified bundle is for ${String(fetched.commit).slice(0, 12)}, not ${commit.slice(0, 12)}; nothing was installed.`);
      const bundleRoot = d.extractVerifiedBundle({ verified: fetched.bundle, destination: path.join(scratch, "unpacked") });
      const payloadDir = path.join(bundleRoot, "marketplace", "plugins", config.plugin.id);
      if (!fs.existsSync(payloadDir)) throw new KitError("payload-mismatch", `The verified bundle holds no ${config.plugin.id} plugin folder; nothing was installed.`);
      const { include, exclude } = config.install.payload;
      const got = payloadDigestOfDir({ dir: payloadDir, include, exclude });
      return {
        payloadDir, digest: got.digest, digest_kind: DIGEST_KIND, files: got.files, version: fetched.bundle.manifest.version,
        bundle: { fetched, bundle_root: bundleRoot },
      };
    },

    async apply({ config, home, env, fetched, record, log, persist }) {
      const d = await deps();
      for (const hostRecord of record.hosts) hostRecord.applied = "started";
      // Which of Super-outer's own install records this transaction may undo: the
      // one in charge before it is named first, so an undo after a crash still
      // knows which install is not its own (BRK-INST-2).
      record.super_outer = { previous_install: d.latestRecoveryRecord(home)?.id ?? null, install: null };
      persist?.();
      const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "so-kit-apply-")));
      let result;
      try {
        // No choice of optional parts is passed: the bundle's installer keeps the
        // owner's saved one (the status mod), as `npm run install:github` does (BRK-INST-1).
        result = await d.installFetchedBundle({
          fetched: fetched.bundle.fetched, home, components: undefined, live: false, project: home, scratch, log,
          doctor: (options) => d.runDoctor({ ...options, env, hosts: HOSTS }),
        });
      } catch (error) {
        throw refusal(d, error);
      } finally {
        fs.rmSync(scratch, { recursive: true, force: true });
      }
      if (result.outcome === "rolled-back" || result.outcome === "refused") {
        for (const hostRecord of record.hosts) hostRecord.applied = false;
        persist?.();
        throw new KitError("apply-failed", result.reason ?? `Super-outer's installer ended ${result.outcome}.`);
      }
      // An install that changed nothing leaves the earlier record in charge, and this transaction made none.
      const made = d.latestRecoveryRecord(home)?.id ?? null;
      record.super_outer.install = made && made !== record.super_outer.previous_install ? made : null;
      for (const hostRecord of record.hosts) hostRecord.applied = true;
      persist?.();
      return { hosts: record.hosts.map(({ host }) => ({ host })) };
    },

    /**
     * Undoes only the Super-outer install this transaction's apply made, and
     * only while it is still the latest one and not yet undone. A failed apply
     * has already been put back by Super-outer's installer, so the working
     * install before it is left exactly as it is; an install made later, by any
     * path, is never undone from here.
     */
    async undo({ home, record, log }) {
      const d = await deps();
      const mine = record?.super_outer;
      if (!mine) {
        return { restored: false, untouched: true, code: "install-unknown", problems: ["This install transaction does not say which Super-outer install it made, so nothing was undone. Run `super-outer doctor` to see what is installed."] };
      }
      const latest = d.latestRecoveryRecord(home);
      // Nothing this apply made is in charge: it failed and was put back, or it changed nothing.
      if (!latest || latest.id === mine.previous_install) return { restored: true, problems: [] };
      // An apply that finished and made no install of its own has nothing to
      // undo: whatever is in charge now was installed later, another way.
      const finished = Array.isArray(record.hosts) && record.hosts.length > 0 && record.hosts.every((hostRecord) => hostRecord.applied === true);
      if (finished && !mine.install) {
        return { restored: false, untouched: true, code: "superseded", problems: ["A later Super-outer install is now in charge, and this transaction's install changed nothing, so nothing was undone."] };
      }
      // Without a finished apply, a record that follows the earlier one is what a crashed apply left behind.
      const ours = mine.install ? latest.id === mine.install : latest.previous === mine.previous_install;
      if (!ours) {
        return { restored: false, untouched: true, code: "superseded", problems: ["A later Super-outer install is now in charge, so the install this transaction made was not undone. Nothing was changed."] };
      }
      if (!latest.undoable) return { restored: true, problems: [] };
      try {
        const undone = await d.rollbackGitHubInstall({ home, log });
        return undone.rolledBack ? { restored: true, problems: [] } : { restored: false, problems: [undone.reason ?? "Super-outer's rollback changed nothing."] };
      } catch (error) {
        return { restored: false, problems: [error.message] };
      }
    },

    currentCommit({ home }) {
      const receiptFile = path.join(home, loaded?.INSTALL_RECEIPT ?? ".super-outer/install-receipt.json");
      let receipt = null;
      try { receipt = JSON.parse(fs.readFileSync(receiptFile, "utf8")); } catch { return null; }
      return receipt?.provenance === "github-ci" && /^[a-f0-9]{40}$/.test(String(receipt.commit ?? "")) ? { commit: receipt.commit, source: "receipt" } : null;
    },
  };
}

registerAdapter("super-outer-bundle", createSuperOuterBundleAdapter());
