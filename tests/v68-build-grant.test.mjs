import assert from "node:assert/strict";
import test from "node:test";

import { grantsBuild } from "../src/build-grant.mjs";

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
  const started = performance.now();
  waits(`Build it. Go ahead and build it. ${"\"".repeat(500_000)}${"if I say go ahead ".repeat(50_000)}`);
  assert.ok(performance.now() - started < 200, "reading an oversized turn took too long");
});
