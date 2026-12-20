// 7.2.0: research before any design is drawn, the intake card, and the
// reason-and-switch rule for recommendations. These rules live in skill text
// and references, so they hold in Codex before its hooks are reviewed. See
// docs/plans/super-outer-v7.2-design-research.md.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const skillDir = path.join(root, "skills", "super-outer");
const read = (...parts) => fs.readFileSync(path.join(skillDir, ...parts), "utf8");
const flat = (text) => text.replace(/\s+/g, " ");
const section = (text, heading) => {
  const start = text.indexOf(`\n## ${heading}\n`);
  assert.ok(start !== -1, `section "${heading}" exists`);
  const next = text.indexOf("\n## ", start + 1);
  return text.slice(start, next === -1 ? undefined : next);
};

test("the design research reference exists, is linked from the skill, and uses no dash characters", () => {
  const research = read("references", "design-research.md");
  assert.equal(/[\u2014\u2013]/.test(research), false, "design-research.md uses a dash character");
  const skill = read("SKILL.md");
  assert.ok(skill.includes("](references/design-research.md)"), "SKILL.md links the research reference");
  assert.ok(skill.includes("](references/product-intent.md#the-intake-card)"), "SKILL.md links the intake card");
  assert.match(flat(skill), /when unsure whether a research stage applies, run it\./i);
});

test("people and three to five critical journeys come first, for every design job including a fix", () => {
  const research = flat(read("references", "design-research.md"));
  assert.match(research, /## 1\. People and critical journeys/);
  assert.match(research, /the three to five critical journeys that must work without anyone teaching them/);
  assert.match(research, /start a lesson, get unstuck in the middle of a lesson, and come back the next day and continue/);
  assert.match(research, /\| Fix to a screen whose look or layout the owner rejected \| All of it/);
  assert.match(research, /never a generic first visit, main task and next day/);
  const map = flat(section(read("references", "journey-map.md"), "When it runs"));
  assert.match(map, /\| Design job on an existing screen, even when the request reads as a fix/);
});

test("the kind of surface picks the sources, from a table of examples", () => {
  const research = read("references", "design-research.md");
  const kinds = section(research, "2. Kind of surface, host and sources");
  assert.match(flat(kinds), /The table holds examples, not a closed list\./);
  for (const kind of [
    "| A harness or agent workspace",
    "| An MCP app",
    "| A bot or app inside a messenger",
    "| A phone app or web product",
    "| A dashboard",
    "| A signed-out page, brand piece or poster, where the look is free",
    "| A film or video of a product",
  ]) {
    assert.ok(kinds.includes(kind), `the table names ${kind}`);
  }
  assert.match(kinds, /Vercel AI Elements/);
  assert.match(kinds, /The MCP Apps specification/);
});

test("StyleRef sets a look only where the look is free", () => {
  const kinds = section(read("references", "design-research.md"), "2. Kind of surface, host and sources");
  // StyleRef appears in exactly one row of the table: the one where the look is free.
  const rows = kinds.split("\n").filter((line) => line.startsWith("| ") && line.includes("StyleRef"));
  assert.equal(rows.length, 1);
  assert.match(rows[0], /where the look is free/);
  assert.match(flat(kinds), /StyleRef sets the look only where the look is free\./);
  assert.match(flat(kinds), /only the brand touches that host allows, such as a colour or a logo treatment, and never the layout or the components/);
});

test("research.md holds benchmarks, a checked library, the owner's references, familiar-first and a chain of reasons", () => {
  const research = flat(section(read("references", "design-research.md"), "3. Write research.md"));
  assert.match(research, /\.engineering\/super-outer\/design\/<surface>\/v<N>\/research\.md/);
  // A feature inside an existing product keeps its people, journeys and benchmarks in full.
  assert.match(research, /For a feature inside an existing product, keep parts 5 and 7 short/);
  assert.match(research, /\*\*Benchmarks per journey\.\*\* Three to five products/);
  assert.match(research, /Outside queries name the kind of product, never this product\./);
  assert.match(research, /and a runner-up, each checked against its current documentation that day/);
  assert.match(research, /a collection such as Raindrop, when its connector is callable/);
  // The lookup order for the last approved version, in the plan's order.
  assert.match(research, /the intent record, the product's `decisions\.md` when it keeps one, and the design package; earlier versions of the page or artifact and their git history; the taste store; then a search of this project's past sessions/);
  assert.match(research, /A part with no familiar pattern behind it is an invented interaction and is not drawn unless the owner asks for one\./);
  assert.match(research, /A recommendation without the chain is not shown to the owner\./);
  const unreachable = flat(section(read("references", "design-research.md"), "4. A source that cannot be reached"));
  assert.match(unreachable, /write one line in `research\.md` naming it and continue/);
});

test("the intake card has its five correctable lines, sits outside the allowance, and does not wait on a go-ahead", () => {
  const intent = read("references", "product-intent.md");
  const card = flat(section(intent, "The intake card"));
  for (const line of [
    /1\. \*\*Stage:\*\* talk it through, see directions, see a mock, or polish what exists\./,
    /2\. \*\*How far the change goes:\*\* words only, the look, the layout, or the whole flow\./,
    /3\. \*\*Starting point:\*\* the last version the owner approved, linked, or "nothing approved yet"\./,
    /4\. \*\*People and critical journeys,\*\* from the research\./,
    /5\. \*\*Kind of surface, host, and the apps it should feel like,\*\* shown as captured screens/,
  ]) {
    assert.match(card, line);
  }
  assert.match(card, /The card sits outside the question allowance/);
  assert.match(card, /show the card and continue in the same turn; the research still runs first/);
  // The card comes before the design questions.
  assert.ok(intent.indexOf("## The intake card") < intent.indexOf("## Ask the design questions that follow from intent"));
  // Step 6 of "Start from what already exists" now runs the research, not one benchmark question.
  assert.doesNotMatch(flat(intent), /one generic question: how do two or three/);
  assert.match(flat(section(intent, "Start from what already exists")), /6\. Run the \[design research\]\(design-research\.md\)/);
});

test("after a rejected round the intake card returns with drawn alternatives", () => {
  const rejection = flat(section(read("references", "product-intent.md"), "When the owner rejects a round"));
  assert.match(rejection, /shows the intake card again and asks which line was wrong, with drawn alternatives/);
  assert.match(rejection, /Never send another round with small changes/);
  assert.match(flat(read("references", "requirement-changes.md")), /product-intent\.md#when-the-owner-rejects-a-round/);
});

test("the look, the reference app and the journeys are owner questions, asked after research", () => {
  const kinds = flat(read("references", "decision-kinds.md"));
  assert.match(kinds, /Three interpretive choices on a design job always go to the owner: the look, the reference app it should feel like, and the critical journeys\./);
  const module = flat(read("modules", "product-ui-ux-motion.md"));
  assert.match(module, /Peer status: first-class, never default\./);
  assert.doesNotMatch(module, /generic visual-taste layer/);
  assert.match(module, /never import another company's taste/i);
  assert.match(module, /always owner questions, asked through the \[intake card\]/);
});

test("recommendations carry a reason, looks are drawn, and the Blind Pick note contract is spelled exactly", () => {
  const questions = read("references", "plain-english-questions.md");
  const reasons = flat(section(questions, "Reasons for recommendations"));
  assert.match(reasons, /carries its reason in one plain sentence of at most 20 words that names what the pick rests on/);
  assert.match(reasons, /says that it is the model's own default/);
  assert.match(reasons, /A choice of look or layout is drawn, never offered as words alone\./);
  assert.match(flat(questions), /The \[intake card\]\(product-intent\.md#the-intake-card\) and sheets of drawn options sit outside the allowance/);

  // Shared with optional/shva-status, which writes these lines: the openings must match word for word.
  const reveal = section(questions, "Reveal the pick and let the owner switch");
  for (const note of [
    '`Blind Pick: the owner chose your pick "<Y>".`',
    '`Blind Pick: the owner chose "<X>"; your hidden pick was "<Y>". Before acting on this answer, give your pick and its reason in one line and ask once whether to keep the owner\'s answer or switch.`',
    '`Blind Pick: the owner chose "<X>"; your hidden pick was "<Y>". The owner turned off the keep-or-switch question; go with the owner\'s answer.`',
  ]) {
    assert.ok(reveal.includes(note), `the reference spells ${note}`);
  }
  const rule = flat(reveal);
  assert.match(rule, /When the answer carries a `Blind Pick:` line, follow it\./);
  assert.match(rule, /When it carries none, as in Codex or without the strip, and the owner's answer differs from your recommended option or the owner typed their own answer, give your pick and its reason in one line and ask once whether to keep their answer or switch\./);
  assert.match(rule, /Never ask twice for one question\./);
  assert.match(rule, /Ask before any drawing or building that depends on the answer\./);
  assert.match(rule, /Record the final answer and whether the owner switched or kept it\./);
});

test("research.md travels with the package, and a switched or kept answer is recorded with owner provenance", () => {
  const pkg = read("references", "design-package.md");
  assert.match(flat(section(pkg, "Folder")), /`research\.md` from the \[design research\]/);
  assert.match(flat(section(pkg, "Research travels with the package")), /Every brief to the `design-prototyper` names its path, and the prototyper draws only from the sources it lists/);
  const answers = flat(section(pkg, "Recording the owner's answers"));
  assert.match(answers, /whether the owner switched to the recommendation or kept their own answer/);
  assert.match(answers, /`provenance` stays `owner`/);
});

test("the skill says when no route arrived, without naming Cursor", () => {
  const skill = flat(read("SKILL.md"));
  assert.match(skill, /If no route reached you for a typed request \(Codex before its hook review\), say so at the start of a design or build task, run `super-outer route --stdin` with the owner's words as `typed`/);
  assert.doesNotMatch(skill, /Cursor/);
});

// Plan step 9: the skill printed `kit taste record`, which is not a command on
// the owner's machine, so no showing under Super-outer was ever recorded. The
// skill now prints the full path; this runs it exactly as printed.
test("the showing-record command in the skill runs as printed", () => {
  const skill = read("SKILL.md");
  const printed = skill.match(/`(node <plugin root>\/harness-kit\/bin\/kit\.mjs taste record [^`]+)`/);
  assert.ok(printed, "SKILL.md prints the full kit command");
  const command = printed[1];
  assert.match(command, /--plugin super-outer --skill super-outer --situation '<json>' --artifact <path>$/);
  assert.match(flat(skill), /\(root: `\$\{CLAUDE_PLUGIN_ROOT\}` in Claude Code, two folders above this skill in Codex\); paths only, never content\./);
  // In Codex the plugin root is two folders above the skill folder.
  assert.equal(path.resolve(skillDir, "..", ".."), root);

  const work = tempDir("so-taste-record-");
  const home = path.join(work, "home");
  fs.mkdirSync(home);
  const artifact = path.join(work, "frame.png");
  fs.writeFileSync(artifact, "frame");
  // "<plugin root>" holds a space, so it is swapped for one word before the command is split into words.
  const words = command.replace("<plugin root>/", "PLUGIN_ROOT/").split(" ");
  const args = words.slice(1).map((word) => {
    if (word === "PLUGIN_ROOT/harness-kit/bin/kit.mjs") return path.join(root, "harness-kit", "bin", "kit.mjs");
    if (word === "'<json>'") return JSON.stringify({ product: "example", surface: "lesson", stage: "directions" });
    if (word === "<path>") return artifact;
    return word;
  });
  assert.equal(words[0], "node");
  const result = spawnSync(process.execPath, args, {
    cwd: work,
    encoding: "utf8",
    env: isolatedEnv({ HOME: home, HARNESS_KIT_TEST: "1", HARNESS_KIT_DATA_HOME: path.join(work, "kit-data"), HARNESS_KIT_CONFIG_HOME: path.join(work, "kit-config") }),
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /Recorded a showing for super-outer/);
});

test("the module does not call the look or hierarchy interpretive, and the research file quotes the owner in at most five words", () => {
  const module = flat(read("modules", "product-ui-ux-motion.md"));
  assert.doesNotMatch(module, /(?:hierarchy|look)[^.]*interpretive only after local evidence/);
  assert.match(module, /The look and hierarchy \(inside an existing product, the layout\), the reference app and the critical journeys of a design job are always owner questions/);
  const research = read("references", "design-research.md");
  const quotes = [...research.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  assert.ok(quotes.length > 0, "the file still holds its short quoted search words");
  assert.deepEqual(quotes.filter((quote) => quote.trim().split(/\s+/).length > 5), []);
});
