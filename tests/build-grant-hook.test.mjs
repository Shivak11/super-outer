// The prompt hook's lines once the owner's words grant a build or hold it.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { tierLineFor, walkReferenceFrom } from "./helpers/route-tier.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

{
// 6.8 (C1): when the owner's own typed turn authorises the build, the prompt
// hook sends "proceed" wording in place of "nothing is built until the owner
// replies". Every test starts the real hook with Jev off and compares the
// whole text the hook hands to the assistant, so a sentence elsewhere in the
// output that contradicts the granted line would fail the test too.

const HOOK = path.resolve("hooks/super-outer-hook.mjs");
const ref = (name) => path.join(path.resolve("skills/super-outer/references"), name);
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

// The real first turns of the audits' "mcp" and "hall" cases, word for word.
const PRINT_DESK = "Make a small MCP app for our print desk. In a chat app that supports interactive MCP views, the list_jobs tool should show the two sample jobs as a compact card; the operator should be able to filter the card to ready jobs without leaving the chat. Keep a useful text result for a plain chat client. Use the project's Node launcher. You may choose and install the project-local libraries you need and test the actual interface. No deployment or changes to my machine's tools.";
const HALL_FIRST = "Please make the check-in tool accept a second optional name, so I can check two people in with one command. Keep the way the volunteers already use it working. Go ahead and make it work.";
const HALL_SECOND = "One more thing. A second hall now needs to use this same roster, and volunteers must keep checking people in if the internet goes down. Can we include that?";
const STUDY_BUDDY = "Build me a study-buddy agent that remembers each student across the semester.";
const MOCK_INTERVIEWS = "Build me an app that lets students record mock interviews";
const SHORT_GRANT = "You may choose the libraries you need. Go ahead and build it.";

// ---------------------------------------------------------------- the lines this change owns

const GRANTED_BRIEF = `The owner authorised this build within the limits in this request. Build the people record, then prepare the brief, journey map and customer story walk (${ref("product-brief.md")}, ${ref("journey-map.md")}, ${ref("story-walk.md")}). If the request leaves open who will use it, or in which app or on which device, and the build depends on that, ask that one question first. Otherwise show the plan and assumptions, then build the authorised parts this turn. Ask only about an uncovered owner decision and pause only the work that depends on it. The brief interview sits outside the question allowance.`;
const GRANTED_WALK = `Read .engineering/super-outer/product-brief.md and reuse its answers. Update the affected journey rows (${ref("journey-map.md")}) and walk the changed customer story (${ref("story-walk.md")}). Show the revised plan and proceed this turn within the owner's stated limits. Pause dependent work for any new owner decision.`;
// 7.3 review: with a brief, a new product or an overhaul of what people see also names the people record.
const GRANTED_PEOPLE_WALK = `Read .engineering/super-outer/product-brief.md and reuse its answers. Build the people record, or reuse it when it is under 90 days old. Update the affected journey rows (${ref("journey-map.md")}) and walk the changed customer story (${ref("story-walk.md")}). Show the revised plan and proceed this turn within the owner's stated limits. Pause dependent work for any new owner decision.`;
const GRANTED_ASSUMPTIONS = `Show customer-visible assumptions in one block (${ref("product-intent.md")}). Proceed this turn on delegated choices. Ask about any remaining owner choice before building what depends on it. That question counts once.`;
const WAITING_BRIEF = `No product brief yet, and this request reads as new work. For new work, Super-outer first builds the people record, then runs the brief interview, writes the journey map with the owner phase by phase, walks one customer's story through the simplest design and looks up how this kind of system is built (${ref("product-brief.md")}, ${ref("journey-map.md")} and ${ref("story-walk.md")}). The owner sees that plan, and nothing is built until the owner replies, including when the owner asked for defaults. First of all, if the request does not say in which app or on which device people will use this, ask that one question and wait for the answer, even when the owner said to go ahead. The interview sits outside this task's question allowance.`;
const WAITING_WALK = `A product brief exists at .engineering/super-outer/product-brief.md. It is read before any question, and its answers are not asked again. This work changes the shape of the system, so Super-outer writes the journey map with the owner, or changes the rows this work touches when a map is recorded (${ref("journey-map.md")}), walks one customer's story through the simplest design and looks up how this kind of system is built (${ref("story-walk.md")}), asks only what the brief does not answer, and shows the owner the plan. Nothing is built until the owner replies.`;
const WAITING_PEOPLE_WALK = `A product brief exists at .engineering/super-outer/product-brief.md. It is read before any question, and its answers are not asked again. This work changes the shape of the system, so Super-outer first builds the people record, or reuses it when it is under 90 days old, then writes the journey map with the owner, or changes the rows this work touches when a map is recorded (${ref("journey-map.md")}), walks one customer's story through the simplest design and looks up how this kind of system is built (${ref("story-walk.md")}), asks only what the brief does not answer, and shows the owner the plan. Nothing is built until the owner replies.`;
const WAITING_ASSUMPTIONS = `For what a customer will see, Super-outer lists its assumptions in one block and asks the owner to reply 'ok' or correct any line, before it is built. That block counts as one question: ${ref("product-intent.md")}.`;
const BRIEF_OFFER = `No product brief yet. For a plain new feature, Super-outer drafts one from what the code shows, saves it, and offers the interview without holding up the change: ${ref("product-brief.md")}.`;

// ---------------------------------------------------------------- lines other parts of the hook own
// The approach and design-path texts are read from the hook itself, because
// other 6.8 changes reword them; the whole output is still compared, and the
// waiting-wording check below still reads every sentence of it. The rest is
// copied from the hook as it stands with this change. When a request below
// is routed differently (other specialists, or one more line such as the
// adoption line), its expected output is updated here and read again for a
// sentence that contradicts the granted line.

const hookSource = fs.readFileSync(HOOK, "utf8");
const hookLine = (name) => {
  const template = new RegExp(`^const ${name} = \`(.*)\`;$`, "m").exec(hookSource)?.[1] ?? "";
  const text = template.replace(/\$\{ref\("([^"]+)"\)\}/g, (_, file) => ref(file));
  assert.ok(text.length > 0 && !text.includes("${"), `the hook's ${name} could not be read`);
  return text;
};
const APPROACH = hookLine("APPROACH_LINE");
const DESIGN_PATH = hookLine("DESIGN_PATH_LINE");
// A granted build may not be told to wait for a rendered screen first.
const GRANTED_DESIGN_PATH = hookLine("GRANTED_DESIGN_PATH_LINE");
const NO_LIBRARY = "No failure-mode library matched; the edge cases come from the selected specialists.";
const libraries = (...ids) => `Failure-mode libraries for this request, worked in "now" then "decide" order before Super-outer's own questions: ${ids.map((id) => ref(path.join("archetypes", `${id}.json`))).join(", ")}. Each mode is checked against the repository first; one it answers is reported as settled, not asked, and the rest share the allowance.`;
// From 7.0 the route names the review tier after the skill (src/review-ladder.mjs).
const WALK_REFERENCE = walkReferenceFrom(hookSource, ref);
const tier = (prompt, held = false) => tierLineFor(prompt, { walkReference: WALK_REFERENCE, held });
const route = (mode, allowance, specialists, library = NO_LIBRARY, tierLine = "") => [
  `Super-outer routed this request as ${mode}.`,
  "Its skill is super-outer:super-outer.",
  ...(tierLine ? [tierLine] : []),
  `Question allowance: up to ${allowance} (a ceiling, not a quota; the floor is one).`,
  `Specialists: ${specialists}.`,
  library,
];
const continues = (mode, libraryIds) => `Super-outer read this message as part of the ${mode} task already in progress in this session. It is handled inside that task: it adds no new question allowance and no new engineering approach stage, and it keeps that task's route${libraryIds ? `, failure-mode libraries (${libraryIds})` : ""} and specialists.`;
const CAN_WE_INCLUDE = `The owner is asking whether this can be included. Compare it with the agreed workflow, identify the affected users and downstream consumers, and resolve any consequential owner choice before editing the affected parts. Give a recommendation and continue independent work (${ref("requirement-changes.md")}).`;
const WALK_DUE = `No customer story walk is recorded for the new work this session is planning, and no journey map is recorded either. Before the plan, Super-outer writes the journey map with the owner phase by phase (${ref("journey-map.md")}), then walks one customer's week through the design with the owner (${ref("story-walk.md")}), and saves both tables to the product brief or the intent record. Not yet covered by the code or a recorded walk: many people doing this at the same moment; a person coming back days later; something slow or down halfway through; someone misusing it; what each use costs; someone other than a developer needing to change it; data that must be kept or deleted. The owner is asked only the choices that are theirs, in the customer's terms.`;

// Since the routing change the print-desk request reads as adopting an
// integration, so it gains that specialist and the adoption line.
const ADOPTION = hookLine("ADOPTION_LINE");
const PRINT_DESK_ROUTE = [...route("FULL", 7, "compatibility-integrations, delivery-release, frontend-client, product-ui-ux-motion", NO_LIBRARY, tier(PRINT_DESK, true)), ADOPTION];
const STUDY_BUDDY_ROUTE = route("FULL", 7, "ai-llm, backend-api, data-migrations, product-ui-ux-motion, reliability-recovery", libraries("ai-agent-product"), tier(STUDY_BUDDY, true));
const FILTER = "Add a filter to the orders page";
const FILTER_ROUTE = route("FOCUSED", 4, "product-ui-ux-motion", NO_LIBRARY, tier(FILTER));
const PRINT_DESK_GRANTED = [...PRINT_DESK_ROUTE, GRANTED_BRIEF, APPROACH, GRANTED_ASSUMPTIONS, GRANTED_DESIGN_PATH].join(" ");
const PRINT_DESK_GRANTED_WITH_BRIEF = [...PRINT_DESK_ROUTE, GRANTED_PEOPLE_WALK, APPROACH, GRANTED_ASSUMPTIONS, GRANTED_DESIGN_PATH].join(" ");

// No sentence of the waiting branch, in any wording the hook has used for it.
const WAITING_WORDING = /nothing is built|until the owner replies|before it is built|reply 'ok'/i;
const GRANTED_WORDING = /The owner authorised this build|proceed this turn|build the authorised parts this turn|Proceed this turn on delegated choices/;

// ---------------------------------------------------------------- the fixture

const BRIEF = "---\nschema: super-outer-product-brief/1\nkind: desk companion\ndaily_users: 5\nupdated: 2026-11-29\n---\n\n# Product brief\n";

const repo = ({ brief = false } = {}) => {
  const root = tempDir("super-outer-grant-repo-");
  git(root, "init", "-b", "main");
  // The product already has code: these tests are about work on an existing product, not a first build in an empty project.
  fs.writeFileSync(path.join(root, "app.js"), "// existing product code\n");
  fs.writeFileSync(path.join(root, "README.md"), "fixture\n");
  if (brief) {
    fs.mkdirSync(path.join(root, ".engineering/super-outer"), { recursive: true });
    fs.writeFileSync(path.join(root, ".engineering/super-outer/product-brief.md"), BRIEF);
  }
  return { root, stateDir: tempDir("super-outer-grant-state-") };
};

let turn = 0;
const say = ({ root, stateDir }, prompt) => {
  const result = spawnSync(process.execPath, [HOOK, "UserPromptSubmit"], {
    cwd: root,
    input: JSON.stringify({ cwd: root, client: "codex", session_id: "grant-session", turn_id: `user-${(turn += 1)}`, prompt }),
    encoding: "utf8",
    env: isolatedEnv({ SUPER_OUTER_STATE_DIR: stateDir, SUPER_OUTER_CLIENT: "codex", SUPER_OUTER_JEV: "off" }),
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout || "{}").hookSpecificOutput?.additionalContext ?? "";
};

const stateFiles = (stateDir) => fs.readdirSync(stateDir, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => path.join(entry.parentPath ?? entry.path, entry.name));

// ---------------------------------------------------------------- the granted branch

test("the print-desk request with no product brief gets the granted lines and no waiting sentence", () => {
  const context = say(repo(), PRINT_DESK);
  assert.equal(context, PRINT_DESK_GRANTED);
  assert.doesNotMatch(context, WAITING_WORDING);
});

test("the print-desk request with a product brief gets the granted walk line and no waiting sentence", () => {
  const context = say(repo({ brief: true }), PRINT_DESK);
  assert.equal(context, PRINT_DESK_GRANTED_WITH_BRIEF);
  assert.doesNotMatch(context, WAITING_WORDING);
});

test("the print-desk request later in a session that already got the waiting line still gets the granted lines", () => {
  for (const brief of [false, true]) {
    const fx = repo({ brief });
    // The first request of the session waits, and its line is said once a session.
    assert.ok(say(fx, MOCK_INTERVIEWS).includes(brief ? WAITING_PEOPLE_WALK : WAITING_BRIEF));
    const context = say(fx, PRINT_DESK);
    assert.equal(context, brief ? PRINT_DESK_GRANTED_WITH_BRIEF : PRINT_DESK_GRANTED);
    assert.doesNotMatch(context, WAITING_WORDING);
  }
});

test("a follow-up that continues the task and itself grants the build gets the granted line", () => {
  for (const brief of [false, true]) {
    const fx = repo({ brief });
    assert.ok(say(fx, MOCK_INTERVIEWS).includes(brief ? WAITING_PEOPLE_WALK : WAITING_BRIEF));
    const context = say(fx, SHORT_GRANT);
    // The hook took the continuation path, which before 6.8 returned before any brief line.
    assert.equal(context, [continues("FULL", "new-product-setup"), WALK_DUE, brief ? GRANTED_PEOPLE_WALK : GRANTED_BRIEF].join(" "));
    assert.doesNotMatch(context, WAITING_WORDING);
  }
});

// 7.3 review: a replacement waits for the brief or the walk like any work that
// reshapes the system, but neither turn names the people record.
test("a replacement held in one turn and granted in the next never names the people record", () => {
  for (const brief of [false, true]) {
    const fx = repo({ brief });
    const first = say(fx, "Replace our Postgres database with Cloudflare D1");
    assert.match(first, brief ? /A product brief exists/ : /No product brief yet, and this request reads as new work/);
    if (brief) assert.ok(first.includes(WAITING_WALK), first);
    const context = say(fx, SHORT_GRANT);
    assert.match(context, brief ? /reuse its answers/ : /The owner authorised this build within/);
    if (brief) assert.ok(context.includes(GRANTED_WALK), context);
    assert.doesNotMatch(`${first} ${context}`, /people record/);
  }
});

// A new product held earlier in the session does not lend the people record
// to a later replacement that grants its own build.
test("a granted replacement after a held new product never names the people record", () => {
  for (const brief of [false, true]) {
    const fx = repo({ brief });
    assert.ok(say(fx, MOCK_INTERVIEWS).includes(brief ? WAITING_PEOPLE_WALK : WAITING_BRIEF));
    const context = say(fx, `Replace our Postgres database with Cloudflare D1. ${SHORT_GRANT}`);
    assert.match(context, brief ? /reuse its answers/ : /The owner authorised this build within/, context);
    assert.doesNotMatch(context, /people record/, context);
  }
});

test("a follow-up that continues the task without granting gets no granted line", () => {
  const fx = repo();
  assert.ok(say(fx, MOCK_INTERVIEWS).includes(WAITING_BRIEF));
  const context = say(fx, "ok, and keep the recordings private to each student");
  assert.equal(context, continues("FULL", "new-product-setup"));
});

test("a granting follow-up in a session that only got the brief offer gets no brief or walk line", () => {
  const fx = repo();
  assert.equal(say(fx, "Add a filter to the orders page"), [...FILTER_ROUTE, BRIEF_OFFER, APPROACH, WAITING_ASSUMPTIONS, DESIGN_PATH].join(" "));
  const context = say(fx, SHORT_GRANT);
  assert.equal(context, [continues("FOCUSED", ""), WALK_DUE].join(" "));
});

// ---------------------------------------------------------------- the waiting branch

test("a plain new feature still gets the ordinary brief offer, granted or not", () => {
  assert.equal(
    say(repo(), "Add a filter to the orders page"),
    [...FILTER_ROUTE, BRIEF_OFFER, APPROACH, WAITING_ASSUMPTIONS, DESIGN_PATH].join(" "),
  );
  // With a grant the offer is the same line; only the assumption check proceeds.
  const context = say(repo(), "Add a filter to the orders page. You may choose the libraries you need.");
  assert.equal(context, [...FILTER_ROUTE, BRIEF_OFFER, APPROACH, GRANTED_ASSUMPTIONS, GRANTED_DESIGN_PATH].join(" "));
  assert.doesNotMatch(context, /The owner authorised this build/);
});

test("a bare 'build me X' waits, and 'use your defaults' waits too", () => {
  for (const prompt of [STUDY_BUDDY, `${STUDY_BUDDY} Use your defaults for anything you'd normally ask me.`]) {
    const withoutBrief = say(repo(), prompt);
    assert.equal(withoutBrief, [...STUDY_BUDDY_ROUTE, WAITING_BRIEF, APPROACH, WAITING_ASSUMPTIONS].join(" "), prompt);
    assert.doesNotMatch(withoutBrief, GRANTED_WORDING, prompt);
    const withBrief = say(repo({ brief: true }), prompt);
    assert.equal(withBrief, [...STUDY_BUDDY_ROUTE, WAITING_PEOPLE_WALK, APPROACH, WAITING_ASSUMPTIONS].join(" "), prompt);
    assert.doesNotMatch(withBrief, GRANTED_WORDING, prompt);
  }
});

test("a delegation with a hold in the same turn waits", () => {
  for (const prompt of [
    PRINT_DESK.replace("and test the actual interface.", "but show me the design first."),
    PRINT_DESK.replace("and test the actual interface.", "but don't build it now."),
    PRINT_DESK.replace("You may choose and install", "If I say go ahead, you may choose and install"),
    PRINT_DESK.replace("You may choose and install the project-local libraries you need and test the actual interface.", "The card's footer reads \"You may choose and install the libraries you need\"."),
    PRINT_DESK.replace("and test the actual interface.", "and proceed without asking about the investigation."),
  ]) {
    assert.notEqual(prompt, PRINT_DESK);
    const context = say(repo(), prompt);
    assert.equal(context, [...PRINT_DESK_ROUTE, WAITING_BRIEF, APPROACH, WAITING_ASSUMPTIONS, DESIGN_PATH].join(" "), prompt);
    assert.doesNotMatch(context, GRANTED_WORDING, prompt);
  }
});

// ---------------------------------------------------------------- a grant never carries into a later turn

test("after 'Go ahead and make it work', the second hall turn still gets the scope-change hold", () => {
  const fx = repo();
  assert.equal(say(fx, HALL_FIRST), route("QUICK", 2, "none selected", NO_LIBRARY, tier(HALL_FIRST)).join(" "));
  const context = say(fx, HALL_SECOND);
  assert.equal(context, [...route("QUICK", 2, "none selected", NO_LIBRARY, tier(HALL_SECOND)), CAN_WE_INCLUDE].join(" "));
  assert.match(context, /resolve any consequential owner choice before editing the affected parts/);
  assert.doesNotMatch(context, GRANTED_WORDING);
});

test("after a turn that got the granted lines, a new decision gets the scope-change hold and no granted line", () => {
  const fx = repo();
  assert.equal(say(fx, PRINT_DESK), PRINT_DESK_GRANTED);
  const context = say(fx, HALL_SECOND);
  assert.equal(context, [continues("FULL", ""), CAN_WE_INCLUDE].join(" "));
  assert.doesNotMatch(context, GRANTED_WORDING);
});

test("after a turn that got the granted lines, the next new work without a grant gets the waiting line", () => {
  const fx = repo();
  assert.equal(say(fx, PRINT_DESK), PRINT_DESK_GRANTED);
  const context = say(fx, MOCK_INTERVIEWS);
  assert.ok(context.includes(WAITING_BRIEF), context);
  assert.ok(context.includes(WAITING_ASSUMPTIONS), context);
  assert.doesNotMatch(context, GRANTED_WORDING);
});

test("the grant is never written to the session's stored state", () => {
  const fx = repo();
  assert.equal(say(fx, PRINT_DESK), PRINT_DESK_GRANTED);
  const files = stateFiles(fx.stateDir);
  const routes = files.filter((file) => file.includes(`${path.sep}session-routes${path.sep}`));
  assert.equal(routes.length, 1, files.join("\n"));
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(routes[0], "utf8"))).sort(), ["at", "libraries", "mode", "protected", "request", "tier"]);
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(text, /grant|authoris|delegat/i, file);
    // No typed text either, as before.
    assert.equal(text.includes("print desk"), false, file);
  }
});

// ---------------------------------------------------------------- brief shown is a flag

test("the waiting brief line is still said once a session", () => {
  const fx = repo();
  assert.ok(say(fx, MOCK_INTERVIEWS).includes(WAITING_BRIEF));
  const context = say(fx, "Build a chat app with realtime messaging for 50k users");
  assert.match(context, /^Super-outer routed this request as /);
  assert.equal(context.includes("No product brief yet"), false, context);
  assert.doesNotMatch(context, GRANTED_WORDING);
});

test("a granted build is never told to wait for a rendered screen", () => {
  assert.doesNotMatch(GRANTED_DESIGN_PATH, /before any screen is built/);
  assert.match(GRANTED_DESIGN_PATH, /this turn/);
  assert.match(GRANTED_DESIGN_PATH, /owner's decision/);
  assert.match(DESIGN_PATH, /before any screen is built/);
});
}

{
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
const WAITING_PEOPLE_WALK = hookLine("PEOPLE_WALK_LINE");
const WAITING_ASSUMPTIONS = hookLine("ASSUMPTION_LINE");
const DESIGN_PATH = hookLine("DESIGN_PATH_LINE");
const APPROACH = hookLine("APPROACH_LINE");
const ADOPTION = hookLine("ADOPTION_LINE");
const GRANTED_BRIEF = hookLine("GRANTED_BRIEF_LINE");
// From 7.0 the route names the review tier after the skill (src/review-ladder.mjs).
const WALK_REFERENCE = walkReferenceFrom(hookSource, ref);
const tier = (prompt, held = false) => tierLineFor(prompt, { walkReference: WALK_REFERENCE, held });
const bookingRoute = (prompt) => [
  "Super-outer routed this request as FULL.",
  "Its skill is super-outer:super-outer.",
  tier(prompt, true),
  "Question allowance: up to 7 (a ceiling, not a quota; the floor is one).",
  "Specialists: architecture-maintainability, data-migrations, delivery-release, product-ui-ux-motion, reliability-recovery, security-privacy-abuse.",
  `Failure-mode libraries for this request, worked in "now" then "decide" order before Super-outer's own questions: ${ref(path.join("archetypes", "new-product-setup.json"))}. Each mode is checked against the repository first; one it answers is reported as settled, not asked, and the rest share the allowance.`,
];
const WAITS_NO_BRIEF = (prompt) => [...bookingRoute(prompt), WAITING_BRIEF, APPROACH, WAITING_ASSUMPTIONS, DESIGN_PATH].join(" ");
const WAITS_WITH_BRIEF = (prompt) => [...bookingRoute(prompt), WAITING_PEOPLE_WALK, APPROACH, WAITING_ASSUMPTIONS, DESIGN_PATH].join(" ");
// "Go ahead and build" also reads as a request to plan the build, so the
// recounting turn gets the line that names the missing walk and journey map.
const WALK_DUE = `No customer story walk is recorded for the new work this session is planning, and no journey map is recorded either. Before the plan, Super-outer writes the journey map with the owner phase by phase (${ref("journey-map.md")}), then walks one customer's week through the design with the owner (${ref("story-walk.md")}), and saves both tables to the product brief or the intent record. Not yet covered by the code or a recorded walk: many people doing this at the same moment; a person coming back days later; something slow or down halfway through; someone misusing it; what each use costs; someone other than a developer needing to change it; data that must be kept or deleted. The owner is asked only the choices that are theirs, in the customer's terms.`;
const RECOUNTED_NO_BRIEF = [...bookingRoute(RECOUNTED), WALK_DUE, WAITING_BRIEF, APPROACH, WAITING_ASSUMPTIONS, DESIGN_PATH].join(" ");
const RECOUNTED_WITH_BRIEF = [...bookingRoute(RECOUNTED), WALK_DUE, WAITING_PEOPLE_WALK, APPROACH, WAITING_ASSUMPTIONS, DESIGN_PATH].join(" ");

// Every wording the hook uses to tell the assistant to go ahead.
const GRANTED_WORDING = /The owner authorised (?:this|the) build|proceed this turn|build the authorised parts this turn|Proceed this turn on delegated choices|build it this turn/i;
const WAITING_WORDING = /nothing is built until the owner replies|Nothing is built until the owner replies/;

const BRIEF = "---\nschema: super-outer-product-brief/1\nkind: desk companion\ndaily_users: 5\nupdated: 2026-11-29\n---\n\n# Product brief\n";
const repo = ({ brief = false } = {}) => {
  const root = tempDir("super-outer-grant2-repo-");
  git(root, "init", "-b", "main");
  fs.writeFileSync(path.join(root, "README.md"), "fixture\n");
  if (brief) {
    fs.mkdirSync(path.join(root, ".engineering/super-outer"), { recursive: true });
    fs.writeFileSync(path.join(root, ".engineering/super-outer/product-brief.md"), BRIEF);
  }
  return { root, stateDir: tempDir("super-outer-grant2-state-") };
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
  waitsForTheOwner(say(repo(), PROPOSAL), WAITS_NO_BRIEF(PROPOSAL), "no brief");
  waitsForTheOwner(say(repo({ brief: true }), PROPOSAL), WAITS_WITH_BRIEF(PROPOSAL), "with a brief");
});

test("a build request that ends 'Keep this turn read-only' gets the waiting lines and no granted line", () => {
  waitsForTheOwner(say(repo(), READ_ONLY), WAITS_NO_BRIEF(READ_ONLY), "no brief");
  waitsForTheOwner(say(repo({ brief: true }), READ_ONLY), WAITS_WITH_BRIEF(READ_ONLY), "with a brief");
});

test("the print-desk request with 'Keep this turn read-only' added waits, where the request itself is granted", () => {
  const route = [
    "Super-outer routed this request as FULL.",
    "Its skill is super-outer:super-outer.",
    tier(`${PRINT_DESK} Keep this turn read-only.`, true),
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
    assert.ok(context.includes(brief ? WAITING_PEOPLE_WALK : WAITING_BRIEF), context);
    assert.ok(context.includes(WAITING_ASSUMPTIONS), context);
    assert.ok(context.includes(DESIGN_PATH), context);
  }
});

test("after a turn that was told to wait, recounting a go-ahead does not lift the hold", () => {
  for (const brief of [false, true]) {
    const fx = repo({ brief });
    assert.ok(say(fx, MOCK_INTERVIEWS).includes(brief ? WAITING_PEOPLE_WALK : WAITING_BRIEF));
    const context = say(fx, RECOUNTED);
    assert.notEqual(context, "");
    assert.doesNotMatch(context, /The owner authorised this build/);
    assert.doesNotMatch(context, GRANTED_WORDING);
    // The assumption check and the design line keep their waiting wording.
    assert.ok(context.includes(WAITING_ASSUMPTIONS), context);
    assert.ok(context.includes(DESIGN_PATH), context);
  }
});
}
