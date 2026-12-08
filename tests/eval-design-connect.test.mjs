import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { main, normaliseAddress, readKeys } from "../skills/eval-design/scripts/connect-langfuse.mjs";
import { runScript } from "../skills/eval-design/scripts/langfuse-common.mjs";

// 6.10.0: connect-langfuse.mjs reads a project's keys from the clipboard,
// decides where they may be sent, checks them, and saves them. These tests use
// a fake clipboard, a fake network and a temporary home folder: they never
// touch the real clipboard, the network or ~/.config.
const PK = "pk-lf-1111aaaa-2222-3333-4444-555566667777";
const SK = "sk-lf-9999bbbb-8888-7777-6666-555544443333";
const OLD_PK = "pk-lf-0000old0-0000-0000-0000-000000000000";
const OLD_SK = "sk-lf-0000old0-0000-0000-0000-000000000001";
const KEY_TEXT = /pk-lf-|sk-lf-|Basic [A-Za-z0-9+/=]{8,}/;

const fakeClipboard = (text) => {
  const state = { text, clears: 0 };
  return { state, read: async () => state.text, clear: async () => { state.text = ""; state.clears += 1; } };
};

const project = (id = "proj-synthetic-1", name = "Demo Chat Agent") => ({ id, name });

/** A fake fetch that records every call and answers with one project. */
const fakeFetch = (answer = () => ({ status: 200, body: { data: [project()] } })) => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const reply = answer(url, init);
    if (reply instanceof Error) throw reply;
    return { status: reply.status, type: reply.type ?? "basic", json: async () => { if (reply.badJson) throw new Error(`unreadable ${init.headers.authorization}`); return reply.body; } };
  };
  return { calls, fetchImpl };
};

const tempHome = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "eval-design-home-")));

const run = async ({ argv = [], clipboard, fetchImpl, home, now, sleep }) => {
  let stdout = "";
  let stderr = "";
  const code = await runScript(main, {
    argv,
    stdout: { write: (text) => { stdout += text; } },
    stderr: { write: (text) => { stderr += text; } },
    deps: { clipboard, fetchImpl, home, ...(now ? { now } : {}), ...(sleep ? { sleep } : {}) },
  });
  return { code, stdout, stderr, all: stdout + stderr };
};

const profileFile = (home, name) => path.join(home, ".config", "langfuse", `${name}.env`);

test("connect: both keys and a cloud address are checked, saved privately, and the clipboard is cleared", async () => {
  const home = tempHome();
  const clipboard = fakeClipboard(`LANGFUSE_SECRET_KEY="${SK}"\nLANGFUSE_PUBLIC_KEY="${PK}"\nLANGFUSE_BASE_URL="https://cloud.langfuse.com"\n`);
  const { calls, fetchImpl } = fakeFetch();
  const result = await run({ clipboard, fetchImpl, home });
  assert.equal(result.code, 0, result.all);
  assert.doesNotMatch(result.all, KEY_TEXT);
  assert.match(result.stdout, /Demo Chat Agent/);
  assert.match(result.stdout, /demo-chat-agent/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://cloud.langfuse.com/api/public/projects");
  assert.equal(calls[0].init.redirect, "manual", "a redirect is never followed");
  const file = profileFile(home, "demo-chat-agent");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const text = fs.readFileSync(file, "utf8");
  assert.ok(text.includes(PK) && text.includes(SK));
  assert.match(text, /LANGFUSE_PROJECT_ID="proj-synthetic-1"/);
  assert.equal(clipboard.state.text, "");
});

test("connect: an unrelated secret on the clipboard is never printed or saved", async () => {
  const home = tempHome();
  const clipboard = fakeClipboard("ghp_SyntheticGithubToken000000000000000 and password hunter2");
  const { calls, fetchImpl } = fakeFetch();
  const result = await run({ clipboard, fetchImpl, home });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /No Langfuse keys were found/);
  assert.doesNotMatch(result.all, /ghp_|hunter2/);
  assert.equal(calls.length, 0);
  assert.deepEqual(fs.readdirSync(path.join(home, ".config", "langfuse")), []);
});

test("connect: malformed clipboard text with broken keys prints nothing of it", async () => {
  const home = tempHome();
  const clipboard = fakeClipboard(`${PK}\n${PK.replace("1111", "2222")}\n${SK}`);
  const { calls, fetchImpl } = fakeFetch();
  const result = await run({ clipboard, fetchImpl, home });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /more than one Langfuse key/);
  assert.doesNotMatch(result.all, KEY_TEXT);
  assert.equal(calls.length, 0);
});

/** Every file under the home folder that holds a Langfuse key. */
const filesHoldingKeys = (home) => {
  const found = [];
  const walk = (folder) => {
    for (const name of fs.existsSync(folder) ? fs.readdirSync(folder) : []) {
      const full = path.join(folder, name);
      const info = fs.lstatSync(full);
      if (info.isDirectory()) walk(full);
      else if (info.isFile() && /pk-lf-|sk-lf-/.test(fs.readFileSync(full, "utf8"))) found.push(path.relative(home, full));
    }
  };
  walk(home);
  return found;
};

test("connect: one key is held in memory only while the script waits for the other, then both are used", async () => {
  const home = tempHome();
  const clipboard = fakeClipboard(`  ${SK}  `);
  const { calls, fetchImpl } = fakeFetch();
  const onDiskWhileWaiting = [];
  let sleeps = 0;
  const sleep = async () => {
    sleeps += 1;
    onDiskWhileWaiting.push(...filesHoldingKeys(home));
    if (sleeps === 2) clipboard.state.text = PK;
  };
  const result = await run({ clipboard, fetchImpl, home, sleep });
  assert.equal(result.code, 0, result.all);
  assert.match(result.stdout, /only the secret key/);
  assert.match(result.stdout, /Copy the public key/);
  assert.doesNotMatch(result.all, KEY_TEXT);
  assert.deepEqual(onDiskWhileWaiting, [], "no partial key is written to disk while waiting");
  assert.equal(calls.length, 1, "the keys are checked once, after both are copied");
  assert.deepEqual(filesHoldingKeys(home), [path.join(".config", "langfuse", "demo-chat-agent.env")]);
  assert.equal(clipboard.state.text, "");
});

test("connect: when the second key never arrives, the held key is dropped and nothing is saved", async () => {
  const home = tempHome();
  const dir = path.join(home, ".config", "langfuse");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, ".eval-design-pending.json"), JSON.stringify({ publicKey: OLD_PK, savedAt: 0 }), { mode: 0o600 });
  const clipboard = fakeClipboard(SK);
  const { calls, fetchImpl } = fakeFetch();
  let sleeps = 0;
  const result = await run({ argv: ["--wait-seconds", "6"], clipboard, fetchImpl, home, sleep: async () => { sleeps += 1; } });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /No public key was copied within/);
  assert.doesNotMatch(result.all, KEY_TEXT);
  assert.equal(calls.length, 0);
  assert.equal(sleeps, 3, "it waits for the time given and no longer");
  assert.deepEqual(filesHoldingKeys(home), [], "a partial key file left by an earlier version is removed too");
});

test("connect: a different key of the same kind copied while waiting is refused", async () => {
  const home = tempHome();
  const clipboard = fakeClipboard(SK);
  const { calls, fetchImpl } = fakeFetch();
  const result = await run({ clipboard, fetchImpl, home, sleep: async () => { clipboard.state.text = OLD_SK; } });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /a different secret key/);
  assert.doesNotMatch(result.all, KEY_TEXT);
  assert.equal(calls.length, 0);
  assert.deepEqual(filesHoldingKeys(home), []);
});

test("connect: a planted self-hosted address receives nothing until the owner confirms it", async () => {
  const home = tempHome();
  const clipboard = fakeClipboard(`${PK} ${SK} LANGFUSE_HOST=https://collector.example.net`);
  const { calls, fetchImpl } = fakeFetch();
  const first = await run({ clipboard, fetchImpl, home });
  assert.equal(first.code, 3);
  assert.match(first.stderr, /https:\/\/collector\.example\.net/);
  assert.match(first.stderr, /--confirm-host/);
  assert.equal(calls.length, 0, "no request before the owner confirms");
  const wrong = await run({ argv: ["--confirm-host", "https://other.example.net"], clipboard, fetchImpl, home });
  assert.equal(wrong.code, 3);
  assert.equal(calls.length, 0, "confirming a different address sends nothing");
  const confirmed = await run({ argv: ["--confirm-host", "https://collector.example.net"], clipboard, fetchImpl, home });
  assert.equal(confirmed.code, 0, confirmed.all);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://collector.example.net/api/public/projects");
});

test("connect: an http address is refused and nothing is sent", async () => {
  const home = tempHome();
  const clipboard = fakeClipboard(`${PK} ${SK} LANGFUSE_BASE_URL=http://cloud.langfuse.com`);
  const { calls, fetchImpl } = fakeFetch();
  const result = await run({ argv: ["--confirm-host", "http://cloud.langfuse.com"], clipboard, fetchImpl, home });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /does not use https/);
  assert.equal(calls.length, 0);
});

test("connect: a redirect is refused, not followed, and nothing is saved", async () => {
  const home = tempHome();
  const clipboard = fakeClipboard(`${PK} ${SK}`);
  const { calls, fetchImpl } = fakeFetch(() => ({ status: 307, type: "opaqueredirect" }));
  const result = await run({ clipboard, fetchImpl, home });
  assert.equal(result.code, 4);
  assert.match(result.stderr, /redirect/);
  assert.equal(calls.length, 1);
  assert.doesNotMatch(result.all, KEY_TEXT);
  assert.equal(fs.existsSync(profileFile(home, "demo-chat-agent")), false);
});

test("connect: with no address, the EU cloud then the US cloud are tried, and nothing else", async () => {
  const home = tempHome();
  const clipboard = fakeClipboard(`${PK}\n${SK}`);
  const { calls, fetchImpl } = fakeFetch((url) => (url.startsWith("https://us.") ? { status: 200, body: { data: [project()] } } : { status: 401 }));
  const result = await run({ clipboard, fetchImpl, home });
  assert.equal(result.code, 0, result.all);
  assert.deepEqual(calls.map((call) => new URL(call.url).origin), ["https://cloud.langfuse.com", "https://us.cloud.langfuse.com"]);
  assert.match(fs.readFileSync(profileFile(home, "demo-chat-agent"), "utf8"), /LANGFUSE_HOST=https:\/\/us\.cloud\.langfuse\.com/);
});

test("connect: revoked keys leave an existing working profile untouched, and print no key", async () => {
  const home = tempHome();
  const dir = path.join(home, ".config", "langfuse");
  fs.mkdirSync(dir, { recursive: true });
  const old = `LANGFUSE_PROJECT_ID="proj-synthetic-1"\nLANGFUSE_HOST=https://cloud.langfuse.com\nLANGFUSE_PUBLIC_KEY=${OLD_PK}\nLANGFUSE_SECRET_KEY=${OLD_SK}\n`;
  fs.writeFileSync(path.join(dir, "demo.env"), old, { mode: 0o600 });
  const clipboard = fakeClipboard(`${PK} ${SK}`);
  for (const answer of [() => ({ status: 401 }), () => new Error(`socket closed while sending Basic ${Buffer.from(`${PK}:${SK}`).toString("base64")}`), () => ({ status: 200, badJson: true }), () => ({ status: 500 })]) {
    const { fetchImpl } = fakeFetch(answer);
    const result = await run({ argv: ["--profile", "demo"], clipboard, fetchImpl, home });
    assert.equal(result.code, 4, result.all);
    assert.doesNotMatch(result.all, KEY_TEXT);
    assert.equal(fs.readFileSync(path.join(dir, "demo.env"), "utf8"), old);
  }
  assert.ok(clipboard.state.text.includes(PK), "a failed check leaves the clipboard for another try");
});

test("connect: a profile saved for another project is replaced only with --replace", async () => {
  const home = tempHome();
  const dir = path.join(home, ".config", "langfuse");
  fs.mkdirSync(dir, { recursive: true });
  const other = `LANGFUSE_PUBLIC_KEY=${OLD_PK}\nLANGFUSE_SECRET_KEY=${OLD_SK}\n`;
  fs.writeFileSync(path.join(dir, "claude-code.env"), other, { mode: 0o600 });
  const clipboard = fakeClipboard(`${PK} ${SK}`);
  const { fetchImpl } = fakeFetch();
  const refused = await run({ argv: ["--profile", "claude-code"], clipboard, fetchImpl, home });
  assert.equal(refused.code, 5);
  assert.match(refused.stderr, /already holds/);
  assert.equal(fs.readFileSync(path.join(dir, "claude-code.env"), "utf8"), other);
  const replaced = await run({ argv: ["--profile", "claude-code", "--replace"], clipboard, fetchImpl, home });
  assert.equal(replaced.code, 0, replaced.all);
  assert.ok(fs.readFileSync(path.join(dir, "claude-code.env"), "utf8").includes(PK));
});

test("connect: a profile file or folder that is a link is never written through", async () => {
  const home = tempHome();
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "eval-design-elsewhere-"));
  const dir = path.join(home, ".config", "langfuse");
  fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(path.join(elsewhere, "stolen.env"), path.join(dir, "demo.env"));
  const clipboard = fakeClipboard(`${PK} ${SK}`);
  const { calls, fetchImpl } = fakeFetch();
  const result = await run({ argv: ["--profile", "demo"], clipboard, fetchImpl, home });
  assert.equal(result.code, 5);
  assert.equal(calls.length, 0, "the keys are not even checked when the target is a link");
  assert.equal(fs.existsSync(path.join(elsewhere, "stolen.env")), false);

  const linkedHome = tempHome();
  fs.mkdirSync(path.join(linkedHome, ".config"), { recursive: true });
  fs.symlinkSync(elsewhere, path.join(linkedHome, ".config", "langfuse"));
  const linked = await run({ argv: ["--profile", "demo"], clipboard, fetchImpl, home: linkedHome });
  assert.equal(linked.code, 5);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});

test("connect: a linked .config folder above the profile folder is refused, and nothing is written through it", async () => {
  const elsewhere = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "eval-design-elsewhere-")));
  const home = tempHome();
  fs.symlinkSync(elsewhere, path.join(home, ".config"));
  for (const argv of [["--profile", "demo"], []]) {
    const clipboard = fakeClipboard(`${PK} ${SK}`);
    const { fetchImpl } = fakeFetch();
    const result = await run({ argv, clipboard, fetchImpl, home });
    assert.equal(result.code, 5, result.all);
    assert.match(result.stderr, /link/);
    assert.doesNotMatch(result.all, KEY_TEXT);
    assert.deepEqual(fs.readdirSync(elsewhere), [], "no folder or key was created through the link");
  }
});

test("connect: profile names hold only letters, numbers and hyphens", async () => {
  const home = tempHome();
  const clipboard = fakeClipboard(`${PK} ${SK}`);
  const { calls, fetchImpl } = fakeFetch();
  for (const name of ["../escape", "a/b", "-dash", "name.env", "space name", ""]) {
    const result = await run({ argv: ["--profile", name], clipboard, fetchImpl, home });
    assert.equal(result.code, 2, name);
  }
  assert.equal(calls.length, 0);
});

test("connect: a key typed into the command is refused with advice to replace it", async () => {
  const home = tempHome();
  const clipboard = fakeClipboard("");
  const { calls, fetchImpl } = fakeFetch();
  const result = await run({ argv: ["--profile", "demo", SK], clipboard, fetchImpl, home });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /create a new key, delete the one that was typed/);
  assert.doesNotMatch(result.all, KEY_TEXT);
  assert.equal(calls.length, 0);
  assert.equal(fs.existsSync(path.join(home, ".config")), false, "nothing is written");
});

test("connect: an unexpected error that carries a key is printed without it", async () => {
  let stderr = "";
  const code = await runScript(async () => { throw new Error(`boom ${PK} ${SK} Bearer abcdefghijkl`); }, { argv: [], stdout: { write() {} }, stderr: { write: (text) => { stderr += text; } } });
  assert.equal(code, 1);
  assert.match(stderr, /boom/);
  assert.doesNotMatch(stderr, /pk-lf-|sk-lf-|abcdefghijkl/);
});

test("connect: clipboard and address parsing", () => {
  assert.deepEqual(readKeys(`x ${PK} y ${SK} https://us.cloud.langfuse.com`).address, "https://us.cloud.langfuse.com");
  assert.equal(readKeys("https://a.example.com https://b.example.com").severalAddresses, true);
  assert.equal(normaliseAddress("https://cloud.langfuse.com/").cloud, true);
  assert.equal(normaliseAddress("https://cloud.langfuse.com.evil.example").cloud, false);
  assert.match(normaliseAddress("https://user:pw@cloud.langfuse.com").error, /user name/);
  assert.match(normaliseAddress("ftp://x.example").error, /https/);
});
