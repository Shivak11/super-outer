import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

// 6.8 (C1): the four references the hook's brief, walk and assumption lines
// point at state the same two-branch rule as the hook. Without a grant the
// plan is shown and nothing is built until the owner replies, and defaults
// never replace that look. With a grant the plan is shown and the authorised
// parts are built in the same turn.

const refs = path.resolve("skills", "super-outer", "references");
const read = (name) => readFileSync(path.join(refs, name), "utf8");
const hook = readFileSync(path.resolve("hooks", "super-outer-hook.mjs"), "utf8");
const FILES = ["story-walk.md", "product-brief.md", "journey-map.md", "product-intent.md"];
const ANCHOR = "story-walk.md#show-the-plan-then-wait-or-proceed";

// The text from one heading to the next.
const section = (text, heading) => {
  const start = text.indexOf(`\n## ${heading}\n`);
  assert.notEqual(start, -1, `no section "${heading}"`);
  const end = text.indexOf("\n## ", start + 4);
  return text.slice(start, end === -1 ? undefined : end);
};
const flat = (text) => text.replace(/\s+/g, " ");

test("story walk: the section names both branches and when each applies", () => {
  const text = read("story-walk.md");
  assert.ok(text.includes("- [Show the plan, then wait or proceed](#show-the-plan-then-wait-or-proceed)"), "the contents list links the section");
  const rule = flat(section(text, "Show the plan, then wait or proceed"));
  // What is shown is the same on both branches.
  assert.match(rule, /Show the owner each person's journey table, the launch list and the dependencies/);
  // Waiting branch, with the defaults rule on it.
  assert.match(rule, /build nothing until the owner replies/);
  assert.match(rule, /defaults replace answers, never the owner's look at the plan/);
  // Granted branch: what makes a grant, and what it allows.
  assert.match(rule, /asks for the build/);
  assert.match(rule, /delegates the means or the go-ahead/);
  assert.match(rule, /holds nothing back/);
  assert.match(rule, /build the authorised parts in the same turn/);
  assert.match(rule, /pause only the work that depends on it/);
  // A hold wins, and a grant does not outlive its request.
  assert.match(rule, /A hold wins/);
  assert.match(rule, /covers the request that carried it and nothing later/);
});

test("product brief: skipping the questions still waits, and an authorised build proceeds", () => {
  const interview = flat(section(read("product-brief.md"), "The interview"));
  assert.match(interview, /Skipping the questions never skips the plan/);
  assert.match(interview, /"use your defaults" means take every recommended answer; it does not mean build without showing the plan/);
  assert.match(interview, /build nothing until the owner replies/);
  assert.match(interview, /A request that authorises the build is different/);
  assert.match(interview, /build the authorised parts in the same turn/);
  assert.ok(interview.includes(`](${ANCHOR})`), "the brief links the rule");
});

test("journey map: the map is shown on both branches, and only the waiting branch waits", () => {
  const text = read("journey-map.md");
  assert.ok(text.includes("- [Show the plan, then wait or proceed](#show-the-plan-then-wait-or-proceed)"), "the contents list links the section");
  const rule = flat(section(text, "Show the plan, then wait or proceed"));
  assert.match(rule, /Nothing is built until the owner replies/);
  assert.match(rule, /defaults replace answers, never the owner's look at the plan/);
  assert.match(rule, /When the owner's request authorised the build/);
  assert.match(rule, /build the authorised parts in the same turn/);
  assert.ok(rule.includes(`](${ANCHOR})`), "the map links the rule");
  // Under a grant the interview's questions take their recommended answers.
  assert.match(rule, /takes its recommended answer and stays `assumed`/);
});

test("product intent: the assumption block waits for a reply, or proceeds on delegated choices", () => {
  const block = flat(section(read("product-intent.md"), "Confirm assumptions before building what a customer sees"));
  assert.match(block, /On a new feature or a screen change, wait for the reply before building/);
  assert.match(block, /When the owner's request authorised the build/);
  assert.match(block, /proceed in the same turn on the choices the owner delegated/);
  assert.match(block, /That question counts once/);
  assert.ok(block.includes(`](${ANCHOR})`), "the intent reference links the rule");
});

test("a grant never accepts a rendered design or approves a protected action, said once", () => {
  const sentence = /never accepts a rendered design and never approves a protected action/g;
  const counts = Object.fromEntries(FILES.map((name) => [name, (flat(read(name)).match(sentence) ?? []).length]));
  assert.deepEqual(counts, { "story-walk.md": 1, "product-brief.md": 0, "journey-map.md": 0, "product-intent.md": 0 });
});

test("the references and the hook say the same thing", () => {
  // The hook sentence the story walk quotes is the hook's own.
  const quoted = "The owner authorised this build within the limits in this request";
  assert.ok(flat(read("story-walk.md")).includes(`"${quoted}"`), "story walk quotes the hook's granted line");
  assert.ok(hook.includes(`\`${quoted}.`), "the hook's granted brief line starts with the quoted sentence");
  // Every place a reference says nothing is built until the owner replies
  // also carries the authorised branch, in the same section.
  for (const name of FILES) {
    const text = read(name);
    for (const part of text.split(/\n(?=## )/)) {
      if (!/(?:build nothing|nothing is built) until the owner replies/i.test(flat(part))) continue;
      assert.match(flat(part), /authoris/, `${name}: a section holds every build and never mentions an authorised one`);
    }
  }
  // The hook's waiting lines stay, word for word, for every other request.
  assert.ok(hook.includes("nothing is built until the owner replies, including when the owner asked for defaults."));
  assert.ok(hook.includes("shows the owner the plan. Nothing is built until the owner replies."));
  assert.ok(hook.includes("asks the owner to reply 'ok' or correct any line, before it is built."));
});
