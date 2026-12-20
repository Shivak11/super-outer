// The 7.0 cut (handover §4.1 item 12) moved detail out of the router skill
// into references that load on demand. Each moved rule must still be reachable
// from SKILL.md through a link, and the skill must say when to open it.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const SKILL = "skills/super-outer/SKILL.md";
const REFERENCES = "skills/super-outer/references";
const read = (file) => fs.readFileSync(path.resolve(file), "utf8");
const flat = (text) => text.replace(/\s+/g, " ");

// Each moved rule: the reference that now holds it, a phrase of the rule, and the link the skill keeps.
const MOVED = [
  { reference: "working-method.md", rule: /Read every root contributor file, such as `AGENTS\.md`, `CONTRIBUTING\.md` and `CLAUDE\.md`/, link: "(references/working-method.md#before-writing-in-a-shared-checkout)" },
  { reference: "working-method.md", rule: /before any force-add into an ignored path, check the files already tracked there/, link: "(references/working-method.md#before-writing-in-a-shared-checkout)" },
  { reference: "route-and-commands.md", rule: /Never pass host text to `super-outer route`/, link: "(references/route-and-commands.md#host-text)" },
  { reference: "route-and-commands.md", rule: /A short mid-task message arrives as part of its task, with no new question allowance or approach stage/, link: "(references/route-and-commands.md#host-text)" },
  { reference: "route-and-commands.md", rule: /enable repository enforcement before FULL or CRITICAL delivery/, link: "(references/route-and-commands.md)" },
  { reference: "plain-english-questions.md", rule: /reread it as a product leader/, link: "(references/plain-english-questions.md)" },
  { reference: "plain-english-questions.md", rule: /apply the rules yourself before showing a question/, link: "(references/plain-english-questions.md)" },
  { reference: "source-authority.md", rule: /Binding or normative requirements/, link: "(references/source-authority.md)" },
  { reference: "safe-activation.md", rule: /A bounded new feature is at least `FOCUSED`, and the others are `FULL`/, link: "(references/safe-activation.md)" },
  { reference: "safe-activation.md", rule: /give several repositories one activation decision/, link: "(references/safe-activation.md)" },
  { reference: "working-method.md", rule: /`measuredWhen`/, link: "(references/working-method.md#keep-a-ledger-of-deferrals-with-triggers)" },
  { reference: "working-method.md", rule: /Do not generate the proof code automatically and mark it/, link: "(references/working-method.md#the-author-of-a-test-is-not-its-witness)" },
];

test("every rule the 7.0 cut moved out of the router skill is in a reference the skill links", () => {
  const skill = read(SKILL);
  for (const { reference, rule, link } of MOVED) {
    assert.match(flat(read(`${REFERENCES}/${reference}`)), rule, `${reference} holds ${rule}`);
    assert.ok(skill.includes(link), `SKILL.md links ${link}`);
  }
});

test("the router skill keeps the rules that must hold on a host with no hook, and none of the moved detail", () => {
  const skill = flat(read(SKILL));
  // Kept: the investigation order, the approval phrase and its limits, the warn-first rules, the stop rule.
  for (const kept of [/5\. Investigate read-only/, /APPROVE SUPER-OUTER <short-token>/, /valid for at most 15 minutes, one use/, /Unknown does not mean critical/, /do not fetch the same information through another tool/]) {
    assert.match(skill, kept);
  }
  // Moved: the command-layer example and the worktree procedure live in their references only.
  assert.doesNotMatch(skill, /super-outer route --stdin <<'JSON'/);
  assert.doesNotMatch(skill, /git worktree list --porcelain/);
});

test("the skill links the approval-phrase recipe: the record, the command, and the phrase bare on its own line", () => {
  const skill = flat(read(SKILL));
  assert.match(skill, /`super-outer task approve`[^]*?\(references\/approval-phrase\.md\)/);
  const recipe = read(`${REFERENCES}/approval-phrase.md`);
  assert.match(recipe, /super-outer task approve --action deploy --destination production --environment production/);
  for (const field of ["allowed_actions", "allowed_destinations", "environment", "allowed_paths", "CRITICAL"]) assert.ok(recipe.includes(field), field);
  // The example phrase is itself a bare line in capitals, not inside backticks.
  assert.match(recipe, /\n\nAPPROVE SUPER-OUTER [A-Z0-9]{6,16}\n\n/);
  assert.match(flat(recipe), /no backticks, quotes, bold/);
});

test("the router skill places the 7.0 pointer lines", () => {
  const skill = flat(read(SKILL));
  for (const pointer of [
    /\*\*Review tier\.\*\*[^]*?\(references\/review-ladder\.md\)/,
    /\(references\/story-walk\.md#a-short-walk-for-new-behaviour\)/,
    /`super-outer stamp`[^]*?\(references\/repo-files\.md#before-calling-work-done\)/,
    /`super-outer approach check`[^]*?\(references\/engineering-approach\.md#1-see\)/,
    /`super-outer release check`/,
    /`super-outer review grade`[^]*?\(references\/review-grade\.md\)/,
    /`harness-fit`/,
    /`taste-fit`/,
    /`node <plugin root>\/harness-kit\/bin\/kit\.mjs taste record --plugin super-outer /,
    /A matched archetype adds failure modes, not questions/,
  ]) {
    assert.match(skill, pointer);
  }
});
