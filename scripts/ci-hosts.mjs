#!/usr/bin/env node
/**
 * The host proof (6.8, C9): install the built bundle into real Claude Code
 * and Codex in throwaway homes, and prove the hooks run. No secrets and no
 * paid calls. Runs the same way on a laptop and in CI.
 *
 *   node scripts/ci-hosts.mjs --bundle <artifact folder>   the CI artifact
 *   node scripts/ci-hosts.mjs --package <unzipped bundle>  an unpacked bundle
 *   node scripts/ci-hosts.mjs --scratch                    a build of the working tree
 *
 * It installs with the real installer from the bundle, then reports three
 * results separately and never merges them:
 *
 *   1. replay   recorded payloads against the installed hook, for every host
 *               and event, each with its own expected answer
 *   2. native   each host itself starts with no key and runs the installed
 *               hooks; the sign-in failure is accepted only after that
 *   3. receipt  a real model saw the route; skipped, and reported as skipped,
 *               unless keys are given with --keyed
 *
 * Before anything is broken on purpose, each host must start healthy: doctor
 * exits 0 for Claude Code and 3 ("installed, pending your review") for Codex
 * on its fresh profile. A starting failure fails the proof; it is never read
 * as a control that worked.
 *
 * Then it breaks the installed copy on purpose four ways and requires
 * `doctor` to fail each with the named diagnosis, because a check that cannot
 * fail proves nothing. A fresh Codex profile is expected to be "untrusted",
 * and the readiness checker must say so. The "modified after upgrade" state
 * cannot be produced by automation, so it is checked from a recorded
 * inventory and labelled fixture evidence.
 *
 * A host CLI that is not installed makes that host UNPROVED, never passed.
 * Exit codes: 0 everything proved, 1 something failed, 2 a host is unproved.
 *
 * In CI the job also says which uploaded artifact it tested: the id and the
 * sha256 GitHub gave the Bundle job's upload arrive in
 * SUPER_OUTER_BUNDLE_ARTIFACT_ID and SUPER_OUTER_BUNDLE_ARTIFACT_DIGEST, and
 * `--bundle-proof <file>` writes them, with the bundle's own hashes, to a
 * small file the job uploads. The installer installs only that artifact.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { contractCases, replayContract } from "../ci/hook-contract.mjs";
import {
  claudeNativeStart,
  CODEX_REVIEW_LINE,
  codexNativeStart,
  DOCTOR_EXIT,
  findOnPath,
  HOST_NAMES,
  liveHostPrompt,
  MATERIAL_PROMPT,
  readCodexHookInventory,
  runDoctor,
  TYPO_PROMPT,
} from "../src/doctor.mjs";
import { readCodexPluginHooks } from "./check-codex-hooks.mjs";
import { BUNDLE_PROOF_KIND, compareInstalledTree, extractVerifiedBundle, normalizeSha256, verifyBundleArtifact } from "../src/verified-bundle.mjs";
import { isMainModule } from "../src/is-main.mjs";

const ROOT = path.dirname(path.dirname(fs.realpathSync(fileURLToPath(import.meta.url))));
const FIXTURE = path.join(ROOT, "ci", "fixtures", "codex-hooks-modified.json");
// Each host must list this skill from the installed copy (added in 6.10.0).
const SHIPPED_SKILL_CHECK = "super-outer:eval-design";
const PINS = path.join(ROOT, "ci", "host-versions.json");
const KEY_VARIABLES = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY", "OPENROUTER_API_KEY", "SUPER_OUTER_OPENROUTER_KEY"];
export const HOST_PROOF_EXIT = Object.freeze({ pass: 0, fail: 1, unproved: 2 });

/** The recorded "modified" inventory with its placeholder replaced by an installed plugin folder. */
export const modifiedInventoryFixture = (codexPluginRoot) => {
  const fixture = JSON.parse(fs.readFileSync(FIXTURE, "utf8").split("{{CODEX_PLUGIN_ROOT}}").join(JSON.stringify(codexPluginRoot).slice(1, -1)));
  return fixture;
};

/**
 * Which bundle a run of this proof tested. `artifact` is the upload the job
 * was told it downloaded; `bundle` is what the downloaded files hash to.
 */
export const bundleConsumed = ({ env = process.env, manifest }) => ({
  schema_version: "1.0.0",
  kind: BUNDLE_PROOF_KIND,
  job: env.SUPER_OUTER_CI_JOB || null,
  repository: env.GITHUB_REPOSITORY || null,
  run_id: Number(env.GITHUB_RUN_ID) || null,
  run_attempt: Number(env.GITHUB_RUN_ATTEMPT) || null,
  commit: manifest?.payload_commit ?? null,
  artifact: { id: Number(env.SUPER_OUTER_BUNDLE_ARTIFACT_ID) || null, sha256: normalizeSha256(env.SUPER_OUTER_BUNDLE_ARTIFACT_DIGEST) },
  bundle: manifest ? { version: manifest.version, payload_digest: manifest.payload_digest, sha256: manifest.bundle.sha256, core_sha256: manifest.core.sha256 } : null,
});

/**
 * The doctor result each host must give straight after the install, before
 * any control is injected. Codex on a fresh profile has never been told to
 * trust the hooks, so "pending your review" is its healthy start.
 */
export const EXPECTED_START = Object.freeze({
  claude: Object.freeze({ exit_code: DOCTOR_EXIT.ok, says: "no fault" }),
  codex: Object.freeze({ exit_code: DOCTOR_EXIT.pendingReview, says: "installed, pending your review, because a fresh profile has not trusted the hooks" }),
});

/** Null when the host starts as expected; otherwise the plain reason the proof cannot go on for it. */
export const startingStateProblem = ({ host, exitCode, report }) => {
  const expected = EXPECTED_START[host];
  if (exitCode === expected.exit_code) return null;
  const name = HOST_NAMES[host];
  const findings = (report?.hosts ?? []).find((entry) => entry.host === host)?.findings ?? [];
  const found = findings.length ? ` Doctor found: ${findings.map((finding) => finding.message).join(" ")}` : "";
  if (!Number.isInteger(exitCode)) return `${name}: doctor did not finish, so there is no healthy starting result.${found}`;
  return `${name}: doctor ended with exit ${exitCode}, but a freshly installed ${name} must be at exit ${expected.exit_code} (${expected.says}).${found}`;
};

/** What each broken-on-purpose control does, and the diagnosis doctor must give. */
export const CONTROLS = Object.freeze([
  { id: "delete-hook-file", says: "the hook file is deleted", diagnosis: "hook-file-missing" },
  { id: "corrupt-manifest", says: "the hook list is corrupted", diagnosis: "hook-manifest-unreadable" },
  { id: "disable-plugin", says: "the plugin is switched off", diagnosis: "plugin-disabled" },
  { id: "missing-runtime", says: "the hook command points at a runtime that does not exist", diagnosis: "runtime-missing" },
]);

const parseArguments = (argv) => {
  const options = { hosts: ["claude", "codex"], pinned: false, keyed: false, keep: false };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    const next = () => {
      const given = argv[++index];
      if (given === undefined || given.startsWith("--")) throw new Error(`${value} needs a value.`);
      return given;
    };
    if (value === "--bundle") options.bundle = next();
    else if (value === "--package") options.package = next();
    else if (value === "--scratch") options.scratch = true;
    else if (value === "--hosts") options.hosts = next().split(",").map((host) => host.trim()).filter(Boolean);
    else if (value === "--pinned") options.pinned = true;
    else if (value === "--keyed") options.keyed = true;
    else if (value === "--keep") options.keep = true;
    else if (value === "--json") options.json = next();
    else if (value === "--bundle-proof") options.bundleProof = next();
    else throw new Error(`Unknown option: ${value}. Use --bundle <folder>, --package <folder> or --scratch, with --hosts, --pinned, --keyed, --keep, --json <file> or --bundle-proof <file>.`);
  }
  if ([options.bundle, options.package, options.scratch].filter(Boolean).length !== 1) {
    throw new Error("Give exactly one of --bundle <artifact folder>, --package <unzipped bundle folder> or --scratch.");
  }
  if (options.hosts.some((host) => !["claude", "codex"].includes(host))) throw new Error("Use --hosts with claude, codex or both.");
  return options;
};

const hostVersion = (executable, env) => {
  const result = spawnSync(executable, ["--version"], { encoding: "utf8", env, timeout: 60_000 });
  return String(result.stdout || "").match(/\d+\.\d+\.\d+/)?.[0] ?? null;
};

/** Where the bundle comes from, verified before any of its code runs when it is a CI artifact. */
const prepareBundle = async ({ options, base, env }) => {
  if (options.package) {
    const bundleRoot = fs.realpathSync(path.resolve(options.package));
    return { bundleRoot, label: `an unpacked bundle at ${bundleRoot} (its sha256 was not checked against a manifest)`, verified: false };
  }
  let directory = options.bundle;
  let label = `the built bundle at ${path.resolve(String(directory))}`;
  if (options.scratch) {
    const { scratchCheckout } = await import(pathToFileURL(path.join(ROOT, "developer-update", "build.mjs")).href);
    const checkout = scratchCheckout({ root: ROOT, destination: path.join(base, "scratch-checkout") });
    const build = await import(pathToFileURL(path.join(checkout.root, "developer-update", "build.mjs")).href);
    directory = build.buildBundleArtifact({ root: checkout.root, outputDir: path.join(base, "scratch-artifact"), commit: checkout.commit }).directory;
    label = `a scratch build of the working tree at commit ${checkout.commit}, with any uncommitted changes (not a CI artifact)`;
  }
  const verified = verifyBundleArtifact({ directory: path.resolve(directory), expectedCommit: env.SUPER_OUTER_CI_HEAD || undefined });
  const bundleRoot = extractVerifiedBundle({ verified, destination: path.join(base, "bundle") });
  return {
    bundleRoot,
    verified: true,
    manifest: verified.manifest,
    label: `${label}: commit ${verified.manifest.payload_commit}, payload digest ${verified.manifest.payload_digest}, bundle sha256 ${verified.manifest.bundle.sha256} (verified before any of its code ran)`,
  };
};

const editText = (file, change) => {
  const before = fs.readFileSync(file);
  fs.writeFileSync(file, change(before.toString("utf8")));
  return () => fs.writeFileSync(file, before);
};
const moveAway = (file) => {
  fs.renameSync(file, `${file}.control-off`);
  return () => fs.renameSync(`${file}.control-off`, file);
};

/** Applies one control to one host's installed copy and returns the function that undoes it. */
const applyControl = ({ control, host, home, roots, pluginId }) => {
  const undo = [];
  if (control === "delete-hook-file") for (const root of roots) undo.push(moveAway(path.join(root, "hooks", "super-outer-hook.mjs")));
  if (control === "corrupt-manifest") for (const root of roots) undo.push(editText(path.join(root, "hooks", "hooks.json"), () => "{ this hook list was corrupted on purpose"));
  if (control === "missing-runtime") for (const root of roots) undo.push(editText(path.join(root, "hooks", "hooks.json"), (text) => text.replaceAll('"node \\"', '"/nonexistent/super-outer-ci/node \\"')));
  if (control === "disable-plugin") {
    if (host === "claude") {
      undo.push(editText(path.join(home, ".claude", "settings.json"), (text) => {
        const settings = JSON.parse(text);
        settings.enabledPlugins = { ...(settings.enabledPlugins ?? {}), [pluginId]: false };
        return `${JSON.stringify(settings, null, 2)}\n`;
      }));
    } else {
      undo.push(editText(path.join(home, ".codex", "config.toml"), (text) => {
        const header = `[plugins."${pluginId}"]`;
        const at = text.indexOf(header);
        if (at < 0) throw new Error(`Codex's config has no ${header} table to switch off.`);
        return `${text.slice(0, at)}${text.slice(at).replace(/enabled\s*=\s*true/, "enabled = false")}`;
      }));
    }
  }
  return () => { for (const step of undo.reverse()) step(); };
};

/**
 * Runs the whole proof and returns the report. `log` receives each plain line
 * as it is known, so a long run shows progress.
 */
export const runHostProof = async ({ options, env: baseEnv = process.env, log = () => {} }) => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "so-ci-hosts-")));
  const home = path.join(base, "home");
  const project = path.join(base, "project");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  // Throwaway everything, and no key of any kind: nothing here can spend money or touch a real profile.
  const env = { ...baseEnv, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, ".claude"), CODEX_HOME: path.join(home, ".codex"), SUPER_OUTER_JEV: "off" };
  for (const key of [...KEY_VARIABLES, "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SSE_PORT", "CODEX_THREAD_ID", "CLAUDE_SESSION_ID"]) delete env[key];
  const failures = [];
  const unproved = [];
  const fail = (message) => { failures.push(message); log(`  FAIL: ${message}`); };
  const report = {
    schema_version: "1.0.0",
    started_at: new Date().toISOString(),
    platform: `${process.platform} ${os.release()}, Node ${process.versions.node}`,
    hosts: {},
    install: null,
    replay: { status: "not-run", results: [] },
    native: {},
    model_receipt: { status: "skipped", reason: "no keys were provided" },
    codex_trust: null,
    codex_skills: null,
    fixture_evidence: null,
    controls: [],
  };
  try {
    log("Super-outer host proof");
    const bundle = await prepareBundle({ options, base, env: baseEnv });
    report.source = { label: bundle.label, verified: bundle.verified, manifest: bundle.manifest ?? null };
    log(`Source: ${bundle.label}.`);
    // Which uploaded artifact this is, so the installer can require the very one this job tested.
    report.bundle_consumed = bundleConsumed({ env: baseEnv, manifest: bundle.manifest });
    const { artifact: consumedArtifact } = report.bundle_consumed;
    if (consumedArtifact.id && consumedArtifact.sha256) {
      log(`Bundle consumed: artifact id ${consumedArtifact.id}, artifact sha256 ${consumedArtifact.sha256}, as uploaded by the Bundle job${report.bundle_consumed.run_id ? ` of run ${report.bundle_consumed.run_id}, attempt ${report.bundle_consumed.run_attempt}` : ""}.`);
    } else if (options.bundleProof) {
      fail("The job was asked to record which bundle artifact it tested, but it was not told the artifact's id and sha256 (SUPER_OUTER_BUNDLE_ARTIFACT_ID, SUPER_OUTER_BUNDLE_ARTIFACT_DIGEST).");
    } else log("Bundle consumed: no uploaded artifact was named, so this run cannot stand behind an install.");
    const packageManifest = JSON.parse(fs.readFileSync(path.join(bundle.bundleRoot, "PACKAGE-MANIFEST.json"), "utf8"));
    const payloadDigest = packageManifest.payload_digest;
    const version = packageManifest.version;
    const payloadRoot = path.join(bundle.bundleRoot, "marketplace", "plugins", "super-outer");

    const pins = JSON.parse(fs.readFileSync(PINS, "utf8")).hosts;
    const executables = {};
    for (const host of options.hosts) {
      const executable = baseEnv[`SUPER_OUTER_${host.toUpperCase()}_BIN`] || findOnPath(pins[host].command, baseEnv);
      const name = HOST_NAMES[host];
      if (!executable || !fs.existsSync(executable)) {
        report.hosts[host] = { installed: false, status: "unproved" };
        unproved.push(`${name} is not installed on this machine, so nothing was proved for it.`);
        log(`${name}: ${name} is not installed on this machine, so nothing was proved for it (UNPROVED).`);
        continue;
      }
      executables[host] = executable;
      const found = hostVersion(executable, env);
      report.hosts[host] = { installed: true, executable, version: found, pinned: pins[host].version, status: "pending" };
      log(`${name}: ${found ?? "unknown version"} at ${executable} (CI pins ${pins[host].version}).`);
      if (options.pinned && found !== pins[host].version) fail(`${name} is ${found ?? "an unknown version"}, but ci/host-versions.json pins ${pins[host].version}.`);
    }
    const present = Object.keys(executables);

    // The real installer, from the bundle, never from the source tree.
    if (present.length > 0) {
      const installer = path.join(bundle.bundleRoot, "runtime", "developer-upgrade.mjs");
      const installed = spawnSync(process.execPath, [installer, "install", "--bundle", bundle.bundleRoot, "--home", home, "--yes", "--json"], {
        encoding: "utf8", env: { ...env, SUPER_OUTER_CLAUDE_BIN: executables.claude ?? "", SUPER_OUTER_CODEX_BIN: executables.codex ?? "" }, cwd: base, timeout: 600_000, maxBuffer: 64 * 1024 * 1024,
      });
      const outcome = installed.status === 0 ? JSON.parse(installed.stdout) : null;
      report.install = { exit_code: installed.status, valid: outcome?.valid ?? false, components: outcome?.components ?? null, error: installed.status === 0 ? null : (installed.stderr || installed.stdout).trim().slice(0, 600) };
      if (installed.status !== 0 || outcome?.valid !== true) fail(`The real installer from the bundle did not complete: ${report.install.error || "its own verification failed"}.`);
      else log(`Install: the real installer from the bundle installed Super-outer ${version} into a throwaway home (optional parts: ${(outcome.components ?? []).join(", ") || "none"}).`);
    }
    const installOk = present.length > 0 && failures.length === 0;

    // Where each host really keeps and runs the plugin, read by doctor from the host's own files.
    const inventory = installOk && executables.codex
      ? await readCodexHookInventory({ executable: executables.codex, profile: env.CODEX_HOME, project, env })
      : { ran: false, reason: "Codex is not installed" };
    const static0 = installOk ? await runDoctor({
      home, project, env, hosts: present, executables,
      probes: { codexInventory: async () => inventory },
    }) : null;
    const hostReport = (host) => static0?.hosts.find((entry) => entry.host === host && entry.present);
    const rootsOf = (host) => (hostReport(host)?.plugin?.roots ?? []).map((root) => root.path);
    const loadedRoot = (host) => hostReport(host)?.plugin?.roots?.find((root) => root.role === "loaded")?.path;
    if (installOk) {
      for (const host of present) {
        const roots = rootsOf(host);
        if (roots.length === 0) { fail(`${HOST_NAMES[host]} holds no installed copy of Super-outer after the install.`); continue; }
        // A healthy start is required before anything else is read as proof.
        const startExit = { ok: DOCTOR_EXIT.ok, "pending-review": DOCTOR_EXIT.pendingReview, failed: DOCTOR_EXIT.failed }[hostReport(host)?.outcome] ?? null;
        const startProblem = startingStateProblem({ host, exitCode: startExit, report: static0 });
        report.hosts[host].starting_doctor_exit_code = startExit;
        if (startProblem) fail(`Starting state, ${startProblem}`);
        else log(`  ${HOST_NAMES[host]}: straight after the install, doctor reports ${EXPECTED_START[host].says} (exit ${startExit}), as a healthy install must.`);
        const compared = roots.map((root) => ({ root, ...compareInstalledTree({ installedRoot: root, payloadDigest }) }));
        report.hosts[host].installed_trees = compared;
        if (compared.every((entry) => entry.matches)) log(`  ${HOST_NAMES[host]}: ${roots.length === 1 ? "the installed tree matches" : `both installed copies match`} the payload digest.`);
        else fail(`${HOST_NAMES[host]}: an installed copy does not match the payload digest (${compared.filter((entry) => !entry.matches).map((entry) => entry.root).join(", ")}).`);
      }
    }

    // Result 1: replay.
    log("");
    log("Result 1. Replay of recorded payloads, each run with the command and event argument the installed host registered");
    const replayTargets = {};
    for (const host of present) {
      const root = loadedRoot(host);
      if (!installOk || !root) continue;
      replayTargets[host] = { hookFile: path.join(root, "hooks", "super-outer-hook.mjs"), manifest: path.join(root, "hooks", "hooks.json"), home };
      // Codex is replayed from the commands Codex itself listed, which is what it would run.
      if (host === "codex") replayTargets[host].registrations = (inventory.hooks ?? []).filter((hook) => String(hook.pluginId ?? "").startsWith("super-outer@"));
    }
    // Cursor needs no CLI: its bridge and runtime are installed from the bundle's payload and replayed.
    const cursorHome = path.join(base, "cursor-home");
    fs.mkdirSync(path.join(cursorHome, ".cursor"), { recursive: true });
    const cursorInstall = spawnSync(process.execPath, [path.join(payloadRoot, "scripts", "install-cursor.mjs")], {
      encoding: "utf8", env: { ...env, HOME: cursorHome, SUPER_OUTER_INSTALL_HOME: cursorHome }, cwd: base, timeout: 300_000,
    });
    if (cursorInstall.status === 0) {
      replayTargets.cursor = {
        hookFile: path.join(cursorHome, ".cursor", "hooks", "super-outer-bridge.mjs"),
        manifest: path.join(cursorHome, ".cursor", "hooks.json"),
        runtimeRoot: path.join(cursorHome, ".super-outer", "cursor-runtime"),
        home: cursorHome,
      };
    } else fail(`The Cursor installer from the bundle did not complete: ${(cursorInstall.stderr || cursorInstall.stdout).trim().slice(0, 300)}.`);
    report.replay.results = replayContract({ hosts: replayTargets, env, scratch: path.join(base, "replay") });
    for (const host of Object.keys(replayTargets)) {
      const results = report.replay.results.filter((result) => result.host === host);
      const passed = results.filter((result) => result.pass);
      const detail = results.map((result) => `${result.event}${result.case === "material" || result.case === "typo" ? ` (${result.case})` : ""}: ${result.expect === "route" ? "route line and receipt" : result.expect === "quiet" ? "quiet" : result.expect === "silent" ? `healthy silence (printed ${result.printed})` : result.expect === "allow" ? "allowed" : "not blocked"}, ${result.elapsed_ms} ms`).join("; ");
      log(`  ${HOST_NAMES[host]}${host === "cursor" ? " (bridge and runtime installed from the bundle; Cursor itself was not started)" : ""}: ${passed.length} of ${results.length} answers as defined. ${detail}.`);
      for (const result of results.filter((entry) => !entry.pass)) fail(`Replay, ${HOST_NAMES[host]} ${result.event} (${result.case}): ${result.why}.`);
      if (results.length !== contractCases(host).length) fail(`Replay, ${HOST_NAMES[host]}: ${results.length} cases ran, ${contractCases(host).length} are defined.`);
    }
    report.replay.status = report.replay.results.every((result) => result.pass) && Object.keys(replayTargets).length > 0 ? "passed" : "failed";
    for (const host of options.hosts.filter((entry) => !replayTargets[entry])) log(`  ${HOST_NAMES[host]}: not replayed, because nothing was installed for it.`);

    // Result 2: native execution, no key.
    log("");
    log("Result 2. Native execution by each host, with no key");
    if (installOk && executables.claude) {
      const expectedRoots = rootsOf("claude");
      const material = await claudeNativeStart({ executable: executables.claude, profile: env.CLAUDE_CONFIG_DIR, project, env, expectedRoots });
      const typo = await claudeNativeStart({ executable: executables.claude, profile: env.CLAUDE_CONFIG_DIR, project, env, expectedRoots, prompt: TYPO_PROMPT });
      report.native.claude = { material, typo };
      const evidence = material.evidence ?? {};
      const typoEvidence = typo.evidence ?? {};
      const problems = [];
      if (!material.passed) problems.push(material.reason || "the start did not complete");
      if (!evidence.challenge_seen_prompt_routed) problems.push("the prompt hook did not route the material request under this run's challenge");
      if (evidence.ended_with !== "authentication failure") problems.push(`the run ended with "${evidence.ended_with}", not the expected sign-in failure`);
      if (Number(evidence.cost_usd) !== 0 || Number(typoEvidence.cost_usd) !== 0) problems.push("the host reported a cost, so a model was called");
      if (!typoEvidence.challenge_seen_prompt_completed || typoEvidence.challenge_seen_prompt_routed) problems.push("the typo control, in its own fresh turn, was not quiet");
      if (!(evidence.skills ?? []).includes(SHIPPED_SKILL_CHECK)) problems.push(`Claude Code did not list the ${SHIPPED_SKILL_CHECK} skill`);
      report.native.claude.status = problems.length ? "failed" : "passed";
      if (problems.length) fail(`Native, Claude Code: ${problems.join("; ")}.`);
      else log(`  Claude Code ${evidence.host_version}: PASS. It listed super-outer from the installed copy (${evidence.plugin_path}), ran SessionStart (exit 0) and the prompt hook, and the installed hook recorded this run's one-time challenge and routed the material request. A typo in its own fresh turn stayed quiet. Only then did the run end with the expected sign-in failure. Cost: 0.`);
    }
    if (installOk && executables.codex) {
      const root = loadedRoot("codex");
      const listed = (inventory.hooks ?? []).filter((hook) => String(hook.pluginId ?? "").startsWith("super-outer@"));
      const events = listed.map((hook) => hook.eventName).sort();
      const wanted = ["postToolUse", "preToolUse", "sessionStart", "stop", "userPromptSubmit"];
      const problems = [];
      if (!inventory.ran) problems.push(`Codex's app server did not list hooks (${inventory.reason})`);
      if (JSON.stringify(events) !== JSON.stringify(wanted)) problems.push(`Codex lists these Super-outer events: ${events.join(", ") || "none"}; five are required`);
      if (listed.some((hook) => hook.enabled !== true)) problems.push("a listed hook is not enabled");
      // plugin/read on the installed copy, in this throwaway profile, must list the newest skill.
      const discovery = root ? await readCodexPluginHooks({ pluginFolder: root, codex: executables.codex, env }) : { ran: false, reason: "no installed copy was found" };
      report.codex_skills = discovery.ran ? discovery.skills : null;
      if (!discovery.ran) problems.push(`Codex's plugin/read did not answer (${discovery.reason})`);
      else if (!discovery.skills.includes(SHIPPED_SKILL_CHECK)) problems.push(`Codex's plugin/read does not list the ${SHIPPED_SKILL_CHECK} skill`);
      if (root && listed.some((hook) => !String(hook.command ?? "").includes(path.join(root, "hooks", "super-outer-hook.mjs")))) problems.push("a listed hook does not point at the installed copy");
      const trust = [...new Set(listed.map((hook) => hook.trustStatus))];
      // Fresh profile: trust was never given, and automation cannot give it.
      const doctorCli = path.join(home, ".super-outer", "developer-marketplace", version, "plugins", "super-outer", "bin", "super-outer.mjs");
      const doctorRun = spawnSync(process.execPath, [doctorCli, "doctor", "--home", home, "--project", project, "--hosts", "codex"], { encoding: "utf8", env, cwd: project, timeout: 300_000 });
      const checker = spawnSync(process.execPath, [path.join(root ?? payloadRoot, "scripts", "check-codex-hooks.mjs"), root ?? payloadRoot], { encoding: "utf8", env, cwd: project, timeout: 300_000 });
      report.codex_trust = {
        status_per_event: Object.fromEntries(listed.map((hook) => [hook.eventName, hook.trustStatus])),
        doctor_exit_code: doctorRun.status,
        doctor_names_hooks_step: doctorRun.stdout.includes(CODEX_REVIEW_LINE),
        readiness_checker_exit_code: checker.status,
        readiness_checker_says_untrusted: /untrusted/.test(checker.stderr),
      };
      if (JSON.stringify(trust) !== JSON.stringify(["untrusted"])) problems.push(`a fresh profile should list every hook as untrusted, but Codex reports: ${trust.join(", ") || "nothing"}`);
      if (doctorRun.status !== DOCTOR_EXIT.pendingReview || !report.codex_trust.doctor_names_hooks_step) problems.push(`the installed doctor should exit ${DOCTOR_EXIT.pendingReview} and name the /hooks step, but exited ${doctorRun.status}`);
      if (checker.status === 0 || !report.codex_trust.readiness_checker_says_untrusted) problems.push(`the readiness checker should exit non-zero and say "untrusted", but exited ${checker.status}`);
      if (!problems.length) log(`  Codex trust on a fresh profile: all five events are enabled, point at the installed copy and are "untrusted", as expected. The installed doctor exited ${doctorRun.status} ("installed, pending your review") and named the /hooks step. The readiness checker exited ${checker.status} and said "untrusted".`);
      // Codex's own flag for pipelines, in this throwaway profile only, to show the hooks execute once trusted.
      const material = await codexNativeStart({ executable: executables.codex, profile: env.CODEX_HOME, project, env, expectedRoot: root, bypassHookTrust: true });
      const typo = await codexNativeStart({ executable: executables.codex, profile: env.CODEX_HOME, project, env, expectedRoot: root, bypassHookTrust: true, prompt: TYPO_PROMPT });
      report.native.codex = { material, typo };
      const evidence = material.evidence ?? {};
      const typoEvidence = typo.evidence ?? {};
      if (!material.passed) problems.push(material.reason || "the start did not complete");
      if (evidence.ended_with !== "authentication failure") problems.push(`the run ended with "${evidence.ended_with}", not the expected sign-in failure`);
      if (!typoEvidence.challenge_seen_prompt_completed || typoEvidence.challenge_seen_prompt_routed || typoEvidence.route_in_session_file) problems.push("the typo control, in its own fresh turn, was not quiet");
      report.native.codex.status = problems.length ? "failed" : "passed";
      if (problems.length) fail(`Native, Codex: ${problems.join("; ")}.`);
      else log(`  Codex ${report.hosts.codex.version}: PASS. With Codex's own --dangerously-bypass-hook-trust flag, in this throwaway profile only, Codex ran the installed hooks: the hook recorded this run's one-time challenge, and the new session file holds the "Super-outer routed this request" message naming the installed copy. A typo in its own fresh turn stayed quiet. Only then did the run end with the expected sign-in failure (401).`);
    }
    for (const host of options.hosts.filter((entry) => !report.native[entry])) log(`  ${HOST_NAMES[host]}: not run${executables[host] ? ", because the install did not complete" : ", because it is not installed here"}.`);

    // Result 3: model receipt.
    log("");
    log("Result 3. Model receipt on a real prompt");
    const keys = { claude: baseEnv.ANTHROPIC_API_KEY, codex: baseEnv.OPENAI_API_KEY };
    const keyedHosts = options.keyed ? present.filter((host) => keys[host]) : [];
    if (keyedHosts.length === 0) {
      report.model_receipt = { status: "skipped", reason: options.keyed ? "--keyed was given but no key was found in the environment" : "no keys were provided" };
      log(`  SKIPPED: ${report.model_receipt.reason}. This is not a pass.`);
    } else if (!installOk) {
      report.model_receipt = { status: "skipped", reason: "the install did not complete" };
      log("  SKIPPED: the install did not complete. This is not a pass.");
    } else {
      report.model_receipt = { status: "passed", hosts: {} };
      for (const host of keyedHosts) {
        const keyed = { ...env, ...(host === "claude" ? { ANTHROPIC_API_KEY: keys.claude } : { OPENAI_API_KEY: keys.codex, CODEX_API_KEY: keys.codex }) };
        // Two independent prompts, each a fresh material turn with its own receipt and its own typo control.
        const turns = [];
        for (let index = 0; index < 2; index += 1) {
          turns.push(await liveHostPrompt({
            host, executable: executables[host], profile: host === "claude" ? env.CLAUDE_CONFIG_DIR : env.CODEX_HOME, project, env: keyed,
            extraArgs: host === "codex" ? ["--dangerously-bypass-hook-trust"] : [],
          }));
        }
        const good = turns.every((turn) => turn.attempted && turn.material?.receipt_returned && turn.typo?.completed === true && turn.typo?.quiet);
        report.model_receipt.hosts[host] = { status: good ? "passed" : "failed", turns };
        if (good) log(`  ${HOST_NAMES[host]}: PASS. Two independent material prompts each came back with their one-time route receipt, and each typo control stayed quiet.${host === "codex" ? " Hook trust was bypassed with Codex's own flag in this throwaway profile." : ""}`);
        else { report.model_receipt.status = "failed"; fail(`Model receipt, ${HOST_NAMES[host]}: a prompt came back without its route receipt, or a typo control did not complete or was not quiet.`); }
      }
      for (const host of present.filter((entry) => !keyedHosts.includes(entry))) log(`  ${HOST_NAMES[host]}: SKIPPED, no key was provided for it. This is not a pass.`);
    }

    // Fixture evidence: the state that silenced 6.7.0.
    log("");
    log("Modified after an upgrade (fixture evidence, recorded from Codex 0.169.0 on 29 November 2026)");
    if (installOk && executables.codex && loadedRoot("codex")) {
      const fixture = modifiedInventoryFixture(loadedRoot("codex"));
      const fixed = await runDoctor({ home, project, env, hosts: ["codex"], executables, probes: { codexInventory: async () => ({ ran: true, hooks: fixture.hooks }) } });
      const codex = fixed.hosts.find((entry) => entry.host === "codex");
      report.fixture_evidence = { kind: "fixture", exit_code: fixed.exit_code, outcome: fixed.outcome, next_step: codex?.next_step ?? null, modified_events: codex?.review?.modified ?? [] };
      if (fixed.exit_code === DOCTOR_EXIT.pendingReview && codex?.next_step === CODEX_REVIEW_LINE && codex.review.modified.length === 5) {
        log(`  Given the recorded inventory in which Codex marks all five hooks "modified", doctor exits ${fixed.exit_code} ("installed, pending your review") and names the /hooks step. This is fixture evidence: automation cannot grant trust, so the state was not produced live.`);
      } else fail(`Fixture evidence: the recorded "modified" inventory should give the pending-review outcome, but doctor reported ${fixed.outcome} (exit ${fixed.exit_code}).`);
    } else log("  Not run, because Codex was not installed into.");

    // Broken-on-purpose controls, in the installed copy, undone after each.
    log("");
    log("Broken-on-purpose controls (each is injected into the installed copy, checked with the installed doctor, then undone)");
    if (installOk) {
      const doctorCli = path.join(home, ".super-outer", "developer-marketplace", version, "plugins", "super-outer", "bin", "super-outer.mjs");
      const runInstalledDoctor = (host) => {
        const result = spawnSync(process.execPath, [doctorCli, "doctor", "--home", home, "--project", project, "--hosts", host, "--json"], { encoding: "utf8", env, cwd: project, timeout: 300_000, maxBuffer: 64 * 1024 * 1024 });
        let parsed = null;
        try { parsed = JSON.parse(result.stdout); } catch {}
        return { exit_code: result.status, report: parsed };
      };
      for (const host of present) {
        // The controls prove doctor can fail. They prove nothing if doctor was already failing.
        const before = runInstalledDoctor(host);
        const startProblem = startingStateProblem({ host, exitCode: before.exit_code, report: before.report });
        if (startProblem) {
          fail(`Control, ${startProblem} The controls were not run for ${HOST_NAMES[host]}, because a start that is already broken makes every control look as if it worked.`);
          continue;
        }
        log(`  ${HOST_NAMES[host]}: before any control, the installed doctor exits ${before.exit_code} (${EXPECTED_START[host].says}).`);
        for (const control of CONTROLS) {
          const undo = applyControl({ control: control.id, host, home, roots: rootsOf(host), pluginId: hostReport(host).plugin.id });
          let outcome;
          try { outcome = runInstalledDoctor(host); } finally { undo(); }
          const findings = outcome.report?.hosts?.find((entry) => entry.host === host)?.findings ?? [];
          const named = findings.find((finding) => finding.code === control.diagnosis);
          const passed = outcome.exit_code === DOCTOR_EXIT.failed && Boolean(named);
          report.controls.push({ control: control.id, host, expected_diagnosis: control.diagnosis, doctor_exit_code: outcome.exit_code, diagnosed: Boolean(named), message: named?.message ?? null, passed });
          if (passed) log(`  ${HOST_NAMES[host]}, ${control.says}: doctor failed (exit ${outcome.exit_code}) with "${control.diagnosis}": ${named.message}`);
          else fail(`Control, ${HOST_NAMES[host]}, ${control.says}: doctor should fail with "${control.diagnosis}", but exited ${outcome.exit_code} with ${findings.map((finding) => finding.code).join(", ") || "no finding"}.`);
        }
        const after = runInstalledDoctor(host);
        const endProblem = startingStateProblem({ host, exitCode: after.exit_code, report: after.report });
        if (endProblem) fail(`Control, after every control was undone, ${endProblem}`);
        else log(`  ${HOST_NAMES[host]}: with every control undone, doctor is back to exit ${after.exit_code}.`);
      }
    } else log("  Not run, because nothing was installed.");

    for (const host of present) report.hosts[host].status = failures.some((message) => message.includes(HOST_NAMES[host])) ? "failed" : "proved";
  } catch (error) {
    fail(`The host proof stopped: ${error.message}`);
  } finally {
    if (options.keep) log(`\nKept the throwaway folder: ${base}`);
    else fs.rmSync(base, { recursive: true, force: true });
  }
  report.failures = failures;
  report.unproved = unproved;
  report.outcome = failures.length ? "FAIL" : unproved.length ? "UNPROVED" : "PASS";
  report.exit_code = failures.length ? HOST_PROOF_EXIT.fail : unproved.length ? HOST_PROOF_EXIT.unproved : HOST_PROOF_EXIT.pass;
  log("");
  if (failures.length) log(`Result: FAIL. ${failures.length} check${failures.length === 1 ? "" : "s"} failed.`);
  else if (unproved.length) log(`Result: UNPROVED. ${unproved.join(" ")} Nothing failed, but this is not a pass.`);
  else log(`Result: PASS. Replay and native execution passed for ${Object.keys(report.native).map((host) => HOST_NAMES[host]).join(" and ")}; the model receipt was ${report.model_receipt.status}.`);
  return report;
};

const invokedDirectly = isMainModule(import.meta.url);

if (invokedDirectly) {
  try {
    const options = parseArguments(process.argv.slice(2));
    const lines = [];
    const report = await runHostProof({ options, log: (line) => { lines.push(line); process.stdout.write(`${line}\n`); } });
    if (options.json) fs.writeFileSync(path.resolve(options.json), `${JSON.stringify(report, null, 2)}\n`);
    if (options.bundleProof && report.bundle_consumed) {
      fs.writeFileSync(path.resolve(options.bundleProof), `${JSON.stringify({ ...report.bundle_consumed, outcome: report.outcome, exit_code: report.exit_code, finished_at: new Date().toISOString() }, null, 2)}\n`);
    }
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Super-outer host proof (${process.platform})\n\n\`\`\`\n${lines.join("\n")}\n\`\`\`\n`);
    process.exitCode = report.exit_code;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
