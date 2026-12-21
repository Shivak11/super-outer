// Opening the right plugin without being told (7.1). The hook tests start the
// real hook as Claude Code and Codex do, with a local server in place of
// OpenRouter. The calls use the hosts' own shapes.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { ROUTE_LINE } from "../src/doctor.mjs";
import { MAX_PROMPT_DEADLINE_MS } from "../src/hook-deadline.mjs";
import { buildPluginQuestions, EARLIER, pluginState, readPlugins } from "../src/jev/plugin-question.mjs";
import { checkDelivery, checkReply, choosePlugins, delivers, earlierRequests, openablePlugins, openedBy, openedByCommand, openedByMention, pluginOfSkill } from "../src/plugin-choice.mjs";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { json, startServer } from "./helpers/jev-server.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

const HOOK = path.resolve("hooks/super-outer-hook.mjs");
const folder = (t, prefix) => {
  const directory = tempDir(prefix);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
};
const runHook = (event, input, env) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [HOOK, event], { env, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  child.on("error", reject);
  child.on("close", (code) => (code === 0 ? resolve(JSON.parse(stdout || "{}")) : reject(new Error(stderr))));
  child.stdin.end(JSON.stringify({ hook_event_name: event, ...input }));
});

const isPluginCall = ({ body }) => Object.hasOwn(body.questions ?? {}, "super_writer");
/** A session in a repository, with the four plugins switched on and Jev giving `readings`. */
const session = async (t, { readings = {}, plugins = ["super-writer", "super-design", "shva"], fail = false, env: extra = {}, codex = false } = {}) => {
  const server = await startServer((request, response) => {
    if (fail) return json(response, 403, { error: "refused" });
    const answers = Object.fromEntries(Object.keys(request.body.questions).map((key) => [key, { type: "noul", noul: readings[key.replace("_", "-")] ?? 0.05 }]));
    if (!isPluginCall(request)) return json(response, 200, { answers: {} });
    return json(response, 200, { model: "typesafe/jev-1.16-20261216", answers, usage: { input_tokens: 500 } });
  });
  t.after(() => server.close());
  const root = folder(t, "so-plugin-repo-");
  fs.mkdirSync(path.join(root, ".git"));
  fs.writeFileSync(path.join(root, "app.js"), "// existing\n");
  const config = folder(t, "so-plugin-host-");
  fs.writeFileSync(path.join(config, "settings.json"), JSON.stringify({ enabledPlugins: Object.fromEntries(plugins.map((name) => [`${name}@market`, true])) }));
  fs.writeFileSync(path.join(config, "config.toml"), plugins.map((name) => `[plugins."${name}@market"]\nenabled = true\n`).join("\n"));
  const transcript = path.join(config, "transcript.jsonl");
  fs.writeFileSync(transcript, "");
  const data = folder(t, "so-plugin-data-");
  const env = isolatedEnv({
    SUPER_OUTER_PLUGIN_CHECK: "on", SUPER_OUTER_STATE_DIR: folder(t, "so-plugin-state-"), SUPER_OUTER_DATA_DIR: data,
    SUPER_OUTER_CONFIG_DIR: folder(t, "so-plugin-config-"), SUPER_OUTER_OPENROUTER_KEY: "test-only-key", SUPER_OUTER_JEV_ENDPOINT: server.url,
    SUPER_OUTER_HOOK_DEADLINE_MS: String(MAX_PROMPT_DEADLINE_MS), CLAUDE_CONFIG_DIR: config, CODEX_HOME: config, NO_COLOR: "1",
    ...(codex ? { SUPER_OUTER_CLIENT: "codex" } : {}), ...extra,
  }, { jev: "on" });
  const base = { session_id: "s1", cwd: root, transcript_path: transcript };
  return {
    root, server, data, env,
    types: (text) => runHook("UserPromptSubmit", { ...base, prompt: text }, env),
    says: (rows) => fs.writeFileSync(transcript, rows.map((row) => `${JSON.stringify(row)}\n`).join("")),
    calls: (tool_name, tool_input, more = {}) => runHook("PreToolUse", { ...base, tool_name, tool_input, ...more }, env),
    replies: (text, more = {}) => runHook("Stop", { ...base, last_assistant_message: text, ...more }, env),
    starts: (source) => runHook("SessionStart", { ...base, source }, env),
    pluginCalls: () => server.requests.filter(isPluginCall),
  };
};
const refused = (result) => result.hookSpecificOutput?.permissionDecision === "deny";
const context = (result) => result.hookSpecificOutput?.additionalContext ?? "";
const LONG = "word ".repeat(180);
const POST = "write a post about why managers avoid hard conversations";
const BUILD = "add a retry to the upload service and cover it with tests across the API and the app";

test("a piece of writing is stopped until super-writer is opened, then goes ahead", async (t) => {
  const s = await session(t, { readings: { "super-writer": 0.93 } });
  assert.match(context(await s.types(POST)), /needs super-writer:super-writer/);
  const save = () => s.calls("Write", { file_path: path.join(s.root, "post.md"), content: "x" });
  const first = await save();
  assert.ok(refused(first));
  assert.match(first.hookSpecificOutput.permissionDecisionReason, /super-writer:super-writer has not been opened/);
  assert.ok(!refused(await s.calls("Skill", { skill: "super-writer:super-writer" })));
  await s.types("make the opening shorter and say who it is for");
  assert.ok(!refused(await save()), "the opened skill still covers the next message");
});

test("a repeat of the same call goes ahead, so a wrong choice never traps the work", async (t) => {
  const s = await session(t, { readings: { "super-writer": 0.93 } });
  await s.types(POST);
  const save = () => s.calls("Write", { file_path: path.join(s.root, "post.md"), content: "x" });
  assert.ok(refused(await save()));
  await new Promise((resolve) => setTimeout(resolve, 1700));
  assert.ok(!refused(await save()));
});

test("software work is stopped at the code, the plan and the commit, also in warn-only mode", async (t) => {
  for (const [tool, input] of [
    ["Edit", (root) => ({ file_path: path.join(root, "app.js"), old_string: "a", new_string: "b" })],
    ["Write", (root) => ({ file_path: path.join(root, "docs", "plans", "retry.md"), content: "x" })],
    ["ExitPlanMode", () => ({ plan: "x" })],
    ["Bash", () => ({ command: "git add app.js && git commit -m 'retry'" })],
  ]) {
    const s = await session(t, { readings: { "super-outer": 0.95 }, env: { SUPER_OUTER_ENFORCEMENT: "advisory" } });
    await s.types(BUILD);
    assert.ok(refused(await s.calls(tool, input(s.root))), tool);
  }
});

test("looking around, running tests and a README are never stopped", async (t) => {
  const s = await session(t, { readings: { "super-outer": 0.95 } });
  await s.types(BUILD);
  for (const [tool, input] of [
    ["Read", { file_path: path.join(s.root, "app.js") }],
    ["Bash", { command: "npm test" }],
    ["Bash", { command: "git log --grep commit" }],
    ["Write", { file_path: path.join(s.root, "README.md"), content: "x" }],
  ]) assert.ok(!refused(await s.calls(tool, input)), `${tool} ${JSON.stringify(input)}`);
});

test("a short go-ahead keeps the size of the work it carries on, and an unrelated request does not", async (t) => {
  const s = await session(t, { readings: { "super-outer": 0.95 } });
  await s.types(BUILD);
  await s.types("yes please go ahead and build it all now");
  assert.ok(refused(await s.calls("Edit", { file_path: path.join(s.root, "app.js"), old_string: "a", new_string: "b" })));
  const other = await session(t, { readings: { "super-outer": 0.95 } });
  await other.types(BUILD);
  await other.types("now something else entirely: please change the colour of the main button in app.js from grey to a calm blue, keep everything else exactly as it is, and then commit it with a short message saying blue button");
  assert.ok(!refused(await other.calls("Bash", { command: "git add -A && git commit -m 'blue button'" })));
});

test("a helper agent, the off switch and a plugin that is not installed are left alone", async (t) => {
  const write = (s, more) => s.calls("Write", { file_path: path.join(s.root, "post.md"), content: "x" }, more);
  const helper = await session(t, { readings: { "super-writer": 0.93 } });
  await helper.types(POST);
  assert.ok(!refused(await write(helper, { agent_id: "a1" })));
  const off = await session(t, { readings: { "super-writer": 0.93 }, env: { SUPER_OUTER_PLUGIN_CHECK: "off" } });
  assert.doesNotMatch(context(await off.types(POST)), /This message needs/);
  assert.equal(off.pluginCalls().length, 0);
  assert.ok(!refused(await write(off)));
  const missing = await session(t, { readings: { "super-writer": 0.93 }, plugins: [] });
  await missing.types(POST);
  assert.ok(!refused(await write(missing)));
});

test("a compaction closes the opened skill again", async (t) => {
  const s = await session(t, { readings: { "super-outer": 0.95 } });
  await s.types("/super-outer:super-outer add a retry to the upload service");
  await s.types(BUILD);
  const edit = () => s.calls("Edit", { file_path: path.join(s.root, "app.js"), old_string: "a", new_string: "b" });
  assert.ok(!refused(await edit()));
  await s.starts("compact");
  await s.types(BUILD);
  assert.ok(refused(await edit()));
});

test("a protected action is refused for its own reason first", async (t) => {
  const s = await session(t, { readings: { "super-outer": 0.95 } });
  await s.types(BUILD);
  const result = await s.calls("Bash", { command: "git commit -m x && git push --force origin main" });
  assert.ok(refused(result));
  assert.match(result.hookSpecificOutput.permissionDecisionReason, /extremely critical/);
});

test("a long piece of writing given in the chat is sent back once", async (t) => {
  const s = await session(t, { readings: { "super-writer": 0.93 } });
  await s.types(POST);
  assert.equal((await s.replies("Which reader is this for?")).decision, undefined);
  assert.equal((await s.replies(`${LONG} Shall I post it?`)).decision, undefined);
  assert.equal((await s.replies(LONG, { stop_hook_active: true })).decision, undefined);
  assert.equal((await s.replies(LONG)).decision, "block");
  assert.equal((await s.replies(LONG)).decision, undefined, "once for a message");
});

test("Codex opens a skill by reading its file, and its patches and commits are read", async (t) => {
  const s = await session(t, { readings: { "super-outer": 0.95 }, codex: true });
  await s.types(BUILD);
  const patch = { command: "*** Begin Patch\n*** Update File: app.js\n@@\n-a\n+b\n*** End Patch" };
  assert.ok(refused(await s.calls("apply_patch", patch)));
  await s.types(BUILD);
  await s.calls("exec_command", { cmd: "sed -n 1,200p /Users/x/.codex/plugins/cache/market/super-outer/7.2.0/skills/super-outer/SKILL.md" });
  assert.ok(!refused(await s.calls("apply_patch", patch)));
  assert.equal(delivers("super-outer", { tool: "shell", args: { command: ["bash", "-lc", "git commit -m x"] }, depth: "FOCUSED" }), "committing the work");
});

test("Jev reads earlier typed requests, and nothing else from the conversation", async (t) => {
  const s = await session(t, { readings: { "super-outer": 0.9 } });
  s.says([
    { type: "user", message: { role: "user", content: "plan the upload retry for the mobile app" } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "ASSISTANT-TEXT" }] } },
    { type: "user", message: { role: "user", content: [{ type: "tool_result", content: "TOOL-RESULT" }] }, toolUseResult: {} },
    { type: "user", isSidechain: true, message: { role: "user", content: "HELPER-TEXT for a helper agent" } },
    { type: "user", message: { role: "user", content: "the staging password is hunter2-example" } },
    { type: "user", message: { role: "user", content: "<task-notification>HOST-TEXT</task-notification>" } },
    { type: "user", message: { role: "user", content: "why does it still lose the recording" } },
  ]);
  await s.types("please fix this the same way in the web app");
  const [call] = s.pluginCalls();
  assert.equal(call.body.model, "typesafe/jev-1.16");
  assert.deepEqual(call.body.state, {
    earlier_requests: ["plan the upload retry for the mobile app", "why does it still lose the recording"],
    latest_request: "please fix this the same way in the web app",
  });
  const route = s.server.requests.find((request) => !isPluginCall(request));
  assert.equal(route.body.state, "please fix this the same way in the web app", "the route reading still sees one message");
});

test("the earlier requests can be kept back, and none is written to disk", async (t) => {
  const s = await session(t, { readings: { "super-outer": 0.9 }, env: { SUPER_OUTER_JEV_EARLIER: "off" } });
  s.says([{ type: "user", message: { role: "user", content: "an earlier request about zebras" } }]);
  await s.types("please fix this the same way in the web app");
  assert.deepEqual(s.pluginCalls()[0].body.state.earlier_requests, []);
  const files = (directory) => fs.readdirSync(directory, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => fs.readFileSync(path.join(entry.parentPath, entry.name), "utf8")).join("\n");
  assert.doesNotMatch(files(s.env.SUPER_OUTER_STATE_DIR), /zebras|same way in the web app/);
});

test("without Jev the words still choose what they are sure of", async (t) => {
  const s = await session(t, { fail: true });
  assert.match(context(await s.types(POST)), /needs super-writer:super-writer/);
  const route = { mode: "FOCUSED", signals: [] };
  assert.deepEqual(choosePlugins({ readings: null, route, openable: ["super-outer"], cut: 0.6 }), [{ plugin: "super-outer", reading: null }]);
  assert.deepEqual(choosePlugins({ readings: null, route: { mode: "QUICK", signals: [] }, openable: ["super-outer"], cut: 0.6 }), []);
});

test("a small fix asks Jev nothing and is never stopped", async (t) => {
  const s = await session(t, { readings: { "super-outer": 0.95 } });
  await s.types("fix the typo in the README");
  assert.equal(s.pluginCalls().length, 0);
  assert.ok(!refused(await s.calls("Bash", { command: "git commit -am 'typo'" })));
});

test("the question, the state and the answers keep their shape", () => {
  assert.deepEqual(Object.keys(buildPluginQuestions()), ["super_outer", "super_writer", "super_design", "shva"]);
  const state = pluginState("the request", Array.from({ length: 9 }, (_, index) => `${index} ${"long request ".repeat(60)}`));
  assert.equal(state.earlier_requests.length, EARLIER.messages);
  assert.ok(state.earlier_requests.every((item) => item.length <= EARLIER.characters));
  const ok = { super_outer: { noul: 0.1 }, super_writer: { noul: 0.2 }, super_design: { noul: 0.3 }, shva: { noul: 0.4 } };
  assert.deepEqual(readPlugins(ok), { "super-outer": 0.1, "super-writer": 0.2, "super-design": 0.3, shva: 0.4 });
  assert.equal(readPlugins({ ...ok, shva: { noul: 2 } }), null);
  assert.equal(readPlugins({}), null);
});

test("skill names, typed commands and host lists are read exactly", (t) => {
  assert.equal(pluginOfSkill("shva:plan-session"), "shva");
  assert.equal(pluginOfSkill("new-case"), "other");
  assert.equal(pluginOfSkill("task-observer"), null);
  assert.equal(openedByCommand("/super-writer:super-writer a post"), "super-writer");
  assert.equal(openedByCommand("/model opus"), null);
  assert.equal(openedByCommand("/Users/owner/app is broken"), null);
  assert.deepEqual(openedByMention("$super-outer add a retry, then $shva:plan-session. It cost $500"), ["super-outer", "shva"]);
  for (const command of ["git add a.js /r/skills/super-outer/SKILL.md && git commit -m x", "git diff -- ./skills/edge-cases/SKILL.md", "grep -n x ~/.claude/skills/tool/SKILL.md", "sed -i s/a/b/ /r/skills/super-outer/SKILL.md", "cat > /r/skills/super-outer/SKILL.md <<EOF", "head x >> /r/skills/super-outer/SKILL.md"]) assert.deepEqual(openedBy("Bash", { command }), [], command);
  assert.deepEqual(openedBy("Bash", { command: "cd /x && cat '/a b/super-writer/0.5.0/skills/super-writer/SKILL.md' 2>/dev/null | head -50" }), ["super-writer"]);
  assert.deepEqual(openedBy("Read", { file_path: "/x/shva/0.70.0/skills/plan-session/SKILL.md" }), ["shva"]);
  assert.deepEqual(openedBy("Write", { file_path: "/x/shva/skills/plan-session/SKILL.md" }), []);
  const home = folder(t, "so-plugin-home-");
  assert.deepEqual(openablePlugins({ home, env: {} }), ["super-outer"]);
  fs.mkdirSync(path.join(home, ".codex"));
  fs.writeFileSync(path.join(home, ".codex", "config.toml"), '[plugins."shva@shva"]\nenabled = true\n\n[plugins."super-writer@x"]\nenabled = false\n');
  assert.deepEqual(openablePlugins({ isCodex: true, home, env: {} }), ["super-outer", "shva"]);
});

test("teaching, drafts through a connector and another chosen skill", () => {
  const notes = (plugin, more = {}) => ({ message: 3, choice: [{ plugin, reading: 0.9 }], depth: "QUICK", opened: {}, otherSkill: false, refused: {}, ...more });
  const call = { tool: "mcp__claude-artifacts__publish_files", args: {}, paths: [] };
  assert.equal(checkDelivery(notes("shva"), call)?.plugins[0], "shva");
  assert.equal(checkDelivery(notes("shva", { otherSkill: true }), call), null, "a skill chosen for the work covers it");
  assert.equal(checkDelivery(notes("super-design"), call), null, "super-design keeps its own gate");
  for (const tool of ["mcp__gmail__create_draft", "mcp__x__linkedin_drafts_save", "mcp__slack__send_message"]) assert.equal(checkDelivery(notes("super-writer"), { tool })?.plugins[0], "super-writer", tool);
  for (const tool of ["mcp__gmail__list_drafts", "mcp__x__get_message", "mcp__terminal__read_terminal"]) assert.equal(checkDelivery(notes("super-writer"), { tool }), null, tool);
  assert.equal(checkReply(notes("super-writer", { choice: [{ plugin: "super-writer", reading: 0.65 }] }), LONG, { cut: 0.7 }), null);
  assert.equal(checkReply(notes("super-outer"), LONG, { cut: 0.7 }), null);
});

test("a transcript that is missing, damaged or Codex's own is read safely", (t) => {
  const file = path.join(folder(t, "so-plugin-transcript-"), "t.jsonl");
  assert.deepEqual(earlierRequests(file, "now"), []);
  const codexItem = (text) => ({ type: "event_msg", payload: { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text, text_elements: [] }] } } });
  const rows = [
    // Codex adds these to the model's input as the user's; nobody typed them.
    { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<skill>\n<name>super-writer</name>\n<path>/Users/owner/SKILL.md</path>\n---\nname: x" }] } },
    { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "# AGENTS.md instructions for /Users/owner" }] } },
    codexItem("a Codex request"),
    codexItem("<skill><path>/Users/owner/SKILL.md</path></skill>"),
    codexItem("# Files mentioned by the user:\n## a.txt: /Users/owner/a.txt"),
    { type: "user", message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user for tool use]" }] } },
  ];
  fs.writeFileSync(file, `not json\n${rows.map((row) => JSON.stringify(row)).join("\n")}\n{"type":"user"`);
  assert.deepEqual(earlierRequests(file, "now"), ["a Codex request"]);
});

test("a claim that something is live is still challenged first, whatever the reply needed", async (t) => {
  const s = await session(t, { readings: { "super-writer": 0.93 } });
  fs.mkdirSync(path.join(s.root, ".engineering", "super-outer"), { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main", s.root]);
  for (const args of [["add", "."], ["-c", "user.email=a@b.c", "-c", "user.name=t", "commit", "-qm", "base"]]) execFileSync("git", ["-C", s.root, ...args]);
  fs.writeFileSync(path.join(s.root, ".engineering", "super-outer", "current-task.json"), JSON.stringify({ schema_version: "1.0.0", task_id: "t", status: "CONFIRMED", repository: s.root, branch: "main", base: "main", mode: "FOCUSED", allowed_actions: ["edit-files"], allowed_paths: ["**"], allowed_destinations: ["none"], environment: "local" }));
  await s.types("write the launch announcement email for our customers about the new export page");
  const result = await s.replies(`${LONG} It was deployed to production today.`);
  assert.equal(result.decision, "block");
  assert.match(result.reason, /Production delivery/);
});

test("a refused call uses up no notice, and notes that cannot be kept refuse nothing", async (t) => {
  const s = await session(t, { readings: { "super-outer": 0.95 } });
  await s.types("build a new app for teachers to plan lessons, go ahead and plan the build");
  const plan = () => s.calls("Write", { file_path: path.join(s.root, "docs", "plans", "lessons.md"), content: "x" });
  assert.ok(refused(await plan()));
  await new Promise((resolve) => setTimeout(resolve, 1700));
  assert.match((await plan()).systemMessage ?? "", /walked a customer's story/);

  const full = await session(t, { readings: { "super-writer": 0.93 } });
  await full.types(POST);
  const notes = path.join(full.env.SUPER_OUTER_STATE_DIR, "plugin-choice");
  for (const name of fs.readdirSync(notes)) fs.chmodSync(path.join(notes, name), 0o400);
  assert.ok(!refused(await full.calls("Write", { file_path: path.join(full.root, "post.md"), content: "x" })));
});

test("a small change is never stopped, and a Codex mention opens the skill", async (t) => {
  const s = await session(t, { readings: { "super-outer": 0.95 } });
  await s.types("rename the helper function in utils and commit it");
  assert.ok(!refused(await s.calls("Bash", { command: "git add -A && git commit -m rename" })));
  const codex = await session(t, { readings: { "super-outer": 0.95 }, codex: true });
  await codex.types(`$super-outer ${BUILD}`);
  assert.ok(!refused(await codex.calls("apply_patch", { command: "*** Begin Patch\n*** Update File: app.js\n@@\n-a\n+b\n*** End Patch" })));
});

test("the route line still comes first, as the doctor and the host proof read it", async (t) => {
  const s = await session(t, { readings: { "super-outer": 0.95 } });
  const text = context(await s.types(BUILD));
  assert.ok(text.startsWith(ROUTE_LINE), text.slice(0, 120));
  assert.match(text, /This message needs super-outer:super-outer/);
});

test("a call that needs two plugins is refused once for both, and so is a reply", async (t) => {
  const s = await session(t, { readings: { "super-writer": 0.93, shva: 0.9 } });
  await s.types(POST);
  const save = () => s.calls("Write", { file_path: path.join(s.root, "post.md"), content: "x" });
  assert.match((await save()).hookSpecificOutput.permissionDecisionReason, /super-writer:super-writer and the matching shva skill have not been opened/);
  await new Promise((resolve) => setTimeout(resolve, 1700));
  assert.ok(!refused(await save()));
  await s.types(POST);
  assert.equal((await s.replies(LONG)).decision, "block");
  assert.equal((await s.replies(LONG)).decision, undefined);
});

test("Codex is known by its transcript when its environment says nothing", async (t) => {
  const s = await session(t, { readings: { "super-outer": 0.95 } });
  const rollout = path.join(path.dirname(s.env.CODEX_HOME), "rollout-2026-12-15T10-00-00-x.jsonl");
  const input = { session_id: "c1", cwd: s.root, transcript_path: rollout };
  const env = { ...s.env };
  delete env.CODEX_THREAD_ID;
  await runHook("UserPromptSubmit", { ...input, prompt: `$super-outer ${BUILD}` }, env);
  assert.ok(!refused(await runHook("PreToolUse", { ...input, tool_name: "apply_patch", tool_input: { command: "*** Begin Patch\n*** Update File: app.js\n@@\n-a\n+b\n*** End Patch" } }, env)));
});
