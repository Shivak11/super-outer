// What every skill Super-outer ships must do, read from the skills/ folder and
// from the move manifest, so a skill added or moved in is checked without
// editing this file. No network, no hook runs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { LAUNCHER } from "../developer-update/runtime/developer-upgrade.mjs";
import { defaultSearch } from "../src/archetypes.mjs";
import { checkMoments } from "../src/work-under-way.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (relative) => readFileSync(path.join(root, relative), "utf8");
const SHIPPED = readdirSync(path.join(root, "skills"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
const MOVES = JSON.parse(read("harness-kit/moves.json"));
const MOVED_IN = MOVES.entries.filter((entry) => ["move", "split"].includes(entry.action) && entry.target?.plugin === "super-outer");
// Every skill the manifest gives Super-outer, the ones that stay included, so a
// stay entry's not-for sentence is checked as well as a moved one's.
const OURS = MOVES.entries.filter((entry) => entry.target?.plugin === "super-outer");
const descriptionOf = (skill) => {
  const head = /^---\n([\s\S]*?)\n---/.exec(read(`skills/${skill}/SKILL.md`))?.[1] ?? "";
  const raw = /^description:\s*(.+)$/m.exec(head)?.[1]?.trim() ?? "";
  return raw.startsWith('"') ? JSON.parse(raw) : raw;
};
const markdownFiles = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  if (entry.isDirectory()) return markdownFiles(full);
  return entry.name.endsWith(".md") ? [full] : [];
});
const textFiles = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  if (entry.isDirectory()) return textFiles(full);
  return /\.(md|json|ya?ml|py|mjs|js|ts|sh)$/.test(entry.name) ? [full] : [];
});

test("the move manifest's skills for Super-outer are all here, each under its new name", () => {
  assert.ok(MOVED_IN.length >= 5, "the manifest moves skills into Super-outer");
  for (const entry of MOVED_IN) {
    assert.equal(entry.target.path_in_target_repo, `skills/${entry.target.name}`, entry.id);
    assert.ok(SHIPPED.includes(entry.target.name), `${entry.target.name} is shipped`);
  }
});

test("each skill the manifest gives Super-outer says, in its description, what it is not for and where that work goes", () => {
  assert.ok(OURS.some((entry) => entry.action === "stay"), "the manifest's stay entries are checked too");
  for (const entry of OURS) {
    const description = descriptionOf(entry.target.name);
    assert.ok(entry.not_for, `${entry.id} has a not-for sentence`);
    assert.ok(description.includes(entry.not_for), `${entry.target.name}'s description carries: ${entry.not_for}`);
    assert.ok(description.length <= 1024, `${entry.target.name}'s description fits the 1,024-character limit`);
  }
});

test("every skill that moved in carries its Codex interface and evals, each eval named once", () => {
  for (const { target: { name } } of MOVED_IN) {
    const yaml = read(`skills/${name}/agents/openai.yaml`);
    assert.match(yaml, /display_name: ".+"/, `${name} has a Codex display name`);
    assert.match(yaml, /default_prompt: ".*\$[a-z-]+/, `${name} has a Codex default prompt naming a skill`);
    const evals = JSON.parse(read(`skills/${name}/evals/evals.json`));
    assert.equal(evals.skill_name, name);
    const ids = evals.evals.map((one) => one.id);
    const names = evals.evals.map((one) => one.name);
    assert.equal(new Set(ids).size, ids.length, `${name}: eval ids are unique`);
    assert.equal(new Set(names).size, names.length, `${name}: eval names are unique`);
    for (const one of evals.evals) {
      assert.ok(one.name && one.prompt && one.expected_output, `${name} eval ${one.id} has a name, a prompt and an expected output`);
    }
  }
});

test("every relative link in a moved-in skill's files reaches a file that ships", () => {
  for (const { target: { name } } of MOVED_IN) {
    for (const file of markdownFiles(path.join(root, "skills", name))) {
      for (const [, target] of readFileSync(file, "utf8").matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
        if (/^[a-z]+:/.test(target)) continue;
        const resolved = path.resolve(path.dirname(file), target);
        assert.ok(resolved.startsWith(path.join(root, "skills") + path.sep), `${path.relative(root, file)} links outside the skills folder: ${target}`);
        assert.ok(existsSync(resolved), `${path.relative(root, file)} links ${target}, which does not exist`);
      }
    }
  }
});

test("the breaker and the cabinet share Super-outer's one internal register and send nothing to Jev", () => {
  for (const name of ["break-the-service", "test-with-a-user-cabinet"]) {
    assert.ok(!existsSync(path.join(root, "skills", name, "references", "internal-register.md")), `${name} keeps no copy of its own`);
    const text = markdownFiles(path.join(root, "skills", name)).map((file) => readFileSync(file, "utf8")).join("\n");
    assert.ok(text.includes("../super-outer/references/internal-register.md") || text.includes("../../super-outer/references/internal-register.md"), `${name} links the shared register`);
    assert.doesNotMatch(text, /jev ask/, `${name} sends nothing to Jev`);
  }
  assert.ok(!existsSync(path.join(root, "skills", "test-with-a-user-cabinet", "references", "read-through.md")), "the software cabinet has no read-through mode for documents");
});

test("every review command the breaker and the cabinet tell the agent to run is one the command line accepts", async () => {
  const { REVIEW_HELP } = await import("../src/review-runs.mjs");
  const accepted = new Map(REVIEW_HELP.split("\n").map((line) => {
    const [, action, rest] = /^super-outer review (\w+)(.*)$/.exec(line);
    return [action, new Set(rest.match(/--[a-z-]+/g) ?? [])];
  }));
  const files = [
    ...markdownFiles(path.join(root, "skills", "break-the-service")),
    ...markdownFiles(path.join(root, "skills", "test-with-a-user-cabinet")),
    path.join(root, "skills", "super-outer", "references", "review-runs.md"),
  ];
  let seen = 0;
  for (const file of files) {
    for (const [, action, rest] of readFileSync(file, "utf8").matchAll(/super-outer review (\w+)([^`\n]*)/g)) {
      seen += 1;
      assert.ok(accepted.has(action), `${path.relative(root, file)} names super-outer review ${action}, which does not exist`);
      for (const flag of rest.match(/--[a-z-]+/g) ?? []) assert.ok(accepted.get(action).has(flag), `${path.relative(root, file)}: super-outer review ${action} has no ${flag}`);
    }
  }
  assert.ok(seen >= 6, "both skills plan and record their runs through super-outer review");
  const anyFlag = new Set([...accepted.values()].flatMap((flags) => [...flags]));
  for (const file of files) {
    for (const [, flag] of readFileSync(file, "utf8").matchAll(/`(--[a-z-]+)/g)) {
      assert.ok(anyFlag.has(flag), `${path.relative(root, file)} tells the agent to pass ${flag}, which super-outer review does not take`);
    }
  }
});

test("the breaker and the cabinet say where the installed launcher is when the bare command is not found", () => {
  // In Claude Code the plugin's bin folder on PATH holds only super-outer.mjs,
  // so a bare `super-outer review plan` is "command not found". Each place
  // that first tells the agent to run a review command names the launcher the
  // installer writes.
  const launcher = `~/${LAUNCHER}`;
  for (const relative of [
    "skills/break-the-service/SKILL.md",
    "skills/test-with-a-user-cabinet/SKILL.md",
    "skills/test-with-a-user-cabinet/references/fix-rounds.md",
    "skills/super-outer/references/review-runs.md",
  ]) {
    const text = read(relative);
    const first = text.search(/super-outer review \w/);
    assert.ok(first >= 0, `${relative} runs a review command`);
    const said = text.indexOf(launcher);
    assert.ok(said >= 0, `${relative} names ${launcher} for when super-outer is not found`);
    assert.ok(Math.abs(said - first) < 600, `${relative} names the launcher beside its first review command`);
  }
});

// 21 December 2026, a page-publishing project: the cabinet ran on named staging with seeded test accounts after a
// test plan written by a separate model, and a design review's added sentences gave way to visual fixes.
test("the cabinet runs on named staging with seeded accounts after a separate model's test plan, read from its file", () => {
  const skill = read("skills/test-with-a-user-cabinet/SKILL.md");
  assert.match(skill, /\*\*Named staging first, a local copy only when there is none\.\*\*/);
  assert.match(skill, /made by a seed script\.\*\* [\s\S]*`\.engineering\/super-outer\/cabinet\/seed\/`/);
  const step = skill.indexOf("## Step 1b. Get a test plan from a separate model");
  assert.ok(step > skill.indexOf("## Step 1. Learn the thing and the goal") && step < skill.indexOf("## Step 2. Choose the cabinet and start"), "the test plan comes before the cabinet is chosen");
  assert.match(skill, /`super-outer consult --stdin` with purpose `plan`/);
  assert.match(skill, /first write the test plan \(Step 1b\), then run `super-outer review run --plan <file>`/, "a consulted cabinet gets the saved plan");
  assert.match(skill, /Remove a trailing wiki receipt line/);
  assert.match(skill, /refuses any host or database that is not the named staging or a local copy/);
  assert.match(skill, /git-ignored `seed\/out\/`/);
  assert.match(skill, /`Covers` column/);
  const plan = read("skills/test-with-a-user-cabinet/references/test-plan.md");
  for (const point of ["**Never** the agent that built the change", "**PASS.**", "**FAIL.**", "never from its last message", "delete a trailing \"Wiki disposition:\" line"]) assert.ok(plan.includes(point), `test-plan.md says: ${point}`);
  assert.match(read("skills/test-with-a-user-cabinet/references/cabinet-design.md"), /- \*\*Account\*\*: [\s\S]*- \*\*Covers\*\*: /);
});

test("the kit's lessons hold the visual fix for added sentences and the wiki receipt that replaces a run's last message", () => {
  const lessons = read("skills/super-outer/references/lessons.md");
  assert.match(lessons, /## A design review that adds sentences\n\n- Learned: 21 December 2026, a page-publishing project\. Source: the owner, 21 December\n  2026: "Never use text for what can be done better with visuals\/motion\/animation\n  and such\."/);
  assert.match(lessons, /## A run's last message can be the wiki receipt\n\n- Learned: 21 December 2026/);
  assert.match(lessons, /What to do: name a result file in the prompt/);
  assert.match(read("skills/super-outer/references/design-package.md"), /answered with a visual fix first/);
});

test("no seat or persona is pinned to a small model: the model comes from the change's tier", () => {
  for (const name of ["break-the-service", "test-with-a-user-cabinet"]) {
    const text = markdownFiles(path.join(root, "skills", name)).map((file) => readFileSync(file, "utf8")).join("\n");
    assert.doesNotMatch(text, /haiku/i, `${name}'s instructions name no Haiku seat or Haiku re-check`);
  }
});

test("no shipped skill names a private Jira site, a home folder or a mounted drive", () => {
  for (const skill of SHIPPED) {
    for (const file of textFiles(path.join(root, "skills", skill))) {
      const text = readFileSync(file, "utf8");
      const where = path.relative(root, file);
      for (const host of text.match(/[a-z0-9-]+\.atlassian\.net/g) ?? []) {
        assert.equal(host, "example.atlassian.net", `${where} names a real Jira site; keep it in the owner's private note`);
      }
      assert.doesNotMatch(text, /\/Users\/[a-z]/, `${where} names a home folder`);
      assert.doesNotMatch(text, /\/Volumes\/[A-Z]/, `${where} names a mounted drive`);
    }
  }
});

test("a vendored copy of any shipped skill never counts as the product handling a failure mode", () => {
  const library = { archetypes: [{ id: "ai-agent-product", failureModes: [{ moment: "an agent retrying forever", lookFor: ["retryBudgetGuard"] }] }] };
  const folder = tempDir("so-vendored-skills-");
  try {
    for (const skill of SHIPPED) {
      const vendored = path.join(folder, ".claude", "skills", skill, "scripts");
      mkdirSync(vendored, { recursive: true });
      writeFileSync(path.join(vendored, "tool.py"), "retryBudgetGuard = 3  # idempotency key\n");
    }
    writeFileSync(path.join(folder, "app.js"), "export const ok = true;\n");
    for (const args of [["init", "-q"], ["add", "-A"]]) spawnSync("git", args, { cwd: folder });
    assert.equal(defaultSearch("idempotency key", folder), null, "the archetype search skips every shipped skill");
    assert.deepEqual(checkMoments({ isAgent: true, root: folder, library }).moments, ["an agent retrying forever"], "the moment search skips every shipped skill");
    // The control: the same words in the product's own code do count.
    writeFileSync(path.join(folder, "app.js"), "export const retryBudgetGuard = 3; // idempotency key\n");
    spawnSync("git", ["add", "-A"], { cwd: folder });
    assert.equal(defaultSearch("idempotency key", folder), "app.js");
    assert.deepEqual(checkMoments({ isAgent: true, root: folder, library }).moments, []);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
