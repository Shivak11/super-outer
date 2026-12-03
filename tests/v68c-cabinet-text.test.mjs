import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Wording that came out of the user cabinet of 29 November 2026. Each line
// answers something a person hit; the report is in the cabinet's run folder.
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (file) => fs.readFileSync(path.join(root, file), "utf8").replace(/\s+/g, " ");
const hook = read("hooks/super-outer-hook.mjs");
const skill = read("skills/super-outer/SKILL.md");
const line = (name) => new RegExp(`const ${name} = \`([^\`]*)\`;`).exec(hook)?.[1] ?? "";

test("a permitted build still asks who will use it and where, when the request leaves that open", () => {
  assert.match(line("GRANTED_BRIEF_LINE"), /leaves open who will use it, or in which app or on which device, and the build depends on that, ask that one question first/);
  assert.match(read("skills/super-outer/references/completion-contract.md"), /Ask where it will be used before building for it/);
});

test("version facts come from the vendor's pages through the web tools before anything is called unverified", () => {
  assert.match(line("INVESTIGATION_LINE"), /found with web search and fetch; a blocked shell network call is no reason to stop/);
  assert.match(line("INVESTIGATION_LINE"), /"unverified" is only for a fact those tools could not reach, naming the page tried/);
  assert.match(line("APPROACH_LINE"), /vendor's pages via web search and fetch \("unverified" only if unreachable\)/);
  assert.match(skill, /A failed shell network call is not a denial: use the web tools\./);
  assert.match(read("skills/super-outer/references/tool-check.md"), /a shell network call that is blocked is no reason to stop/);
});

test("every deeper route says to record a new library and the start command that was tested", () => {
  assert.match(line("APPROACH_LINE"), /Record any new library or connection there, and make the README's start command the one you tested\./);
  assert.match(line("ADOPTION_LINE"), /make the README's start command the one you tested, replacing one that fails, with a pointer to the note/);
});

test("the reply matches the person's own words and is signed as them", () => {
  assert.match(skill, /sign as them, never as Shiva, who wrote this kit/);
  assert.match(skill, /If their message uses no developer terms, neither does the reply/);
  assert.match(skill, /go last under "For a developer"/);
  assert.match(skill, /how to see the result working in one step, or a preview they can open/);
});

test("the person is shown the result, not told how to show it", () => {
  const contract = read("skills/super-outer/references/completion-contract.md");
  assert.match(contract, /make a preview the person can open without typing a command/);
  assert.match(contract, /Do not hand them a command to run or a settings file to edit/);
});

test("new work that waits also asks first where it will be used, even after a go-ahead", () => {
  // Round 3 of the cabinet: the wait line was sent, the owner's own message said
  // "get on with it", and the app was built for a chat app her staff do not use.
  assert.match(line("BRIEF_LINE"), /First of all, if the request does not say in which app or on which device people will use this, ask that one question in plain words and wait for the answer, even when the owner said to go ahead/);
});
