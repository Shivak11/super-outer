import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { CONTEXT_BUDGET, PRIORITY, budgetContext } from "../src/context-budget.mjs";
import { LEDGER_PATH } from "../src/sequencing.mjs";
import { isolatedEnv } from "./helpers/isolated-env.mjs";

// 6.8 repair round, review finding 9: Claude Code replaces a prompt hook's
// added context with a file path and a 2,000-character preview once it passes
// 10,000 characters, so everything after the preview is lost. A realistic
// CRITICAL request reached 10,935. The hook now keeps the text it hands over
// within 9,500 characters, wherever Super-outer is installed.
//
// The first half reads the budget on its own. The second half starts the real
// hook with Jev off, from this checkout and from a copy whose folder path is
// 200 characters long.

const BUDGET = 9_500;
const REFS = path.join(path.sep, "opt", "plugins", "super-outer", "skills", "super-outer", "references");
const inRefs = (name) => path.join(REFS, name);
const line = (kind, text) => ({ kind, text });
const joined = (lines) => lines.map(({ text }) => text).join(" ");
const options = { referencesDir: REFS, skillName: "super-outer:super-outer" };
const CLOSING = "Further guidance for this route is in the super-outer:super-outer skill.";
// A dropped ledger line was already marked as said for the session, so the
// sentence also names the command that lists what is due.
const CLOSING_WITH_LEDGER = "Further guidance for this route is in the super-outer:super-outer skill, and `super-outer ledger check` lists the deferred parts that are due.";
const FOLDER = `Reference files below are named relative to ${REFS}.`;
const filler = (label, length) => `${label} ${"x".repeat(Math.max(0, length - label.length - 2))}.`;

// ---------------------------------------------------------------- the budget on its own

test("the budget is 9,500 characters", () => {
  assert.equal(CONTEXT_BUDGET, BUDGET);
});

test("the priority order puts the route header and the permission-or-hold lines first, then the dependency lines, then the rest", () => {
  assert.deepEqual(PRIORITY.slice(0, 11), ["route", "skill", "folder", "ambiguity", "plan", "assumptions", "design", "scope", "approval", "investigation", "adoption"]);
  for (const kind of ["allowance", "specialists", "prototype", "walk-due", "libraries", "brief-offer", "scale", "approach", "correction", "jev", "ledger"]) {
    assert.ok(PRIORITY.indexOf(kind) >= 11, `${kind} is not in the order after the dependency lines`);
  }
  assert.equal(new Set(PRIORITY).size, PRIORITY.length);
  assert.equal(PRIORITY.at(-1), "ledger");
});

test("text within the budget is handed over exactly as assembled", () => {
  const lines = [
    line("route", "Super-outer routed this request as FULL."),
    line("skill", "Its skill is super-outer:super-outer."),
    line("allowance", "Question allowance: up to 7 (a ceiling, not a quota; the floor is one)."),
    line("libraries", `Libraries: ${inRefs("archetypes/payments.json")}, ${inRefs("archetypes/sign-in.json")}.`),
    line("ledger", "2 parts the owner deferred are now due."),
    line("plan", `Nothing is built until the owner replies (${inRefs("product-brief.md")}).`),
    line("design", `This may be a user-facing new feature: ${inRefs("design-package.md")}.`),
  ];
  assert.equal(budgetContext(lines, options), joined(lines));
  // Exactly at the limit is within it.
  assert.equal(budgetContext(lines, { ...options, limit: joined(lines).length }), joined(lines));
  // One character over is not.
  assert.notEqual(budgetContext(lines, { ...options, limit: joined(lines).length - 1 }), joined(lines));
});

const overBudget = () => [
  line("route", "Super-outer routed this request as CRITICAL."),
  line("skill", "Its skill is super-outer:super-outer."),
  line("allowance", "Question allowance: up to 12 (a ceiling, not a quota; the floor is one)."),
  line("specialists", "Specialists: backend-api, data-migrations."),
  line("libraries", `Libraries: ${Array.from({ length: 40 }, (_, index) => inRefs(path.join("archetypes", `library-${index}.json`))).join(", ")}.`),
  line("walk-due", filler("No customer story walk is recorded", 1_500)),
  line("scope", `This message reads as a possible change to the product's scope (${inRefs("requirement-changes.md")}). ${filler("The affected parts wait for the owner's ok", 1_500)}`),
  line("correction", filler("This message reads as a correction", 300)),
  line("investigation", `During read-only exploration, trace the symptom (${inRefs("tool-check.md")}). ${filler("Report four facts", 1_000)}`),
  line("adoption", `For a new dependency or integration (${inRefs("engineering-approach.md")}). ${filler("Reconcile the note", 400)}`),
  line("ledger", filler("2 parts the owner deferred are now due", 600)),
  line("plan", `No product brief yet (${inRefs("product-brief.md")}, ${inRefs("journey-map.md")} and ${inRefs("story-walk.md")}). Nothing is built until the owner replies.`),
  line("approach", `This route includes the engineering approach stage: ${inRefs("engineering-approach.md")}. ${filler("Start with the workflow", 300)}`),
  line("assumptions", `Super-outer lists its assumptions in one block before it is built: ${inRefs("product-intent.md")}.`),
  line("design", `This may be a user-facing new feature or redesign: ${inRefs("product-intent.md")} and ${inRefs("design-package.md")}.`),
];

test("over the budget, the references folder is stated once and the files are named relative to it", () => {
  const lines = overBudget();
  assert.ok(joined(lines).length > BUDGET, "the fixture is not over the budget");
  const context = budgetContext(lines, options);
  assert.ok(context.length <= BUDGET, `${context.length} characters`);
  // The folder is named once, in its own sentence, straight after the skill line.
  assert.equal(context.split(REFS).length - 1, 1);
  assert.ok(context.startsWith(`Super-outer routed this request as CRITICAL. Its skill is super-outer:super-outer. ${FOLDER} `), context.slice(0, 300));
  // Every file is still named, without its folder.
  for (const name of ["product-brief.md", "journey-map.md", "story-walk.md", "tool-check.md", "requirement-changes.md", "design-package.md", path.join("archetypes", "library-0.json"), path.join("archetypes", "library-39.json")]) {
    assert.ok(context.includes(name), name);
  }
  assert.ok(context.includes("(product-brief.md, journey-map.md and story-walk.md)"), context);
  // Nothing was left out, so there is no closing sentence.
  for (const { text } of lines) assert.ok(context.includes(text.split(`${REFS}${path.sep}`).join("")), text.slice(0, 60));
  assert.equal(context.includes("Further guidance"), false);
});

test("over the budget, the route header and the permission-or-hold lines come first, then the dependency lines, then the rest", () => {
  const context = budgetContext(overBudget(), options);
  const at = (needle) => {
    const index = context.indexOf(needle);
    assert.ok(index >= 0, `missing: ${needle}`);
    return index;
  };
  const order = [
    "Super-outer routed this request as CRITICAL.",
    "Its skill is",
    "Reference files below are named",
    "No product brief yet",
    "Super-outer lists its assumptions",
    "This may be a user-facing new feature",
    "possible change to the product's scope",
    "During read-only exploration",
    "For a new dependency or integration",
    "Question allowance",
    "Specialists:",
    "No customer story walk is recorded",
    "Libraries:",
    "engineering approach stage",
    "This message reads as a correction",
    "2 parts the owner deferred",
  ].map(at);
  assert.deepEqual(order, [...order].sort((left, right) => left - right));
  // The header and the hold sit inside the 2,000 characters a host previews.
  assert.ok(at("Nothing is built until the owner replies") < 2_000);
});

test("still over the budget, the lowest-priority lines are dropped from the end and one sentence points at the skill", () => {
  const lines = [...overBudget(), line("ledger", filler("A second ledger line", 4_000)), line("libraries", filler("More libraries", 3_000))];
  const context = budgetContext(lines, options);
  assert.ok(context.length <= BUDGET, `${context.length} characters`);
  assert.ok(context.endsWith(` ${CLOSING_WITH_LEDGER}`), context.slice(-200));
  assert.equal(context.split("Further guidance for this route").length - 1, 1);
  // What is kept is the start of the priority order, whole lines only.
  const compact = (text) => text.split(`${REFS}${path.sep}`).join("");
  const ranked = lines
    .map((entry, index) => ({ ...entry, index }))
    .sort((left, right) => PRIORITY.indexOf(left.kind) - PRIORITY.indexOf(right.kind) || left.index - right.index);
  const kept = ranked.filter(({ text }) => context.includes(compact(text)));
  assert.ok(kept.length > 0 && kept.length < ranked.length);
  assert.deepEqual(kept, ranked.slice(0, kept.length), "a line was kept after a higher-priority line was dropped");
  assert.equal(context, [...kept.slice(0, 2).map(({ text }) => text), FOLDER, ...kept.slice(2).map(({ text }) => compact(text)), CLOSING_WITH_LEDGER].join(" "));
  // The hold, the scope change and both dependency lines outrank what went.
  for (const needle of ["Nothing is built until the owner replies", "possible change to the product's scope", "During read-only exploration", "For a new dependency or integration"]) {
    assert.ok(context.includes(needle), needle);
  }
  for (const needle of ["A second ledger line", "2 parts the owner deferred"]) assert.equal(context.includes(needle), false, needle);
});

test("a line of an unknown kind ranks after the named kinds and before the ledger", () => {
  const lines = [
    line("route", "Super-outer routed this request as FULL."),
    line("ledger", filler("Ledger", 6_000)),
    line("something-new", filler("Unknown", 3_000)),
    line("plan", filler("Nothing is built until the owner replies", 3_000)),
  ];
  const context = budgetContext(lines, options);
  assert.ok(context.length <= BUDGET);
  assert.ok(context.indexOf("Nothing is built") < context.indexOf("Unknown"));
  assert.equal(context.includes("Ledger xxx"), false);
  assert.ok(context.endsWith(CLOSING_WITH_LEDGER));
});

test("a line handed over as bare text is kept, as a line of no named kind", () => {
  const lines = [line("route", "Super-outer routed this request as FULL."), "A line another change added.", line("plan", "Nothing is built until the owner replies.")];
  assert.equal(budgetContext(lines, options), "Super-outer routed this request as FULL. A line another change added. Nothing is built until the owner replies.");
  const long = [...lines, line("approach", filler("Approach", 9_400))];
  const context = budgetContext(long, options);
  assert.ok(context.length <= BUDGET);
  assert.ok(context.startsWith("Super-outer routed this request as FULL. Nothing is built until the owner replies. "), context.slice(0, 120));
  assert.equal(context.includes("undefined"), false);
});

test("the closing sentence names the ledger command only when a ledger line was dropped", () => {
  const lines = [
    line("route", "Super-outer routed this request as FULL."),
    line("plan", filler("Nothing is built until the owner replies", 5_000)),
    line("approach", filler("Approach", 5_000)),
  ];
  const context = budgetContext(lines, options);
  assert.ok(context.length <= BUDGET);
  assert.ok(context.endsWith(` ${CLOSING}`), context.slice(-200));
  assert.equal(context.includes("ledger check"), false);
});

test("no input makes the text longer than the budget, with a references folder of up to 219 characters", () => {
  // A small generator with a fixed seed, so a failure can be repeated.
  let seed = 20261129;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const pick = (items) => items[Math.floor(random() * items.length)];
  const kinds = [...PRIORITY, "something-new"];
  for (let round = 0; round < 400; round += 1) {
    const folderLength = 20 + Math.floor(random() * 200);
    const refs = `${path.sep}${"d".repeat(folderLength - 1)}`;
    const count = Math.floor(random() * 30);
    const lines = [line("route", "Super-outer routed this request as FULL."), line("skill", "Its skill is super-outer:super-outer.")];
    for (let index = 0; index < count; index += 1) {
      const paths = Array.from({ length: Math.floor(random() * 6) }, (_, at) => path.join(refs, `file-${at}.md`)).join(", ");
      lines.push(line(pick(kinds), `${filler(`Line ${index}`, Math.floor(random() ** 3 * 6_000) + 10)} ${paths}`.trim()));
    }
    const limit = pick([BUDGET, BUDGET, BUDGET, 9_442, 2_000, 300]);
    const context = budgetContext(lines, { referencesDir: refs, skillName: "super-outer:super-outer", limit });
    assert.ok(context.length <= limit, `round ${round}: ${context.length} characters against a limit of ${limit}`);
    if (joined(lines).length <= limit) assert.equal(context, joined(lines), `round ${round}`);
    else assert.ok(context.startsWith("Super-outer routed this request as FULL."), `round ${round}`);
  }
});

test("even one line longer than the whole budget cannot push the text past it", () => {
  for (const lines of [
    [line("route", filler("Route", 20_000))],
    [line("route", "Super-outer routed this request as FULL."), line("plan", filler("Hold", 20_000)), line("design", "Design.")],
    [],
  ]) {
    const context = budgetContext(lines, options);
    assert.ok(context.length <= BUDGET, `${context.length} characters`);
  }
  assert.equal(budgetContext([], options), "");
  assert.ok(budgetContext([line("route", filler("Route", 20_000))], { ...options, limit: 10 }).length <= 10);
});

// ---------------------------------------------------------------- the real hook

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const CHECKOUT = path.resolve(".");
const skillDirOf = (install) => path.join(install, "skills", "super-outer");
const refIn = (install, name) => path.join(skillDirOf(install), "references", name);

// A copy of the hook and the skill under a folder whose path is exactly this
// long. The hook builds every reference path from its own location.
const INSTALL_PATH_CHARACTERS = 200;
let longInstallFolder = null;
const longInstall = () => {
  if (longInstallFolder) return longInstallFolder;
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "so-budget-install-")));
  process.on("exit", () => fs.rmSync(base, { recursive: true, force: true }));
  const install = path.join(base, "p".repeat(INSTALL_PATH_CHARACTERS - base.length - 1));
  assert.equal(install.length, INSTALL_PATH_CHARACTERS);
  for (const folder of ["hooks", "src", path.join("skills", "super-outer")]) {
    fs.cpSync(path.join(CHECKOUT, folder), path.join(install, folder), { recursive: true });
  }
  longInstallFolder = install;
  return install;
};

const deferred = (id, term, prompt = `Add ${id.replace(/-/g, " ")} once more than one teacher shares a class`) => ({
  id,
  prompt,
  why: "Two teachers editing one class would overwrite each other's changes",
  archetype: null,
  status: "DEFERRED",
  revisitWhen: [term],
  recorded_at: "2026-10-12T09:30:00.000Z",
});
const BUSY_LEDGER = [
  deferred("edit-locking", "sharedClassEditors"),
  deferred("invite-expiry", "classInviteLink"),
  { ...deferred("database-read-replica", "term-nobody-wrote"), measuredWhen: [{ metric: "db_peak_busy_percent", comparison: ">", threshold: 60 }] },
];
// The busy project of tests/journey-map-hook.test.mjs: no brief, three intent
// records and deferred parts that have come due.
const repo = ({ busy = true, ledger = BUSY_LEDGER, classes = "export const sharedClassEditors = [];\nexport const classInviteLink = '';\n" } = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "super-outer-budget-repo-"));
  git(root, "init", "-b", "main");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "user.name", "Test");
  const files = busy
    ? {
      "package.json": `${JSON.stringify({ name: "checkpoint", dependencies: { next: "16.0.0", ai: "7.0.0", workflow: "4.0.0" } }, null, 2)}\n`,
      "src/server.ts": "export const save = () => db.from('activities').update({});\n",
      ".engineering/super-outer/intent/judgement-activity.md": "# Product intent: judgement-activity\nVersion: 7 (14 October 2026)\n\nStudents work through a case step by step.\n",
      ".engineering/super-outer/intent/faculty-builder.md": "# Product intent: faculty-builder\nVersion: 6\n\nFaculty edit an activity by talking to it.\n",
      ".engineering/super-outer/intent/student-report.md": "# Product intent: student-report\nVersion: 2\n\nStudents download a report.\n",
      "src/classes.ts": classes,
      [LEDGER_PATH]: `${JSON.stringify({ schema_version: "1.0.0", entries: ledger }, null, 2)}\n`,
    }
    : { "README.md": "fixture\n", "app.js": "// existing product code\n" };
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  return { root, stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "super-outer-budget-state-")) };
};

let sessions = 0;
// Every call is a new session, so each prompt gets its longest output.
const say = ({ root, stateDir }, prompt, { install = CHECKOUT, env = {} } = {}) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [path.join(install, "hooks", "super-outer-hook.mjs"), "UserPromptSubmit"], {
    cwd: root,
    env: isolatedEnv({ SUPER_OUTER_STATE_DIR: stateDir, SUPER_OUTER_CLIENT: "codex", SUPER_OUTER_JEV: "off", ...env }),
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  child.on("error", reject);
  child.on("close", (status) => {
    if (status !== 0) return reject(new Error(`the hook ended with ${status}: ${stderr}`));
    try {
      resolve(JSON.parse(stdout || "{}").hookSpecificOutput?.additionalContext ?? "");
    } catch (error) {
      reject(error);
    }
  });
  child.stdin.end(JSON.stringify({ cwd: root, client: "codex", session_id: `budget-session-${(sessions += 1)}`, turn_id: "user-1", prompt }));
});

const inBatches = async (items, work) => {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(2, Math.min(8, os.availableParallelism() - 1)) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await work(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
};

// The busy-project CRITICAL request of tests/journey-map-hook.test.mjs.
const LONGEST_CRITICAL = "Build a new marketplace app from scratch where students talk to an AI agent tutor that remembers each student across the semester. It needs Google sign-in, card payments with monthly subscriptions and refunds, voice note and video recording uploads with transcription, email from our own sending domain, SMS and push notifications, invitations so a teacher can invite teammates with team roles, an admin panel with product analytics, a help centre, a landing page, a new onboarding flow, account deletion so a student can delete their account, and a database migration from the old system, for 50k users at launch. I asked you for this before and you missed it. We also need it to work on phones, for teachers too. Go ahead and plan the build and release it to production.";
const LONGEST_FULL = "Build a quick prototype of a new app from scratch where people talk to an AI agent that plans their week, with voice notes and transcription, a landing page, a help centre, a new onboarding flow, an admin panel and product analytics. I asked you for this before and you missed it. We also need it to work on phones too. Go ahead and plan the build.";
// The reviewer's request: the same, with a dependency to adopt and a failure to investigate.
const REVIEWER = `${LONGEST_CRITICAL} Also install the Sentry SDK. The gallery returns an error for every new student`;
const DELEGATION = "You may choose and install the libraries you need.";
const LONG_COMBINED = Object.freeze([
  REVIEWER,
  `${LONGEST_FULL} Also install the Sentry SDK. The gallery returns an error for every new student`,
  `${REVIEWER} ${DELEGATION}`,
  `${LONGEST_CRITICAL} Can we also include a checkout for the bookshop? Also upgrade the Stripe SDK and add the Twilio SDK. The video page crashes for every teacher and the sign in screen freezes.`,
  `${LONGEST_FULL} ${DELEGATION} Can we also include offline mode? Also install the Sentry SDK and the PostHog SDK. The upload returns an error for every new student and the dashboard is blank.`,
  `${REVIEWER} ${LONGEST_FULL}`,
  `${LONGEST_CRITICAL} ${LONGEST_FULL} Also install the Sentry SDK. The gallery returns an error for every new student. ${DELEGATION} Can we also include a second campus?`,
]);

const HEADER = /^Super-outer routed this request as (?:QUICK|FOCUSED|FULL|CRITICAL)\. Its skill is super-outer:super-outer\. /;
const HOLD = "The owner sees that plan, and nothing is built until the owner replies, including when the owner asked for defaults.";
const PERMISSION = "The owner authorised this build within the limits in this request.";
const INVESTIGATION = "During read-only exploration, trace the symptom in local code first.";
const ADOPTION = "For a new dependency or integration, first read the decisions in .engineering/super-outer/.";

test("the reviewer's request stays within the budget, with the route header and the hold in the first 2,000 characters", async () => {
  for (const install of [CHECKOUT, longInstall()]) {
    const context = await say(repo(), REVIEWER, { install });
    const label = `${skillDirOf(install).length}-character skill folder: ${context.length} characters`;
    assert.ok(context.length <= BUDGET, label);
    const preview = context.slice(0, 2_000);
    assert.ok(preview.startsWith("Super-outer routed this request as CRITICAL. Its skill is super-outer:super-outer."), label);
    assert.ok(preview.includes(HOLD), label);
    // Both dependency lines are whole and still there, after the hold lines.
    assert.ok(context.includes(INVESTIGATION) && context.includes("(tool-check.md)."), label);
    assert.ok(context.includes(ADOPTION) && context.includes("(engineering-approach.md)."), label);
    assert.ok(context.indexOf(HOLD) < context.indexOf(INVESTIGATION), label);
    assert.ok(context.indexOf(INVESTIGATION) < context.indexOf(ADOPTION), label);
    assert.ok(context.indexOf(ADOPTION) < context.indexOf("Question allowance: up to"), label);
    // The other holds come before the dependency lines too.
    for (const hold of ["For what a customer will see, Super-outer lists its assumptions", "This may be a user-facing new feature or redesign", "possible change to the product's scope"]) {
      assert.ok(context.includes(hold), `${label}: ${hold}`);
      assert.ok(context.indexOf(hold) < context.indexOf(INVESTIGATION), `${label}: ${hold}`);
    }
    // The references folder is stated once and nothing was left out.
    assert.equal(context.split(path.join(skillDirOf(install), "references")).length - 1, 1, label);
    assert.ok(context.includes(`Reference files below are named relative to ${path.join(skillDirOf(install), "references")}.`), label);
    assert.equal(context.includes("Further guidance for this route"), false, label);
    assert.ok((context.match(/archetypes[\\/][a-z-]+\.json/g) ?? []).length >= 16, label);
    assert.match(context, /2 parts the owner deferred are now due/);
    assert.match(context, /This message reads as a correction/);
    assert.match(context, /engineering approach stage/);
    console.log(`the reviewer's request: ${label}`);
  }
});

test("the same request with the build authorised has the permission line in the first 2,000 characters", async () => {
  const context = await say(repo(), `${REVIEWER} ${DELEGATION}`, { install: longInstall() });
  assert.ok(context.length <= BUDGET, `${context.length} characters`);
  const preview = context.slice(0, 2_000);
  assert.match(preview, /^Super-outer routed this request as CRITICAL\. Its skill is super-outer:super-outer\./);
  assert.ok(preview.includes(PERMISSION), preview);
  assert.equal(context.includes("nothing is built until the owner replies"), false);
});

test("a prompt within the budget gets the text exactly as it was assembled before the budget", async () => {
  for (const install of [CHECKOUT, longInstall()]) {
    const ref = (name) => refIn(install, name);
    const hookSource = fs.readFileSync(path.join(install, "hooks", "super-outer-hook.mjs"), "utf8");
    const hookLine = (name) => {
      const template = new RegExp(`^const ${name} = \`(.*)\`;$`, "m").exec(hookSource)?.[1] ?? "";
      const text = template.replace(/\$\{ref\("([^"]+)"\)\}/g, (_, file) => ref(file));
      assert.ok(text.length > 0 && !text.includes("${"), `the hook's ${name} could not be read`);
      return text;
    };
    const expected = [
      "Super-outer routed this request as FOCUSED.",
      "Its skill is super-outer:super-outer.",
      "Question allowance: up to 4 (a ceiling, not a quota; the floor is one).",
      "Specialists: product-ui-ux-motion.",
      "No failure-mode library matched; the edge cases come from the selected specialists.",
      hookLine("BRIEF_OFFER_LINE"),
      hookLine("APPROACH_LINE"),
      hookLine("ASSUMPTION_LINE"),
      hookLine("DESIGN_PATH_LINE"),
    ].join(" ");
    assert.ok(expected.length <= BUDGET);
    assert.equal(await say(repo({ busy: false }), "Add a filter to the orders page", { install }), expected);
  }
});

test("when even the compact text is too long, the lowest-priority lines go and one sentence points at the skill", async () => {
  // Forty deferred parts have all come due, so the ledger line alone is long.
  const terms = Array.from({ length: 40 }, (_, index) => `dueTerm${String.fromCharCode(65 + (index % 26))}${index}`);
  const ledger = terms.map((term, index) => deferred(`part-${index}`, term, `Add part ${index} of the shared class tools, which the owner put off until more than one teacher edits the same class in a week`));
  const fx = repo({ ledger, classes: `${terms.map((term) => `export const ${term} = [];`).join("\n")}\n` });
  for (const install of [CHECKOUT, longInstall()]) {
    const context = await say(fx, REVIEWER, { install });
    const label = `${skillDirOf(install).length}-character skill folder: ${context.length} characters`;
    assert.ok(context.length <= BUDGET, label);
    assert.ok(context.endsWith(` ${CLOSING_WITH_LEDGER}`), `${label}: ${context.slice(-200)}`);
    // The ledger line is the lowest priority, so it went first.
    assert.equal(context.includes("parts the owner deferred are now due"), false, label);
    const preview = context.slice(0, 2_000);
    assert.ok(preview.startsWith("Super-outer routed this request as CRITICAL. Its skill is super-outer:super-outer."), label);
    assert.ok(preview.includes(HOLD), label);
    assert.ok(context.includes(INVESTIGATION) && context.includes(ADOPTION), label);
  }
});

test("the diagnostic receipt is counted inside the budget and still arrives", async () => {
  const fx = repo();
  const token = "a".repeat(32);
  const context = await say(fx, REVIEWER, {
    install: longInstall(),
    env: { SUPER_OUTER_ROUTE_RECEIPT: token, SUPER_OUTER_HOOK_PROBE_FILE: path.join(fx.stateDir, "probe.jsonl") },
  });
  assert.ok(context.length <= BUDGET, `${context.length} characters`);
  assert.ok(context.endsWith(` Host diagnostic receipt: ${token}`), context.slice(-120));
});

// Claude Code, Codex and Cursor all get the text from the one assembly in the
// shared hook. Cursor's bridge passes it on and cuts it at 10,000 characters.
test("Cursor's bridge passes the budgeted text on whole, and Claude Code and Codex get the same text", async () => {
  const install = longInstall();
  const fx = repo();
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(CHECKOUT, "adapters", "cursor", "bridge.mjs"), "beforeSubmitPrompt"], {
      cwd: fx.root,
      env: isolatedEnv({ SUPER_OUTER_ROOT: install, SUPER_OUTER_STATE_DIR: fx.stateDir, SUPER_OUTER_CLIENT: "cursor", SUPER_OUTER_SESSION_ID: "cursor-budget-session", SUPER_OUTER_JEV: "off" }),
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.on("error", reject);
    child.on("close", (status) => (status === 0 ? resolve(JSON.parse(stdout || "{}")) : reject(new Error(`the bridge ended with ${status}`))));
    child.stdin.end(JSON.stringify({ cwd: fx.root, workspace_roots: [fx.root], conversation_id: "cursor-budget-session", hook_event_name: "beforeSubmitPrompt", prompt: REVIEWER }));
  });
  assert.equal(result.continue, true);
  const cursor = result.additional_context ?? "";
  assert.ok(cursor.length > 0 && cursor.length <= BUDGET, `${cursor.length} characters`);
  assert.ok(cursor.startsWith("Super-outer routed this request as CRITICAL. Its skill is super-outer. Reference files below are named relative to "), cursor.slice(0, 200));
  assert.ok(cursor.slice(0, 2_000).includes(HOLD));
  // The lowest-priority line is whole, so the bridge cut nothing.
  assert.ok(cursor.endsWith("`super-outer ledger check --metrics <file>` checks it against supplied numbers."), cursor.slice(-160));

  // The same request as Claude Code and as Codex differs only in the skill's name.
  const asCursorNames = (text) => text.replace("Its skill is super-outer:super-outer.", "Its skill is super-outer.");
  for (const client of ["claude", "codex"]) {
    const context = await say(repo(), REVIEWER, { install, env: { SUPER_OUTER_CLIENT: client } });
    assert.ok(context.length <= BUDGET, `${client}: ${context.length} characters`);
    assert.equal(asCursorNames(context), cursor, client);
  }
});

test("every routing fixture prompt and several long combined prompts stay within the budget from a 200-character install path", async () => {
  const read = (name) => JSON.parse(fs.readFileSync(new URL(`./fixtures/routing/${name}`, import.meta.url), "utf8"));
  const prompts = [...new Set([
    ...read("golden.json").map((row) => row.description),
    ...Object.keys(read("released-5.7.0.json").routes),
    ...read("labelled-sentences.json").sentences.map((row) => row.text),
    ...LONG_COMBINED,
  ])];
  assert.ok(prompts.length >= 619 + LONG_COMBINED.length, `${prompts.length} prompts`);
  const install = longInstall();
  const fx = repo();
  const contexts = await inBatches(prompts, (prompt) => say(fx, prompt, { install }));
  let routed = 0;
  let budgeted = 0;
  let trimmed = 0;
  let longest = 0;
  contexts.forEach((context, index) => {
    const prompt = prompts[index];
    assert.ok(context.length <= BUDGET, `${context.length} characters for: ${prompt}`);
    if (context === "") return;
    routed += 1;
    longest = Math.max(longest, context.length);
    assert.match(context, HEADER, prompt);
    if (context.includes("Reference files below are named relative to")) budgeted += 1;
    if (context.includes("Further guidance for this route")) trimmed += 1;
  });
  let longBudgeted = 0;
  for (const prompt of LONG_COMBINED) {
    const context = contexts[prompts.indexOf(prompt)];
    assert.notEqual(context, "", prompt.slice(-80));
    // A long prompt whose text was within the budget is left as it was.
    if (!context.includes("Reference files below are named relative to")) continue;
    longBudgeted += 1;
    const preview = context.slice(0, 2_000);
    assert.ok(preview.includes(HOLD) || preview.includes(PERMISSION), `no hold or permission line in the first 2,000 characters: ${prompt.slice(-80)}`);
  }
  // The property bites: without the budget the reviewer's request and the
  // prompts built on it pass 9,500 from this folder.
  for (const prompt of LONG_COMBINED.filter((text) => text.startsWith(REVIEWER))) {
    assert.ok(contexts[prompts.indexOf(prompt)].includes("Reference files below are named relative to"), `the long prompt did not need the budget: ${prompt.slice(-80)}`);
  }
  assert.ok(longBudgeted >= 3 && budgeted >= longBudgeted, `${budgeted} outputs needed the budget`);
  console.log(`${prompts.length} prompts from a ${skillDirOf(install).length}-character skill folder: ${routed} routed, longest ${longest} characters, ${budgeted} compacted and put in priority order, ${trimmed} with lines left out`);
});
