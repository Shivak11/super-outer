import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { listPackageFiles } from "../scripts/build-package.mjs";

// 6.10.0 ships eval-design: a skill that works out with the owner what an AI
// product should evaluate, sets the evals up in Langfuse switched off, and
// calibrates each judge before it runs on live traffic.
const dir = path.resolve("skills", "eval-design");
const read = (relative) => readFileSync(path.join(dir, relative), "utf8");
const walk = (folder) => readdirSync(folder).flatMap((name) => {
  const full = path.join(folder, name);
  return statSync(full).isDirectory() ? walk(full) : [full];
});
const referenceNames = () => readdirSync(path.join(dir, "references")).filter((name) => name.endsWith(".md"));

test("eval-design: frontmatter, description and length follow the skill rules", () => {
  const skill = read("SKILL.md");
  const front = skill.match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(front, "SKILL.md opens with frontmatter");
  const keys = front[1].split("\n").filter((line) => /^\w[\w-]*:/.test(line)).map((line) => line.split(":")[0]);
  assert.deepEqual(keys.sort(), ["description", "name"]);
  assert.match(front[1], /^name: eval-design$/m);
  const description = front[1].match(/^description: (.*)$/m)[1].replace(/^"|"$/g, "");
  assert.ok(description.length < 450, `description is ${description.length} characters`);
  assert.match(description, /^Sets up evals/, "the trigger words come first");
  assert.ok(skill.split("\n").length < 160, "SKILL.md stays under 160 lines");
});

test("eval-design: references open with contents when long and link only from SKILL.md", () => {
  const skill = read("SKILL.md");
  for (const name of referenceNames()) {
    const text = read(path.join("references", name));
    assert.ok(skill.includes(`references/${name}`), `SKILL.md links ${name}`);
    if (text.split("\n").length > 100) {
      assert.match(text, /^# [^\n]+\n+## Contents\n/, `${name} opens with a contents list`);
    }
    for (const other of referenceNames()) {
      assert.ok(!text.includes(`references/${other}`) && !text.includes(`(${other})`), `${name} does not link ${other}`);
    }
  }
  for (const relative of skill.match(/(?:scripts|references|assets)\/[\w.-]+/g)) {
    assert.ok(statSync(path.join(dir, relative)).isFile(), `${relative} exists`);
  }
});

test("eval-design: a run that stops at step 5 needs nothing from the setup, calibration or dashboard files", () => {
  const skill = read("SKILL.md");
  const throughStep5 = skill.slice(0, skill.indexOf("## 6."));
  assert.ok(throughStep5.length > 0);
  for (const late of ["langfuse-setup.md", "calibration.md", "dashboard-spec.md", "publishing.md", "dashboard-template.html"]) {
    assert.ok(!throughStep5.includes(late), `steps 1 to 5 do not send the reader to ${late}`);
  }
});

test("eval-design: Codex metadata and evals follow the sibling skills' format", () => {
  const yaml = read("agents/openai.yaml");
  assert.match(yaml, /display_name: "Set up evals"/);
  assert.match(yaml, /default_prompt: "Use \$eval-design to /);
  assert.match(yaml, /allow_implicit_invocation: true/);
  const { skill_name: skillName, evals } = JSON.parse(read("evals/evals.json"));
  assert.equal(skillName, "eval-design");
  assert.ok(evals.some((item) => item.expect === "find") && evals.some((item) => item.expect === "quiet"));
  for (const item of evals) {
    for (const field of ["id", "name", "expect", "prompt", "expected_output", "files", "assertions"]) assert.ok(field in item, `eval ${item.id} has ${field}`);
    for (const file of item.files) assert.ok(statSync(path.join(dir, file)).isFile(), `${file} exists`);
  }
  const names = evals.map((item) => item.name);
  for (const fixture of ["chat-agent-with-traces", "voice-note-feature-no-traces", "existing-evals-measure-the-wrong-thing", "five-features-two-projects", "stop-at-step-5", "pasted-key"]) {
    assert.ok(names.includes(fixture), `the ${fixture} fixture is present`);
  }
});

test("eval-design: fixtures are synthetic", () => {
  for (const file of walk(path.join(dir, "evals"))) {
    const text = readFileSync(file, "utf8");
    for (const email of text.match(/[\w.+-]+@[\w-]+\.[\w.]+/g) ?? []) {
      assert.match(email, /@example\.com$/, `${path.basename(file)} uses only example.com addresses`);
    }
    for (const uuid of text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) ?? []) {
      assert.match(uuid, /^0{8}-0{4}-0{4}-0{4}-0{12}$/, `${path.basename(file)} holds only the all-zero placeholder id`);
    }
    for (const word of ["Rehearsal", "Jaipuria", "Shiva"]) {
      assert.ok(!text.includes(word), `${path.basename(file)} does not name ${word}`);
    }
  }
});

test("eval-design: no em or en dashes anywhere in the skill", () => {
  for (const file of walk(dir)) {
    assert.ok(!/[–—]/.test(readFileSync(file, "utf8")), `${path.relative(dir, file)} has no em or en dash`);
  }
});

test("eval-design: the package ships the skill, and Super-outer's own scans skip it", () => {
  const shipped = new Set(listPackageFiles().map((file) => file.relative));
  for (const relative of ["SKILL.md", "agents/openai.yaml", "scripts/connect-langfuse.mjs", "assets/dashboard-template.html", "references/calibration.md"]) {
    assert.ok(shipped.has(`skills/eval-design/${relative}`), `the package carries ${relative}`);
  }
  const exclusion = ":(exclude,glob)**/skills/eval-design/**";
  assert.ok(readFileSync("src/archetypes.mjs", "utf8").includes(exclusion), "archetype search skips the skill");
  assert.ok(readFileSync("src/work-under-way.mjs", "utf8").includes(exclusion), "work-under-way skips the skill");
  const router = readFileSync("skills/super-outer/SKILL.md", "utf8");
  assert.match(router, /`eval-design`/, "the router names the skill");
  assert.ok(router.match(/\n/g).length <= 405, "the router stays within its limit");
});

test("eval-design: live judge rules score the top of each trace once, the same set the cost count reads", () => {
  const setup = read("references/langfuse-setup.md").replace(/\s+/g, " ");
  const rules = setup.slice(setup.indexOf("**Rules**"), setup.indexOf("**Review queues**"));
  assert.ok(rules.includes('"column":"isRootObservation","operator":"=","value":true'), "a live rule filters to root observations");
  assert.ok(rules.includes('"column":"environment"'), "a live rule filters to the production environment");
  assert.match(read("scripts/count-traces.mjs"), /isRootObservation/, "the cost count reads root observations");
});
