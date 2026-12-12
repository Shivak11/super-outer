import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { AGENT_CAP, modelForTier, planAgents } from "../src/agent-plan.mjs";

// From 7.0 (owner decision 5) there is no fixed count of agents per depth and
// no fixed model per role: the review tier chooses the reviewers and every
// role's model, and the cap of 6 is the one fixed number.

test("QUICK gets no agents and no internal register", () => {
  const plan = planAgents({ depth: "QUICK" });
  assert.deepEqual(plan.agents, []);
  assert.equal(plan.internalRegister, false);
});

test("no depth starts a scout or a builder by itself: helpers come from the pieces the session found", () => {
  for (const depth of ["QUICK", "FOCUSED", "FULL", "CRITICAL"]) {
    const roles = planAgents({ depth }).agents.map((agent) => agent.role);
    assert.ok(!roles.includes("scout") && !roles.includes("builder"), `${depth}: ${roles}`);
  }
  assert.equal(planAgents({ depth: "FOCUSED" }).internalRegister, true);
  // Five independent pieces are five builders: no per-depth ceiling of three.
  const five = planAgents({ depth: "FULL", tier: "T1", task: { builders: 5 } }).agents;
  assert.equal(five.filter((agent) => agent.role === "builder").length, 5);
});

test("the tier chooses every role's model; builders inherit the session's", () => {
  assert.deepEqual(["T0", "T1", "T2", "T3"].map(modelForTier), ["inherit", "sonnet", "opus", "opus"]);
  const t1 = planAgents({ depth: "FOCUSED", tier: "T1", task: { scouts: 2, builders: 1 } }).agents;
  assert.ok(t1.filter((agent) => agent.role === "scout").every((agent) => agent.model === "sonnet"));
  assert.ok(t1.filter((agent) => agent.role === "builder").every((agent) => agent.model === "inherit"));
  const t2 = planAgents({ depth: "FOCUSED", tier: "T2", task: { scouts: 1 } }).agents;
  assert.ok(t2.filter((agent) => agent.role === "scout" || agent.role === "reviewer").every((agent) => agent.model === "opus"));
});

test("CRITICAL is T3 when no tier was read: an Opus independent verifier, never cut by the cap", () => {
  const plan = planAgents({ depth: "CRITICAL", task: { scouts: 9, builders: 9, reviewers: 9 } });
  assert.equal(AGENT_CAP, 6);
  assert.equal(plan.effectiveTier, "T3");
  assert.ok(plan.agents.length <= AGENT_CAP);
  assert.equal(plan.agents.at(-1).role, "independent-verifier");
  assert.equal(plan.agents.at(-1).model, "opus");
});

test("unknown depth falls back to no agents", () => {
  assert.deepEqual(planAgents({ depth: "WHAT" }).agents, []);
  assert.deepEqual(planAgents().agents, []);
});

test("no shipped agent role pins a model", () => {
  for (const name of fs.readdirSync(new URL("../agents/", import.meta.url)).filter((file) => file.endsWith(".md"))) {
    const head = /^---\n([\s\S]*?)\n---/.exec(fs.readFileSync(new URL(`../agents/${name}`, import.meta.url), "utf8"))?.[1] ?? "";
    assert.doesNotMatch(head, /^model:/m, `${name} pins a model`);
  }
});
