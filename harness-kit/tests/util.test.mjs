/**
 * lib/util.mjs (DESIGN.md §3.1). Temp folders only; the real home is never
 * read or written.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  EXIT, KitError, MAX_JSONL_LINE_BYTES, acquireLock, appendJsonl, configHome, dataHome, envForHome, expandHome, findOnPath, firstLine,
  gitBlobSha1, globToRegExp, kitDataDir, matchesAny, newId, nowIso, pluginDataDir, readJson, readJsonl, redact, resolveHome,
  sha256Hex, splitCommand, stableStringify, writeJsonAtomic,
} from "../lib/util.mjs";
import { cleanup, diffTrees, makeTempDir, makeTempHome, snapshotTree } from "./helpers/tmp.mjs";

after(cleanup);

const UTIL = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "lib", "util.mjs");
const modeOf = (target) => fs.statSync(target).mode & 0o777;

test("EXIT holds the kit-wide exit codes and cannot change", () => {
  assert.deepEqual({ ...EXIT }, { ok: 0, failed: 1, usage: 2, pendingReview: 3, noHost: 4 });
  assert.ok(Object.isFrozen(EXIT));
});

test("KitError carries code, exit and details", () => {
  const plain = new KitError("config-missing", "No config");
  assert.ok(plain instanceof Error);
  assert.equal(plain.name, "KitError");
  assert.equal(plain.code, "config-missing");
  assert.equal(plain.exit, 1);
  assert.equal(plain.details, undefined);
  const usage = new KitError("bad-flag", "Unknown flag", { exit: EXIT.usage, details: { flag: "--x" } });
  assert.equal(usage.exit, 2);
  assert.deepEqual(usage.details, { flag: "--x" });
});

test("expandHome expands ~ and ~/x from env.HOME and leaves other values alone", () => {
  const env = { HOME: "/tmp/h" };
  assert.equal(expandHome("~", env), "/tmp/h");
  assert.equal(expandHome("~/a/b", env), "/tmp/h/a/b");
  assert.equal(expandHome("~other/a", env), "~other/a");
  assert.equal(expandHome("/abs/~/x", env), "/abs/~/x");
  assert.equal(expandHome("rel", env), "rel");
  assert.equal(expandHome(undefined, env), undefined);
});

test("dataHome and configHome: kit variable, then XDG, then the home default; relative values ignored", () => {
  const home = "/tmp/h";
  assert.equal(dataHome({ HOME: home }), "/tmp/h/.local/share");
  assert.equal(configHome({ HOME: home }), "/tmp/h/.config");
  assert.equal(dataHome({ HOME: home, XDG_DATA_HOME: "/x/data" }), "/x/data");
  assert.equal(configHome({ HOME: home, XDG_CONFIG_HOME: "/x/config" }), "/x/config");
  assert.equal(dataHome({ HOME: home, XDG_DATA_HOME: "/x/data", HARNESS_KIT_DATA_HOME: "/k/data" }), "/k/data");
  assert.equal(configHome({ HOME: home, XDG_CONFIG_HOME: "/x/c", HARNESS_KIT_CONFIG_HOME: "~/kc" }), "/tmp/h/kc");
  assert.equal(dataHome({ HOME: home, XDG_DATA_HOME: "relative/data" }), "/tmp/h/.local/share");
  assert.equal(kitDataDir({ HOME: home }), "/tmp/h/.local/share/harness-kit");
});

test("pluginDataDir: <PLUGIN>_DATA_DIR wins, else <data>/<plugin>; a bad id is a usage error", () => {
  const env = { HOME: "/tmp/h", HARNESS_KIT_DATA_HOME: "/d" };
  assert.equal(pluginDataDir("super-design", env), "/d/super-design");
  assert.equal(pluginDataDir("super-outer", { ...env, SUPER_OUTER_DATA_DIR: "/so" }), "/so");
  assert.equal(pluginDataDir("shva", { ...env, SHVA_DATA_DIR: "~/shva-data" }), "/tmp/h/shva-data");
  for (const bad of ["", "Shva", "../x", "a_b", undefined]) {
    assert.throws(() => pluginDataDir(bad, env), (error) => error instanceof KitError && error.code === "bad-plugin-id" && error.exit === 2);
  }
});

test("resolveHome: absolute and real; HARNESS_KIT_TEST=1 refuses the real home", () => {
  const temp = makeTempHome();
  const linkParent = makeTempDir();
  const link = path.join(linkParent, "home-link");
  fs.symlinkSync(temp.home, link);
  assert.equal(resolveHome(link, temp.env), temp.home);
  assert.equal(resolveHome(undefined, temp.env), temp.home, "falls back to env.HOME");
  assert.equal(resolveHome("~", temp.env), temp.home);
  assert.throws(() => resolveHome(os.homedir(), temp.env), (error) => error.code === "real-home-refused" && error.exit === 2);
  assert.throws(() => resolveHome(undefined, { ...temp.env, HOME: os.homedir() }), (error) => error.code === "real-home-refused");
  // Without the test flag the real home is allowed (resolution only; nothing is written).
  assert.equal(resolveHome(os.homedir(), {}), fs.realpathSync(os.homedir()));
});

test("C-2: with HARNESS_KIT_TEST=1 a data or config folder inside the real home is refused, so no kit test can write there", () => {
  const temp = makeTempHome();
  const real = os.userInfo().homedir;
  const realEnv = { ...temp.env, HOME: real };
  delete realEnv.HARNESS_KIT_DATA_HOME;
  delete realEnv.HARNESS_KIT_CONFIG_HOME;
  const refused = (error) => error.code === "real-home-refused" && error.exit === EXIT.usage;
  assert.throws(() => dataHome(realEnv), refused);
  assert.throws(() => configHome(realEnv), refused);
  assert.throws(() => kitDataDir(realEnv), refused);
  assert.throws(() => pluginDataDir("demo", realEnv), refused);
  assert.throws(() => pluginDataDir("demo", { ...temp.env, DEMO_DATA_DIR: path.join(real, ".local", "share", "demo") }), refused);
  assert.throws(() => dataHome({ ...temp.env, HARNESS_KIT_DATA_HOME: path.join(real, ".local", "share") }), refused);
  // A test's own HOME is never mistaken for the real home, and without the flag nothing is refused (resolution only).
  assert.equal(dataHome(temp.env), temp.dataHome);
  assert.equal(dataHome({ HOME: real }), path.join(real, ".local", "share"));
});

test("C-1: envForHome points HOME at another home and leaves the environment's own home alone", () => {
  const temp = makeTempHome();
  const trial = makeTempHome({ prefix: "harness-kit-trial-" });
  assert.equal(envForHome(temp.home, temp.env), temp.env);
  assert.equal(envForHome(undefined, temp.env), temp.env);
  const other = envForHome(trial.home, { ...temp.env, HARNESS_KIT_DATA_HOME: undefined });
  assert.equal(other.HOME, trial.home);
  assert.equal(kitDataDir(other), path.join(trial.home, ".local", "share", "harness-kit"));
  assert.equal(envForHome(trial.home, temp.env).HARNESS_KIT_DATA_HOME, temp.env.HARNESS_KIT_DATA_HOME, "an explicitly set folder stays where it was set");
});

test("readJson returns the fallback on a missing or invalid file", () => {
  const dir = makeTempDir();
  const good = path.join(dir, "good.json");
  const bad = path.join(dir, "bad.json");
  fs.writeFileSync(good, '{"a":1}');
  fs.writeFileSync(bad, "{nope");
  assert.deepEqual(readJson(good), { a: 1 });
  assert.equal(readJson(bad), null);
  assert.deepEqual(readJson(bad, { fallback: true }), { fallback: true });
  assert.equal(readJson(path.join(dir, "missing.json"), 7), 7);
});

test("writeJsonAtomic writes indented JSON with one final newline, 0600 file, 0700 folders, no temp file left", () => {
  const dir = makeTempDir();
  const file = path.join(dir, "a", "b", "state.json");
  writeJsonAtomic(file, { z: 1, a: [1, 2] });
  assert.equal(fs.readFileSync(file, "utf8"), '{\n  "z": 1,\n  "a": [\n    1,\n    2\n  ]\n}\n');
  assert.equal(modeOf(file), 0o600);
  assert.equal(modeOf(path.join(dir, "a")), 0o700);
  assert.equal(modeOf(path.join(dir, "a", "b")), 0o700);
  writeJsonAtomic(file, { replaced: true });
  assert.deepEqual(readJson(file), { replaced: true });
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["state.json"]);
  writeJsonAtomic(path.join(dir, "open.json"), [], { mode: 0o644 });
  assert.equal(modeOf(path.join(dir, "open.json")), 0o644);
});

test("appendJsonl appends one line per value and refuses a line over 64 KiB, leaving the file unchanged", () => {
  const dir = makeTempDir();
  const file = path.join(dir, "deep", "ledger.jsonl");
  appendJsonl(file, { n: 1 });
  appendJsonl(file, { n: 2, text: "line\nbreak" });
  assert.equal(fs.readFileSync(file, "utf8"), '{"n":1}\n{"n":2,"text":"line\\nbreak"}\n');
  assert.equal(modeOf(file), 0o600);
  assert.equal(modeOf(path.dirname(file)), 0o700);
  const before = fs.readFileSync(file);
  const huge = { text: "x".repeat(MAX_JSONL_LINE_BYTES) };
  assert.throws(() => appendJsonl(file, huge), (error) => error instanceof KitError && error.code === "line-too-long");
  assert.deepEqual(fs.readFileSync(file), before);
  // Exactly at the limit (newline included) is allowed.
  const overhead = Buffer.byteLength(`${JSON.stringify({ text: "" })}\n`);
  appendJsonl(file, { text: "y".repeat(MAX_JSONL_LINE_BYTES - overhead) });
  assert.equal(readJsonl(file).entries.length, 3);
});

test("appendJsonl from 12 processes at once gives only whole lines", async () => {
  const dir = makeTempDir();
  const file = path.join(dir, "ledger.jsonl");
  const script = `import { appendJsonl } from ${JSON.stringify(UTIL)};\n// With -e, process.argv is [node, ...args].\nconst [file, id] = process.argv.slice(1);\nfor (let i = 0; i < 25; i += 1) appendJsonl(file, { id, i, pad: "p".repeat(2000) });\n`;
  const children = Array.from({ length: 12 }, (_, id) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script, file, String(id)], { cwd: dir, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`child ${id} exited ${code}: ${stderr}`))));
  }));
  await Promise.all(children);
  const { entries, bad_lines } = readJsonl(file);
  assert.deepEqual(bad_lines, []);
  assert.equal(entries.length, 12 * 25);
  for (let id = 0; id < 12; id += 1) assert.equal(entries.filter((entry) => entry.id === String(id)).length, 25);
});

test("readJsonl reports bad lines by 1-based number and treats a missing file as empty", () => {
  const dir = makeTempDir();
  const file = path.join(dir, "x.jsonl");
  fs.writeFileSync(file, '{"a":1}\n\nnot json\n{"b":2}\n{"cut":');
  assert.deepEqual(readJsonl(file), { entries: [{ a: 1 }, { b: 2 }], bad_lines: [3, 5] });
  assert.deepEqual(readJsonl(path.join(dir, "missing.jsonl")), { entries: [], bad_lines: [] });
});

test("sha256Hex and gitBlobSha1 match known values", () => {
  assert.equal(sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(sha256Hex(Buffer.from("abc")), sha256Hex("abc"));
  assert.equal(gitBlobSha1(Buffer.alloc(0)), "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
  assert.equal(gitBlobSha1(Buffer.from("hello\n")), "ce013625030ba8dba906f756967f9e9ca394464a");
  const git = spawnSync("git", ["hash-object", "--stdin"], { input: "kité bytes\n", encoding: "utf8" });
  if (git.status === 0) assert.equal(gitBlobSha1(Buffer.from("kité bytes\n")), git.stdout.trim());
});

test("stableStringify sorts keys at every depth and otherwise follows JSON.stringify", () => {
  const a = { b: 1, a: { d: [3, { z: 1, y: 2 }], c: null }, "10": "ten", "2": "two" };
  const b = { "2": "two", a: { c: null, d: [3, { y: 2, z: 1 }] }, "10": "ten", b: 1 };
  assert.equal(stableStringify(a), stableStringify(b));
  assert.equal(stableStringify(a), '{"10":"ten","2":"two","a":{"c":null,"d":[3,{"y":2,"z":1}]},"b":1}');
  assert.deepEqual(JSON.parse(stableStringify(a)), a);
  assert.equal(stableStringify({ u: undefined, f: () => 1, n: NaN, d: new Date(0), arr: [undefined] }), '{"arr":[null],"d":"1970-01-01T00:00:00.000Z","n":null}');
  const sorted = { a: 1, b: [1, { c: 2 }], e: {}, f: [] };
  assert.equal(stableStringify(sorted, 2), JSON.stringify(sorted, null, 2));
  assert.equal(stableStringify("text"), '"text"');
  const loop = {};
  loop.self = loop;
  assert.throws(() => stableStringify(loop), TypeError);
});

test("newId has the prefix, a base36 time and 8 hex, and does not repeat", () => {
  const id = newId("L", { now: () => 1_765_000_000_000 });
  assert.match(id, /^L-[0-9a-z]+-[0-9a-f]{8}$/);
  assert.equal(id.split("-")[1], (1_765_000_000_000).toString(36));
  const many = new Set(Array.from({ length: 200 }, () => newId("X")));
  assert.equal(many.size, 200);
});

test("acquireLock: one holder at a time; takeover only from a dead holder or an expired lease", () => {
  const dir = path.join(makeTempDir(), "locks", "self-update");
  const release = acquireLock(dir, { waitMs: 0 });
  assert.equal(typeof release, "function");
  assert.equal(modeOf(dir), 0o700);
  assert.equal(acquireLock(dir, { waitMs: 50 }), null, "a live holder with a valid lease blocks");
  release();
  assert.equal(fs.existsSync(dir), false);

  // A dead holder: the lock is taken over at once.
  const dead = spawnSync(process.execPath, ["-e", "process.exit(0)"]).pid;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "owner.json"), JSON.stringify({ pid: dead, at: Date.now(), lease_ms: 600_000, token: "old" }));
  const fromDead = acquireLock(dir, { waitMs: 0 });
  assert.equal(typeof fromDead, "function");
  fromDead();

  // A live holder whose lease ran out (clock injected): taken over; the old release must not remove the new lock.
  let clock = 1_000_000;
  const now = () => clock;
  const first = acquireLock(dir, { waitMs: 0, leaseMs: 1000, now });
  clock += 500;
  assert.equal(acquireLock(dir, { waitMs: 0, now }), null);
  clock += 1000;
  const second = acquireLock(dir, { waitMs: 0, now });
  assert.equal(typeof second, "function");
  first();
  assert.equal(fs.existsSync(dir), true, "a stale holder's release leaves the new lock");
  second();
  assert.equal(fs.existsSync(dir), false);
});

test("acquireLock: a lock taken between the stale check and the takeover is left alone (11 Dec CI: 23 of 24 filings counted)", () => {
  const dir = path.join(makeTempDir(), "locks", "env");
  const dead = spawnSync(process.execPath, ["-e", "process.exit(0)"]).pid;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "owner.json"), JSON.stringify({ pid: dead, at: Date.now(), lease_ms: 600_000, token: "old" }));
  // The caller has seen the dead holder. Before it clears that lock, the holder's
  // release runs and a live process takes the lock: the folder now holds a new owner.
  let replaced = 0;
  const beforeTakeover = () => {
    if (replaced++) return;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "owner.json"), JSON.stringify({ pid: process.pid, at: Date.now(), lease_ms: 600_000, token: "live" }));
  };
  assert.equal(acquireLock(dir, { waitMs: 50, beforeTakeover }), null, "the live holder's lock still blocks");
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "owner.json"), "utf8")).token, "live", "the live lock is untouched");
  assert.deepEqual(fs.readdirSync(path.dirname(dir)), ["env"], "nothing is left beside the lock");

  // The stale lock itself, still in place at the takeover, is cleared as before.
  fs.writeFileSync(path.join(dir, "owner.json"), JSON.stringify({ pid: dead, at: Date.now(), lease_ms: 600_000, token: "old" }));
  const release = acquireLock(dir, { waitMs: 0, beforeTakeover: () => {} });
  assert.equal(typeof release, "function");
  release();
  assert.deepEqual(fs.readdirSync(path.dirname(dir)), []);
});

test("redact removes every secret shape in DESIGN.md §3.12 and keeps ordinary text", () => {
  // Built at run time so this file never holds a token shape (the package scanner refuses those).
  const fake = (...parts) => parts.join("");
  const secrets = {
    anthropic: fake("sk-", "ant-api03-AbCdEf123456_-xyz"),
    openai: fake("sk-", "proj1234567890abcdefXYZ"),
    github: fake("gh", "p_", "a1".repeat(20)),
    githubPat: fake("github", "_pat_", "B2".repeat(32)),
    google: fake("AI", "za", "c3".repeat(12)),
    slack: fake("xo", "xb-", "1234567890-abcdef"),
  };
  for (const [kind, secret] of Object.entries(secrets)) {
    const out = redact(`failed with ${secret} today`);
    assert.ok(!out.includes(secret), `${kind} survived: ${out}`);
    assert.match(out, /\[redacted\]/);
  }
  assert.equal(redact("Authorization: Bearer abcdef.123456-xyz"), "Authorization: Bearer [redacted]");
  assert.equal(redact("GH_TOKEN=gho_short export"), "GH_TOKEN=[redacted] export");
  assert.equal(redact("api_key='two words' next"), "api_key=[redacted] next");
  assert.equal(redact('OPENROUTER_API_KEY="v a l" done'), "OPENROUTER_API_KEY=[redacted] done");
  assert.equal(redact('{"apiKey": "abc\\"def", "name": "kit"}'), '{"apiKey": "[redacted]", "name": "kit"}');
  assert.equal(redact('{"client_secret":"s3cr3t"}'), '{"client_secret":"[redacted]"}');
  assert.equal(redact(`blob ${"Zm9v".repeat(10)} end`), "blob [redacted] end");
  const plain = "claude plugin install shva@shva --scope user exited 1: marketplace not found";
  assert.equal(redact(plain), plain);
  assert.equal(redact("ask-later-task-12345678901234567890 stays readable"), "ask-later-task-12345678901234567890 stays readable");
  assert.equal(redact(undefined), "");
});

test("findOnPath looks in PATH, then ~/.local/bin and the usual folders, without running anything", () => {
  const temp = makeTempHome();
  const bin = makeTempDir();
  const tool = path.join(bin, "kit-fake-tool");
  fs.writeFileSync(tool, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "kit-not-executable"), "data", { mode: 0o644 });
  const env = { ...temp.env, PATH: bin };
  assert.equal(findOnPath("kit-fake-tool", env), tool);
  assert.equal(findOnPath("kit-not-executable", env), null);
  assert.equal(findOnPath(tool, {}), tool);
  assert.equal(findOnPath("./kit-fake-tool", env), null);
  assert.equal(findOnPath("", env), null);
  const localBin = path.join(temp.home, ".local", "bin");
  fs.mkdirSync(localBin, { recursive: true });
  fs.writeFileSync(path.join(localBin, "kit-local-only"), "#!/bin/sh\n", { mode: 0o755 });
  assert.equal(findOnPath("kit-local-only", { ...temp.env, PATH: "" }), path.join(localBin, "kit-local-only"));
});

test("splitCommand groups quotes and expands nothing", () => {
  assert.deepEqual(splitCommand('node "${CLAUDE_PLUGIN_ROOT}/hooks/x.mjs" UserPromptSubmit'), ["node", "${CLAUDE_PLUGIN_ROOT}/hooks/x.mjs", "UserPromptSubmit"]);
  assert.deepEqual(splitCommand("a  'b c'  \"\" d"), ["a", "b c", "", "d"]);
  assert.deepEqual(splitCommand(""), []);
  assert.deepEqual(splitCommand(undefined), []);
});

test("firstLine gives the first non-blank line, trimmed and capped", () => {
  assert.equal(firstLine("\n\n  error: boom  \nmore"), "error: boom");
  assert.equal(firstLine("x".repeat(300)).length, 240);
  assert.equal(firstLine("abcdef", 3), "abc");
  assert.equal(firstLine(null), "");
});

test("globToRegExp and matchesAny: **, *, ?, {a,b} over POSIX paths", () => {
  const cases = [
    ["**/.DS_Store", ".DS_Store", true], ["**/.DS_Store", "a/b/.DS_Store", true], ["**/.DS_Store", "a/x.DS_Store", false],
    [".in_use/**", ".in_use/123", true], [".in_use/**", ".in_use/a/b", true], [".in_use/**", "x/.in_use/1", false],
    ["skills/*/SKILL.md", "skills/a/SKILL.md", true], ["skills/*/SKILL.md", "skills/a/b/SKILL.md", false],
    ["skills/**/SKILL.md", "skills/SKILL.md", true], ["skills/**/SKILL.md", "skills/a/b/SKILL.md", true],
    ["tests/*.test.mjs", "tests/util.test.mjs", true], ["tests/*.test.mjs", "tests/helpers/tmp.mjs", false],
    ["file?.txt", "file1.txt", true], ["file?.txt", "file/.txt", false], ["file?.txt", "file12.txt", false],
    ["{src,lib}/**/*.mjs", "lib/util.mjs", true], ["{src,lib}/**/*.mjs", "src/a/b.mjs", true], ["{src,lib}/**/*.mjs", "bin/kit.mjs", false],
    ["a.{json,{md,txt}}", "a.txt", true], ["a.{json,{md,txt}}", "a.js", false],
    ["harness-kit/(x)+[y].md", "harness-kit/(x)+[y].md", true], ["harness-kit/(x)+[y].md", "harness-kit/xx[y].md", false],
    ["**", "anything/at/all", true], ["docs/**", "docs", false],
  ];
  for (const [glob, candidate, expected] of cases) {
    assert.equal(globToRegExp(glob).test(candidate), expected, `${glob} vs ${candidate}`);
  }
  assert.equal(matchesAny("plugins/x/.DS_Store", [".in_use/**", "**/.DS_Store"]), true);
  assert.equal(matchesAny("plugins/x/SKILL.md", [".in_use/**", "**/.DS_Store"]), false);
  assert.equal(matchesAny("x", []), false);
});

test("nowIso accepts a Date or epoch milliseconds", () => {
  assert.equal(nowIso(() => new Date(0)), "1970-01-01T00:00:00.000Z");
  assert.equal(nowIso(() => 86_400_000), "1970-01-02T00:00:00.000Z");
  assert.match(nowIso(), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

test("tmp helpers: a temp home never carries the real host variables, and snapshots see every change", () => {
  const temp = makeTempHome({ hostVars: true });
  assert.equal(temp.env.HOME, temp.home);
  assert.equal(temp.env.HARNESS_KIT_TEST, "1");
  assert.equal(temp.env.SUPER_OUTER_JEV, "off");
  assert.equal(temp.env.CLAUDE_CONFIG_DIR, temp.claudeProfile);
  assert.equal(temp.env.CODEX_HOME, temp.codexHome);
  assert.ok(!Object.hasOwn(makeTempHome().env, "CLAUDE_CONFIG_DIR"));
  assert.ok(!temp.home.startsWith(fs.realpathSync(os.homedir()) + path.sep));
  const before = snapshotTree(temp.home);
  assert.deepEqual(snapshotTree(path.join(temp.home, "missing")), {});
  fs.writeFileSync(path.join(temp.claudeProfile, "settings.json"), "{}\n");
  fs.symlinkSync("nowhere", path.join(temp.home, "dangling"));
  const after1 = snapshotTree(temp.home);
  assert.deepEqual(diffTrees(before, after1), ["added .claude/settings.json", "added dangling"]);
  assert.deepEqual(after1.dangling, { type: "symlink", target: "nowhere" });
  fs.writeFileSync(path.join(temp.claudeProfile, "settings.json"), "{\"a\":1}\n");
  assert.deepEqual(diffTrees(after1, snapshotTree(temp.home)), ["changed .claude/settings.json"]);
  temp.cleanup();
  assert.equal(fs.existsSync(temp.home), false);
});
