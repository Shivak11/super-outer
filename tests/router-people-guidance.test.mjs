// 7.3.0: one set of people, drawn from real voices, used from discovery to
// testing. These rules live in skill text and references, so they hold in
// Codex before its hooks are reviewed. See docs/plans/super-outer-v7.3-people.md.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");
const flat = (text) => text.replace(/\s+/g, " ");
const section = (text, heading) => {
  const start = text.indexOf(`\n## ${heading}\n`);
  assert.ok(start !== -1, `section "${heading}" exists`);
  const next = text.indexOf("\n## ", start + 1);
  return text.slice(start, next === -1 ? undefined : next);
};
const PEOPLE = "skills/super-outer/references/people.md";
const CABINET = "skills/test-with-a-user-cabinet";

test("the people reference exists, is linked from the router skill, has a contents list and uses no dash characters", () => {
  const people = read(PEOPLE);
  assert.match(people, /^Contents:$/m);
  assert.equal(/[\u2014\u2013]/.test(people), false, "people.md uses a dash character");
  assert.ok(read("skills/super-outer/SKILL.md").includes("](references/people.md)"), "SKILL.md links the people reference");
  for (const [, target] of people.matchAll(/\]\(([^)#\s]+)(?:#[^)\s]*)?\)/g)) {
    assert.ok(fs.existsSync(path.resolve(root, path.dirname(PEOPLE), target)), `people.md links ${target}`);
  }
});

test("the record's folder holds the five files, and people.md opens with a version line", () => {
  const folder = flat(section(read(PEOPLE), "The folder"));
  assert.match(folder, /`\.engineering\/super-outer\/people\/`/);
  for (const file of ["people.md", "voices.md", "gaps.md", "discovery.md", "first-contact.md"]) {
    assert.ok(folder.includes(`\`${file}\``), `the folder names ${file}`);
  }
  assert.match(folder, /four to seven person cards\. Its first line under the title is the version line, `Version: <N>, <YYYY-MM-DD>`/);
  const cards = flat(section(read(PEOPLE), "The person cards"));
  for (const field of [
    "how many voices back it, and from which platforms",
    "what they use today, and the words they use for the problem",
    "what they are trying to get done",
    "what annoyed them in tools they tried, and what made them switch or quit",
    "where they spend time online, named as communities and platforms (a subreddit, a kind of group, a platform), never an individual creator or channel owner, and how they find new tools",
    "what would make them leave in the first minute",
  ]) assert.ok(cards.includes(field), `a card says ${field}`);
  assert.match(cards, /fewer than ten voices, or on voices from one platform only, is marked `thin`/);
});

test("stages 1 to 3 run by default for a new product, a new kind of system, an overhaul or a new main surface, with no spend cap", () => {
  const when = flat(section(read(PEOPLE), "When it runs"));
  assert.match(when, /\| New product, new kind of system, overhaul, or new main surface \| Stages 1 to 3 run by default, before the product brief's interview, the journey map and any design research\. Do not ask whether to run them\. A record under 90 days old is reused, including for a new main surface, unless the surface reaches a new group of people \|/);
  assert.match(when, /A new main surface is a screen people will spend most of their time on, or the first screen a new group of people meets\./);
  assert.match(when, /\| Feature inside an existing product \| Reuse the existing cards, and gather again when they are older than 90 days or the feature reaches a group no card describes\. With no record, run gather only when the feature reaches people the product has not served \|/);
  assert.match(when, /\| Small fix, backend change or replacement \| Never runs\./);
  assert.match(when, /\| A tool only the owner uses \| No record \|/);
  assert.match(when, /The cabinet skill's gather mode runs stages 1 and 2, and its first contact mode runs stage 3/);
  assert.doesNotMatch(when, /run stages 1 and 3/);
  const gather = flat(section(read(PEOPLE), "Stage 1. Gather the voices"));
  assert.match(gather, /\*\*The owner's own data first\.\*\*/);
  assert.ok(gather.indexOf("own data first") < gather.indexOf("with Parallel") && gather.indexOf("with Parallel") < gather.indexOf("with ScrapeCreators"), "own data, then Parallel, then ScrapeCreators");
  assert.match(gather, /Parallel's web search, with `site:` filters such as `site:reddit\.com`/);
  assert.match(gather, /its fetch to read a page, and its find-all for lists/);
  assert.doesNotMatch(gather, /Reddit discussions route/);
  // Replay finding: the fallback when ScrapeCreators cannot be called.
  assert.match(gather, /When ScrapeCreators cannot be called, because no key is set or the session has no tool for it, fetch the same public pages with Parallel's fetch and name the gap in `gaps\.md`\./);
  assert.match(gather, /needs `SCRAPECREATORS_API_KEY`, which the owner sets\. The agent never asks for the key or handles it\./);
  // Replay finding: what counts as a voice.
  assert.match(gather, /A voice is one person's own post, comment or review about their own experience\./);
  assert.match(gather, /Leave out vendor posts and self-promotion, cross-posts of the same text, and clusters of five-star reviews posted on the same day\./);
  assert.match(gather, /Count voices from the target region separately, and mark a card whose voices come mostly from outside the target region as `outside region`/);
  // Ruling 5: too few voices.
  assert.match(gather, /Stage 1 writes cards only when it has at least 15 voices from at least two sources, such as two platforms, or one platform and the owner's own data\. With fewer,/);
  assert.match(gather, /it writes no cards and writes `gaps\.md`\. The journey map's people are used in their place, marked `assumed`, and every later stage says that the cards are missing\./);
  assert.match(gather, /`scrapecreators-api` skill or its MCP tools/);
  assert.match(gather, /There is no spend cap on a round\. The report to the owner names the credits and calls used in one line/);
  assert.match(gather, /name it in `gaps\.md` and continue with the rest/);
  assert.doesNotMatch(flat(read(PEOPLE)), /spend cap of|credits at most|cap of \d+/i);
});

test("cards are composites, queries never name the owner's product, and cards never move between repositories", () => {
  const people = flat(read(PEOPLE));
  assert.match(people, /Each card is a composite built from many voices, never one real individual\./);
  assert.match(people, /No handle, real name, photo, employer or other personal detail of a real person appears in a card or in any file other than `voices\.md`\./);
  assert.match(people, /Queries name the kind of product and the audience, [^.]*never the owner's unreleased product/);
  assert.match(flat(section(read(PEOPLE), "Cards stay in their repository")), /Cards never move between repositories\./);
  assert.match(flat(section(read(PEOPLE), "Versions and citations")), /Every stage cites the cards and the version it used in one form, `card <n>, people v<N>`/);
});

test("voices.md is always kept outside the repository, with the path recorded in the tilde form", () => {
  const ledger = flat(section(read(PEOPLE), "Where voices.md is kept"));
  assert.match(ledger, /`voices\.md` is always written outside the product's repository, at `~\/\.local\/share\/super-outer\/people\/<owner>-<repo>\/voices\.md`/);
  assert.match(ledger, /For a repository with no remote, use the folder name in place of `<owner>-<repo>`\./);
  assert.match(ledger, /Record that path in `people\.md` under the version line, written with `~` and never expanded/);
  for (const text of [flat(read(PEOPLE)), flat(read(`${CABINET}/SKILL.md`)), read(`${CABINET}/evals/evals.json`)]) {
    assert.doesNotMatch(text, /visibility|whether the product's repository is public|people\/voices\.md`/);
  }
  assert.match(flat(section(read(`${CABINET}/SKILL.md`), "Gather mode")), /`voices\.md` at `~\/\.local\/share\/super-outer\/people\/<owner>-<repo>\/voices\.md`/);
});

test("every citation of the record takes the one form card <n>, people v<N>", () => {
  const files = [
    PEOPLE,
    "skills/super-outer/references/design-research.md",
    "skills/super-outer/references/product-intent.md",
    "skills/super-outer/references/journey-map.md",
    "skills/super-outer/references/product-brief.md",
    `${CABINET}/SKILL.md`,
    `${CABINET}/references/cabinet-design.md`,
    `${CABINET}/references/report.md`,
  ];
  let seen = 0;
  for (const file of files) {
    const text = flat(read(file));
    for (const match of text.matchAll(/people v(?:\d+|<N>)/g)) {
      seen += 1;
      const before = text.slice(Math.max(0, match.index - 24), match.index);
      assert.match(before, /cards? (?:\d+|<n>)(?: and \d+)?, $/, `${file}: "${before}${match[0]}"`);
    }
  }
  assert.ok(seen >= 8, `only ${seen} citations were found`);
  assert.match(flat(section(read("skills/super-outer/references/design-research.md"), "1. People and critical journeys")), /`\[P1\] First-time team lead \(card 2, people v3\)`/);
  assert.match(read("skills/super-outer/references/product-intent.md"), /People and journeys \(cards 1 and 2, people v3\):/);
});

test("first contact narrates the four things and keeps disagreements, and discovery feeds the brief", () => {
  const contact = flat(section(read(PEOPLE), "Stage 3. First contact"));
  for (const thing of [
    "what they expect to see in the first seconds, and which app this reminds them of",
    "the one thing they try first",
    "what would make them close it in the first minute",
    "what would bring them back tomorrow",
  ]) assert.ok(contact.includes(thing), `first contact asks ${thing}`);
  assert.match(contact, /keeps disagreements visible/);
  // Replay findings: the reminds-you-of question comes before the card's tools, and existing users arrive inside the app.
  assert.match(contact, /asked which app this reminds them of before they are shown the tools on their card/);
  assert.match(contact, /described by the kind of thing it is and what it is for, without the brief's feature list/);
  assert.match(contact, /a new tab or surface inside an existing product has the arrival path "already a user, meets it in the app"/);
  assert.match(contact, /nobody opens the product/);
  const discovery = flat(section(read(PEOPLE), "Stage 2. Product discovery"));
  assert.match(discovery, /which group feels the problem most, as the first group to build for/);
  assert.match(discovery, /named as communities and platforms \(a subreddit, a kind of group, a platform\), never an individual creator or channel owner/);
  assert.match(discovery, /each a short phrase of at most eight words/);
  // Replay finding: a relative age is recorded against the date it was read.
  assert.match(flat(section(read(PEOPLE), "The folder")), /recorded as "about N months before <date read>"/);
  assert.match(flat(section(read(PEOPLE), "Stage 6. After launch")), /Mark a card that no real user resembles\./);
});

test("the cabinet skill names the gather and first-contact modes and triggers on finding people", () => {
  const skill = read(`${CABINET}/SKILL.md`);
  const description = JSON.parse(/^description:\s*(.+)$/m.exec(skill)[1]);
  assert.ok(description.startsWith("Tests software with a cabinet of simulated users and finds the people a product is for from real public voices."), description.slice(0, 120));
  assert.ok(description.indexOf("find personas") < 300, "the trigger words come early");
  for (const words of ["find personas", "who are the users", "product discovery", "first contact"]) {
    assert.ok(description.includes(words), `the description triggers on ${words}`);
  }
  assert.ok(description.length <= 1024, "the description fits the 1,024-character limit");
  const modes = flat(section(skill, "Three modes"));
  assert.match(modes, /\*\*Gather\*\* builds the record/);
  assert.match(modes, /\*\*First contact\*\* has each person in the record say what they expect when they arrive/);
  assert.match(modes, /the safety rule applies to testing only/);
  assert.ok(skill.includes("\n## Gather mode\n") && skill.includes("\n## First contact mode\n"), "both modes have their own section");
  assert.ok(skill.includes("](../super-outer/references/people.md)"), "the cabinet links the people reference");
  assert.match(flat(section(skill, "First contact mode")), /Write `\.engineering\/super-outer\/people\/first-contact\.md`/);
  assert.match(flat(section(skill, "First contact mode")), /When gather wrote no cards, use the journey map's people, marked `assumed`, and say that the cards are missing\./);
  const gatherMode = flat(section(skill, "Gather mode"));
  assert.match(gatherMode, /Never for a small fix, a backend change or a replacement\./);
  assert.match(gatherMode, /at least 15 voices from at least two sources/);
  assert.match(gatherMode, /web search with `site:` filters such as `site:reddit\.com`, its fetch and its find-all/);
  assert.match(gatherMode, /When ScrapeCreators cannot be called, fetch the same public pages with Parallel's fetch and name the gap in `gaps\.md`/);
});

test("testing seats the cards first, adds at most two invented people for a gap, and checks each report against first contact", () => {
  const skill = flat(read(`${CABINET}/SKILL.md`));
  assert.match(skill, /the cabinet is its cards: one person per card, plus at most two invented people, added only to fill a gap in the spread/);
  assert.match(skill, /check each person's report against what that person expected there/);
  const design = flat(section(read(`${CABINET}/references/cabinet-design.md`), "Choosing people from the record"));
  assert.match(design, /add at most two invented people to fill it, each marked `invented`/);
  assert.match(design, /Every user group gets at least one tester: when no card covers a group, an invented person fills it\./);
  assert.match(design, /The cabinet never exceeds seven\./);
  assert.match(design, /takes the seat of the card with the fewest voices, and the report names the card left out/);
  assert.match(design, /Beside each person, write the card they come from as `card <n>, people v<N>`/);
  assert.match(skill, /Every user group gets at least one tester, and the cabinet never exceeds seven\./);
  const brief = read(`${CABINET}/references/persona-brief.md`);
  assert.ok(brief.includes("\n## The brief for a first-contact narration\n"));
  assert.match(flat(brief), /Never add their first-contact expectations; the report checks those afterwards\./);
  const contactBrief = flat(section(brief, "The brief for a first-contact narration"));
  const partOne = contactBrief.indexOf("Part one");
  const partTwo = contactBrief.indexOf("Part two");
  assert.ok(partOne !== -1 && partTwo > partOne, "the first-contact brief has two parts, in order");
  const remindsAt = contactBrief.indexOf("which app it reminds you of");
  const toolsAt = contactBrief.indexOf("Today you use [the tools on the card]");
  assert.ok(remindsAt !== -1 && toolsAt !== -1 && remindsAt < partTwo && toolsAt > partTwo, "the reminds-you-of question is asked before the card's tools are shown");
  assert.match(contactBrief, /\[the kind of thing it is and what it is for, without the brief's feature list\]/);
  assert.match(contactBrief, /Send part two as a follow-up message to the same agent once it has answered part one/);
  const evals = JSON.parse(read(`${CABINET}/evals/evals.json`)).evals.map((one) => one.name);
  assert.ok(evals.includes("gather-builds-the-people-record") && evals.includes("first-contact-narrates-from-the-cards"));
});

test("the brief, the journey map, design research and the intake card draw on the record", () => {
  const refs = "skills/super-outer/references";
  assert.match(flat(read(`${refs}/product-brief.md`)), /the "Who uses it" row and the most common action are drafted from them/);
  assert.match(flat(section(read(`${refs}/journey-map.md`), "The people")), /Draft phases 1 to 3 \(finds it, signs up, first use\) from each card's channels and from `first-contact\.md`/);
  const research = flat(section(read(`${refs}/design-research.md`), "1. People and critical journeys"));
  assert.match(research, /Each `\[P1\]` entry names the card it comes from and the record's version/);
  assert.match(research, /the critical journeys from its `discovery\.md` and `first-contact\.md`/);
  assert.match(flat(section(read(`${refs}/product-intent.md`), "The intake card")), /this line names the record's version and the cards it draws on/);
});
