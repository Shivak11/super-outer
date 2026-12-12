// Reading the project's lessons file: its shape, its checks and the kit's own lessons.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkLessonFiles, checkLessons, KIT_LESSONS, LIMIT, parseLessons } from "../src/lessons.mjs";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { cpuMs } from "./helpers/cpu-time.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

// 6.5: learning from mistakes, a finish line for all work, the experiment
// track, standing answers and the look after release
// (docs/plans/super-outer-v6.5-frontier-engineering.md).

const CLI = path.resolve("bin/super-outer.mjs");
const temp = (prefix) => tempDir(prefix);
const write = (root, file, text) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};

// ---------------------------------------------------------------- lessons

const LESSON = `## Tokens in request URLs

- Learned: 22 October 2026, Personal Agent.
- Trigger: a project calls an API that puts a secret in the URL
  and someone proposes request tracing.
- What goes wrong: the trace stores the secret.
- What to do: redact the URL before tracing is switched on.
`;

test("a lesson is read with its continuation lines", () => {
  const [lesson] = parseLessons(`# Lessons\n\n${LESSON}`);
  assert.equal(lesson.heading, "Tokens in request URLs");
  assert.equal(lesson.fields.Trigger, "a project calls an API that puts a secret in the URL and someone proposes request tracing.");
  assert.deepEqual(checkLessons(LESSON), { count: 1, over_limit: false, malformed: [], duplicates: [], retirable: [] });
});

test("a lesson missing a line, a repeated trigger and a retire line are each listed", () => {
  const text = [
    LESSON,
    "## No action\n\n- Learned: 1 November 2026, X.\n- Trigger: something else happens\n- What goes wrong: it breaks.\n",
    LESSON.replace("Tokens in request URLs", "The same trigger again"),
    "## A workaround\n\n- Learned: 2 November 2026, X.\n- Trigger: a hidden pane\n- What goes wrong: animations stall.\n- What to do: check the pane.\n- Assumption: panes pause when hidden.\n",
    "## A retirable workaround\n\n- Learned: 2 November 2026, X.\n- Trigger: a slow server\n- What goes wrong: stale file.\n- What to do: fetch it again.\n- Assumption: the server lags.\n- Retire when: the served file matches the disk.\n",
  ].join("\n");
  const result = checkLessons(text);
  assert.equal(result.count, 5);
  assert.deepEqual(result.malformed.map((item) => [item.heading, item.missing]), [["No action", ["What to do"]], ["A workaround", ["Retire when"]]]);
  assert.deepEqual(result.duplicates.map((item) => [item.heading, item.on]), [["The same trigger again", "trigger"]]);
  assert.deepEqual(result.retirable.map((item) => item.heading), ["A retirable workaround"]);
});

test("a heading inside a code fence is not a lesson, and a long file is flagged", () => {
  assert.equal(parseLessons("```markdown\n## <heading>\n```\n").length, 0);
  const many = Array.from({ length: LIMIT + 1 }, (_, i) => LESSON.replace("Tokens in request URLs", `Lesson ${i}`).replace("puts a secret", `puts secret ${i}`)).join("\n");
  assert.equal(checkLessons(many).over_limit, true);
});

test("lessons titled in another script are not read as one, and a very long field is read in linear time", () => {
  const hindi = (title, trigger) => `## ${title}\n\n- Learned: 1 November 2026, X.\n- Trigger: ${trigger}\n- What goes wrong: it breaks.\n- What to do: check it.\n`;
  assert.deepEqual(checkLessons(`${hindi("भुगतान दो बार", "एक ही अनुरोध दो बार आता है")}\n${hindi("लॉगिन विफल", "पासवर्ड बदलने के बाद")}`).duplicates, []);
  const long = `## Long\n\n- Learned: today.\n- Trigger: t\n${"  more words on a continuation line\n".repeat(12000)}- What goes wrong: w\n- What to do: d\n`;
  let malformed;
  const took = cpuMs(() => { malformed = checkLessons(long).malformed; });
  assert.equal(malformed.length, 0);
  assert.ok(took < 2000, "a 400 KB field took too long");
});

test("the kit's own lessons follow the shape", () => {
  const result = checkLessons(fs.readFileSync(KIT_LESSONS, "utf8"));
  assert.ok(result.count >= 6);
  assert.deepEqual(result.malformed, []);
  assert.deepEqual(result.duplicates, []);
});

test("lessons check reads the project's file and exits 1 on a malformed lesson", () => {
  const root = temp("so-lessons-");
  const run = () => spawnSync(process.execPath, [CLI, "lessons", "check", root], { encoding: "utf8", env: isolatedEnv() });
  let out = run();
  assert.equal(out.status, 0, out.stderr);
  assert.equal(JSON.parse(out.stdout).files.find((file) => file.scope === "project").present, false);
  write(root, ".engineering/super-outer/lessons.md", "## Broken\n\n- Learned: today.\n");
  out = run();
  assert.equal(out.status, 1);
  const result = JSON.parse(out.stdout);
  assert.equal(result.valid, false);
  assert.match(result.summary, /1 missing a line/);
  assert.equal(checkLessonFiles(root).files[1].malformed[0].heading, "Broken");
});
