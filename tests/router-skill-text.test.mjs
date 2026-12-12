// The router skill's own text carries the 6.5 rules, so they hold on a host with no hook.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AFTER_RELEASE_PATH, dueLooks } from "../src/session-start.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

// 6.5: learning from mistakes, a finish line for all work, the experiment
// track, standing answers and the look after release
// (docs/plans/super-outer-v6.5-frontier-engineering.md).

const temp = (prefix) => tempDir(prefix);
const write = (root, file, text) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};

// ---------------------------------------------------------------- the skill's text

const text = (file) => fs.readFileSync(path.resolve(file), "utf8");
const SKILL = "skills/super-outer/SKILL.md";
const REFERENCES = "skills/super-outer/references";

test("the main skill file stays inside the size a long session keeps", () => {
  const skill = text(SKILL);
  assert.ok(skill.match(/\n/g).length <= 405, "at most 405 lines");
  // 3,161 words at 6.4.0. Claude Code re-attaches the first 5,000 tokens of a
  // skill after it shortens a session, so 6.5 added its rules without growth.
  // 7.0 cut it to about 2,780 by moving detail into references that load on
  // demand; the cap leaves room for a few pointer lines, not for regrowth.
  assert.ok(skill.split(/\s+/).filter(Boolean).length <= 2900, "no more than 2,900 words (7.0 cut)");
});

test("every 6.5 rule is in the skill's own text, so it holds on a host with no hook", () => {
  const skill = text(SKILL);
  for (const reference of ["learning-loop.md", "prototype-track.md", "standing-answers.md"]) {
    assert.ok(fs.existsSync(path.resolve(REFERENCES, reference)), reference);
    assert.ok(skill.includes(`(references/${reference})`), `SKILL.md links ${reference}`);
  }
  assert.match(skill, /A question about what is possible gets an answer; build only when asked/);
  assert.match(skill, /do not fetch the\s+same information through another tool/);
  assert.match(skill, /`Done when`/);
  assert.match(text(`${REFERENCES}/engineering-approach.md`), /Done when: <results another person can check>/);
  assert.match(text(`${REFERENCES}/engineering-approach.md`), /## Decisions taken/);
  assert.match(text(`${REFERENCES}/completion-contract.md`), /## Decisions taken for the owner/);
  assert.match(text(`${REFERENCES}/completion-contract.md`), /## After release/);
  assert.match(text(`${REFERENCES}/completion-contract.md`), /super-outer lessons check/);
  assert.match(text(`${REFERENCES}/proof-and-recorded-inputs.md`), /## Tests that outlive the code/);
  assert.match(text(`${REFERENCES}/parallel-agents.md`), /append-only edit log/);
  assert.match(text(`${REFERENCES}/requirement-changes.md`), /## When scope is cut/);
});

const slug = (heading) => heading.trim().toLowerCase().replace(/[^a-z0-9 -]/g, "").replace(/ /g, "-");
test("every relative link in the skill file and the changed references reaches a file and a heading that exist", () => {
  const files = [SKILL, ...["learning-loop.md", "prototype-track.md", "standing-answers.md", "lessons.md", "completion-contract.md", "engineering-approach.md", "working-method.md", "proof-and-recorded-inputs.md"].map((name) => `${REFERENCES}/${name}`)];
  let anchors = 0;
  for (const file of files) {
    for (const [, target, anchor] of text(file).matchAll(/\]\(([^)#\s]*)(?:#([^)\s]*))?\)/g)) {
      if (/^[a-z]+:/.test(target)) continue;
      const resolved = target ? path.resolve(path.dirname(file), target) : path.resolve(file);
      assert.ok(fs.existsSync(resolved), `${file} links ${target}`);
      if (!anchor || fs.statSync(resolved).isDirectory()) continue;
      anchors += 1;
      const headings = [...fs.readFileSync(resolved, "utf8").matchAll(/^#{1,6} (.+)$/gm)].map(([, heading]) => slug(heading));
      assert.ok(headings.includes(anchor), `${file} links #${anchor} in ${target || "itself"}`);
    }
  }
  assert.ok(anchors >= 10, "the anchor check read some anchors");
});

test("the after-release example in the reference is the shape the session-start check reads", () => {
  const contract = text(`${REFERENCES}/completion-contract.md`);
  const example = /## After release[\s\S]*?```json\n([\s\S]*?)```/.exec(contract)[1];
  const root = temp("so-after-example-");
  write(root, AFTER_RELEASE_PATH, example);
  assert.equal(dueLooks(root, new Date("2026-11-10T09:00:00Z")), 0);
  assert.equal(dueLooks(root, new Date("2026-11-12T09:00:00Z")), 1);
});
