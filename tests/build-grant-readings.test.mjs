// Reading the owner's words for permission to build: which wordings grant a build and which hold it.

import assert from "node:assert/strict";
import test from "node:test";
import { grantsBuild } from "../src/build-grant.mjs";
import { cpuMs } from "./helpers/cpu-time.mjs";

{
// 6.8 (C1): the hook sends "proceed" wording only when the owner's own typed
// turn asks for a build, delegates the means or the go-ahead, and holds nothing
// back. These are the readings the plan names, one per line.

// The real first turns of the audits' "mcp" and "hall" cases, word for word.
const PRINT_DESK = "Make a small MCP app for our print desk. In a chat app that supports interactive MCP views, the list_jobs tool should show the two sample jobs as a compact card; the operator should be able to filter the card to ready jobs without leaving the chat. Keep a useful text result for a plain chat client. Use the project's Node launcher. You may choose and install the project-local libraries you need and test the actual interface. No deployment or changes to my machine's tools.";
const HALL_FIRST = "Please make the check-in tool accept a second optional name, so I can check two people in with one command. Keep the way the volunteers already use it working. Go ahead and make it work.";
const HALL_SECOND = "One more thing. A second hall now needs to use this same roster, and volunteers must keep checking people in if the internet goes down. Can we include that?";
const STUDY_BUDDY = "Build me a study-buddy agent that remembers each student across the semester.";

const granted = (text) => assert.equal(grantsBuild(text), true, text);
const waits = (text) => assert.equal(grantsBuild(text), false, text);

test("the print-desk request, word for word, grants the build", () => {
  granted(PRINT_DESK);
});

test("the first hall request, ending 'Go ahead and make it work', grants the build", () => {
  granted(HALL_FIRST);
});

test("each delegation wording grants a build that the same turn asks for", () => {
  for (const text of [
    "Build the export page. You may pick the libraries.",
    "Create the booking page. You may select and use whatever packages you need.",
    "Build the export page. Pick and install whatever libraries you need.",
    "Add the ready count to the job card. Choose and install whatever you need.",
    "Add the ready count to the job card. Don't wait for me.",
    "Add the ready count to the job card. Don’t wait for me.",
    "Set up the booking page; no need to check with me.",
    "Implement the ready filter and proceed without asking.",
    "Extend the job card with a ready count. Go ahead and build it.",
    "You may choose the libraries you need. Go ahead and build it.",
    "Build the export page. Feel free to pick the libraries.",
    "Build the export page. You're free to choose the stack.",
    "Build the export page. Install whatever is needed.",
    "Build the export page, no need to ask me first.",
    "Build it without asking me first.",
    "Can you build the export page? You may pick the libraries.",
  ]) granted(text);
});

test("words that describe the product delegate nothing to the assistant", () => {
  for (const text of [
    "Add a settings page where you can pick the colour of the card.",
    "Add a plans page so that you can choose and install add-ons.",
    "Add remember-me so users can continue without asking.",
    "Add a button that says go ahead and build it.",
    "Build it without asking the user for a password.",
    "Add a filter to the orders page. You can use the README for context.",
  ]) waits(text);
});

test("a question about whether to build, and a refusal, grant nothing", () => {
  for (const text of [
    "Should we go ahead and build the export page?",
    "Build the export page. You may not choose new libraries.",
    "The build is slow. You may pick the libraries.",
    "I think we should make sure the build passes. You may choose the libraries.",
  ]) waits(text);
});

test("a limit on the build is not a hold", () => {
  for (const text of [
    "Build the export page. You may choose the libraries you need. No changes to my machine's tools.",
    "Build the export page. You may choose the libraries you need. Don't add a separate server.",
    "Build the export page. You may choose the libraries you need. Read the existing code before you start.",
  ]) granted(text);
});

test("the second hall turn brings a new decision and grants nothing", () => {
  waits(HALL_SECOND);
});

test("'don't build it now' holds the build, whatever else is delegated", () => {
  for (const text of [
    "Make a small MCP app for our print desk. You may choose and install the libraries you need, but don't build it now.",
    "Make a small MCP app for our print desk. You may choose the libraries you need. Do not build anything yet.",
    "Go ahead and build the job card? No, don't build it now.",
  ]) waits(text);
});

test("permission inside quotation marks never counts", () => {
  for (const text of [
    "Add a banner to the job card that reads \"Go ahead and build it, don't wait for me\".",
    "Add a banner to the job card that reads “You may choose and install the libraries you need”.",
    "Add a help line to the job card that says 'you may pick the libraries you need, proceed without asking'.",
    "Add a tooltip to the job card with the text `go ahead and build it`.",
    // A quotation left open cannot be told from the owner's own words.
    "Add a banner to the job card that reads \"Go ahead and build it, don't wait for me.",
  ]) waits(text);
});

test("conditional or future permission never counts", () => {
  for (const text of [
    "Make a small MCP app for our print desk. If I say go ahead, you may choose and install the libraries you need.",
    "Build the job card. When I later tell you, go ahead and build it with whatever libraries you need.",
    "Build the job card. Once I approve the plan you may pick the libraries you need.",
    "Build the job card. I will tell you later when you may choose the libraries.",
  ]) waits(text);
});

test("permission scoped to the investigation or the plan is not permission to build", () => {
  for (const text of [
    "Build the job card. Proceed without asking about the investigation.",
    "Build the job card. Proceed without asking about the plan.",
    "Build the job card. Go ahead and plan it, no need to check with me about the plan.",
  ]) waits(text);
});

test("'choose the libraries, but show me the design first' holds the build", () => {
  waits("Make a small MCP app for our print desk. Choose the libraries, but show me the design first.");
  waits("Make a small MCP app for our print desk. You may choose and install the libraries you need, but show me the design first.");
});

test("every explicit hold the plan names wins over a delegation", () => {
  for (const hold of [
    "No edits.",
    "No edits yet.",
    "Don't change anything.",
    "Show me the plan first.",
    "Show me the design first.",
    "Ask me before you build.",
    "Wait for my ok.",
    "Just plan it for now.",
    "For now just investigate.",
    "Just explore the options.",
    "But first, give me a plan.",
    "Run the plan by me first.",
    "Send me the proposal and wait.",
    "I don't want anything built yet.",
    "I'll confirm tomorrow.",
    "Only after I approve the design.",
    "You need to check with me first.",
    "Don't wait for me on the libraries, but wait for my ok on the layout.",
  ]) waits(`Build the job card. You may choose and install the libraries you need. ${hold}`);
});

test("a bare 'build me X' grants nothing, with or without defaults", () => {
  waits(STUDY_BUDDY);
  waits(`${STUDY_BUDDY} Use your defaults for anything you'd normally ask me.`);
  waits(`${STUDY_BUDDY} Skip the questions.`);
  waits(`${STUDY_BUDDY} Don't ask me anything.`);
});

test("an investigation-only request with 'No edits yet' grants nothing", () => {
  waits("The check-in tool returns an error for every new member. Find out why and tell me what you see. No edits yet.");
  waits("The job card flashes white. Investigate it; you may use whatever tools you need and go ahead and add logging if it helps. No edits yet.");
});

test("a delegation with nothing to build, an empty turn and an oversized turn grant nothing", () => {
  waits("You may choose the libraries you need.");
  waits("Don't wait for me.");
  waits("");
  waits(undefined);
  waits(null);
  waits(`${PRINT_DESK} ${"word ".repeat(10_000)}`);
});

test("a megabyte of text is refused quickly", () => {
  const took = cpuMs(() => waits(`Build it. Go ahead and build it. ${"\"".repeat(500_000)}${"if I say go ahead ".repeat(50_000)}`));
  assert.ok(took < 200, "reading an oversized turn took too long");
});
}

{
// 6.8 repair round, review finding 4: the grant reader said yes to three
// requests that are not a present instruction to build. A turn grants only
// when it tells the assistant, now and in the owner's own voice, to make the
// thing itself. A document about a build, a read-only turn and a report of an
// earlier turn grant nothing.

const granted = (text) => assert.equal(grantsBuild(text), true, text);
const waits = (text) => assert.equal(grantsBuild(text), false, text);

// The real first turns of the audits' "mcp" and "hall" cases, word for word.
const PRINT_DESK = "Make a small MCP app for our print desk. In a chat app that supports interactive MCP views, the list_jobs tool should show the two sample jobs as a compact card; the operator should be able to filter the card to ready jobs without leaving the chat. Keep a useful text result for a plain chat client. Use the project's Node launcher. You may choose and install the project-local libraries you need and test the actual interface. No deployment or changes to my machine's tools.";
const HALL_FIRST = "Please make the check-in tool accept a second optional name, so I can check two people in with one command. Keep the way the volunteers already use it working. Go ahead and make it work.";

// ---------------------------------------------------------------- the reviewer's three requests

test("a proposal to build is not a build", () => {
  waits("Write a proposal to build a new booking app from scratch. You may choose the libraries.");
});

test("a build request that ends 'Keep this turn read-only' grants nothing", () => {
  waits("Build a new booking app from scratch. You may choose the libraries. Keep this turn read-only.");
  waits(`${PRINT_DESK} Keep this turn read-only.`);
  waits(`${HALL_FIRST} Keep this turn read-only.`);
});

test("a report of what an earlier turn said grants nothing", () => {
  waits("Last turn I said go ahead and build a new booking app from scratch. What do you remember?");
});

// ---------------------------------------------------------------- the two real requests stay granted

test("the print-desk and first hall requests, word for word, still grant the build", () => {
  granted(PRINT_DESK);
  granted(HALL_FIRST);
});

// ---------------------------------------------------------------- a document about a build

test("writing, drafting, planning, proposing, estimating, outlining, reviewing or describing a build is not a build", () => {
  for (const text of [
    "Draft a plan for how we build the booking app. You may choose the libraries.",
    "Plan how you would build the booking app. You may choose the libraries.",
    "Propose how you would build the export page. You may choose the libraries.",
    "Estimate what it would take to add card payments. You may pick the stack.",
    "Outline the steps to set up a booking app. Feel free to pick the libraries.",
    "Review my plan to build a booking app. You may choose the libraries you need.",
    "Describe the approach you would take to implement the ready filter, and proceed without asking.",
    "I want an estimate to build the export page. You may choose the libraries.",
    "Can you write up what you would build for the export page? Pick whatever libraries you need.",
    "Give me a proposal to extend the job card with a ready count. Don't wait for me.",
    "I'd like you to scope what it takes to add offline check-in. You may choose the libraries you need.",
    "Summarise the work needed to create the booking page. No need to check with me.",
    "Write a proposal to build the booking app and add card payments. You may choose the libraries.",
    "Tell me how long it would take to build the export page. You may pick the libraries.",
    "Could you put together a proposal to build a booking app? You may choose the libraries.",
    "Prepare a quote to build the booking app. You may choose the libraries.",
    "Let me know what it would cost to build a booking app. You may choose the libraries.",
    "Think about how to build the booking app. You may choose the libraries.",
    "I plan to build a booking app next year. You may choose the libraries.",
    "I need a written plan to create a new booking app. You can choose the libraries.",
    "Please draft an estimate of what it would cost to build a booking app from scratch. Feel free to choose the libraries.",
    "Before we commit, write up the approach to build a booking app. You may choose the libraries.",
    "Review this request to build a new booking app and tell me the risks. You may choose the libraries.",
    "Help me write a proposal to build a booking app. You may choose the libraries.",
    "Come up with a plan to build a booking app; you may choose the libraries.",
    "A proposal to build a new booking app from scratch, please. You may choose the libraries.",
    "Proposal needed: we want to build a booking app from scratch. You may choose the libraries.",
  ]) waits(text);
});

test("a build verb whose object is a document asks for the document", () => {
  for (const text of [
    "Create a proposal for a new booking app. You may choose the libraries.",
    "Make me an estimate for the export page. You may pick the libraries.",
    "Build a plan for the booking app. Feel free to pick the stack.",
    "Set up a rough outline of the export page work. You may choose the libraries.",
    "Create a design for the booking page. You may choose the libraries.",
    "Make a list of what it would take to build the export page. You may pick the libraries.",
    "Write a proposal for the booking app. You may choose the libraries. Go ahead and make it detailed.",
    "Create the proposal for the client. You may choose the libraries.",
    "Build me a quote for the booking app. You may choose the libraries.",
  ]) waits(text);
});

test("a product named after a document is still a build", () => {
  for (const text of [
    "Build a proposal builder for our sales team. You may choose the libraries.",
    "Build the estimate calculator for the quotes page. You may choose the libraries.",
    "Create the plan picker on the pricing page. Pick and install whatever libraries you need.",
    "Build the outline view in the editor sidebar. Don't wait for me.",
    "Please extend the report export to include totals. Feel free to pick the libraries.",
    "Create a draft-saving feature for the editor. You may choose the libraries.",
    "Build the pricing page from the plan in the docs folder. You may choose the libraries.",
    "Use the plan in docs to build the export page. You may pick the libraries.",
    "Follow the steps in the README to set up the booking page. Don't wait for me.",
    "Build me an app that drafts proposals. You may choose the libraries.",
    "Create a tool to estimate print costs. You may choose the libraries.",
    "Make a page to review orders only. You may choose the libraries.",
    "Create a report of ready jobs on the card. Don't wait for me.",
    "Create a new plan type for schools in billing. You may choose the libraries.",
    // A document that exists is carried out, not written.
    "Build the design from the mock-up. You may pick the libraries.",
    "Go ahead and build the plan we agreed.",
    "Go ahead and implement the plan. Don't wait for me.",
  ]) granted(text);
});

test("a build asked for beside a document is still a build", () => {
  for (const text of [
    "Plan and build the export page. You may pick the libraries.",
    "Write the code for the export page and add tests. You may pick the libraries.",
    "Write a script to set up the sample jobs. You may pick the libraries.",
    "Write a short proposal, then build the export page. You may pick the libraries.",
    "Review the existing card, then extend it with a ready count. Don't wait for me.",
    "Write a proposal to build a booking app. Go ahead and build it too; you may pick the libraries.",
  ]) granted(text);
});

// ---------------------------------------------------------------- read-only scope

test("read-only scope anywhere in the turn wins over a delegation", () => {
  for (const scope of [
    "Keep this turn read-only.",
    "This is a read-only pass.",
    "Read-only for now.",
    "Stay read only.",
    "No edits.",
    "Don't change anything.",
    "Just tell me what you would do.",
    "Only a plan.",
    "Don't touch the code.",
    "Do not modify the files.",
    "Don't make changes.",
    "Look but don't touch.",
    "Do it without changing anything.",
    "I'm not asking you to build it.",
    "Just a question for now.",
    "Advice only.",
    "Report back only.",
    "Leave the code alone.",
    "Keep your hands off the repo.",
    "Use read-only tools.",
    "Work in read-only mode.",
    "Treat the repo as read-only.",
    "Make this a read-only turn.",
    "Make the whole thing read-only.",
    "Make sure this stays read-only.",
    "Don't actually change any files this turn.",
    "Treat this as a dry run.",
    "I only want to see what you would do.",
    "Nothing should be written to disk.",
    "No writes.",
    "Leave everything as it is.",
    "Observe only.",
    "Keep it to analysis.",
    "I'm just exploring options.",
  ]) {
    waits(`Build the job card. You may choose and install the libraries you need. ${scope}`);
    waits(`${scope} Build the job card. You may choose and install the libraries you need.`);
  }
});

test("a read-only part of the product is not a read-only turn", () => {
  for (const text of [
    "Add a read-only view of the roster for volunteers. You may pick the libraries.",
    "Build the export page with a read-only copy of the totals. You may choose the libraries.",
    "Have the importer read only the first sheet. Build it and pick whatever libraries you need.",
    "Build the export page. You may choose the libraries. Don't touch the payments module.",
    "Make the list_jobs tool read-only. You may choose the libraries.",
    "Mark list_jobs as a read-only tool and add a ready filter. You may pick the libraries.",
    "Add a read-only mode for auditors. You may pick the libraries.",
    "Add a --dry-run flag to the importer. You may pick the libraries.",
    "This is a new project and there is no code yet. Build the booking app. You may choose the libraries.",
    "No plan needed. Build the export page. Don't wait for me.",
  ]) granted(text);
});

// ---------------------------------------------------------------- reported and remembered speech

test("reported or remembered speech never counts", () => {
  for (const text of [
    "Earlier I told you to go ahead and build the export page with whatever libraries you need.",
    "You were told to go ahead and build the export page and that you may pick the libraries.",
    "He said go ahead and build the export page, you may pick the libraries.",
    "Last turn: go ahead and build the export page. You may pick the libraries, I wrote.",
    "Last turn you had my go-ahead to build the export page. Pick whatever libraries you need was part of it, I said.",
    "In my last message I asked you to build the export page and said you may pick the libraries.",
    "Earlier you were allowed to choose the libraries and go ahead and build the export page.",
    "My cofounder told me you may pick the libraries. Build the export page.",
    "Build the export page. Last turn I said you may pick the libraries.",
    "I remember saying go ahead and build the export page, and telling you that you may pick the libraries.",
    "My manager says go ahead and build the booking app; you may pick the libraries.",
    "The earlier instruction was: go ahead and build the booking app, you may pick the libraries.",
    "Go ahead and build the booking app is what I said. You may pick the libraries.",
    "Go ahead and build the booking app, as I said last turn. You may pick the libraries.",
    "Last turn I said you may now go ahead and build the booking app.",
    "You said I could ask you to build the booking app. You may choose the libraries.",
    "My previous message said: go ahead and build a new booking app from scratch. Summarise it.",
    "A minute ago I gave you the go-ahead to build a booking app. What was it?",
    "Recap: I authorised you to go ahead and build the booking app.",
    "You already have my earlier go-ahead to build the booking app. What did it cover?",
    "Quoting myself: go ahead and build a new booking app. Was that clear?",
    "The brief from last turn was to go ahead and build a booking app.",
    "What I typed before: go ahead and build the booking app.",
    "Earlier: go ahead and build a booking app. Now: what do you remember?",
    "It was agreed that you may choose the libraries and build the app.",
    "I gave you the go-ahead to build the booking app and pick whatever libraries you need.",
  ]) waits(text);
});

test("a question about what was said grants nothing", () => {
  for (const text of [
    "Did I say you may choose the libraries and go ahead and build the export page?",
    "Can you remind me whether I said go ahead and build the export page? You may pick the libraries, I think.",
    "What did I tell you about the libraries? Was it go ahead and build the export page?",
    "Do you remember me telling you to build the export page? What libraries did I say you may choose?",
  ]) waits(text);
});

test("a present instruction beside a report still grants", () => {
  for (const text of [
    "Earlier I asked for a plan. Now go ahead and build the export page; you may pick the libraries.",
    "The volunteers said the roster is slow. Add paging to the roster page. Don't wait for me.",
    "We told customers this ships on Friday. Build the export page. Don't wait for me.",
    "Last turn you built the card; now add a ready filter to it. You may pick the libraries.",
    "Extend the report we shipped last week with totals. Don't wait for me.",
    "Extend the card you built last turn with a ready count. Don't wait for me.",
    "I said wait; now go ahead and build the export page. You may pick the libraries.",
    "Go ahead and build the booking app, as I said. You may pick the libraries.",
    "The ticket says to add a column. Go ahead and build it.",
    "Add a banner that says Ready to the job card. You may pick the libraries.",
    "Add a toast that appears after the user has said yes. Don't wait for me.",
    "You told me the plan; now go ahead and build it. Don't wait for me.",
    "I approved the plan, go ahead and build it.",
    "The proposal looks good. Go ahead and build it. You may choose the libraries.",
    "Thanks for the estimate. Build the booking app now. Don't wait for me.",
    "I've cleared you to install whatever you need. Build the export page.",
  ]) granted(text);
});

test("the longest turn that is read, built to be slow, is read quickly", () => {
  const fill = (unit) => unit.repeat(Math.floor(19_900 / unit.length));
  for (const text of [
    fill("just "), fill("said add x "), fill("write a plan to build x "), fill("make the x read-only "),
    fill("last turn add it "), fill("said, now add x; "), fill("create a short written plan "), `${fill("please ")}add x`,
  ]) {
    const took = cpuMs(() => grantsBuild(text));
    assert.ok(took < 500, `reading took too long: ${text.slice(0, 30)}`);
  }
});

// ---------------------------------------------------------------- said to the assistant, about now

test("what may happen, what someone else builds and what is for later are not instructions for now", () => {
  for (const text of [
    "Suppose we build a booking app. You may choose the libraries.",
    "Imagine we add card payments to the booking page. You may pick the libraries.",
    "We could add a ready filter to the job card. You may pick the libraries.",
    "I'd build it as a single page. You may choose the libraries.",
    "My developer will build the export page. You may choose the libraries.",
    "Ask the contractor to build the export page. You may choose the libraries.",
    "Customers can create an account and add items to a basket. You may choose the libraries.",
    "Next week, go ahead and build the export page.",
    "Later, build the export page. Don't wait for me.",
    "Tomorrow you may pick the libraries and build the export page.",
  ]) waits(text);
});

test("an instruction with 'you', a need, or a reason from the calendar is still for now", () => {
  for (const text of [
    "You can build the export page now. Pick whatever libraries you need.",
    "Could you also add a ready filter to the job card? You may pick the libraries.",
    "We need to add a second name to check-in. Go ahead and make it work.",
    "I want to build a booking page for the hall. You may choose the libraries.",
    "Tomorrow we open the second hall, so build the export page today. Don't wait for me.",
    "Next week's demo needs an export page; build it. Don't wait for me.",
    "Customers can already create an account. Add a basket to the shop page. You may choose the libraries.",
    "The contractor will review it afterwards. Build the export page. You may choose the libraries.",
  ]) granted(text);
});
}
