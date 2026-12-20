import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

// A misuse row passes when the product stops the attempt, never when it works.
test("finished-product walk: a misuse row passes only when the attempt is stopped, in every copy", () => {
  for (const file of [
    "skills/super-outer/references/experience-review.md",
    "agents/experience-reviewer.md",
    ".codex/agents/experience-reviewer.toml",
    "adapters/codex/agents/experience-reviewer.toml",
  ]) {
    const text = readFileSync(path.resolve(file), "utf8");
    assert.match(text, /passes when the product stops the attempt as the row says, and fails when\s+the attempt works/, file);
    assert.match(text, /only in the named test environment, against test accounts/, file);
    assert.match(text, /never raise the volume to reach the\s+block/, file);
    assert.match(text, /the name of the test environment the walk runs in/, file);
    assert.match(text, /A launch row is a row\s+whose "When" starts with `Launch`/, file);
  }
  // The reference carries the rule the agent copies already had.
  assert.match(
    readFileSync(path.resolve("skills/super-outer/references/experience-review.md"), "utf8"),
    /A step that would send a real message, take a real payment, or create or\s+delete records in a real outside service is not performed/,
  );
});
import { fileURLToPath } from "node:url";

// 6.6.0 adds the finished-product walk: the launch rows of the journey map are
// performed again on the built product, in three states, and marked per row.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => readFileSync(path.join(root, relative), "utf8");
const CLAUDE_ROLE = "agents/experience-reviewer.md";
const CODEX_ROLE = ".codex/agents/experience-reviewer.toml";

const section = (text, heading) => {
  const start = text.indexOf(`\n## ${heading}\n`);
  assert.ok(start >= 0, `has a "${heading}" section`);
  const next = text.indexOf("\n## ", start + 1);
  return text.slice(start, next < 0 ? text.length : next);
};

const claudeBody = () => {
  const match = read(CLAUDE_ROLE).match(/^---\n[\s\S]*?\n---\n\n([\s\S]*?)\s*$/);
  assert.ok(match, "Claude role has frontmatter and a body");
  return match[1];
};
const codexBody = () => {
  const match = read(CODEX_ROLE).match(/developer_instructions = '''\n([\s\S]*?)\n'''\s*$/);
  assert.ok(match, "Codex role has literal developer_instructions");
  return match[1];
};

test("walk: both agent copies name the journey map rows and the three states", () => {
  const claude = claudeBody();
  assert.equal(codexBody(), claude, "the Codex copy carries the same instructions");
  for (const [host, body] of [["Claude Code", claude], ["Codex", codexBody()]]) {
    // 1.1.0 added the walk; 1.2.0 (7.2) added the familiarity and sources checks.
    assert.match(body, /Role contract version: `1\.2\.0`/, host);
    assert.match(body, /journey map/, host);
    assert.match(body, /finished-product walk/, host);
    assert.match(body, /each table's header row starts `\| Phase for`/, host);
    assert.match(body, /A launch row is a row\s+whose "When" starts with `Launch`/, host);
    assert.match(body, /Perform each launch row for each person in the map/, host);
    assert.match(body, /Walk each launch row in three states/, host);
    assert.match(body, /^1\. a new account;$/m, host);
    assert.match(body, /^2\. an account that already holds data;$/m, host);
    assert.match(body, /^3\. after the break that the row names under "where they could get stuck, or\s+what could break"/m, host);
    assert.match(body, /the third state is an interruption/, host);
    assert.match(body, /"what they can do here, and how they can tell"\s+on the rendered screen/, host);
    assert.match(body, /marks each launch row for\s+each person `PASS`, `FAIL` or `UNPROVED`/, host);
    assert.match(body, /A failed launch row makes the verdict `FAIL`/, host);
    assert.match(body, /A launch row that could not be performed, with nothing failed, leaves the\s+verdict `UNPROVED`/, host);
    assert.match(body, /read-only/, host);
    assert.match(body, /Do not edit, create or delete\s+repository files/, host);
  }
  assert.match(read(CLAUDE_ROLE), /^tools: Read, Grep, Glob, Bash$/m, "the reviewer holds no writing tool");
});
