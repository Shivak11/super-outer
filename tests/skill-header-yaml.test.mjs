import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Claude Code reads a skill header leniently, but strict YAML readers such as the
// skills.sh installer (`npx skills add`) drop a skill whose header does not parse.
// In a plain YAML value, ": " starts a nested mapping and " #" starts a comment, so
// either one inside an unquoted value breaks the header for those readers.
const unquotedValueProblems = (header) =>
  header
    .split("\n")
    .map((line) => line.match(/^([A-Za-z0-9_-]+):[ \t]+(.*)$/))
    .filter((match) => match && !/^["'|>]/.test(match[2]))
    .filter(([, , value]) => /:\s/.test(value) || /\s#/.test(value) || value.endsWith(":"))
    .map(([, key]) => key);

const skillFiles = () =>
  execFileSync("git", ["ls-files", "-z", "*SKILL.md"], { cwd: ROOT, encoding: "utf8" })
    .split("\0")
    .filter(Boolean);

test("the check flags an unquoted colon and accepts a quoted one", () => {
  assert.deepEqual(unquotedValueProblems("name: a\ndescription: Shows one flow to a developer: a column per system."), ["description"]);
  assert.deepEqual(unquotedValueProblems('name: a\ndescription: "Shows one flow to a developer: a column per system."'), []);
  assert.deepEqual(unquotedValueProblems("name: a\ndescription: Shows one flow, with a column per system."), []);
});

test("every shipped skill header is valid YAML for strict readers such as skills.sh", () => {
  const files = skillFiles();
  assert.ok(files.length > 0, "no SKILL.md files were found, so the check would prove nothing");
  const broken = [];
  for (const file of files) {
    const text = fs.readFileSync(path.join(ROOT, file), "utf8");
    const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!match) continue;
    for (const key of unquotedValueProblems(match[1])) broken.push(`${file} (${key})`);
  }
  assert.deepEqual(broken, [], `Quote these header values or remove ": " and " #" from them: ${broken.join(", ")}`);
});
