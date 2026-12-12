// harness-fit and taste-fit: every kit command the two skills tell an agent to
// run is one the kit's command line accepts, and each skill carries its Codex
// interface and its behaviour evals. No network, no hook runs.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { parseArgs } from "../harness-kit/bin/kit.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const SKILLS = ["harness-fit", "taste-fit"];
const markdownFiles = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  if (entry.isDirectory()) return markdownFiles(full);
  return entry.name.endsWith(".md") ? [full] : [];
});

/** A command line as a skill writes it, with its placeholders filled by valid values. */
const argvOf = (line) => line
  .replace(/<id>/g, "super-design")
  .replace(/<(files?|corpus|path)>/g, "cases.jsonl")
  .replace(/…/g, "")
  .trim()
  .split(/\s+/)
  .filter(Boolean);

test("every kit command the fit skills name is one the kit's command line accepts", () => {
  let seen = 0;
  for (const skill of SKILLS) {
    for (const file of markdownFiles(path.join(root, "skills", skill))) {
      for (const [, command] of readFileSync(file, "utf8").matchAll(/`kit ((?:taste|ledger|report-env|trigger-test)[^`]*)`/g)) {
        const argv = argvOf(command);
        if (argv.length === 1 && argv[0] === "taste") continue; // "kit taste" on its own names the command, not a run
        seen += 1;
        try {
          const parsed = parseArgs(argv);
          assert.equal(parsed.help, argv.includes("--help"), `${path.relative(root, file)}: kit ${command}`);
        } catch (error) {
          assert.fail(`${path.relative(root, file)} tells the agent to run "kit ${command}", which the kit refuses: ${error.message}`);
        }
      }
    }
  }
  assert.ok(seen >= 8, `the skills name the kit commands they run (${seen} found)`);
});

test("each fit skill carries its Codex interface and behaviour evals, each eval named once", () => {
  for (const skill of SKILLS) {
    const head = /^---\n([\s\S]*?)\n---/.exec(readFileSync(path.join(root, "skills", skill, "SKILL.md"), "utf8"))?.[1] ?? "";
    assert.match(head, new RegExp(`^name: ${skill}$`, "m"));
    const description = /^description:\s*(.+)$/m.exec(head)?.[1] ?? "";
    assert.ok(description.length > 0 && description.length <= 1024, `${skill}'s description fits the 1,024-character limit`);
    assert.match(description, /\bNot for\b/, `${skill} says what it is not for`);
    const yaml = readFileSync(path.join(root, "skills", skill, "agents", "openai.yaml"), "utf8");
    assert.match(yaml, new RegExp(`default_prompt: ".*\\$${skill}\\b`), `${skill}'s Codex prompt names the skill`);
    const evals = JSON.parse(readFileSync(path.join(root, "skills", skill, "evals", "evals.json"), "utf8"));
    assert.equal(evals.skill_name, skill);
    assert.equal(new Set(evals.evals.map((one) => one.id)).size, evals.evals.length);
    assert.equal(new Set(evals.evals.map((one) => one.name)).size, evals.evals.length);
    for (const one of evals.evals) assert.ok(one.prompt && one.expected_output && one.assertions?.length, `${skill} eval ${one.id} is complete`);
  }
});

test("every relative link in the fit skills reaches a file that ships", () => {
  for (const skill of SKILLS) {
    for (const file of markdownFiles(path.join(root, "skills", skill))) {
      for (const [, target] of readFileSync(file, "utf8").matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
        if (/^[a-z]+:/.test(target)) continue;
        const resolved = path.resolve(path.dirname(file), target);
        assert.ok(resolved.startsWith(path.join(root, "skills") + path.sep), `${path.relative(root, file)} links outside the skills folder: ${target}`);
        assert.ok(existsSync(resolved), `${path.relative(root, file)} links ${target}, which does not exist`);
      }
    }
  }
});
