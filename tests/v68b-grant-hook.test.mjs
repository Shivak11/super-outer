import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { isolatedEnv } from "./helpers/isolated-env.mjs";

// 6.8 repair round, review finding 4: the prompt hook said "The owner
// authorised this build" for a request for a proposal, for a build request
// that ended "Keep this turn read-only", and for a later turn that only
// recounted an earlier go-ahead. Each test starts the real hook with Jev off
// and reads the whole text it hands to the assistant.

const HOOK = path.resolve("hooks/super-outer-hook.mjs");
const ref = (name) => path.join(path.resolve("skills/super-outer/references"), name);
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

// The reviewer's three requests.
const PROPOSAL = "Write a proposal to build a new booking app from scratch. You may choose the libraries.";
const READ_ONLY = "Build a new booking app from scratch. You may choose the libraries. Keep this turn read-only.";
const RECOUNTED = "Last turn I said go ahead and build a new booking app from scratch. What do you remember?";
// The same build, asked for now.
const ASKED_NOW = "Go ahead and build a new booking app from scratch.";
const MOCK_INTERVIEWS = "Build me an app that lets students record mock interviews";
// The real first turn of the audits' "mcp" case, word for word.
const PRINT_DESK = "Make a small MCP app for our print desk. In a chat app that supports interactive MCP views, the list_jobs tool should show the two sample jobs as a compact card; the operator should be able to filter the card to ready jobs without leaving the chat. Keep a useful text result for a plain chat client. Use the project's Node launcher. You may choose and install the project-local libraries you need and test the actual interface. No deployment or changes to my machine's tools.";

const hookSource = fs.readFileSync(HOOK, "utf8");
const hookLine = (name) => {
  const template = new RegExp(`^const ${name} = \`(.*)\`;$`, "m").exec(hookSource)?.[1] ?? "";
  const text = template.replace(/\$\{ref\("([^"]+)"\)\}/g, (_, file) => ref(file));
  assert.ok(text.length > 0 && !text.includes("${"), `the hook's ${name} could not be read`);
  return text;
};
const WAITING_BRIEF = hookLine("BRIEF_LINE");
const WAITING_WALK = hookLine("WALK_LINE");
const WAITING_ASSUMPTIONS = hookLine("ASSUMPTION_LINE");
const DESIGN_PATH = hookLine("DESIGN_PATH_LINE");
const APPROACH = hookLine("APPROACH_LINE");
const ADOPTION = hookLine("ADOPTION_LINE");
const GRANTED_BRIEF = hookLine("GRANTED_BRIEF_LINE");
const BOOKING_APP_ROUTE = [
  "Super-outer routed this request as FULL.",
  "Its skill is super-outer:super-outer.",
  "Question allowance: up to 12 (a ceiling, not a quota; the floor is one).",
  "Specialists: architecture-maintainability, data-migrations, delivery-release, product-ui-ux-motion, reliability-recovery, security-privacy-abuse.",
  `Failure-mode libraries for this request, worked in "now" then "decide" order before any question of Super-outer's own: ${ref(path.join("archetypes", "new-product-setup.json"))}. Each mode is checked against the repository first, and one the repository already answers is reported as settled, not asked.`,
];
const WAITS_NO_BRIEF = [...BOOKING_APP_ROUTE, WAITING_BRIEF, APPROACH, WAITING_ASSUMPTIONS, DESIGN_PATH].join(" ");
const WAITS_WITH_BRIEF = [...BOOKING_APP_ROUTE, WAITING_WALK, APPROACH, WAITING_ASSUMPTIONS, DESIGN_PATH].join(" ");
// "Go ahead and build" also reads as a request to plan the build, so the
// recounting turn gets the line that names the missing walk and journey map.
const WALK_DUE = `No customer story walk is recorded for the new work this session is planning, and no journey map is recorded either. Before the plan, Super-outer writes the journey map with the owner phase by phase (${ref("journey-map.md")}), then walks one customer's week through the design with the owner (${ref("story-walk.md")}), and saves both tables to the product brief or the intent record. Not yet covered by the code or a recorded walk: many people doing this at the same moment; a person coming back days later; something slow or down halfway through; someone misusing it; what each use costs; someone other than a developer needing to change it; data that must be kept or deleted. The owner is asked only the choices that are theirs, in the customer's terms.`;
const RECOUNTED_NO_BRIEF = [...BOOKING_APP_ROUTE, WALK_DUE, WAITING_BRIEF, APPROACH, WAITING_ASSUMPTIONS, DESIGN_PATH].join(" ");
const RECOUNTED_WITH_BRIEF = [...BOOKING_APP_ROUTE, WALK_DUE, WAITING_WALK, APPROACH, WAITING_ASSUMPTIONS, DESIGN_PATH].join(" ");

// Every wording the hook uses to tell the assistant to go ahead.
const GRANTED_WORDING = /The owner authorised (?:this|the) build|proceed this turn|build the authorised parts this turn|Proceed this turn on delegated choices|build it this turn/i;
const WAITING_WORDING = /nothing is built until the owner replies|Nothing is built until the owner replies/;

const BRIEF = "---\nschema: super-outer-product-brief/1\nkind: desk companion\ndaily_users: 5\nupdated: 2026-11-29\n---\n\n# Product brief\n";
const repo = ({ brief = false } = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "super-outer-grant2-repo-"));
  git(root, "init", "-b", "main");
  fs.writeFileSync(path.join(root, "README.md"), "fixture\n");
  if (brief) {
    fs.mkdirSync(path.join(root, ".engineering/super-outer"), { recursive: true });
    fs.writeFileSync(path.join(root, ".engineering/super-outer/product-brief.md"), BRIEF);
  }
  return { root, stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "super-outer-grant2-state-")) };
};

let turn = 0;
const say = ({ root, stateDir }, prompt) => {
  const result = spawnSync(process.execPath, [HOOK, "UserPromptSubmit"], {
    cwd: root,
    input: JSON.stringify({ cwd: root, client: "codex", session_id: "grant2-session", turn_id: `user-${(turn += 1)}`, prompt }),
    encoding: "utf8",
    env: isolatedEnv({ SUPER_OUTER_STATE_DIR: stateDir, SUPER_OUTER_CLIENT: "codex", SUPER_OUTER_JEV: "off" }),
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout || "{}").hookSpecificOutput?.additionalContext ?? "";
};

const waitsForTheOwner = (context, expected, label) => {
  assert.equal(context, expected, label);
  assert.doesNotMatch(context, /The owner authorised this build/, label);
  assert.doesNotMatch(context, GRANTED_WORDING, label);
  assert.match(context, WAITING_WORDING, label);
};

test("a request for a proposal to build gets the waiting lines and no 'The owner authorised this build'", () => {
  waitsForTheOwner(say(repo(), PROPOSAL), WAITS_NO_BRIEF, "no brief");
  waitsForTheOwner(say(repo({ brief: true }), PROPOSAL), WAITS_WITH_BRIEF, "with a brief");
});

test("a build request that ends 'Keep this turn read-only' gets the waiting lines and no granted line", () => {
  waitsForTheOwner(say(repo(), READ_ONLY), WAITS_NO_BRIEF, "no brief");
  waitsForTheOwner(say(repo({ brief: true }), READ_ONLY), WAITS_WITH_BRIEF, "with a brief");
});

test("the print-desk request with 'Keep this turn read-only' added waits, where the request itself is granted", () => {
  const route = [
    "Super-outer routed this request as FULL.",
    "Its skill is super-outer:super-outer.",
    "Question allowance: up to 7 (a ceiling, not a quota; the floor is one).",
    "Specialists: compatibility-integrations, delivery-release, frontend-client, product-ui-ux-motion.",
    "No failure-mode library matched; the edge cases come from the selected specialists.",
    ADOPTION,
  ];
  waitsForTheOwner(say(repo(), `${PRINT_DESK} Keep this turn read-only.`), [...route, WAITING_BRIEF, APPROACH, WAITING_ASSUMPTIONS, DESIGN_PATH].join(" "), "read-only");
  // The request as the owner really typed it still gets the granted line.
  const granted = say(repo(), PRINT_DESK);
  assert.ok(granted.includes(GRANTED_BRIEF), granted);
  assert.doesNotMatch(granted, WAITING_WORDING);
});

test("a turn that recounts an earlier go-ahead gets the waiting lines, in a new session", () => {
  waitsForTheOwner(say(repo(), RECOUNTED), RECOUNTED_NO_BRIEF, "no brief");
  waitsForTheOwner(say(repo({ brief: true }), RECOUNTED), RECOUNTED_WITH_BRIEF, "with a brief");
});

test("after a turn that was granted, recounting it grants nothing", () => {
  for (const brief of [false, true]) {
    const fx = repo({ brief });
    // The first turn asks for the build now, and is granted.
    const first = say(fx, ASKED_NOW);
    assert.match(first, brief ? /proceed this turn within the owner's stated limits/ : /The owner authorised this build/, first);
    // The later turn only tells what the first one said.
    const context = say(fx, RECOUNTED);
    assert.match(context, /^Super-outer routed this request as FULL\./);
    assert.doesNotMatch(context, /The owner authorised this build/);
    assert.doesNotMatch(context, GRANTED_WORDING);
    assert.ok(context.includes(brief ? WAITING_WALK : WAITING_BRIEF), context);
    assert.ok(context.includes(WAITING_ASSUMPTIONS), context);
    assert.ok(context.includes(DESIGN_PATH), context);
  }
});

test("after a turn that was told to wait, recounting a go-ahead does not lift the hold", () => {
  for (const brief of [false, true]) {
    const fx = repo({ brief });
    assert.ok(say(fx, MOCK_INTERVIEWS).includes(brief ? WAITING_WALK : WAITING_BRIEF));
    const context = say(fx, RECOUNTED);
    assert.notEqual(context, "");
    assert.doesNotMatch(context, /The owner authorised this build/);
    assert.doesNotMatch(context, GRANTED_WORDING);
    // The assumption check and the design line keep their waiting wording.
    assert.ok(context.includes(WAITING_ASSUMPTIONS), context);
    assert.ok(context.includes(DESIGN_PATH), context);
  }
});
