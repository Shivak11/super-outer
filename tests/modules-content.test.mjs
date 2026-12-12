import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { SPECIALIST_MODULES } from "../src/constants.mjs";
import { routeTask } from "../src/router.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const modulesRoot = path.join(root, "skills", "super-outer", "modules");
const requiredSections = [
  "Triggers",
  "Non-triggers",
  "Progressive playbooks",
  "Router-facing method",
  "Decision kinds",
  "Source hierarchy",
  "Required result",
  "Plain-English question guidance",
  "Comparable evaluation cases",
];
const resultFields = [
  "schema_version",
  "module",
  "applicable",
  "trigger_evidence",
  "risk",
  "user_consequence",
  "decisions",
  "benchmark_evidence",
  "existing_evidence",
  "unknowns",
  "proposed_questions",
  "verification",
  "recovery",
];
const caseNames = ["positive", "negative", "boundary", "failure", "recovery"];

const words = (text) => text.match(/[A-Za-z0-9][A-Za-z0-9/-]*/g)?.length ?? 0;
const read = (relative) => readFile(path.join(root, relative), "utf8");

test("canonical router, skill table, modules, playbook directories, and evals cannot drift", async () => {
  const canonicalIds = SPECIALIST_MODULES.map(({ id }) => id).sort();
  assert.equal(canonicalIds.length, 12);

  const skill = await read("skills/super-outer/SKILL.md");
  const evals = JSON.parse(await read("evals/specialists.json"));
  const evalIds = evals.module_evaluations.map(({ module }) => module).sort();
  assert.deepEqual(evalIds, canonicalIds);

  const topLevel = await readdir(modulesRoot, { withFileTypes: true });
  const entryIds = topLevel
    .filter((item) => item.isFile() && item.name.endsWith(".md"))
    .map((item) => item.name.slice(0, -3))
    .sort();
  assert.deepEqual(entryIds, canonicalIds);

  const playbookDirectoryIds = [];
  for (const item of topLevel.filter((candidate) => candidate.isDirectory())) {
    const subplaybooks = path.join(modulesRoot, item.name, "subplaybooks");
    let files = [];
    try {
      files = await readdir(subplaybooks);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (files.some((file) => file.endsWith(".md"))) playbookDirectoryIds.push(item.name);
  }
  assert.deepEqual(playbookDirectoryIds.sort(), canonicalIds);

  for (const id of canonicalIds) {
    assert.match(skill, new RegExp("modules/" + id + "\\.md"));
    const entry = await read(`skills/super-outer/modules/${id}.md`);
    assert.match(entry, new RegExp("Module ID: `" + id + "`"));
  }
});

test("all peer modules expose the same router contract and progressive content shape", async () => {
  const entryWordCounts = [];
  const playbookWordCounts = [];

  for (const { id } of SPECIALIST_MODULES) {
    const relative = `skills/super-outer/modules/${id}.md`;
    const entry = await read(relative);
    entryWordCounts.push(words(entry));

    for (const section of requiredSections) {
      assert.match(entry, new RegExp(`^## ${section}$`, "m"), `${id} lacks ${section}`);
    }
    for (const field of resultFields) {
      assert.match(entry, new RegExp(`\\b${field}\\b`), `${id} lacks ${field}`);
    }
    for (const caseName of caseNames) {
      const heading = caseName[0].toUpperCase() + caseName.slice(1);
      assert.match(entry, new RegExp(`^### ${heading}$`, "m"), `${id} lacks ${heading}`);
    }

    assert.match(entry, /router-only `proposed_questions`/);
    assert.match(entry, /Never ask the user|Never ask which|Never ask the user to/);
    assert.match(entry, /source-authority\.md/);
    assert.match(entry, /specialist-result-contract\.md/);

    const links = [...entry.matchAll(/\]\(([^)]+\/subplaybooks\/[^)]+\.md)\)/g)].map(
      ([, target]) => target,
    );
    assert.equal(links.length, 3, `${id} must route to exactly three sub-playbooks`);
    assert.equal(new Set(links).size, 3);
    for (const target of links) {
      assert.ok(target.startsWith(`${id}/subplaybooks/`), `${id} has non-canonical ${target}`);
      const playbook = await read(`skills/super-outer/modules/${target}`);
      playbookWordCounts.push(words(playbook));
      for (const section of ["Load boundary", "Review", "Failure probes and proof", "Recovery"]) {
        assert.match(playbook, new RegExp(`^## ${section}$`, "m"), `${target} lacks ${section}`);
      }
      for (const caseName of ["Positive", "Negative", "Boundary"]) {
        assert.match(playbook, new RegExp(`\\b${caseName}:`), `${target} lacks ${caseName}`);
      }
      assert.ok(words(playbook) >= 100, `${target} is too thin for specialist use`);
    }
  }

  assert.ok(Math.min(...entryWordCounts) >= 350, "a peer entry is materially thinner than required");
  assert.ok(
    Math.max(...entryWordCounts) / Math.min(...entryWordCounts) <= 1.35,
    `peer entry depth is imbalanced: ${entryWordCounts.join(", ")}`,
  );
  assert.ok(
    Math.max(...playbookWordCounts) / Math.min(...playbookWordCounts) <= 1.7,
    "progressive playbook depth is materially imbalanced",
  );
});

test("specialist evaluations provide comparable positive negative boundary failure and recovery cases", async () => {
  const evals = JSON.parse(await read("evals/specialists.json"));
  assert.equal(evals.schema_version, "1.0.0");
  assert.equal(evals.module_evaluations.length, 12);
  assert.equal(evals.execution_contract.runner, "src/router.mjs#routeTask");
  assert.deepEqual(evals.execution_contract.required_selected_cases, ["positive", "failure", "recovery"]);
  assert.deepEqual(evals.execution_contract.required_rejected_cases, ["negative"]);
  assert.deepEqual(
    Object.keys(evals.execution_contract.boundary_selection).sort(),
    SPECIALIST_MODULES.map(({ id }) => id).sort(),
  );

  for (const evaluation of evals.module_evaluations) {
    assert.equal(evaluation.entry, `skills/super-outer/modules/${evaluation.module}.md`);
    assert.equal(evaluation.playbooks.length, 3);
    assert.deepEqual(Object.keys(evaluation.cases).sort(), [...caseNames].sort());
    for (const caseName of caseNames) {
      const scenario = evaluation.cases[caseName];
      assert.ok(scenario.prompt.length >= 20);
      assert.ok(scenario.expect.length >= 2);
    }

    for (const caseName of evals.execution_contract.required_selected_cases) {
      const decision = routeTask({ description: evaluation.cases[caseName].prompt });
      assert.ok(
        decision.selected_modules.includes(evaluation.module),
        `${evaluation.module} ${caseName} did not select its specialist: ${JSON.stringify(decision)}`,
      );
    }

    for (const caseName of evals.execution_contract.required_rejected_cases) {
      const decision = routeTask({ description: evaluation.cases[caseName].prompt });
      assert.ok(
        !decision.selected_modules.includes(evaluation.module),
        `${evaluation.module} ${caseName} activated an irrelevant specialist: ${JSON.stringify(decision)}`,
      );
    }

    const boundaryDecision = routeTask({ description: evaluation.cases.boundary.prompt });
    assert.equal(
      boundaryDecision.selected_modules.includes(evaluation.module),
      evals.execution_contract.boundary_selection[evaluation.module],
      `${evaluation.module} boundary routing contradicted its executable expectation`,
    );
  }
});
