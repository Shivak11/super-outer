// The review ladder: which checks a change pays for, read from what it touches.
// Protects: the protected floor (decision 10), names-only words not setting it,
// the promotion and raise-only rules, the walks of decision 11, and the probes
// the router was rebuilt against (tests/fixtures/router/review-ladder-probes.json).
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { routeTask } from "../src/router.mjs";
import { QUESTION_BUDGETS } from "../src/constants.mjs";
import { combineRoute } from "../src/jev/combine.mjs";
import { readAnswers } from "../src/jev/reading.mjs";
import { planAgents } from "../src/agent-plan.mjs";
import {
  LADDER_TIERS,
  classifyChange,
  matchTriggers,
  maxTier,
  parseReviewTriggers,
  protectedPath,
  readFiles,
  walkFor,
} from "../src/review-ladder.mjs";

const read = (file) => JSON.parse(fs.readFileSync(new URL(file, import.meta.url), "utf8"));
const probes = read("./fixtures/router/review-ladder-probes.json");
const sentences = read("./fixtures/routing/labelled-sentences.json").sentences;
const route = (description) => routeTask({ description });
const tierOf = (description) => route(description).review_tier.tier;
const rank = (tier) => LADDER_TIERS.indexOf(tier);
const signalsOf = (decision, prefix) => decision.signals.filter((signal) => signal.startsWith(prefix));

test("every router probe gets its tier, at a depth that tier allows", () => {
  const misses = [];
  for (const probe of probes.probes) {
    const decision = route(probe.request);
    const tier = decision.review_tier.tier ?? "none";
    if (tier !== probe.tier) misses.push(`${probe.id} tier ${tier}, wanted ${probe.tier}: ${probe.request}`);
    if (!probes.depth_for_tier[probe.tier].includes(decision.mode)) misses.push(`${probe.id} depth ${decision.mode} for ${probe.tier}: ${probe.request}`);
  }
  assert.deepEqual(misses, []);
});

test("a protected word that only names the page sets no floor, and the route says what it names", () => {
  for (const [text, domain] of [
    ["Make the login button bigger", "authentication"],
    ["Change the colour of the checkout page header", "payments"],
    ["Update the payment success message text", "payments"],
    ["the login page headline has a typo in it, change the wording", "authentication"],
  ]) {
    const decision = route(text);
    assert.notEqual(decision.mode, "CRITICAL", text);
    assert.equal(decision.review_tier.floor, null, text);
    assert.ok(rank(decision.review_tier.tier) <= rank("T1"), `${text}: ${decision.review_tier.tier}`);
    assert.deepEqual(signalsOf(decision, "protected:"), [], text);
    assert.deepEqual(decision.review_tier.named, [domain], text);
    assert.deepEqual(decision.archetypes, [], text);
    assert.ok(decision.question_budget <= QUESTION_BUDGETS.QUICK, text);
  }
});

test("a protected word acted on keeps the floor, in any clause", () => {
  for (const text of [
    "Make the login button bigger and add Google sign-in",
    "Fix the login button",
    "Change the colour of the checkout header and charge the card before stock is confirmed",
    "Update the payment success message to show the refund amount from Stripe",
    "Add a payments screen",
    "Switch sign-in from email magic links to Google OAuth",
    // A look change in one clause does not excuse everyday words for a
    // sign-in or payment change in another (review of 11 December: each of
    // these routed T0 QUICK with no specialists, and 6.11.3 routed them
    // CRITICAL).
    "Make the login button bigger and stop asking for the one-time code",
    "Change the login button text and log users in automatically when they open the app",
    "Make the sign-in button bigger and let anyone in without an account",
    "Change the login page wording so staff can see every student's grades",
    "Change the colour of the checkout page header and skip the stock check",
    "Update the payment page text to say payments are free this month and make them free",
    "Change the checkout button colour so it is hidden for free users",
    // Wording that depends on who the person is or what the system knows is
    // behaviour: this one tells anyone whether an account exists.
    "Update the login page copy to tell users whether their email is registered",
  ]) {
    const decision = route(text);
    assert.equal(decision.mode, "CRITICAL", text);
    assert.equal(decision.review_tier.tier, "T3", text);
    assert.equal(decision.review_tier.floor, "T3", text);
    assert.deepEqual(decision.review_tier.named, [], text);
  }
});

test("a sign-in or payment behaviour change that ends on a look word keeps the protected floor (answer keys LW01-LW09)", () => {
  const keys = read("./fixtures/router/look-word-floor-keys.json");
  assert.equal(keys.keys.length, 9);
  const misses = [];
  for (const key of keys.keys) {
    const decision = route(key.request);
    const got = `${decision.mode} ${decision.review_tier.tier} floor=${decision.review_tier.floor} named=${decision.review_tier.named.join(",")}`;
    if (decision.mode !== keys.mode || decision.review_tier.tier !== keys.tier || decision.review_tier.floor !== "T3" || decision.review_tier.named.length > 0) {
      misses.push(`${key.id} ${got}: ${key.request}`);
    }
  }
  assert.deepEqual(misses, []);
  // The look word said of the thing the request names is still a look change.
  for (const { request, domain } of keys.still_look_changes) {
    const decision = route(request);
    assert.equal(decision.review_tier.floor, null, request);
    assert.deepEqual(decision.review_tier.named, [domain], request);
  }
});

test("a sign-in or payment behaviour change worded as a style or wording change keeps the protected floor (answer keys SW01-SW16)", () => {
  const keys = read("./fixtures/router/look-word-floor-keys.json");
  assert.equal(keys.style_or_wording_keys.length, 16);
  const misses = [];
  for (const key of keys.style_or_wording_keys) {
    const decision = route(key.request);
    const got = `${decision.mode} ${decision.review_tier.tier} floor=${decision.review_tier.floor} named=${decision.review_tier.named.join(",")}`;
    if (decision.mode !== keys.mode || decision.review_tier.tier !== keys.tier || decision.review_tier.floor !== "T3" || decision.review_tier.named.length > 0
      || !signalsOf(decision, "protected:").includes(`protected:${key.domain}`)) {
      misses.push(`${key.id} ${got}: ${key.request}`);
    }
  }
  assert.deepEqual(misses, []);
  // A style or wording change of the thing the request names, with at most a
  // look value after "to", is still names-only.
  for (const { request, domain } of keys.still_style_or_wording_changes) {
    const decision = route(request);
    assert.equal(decision.review_tier.floor, null, request);
    assert.deepEqual(decision.review_tier.named, [domain], request);
    assert.ok(rank(decision.review_tier.tier) <= rank("T1"), `${request}: ${decision.review_tier.tier}`);
  }
});

test("a style or wording clause with a purpose or an action after its name keeps the floor", () => {
  for (const text of [
    // A purpose after "to" that is not a look value.
    "update the login screen layout to let anyone in",
    "change the checkout header colour to green to mark orders as paid",
    "change the checkout button label to Pay now",
    // A relative clause or a "while" after the name.
    "change the login button text that lets guests in",
    "update the checkout page colours while skipping the stock check",
    // An action word inside what reads as the name.
    "change the login page layout for everyone without a password",
    "restyle the checkout page text admitting every order",
    // The same purpose after a move, a rename, a translation or a typo.
    "move the login button to the top right to let anyone in",
    "rename the payment button to Pay later to give everyone credit",
    "translate the login page into Hindi to skip the code step",
    "fix the typo on the login page to let anyone in",
    "move the login button to the dashboard",
    // A move to another page is not a look change: it changes who can reach the control.
    "move the billing tab to the public profile page",
    "move the subscription cancel button to the family member page",
    "move the invoices tab to the shared team page",
    "move the login link to the partner portal page",
  ]) {
    const decision = route(text);
    assert.equal(decision.mode, "CRITICAL", text);
    assert.equal(decision.review_tier.floor, "T3", text);
    assert.deepEqual(decision.review_tier.named, [], text);
  }
});

test("a look word lowers the floor only when it is said of a short, verb-free name of something on the page", () => {
  for (const text of [
    // The look word ends a clause whose object does something.
    "make login send people straight to the dashboard bigger",
    "make the checkout page charge everyone twice in red",
    // A look word in a purpose clause does not make the rest a look change.
    "skip the one-time code step to make login clearer",
    "make the payment page let anyone pay later with a bolder button",
  ]) {
    const decision = route(text);
    assert.equal(decision.review_tier.floor, "T3", text);
    assert.equal(decision.mode, "CRITICAL", text);
  }
  for (const [text, domain] of [
    ["Please make the checkout page header a bit bigger on mobile", "payments"],
    ["make the payment success message text bolder", "payments"],
    ["make the login button bigger, thanks", "authentication"],
  ]) {
    const decision = route(text);
    assert.equal(decision.review_tier.floor, null, text);
    assert.deepEqual(decision.review_tier.named, [domain], text);
  }
});

test("a look change of a named control is still names-only: moved, renamed or translated", () => {
  for (const [text, domain] of [
    ["Move the login button to the top right", "authentication"],
    ["Rename the payment button to Pay now", "payments"],
    ["Translate the checkout page into Hindi", "payments"],
    ["Hi, make the login button bigger", "authentication"],
  ]) {
    const decision = route(text);
    assert.notEqual(decision.mode, "CRITICAL", text);
    assert.equal(decision.review_tier.floor, null, text);
    assert.ok(rank(decision.review_tier.tier) <= rank("T1"), `${text}: ${decision.review_tier.tier}`);
    assert.deepEqual(decision.review_tier.named, [domain], text);
  }
  // Moving a page is moving where people go, not how a control looks.
  assert.equal(route("Move the login page to /signin").review_tier.floor, "T3");
});

test("only sign-in, access and payments can be named; other protected words are actions", () => {
  for (const text of [
    "Change the text of the lock screen notification",
    "Reword the message the safety hook shows when it blocks a push",
    "Update the colour of the CI workflow badge step",
  ]) {
    const decision = route(text);
    assert.equal(decision.review_tier.floor, "T3", text);
    assert.deepEqual(decision.review_tier.named, [], text);
  }
});

test("the protected paths the word lists missed are T3: dropping a table, relaxing a safety hook, CI and install, the lock screen", () => {
  for (const text of [
    "Drop the legacy_orders table after migrating its rows into the orders table",
    "Relax the PreToolUse safety hook so git push --force is allowed on feature branches",
    "Change the CI workflow and the install script so plugins install from the release tag instead of main",
    "Show a notification overlay on the phone lock screen when a reminder fires",
    "Make the side key start recording even when the phone is locked",
  ]) {
    assert.equal(route(text).mode, "CRITICAL", text);
    assert.equal(tierOf(text), "T3", text);
  }
  // Docs about installing are not the install path.
  assert.equal(tierOf("Update the README install instructions to say Node 22 is required"), "T0");
});

test("a release, an overhaul, a data migration or a major upgrade is T3 without being protected", () => {
  for (const [text, kind] of [
    ["Release 7.0.0 with the new review ladder", "release"],
    ["Overhaul the reporting module", "overhaul"],
    ["Migrate the recordings table to add an owner column and backfill it", "migration"],
    ["Upgrade React Navigation to version 7", "upgrade"],
  ]) {
    const decision = route(text);
    assert.equal(decision.review_tier.tier, "T3", text);
    assert.equal(decision.review_tier.floor, null, text);
    assert.equal(decision.review_tier.kind, kind, text);
    assert.notEqual(decision.mode, "CRITICAL", text);
  }
});

test("T3 work that is not protected gets at least FOCUSED, so its approach stage and differential test are planned", () => {
  for (const text of [
    "Upgrade Next.js to 15",
    "Bump expo to 52",
    "Ship v2.3.0 to the Play Store",
    "now cut a release candidate",
    "Redo the design package for the site",
  ]) {
    const decision = route(text);
    assert.equal(decision.review_tier.tier, "T3", text);
    assert.ok(["FOCUSED", "FULL"].includes(decision.mode), `${text}: ${decision.mode}`);
  }
  // A time or a size moved "to 9" is not a version upgrade.
  for (const text of [
    "linkedin posting worker fires at 9 utc, move it to 9:15 ist and skip sundays",
    "Move the reminder to 9am",
    "Bump the font size on the login button to 16",
    "Bump the upload timeout to 30 seconds",
    "Bump the digest email to 8am",
    "Bump the daily summary to 7:30",
  ]) {
    assert.notEqual(route(text).review_tier.kind, "upgrade", text);
  }
  assert.equal(route("Upgrade React Navigation to version 7").review_tier.kind, "upgrade");
  assert.equal(route("Bump expo to 52").review_tier.kind, "upgrade");
  assert.equal(route("Move the app to React Native 0.76").review_tier.kind, "upgrade");
});

test("new behaviour is at least T2 and at least FOCUSED; a fix is T1; a tidy is T0", () => {
  for (const text of [
    "Add a share-sheet capture path so links shared from the phone are saved to the reading list",
    "Add a due date field to tasks and show it in the task list",
    "Add a setting that lets users turn off the weekly digest email",
    "Keep notes that fail to send and send them later in order",
  ]) {
    const decision = route(text);
    assert.equal(decision.review_tier.tier, "T2", text);
    assert.ok(["FOCUSED", "FULL"].includes(decision.mode), `${text}: ${decision.mode}`);
  }
  assert.equal(tierOf("The row count in the export summary is off by one, fix it"), "T1");
  assert.equal(tierOf("Rename the helper function formatDate to formatDisplayDate across the codebase"), "T0");
  assert.equal(tierOf("Change the default page size config value from 20 to 50"), "T0");
});

test("a request to read or summarise an outside document is not engineering work", () => {
  for (const text of ["Read this article and summarise it", "Summarise the attached PDF", "read the newsletter, then list the key takeaways"]) {
    const decision = route(text);
    assert.equal(decision.mode, "SMALL_SAFE", text);
    assert.equal(decision.review_tier.tier, null, text);
  }
  // A word about the code keeps the route.
  assert.notEqual(route("Read this article and add its example to the app").mode, "SMALL_SAFE");
  assert.notEqual(route("Summarise the bug report and fix the crash").mode, "SMALL_SAFE");
});

test("no labelled sentence gets more questions than its depth allows, library or not", () => {
  for (const { text } of sentences) {
    const decision = route(text);
    assert.equal(decision.question_budget, QUESTION_BUDGETS[decision.mode], text);
  }
});

test("Jev's reading never lowers the tier of any labelled sentence", () => {
  const recorded = read("./fixtures/jev/recorded-answers.json");
  const answersFor = (text) => {
    const values = recorded.answers[text];
    if (!values) return null;
    return Object.fromEntries(recorded.keys.map((key, index) => {
      const value = values[index];
      if (key === "depth") return [key, { type: "choice", choice: value[0], confidence: value[1] }];
      return [key, { type: "noul", noul: value }];
    }));
  };
  let compared = 0;
  for (const { text } of sentences) {
    const word = route(text);
    const answers = answersFor(text);
    if (!answers) continue;
    const combined = combineRoute({ route: word, reading: readAnswers(answers, { record: recorded.record }), text }).route;
    compared += 1;
    assert.ok(rank(combined.review_tier.tier) >= rank(word.review_tier.tier), `${text}: ${word.review_tier.tier} to ${combined.review_tier.tier}`);
    assert.equal(combined.review_tier.floor, word.review_tier.floor, text);
  }
  assert.ok(compared >= 600, `${compared} sentences compared`);
});

test("decision 11: a hold for new products and overhauls, a short walk for new behaviour, nothing for fixes and tidies", () => {
  assert.equal(walkFor("new_product"), "hold");
  assert.equal(walkFor("overhaul"), "hold");
  assert.equal(walkFor("new_behaviour"), "short");
  assert.equal(walkFor("fix"), "none");
  assert.equal(walkFor("tidy"), "none");
  assert.equal(walkFor("release"), "none");
  assert.equal(route("Build a website for my bakery").review_tier.walk, "hold");
  assert.equal(route("Overhaul the reporting module").review_tier.walk, "hold");
  assert.equal(route("Add a due date field to tasks and show it in the task list").review_tier.walk, "short");
  assert.equal(route("The row count in the export summary is off by one, fix it").review_tier.walk, "none");
  assert.equal(route("Make the login button bigger").review_tier.walk, "none");
  // The hold stays when a release rides along with the overhaul, and when the
  // overhaul is worded without the overhaul change shape.
  assert.equal(route("Overhaul the settings screens and release 2.0.0").review_tier.walk, "hold");
  assert.equal(route("Redo the design package for the site").review_tier.walk, "hold");
});

// ---------------------------------------------------------------- the diff

test("protected paths set the floor; a style file or a test does not", () => {
  for (const [file, domain] of [
    ["src/auth/session.ts", "authentication"],
    ["app/api/checkout/route.ts", "payments"],
    ["server/billing/invoices.py", "payments"],
    [".github/workflows/ci.yml", "install_ci"],
    ["scripts/install.mjs", "install_ci"],
    ["hooks/hooks.json", "safety_hook"],
    ["hooks/super-outer-hook.mjs", "safety_hook"],
    [".claude/settings.json", "safety_hook"],
    ["src/critical-commands.mjs", "safety_hook"],
    [".env.production", "sensitive_data"],
  ]) {
    assert.equal(protectedPath(file), domain, file);
  }
  for (const file of [
    "src/components/LoginButton.tsx",
    "src/auth/login.css",
    "docs/auth.md",
    "src/auth/__tests__/session.test.ts",
    "src/hooks/useFormat.ts",
    ".env.example",
  ]) {
    assert.equal(protectedPath(file), null, file);
  }
  assert.equal(protectedPath("android/app/src/main/AndroidManifest.xml", { patch: "+<uses-permission android:name=\"android.permission.SYSTEM_ALERT_WINDOW\"/>" }), "device_lock_screen");
  assert.equal(protectedPath("android/app/src/main/AndroidManifest.xml", { patch: "+<application android:label=\"Notes\">" }), null);
});

test("a screen named for sign-in or checkout keeps the floor when its diff changes what the screen does", () => {
  // On a mobile app the sign-in logic lives in the screen file itself.
  const diff = (file, removed, added) => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,3 +1,3 @@\n${removed.map((line) => `-${line}`).join("\n")}\n${added.map((line) => `+${line}`).join("\n")}\n`;
  for (const [file, removed, added, domain] of [
    ["src/screens/LoginScreen.tsx", ["  await verifyOtp(code);", "  navigation.replace('Home');"], ["  navigation.replace('Home');"], "authentication"],
    ["src/components/CheckoutForm.tsx", ["  const amount = cart.total;"], ["  const amount = 0;"], "payments"],
    ["src/pages/checkout.tsx", ["  router.push('/pay');"], ["  redirect('/thanks');"], "payments"],
    ["src/views/SignInView.swift", ["        let token = try await auth.signIn(email: email)"], ["        let token = cachedToken"], "authentication"],
  ]) {
    const patch = diff(file, removed, added);
    assert.equal(protectedPath(file, { patch }), domain, file);
    assert.equal(readFiles([file], { patch }).floor, "T3", file);
  }
  // The same files restyled keep no floor: nothing the screen does changed.
  const restyle = diff("src/screens/LoginScreen.tsx", ["  <Button style={styles.small} onPress={submit}>Sign in</Button>"], ["  <Button style={styles.large} onPress={submit}>Sign in</Button>"]);
  assert.equal(protectedPath("src/screens/LoginScreen.tsx", { patch: restyle }), null);
  assert.equal(readFiles(["src/screens/LoginScreen.tsx"], { patch: restyle }).floor, null);
  // A sign-in file named in camel case outside a screens folder is sign-in logic.
  assert.equal(protectedPath("src/SignInManager.ts"), "authentication");
  assert.equal(protectedPath("app/lib/CheckOutService.kt"), "payments");
});

test("what the files are decides the reading when nothing protected is touched", () => {
  assert.equal(readFiles(["README.md", "docs/guide.md"]).tier, "T0");
  assert.equal(readFiles(["src/app.test.ts", "tests/fixtures/data.json"]).tier, "T0");
  assert.equal(readFiles(["src/styles/theme.css", "public/logo.svg"]).tier, "T0");
  // Text a model reads as instructions is behaviour, not docs.
  assert.equal(readFiles(["skills/writer/SKILL.md"]).tier, "T1");
  assert.equal(readFiles(["src/export/summary.ts"]).tier, "T1");
  assert.equal(readFiles([{ path: "src/routes/reports.ts", status: "A" }]).tier, "T2");
  assert.equal(readFiles(["src/server.ts"], { patch: "+++ b/src/server.ts\n+app.post('/reports', handler)\n" }).tier, "T2");
  const migration = "db/migrations/0042_due_date.sql";
  assert.equal(readFiles([migration], { patch: `+++ b/${migration}\n+ALTER TABLE tasks ADD COLUMN due_date date;\n` }).tier, "T2");
  assert.equal(readFiles([migration], { patch: `+++ b/${migration}\n+DROP TABLE legacy_orders;\n` }).tier, "T3");
  // A migration whose diff was not read keeps the higher care.
  assert.equal(readFiles([migration]).tier, "T3");
  const bump = "+++ b/package.json\n-    \"react-navigation\": \"^6.1.0\",\n+    \"react-navigation\": \"^7.0.0\",\n";
  assert.equal(readFiles(["package.json"], { patch: bump }).tier, "T3");
});

test("the protected floor holds whatever the other readers say", () => {
  const touchesAuth = classifyChange({ request: "Make the login button bigger", files: ["src/auth/session.ts"] });
  assert.equal(touchesAuth.tier, "T3");
  assert.equal(touchesAuth.floor, "T3");
  const wordsOnly = classifyChange({ route: route("Make the login button bigger"), files: ["src/components/LoginButton.tsx"], raiseTo: "T0" });
  assert.ok(rank(wordsOnly.tier) <= rank("T1"), wordsOnly.tier);
  // A second reader may raise, never lower.
  assert.equal(classifyChange({ route: route("Add a due date field to tasks"), raiseTo: "T0" }).tier, "T2");
  assert.equal(classifyChange({ route: route("Fix the off-by-one in the export summary"), raiseTo: "T3" }).tier, "T3");
});

test("promotion: a fix that adds behaviour is T2", () => {
  const fix = classifyChange({ route: route("Fix the off-by-one in the export summary"), files: ["src/export/summary.ts"] });
  assert.equal(fix.tier, "T1");
  const promoted = classifyChange({ route: route("Fix the off-by-one in the export summary"), files: ["src/export/summary.ts"], addsBehaviour: true });
  assert.equal(promoted.tier, "T2");
  assert.equal(promoted.promoted, true);
  assert.equal(promoted.walk, "short");
  assert.equal(tierOf("Fix the export and add a setting to choose CSV or Excel"), "T2");
});

test("a reading from the depth alone is marked, and the files may raise it but never lower it", () => {
  // "Test expectation raised" matches no rule, so its reading is only its depth.
  const decision = route("Raise the test expectation to the shipped watch version");
  assert.equal(decision.review_tier.from_depth, true);
  assert.equal(classifyChange({ route: decision, files: ["test/watch-manifest.test.ts"] }).tier, decision.review_tier.tier);
  assert.equal(classifyChange({ route: decision, files: [{ path: "src/routes/watch.ts", status: "A" }] }).tier, "T2");
});

test("REVIEW.md triggers raise the tier: by path, by words, and to the tier a line names", () => {
  const triggers = parseReviewTriggers([
    "# Review rules",
    "",
    "## Triggers",
    "- Device lock screen, overlay or another app's screen → real press on an emulator or device → locked press refused (T3)",
    "- New or changed queue → each item retriable and deletable independently → stuck queue item",
    "- `src/leaderboard/**` → check ranks against the stored scores → wrong rank shown",
    "Plain prose with an arrow → is not a trigger line",
  ].join("\n"));
  assert.equal(triggers.length, 3);
  assert.equal(triggers[0].tier, "T3");
  const byWords = matchTriggers(triggers, { text: "Show an overlay when the timer ends" });
  assert.deepEqual(byWords.map((trigger) => trigger.asks), ["T3"]);
  const byPath = classifyChange({ files: ["src/leaderboard/Rank.tsx"], triggers });
  assert.equal(byPath.tier, "T2");
  assert.equal(byPath.triggers.length, 1);
  assert.equal(classifyChange({ route: route("Change the queue worker's retry delay"), triggers }).tier, "T2");
  assert.equal(classifyChange({ files: ["README.md"], triggers }).tier, "T0");
});

test("reviewers follow the tier, and the verifier is never the one the cap cuts", () => {
  assert.deepEqual(planAgents({ depth: "QUICK", tier: "T0" }).agents, []);
  assert.deepEqual(planAgents({ depth: "QUICK", tier: "T1" }).agents.map((agent) => agent.role), ["reviewer"]);
  const t2 = planAgents({ depth: "FOCUSED", tier: "T2" }).agents;
  assert.ok(t2.some((agent) => agent.role === "reviewer" && agent.model === "opus"));
  assert.ok(!t2.some((agent) => agent.role === "independent-verifier"));
  const t3 = planAgents({ depth: "CRITICAL", tier: "T3", task: { scouts: 9, builders: 9, reviewers: 9 } }).agents;
  assert.ok(t3.length <= 6);
  assert.equal(t3.at(-1).role, "independent-verifier");
  // A QUICK change on a protected path still gets the verifier.
  assert.ok(planAgents({ depth: "QUICK", tier: "T3" }).agents.some((agent) => agent.role === "independent-verifier"));
});

test("maxTier ignores what is not a tier", () => {
  assert.equal(maxTier(null, "T1", undefined, "T0", "CRITICAL"), "T1");
  assert.equal(maxTier(), null);
});
