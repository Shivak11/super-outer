/**
 * lib/taste.mjs and `kit taste` (DESIGN.md §17). Every session file, label
 * set and store here is invented and lives in a temporary home; the real
 * session history is never read (a planted root inside the real home is
 * refused before anything is opened).
 */
process.env.HARNESS_KIT_TEST = "1";

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { main } from "../bin/kit.mjs";
import { loadMachineConfig } from "../lib/config.mjs";
import { assertValid } from "../lib/schema.mjs";
import {
  HOLDOUT_EVERY, cadenceStatus, casesFromTurns, classifyVerdict, harvest, harvestStart, harvestStatePath, importSet, lessons, parseClaudeSession,
  parseCodexSession, productResolver, readStore, recordCycle, recordShown, repoNameFromRemote, resolveSkill, scheduledHarvest, storeDir,
  tasteDueNotes, tasteReport, tasteSettings, tasteStatus,
} from "../lib/taste.mjs";
import { findingsOf, makeWorld } from "./fixtures/doctor/world.mjs";
import { cleanup, makeTempDir, makeTempHome, snapshotTree, diffTrees } from "./helpers/tmp.mjs";

after(cleanup);

const MOVES = {
  plugins: [{ id: "super-outer" }, { id: "shva" }, { id: "super-writer" }, { id: "super-design" }],
  retired_plugins: [],
  entries: [
    { action: "move", skill: "write-post", source: { plugin: "shva" }, target: { plugin: "super-writer", name: "write-post" }, uninstall_names: ["write-post", "old-write-post"] },
  ],
};
const KNOWN = ["super-outer", "shva", "super-writer", "super-design"];
const T = (iso) => Date.parse(iso);
const machine = (extra = {}) => ({ machine: "mini", ...extra });
const sink = () => { let text = ""; return { write: (chunk) => { text += chunk; return true; }, get text() { return text; } }; };
async function kit(argv, { env, probes, stdin = "", cwd } = {}) {
  const stdout = sink();
  const stderr = sink();
  const code = await main(argv, { env, probes, stdin, stdout, stderr, cwd });
  return { code, stdout: stdout.text, stderr: stderr.text };
}

// ---------------------------------------------------------------------------
// Invented session files.

const claudeLine = (fields) => JSON.stringify({ sessionId: "s-claude-1", cwd: "/work/example-app", userType: "external", isSidechain: false, ...fields });
const owner = (uuid, at, text, extra = {}) => claudeLine({ type: "user", uuid, timestamp: at, origin: { kind: "human" }, turnOrigin: "human", message: { role: "user", content: text }, ...extra });
const assistant = (uuid, at, blocks, extra = {}) => claudeLine({ type: "assistant", uuid, timestamp: at, message: { role: "assistant", content: blocks }, ...extra });

/** The host's own mark on an assistant line written while a skill was in use (Claude Code 2.1 writes it on the lines after the Skill call). */
const SCREENS = { attributionPlugin: "super-design", attributionSkill: "super-design:design-product-screens" };

function claudeSession() {
  return [
    owner("u1", "2026-12-05T09:00:00.000Z", "Design the landing hero for the example app"),
    assistant("a1", "2026-12-05T09:01:00.000Z", [{ type: "tool_use", name: "Skill", input: { skill: "super-design:design-product-screens" } }]),
    assistant("a2", "2026-12-05T09:05:00.000Z", [{ type: "tool_use", name: "Write", input: { file_path: "/work/example-app/frames/hero-a.html" } }, { type: "text", text: "Here are two hero looks." }], SCREENS),
    // Noise that is never an owner verdict:
    claudeLine({ type: "user", uuid: "n1", timestamp: "2026-12-05T09:05:30.000Z", message: { role: "user", content: [{ type: "tool_result", content: "ok" }] } }),
    claudeLine({ type: "user", uuid: "n2", timestamp: "2026-12-05T09:05:31.000Z", isMeta: true, message: { role: "user", content: "approved" } }),
    claudeLine({ type: "user", uuid: "n3", timestamp: "2026-12-05T09:05:32.000Z", origin: { kind: "peer" }, message: { role: "user", content: "looks good" } }),
    claudeLine({ type: "user", uuid: "n4", timestamp: "2026-12-05T09:05:33.000Z", message: { role: "user", content: "<task-notification>done</task-notification>" } }),
    claudeLine({ type: "user", uuid: "n5", timestamp: "2026-12-05T09:05:34.000Z", isSidechain: true, message: { role: "user", content: "perfect" } }),
    owner("u2", "2026-12-05T09:06:00.000Z", "not good, too texty: cut the eyebrows"),
    assistant("a3", "2026-12-05T09:10:00.000Z", [{ type: "text", text: "Trimmed version." }], SCREENS),
    owner("u3", "2026-12-05T09:11:00.000Z", "approved"),
    assistant("a4", "2026-12-05T09:12:00.000Z", [{ type: "text", text: "Now the pricing section draft." }], SCREENS),
    owner("u4", "2026-12-05T09:13:00.000Z", "this copy should go to super-writer instead"),
    assistant("a5", "2026-12-05T09:14:00.000Z", [{ type: "tool_use", name: "Skill", input: { skill: "shva:write-post" } }], SCREENS),
    assistant("a6", "2026-12-05T09:14:30.000Z", [{ type: "text", text: "Post draft one." }], { attributionPlugin: "shva", attributionSkill: "shva:write-post" }),
    owner("u5", "2026-12-05T09:15:00.000Z", "boring"),
  ].join("\n");
}

const codexLine = (type, payload, at) => JSON.stringify({ timestamp: at, type, payload });
function codexSession({ source = "vscode" } = {}) {
  return [
    codexLine("session_meta", { id: "c-thread-1", cwd: "/work/notes", source, originator: "Codex Desktop" }, "2026-12-06T10:00:00.000Z"),
    codexLine("event_msg", { type: "item_completed", item: { type: "UserMessage", id: "cu1", content: [{ type: "text", text: "Write the launch note" }] } }, "2026-12-06T10:00:01.000Z"),
    codexLine("event_msg", { type: "item_completed", item: { type: "CommandExecution", id: "x1", command: ["sed", "-n", "1,200p", "/h/.codex/plugins/cache/market/super-writer/0.4.0/skills/super-writer/SKILL.md"] } }, "2026-12-06T10:00:05.000Z"),
    codexLine("event_msg", { type: "item_completed", item: { type: "AgentMessage", id: "ca1", content: [{ type: "Text", text: "Draft of the note." }] } }, "2026-12-06T10:02:00.000Z"),
    codexLine("event_msg", { type: "item_completed", item: { type: "UserMessage", id: "cu2", content: [{ type: "text", text: "love it" }] } }, "2026-12-06T10:03:00.000Z"),
  ].join("\n");
}

/** A temp home with the sessions above in the hosts' own folder layout. */
function sessionHome() {
  const temp = makeTempHome();
  const project = path.join(temp.claudeProfile, "projects", "-work-example-app");
  fs.mkdirSync(path.join(project, "s-claude-1", "subagents"), { recursive: true });
  fs.writeFileSync(path.join(project, "s-claude-1.jsonl"), `${claudeSession()}\n`);
  // A subagent transcript with verdict-like words: never read.
  fs.writeFileSync(path.join(project, "s-claude-1", "subagents", "agent-1.jsonl"), `${assistant("z1", "2026-12-05T09:00:00.000Z", [{ type: "text", text: "x" }])}\n${owner("z2", "2026-12-05T09:01:00.000Z", "approved")}\n`);
  const day = path.join(temp.codexHome, "sessions", "2026", "12", "06");
  fs.mkdirSync(day, { recursive: true });
  fs.writeFileSync(path.join(day, "rollout-2026-12-06T10-00-00-c-thread-1.jsonl"), `${codexSession()}\n`);
  // A codex exec run (a consult): machine-driven, so no owner turns.
  fs.writeFileSync(path.join(day, "rollout-2026-12-06T11-00-00-c-exec-1.jsonl"), `${codexSession({ source: "exec" }).replaceAll("c-thread-1", "c-exec-1")}\n`);
  return temp;
}

const WINDOW = { since: "2026-12-01T00:00:00.000Z", until: "2026-12-10T00:00:00.000Z" };

// ---------------------------------------------------------------------------

test("settings: without a taste section nothing is configured and stores are local; a folder store is <path>/<plugin>", () => {
  const temp = makeTempHome();
  const plain = tasteSettings(machine());
  assert.equal(plain.configured, false);
  assert.equal(plain.daily_harvest, false);
  assert.equal(plain.machine_id, "mini");
  assert.equal(storeDir({ plugin: "super-design", settings: plain, env: temp.env }), path.join(temp.dataHome, "super-design", "taste"));
  const wiki = path.join(temp.home, "Notes Vault", "_meta", "taste-fit");
  const folder = tasteSettings(machine({ taste: { store: { kind: "folder", path: wiki }, machine_id: "macbook" } }));
  assert.equal(folder.configured, true);
  assert.equal(folder.daily_harvest, true);
  assert.equal(folder.machine_id, "macbook");
  assert.deepEqual(folder.cadence, { first_interval_days: 15, first_cycles: 2, then_interval_days: 30 });
  assert.equal(storeDir({ plugin: "super-design", settings: folder, env: temp.env }), path.join(wiki, "super-design"));
  const named = tasteSettings({}, { hostname: () => "Example-Mac.local" });
  assert.equal(named.machine_id, "example-mac");
});

test("machine config: taste stores, cadence, backup and per-host runners are accepted; a half-set backup or an unknown effort is refused", () => {
  const temp = makeTempHome();
  const file = path.join(temp.configHome, "harness-kit", "machine.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const write = (value) => fs.writeFileSync(file, JSON.stringify(value));
  write({
    machine: "mini",
    runners: { codex: { model: "example-codex-model", effort: "high" }, claude: { effort: "xhigh" } },
    taste: { store: { kind: "folder", path: "~/Notes/_meta/taste-fit" }, cadence: { first_interval_days: 15, first_cycles: 2, then_interval_days: 30 }, backup: { kind: "r2", enabled: false } },
  });
  const loaded = loadMachineConfig({ env: temp.env });
  assert.deepEqual(loaded.runners.codex, { model: "example-codex-model", effort: "high" });
  assert.equal(tasteSettings(loaded).store.kind, "folder");
  for (const bad of [
    { runners: { codex: { effort: "extreme" } } },
    { runners: { gemini: {} } },
    { taste: { store: { kind: "folder" } } },
    { taste: { backup: { kind: "r2", enabled: true, bucket: "b" } } },
    { taste: { cadence: { first_interval_days: 0 } } },
  ]) {
    write(bad);
    assert.throws(() => loadMachineConfig({ env: temp.env }), (error) => error.code === "machine-config-invalid", JSON.stringify(bad));
  }
});

test("tests can never read or write the real home: a session root or a folder store inside it is refused", async () => {
  const temp = makeTempHome();
  const realHome = os.userInfo().homedir;
  await assert.rejects(
    harvest({ targets: ["super-design"], env: temp.env, roots: { claudeProfile: path.join(realHome, ".claude"), codexHome: path.join(temp.home, ".codex") }, ...WINDOW, dryRun: true }),
    (error) => error.code === "real-home-refused" && error.exit === 2,
  );
  await assert.rejects(
    harvest({ targets: ["super-design"], env: temp.env, roots: { claudeProfile: path.join(temp.home, ".claude"), codexHome: path.join(realHome, ".codex") }, ...WINDOW, dryRun: true }),
    (error) => error.code === "real-home-refused",
  );
  const settings = tasteSettings(machine({ taste: { store: { kind: "folder", path: path.join(realHome, "Notes") } } }));
  assert.throws(() => storeDir({ plugin: "shva", settings, env: temp.env }), (error) => error.code === "real-home-refused");
});

test("verdicts: approve, reject, correct and redirect are told apart; questions, new requests and briefs are not verdicts", () => {
  const read = (text, current = "super-design") => classifyVerdict(text, { knownPlugins: KNOWN, currentPlugin: current })?.kind ?? null;
  for (const text of ["ok", "approved", "go", "go ahead", "love it", "perfect, ship it"]) assert.equal(read(text), "approve", text);
  for (const text of ["not good", "boring and kiddish", "junk", "too texty, not good", "this looks like AI slop"]) assert.equal(read(text), "reject", text);
  for (const text of ["ok but make the header smaller", "too much text on the hero, cut the eyebrows", "can you make the font bigger?"]) assert.equal(read(text), "correct", text);
  assert.equal(read("use super-writer for this copy"), "redirect");
  assert.deepEqual(classifyVerdict("this should be done by super-outer:edge-cases", { knownPlugins: KNOWN, currentPlugin: "shva" }).redirect_to, { plugin: "super-outer", skill: "edge-cases" });
  assert.equal(read("use super-design for this", "super-design"), null, "naming the plugin already in use is not a redirect");
  for (const text of [
    "why is the doctor failing?", "what went wrong?", "is this approved?", "looks good?", "now write the tests", "with super-writer installed, why does it fail",
    "APPROVE SUPER-DESIGN K7Q2ZP", "`APPROVE SUPER-DESIGN STAGING-ACCESS`", "Controller: the owner approved all three releases", "are you using super-writer?", "use super-design and super-writer for the launch",
    "x".repeat(1600), "",
  ]) {
    assert.equal(read(text), null, JSON.stringify(text.slice(0, 40)));
  }
  assert.deepEqual(classifyVerdict("too texty, and the colours are boring", { knownPlugins: KNOWN }).reasons.sort(), ["boring-generic", "colour", "too-much-text"]);
});

test("a question is not a verdict even when it holds a reject word; a rejection followed by a question still is", () => {
  const read = (text) => classifyVerdict(text, { knownPlugins: KNOWN, currentPlugin: "super-design" });
  for (const text of ["Is this bad?", "Does the hero look like AI slop?", "Is the hero too texty?", "bad gateway again, can you check the server logs?", "is this junk"]) {
    assert.equal(read(text), null, text);
  }
  const rejected = read("not good. why did you add the eyebrows?");
  assert.deepEqual([rejected.kind, rejected.confidence], ["reject", "high"]);
  assert.equal(read("what? this is junk").kind, "reject");
});

test("a change asked right after the assistant asked a question is an answer, not a verdict", () => {
  const turn = (role, text, at, extra = {}) => ({ role, text, at: T(at), host: "claude", session: "s", id: `${role}-${at}`, plugin: "super-design", skill: "design-product-screens", artifacts: [], cwd: null, ...extra });
  const built = casesFromTurns([
    turn("assistant", "Two looks are ready. Which colour should the header use?", "2026-12-05T10:00:00Z"),
    turn("owner", "make it blue", "2026-12-05T10:01:00Z"),
    turn("assistant", "Here is the blue header.", "2026-12-05T10:02:00Z"),
    turn("owner", "make it smaller", "2026-12-05T10:03:00Z"),
  ], { targets: ["super-design"], knownPlugins: KNOWN, machineId: "mini", harvestedAt: "2026-12-10T00:00:00.000Z" });
  assert.equal(built.counts.answers, 1);
  assert.deepEqual(built.cases.map((entry) => entry.verdict.words), ["make it smaller"]);
});

test("a moved skill's verdicts belong to the plugin that holds it now; standalone names map through the move manifest", () => {
  assert.deepEqual(resolveSkill({ plugin: "shva", skill: "write-post" }, MOVES), { plugin: "super-writer", skill: "write-post" });
  assert.deepEqual(resolveSkill({ plugin: null, skill: "old-write-post" }, MOVES), { plugin: "super-writer", skill: "write-post" });
  assert.deepEqual(resolveSkill({ plugin: "super-outer", skill: "edge-cases" }, MOVES), { plugin: "super-outer", skill: "edge-cases" });
});

test("Claude Code sessions: only a person's turns count; tool results, hook text, other sessions, notifications and subagents do not", () => {
  const turns = parseClaudeSession(claudeSession(), { file: "s.jsonl", moves: MOVES });
  const owners = turns.filter((turn) => turn.role === "owner").map((turn) => turn.id);
  assert.deepEqual(owners, ["u1", "u2", "u3", "u4", "u5"]);
  const lastOutput = turns.filter((turn) => turn.role === "assistant").at(-1);
  assert.deepEqual([lastOutput.plugin, lastOutput.skill], ["super-writer", "write-post"], "the moved skill is attributed to its new plugin");
  assert.deepEqual(turns.find((turn) => turn.id === "a2").artifacts, ["/work/example-app/frames/hero-a.html"]);
});

test("Codex sessions: a person's turns in an app session count, the skill read sets the plugin, and exec or subagent runs have no owner turns", () => {
  const turns = parseCodexSession(codexSession(), { file: "r.jsonl", moves: MOVES });
  assert.deepEqual(turns.map((turn) => [turn.role, turn.id]), [["owner", "cu1"], ["assistant", "ca1"], ["owner", "cu2"]]);
  assert.equal(turns[1].plugin, "super-writer");
  assert.deepEqual(parseCodexSession(codexSession({ source: "exec" }), { moves: MOVES }), []);
  assert.deepEqual(parseCodexSession(codexSession({ source: { subagent: { parent: "x" } } }), { moves: MOVES }), []);
  const older = [
    codexLine("session_meta", { id: "old-1", cwd: "/w", source: "cli" }, "2026-11-01T00:00:00.000Z"),
    codexLine("event_msg", { type: "user_message", message: "draft it" }, "2026-11-01T00:00:01.000Z"),
    codexLine("event_msg", { type: "agent_message", message: "here" }, "2026-11-01T00:00:02.000Z"),
    codexLine("event_msg", { type: "user_message", message: "approved" }, "2026-11-01T00:00:03.000Z"),
  ].join("\n");
  assert.deepEqual(parseCodexSession(older).map((turn) => turn.role), ["owner", "assistant", "owner"]);
});

// F1 (sticky skill credit): a skill loaded once must not be credited with every verdict for the rest of the session.
const everyMinute = (start) => { let ms = Date.parse(start) - 60_000; return () => new Date((ms += 60_000)).toISOString(); };
const casesOf = (turns) => casesFromTurns(turns, { targets: KNOWN, knownPlugins: KNOWN, machineId: "mini", harvestedAt: "2026-12-10T00:00:00.000Z", productOf: () => "example-app" });
const creditOf = (built) => built.cases.map((entry) => [entry.plugin, entry.skill, entry.verdict.kind]);

test("F1 Claude Code with host attribution: each assistant line's own mark names the skill, so a Skill call, 50 unmarked lines and a rejection give no case for that skill", () => {
  const at = everyMinute("2026-12-05T09:00:00.000Z");
  const unmarked = (prefix, count) => Array.from({ length: count }, (_, index) => assistant(`${prefix}${index}`, at(), [{ type: "text", text: `Working on it, step ${index}.` }]));
  // Another request after the skill's work: the host stops marking, so the rejection at the end is on output from no skill.
  const later = [
    owner("u1", at(), "Design the landing hero for the example app"),
    assistant("a1", at(), [{ type: "tool_use", name: "Skill", input: { skill: "super-design:design-product-screens" } }]),
    assistant("a2", at(), [{ type: "text", text: "Here is the hero." }], SCREENS),
    owner("u2", at(), "not good, too texty"),
    assistant("a3", at(), [{ type: "text", text: "Trimmed version." }], SCREENS),
    owner("u3", at(), "approved"),
    assistant("a4", at(), [{ type: "text", text: "Saved." }], SCREENS),
    owner("u4", at(), "now rewrite the pricing copy"),
    ...unmarked("w", 50),
    assistant("a5", at(), [{ type: "text", text: "Here is the new pricing copy." }]),
    owner("u5", at(), "No, that's wrong. Redo it, too salesy."),
  ].join("\n");
  const turns = parseClaudeSession(later, { file: "s.jsonl", moves: MOVES });
  assert.deepEqual(turns.filter((turn) => turn.role === "assistant" && turn.plugin).map((turn) => turn.id), ["a2", "a3", "a4"], "only the lines the host marked are credited");
  const built = casesOf(turns);
  assert.deepEqual(creditOf(built), [["super-design", "design-product-screens", "reject"], ["super-design", "design-product-screens", "approve"]], "a rejection right after the skill's output is still credited");
  assert.equal(built.counts.unattributed, 1, "the rejection after 50 unmarked lines is counted, not credited");

  // The same skill call in one long turn: the host marked the first line only.
  const sameTurn = [
    owner("v1", at(), "Design the footer"),
    assistant("v2", at(), [{ type: "tool_use", name: "Skill", input: { skill: "super-design:design-product-screens" } }]),
    assistant("v3", at(), [{ type: "text", text: "Loading the design steps." }], SCREENS),
    ...unmarked("x", 50),
    owner("v4", at(), "not good"),
  ].join("\n");
  const long = casesOf(parseClaudeSession(sameTurn, { file: "s2.jsonl", moves: MOVES }));
  assert.deepEqual(long.cases, []);
  assert.equal(long.counts.unattributed, 1);
});

test("F1 Claude Code without host attribution: a Skill call is credited until the owner's next turn and for at most the pairing window", () => {
  const at = everyMinute("2026-12-05T09:00:00.000Z");
  const lines = [
    owner("u1", at(), "Write the launch post"),
    assistant("a1", at(), [{ type: "tool_use", name: "Skill", input: { skill: "shva:write-post" } }, { type: "text", text: "Post draft one." }]),
    owner("u2", at(), "boring"),
    assistant("a2", at(), [{ type: "text", text: "Post draft two." }]),
    owner("u3", at(), "not good"),
    assistant("a3", at(), [{ type: "text", text: "Noted." }]),
    owner("u4", at(), "now rewrite the pricing copy"),
    ...Array.from({ length: 50 }, (_, index) => assistant(`w${index}`, at(), [{ type: "text", text: `Working on it, step ${index}.` }])),
    owner("u5", at(), "No, that's wrong. Redo it, too salesy."),
  ];
  const turns = parseClaudeSession(lines.join("\n"), { file: "s.jsonl", moves: MOVES });
  assert.deepEqual(turns.filter((turn) => turn.role === "assistant" && turn.plugin).map((turn) => turn.id), ["a1"]);
  const built = casesOf(turns);
  assert.deepEqual(creditOf(built), [["super-writer", "write-post", "reject"]], "a rejection right after the skill's output is still credited (moved skill: its new plugin)");
  assert.equal(built.counts.unattributed, 2, "after the owner's next turn the skill gets no more verdicts");

  // The pairing window: output more than six hours after the Skill call, or a verdict that late, is not credited.
  const slow = [
    owner("p1", "2026-12-06T10:00:00.000Z", "Design the hero"),
    assistant("p2", "2026-12-06T10:01:00.000Z", [{ type: "tool_use", name: "Skill", input: { skill: "super-design:design-product-screens" } }, { type: "text", text: "Starting." }]),
    assistant("p3", "2026-12-06T16:30:00.000Z", [{ type: "text", text: "Hero one, after a long run." }]),
    owner("p4", "2026-12-06T16:31:00.000Z", "not good"),
    owner("q1", "2026-12-07T10:00:00.000Z", "Design the footer"),
    assistant("q2", "2026-12-07T10:01:00.000Z", [{ type: "tool_use", name: "Skill", input: { skill: "super-design:design-product-screens" } }, { type: "text", text: "Footer one." }]),
    owner("q3", "2026-12-07T17:00:00.000Z", "approved"),
  ].join("\n");
  const slowTurns = parseClaudeSession(slow, { file: "s3.jsonl", moves: MOVES });
  assert.equal(slowTurns.find((turn) => turn.id === "p3").plugin, null);
  const late = casesOf(slowTurns);
  assert.deepEqual(late.cases, []);
  assert.equal(late.counts.unattributed, 2);
});

test("F1 Codex: a skill read is credited until the owner's next turn and for at most the pairing window, never for the rest of the session", () => {
  const read = (at) => codexLine("event_msg", { type: "item_completed", item: { type: "CommandExecution", id: `x-${at}`, command: ["sed", "-n", "1,200p", "/h/.codex/plugins/cache/market/super-writer/0.4.0/skills/super-writer/SKILL.md"] } }, at);
  const said = (id, text, at) => codexLine("event_msg", { type: "item_completed", item: { type: "AgentMessage", id, content: [{ type: "Text", text }] } }, at);
  const asked = (id, text, at) => codexLine("event_msg", { type: "item_completed", item: { type: "UserMessage", id, content: [{ type: "text", text }] } }, at);
  const lines = [
    codexLine("session_meta", { id: "c-thread-2", cwd: "/work/notes", source: "vscode" }, "2026-12-06T10:00:00.000Z"),
    asked("cu1", "Write the launch note", "2026-12-06T10:00:01.000Z"),
    read("2026-12-06T10:00:05.000Z"),
    said("ca1", "Draft of the note.", "2026-12-06T10:02:00.000Z"),
    asked("cu2", "boring", "2026-12-06T10:03:00.000Z"),
    said("ca2", "Here is the changelog.", "2026-12-06T10:04:00.000Z"),
    asked("cu3", "not good", "2026-12-06T10:05:00.000Z"),
    asked("cu4", "now write the release email", "2026-12-06T10:06:00.000Z"),
    read("2026-12-06T10:07:00.000Z"),
    said("ca3", "Email draft, after a long run.", "2026-12-06T16:30:00.000Z"),
    asked("cu5", "approved", "2026-12-06T16:31:00.000Z"),
  ].join("\n");
  const turns = parseCodexSession(lines, { file: "r.jsonl", moves: MOVES });
  assert.deepEqual(turns.filter((turn) => turn.role === "assistant").map((turn) => [turn.id, turn.plugin]), [["ca1", "super-writer"], ["ca2", null], ["ca3", null]]);
  const built = casesOf(turns);
  assert.deepEqual(creditOf(built), [["super-writer", "super-writer", "reject"]]);
  assert.equal(built.counts.unattributed, 2);
});

test("harvest writes situated cases in the owner's exact words, one store per plugin, and running the same window again adds nothing", async () => {
  const temp = sessionHome();
  const run = (extra = {}) => harvest({ targets: ["super-design", "super-writer"], machine: machine(), env: temp.env, home: temp.home, moves: MOVES, ...WINDOW, ...extra });
  const first = await run();
  assert.deepEqual(first.added, { "super-design": 3, "super-writer": 2 });
  assert.equal(first.files.claude, 1, "the subagent transcript is not read");
  assert.equal(first.files.codex, 2);
  assert.equal(first.counts.no_output_before, 2, "the first request of each session follows no output");

  const design = readStore({ plugin: "super-design", settings: tasteSettings(machine()), env: temp.env });
  assert.deepEqual(design.cases.map((entry) => entry.verdict.kind), ["reject", "approve", "redirect"]);
  const [rejected, , redirected] = design.cases;
  assert.equal(rejected.verdict.words, "not good, too texty: cut the eyebrows");
  assert.equal(rejected.skill, "design-product-screens");
  assert.equal(rejected.situation.product, "example-app");
  assert.equal(rejected.situation.source, "inferred");
  assert.deepEqual(rejected.shown.artifacts, [{ path: "/work/example-app/frames/hero-a.html", sha256: null }]);
  assert.equal(rejected.shown.paired, "assistant-output");
  assert.deepEqual(redirected.verdict.redirect_to, { plugin: "super-writer", skill: null });
  for (const entry of design.cases) assert.doesNotThrow(() => assertValid("taste-case", entry));
  assert.ok(fs.existsSync(path.join(temp.dataHome, "super-design", "taste", "cases.mini.jsonl")));
  assert.equal(fs.statSync(path.join(temp.dataHome, "super-design", "taste", "cases.mini.jsonl")).mode & 0o777, 0o600);

  const writer = readStore({ plugin: "super-writer", settings: tasteSettings(machine()), env: temp.env });
  assert.deepEqual(writer.cases.map((entry) => [entry.verdict.kind, entry.source.host]).sort(), [["approve", "codex"], ["reject", "claude"]]);

  const before = snapshotTree(temp.dataHome);
  const again = await run();
  assert.deepEqual(again.added, { "super-design": 0, "super-writer": 0 });
  assert.equal(again.already, 5);
  const overlap = await run({ since: "2026-12-04T00:00:00.000Z" });
  assert.deepEqual(overlap.added, { "super-design": 0, "super-writer": 0 });
  const changed = diffTrees(before, snapshotTree(temp.dataHome)).filter((change) => !change.includes("harness-kit/taste/harvest.json"));
  assert.deepEqual(changed, [], "only the harvest state moved; no case was written twice");
});

test("harvest --dry-run reads and counts but writes nothing: no cases, no state, no backup", async () => {
  const temp = sessionHome();
  const before = snapshotTree(temp.home);
  const result = await harvest({ targets: ["super-design"], machine: machine(), env: temp.env, home: temp.home, moves: MOVES, ...WINDOW, dryRun: true });
  assert.equal(result.added["super-design"], 3);
  assert.deepEqual(diffTrees(before, snapshotTree(temp.home)), []);
});

test("harvest keeps to its window and its targets: earlier turns, other plugins and output from no plugin are counted, not stored", async () => {
  const temp = sessionHome();
  const result = await harvest({ targets: ["super-design"], machine: machine(), env: temp.env, home: temp.home, moves: MOVES, since: "2026-12-05T09:10:30.000Z", until: WINDOW.until });
  assert.equal(result.added["super-design"], 2, "only the approval and the redirect fall in the window");
  assert.equal(result.counts.other_plugins["super-writer"], 2);
  assert.ok(result.counts.outside_window >= 2);
  const turns = [
    { role: "assistant", at: T("2026-12-05T10:00:00Z"), text: "plain answer", plugin: null, skill: null, artifacts: [], host: "claude", session: "s", id: "a" },
    { role: "owner", at: T("2026-12-05T10:01:00Z"), text: "approved", host: "claude", session: "s", id: "o", cwd: null },
  ];
  const built = casesFromTurns(turns, { targets: ["super-design"], knownPlugins: KNOWN, machineId: "mini", harvestedAt: "2026-12-10T00:00:00.000Z" });
  assert.equal(built.cases.length, 0);
  assert.equal(built.counts.unattributed, 1);
});

test("each plugin keeps its own harvest window: a plugin harvested for the first time looks back 16 days, whatever others did before", async () => {
  const temp = makeTempHome();
  const project = path.join(temp.claudeProfile, "projects", "-work-app");
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, "s-claude-1.jsonl"), `${[
    owner("w0", "2026-12-02T09:00:00.000Z", "write the launch note"),
    assistant("w1", "2026-12-02T09:01:00.000Z", [{ type: "tool_use", name: "Skill", input: { skill: "super-writer:super-writer" } }, { type: "text", text: "Draft." }]),
    owner("w2", "2026-12-02T09:02:00.000Z", "boring"),
    assistant("w3", "2026-12-02T09:03:00.000Z", [{ type: "tool_use", name: "Skill", input: { skill: "super-outer:super-outer" } }, { type: "text", text: "Plan." }]),
    owner("w4", "2026-12-02T09:04:00.000Z", "approved"),
  ].join("\n")}\n`);
  const run = (targets, at) => harvest({ targets, machine: machine(), env: temp.env, home: temp.home, moves: MOVES, now: () => new Date(at) });
  const status = (plugin) => tasteStatus({ plugin, machine: machine(), env: temp.env }).last_harvest;

  // The daily job before super-writer is registered: Super-outer alone, on 3 and 10 Dec.
  const first = await run(["super-outer"], "2026-12-03T07:30:00.000Z");
  assert.equal(first.window.since, "2026-11-17T07:30:00.000Z", "a first harvest looks back 16 days");
  assert.deepEqual(first.added, { "super-outer": 1 });
  assert.equal(first.counts.other_plugins["super-writer"], 1, "super-writer's verdict is seen but not its store's yet");
  const state = JSON.parse(fs.readFileSync(harvestStatePath(temp.env), "utf8"));
  assert.deepEqual(state.plugins, { "super-outer": { last_run_at: "2026-12-03T07:30:00.000Z", last_since: "2026-11-17T07:30:00.000Z", last_until: "2026-12-03T07:30:00.000Z" } });
  const second = await run(["super-outer"], "2026-12-10T07:30:00.000Z");
  assert.equal(second.window.since, "2026-12-02T07:30:00.000Z", "a later harvest starts one day before the last one ended");
  assert.equal(status("super-outer"), "2026-12-10T07:30:00.000Z");
  assert.equal(status("super-writer"), null, "a plugin never harvested has no last harvest");

  // super-writer registered on 11 Dec: its first harvest still finds the 2 Dec verdict.
  const third = await run(["super-outer", "super-writer"], "2026-12-11T07:30:00.000Z");
  assert.deepEqual(third.windows, {
    "super-outer": { since: "2026-12-09T07:30:00.000Z", until: "2026-12-11T07:30:00.000Z" },
    "super-writer": { since: "2026-11-25T07:30:00.000Z", until: "2026-12-11T07:30:00.000Z" },
  });
  assert.equal(third.window.since, "2026-11-25T07:30:00.000Z", "the plugins are read together from the earliest start");
  assert.deepEqual(third.added, { "super-outer": 0, "super-writer": 1 });
  assert.equal(third.already, 1, "reading further back for one plugin never writes another's case twice");
  assert.equal(status("super-writer"), "2026-12-11T07:30:00.000Z");

  // A backfill of an older window never moves a plugin's end back.
  await run(["super-writer"], "2026-12-11T08:00:00.000Z");
  await harvest({ targets: ["super-writer"], machine: machine(), env: temp.env, home: temp.home, moves: MOVES, since: "2026-11-01T00:00:00.000Z", until: "2026-11-20T00:00:00.000Z" });
  assert.equal(JSON.parse(fs.readFileSync(harvestStatePath(temp.env), "utf8")).plugins["super-writer"].last_until, "2026-12-11T08:00:00.000Z");
});

test("a state file from the first taste release (one end for every plugin) never shortens a plugin's first window", () => {
  const end = T("2026-12-11T00:00:00.000Z");
  const day = 24 * 60 * 60 * 1000;
  assert.equal(harvestStart({ state: { last_until: "2026-12-10T00:00:00.000Z" }, plugin: "super-writer", end }), end - 16 * day);
  assert.equal(harvestStart({ state: { last_until: "2026-11-01T00:00:00.000Z" }, plugin: "super-writer", end }), T("2026-10-31T00:00:00.000Z"), "an older shared end reaches further back");
  assert.equal(harvestStart({ state: { plugins: { "super-writer": { last_until: "2026-12-10T00:00:00.000Z" } } }, plugin: "super-writer", end }), T("2026-12-09T00:00:00.000Z"));
  assert.equal(harvestStart({ state: {}, plugin: "super-writer", end }), end - 16 * day);
});

test("harvested cases: one in five by id is a holdout, and a secret in the owner's words is stored redacted", () => {
  const turns = [];
  for (let index = 0; index < 30; index += 1) {
    const minute = String(index * 2).padStart(2, "0");
    turns.push({ role: "assistant", text: `Look ${index}.`, at: T(`2026-12-05T10:${minute}:00Z`), host: "claude", session: "s", id: `a-${index}`, plugin: "super-design", skill: "design-product-screens", artifacts: [], cwd: null });
    turns.push({ role: "owner", text: "approved", at: T(`2026-12-05T10:${minute}:30Z`), host: "claude", session: "s", id: `o-${index}`, plugin: "super-design", skill: "design-product-screens", artifacts: [], cwd: null });
  }
  const secret = `sk-ant-api03-${"Q".repeat(40)}`;
  turns.push({ role: "assistant", text: "Here is the settings screen.", at: T("2026-12-05T11:30:00Z"), host: "claude", session: "s", id: "a-secret", plugin: "super-design", skill: "design-product-screens", artifacts: [], cwd: null });
  turns.push({ role: "owner", text: `not good, and it shows my key ${secret} in the footer`, at: T("2026-12-05T11:31:00Z"), host: "claude", session: "s", id: "o-secret", plugin: "super-design", skill: "design-product-screens", artifacts: [], cwd: null });
  const { cases } = casesFromTurns(turns, { targets: ["super-design"], knownPlugins: KNOWN, machineId: "mini", harvestedAt: "2026-12-10T00:00:00.000Z" });
  assert.equal(cases.length, 31);
  const rule = (id) => Number.parseInt(crypto.createHash("sha256").update(id).digest("hex").slice(0, 8), 16) % HOLDOUT_EVERY === 0;
  for (const entry of cases) assert.equal(entry.holdout, rule(entry.id), entry.id);
  assert.ok(cases.some((entry) => entry.holdout) && cases.some((entry) => !entry.holdout), "the fixture has holdouts and training cases");
  const leaked = cases.find((entry) => entry.verdict.kind === "reject");
  assert.ok(!leaked.verdict.words.includes(secret), "the key is never stored");
  assert.match(leaked.verdict.words, /^not good, and it shows my key \[redacted\] in the footer$/);
});

test("a recorded showing pairs with the verdict that follows it: the case takes its situation, artifacts and thread", async () => {
  const temp = sessionHome();
  const settings = tasteSettings(machine());
  const artifact = path.join(makeTempDir("taste-art-"), "hero-b.png");
  fs.writeFileSync(artifact, "invented frame bytes");
  const event = recordShown({
    plugin: "super-design", settings, env: temp.env, now: () => new Date("2026-12-05T09:09:00.000Z"),
    input: {
      skill: "design-product-screens",
      situation: { product: "example-app", audience: "first-time visitors", purpose: "sign up", surface: "persuade", stage: "round 2", focus: "hero" },
      artifacts: [artifact], thread: "example-hero", round: 2, session: { host: "claude", id: "s-claude-1" }, cwd: "/work/example-app",
    },
  });
  assert.match(event.artifacts[0].sha256, /^[0-9a-f]{64}$/, "the frame is named by path and hash");
  assert.equal(event.situation.details.focus, "hero");
  await harvest({ targets: ["super-design"], machine: machine(), env: temp.env, home: temp.home, moves: MOVES, ...WINDOW });
  const approved = readStore({ plugin: "super-design", settings, env: temp.env }).cases.find((entry) => entry.verdict.kind === "approve");
  assert.equal(approved.shown.paired, "event");
  assert.equal(approved.shown.event_id, event.id);
  assert.equal(approved.situation.surface, "persuade");
  assert.equal(approved.situation.source, "recorded");
  assert.equal(approved.thread, "super-design:example-hero");
  const rejected = readStore({ plugin: "super-design", settings, env: temp.env }).cases.find((entry) => entry.verdict.kind === "reject");
  assert.equal(rejected.shown.paired, "assistant-output", "a showing recorded after a verdict never pairs with it");
});

test("a showing from another session pairs only with the first verdict after it, never with a later round", async () => {
  const temp = sessionHome();
  const settings = tasteSettings(machine());
  const event = recordShown({ plugin: "super-design", settings, env: temp.env, now: () => new Date("2026-12-05T09:04:30.000Z"), input: { situation: { surface: "persuade" }, thread: "elsewhere" } });
  await harvest({ targets: ["super-design"], machine: machine(), env: temp.env, home: temp.home, moves: MOVES, ...WINDOW });
  const cases = readStore({ plugin: "super-design", settings, env: temp.env }).cases;
  assert.equal(cases.find((entry) => entry.verdict.kind === "reject").shown.event_id, event.id, "recorded between the request and the verdict");
  assert.equal(cases.find((entry) => entry.verdict.kind === "approve").shown.event_id, null, "already answered by the earlier verdict");
});

test("record keeps paths and hashes only: content fields are refused, and nothing is written", () => {
  const temp = makeTempHome();
  const settings = tasteSettings(machine());
  const draft = "INVENTED DRAFT: Our product helps teams ship faster. Paragraph two of the invented draft goes on for a while longer than a label.";
  for (const input of [
    { content: "<html>draft</html>" }, { text: "the whole draft" }, { situation: {}, frame: "base64..." },
    // Content tucked inside the situation or the note is refused the same way.
    { situation: { product: "example-app", content: "short" } },
    { situation: { body: "short" } },
    { situation: { details: { text: "short" } } },
    { situation: { product: "example-app", focus: draft } },
    { situation: { audience: "line one\nline two" } },
    { situation: { details: { form: draft } } },
    { situation: { focus: { nested: "x" } } },
    { situation: { "Not A Label": "x" } },
    { situation: Object.fromEntries(Array.from({ length: 13 }, (_, index) => [`part_${index}`, "x"])) },
    { situation: "a sentence" },
    { note: draft.repeat(2) },
    { note: "title\nand the draft below it" },
  ]) {
    assert.throws(() => recordShown({ plugin: "super-design", input, settings, env: temp.env }), (error) => error.code === "taste-record-invalid" && error.exit === 2, JSON.stringify(input).slice(0, 80));
  }
  assert.equal(fs.existsSync(path.join(temp.dataHome, "super-design")), false);
  // Short labels, as the plugins' skills record them, are kept.
  const event = recordShown({
    plugin: "shva", settings, env: temp.env,
    input: { skill: "plan-session", situation: { shown: "session plan", source: "skill", audience: "senior leaders", minutes: 90, topic: "choosing a project" }, note: "round two" },
  });
  assert.deepEqual(event.situation.details, { shown: "session plan", minutes: "90", topic: "choosing a project" });
  assert.equal(event.situation.audience, "senior leaders");
  assert.equal(event.note, "round two");
});

test("a folder store is shared across machines: each writes only its own files, readers take the union, conflict copies are listed not read", async () => {
  const temp = makeTempHome();
  const wiki = path.join(temp.home, "Notes Vault", "_meta", "taste-fit");
  const mini = tasteSettings(machine({ taste: { store: { kind: "folder", path: wiki } } }));
  const macbook = tasteSettings({ machine: "macbook", taste: { store: { kind: "folder", path: wiki } } });
  recordShown({ plugin: "shva", settings: mini, env: temp.env, input: { situation: { product: "course" } } });
  recordShown({ plugin: "shva", settings: macbook, env: temp.env, input: { situation: { product: "course" } } });
  const dir = path.join(wiki, "shva");
  assert.deepEqual(fs.readdirSync(dir).sort(), ["events.macbook.jsonl", "events.mini.jsonl"]);
  fs.writeFileSync(path.join(dir, "events.mini.sync-conflict-20261211-1.jsonl"), "{}\n");
  const store = readStore({ plugin: "shva", settings: mini, env: temp.env });
  assert.equal(store.events.length, 2);
  assert.deepEqual(store.machines, ["macbook", "mini"]);
  assert.deepEqual(store.conflicts, ["events.mini.sync-conflict-20261211-1.jsonl"]);
});

// ---------------------------------------------------------------------------
// Report, lessons, cadence.

let counter = 0;
const verdictCase = ({ plugin = "super-design", kind, words = "", at, thread = "t1", situation = {}, holdout = false, reasons, redirect_to = null }) => {
  counter += 1;
  return {
    schema: "harness-kit/taste-case@1", id: `TC-${counter.toString(16).padStart(16, "0")}`, kind: "verdict", plugin, skill: "design-product-screens",
    situation: { plugin, skill: "design-product-screens", product: null, audience: null, purpose: null, surface: null, stage: null, source: "inferred", ...situation },
    verdict: { kind, words, reasons: reasons ?? (kind === "approve" || kind === "redirect" ? [] : ["too-much-text"]), confidence: "high", redirect_to },
    shown: { paired: "assistant-output", event_id: null, artifacts: [] },
    source: { kind: "claude-session", host: "claude" }, thread, at, harvested_at: at, machine: "mini", holdout,
  };
};
const storeOf = (cases, cycles = [], events = []) => ({ cases, cycles, events, exists: true });

test("report: first-showing acceptance, rounds to approval, rejection reasons and misroutes come from the threads", () => {
  const cases = [
    verdictCase({ kind: "reject", words: "too texty", at: "2026-12-05T09:00:00.000Z", thread: "a" }),
    verdictCase({ kind: "correct", words: "cut the eyebrows", at: "2026-12-05T09:10:00.000Z", thread: "a" }),
    verdictCase({ kind: "approve", words: "ok", at: "2026-12-05T09:20:00.000Z", thread: "a" }),
    verdictCase({ kind: "approve", words: "love it", at: "2026-12-06T09:00:00.000Z", thread: "b", holdout: true }),
    verdictCase({ kind: "redirect", words: "use super-writer", at: "2026-12-07T09:00:00.000Z", thread: "c", reasons: ["misroute"], redirect_to: { plugin: "super-writer", skill: null } }),
    verdictCase({ kind: "approve", words: "go", at: "2026-12-05T09:30:00.000Z", thread: "a" }),
  ];
  const report = tasteReport({ plugin: "super-design", store: storeOf(cases) });
  assert.equal(report.verdicts, 6);
  assert.equal(report.threads, 3, "thread a splits after its approval; the redirect-only thread is not a showing");
  assert.equal(report.first_showing_acceptance, 0.67);
  assert.deepEqual(report.rounds_to_approval, { mean: 1.67, median: 1, approved_threads: 3 });
  assert.deepEqual(report.rejection_reasons.map((row) => [row.reason, row.count]), [["too-much-text", 2]]);
  assert.deepEqual(report.misroutes.map((row) => [row.to, row.count]), [["super-writer", 1]]);
  const holdout = tasteReport({ plugin: "super-design", store: storeOf(cases), split: "holdout" });
  assert.equal(holdout.verdicts, 1);
  assert.equal(tasteReport({ plugin: "super-design", store: storeOf(cases), split: "train" }).verdicts, 5);
  const windowed = tasteReport({ plugin: "super-design", store: storeOf(cases), since: "2026-12-06T00:00:00.000Z" });
  assert.equal(windowed.verdicts, 2);
});

test("a lesson stays scoped to its situation until it recurs in two different situations", () => {
  const inOne = [
    verdictCase({ kind: "reject", at: "2026-12-05T09:00:00.000Z", situation: { product: "glasses-app", surface: "glasses" }, reasons: ["colour"] }),
    verdictCase({ kind: "correct", at: "2026-12-05T10:00:00.000Z", situation: { product: "glasses-app", surface: "glasses" }, reasons: ["colour"] }),
  ];
  const [scoped] = lessons(inOne);
  assert.equal(scoped.scope, "situation");
  assert.equal(scoped.scoped_to, "product=glasses-app|surface=glasses");
  assert.equal(scoped.count, 2);
  const [general] = lessons([...inOne, verdictCase({ kind: "reject", at: "2026-12-06T09:00:00.000Z", situation: { product: "landing-page", surface: "persuade" }, reasons: ["colour"] })]);
  assert.equal(general.scope, "plugin");
  assert.equal(general.scoped_to, null);
  assert.equal(general.situations.length, 2);
  assert.deepEqual(lessons([verdictCase({ kind: "approve", at: "2026-12-05T09:00:00.000Z" })]), [], "approvals teach no rejection lesson");
});

test("an unknown situation never counts as a second situation: unknown cases alone, or beside one known situation, stay scoped", () => {
  const unknownOnly = lessons([
    verdictCase({ kind: "reject", words: "too red", at: "2026-12-05T09:00:00.000Z", thread: "t1", reasons: ["colour"] }),
    verdictCase({ kind: "reject", words: "too red", at: "2026-12-06T09:00:00.000Z", thread: "t2", reasons: ["colour"] }),
  ]);
  assert.deepEqual(unknownOnly.map(({ scope, scoped_to, situations, unknown_situation }) => ({ scope, scoped_to, situations, unknown_situation })), [
    { scope: "situation", scoped_to: null, situations: [], unknown_situation: 2 },
  ]);
  const [beside] = lessons([
    verdictCase({ kind: "reject", at: "2026-12-05T09:00:00.000Z", thread: "t1", situation: { product: "glasses-app" }, reasons: ["colour"] }),
    verdictCase({ kind: "reject", at: "2026-12-06T09:00:00.000Z", thread: "t2", reasons: ["colour"] }),
  ]);
  assert.deepEqual([beside.scope, beside.scoped_to, beside.unknown_situation], ["situation", "product=glasses-app", 1]);
});

/** git in a temp folder with no global or system config. */
const gitIn = (root) => (...args) => {
  const result = spawnSync("git", args, {
    cwd: root, encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: root, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "kit test", GIT_AUTHOR_EMAIL: "kit-test@example.invalid", GIT_COMMITTER_NAME: "kit test", GIT_COMMITTER_EMAIL: "kit-test@example.invalid",
    },
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
};

test("an inferred product is the repository, so two worktrees of one product stay one situation and its lesson stays scoped", () => {
  const dir = makeTempDir("taste-repo-");
  const main = path.join(dir, "glasses-app");
  fs.mkdirSync(path.join(main, "src"), { recursive: true });
  fs.writeFileSync(path.join(main, "src", "app.js"), "export {};\n");
  const git = gitIn(main);
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "init");
  const worktree = path.join(dir, "glasses-app-wt");
  git("worktree", "add", "-q", worktree);
  const productOf = productResolver();
  assert.equal(productOf(main), "glasses-app");
  assert.equal(productOf(worktree), "glasses-app", "a linked worktree is its main checkout's product");
  assert.equal(productOf(path.join(worktree, "src")), "glasses-app");
  assert.equal(productOf(path.join(dir, "gone", "glasses-app", ".claude", "worktrees", "fix-header")), "glasses-app", "a host worktree folder that is gone names its repository");
  assert.equal(productOf(path.join(dir, "gone", "notes")), "notes");

  const turn = (role, text, at, cwd) => ({ role, text, at: T(at), host: "claude", session: `s-${cwd}`, id: `${role}-${at}`, plugin: "super-design", skill: "design-product-screens", artifacts: [], cwd });
  const built = casesFromTurns([
    turn("assistant", "Here is the glasses home screen.", "2026-12-05T10:00:00Z", main),
    turn("owner", "too red", "2026-12-05T10:01:00Z", main),
    turn("assistant", "Here is the settings screen.", "2026-12-06T10:00:00Z", worktree),
    turn("owner", "too red, not good", "2026-12-06T10:01:00Z", worktree),
  ], { targets: ["super-design"], knownPlugins: KNOWN, machineId: "mini", harvestedAt: "2026-12-10T00:00:00.000Z", productOf });
  assert.deepEqual(built.cases.map((entry) => entry.situation.product), ["glasses-app", "glasses-app"]);
  const [lesson] = lessons(built.cases).filter((entry) => entry.reason === "colour");
  assert.deepEqual([lesson.scope, lesson.scoped_to], ["situation", "product=glasses-app"]);

  // Two clones of one product share their origin remote; only its last part is kept, never the host or a credential.
  assert.equal(productResolver({ git: (args) => (args.includes("remote.origin.url") ? "https://user:secret@example.com/Org/Glasses-App.git" : null) })(dir), "Glasses-App");
  assert.equal(repoNameFromRemote("git@example.com:org/notes-site.git"), "notes-site");
  assert.equal(repoNameFromRemote(""), null);
});

test("cadence: two cycles fifteen days apart, then monthly; nothing is due on an empty store; a cycle restarts the clock", () => {
  const settings = tasteSettings(machine({ taste: { cadence: { start: "2026-12-01" } } }));
  const at = (iso) => () => new Date(iso);
  assert.equal(cadenceStatus({ store: storeOf([]), settings: tasteSettings(machine()), now: at("2027-06-01T00:00:00Z") }).due, false);
  const empty = storeOf([verdictCase({ kind: "approve", at: "2026-12-02T00:00:00.000Z" })]);
  assert.equal(cadenceStatus({ store: empty, settings, now: at("2026-12-15T23:59:00Z") }).due, false);
  const first = cadenceStatus({ store: empty, settings, now: at("2026-12-16T00:00:00Z") });
  assert.equal(first.due, true);
  assert.equal(first.next_due.slice(0, 10), "2026-12-16");
  assert.equal(first.interval_days, 15);
  const one = storeOf(empty.cases, [{ at: "2026-12-16T12:00:00.000Z", outcome: "shipped" }]);
  assert.equal(cadenceStatus({ store: one, settings, now: at("2026-12-20T00:00:00Z") }).next_due.slice(0, 10), "2026-12-31");
  const two = storeOf(empty.cases, [{ at: "2026-12-16T12:00:00.000Z" }, { at: "2026-12-31T12:00:00.000Z" }]);
  const monthly = cadenceStatus({ store: two, settings, now: at("2027-01-05T00:00:00Z") });
  assert.equal(monthly.interval_days, 30);
  assert.equal(monthly.next_due.slice(0, 10), "2027-01-30");
});

test("cycle records restart the cadence and the doctor's due note goes away", () => {
  const temp = makeTempHome();
  const config = machine({ taste: { cadence: { start: "2026-11-01" } } });
  const settings = tasteSettings(config);
  recordShown({ plugin: "super-design", settings, env: temp.env, now: () => new Date("2026-11-02T00:00:00.000Z"), input: {} });
  const now = () => new Date("2026-12-11T00:00:00.000Z");
  const [note] = tasteDueNotes({ plugin: "super-design", machine: config, env: temp.env, now });
  assert.match(note, /^taste-fit upgrade due for super-design/);
  assert.throws(() => recordCycle({ plugin: "super-design", input: { outcome: "maybe" }, machine: config, env: temp.env }), (error) => error.exit === 2);
  const cycle = recordCycle({ plugin: "super-design", input: { outcome: "declined", note: "not now" }, machine: config, env: temp.env, now });
  assert.doesNotThrow(() => assertValid("taste-cycle", cycle));
  assert.deepEqual(tasteDueNotes({ plugin: "super-design", machine: config, env: temp.env, now }), []);
  assert.deepEqual(tasteDueNotes({ plugin: "shva", machine: config, env: temp.env, now }), [], "an empty store is never due");
  const status = tasteStatus({ plugin: "super-design", machine: config, env: temp.env, now });
  assert.equal(status.counts.cycles, 1);
  assert.equal(status.cadence.due, false);
});

test("doctor: a due upgrade cycle is a note and never changes the exit code", async () => {
  const world = makeWorld().healthy();
  const store = path.join(world.dataHome, "demo", "taste");
  fs.mkdirSync(store, { recursive: true });
  const old = verdictCase({ plugin: "demo", kind: "approve", at: "2026-01-02T00:00:00.000Z" });
  fs.writeFileSync(path.join(store, "cases.mini.jsonl"), `${JSON.stringify({ ...old, skill: null, situation: { ...old.situation, plugin: "demo", skill: null } })}\n`);
  const report = await world.doctor({ machine: machine({ taste: {} }) });
  const [note] = findingsOf(report, "taste-fit-due");
  assert.equal(note.severity, "note");
  assert.match(note.message, /^taste-fit upgrade due for demo/);
  assert.equal(report.exit_code, 0);
  const quiet = await makeWorld().healthy().doctor();
  assert.deepEqual(findingsOf(quiet, "taste-fit-due"), []);
});

// ---------------------------------------------------------------------------
// Import.

function labelledFiles() {
  const dir = makeTempDir("taste-labels-");
  const design = path.join(dir, "confirmed.jsonl");
  fs.writeFileSync(design, [
    { id: "d-1", plugin: "super-design", label: "rejected", quote: "too texty", why_in_his_words: "too texty", what_judged: "hero, round 2", holdout: false, rules_were_written_from_this: true, situation: { product: "example-app", audience: "students", purpose: "sign up", surface: "persuade", stage: "round 2", focus: "hero" }, artifact_paths: [{ path: "/work/frames/a.png", exists: true }], source: { kind: "claude-session", session_file: "/sessions/x.jsonl", line: 12, timestamp: "2026-12-01T10:00:00Z", cwd: "/work" } },
    { id: "d-2", plugin: "super-design", label: "approved", quote: "ok", holdout: true, situation: { product: "glasses-app", surface: "glasses", stage: "built app" }, date: "2026-11-20" },
    { id: "d-3", plugin: "super-design", label: "unsure" },
    ...["h-1", "h-2", "h-3", "h-4", "h-5", "h-6"].map((id) => ({ id, plugin: "super-design", label: "rejected", quote: "no", holdout: true })),
  ].map((row) => JSON.stringify(row)).join("\n"));
  const candidates = path.join(dir, "candidates.jsonl");
  fs.writeFileSync(candidates, [
    { id: "w-1", plugin: "super-writer", label: "approved", quote: null, what_judged: "published post", holdout: false, source: { kind: "substack-public", url: "https://example.com/p/1" } },
    { id: "w-2", plugin: "super-writer", label: "approved", quote: "fine" },
  ].map((row) => JSON.stringify(row)).join("\n"));
  const confirmed = path.join(dir, "writing-confirmed.jsonl");
  fs.writeFileSync(confirmed, [
    { id: "w-1", label: "approved", label_source: "proposed-accepted", situation: { audience: "practitioners", channel: "substack", form: "essay", purpose: "argue", stage: "published" } },
    { id: "w-2", label: "rejected", exclude: "not his writing" },
  ].map((row) => JSON.stringify(row)).join("\n"));
  const corpus = path.join(dir, "corpus.jsonl");
  fs.writeFileSync(corpus, [
    { id: "c-1", prompt: "make the dashboard for the sales numbers", expected_plugin: "super-design", expected_skill: "build-dashboard", near_miss: false, forbidden: ["shva"], host: "claude" },
    { id: "c-2", prompt: "what time is it in Tokyo", expected_plugin: "none", expected_skill: null, near_miss: true, forbidden: [] },
    { schema: "harness-kit/trigger-case@1", id: "tc-invented-1", prompt: "write a launch post", kind: "invented", expect: { plugin: "super-writer", skill: null, alternatives: [] }, forbid: [], labels_confirmed: true },
  ].map((row) => JSON.stringify(row)).join("\n"));
  return { design, candidates, confirmed, corpus };
}

test("import keeps each labelled row's situation and holdout flag, joins sets by id, honours excludes, and is idempotent", () => {
  const temp = makeTempHome();
  const files = labelledFiles();
  const now = () => new Date("2026-12-11T00:00:00.000Z");
  const first = importSet({ format: "labelled", files: [files.design], machine: machine(), env: temp.env, now });
  assert.deepEqual(first.added, { "super-design": 8 });
  assert.deepEqual(first.skipped, [{ id: "d-3", reason: "no approve or reject label" }]);
  const design = readStore({ plugin: "super-design", settings: tasteSettings(machine()), env: temp.env }).cases;
  const rejected = design.find((entry) => entry.source.set_id === "d-1");
  assert.deepEqual([rejected.situation.product, rejected.situation.surface, rejected.situation.details.focus, rejected.situation.source], ["example-app", "persuade", "hero", "imported"]);
  assert.equal(rejected.verdict.kind, "reject");
  assert.equal(rejected.verdict.words, "too texty");
  assert.equal(rejected.rules_written_from, true);
  assert.equal(rejected.at, "2026-12-01T10:00:00.000Z");
  assert.equal(rejected.holdout, false);
  assert.equal(design.find((entry) => entry.source.set_id === "d-2").holdout, true);
  assert.ok(design.filter((entry) => entry.source.set_id.startsWith("h-")).every((entry) => entry.holdout), "the set's own holdout flags are kept");
  assert.equal(importSet({ format: "labelled", files: [files.design], machine: machine(), env: temp.env, now }).already, 8);

  const writing = importSet({ format: "labelled", files: [files.candidates, files.confirmed], machine: machine(), env: temp.env, now });
  assert.deepEqual(writing.added, { "super-writer": 1 });
  assert.deepEqual(writing.skipped, [{ id: "w-2", reason: "excluded by its set" }]);
  const [post] = readStore({ plugin: "super-writer", settings: tasteSettings(machine()), env: temp.env }).cases;
  assert.equal(post.verdict.words, null, "a published post carries no words");
  assert.equal(post.situation.details.channel, "substack");
});

test("import of the routing corpus writes route cases to the expected plugin's store and skips prompts no plugin should take", () => {
  const temp = makeTempHome();
  const files = labelledFiles();
  const result = importSet({ format: "routing", files: [files.corpus], machine: machine(), env: temp.env });
  assert.deepEqual(result.added, { "super-design": 1, "super-writer": 1 });
  assert.deepEqual(result.skipped.map((entry) => entry.id), ["c-2"]);
  const [route] = readStore({ plugin: "super-design", settings: tasteSettings(machine()), env: temp.env }).cases;
  assert.equal(route.kind, "route");
  assert.deepEqual([route.route.expected_skill, route.route.forbid, route.situation.details.host], ["build-dashboard", ["shva"], "claude"]);
  const only = importSet({ format: "routing", files: [files.corpus], plugin: "super-writer", machine: machine(), env: temp.env, dryRun: true });
  assert.deepEqual(only.added, { "super-writer": 0 });
  assert.equal(only.already, 1);
});

test("import --dry-run writes nothing", () => {
  const temp = makeTempHome();
  const files = labelledFiles();
  const before = snapshotTree(temp.home);
  const result = importSet({ format: "labelled", files: [files.design], machine: machine(), env: temp.env, dryRun: true });
  assert.deepEqual(result.added, { "super-design": 8 });
  assert.deepEqual(diffTrees(before, snapshotTree(temp.home)), []);
});

// ---------------------------------------------------------------------------
// The CLI and the daily job.

function placeConfig(home, plugin = "super-design") {
  const raw = JSON.parse(fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "fixtures", "configs", "super-design.kit.config.json"), "utf8"));
  raw.plugin.id = plugin;
  const dir = path.join(home, "repo", raw.plugin.plugin_root);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "kit.config.json");
  fs.writeFileSync(file, `${JSON.stringify(raw, null, 2)}\n`);
  return file;
}

test("kit taste: record, harvest, report and status work end to end in a temp home", async () => {
  const temp = sessionHome();
  const config = placeConfig(temp.home);
  const env = { ...temp.env, CLAUDE_CODE_SESSION_ID: "s-claude-1" };
  const input = path.join(temp.home, "event.json");
  fs.writeFileSync(input, JSON.stringify({ skill: "design-product-screens", situation: { product: "example-app", surface: "persuade" }, artifacts: ["/work/example-app/frames/hero-a.html"], thread: "hero" }));
  const recorded = await kit(["taste", "record", "--config", config, "--input", input, "--json"], { env, probes: { now: () => new Date("2026-12-05T09:08:00.000Z") } });
  assert.equal(recorded.code, 0, recorded.stderr);
  assert.deepEqual(JSON.parse(recorded.stdout).session, { host: "claude", id: "s-claude-1" });

  const harvested = await kit(["taste", "harvest", "--config", config, "--since", WINDOW.since, "--until", WINDOW.until, "--json"], { env, probes: { tasteRoots: { claudeProfile: temp.claudeProfile, codexHome: temp.codexHome } } });
  assert.equal(harvested.code, 0, harvested.stderr);
  assert.deepEqual(JSON.parse(harvested.stdout).added, { "super-design": 3 });

  const report = await kit(["taste", "report", "--config", config], { env });
  assert.equal(report.code, 0, report.stderr);
  assert.match(report.stdout, /^super-design: 3 verdicts/m);
  const status = await kit(["taste", "status", "--config", config, "--json"], { env });
  assert.equal(status.code, 0, status.stderr);
  const [entry] = JSON.parse(status.stdout);
  assert.deepEqual([entry.counts.cases, entry.counts.events, entry.store.kind], [3, 1, "local"]);
  const usage = await kit(["taste", "record", "--config", config], { env, stdin: JSON.stringify({ content: "draft" }) });
  assert.equal(usage.code, 2);
  assert.match(usage.stderr, /paths and hashes only/);
});

test("kit taste record takes the flags the plugins' skills use (--skill, --situation, --artifact) and then never reads stdin", async () => {
  const temp = makeTempHome();
  const work = makeTempDir("taste-shown-");
  fs.writeFileSync(path.join(work, "plan.md"), "invented plan");
  const noStdin = { isTTY: false, [Symbol.asyncIterator]() { throw new Error("stdin was read"); } };
  // shva's form: a relative artifact, labels beyond the seven, a number.
  const shva = await kit(["taste", "record", "--plugin", "shva", "--skill", "plan-session", "--situation", '{"shown":"session plan","audience":"senior leaders","minutes":90}', "--artifact", "plan.md", "--json"], { env: temp.env, stdin: noStdin, cwd: work });
  assert.equal(shva.code, 0, shva.stderr);
  const event = JSON.parse(shva.stdout);
  assert.deepEqual([event.plugin, event.skill, event.situation.audience, event.situation.details.minutes], ["shva", "plan-session", "senior leaders", "90"]);
  assert.equal(event.artifacts[0].path, path.join(work, "plan.md"));
  assert.match(event.artifacts[0].sha256, /^[0-9a-f]{64}$/);
  // super-design's form: the five situation fields and an absolute artifact.
  const design = await kit(["taste", "record", "--plugin", "super-design", "--skill", "design-product-screens", "--situation", '{"product":"example-app","audience":"first-time visitors","purpose":"inferred: sign up","surface":"persuade","stage":"looks"}', "--artifact", path.join(work, "plan.md")], { env: temp.env, stdin: noStdin, cwd: work });
  assert.equal(design.code, 0, design.stderr);
  assert.equal(readStore({ plugin: "super-design", settings: tasteSettings({}), env: temp.env }).events[0].situation.surface, "persuade");
  for (const situation of ["not json", "[1,2]", '{"body":"the draft"}']) {
    const refused = await kit(["taste", "record", "--plugin", "shva", "--skill", "plan-session", "--situation", situation], { env: temp.env, stdin: noStdin, cwd: work });
    assert.equal(refused.code, 2, situation);
  }
});

test("the daily job harvests only where the machine config sets taste up, and never changes its exit code", async () => {
  const temp = sessionHome();
  const configs = [{ plugin: { id: "super-design" } }];
  const off = await scheduledHarvest({ configs, machine: machine(), env: temp.env, home: temp.home });
  assert.equal(off.ran, false);
  assert.equal(fs.existsSync(path.join(temp.dataHome, "super-design")), false);
  const on = await scheduledHarvest({ configs, machine: machine({ taste: {} }), env: temp.env, home: temp.home, now: () => new Date(WINDOW.until), probes: {} });
  assert.equal(on.ran, true);
  assert.deepEqual(on.result.added, { "super-design": 3 });
  assert.match(on.lines[0], /3 new cases for super-design/);
  const stopped = await scheduledHarvest({ configs: [{ plugin: { id: "super-design" } }], machine: machine({ taste: { daily_harvest: false } }), env: temp.env, home: temp.home });
  assert.equal(stopped.ran, false);

  // Through the CLI: a scheduled self-update run with a fake self-update module.
  const machineFile = path.join(temp.configHome, "harness-kit", "machine.json");
  fs.mkdirSync(path.dirname(machineFile), { recursive: true });
  fs.writeFileSync(machineFile, JSON.stringify({ machine: "mini", taste: {} }));
  const config = placeConfig(temp.home);
  const modules = { "self-update": { selfUpdate: async () => ({ mode: "report-only", entries: [], notices: [], exit_code: 0 }), registryPath: () => path.join(temp.dataHome, "harness-kit", "registry.json"), appendNotice: () => ({}) } };
  const stdout = sink();
  const stderr = sink();
  const code = await main(["self-update", "--config", config, "--trigger", "schedule", "--json"], { env: temp.env, modules, stdout, stderr });
  assert.equal(code, 0, stderr.text);
  assert.equal(JSON.parse(stdout.text).taste.ran, true);
});
