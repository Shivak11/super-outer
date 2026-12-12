import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";

// 6.6.0: before the story walk, Super-outer maps every person's journey from
// finding the product to leaving it, and asks the owner phase by phase.
const skillDir = path.resolve("skills", "super-outer");
const refs = path.join(skillDir, "references");
const read = (...parts) => readFileSync(path.join(skillDir, ...parts), "utf8");
const map = () => read("references", "journey-map.md");
const count = (text, pattern) => (text.match(pattern) ?? []).length;

test("journey map: the reference exists, is linked from SKILL.md one level deep, and has a contents list", () => {
  assert.ok(existsSync(path.join(refs, "journey-map.md")), "references/journey-map.md");
  assert.ok(read("SKILL.md").includes("](references/journey-map.md)"), "SKILL.md links the reference");
  assert.match(map(), /^Contents:$/m);
  for (const [, target] of map().matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
    if (!/^https?:/.test(target)) assert.ok(existsSync(path.join(refs, target)), `link target ${target}`);
  }
});

test("journey map: the table starts with the text the hook looks for and has seven columns", () => {
  const text = map();
  const header = text.split("\n").find((line) => line.startsWith("| Phase for <name>"));
  assert.ok(header, "a header row starting | Phase for <name>");
  assert.equal(header.split("|").length - 2, 7, "seven columns");
  for (const column of [
    "What happens",
    "What they can do here, and how they can tell",
    "Where they could get stuck, or what could break",
    "Data it creates, and who can see it",
    "What the product needs",
    "When",
  ]) assert.ok(header.includes(column), column);
  for (const entry of ["`Launch`", "`Launch (question N)`", "`Later, when <measured signal>`", "`Does not apply: <reason>`"]) {
    assert.ok(text.includes(entry), `When entry ${entry}`);
  }
});

test("journey map: every failure library is opened by a phase or listed as having none", () => {
  const text = map();
  const libraries = readdirSync(path.join(refs, "archetypes")).filter((file) => file.endsWith(".json")).map((file) => file.slice(0, -5));
  assert.ok(libraries.length >= 18, `${libraries.length} libraries found`);
  for (const name of libraries) assert.ok(text.includes(`\`${name}\``), `${name} is named`);
  const section = text.slice(text.indexOf("## Each phase opens its failure library"));
  for (const [, name] of section.slice(0, section.indexOf("\n## ", 5)).matchAll(/`([a-z][a-z-]+[a-z])`/g)) {
    if (["now", "decide", "defer"].includes(name)) continue;
    assert.ok(libraries.includes(name), `${name} is a library file`);
  }
});

test("journey map: the brief holds the map, its lists and the facts the pack reads", () => {
  const brief = read("references", "product-brief.md");
  assert.ok(brief.includes("](journey-map.md)"));
  for (const heading of ["## People", "## Journey", "## Personal data", "## Who can do what", "## Launch list", "## Dependencies"]) {
    assert.ok(brief.includes(`\n${heading}\n`), `the brief template has ${heading}`);
  }
  for (const fact of [
    "| Accounts and sign-in |",
    "| Payments |",
    "| Uploads or recordings |",
    "| Sharing between people |",
    "| Messages the product sends |",
    "| AI features |",
    "| Outside companies that receive personal data |",
    "| Children use it |",
  ]) assert.ok(brief.includes(fact), fact);
});

test("journey map: the router skill stays inside its tested length", () => {
  assert.ok(count(read("SKILL.md"), /\n/g) <= 405, "SKILL.md did not grow past its limit");
});
