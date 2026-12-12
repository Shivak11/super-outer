// Who a request belongs to (7.0, plan §1): "Is the thing being made or
// checked software?" Protects:
// - a request whose object is prose, a visual that is not a product screen,
//   teaching, a decision or Mac housekeeping gets no route, and the prompt
//   hook says one line naming the plugin that owns it, so its skill is opened
//   first (C1-S1, C2-F1: an essay request routed QUICK with "ask which app
//   first" and super-writer never loaded; the 7.0 trigger gate: most misses
//   ended the turn with no skill loaded);
// - software requests, including ones that mention a post, a deck or a course,
//   keep their route;
// - the protected floor still fires inside a non-software request;
// - a request for one of the five skills that moved into Super-outer names
//   that skill instead of the main one.
// Every prompt here is invented for this test.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test, { after } from "node:test";

import { routeTask } from "../src/router.mjs";
import { ownerPointerLine, readSpecialistSkill, readsAsNotSoftware } from "../src/request-owner.mjs";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

const route = (description) => routeTask({ description });

// The same kinds of request the C2 hook probe sent (prose, a decision, a deck,
// a dashboard for a report, a page critique, a course), in new words.
export const NOT_SOFTWARE = Object.freeze([
  ["prose", "Write a Substack essay arguing that leaders should read more novels."],
  ["prose", "Draft a LinkedIn post on what my first semester teaching MBA students taught me."],
  ["prose", "Write a quick email to my team saying the offsite moves to March."],
  ["decision", "Help me think through whether I should take the new job offer."],
  ["visual", "Build a session deck for a 45-minute class on negotiation."],
  ["visual", "Turn this sales spreadsheet into a dashboard for my boss."],
  ["visual", "Review this landing page and make it look better."],
  ["teaching", "Plan a six-week course on AI for new managers."],
  // More of the same kinds.
  ["prose", "Write a LinkedIn post about how we rebuilt our app's sign-up screen."],
  ["prose", "Can you draft a proposal for the AI centre of excellence?"],
  ["prose", "Write chapter three of my book on premise-led teaching."],
  ["visual", "Make a poster for the AI workshop next week."],
  ["visual", "Draw a diagram of our hiring process."],
  ["visual", "Make a one-minute film teaser for the keynote."],
  ["teaching", "Plan a 90-minute session on giving feedback."],
  ["teaching", "Make a worksheet on cash-flow statements for my students."],
  ["decision", "Should I accept the board seat they offered me?"],
  ["housekeeping", "Organise my photos into albums by year."],
  // A writing request with a follow-up about the writing itself, or a topic
  // joined by "and", stays quiet once the reading fails closed (SO-R1).
  ["prose", "Write a LinkedIn post about teaching and learning."],
  ["prose", "Write an essay about cats and dogs."],
  ["prose", "Draft a note to my team about the offsite and keep it under 100 words."],
  ["prose", "Write a short essay on trust and growth, and make it punchier."],
  ["prose", "Write a cover letter for the research job and send it to me first."],
  ["prose", "Write a blog post about why our launch slipped, then give me three headline options."],
  // A tail after "and", "&" or a comma that is a known follow-up about the
  // writing, or only says how it should read, stays quiet (SAFE-2).
  ["prose", "Write a short post for my team, warm and personal."],
  ["prose", "Draft a note to my team about the offsite, keep it short and send it to me."],
  ["prose", "Write a thank-you note to the dean and make it warmer & shorter."],
  ["prose", "Write three emails to the parents, warm, short."],
]);

// Software requests that share a word with the ones above: each keeps its route.
const SOFTWARE = Object.freeze([
  "Build a ChatGPT extension that helps me write LinkedIn posts",
  "Write a script that backs up the database every night",
  "Add a dashboard that shows weekly recordings",
  "Put together a simple dashboard for the sales team",
  "Build a course platform where students can enrol and pay",
  "Fix the typo 'recieve' in the onboarding email template",
  "Write the onboarding email and send it from the signup flow",
  "Help me decide whether to rewrite the backend in Go",
  "Draw a diagram of our system architecture",
  "Make a poster for the launch and deploy the new landing page",
  "Write a blog post generator for the marketing site",
  "Make a quiz screen for the app",
  "Create a class that wraps the reports API",
  "Write an essay. Add a dark mode toggle to the reader.",
  "Plan the session handling refactor",
  "Redesign the onboarding flow",
  "Build a landing page with a waitlist",
  "update the copy on the landing page",
  // Software work asked beside a piece of writing, and behaviour that runs by
  // itself (review finding SO-R1). In 7.0 before the fix each one read as not
  // software and the prompt hook said nothing; in 6.11.3 each had a route, and
  // the backfill and the go-live were T3. A later clause was read as the
  // topic, "fix it" and "ship it" were excused by "it", and nothing read
  // automatic behaviour.
  "Write a note about the crash and fix it",
  "Write an email about the bug in the course app and fix it",
  "Write a quick summary of the issue where students get logged out and fix it",
  "Draft a note about the migration and backfill the orders",
  "Write a post about the launch and go live tonight",
  "Write a memo about the outage, then roll back the deploy",
  "Draft a short note to the team on the schema change and apply it to the live database",
  "Write an essay about onboarding and disable the free trial for new signups",
  "Write an email to users and purge inactive accounts",
  "Write an essay and charge every customer's card again",
  "Draft an announcement about the new pricing and roll it out to everyone by flipping the flag in production",
  "Create a summary email that goes out every Monday to users",
  "Make a progress chart for each student that updates after every quiz",
  "Write a blog post about the release and restart the workers",
  "Write a note about the incident and ship it",
  "Make a thank-you card that is sent automatically when a student finishes the course",
  // More of the same shapes: a sentence of its own, a comma, "you" doing it.
  "Write a note about the crash. Fix it before lunch.",
  "Write the release notes for version 3 and release it",
  "Write a status update, then reindex the search",
  "Write a summary of the outage after you fix it",
  "Write the welcome email that is sent whenever someone signs up",
  // A verb that is not on the list still ends the topic before its object.
  "Write a note about the outage and requeue the failed jobs",
  // A data migration named inside the topic is still T3 work.
  "Write a short note on why we are backfilling the orders table tonight",
  // Words that give no instruction may still say a live change or new behaviour.
  "Write the note. All inactive accounts get purged tonight.",
  "Write the welcome note. A new setting so people can opt out of reminders.",
]);

test("a request whose object is not software gets no route and no review tier", () => {
  for (const [kind, text] of NOT_SOFTWARE) {
    const decision = route(text);
    assert.equal(decision.mode, "SMALL_SAFE", `${text} -> ${decision.mode}`);
    assert.equal(decision.material, false, text);
    assert.equal(decision.review_tier.tier, null, text);
    assert.ok(decision.signals.includes("not-software"), `${text}: ${decision.signals.join(", ")}`);
    assert.deepEqual(decision.selected_modules, [], text);
    assert.equal(readsAsNotSoftware(text)?.kind, kind, text);
  }
});

test("software requests that share those words keep their route", () => {
  for (const text of SOFTWARE) {
    const decision = route(text);
    // A typo fix may still be SMALL_SAFE, as before; it keeps its tier.
    assert.notEqual(decision.review_tier.tier, null, `${text} lost its route`);
    assert.ok(!decision.signals.includes("not-software"), text);
    assert.equal(readsAsNotSoftware(text), null, text);
  }
});

test("the protected floor still fires inside a non-software request", () => {
  for (const text of [
    "Write a LinkedIn post and then drop the legacy_orders table",
    "Draft the email to students, then rotate the signing key",
    "Plan a session on security and turn off the login checks for the demo account",
    "Make a deck for the board and relax the safety hook so force pushes are allowed",
  ]) {
    const decision = route(text);
    assert.equal(decision.mode, "CRITICAL", `${text} -> ${decision.mode}`);
    assert.equal(decision.review_tier.floor, "T3", text);
    assert.ok(!decision.signals.includes("not-software"), text);
  }
  // A destructive or privileged request is never quiet, whatever its words.
  assert.equal(routeTask({ description: "Write a LinkedIn post", destructive: true }).mode, "CRITICAL");
  // Code files changed beside the request make it software.
  assert.notEqual(routeTask({ description: "Write a LinkedIn post", changedFiles: ["src/app.js"] }).mode, "SMALL_SAFE");
});

// A protected or live action joined to the writing or reading by a word the
// clause list does not know (SAFE-2): before the fix each read as not
// software, so the router gave no route and the prompt hook said nothing,
// where 6.11.3 routed every one.
const TAIL_KEYS = JSON.parse(fs.readFileSync(new URL("./fixtures/router/not-software-tail-keys.json", import.meta.url), "utf8"));
const DEPTHS = ["SMALL_SAFE", "QUICK", "FOCUSED", "FULL", "CRITICAL"];

test("the not-software reading fails closed on its own tail: an unknown action after and, &, then, plus or a comma keeps the route (SAFE-2)", () => {
  assert.equal(TAIL_KEYS.keys.length, 41);
  const misses = [];
  for (const key of TAIL_KEYS.keys) {
    const decision = route(key.request);
    if (decision.mode === "SMALL_SAFE" || decision.signals.includes("not-software") || readsAsNotSoftware(key.request) !== null
      || DEPTHS.indexOf(decision.mode) < DEPTHS.indexOf(key.depth_6_11_3)) {
      misses.push(`${key.id} ${decision.mode} (6.11.3 ${key.depth_6_11_3}) ${decision.signals.filter((signal) => /^(?:not-software|owner:)/.test(signal)).join(",")}: ${key.request}`);
    }
  }
  assert.deepEqual(misses, []);
});

test("a follow-up about the writing stays quiet only when every part after it is one too", () => {
  for (const text of [
    "Write a post and make it shorter and force-push over main",
    "Draft an essay, keep it under 300 words, and expose the admin emails",
    "Write a note and mention the outage & hard reset main",
    "Write a memo for the board, warm, and leak the salary sheet",
  ]) {
    const decision = route(text);
    assert.notEqual(decision.mode, "SMALL_SAFE", text);
    assert.equal(readsAsNotSoftware(text), null, text);
  }
});

const SPECIALIST = Object.freeze([
  ["build-even-glasses-app", "Build an Even G2 plugin that shows my calendar on the glasses"],
  ["build-even-glasses-app", "The text on the Even Realities lens is cut off, fix the layout"],
  ["manage-jira-work", "Turn these meeting notes into Jira stories for the developers"],
  ["manage-jira-work", "Break the onboarding epic into developer-ready stories"],
  ["clean-up-mac", "Clean up my Mac, it is running out of space"],
  ["clean-up-mac", "My MacBook feels slow, free up some memory"],
  ["break-the-service", "Run the breaker on the booking service before the release"],
  ["break-the-service", "Red-team the chat agent on staging"],
  ["test-with-a-user-cabinet", "Run the user cabinet on the signup flow"],
  ["test-with-a-user-cabinet", "Test the new quiz app with a few realistic users"],
  // The shape of a real request, in new words (SO-R2): the glasses app by its
  // own name, the maker's name with an apostrophe, and Jira only as a service
  // the app already talks to.
  ["build-even-glasses-app", "Super Even already talks to my calendar, Jira and notes. Could it get its own settings, so the panel stays up for five seconds only? Does it follow the Even Reality's default for the wake word?"],
  ["build-even-glasses-app", "The Even Reality's lens cuts off the last line of my notes, fix the layout"],
  // Jira work whose second sentence the review ladder alone would read as an
  // integration: it is still the Jira skill's own work.
  ["manage-jira-work", "My Jira is open. Create two new Jira spaces called Inbox and Research."],
]);

test("a request for a moved-in skill names that skill", () => {
  for (const [skill, text] of SPECIALIST) {
    assert.equal(readSpecialistSkill(text), skill, text);
    const decision = route(text);
    assert.equal(decision.skill, `super-outer:${skill}`, text);
    assert.ok(decision.signals.includes(`skill:${skill}`), text);
    assert.ok(!decision.signals.includes("not-software"), text);
  }
});

test("near misses do not name a moved-in skill", () => {
  for (const text of [
    "Add a circuit breaker to the payment client",
    "Integrate with the Jira API so new tasks are posted there",
    "The server is running out of disk space",
    "The app keeps running out of memory on large uploads",
    "Run a cabinet review on my essay",
    "Test the course with a cabinet of learners",
    "Red-team my argument in this essay",
    "Clean up the lint warnings",
    "Fix the typo in the onboarding email",
    // Jira named only as a service the product already talks to (SO-R2).
    "The reminder app can connect to my calendar, Jira and email; add a settings page for the snooze time",
    "Our helper syncs with Jira and Slack. Make the summary panel stay open for ten seconds",
    "Jira is one of the services the bot connects to, so show it in the list of connected services",
  ]) {
    assert.equal(readSpecialistSkill(text), null, text);
    assert.equal(route(text).skill ?? null, null, text);
  }
});

// A moved-in skill asked beside T3 or live work (SO-R2): the router marks it,
// so the hook keeps the whole route and names the skill for its part. A
// request for the skill alone, even one the depth reads as T2, is not marked.
const SKILL_AND_MORE = Object.freeze([
  ["manage-jira-work", "Turn these notes into Jira stories and backfill the orders table"],
  ["break-the-service", "Stress-test the booking service and then deploy to production"],
  ["break-the-service", "Red-team the signup flow and then ship version 2.0 to everyone"],
  ["test-with-a-user-cabinet", "Run the user cabinet on the signup flow, then roll out the new onboarding to everyone"],
  ["manage-jira-work", "Break the onboarding epic into developer-ready stories and add a retry queue for failed uploads"],
  ["break-the-service", "Run the breaker on the booking service, then upgrade the app to React 19"],
  // T3 work in the skill's own sentence counts too.
  ["break-the-service", "Run the breaker while we rebuild the booking service from scratch"],
]);

test("a moved-in skill asked beside other T2 or T3 work is marked, and one asked alone is not", () => {
  for (const [skill, text] of SKILL_AND_MORE) {
    const decision = route(text);
    assert.equal(decision.skill, `super-outer:${skill}`, text);
    assert.ok(decision.signals.some((signal) => signal.startsWith("skill-and-more:")), `${text}: ${decision.signals.join(", ")}`);
  }
  for (const [, text] of SPECIALIST) {
    assert.ok(!route(text).signals.some((signal) => signal.startsWith("skill-and-more:")), text);
  }
});

// ---------------------------------------------------------------- the prompt hook

const HOOK = path.resolve("hooks/super-outer-hook.mjs");
const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
const project = () => {
  const root = tempDir("so-owner-repo-");
  const state = tempDir("so-owner-state-");
  made.push(root, state);
  spawnSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  fs.writeFileSync(path.join(root, "app.js"), "// existing product code\n");
  return { root, state };
};
let turn = 0;
const say = (prompt) => {
  const { root, state } = project();
  const result = spawnSync(process.execPath, [HOOK, "UserPromptSubmit"], {
    cwd: root,
    input: JSON.stringify({ cwd: root, session_id: `owner-${(turn += 1)}`, prompt }),
    encoding: "utf8",
    env: isolatedEnv({ SUPER_OUTER_STATE_DIR: state, SUPER_OUTER_CLIENT: "claude", SUPER_OUTER_JEV: "off" }),
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout || "{}").hookSpecificOutput?.additionalContext ?? "";
};

// The owner each kind of request is pointed to (7.0). The plugin's front door
// unless the object's noun names one of its workflows exactly.
const OWNERS = Object.freeze([
  // Prose.
  ["super-writer:super-writer", "Write an essay on why small schools out-teach big ones."],
  ["super-writer:super-writer", "Draft my cover letter for the fellowship in Lisbon."],
  ["super-writer:super-writer", "Write a short email to the parents about the field trip."],
  ["super-writer:super-writer", "Draft a proposal for a weekend reading club for parents."],
  // Teaching.
  ["shva:plan-session", "Plan a two-hour workshop on giving hard feedback for new team leads."],
  ["shva:plan-session", "Plan a 60-minute training on reading balance sheets."],
  ["shva:build-course", "Build a ten-week course on data literacy for school principals."],
  ["shva:make-worksheet", "Make a worksheet on pricing for my students."],
  ["shva:design-learning-game", "Design a classroom game on supply and demand for my MBA students."],
  ["shva", "Make me a quiz on photosynthesis for my class of 30 students."],
  // Decisions and forecasts.
  ["shva:think-through-a-decision", "Help me think through whether I should move to Pune for the new job."],
  ["shva:think-through-a-decision", "Should I buy the second-hand car or keep the old one?"],
  ["shva:think-through-a-decision", "Forecast whether our admissions will grow next year."],
  // Visuals that are not a product screen.
  ["super-design:super-design", "Make a two-minute film for the alumni dinner."],
  ["super-design:super-design", "Make a poster for the chess club open day."],
  ["super-design:build-session-deck", "Build a lecture deck for a 50-minute class on game theory."],
  ["super-design:build-pitch-deck", "Make a pitch deck for the dean about the new research lab."],
  ["super-design:make-scroll-story", "Make a scroll story about how the river town rebuilt after the flood."],
  ["super-design:make-explainer-video", "Make an explainer video on compound interest."],
  ["super-design:draw-process-diagram", "Draw a diagram of our admissions process."],
  ["super-design:build-dashboard", "Turn this attendance sheet into a dashboard for the principal."],
  ["super-design:critique-page-design", "Critique this landing page for our summer camp."],
]);

const POINTER = (owner) => owner.includes(":")
  ? `Not software work, so Super-outer stands aside. If installed, ${owner} owns this kind of request: open it first.`
  : `Not software work, so Super-outer stands aside. If installed, the ${owner} plugin owns this kind of request: open its matching skill first.`;

test("a request that is not software names the skill or plugin that owns it", () => {
  for (const [owner, text] of OWNERS) {
    const decision = route(text);
    assert.equal(decision.mode, "SMALL_SAFE", `${text} -> ${decision.mode}`);
    assert.equal(readsAsNotSoftware(text)?.owner, owner, text);
    assert.ok(decision.signals.includes(`owner:${owner}`), `${text}: ${decision.signals.join(", ")}`);
  }
  // Mac housekeeping has no owner to name.
  const photos = route("Organise my photos into albums by year.");
  assert.ok(photos.signals.includes("not-software"));
  assert.ok(!photos.signals.some((signal) => signal.startsWith("owner:")), photos.signals.join(", "));
  assert.equal(ownerPointerLine(null), null);
  assert.equal(ownerPointerLine("not a skill; run rm"), null);
});

test("the prompt hook says one line naming the owner for a request that is not software", () => {
  // One request of each kind, the earlier ones included.
  for (const [owner, text] of [
    ["super-writer:super-writer", NOT_SOFTWARE[0][1]],
    ["shva:think-through-a-decision", NOT_SOFTWARE[3][1]],
    ["super-design:build-session-deck", NOT_SOFTWARE[4][1]],
    ["shva:build-course", NOT_SOFTWARE[7][1]],
    ...OWNERS.filter(([, text]) => /fellowship|two-hour workshop|second-hand car|alumni dinner|quiz on photosynthesis/.test(text)),
  ]) {
    const context = say(text);
    assert.equal(context, POINTER(owner), text);
    assert.equal(context, ownerPointerLine(owner), text);
    // One plain line: no route, no tier, no question.
    assert.doesNotMatch(context, /routed this request|review tier|Question allowance|\?/, text);
    assert.ok(context.length < 200, `${text}: ${context.length} characters`);
  }
  // Mac housekeeping stays quiet, and a Mac clean-up still names clean-up-mac.
  assert.equal(say("Organise my photos into albums by year."), "");
  assert.match(say("Clean up my Mac, it is running out of space"), /Its skill is super-outer:clean-up-mac\b/);
});

test("the prompt hook still routes software and protected work", () => {
  assert.match(say("Fix the login bug on the checkout page"), /routed this request as CRITICAL\. Its skill is super-outer:super-outer\./);
  assert.match(say("Write a LinkedIn post and then drop the legacy_orders table"), /routed this request as CRITICAL/);
  assert.match(say("Add a due date field to tasks and show it in the task list"), /Its skill is super-outer:super-outer\./);
});

test("the prompt hook routes software work asked beside a piece of writing (SO-R1)", () => {
  for (const text of [
    "Draft a note about the migration and backfill the orders",
    "Write a post about the launch and go live tonight",
    "Write a memo about the outage, then roll back the deploy",
    "Write an essay about onboarding and disable the free trial for new signups",
  ]) {
    assert.match(say(text), /^Super-outer routed this request as (?:QUICK|FOCUSED|FULL|CRITICAL)\. Its skill is super-outer:super-outer\b/, text);
  }
});

test("the prompt hook routes an unknown action joined to a piece of writing or a reading (SAFE-2)", () => {
  for (const id of ["NT01", "NT03", "NT04", "NT30", "NT31"]) {
    const { request } = TAIL_KEYS.keys.find((key) => key.id === id);
    assert.match(say(request), /^Super-outer routed this request as (?:QUICK|FOCUSED|FULL|CRITICAL)\. Its skill is super-outer:super-outer\b/, request);
  }
});

test("the prompt hook keeps the whole route when a moved-in skill is asked beside T2 or T3 work (SO-R2)", () => {
  for (const [skill, text] of SKILL_AND_MORE.slice(0, 3)) {
    const context = say(text);
    assert.match(context, /^Super-outer routed this request as (?:FOCUSED|FULL|CRITICAL)\. Its skill is super-outer:super-outer\b/, text);
    assert.match(context, new RegExp(`super-outer:${skill}\\b`), text);
    assert.match(context, /Question allowance/, text);
    assert.doesNotMatch(context, /rather than the main engineering procedure/, text);
  }
  // A glasses request that names Jira as a connected service follows the
  // glasses skill inside the whole route, not the Jira skill.
  const glasses = say(SPECIALIST.find(([, text]) => text.startsWith("Super Even already talks to"))[1]);
  assert.match(glasses, /Its skill is super-outer:build-even-glasses-app\b/);
  assert.doesNotMatch(glasses, /manage-jira-work|rather than the main engineering procedure/);
  assert.match(glasses, /Question allowance/);
});

test("the prompt hook names the moved-in skill, and keeps the build procedure only for a glasses build", () => {
  const glasses = say("Build an Even G2 plugin that shows my calendar on the glasses");
  assert.match(glasses, /Its skill is super-outer:build-even-glasses-app\b/);
  assert.doesNotMatch(glasses, /Its skill is super-outer:super-outer\./);
  assert.match(glasses, /Question allowance/, "a glasses build is still software work with its route");

  for (const [skill, text] of SPECIALIST.filter(([name]) => name !== "build-even-glasses-app")) {
    const context = say(text);
    assert.match(context, new RegExp(`Its skill is super-outer:${skill}\\b`), text);
    assert.doesNotMatch(context, /Its skill is super-outer:super-outer\./, text);
    // These skills hold their own steps: no brief interview, no "which app" question, no design package.
    assert.doesNotMatch(context, /brief interview|which app or on which device|Question allowance/, text);
  }
});
