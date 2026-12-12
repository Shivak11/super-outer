/**
 * The repository files an agent needs to check its own work (plan §7), drafted
 * for any project the first time Super-outer works in it:
 *
 *   .claude/skills/verify/SKILL.md   how to start and drive the project for
 *                                    real, what evidence to report, and the
 *                                    five-clean-runs rule
 *   REVIEW.md                        what Important means here, the nit cap,
 *                                    and triggered checks written as
 *                                    trigger -> check -> incident
 *   .claude/skills/steward/SKILL.md  house rules for looking after a pull
 *                                    request (target branch, commit style,
 *                                    account, lockfile, flaky jobs)
 *   CLAUDE.md                        code conventions only
 *
 * Names follow Claude Code's documentation (checked 11 Dec 2026): `/verify`
 * records its recipe at `.claude/skills/verify/SKILL.md`, which then replaces
 * the bundled `/verify` at the repository root; `/code-review` and Code Review
 * read the root `REVIEW.md` from the default branch, never from the change;
 * `/ship`, `/steward` and PR Steward read `.claude/skills/steward/SKILL.md` as
 * the repository's instructions. That file is the documented exception to the
 * reserved `steward` name: Claude Code does not load it as a custom `/steward`
 * command, so it does not collide with the built-in one.
 *
 *   super-outer repo-files status [dir]    which of the four are missing
 *   super-outer repo-files draft [dir]     write drafts only where missing;
 *                                          never overwrites (exclusive create)
 *   super-outer repo-files triggers [dir]  match the change against the
 *                                          REVIEW.md triggers read from main
 *
 * The project keeps and owns the files after drafting. Drafts hold facts read
 * from the repository (its commands, lockfile, branch and commit style) and
 * placeholders in angle brackets where only the project knows the answer.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { changedFiles, defaultGit, mainRef, readFromRef } from "./gates.mjs";
import { inventory } from "./inventory.mjs";
import { boundaryGate } from "./test-obligations.mjs";
import { matchesAny } from "../harness-kit/lib/util.mjs";

export const REPO_FILES = Object.freeze([
  Object.freeze({ id: "verify", path: ".claude/skills/verify/SKILL.md", what: "how to start and drive the project for real, and what evidence to report" }),
  Object.freeze({ id: "review", path: "REVIEW.md", what: "what Important means here, the nit cap and the triggered checks" }),
  Object.freeze({ id: "steward", path: ".claude/skills/steward/SKILL.md", what: "house rules for looking after a pull request" }),
  Object.freeze({ id: "conventions", path: "CLAUDE.md", what: "code conventions" }),
]);

/** Clean runs in a row before a verify result counts (plan §7, V). */
export const CLEAN_RUNS = 5;

/** The commands the verify skill runs, from its `super-outer test -- <command>` lines; placeholders in angle brackets are not commands. */
export function verifySkillCommands(text) {
  return [...new Set([...String(text ?? "").matchAll(/super-outer test -- ([^`\n]+)/g)].map((match) => match[1].replace(/\s+/g, " ").trim()).filter((command) => command && !/[<>]/.test(command)))];
}

const tryGit = (git, root, args) => {
  try { return git(root, args); } catch { return null; }
};

const readJson = (file) => {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
};

const LOCKFILES = Object.freeze([
  ["package-lock.json", "npm install"],
  ["npm-shrinkwrap.json", "npm install"],
  ["pnpm-lock.yaml", "pnpm install"],
  ["yarn.lock", "yarn install"],
  ["bun.lockb", "bun install"],
  ["poetry.lock", "poetry lock"],
  ["uv.lock", "uv lock"],
  ["Pipfile.lock", "pipenv lock"],
  ["Cargo.lock", "cargo update -p <crate>"],
  ["go.sum", "go mod tidy"],
  ["Gemfile.lock", "bundle install"],
  ["Podfile.lock", "pod install"],
]);

const CONVENTIONAL = /^(?:feat|fix|chore|docs|test|tests|refactor|perf|build|ci|style|revert)(?:\([^)]*\))?!?: /;
const SERVER_PACKAGES = ["express", "fastify", "hono", "koa", "@nestjs/core", "@hapi/hapi"];
const WEB_PACKAGES = ["next", "vite", "react-scripts", "nuxt", "@sveltejs/kit", "astro", "@remix-run/dev", "react", "vue", "svelte"];

/** What the drafts need to know, read from the repository's own files and history. */
export function projectFacts(root, { git = defaultGit } = {}) {
  const facts = inventory(root);
  const present = (name) => fs.existsSync(path.join(root, name));
  const pkg = present("package.json") ? readJson(path.join(root, "package.json")) : null;
  const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) };
  const script = (name) => facts.scripts.find((item) => item.name === name);
  const pyName = present("pyproject.toml") ? fs.readFileSync(path.join(root, "pyproject.toml"), "utf8").match(/^\s*name\s*=\s*"([^"]+)"/m)?.[1] : null;
  const name = (typeof pkg?.name === "string" && pkg.name) || pyName || path.basename(path.resolve(root));

  let kind = "unknown";
  if (present("gradlew") || present("build.gradle") || present("build.gradle.kts") || present("app/build.gradle") || present("app/build.gradle.kts")) kind = "android";
  else if (present("Package.swift") || fs.readdirSync(root).some((entry) => entry.endsWith(".xcodeproj"))) kind = "ios";
  else if (pkg && (facts.browserTooling.length || WEB_PACKAGES.some((dep) => deps[dep]) || script("dev"))) kind = "web";
  else if (pkg && SERVER_PACKAGES.some((dep) => deps[dep])) kind = "service";
  else if (pkg && pkg.bin) kind = "cli";
  else if (pkg) kind = "node";
  else if (present("pyproject.toml") || present("setup.py") || present("requirements.txt")) kind = "python";
  else if (present("Cargo.toml")) kind = "rust";
  else if (present("go.mod")) kind = "go";

  const commands = [];
  const add = (label, command) => { if (command && !commands.some((item) => item.command === command)) commands.push({ label, command }); };
  if (pkg) {
    if (script("verify")) add("full check", "npm run verify");
    if (script("test")) add("tests", "npm test");
    for (const extra of ["lint", "typecheck", "type-check", "check", "build", "e2e"]) if (script(extra)) add(extra, `npm run ${extra}`);
  }
  if (facts.testFrameworks.includes("pytest") || present("pytest.ini")) add("tests", "pytest -q");
  if (present("Cargo.toml")) add("tests", "cargo test");
  if (present("go.mod")) add("tests", "go test ./...");
  if (kind === "android") add("tests", present("gradlew") ? "./gradlew test" : "gradle test");
  if (present("Makefile") && /^test:/m.test(fs.readFileSync(path.join(root, "Makefile"), "utf8"))) add("tests", "make test");

  let start = null;
  if (pkg && script("dev")) start = "npm run dev";
  else if (pkg && script("start")) start = "npm start";
  const bin = pkg?.bin ? (typeof pkg.bin === "string" ? { [name]: pkg.bin } : pkg.bin) : null;
  const binEntry = bin ? Object.entries(bin)[0] : null;

  const lockfile = LOCKFILES.find(([file]) => present(file)) ?? null;
  const ref = mainRef(root, { git });
  const branch = ref ? ref.replace(/^origin\//, "") : "main";
  const remote = (tryGit(git, root, ["remote", "get-url", "origin"]) ?? "").trim();
  const slug = remote.match(/github\.com[:/]+([^/\s]+\/[^/\s]+?)(?:\.git)?$/)?.[1] ?? null;
  const subjects = (tryGit(git, root, ["log", "-30", "--format=%s"]) ?? "").split("\n").filter(Boolean);
  const conventional = subjects.length >= 3 && subjects.filter((line) => CONVENTIONAL.test(line)).length / subjects.length >= 0.6;

  return {
    root: path.resolve(root),
    name,
    kind,
    commands,
    start,
    bin: binEntry ? { name: binEntry[0], file: binEntry[1] } : null,
    browserTooling: facts.browserTooling,
    simulatorScripts: facts.simulatorScripts,
    ciWorkflows: facts.ciWorkflows,
    lockfile: lockfile ? { file: lockfile[0], regenerate: lockfile[1] } : null,
    branch,
    repository: slug,
    commitStyle: conventional ? "conventional" : subjects.length ? "match-recent" : "unknown",
    hasAgents: present("AGENTS.md"),
  };
}

const bullets = (items) => items.map((item) => `- ${item}`).join("\n");
const recorded = (command) => `\`super-outer test -- ${command}\``;

const DRIVE = {
  web: (f) => [
    `Start it with \`${f.start ?? "<the command that serves the app locally>"}\` and wait until it answers.`,
    `Open the page the change touches in a real browser at laptop size (1280 x 800) and phone size (390 x 844)${f.browserTooling.length ? `, with ${f.browserTooling[0]}` : ""}.`,
    "Do the journey the change touches from start to finish, as a person would: tap, type, submit.",
    "Come back later in the same journey: reload, go back, sign out and in, and check the work is still there.",
    "Keep a screenshot at each size, and the browser console's errors.",
  ],
  service: (f) => [
    `Start it with \`${f.start ?? "<the command that starts the service locally>"}\` and wait until it answers.`,
    "Send the requests the change touches, as a real client would, and keep each request and response.",
    "Send one wrong request too (missing field, wrong user, repeated call) and keep the response.",
    "Stop it, start it again, and check that saved data is still there.",
  ],
  cli: (f) => [
    `Run the command as a user would: \`node ${f.bin?.file ?? "<entry file>"} <arguments>\`, in a throwaway folder and, when it writes to the home folder, with a throwaway HOME.`,
    "Give it a real input the change touches, and one wrong input; keep the output and the exit code of each.",
    "Run it a second time on the same input and check the result is the same.",
  ],
  node: () => [
    "Call the code the change touches the way its users do (import it in a short script, or run its entry point) with a real input.",
    "Keep the input, the output and the exit code.",
  ],
  python: () => [
    "Run the program or service the change touches with a real input, as a user would (`python -m <module> <arguments>`, or start the service and send it requests).",
    "Keep the input, the output and the exit code.",
  ],
  android: () => [
    "Build it (`./gradlew assembleDebug`) and install it on an emulator or a device with adb.",
    "Do the journey the change touches with real taps. A lock screen, an overlay or another app's screen needs a real press on the emulator or device: stand-in tests do not prove it.",
    "Close the app and open it again, and check the work is still there.",
    "Keep a screenshot of each step, and the log lines of any error.",
  ],
  ios: () => [
    "Build it and run it in the simulator (or on a device for anything the simulator cannot show).",
    "Do the journey the change touches with real taps, then close and reopen the app and check the work is still there.",
    "Keep a screenshot of each step, and the log lines of any error.",
  ],
  rust: () => ["Run the binary or library entry point the change touches with a real input; keep the input, the output and the exit code."],
  go: () => ["Run the binary or service the change touches with a real input; keep the input, the output and the exit code."],
  unknown: () => [
    "<How a person starts this project, and what they do first.>",
    "<The steps that show the change working, as a person would take them.>",
  ],
};

/** `.claude/skills/verify/SKILL.md`: how to run this project for real. */
export function draftVerifySkill(f) {
  const runs = f.commands.length
    ? bullets(f.commands.map((item) => `${item.label}: ${recorded(item.command)}`))
    : "- <the project's test command>: `super-outer test -- <command>`";
  return `---
name: verify
description: Start and drive ${f.name} for real to confirm a change works, then report the evidence. Use before calling any change to this project done. Tests and type checks alone are not this.
---

# Verify ${f.name}

Run the project the way its users meet it, then report what you saw. The test
suite is the floor, not the proof.

## Checks the machine runs

Run these first. Each is written as \`super-outer test -- <command>\` so the run
is recorded and \`super-outer stamp\` can say how the change was verified;
without Super-outer, run the command after \`--\` directly.

${runs}

## Drive it for real

${DRIVE[f.kind](f).map((step, index) => `${index + 1}. ${step}`).join("\n")}

## Evidence to report

- Each command, its exit code and the last lines of its output.
- Each step taken in the running project and what it showed: the page, the
  response, the file, the screen.
- What could not be run, and why. Say "not verified" for it; never guess.
- The stamp line from \`super-outer stamp\`, or "Verified: none" with the reason.

## Flake-proofing

Trust this recipe once it has run ${CLEAN_RUNS} times in a row, clean, on the same
code; \`super-outer stamp\` shows that as flake-proofed. Do that when this file
is written and whenever its steps change. After that, one clean run per change
is enough. A failure is either the change or a flaky step: find which before
calling the work done. No retries or sleeps to hide it; fix the cause, or
remove the step and record why.

## Keep this file true

When the way to start or drive the project changes, update this file in the
same change.
`;
}

const STARTING_TRIGGERS = Object.freeze([
  "Device lock screen, overlay or another app's screen → a real press on an emulator or device; stand-in tests do not count → stand-in tests passed while every locked press failed on the phone",
  "New or changed queue → each item can be retried and deleted on its own, and none blocks another → one failed item blocked the queue and could not be removed",
  "Capture or recording entry point → opening never records without Start, and the later visit is walked → a screen started recording as soon as it opened",
  "Stored record or session shape → data saved by the old version still loads → <the incident, once this project has one>",
  "Role or data-access change → a property test over every role → one role saw another person's data",
  "Safety or permission hook → the old readings run first unchanged, then old against new on the recorded command set → a rewrite dropped a rule nobody had written a test for",
  "Plugin or package release → CI proves the hooks and the install in every host before any install → hooks were installed but never ran in one host",
]);

/** `REVIEW.md`: what Important means, the nit cap and the triggered checks. */
export function draftReviewMd(f) {
  const skip = [
    f.ciWorkflows.length ? "Anything CI already enforces (see `.github/workflows/`): formatting, lint, type errors" : "<checks CI already enforces: formatting, lint, type errors>",
    f.lockfile ? `\`${f.lockfile.file}\` and generated files` : "<generated files and lockfiles>",
  ];
  return `# Review instructions

Reviews read this file from \`${f.branch}\`, never from the change under review,
so a change cannot edit its own checks. An edit here counts once it is merged.

## What Important means here

Important means a problem the owner would meet in about one session in a
hundred or more often, or any of these at any frequency:

- work or data lost, or something saved that cannot be found again
- private data shown to the wrong person, or logged or sent where it should
  not go
- a safety check, hook or permission step skipped without saying so
- an item stuck so that it blocks others, or that cannot be retried or deleted

Everything else is a Nit at most. A problem that was there before this change
is Pre-existing, never Important.

## Cap the nits

Report at most five Nits per review.

## Do not report

${bullets(skip)}

## Triggered checks

Each line reads: trigger → check → the incident it comes from. Match the change
against every trigger; a trigger may name paths in backticks, which
\`super-outer repo-files triggers\` matches against the changed files. Run each
matched check and say which ran. Add a line after the same kind of miss
happens twice; remove a line that has caught nothing for a long time.

${bullets(STARTING_TRIGGERS)}

## Always check

- <a rule this project wants checked on every change>
`;
}

/** `.claude/skills/steward/SKILL.md`: house rules for a pull request watch (format from Claude Code's docs). */
export function draftStewardSkill(f) {
  const commits = f.commitStyle === "conventional"
    ? "one-line Conventional Commit subjects (`fix: ...`, `feat: ...`), as in this repository's history."
    : f.commitStyle === "match-recent" ? "match the style of the repository's recent commit subjects." : "<the commit message style this repository uses>";
  const lock = f.lockfile
    ? `regenerate \`${f.lockfile.file}\` with \`${f.lockfile.regenerate}\`; never edit it by hand.`
    : "this repository has none; do not add one in a pull request.";
  // A full-check script already runs the others, so it stands alone.
  const full = f.commands.find((item) => item.label === "full check");
  const checks = full ? `\`${full.command}\`` : f.commands.length ? f.commands.map((item) => `\`${item.command}\``).join(", ") : "<the project's checks>";
  return `---
name: steward
description: House rules for looking after pull requests in this repository
user-invocable: false
disable-model-invocation: true
---

- Target branch: \`${f.branch}\`. Never merge, approve or turn on auto-merge; the owner merges.
- Push as ${f.repository ? `an account with write access to ${f.repository}` : "<the account that may push to this repository>"}; check \`gh auth status\` first.
- Commits: ${commits}
- Lockfile: ${lock}
- Before each push, run ${checks} and the verify skill (\`.claude/skills/verify/SKILL.md\`).
- Work on failing checks, merge conflicts and Important findings. Leave design-level review comments to the author.
- Flaky checks: none recorded yet. Re-run a failed job once only when it failed before any test ran; otherwise find the cause. Record each flaky job here with its cause.
- Three pushes for the same failure without it passing: stop and bring it to the owner.
`;
}

/** `CLAUDE.md`: code conventions only (review rules live in REVIEW.md, run steps in the verify skill). */
export function draftConventions(f) {
  const commands = f.commands.length ? bullets(f.commands.map((item) => `${item.label}: \`${item.command}\``)) : "- <the test command>";
  return `# ${f.name}
${f.hasAgents ? "\n@AGENTS.md\n" : ""}
Code conventions for agents working here. Review rules live in \`REVIEW.md\`;
how to run the project for real lives in \`.claude/skills/verify/SKILL.md\`.

## Commands

${commands}

## Conventions

- <language and runtime version, formatting, naming, where things live>
`;
}

const DRAFTERS = Object.freeze({ verify: draftVerifySkill, review: draftReviewMd, steward: draftStewardSkill, conventions: draftConventions });

const resolveRoot = (dir, git) => {
  const top = tryGit(git, dir, ["rev-parse", "--show-toplevel"]);
  return top ? top.trim() : path.resolve(dir);
};

/** Which of the four files the project has. */
export function repoFilesStatus(dir, { git = defaultGit } = {}) {
  const root = resolveRoot(dir, git);
  const files = REPO_FILES.map((file) => ({ id: file.id, path: file.path, what: file.what, present: fs.existsSync(path.join(root, file.path)) }));
  const missing = files.filter((file) => !file.present);
  return {
    root,
    files,
    missing: missing.map((file) => file.path),
    says: missing.length
      ? `This project has no ${missing.map((file) => file.path).join(", ")}. Super-outer can draft ${missing.length === 1 ? "it" : "them"} with \`super-outer repo-files draft\`; the project keeps and owns the files.`
      : "This project has all four repository files.",
  };
}

/** A request the drafter refuses; the command line reports it as a usage mistake. */
export class DraftRefused extends Error {
  constructor(message) {
    super(message);
    this.name = "DraftRefused";
    this.usage = true;
  }
}

const realpath = (file) => { try { return fs.realpathSync(file); } catch { return path.resolve(file); } };

/**
 * Write drafts where a file is missing. An existing file is never touched,
 * even when it appears between the check and the write (exclusive create).
 * Outside a git repository, or at the home folder, drafting is refused unless
 * forced: there a verify skill would apply to every project on the machine.
 */
export function draftRepoFiles(dir, { git = defaultGit, only, force = false, home = os.homedir() } = {}) {
  const top = tryGit(git, path.resolve(dir), ["rev-parse", "--show-toplevel"]);
  if (!force && !top) {
    throw new DraftRefused(`${path.resolve(dir)} is not inside a git repository, so drafted files would sit in a loose folder and apply to every project under it. Run it inside the project, or add --force.`);
  }
  if (!force && home && realpath(top.trim()) === realpath(home)) {
    throw new DraftRefused(`${top.trim()} is the home folder; a verify skill there would apply to every project. Run it inside the project, or add --force.`);
  }
  const root = resolveRoot(dir, git);
  const facts = projectFacts(root, { git });
  const results = [];
  for (const file of REPO_FILES) {
    if (only && !only.includes(file.id)) continue;
    const target = path.join(root, file.path);
    if (fs.existsSync(target)) { results.push({ id: file.id, path: file.path, status: "kept" }); continue; }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    try {
      fs.writeFileSync(target, DRAFTERS[file.id](facts), { flag: "wx" });
      results.push({ id: file.id, path: file.path, status: "drafted" });
    } catch (error) {
      if (error.code === "EEXIST") results.push({ id: file.id, path: file.path, status: "kept" });
      else throw error;
    }
  }
  const drafted = results.filter((item) => item.status === "drafted");
  return {
    root,
    kind: facts.kind,
    files: results,
    says: drafted.length
      ? `Drafted ${drafted.map((item) => item.path).join(", ")}. Read each draft, fill the parts in angle brackets, and commit them; nothing existing was changed.`
      : "Nothing drafted: every file was already there, and existing files are never overwritten.",
  };
}

const ARROW = /\s*(?:→|->)\s*/;
const looksLikePath = (token) => /[/*]/.test(token) || /\.[a-z0-9]{1,6}$/i.test(token);

/** The triggered checks in a REVIEW.md: `- trigger → check → incident`, with any backticked paths in the trigger. */
export function parseTriggers(text) {
  const lines = String(text ?? "").split("\n");
  const start = lines.findIndex((line) => /^#{1,6}\s+Triggered checks\b/i.test(line));
  if (start === -1) return [];
  const triggers = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(line)) break;
    const item = line.match(/^\s*[-*]\s+(.*)$/)?.[1];
    if (!item) continue;
    const parts = item.split(ARROW);
    if (parts.length < 3) continue;
    const [trigger, check, ...incident] = parts;
    const globs = [...trigger.matchAll(/`([^`]+)`/g)].map((match) => match[1].trim()).filter(looksLikePath);
    triggers.push({ trigger: trigger.trim(), check: check.trim(), incident: incident.join(" → ").trim(), globs });
  }
  return triggers;
}

/**
 * The REVIEW.md triggers this change meets, read from main. Triggers with
 * paths are matched against the changed files; the rest need the agent's
 * judgement and are listed for it. A branch that edits REVIEW.md is told its
 * edit does not count yet. The `boundary-tests` gate runs here too, since
 * this is the step before a review or a push.
 */
export function matchTriggers(dir, { base, git = defaultGit, env = process.env, now } = {}) {
  const root = resolveRoot(dir, git);
  const ref = mainRef(root, { base, git });
  const fromMain = readFromRef(root, ref, "REVIEW.md", { git });
  const changed = changedFiles(root, ref, { git });
  const { boundary, gate } = boundaryGate(root, { ref, git, env, now });
  const boundaryNote = boundary.edited.length ? ` ${boundary.says}` : "";
  if (!fromMain) {
    return {
      root, main: ref, review_md: null, changed,
      matched: [], judge: [],
      gates: [gate],
      says: `${ref ? `${ref} has no REVIEW.md yet, so no trigger applies; a REVIEW.md on this branch counts only after it is merged.` : "This repository has no main branch yet, so no REVIEW.md can be read from it."}${boundaryNote}`,
    };
  }
  const triggers = parseTriggers(fromMain);
  const matched = [];
  const judge = [];
  for (const item of triggers) {
    if (!item.globs.length) { judge.push(item); continue; }
    const files = changed.filter((file) => matchesAny(file, item.globs));
    if (files.length) matched.push({ ...item, files });
  }
  const local = fs.existsSync(path.join(root, "REVIEW.md")) ? fs.readFileSync(path.join(root, "REVIEW.md"), "utf8") : null;
  const editedHere = local !== null && local !== fromMain;
  return {
    root, main: ref, review_md: `${ref}:REVIEW.md`, changed,
    matched, judge,
    ...(editedHere ? { edited_on_this_branch: true } : {}),
    gates: [gate],
    says: `${matched.length} trigger${matched.length === 1 ? "" : "s"} matched by path; ${judge.length} more name no paths and need judging against the change.${editedHere ? " This branch edits REVIEW.md; the edit counts only after it is merged." : ""}${boundaryNote}`,
  };
}
