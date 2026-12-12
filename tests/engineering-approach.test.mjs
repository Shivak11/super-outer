import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const referencesDirectory = path.join(root, "skills", "super-outer", "references");
const stageFile = "engineering-approach.md";
const files = [stageFile, "engineering-approach-sources.md", "engineering-approach-examples.md"];
const read = (name) => fs.readFileSync(path.join(referencesDirectory, name), "utf8");

// Idioms that read as figures of speech here. Each pattern is unambiguous on
// its own; forms that are also literal (reach, land, spread, gate as a noun)
// are left to review. The prose rules come from the owner's working-style file and
// the 13 September 2026 idiom list.
const bannedPatterns = [
  { name: "em dash", pattern: /—/ },
  { name: "en dash", pattern: /–/ },
  { name: "fan out", pattern: /\bfan(?:s|ned|ning)?[- ]out\b/i },
  { name: "lens", pattern: /\blens(?:es)?\b/i },
  { name: "finish line", pattern: /\bfinish line\b/i },
  { name: "lives in", pattern: /\blives? in\b/i },
  { name: "stumble", pattern: /\bstumbl/i },
  { name: "survive", pattern: /\bsurviv/i },
  { name: "hand over", pattern: /\bhand(?:s|ed|ing)? over\b/i },
  { name: "look after", pattern: /\blook(?:s|ed|ing)? after\b/i },
  { name: "sits in", pattern: /\bsits? in\b/i },
  { name: "still stands", pattern: /\bstill stands\b/i },
  { name: "guardrail", pattern: /\bguardrails?\b/i },
  { name: "carried over", pattern: /\bcarried over\b/i },
  { name: "gate as a verb", pattern: /\b(?:gated|gating|gates the)\b/i },
  { name: "surface as a verb", pattern: /\bsurfac(?:es|ed|ing) (?:the|a|an|it)\b/i },
  { name: "not X, but Y", pattern: /\bnot [^.,;:\n]{1,40}, but\b/i },
  { name: "Not X. It is Y.", pattern: /\bNot [^.\n]{1,40}\. (?:It|This|That) is\b/ },
];

// Lines inside code fences and inside double quotes are exact quotations or
// commands, and they keep their wording.
function reviewableLines(text) {
  const lines = [];
  let inFence = false;
  text.split("\n").forEach((line, index) => {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      return;
    }
    if (inFence) return;
    const withoutQuotes = line.replace(/"[^"]*"/g, '""').replace(/`[^`]*`/g, "``");
    lines.push({ number: index + 1, text: withoutQuotes });
  });
  return lines;
}

function languageFailures(file, text) {
  const failures = [];
  for (const { number, text: line } of reviewableLines(text)) {
    for (const { name, pattern } of bannedPatterns) {
      if (pattern.test(line)) failures.push(`${file}:${number} ${name}: ${line.trim().slice(0, 100)}`);
    }
  }
  return failures;
}

// Relative Markdown links outside code fences, with any #fragment removed.
function brokenLinks(text, directory) {
  const broken = [];
  let inFence = false;
  for (const line of text.split("\n")) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    for (const [, target] of line.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("#")) continue;
      const file = decodeURIComponent(target.split("#")[0]);
      if (!fs.existsSync(path.resolve(directory, file))) broken.push(target);
    }
  }
  return broken;
}

test("the language check reports a dash and banned idioms, and leaves code and quotations alone", () => {
  const sample = [
    "The stage lives in the hook — and it is not a plan, but a guardrail.",
    "```",
    "a command — inside a code fence",
    "```",
    'A quotation keeps its wording: "it lives in the hook – as written".',
  ].join("\n");
  const failures = languageFailures("sample", sample);
  // Only the first line is reported: the code fence and the quotation are exempt.
  assert.deepEqual(failures.map((failure) => failure.split(" ")[0]), ["sample:1", "sample:1", "sample:1", "sample:1"]);
  for (const name of ["em dash", "lives in", "guardrail", "not X, but Y"]) {
    assert.ok(failures.some((failure) => failure.includes(` ${name}: `)), `the sample did not trigger ${name}`);
  }
});

test("the link check reports a link to a missing file", () => {
  const sample = "[present](engineering-approach.md), [absent](no-such-reference.md#part) and [web](https://example.com/x.md)";
  assert.deepEqual(brokenLinks(sample, referencesDirectory), ["no-such-reference.md#part"]);
});

test("every relative link in the three references resolves to an existing file", () => {
  let links = 0;
  for (const file of files) {
    const text = read(file);
    links += [...text.matchAll(/\]\(([^)\s]+)\)/g)].length;
    assert.deepEqual(brokenLinks(text, referencesDirectory), [], `${file} has a broken link`);
  }
  assert.ok(links >= 8, `expected the stage's links to its neighbours, found ${links}`);
});
