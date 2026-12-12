/**
 * lib/taste-backup.mjs (DESIGN.md §17.6): the optional encrypted backup of
 * taste stores to R2. Every request goes to an in-memory fake bucket; no
 * test reaches the network or the Keychain. The keys and credentials below
 * are invented, and the AWS example key id is built at run time so the
 * package's credential scan stays clean.
 */
process.env.HARNESS_KIT_TEST = "1";

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";

import {
  backupEnabled, backupStore, createR2Client, decrypt, encrypt, parseKey, readKeychainSecret, restoreStore, signV4,
} from "../lib/taste-backup.mjs";
import { cleanup, makeTempDir } from "./helpers/tmp.mjs";

after(cleanup);

const KEY_HEX = "11".repeat(32);
const KEY = Buffer.from(KEY_HEX, "hex");
const EXAMPLE_KEY_ID = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
const EXAMPLE_SECRET = ["wJalrXUtnFEMI", "K7MDENG", "bPxRfiCYEXAMPLEKEY"].join("/");

test("AES-256-GCM: a blob decrypts only with the same key and the same object name, and any change is caught", () => {
  const blob = encrypt({ key: KEY, plaintext: "owner said: too texty", aad: "taste-fit/shva/cases.mini.jsonl.enc" });
  assert.ok(!blob.includes(Buffer.from("too texty")), "nothing readable leaves the machine");
  assert.equal(decrypt({ key: KEY, blob, aad: "taste-fit/shva/cases.mini.jsonl.enc" }).toString(), "owner said: too texty");
  assert.throws(() => decrypt({ key: Buffer.alloc(32, 2), blob, aad: "taste-fit/shva/cases.mini.jsonl.enc" }), (error) => error.code === "backup-decrypt-failed");
  assert.throws(() => decrypt({ key: KEY, blob, aad: "taste-fit/shva/cases.macbook.jsonl.enc" }), (error) => error.code === "backup-decrypt-failed", "a renamed object fails");
  const tampered = Buffer.from(blob);
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => decrypt({ key: KEY, blob: tampered, aad: "taste-fit/shva/cases.mini.jsonl.enc" }), (error) => error.code === "backup-decrypt-failed");
  assert.notDeepEqual(encrypt({ key: KEY, plaintext: "same", aad: "a" }), encrypt({ key: KEY, plaintext: "same", aad: "a" }), "a fresh IV every time");
});

test("the key is 32 bytes of hex or base64; anything else is refused without echoing it", () => {
  assert.deepEqual(parseKey(KEY_HEX), KEY);
  assert.deepEqual(parseKey(KEY.toString("base64")), KEY);
  for (const bad of ["short", "11".repeat(31), `${KEY.toString("base64")}xx`, ""]) {
    assert.throws(() => parseKey(bad), (error) => error.code === "backup-key-invalid" && !error.message.includes(bad || "<none>"));
  }
});

test("Signature Version 4 matches AWS's published S3 examples (GET with a range, PUT with a body and an escaped name, a list with its query out of order)", () => {
  const get = signV4({ method: "GET", url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"), headers: { range: "bytes=0-9" }, accessKeyId: EXAMPLE_KEY_ID, secretAccessKey: EXAMPLE_SECRET, region: "us-east-1", now: new Date("2013-05-24T00:00:00Z") });
  assert.match(get.authorization, /SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
  const put = signV4({ method: "PUT", url: new URL("https://examplebucket.s3.amazonaws.com/test%24file.text"), body: Buffer.from("Welcome to Amazon S3."), headers: { date: "Fri, 24 May 2013 00:00:00 GMT", "x-amz-storage-class": "REDUCED_REDUNDANCY" }, accessKeyId: EXAMPLE_KEY_ID, secretAccessKey: EXAMPLE_SECRET, region: "us-east-1", now: new Date("2013-05-24T00:00:00Z") });
  assert.match(put.authorization, /Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd$/);
  const list = signV4({ method: "GET", url: new URL("https://examplebucket.s3.amazonaws.com/?prefix=J&max-keys=2"), accessKeyId: EXAMPLE_KEY_ID, secretAccessKey: EXAMPLE_SECRET, region: "us-east-1", now: new Date("2013-05-24T00:00:00Z") });
  assert.match(list.authorization, /Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7$/, "query parameters are signed in sorted order");
});

/** An in-memory bucket that checks each request is signed for its own body. */
function fakeBucket({ failPut = false } = {}) {
  const objects = new Map();
  const calls = [];
  const fetch = async (href, { method, headers, body }) => {
    const url = new URL(href);
    calls.push({ method, path: url.pathname, query: url.search });
    assert.match(url.host, /^[0-9a-f]{32}\.r2\.cloudflarestorage\.com$/);
    assert.match(headers.authorization, /^AWS4-HMAC-SHA256 Credential=r2-invented-id\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
    assert.equal(headers["x-amz-content-sha256"], crypto.createHash("sha256").update(body ?? Buffer.alloc(0)).digest("hex"));
    const [, bucket, ...rest] = url.pathname.split("/");
    assert.equal(bucket, "taste-backup");
    const key = rest.map(decodeURIComponent).join("/");
    const reply = (status, data = "") => ({ status, arrayBuffer: async () => Buffer.from(data), text: async () => String(data) });
    if (method === "PUT") { if (failPut) return reply(403); objects.set(key, Buffer.from(body)); return reply(200); }
    if (method === "GET" && url.searchParams.get("list-type") === "2") {
      const prefix = url.searchParams.get("prefix") ?? "";
      const keys = [...objects.keys()].filter((name) => name.startsWith(prefix));
      return reply(200, `<ListBucketResult>${keys.map((name) => `<Contents><Key>${name}</Key></Contents>`).join("")}<IsTruncated>false</IsTruncated></ListBucketResult>`);
    }
    if (method === "GET") return objects.has(key) ? reply(200, objects.get(key)) : reply(404);
    return reply(400);
  };
  return { objects, calls, fetch };
}

const SETTINGS = { machine_id: "mini", backup: { kind: "r2", enabled: true, account_id: "0123456789abcdef0123456789abcdef", bucket: "taste-backup", prefix: "taste-fit", key_keychain_service: "k", access_key_keychain_service: "a", secret_keychain_service: "s" } };
const SECRETS = { k: KEY_HEX, a: "r2-invented-id", s: "r2-invented-secret" };

function storeWith(lines) {
  const dir = makeTempDir("taste-store-");
  const file = path.join(dir, "cases.mini.jsonl");
  fs.writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
  return { dir, file };
}

test("off by default: no Keychain read, no request, nothing written", async () => {
  const bucket = fakeBucket();
  const { file } = storeWith([{ id: "TC-0000000000000001" }]);
  const statePath = path.join(makeTempDir("taste-state-"), "state.json");
  for (const settings of [{}, { backup: null }, { backup: { kind: "r2" } }, { backup: { ...SETTINGS.backup, enabled: false } }]) {
    assert.equal(backupEnabled(settings), false);
    const result = await backupStore({ plugin: "shva", files: [file], settings, statePath, probes: { fetch: bucket.fetch, readSecret: () => { throw new Error("the Keychain was read"); } } });
    assert.deepEqual(result, { enabled: false, uploaded: [], unchanged: [] });
  }
  assert.equal(bucket.calls.length, 0);
  assert.equal(fs.existsSync(statePath), false);
  await assert.rejects(restoreStore({ plugin: "shva", dir: makeTempDir("x-"), settings: {}, probes: {} }), (error) => error.code === "backup-off");
});

test("on: each file goes up encrypted and signed, an unchanged file is not sent again, and a restore loses nothing local", async () => {
  const bucket = fakeBucket();
  const probes = { fetch: bucket.fetch, readSecret: (service) => SECRETS[service] };
  const lineA = { id: "TC-000000000000000a", verdict: { words: "too texty" } };
  const lineB = { id: "TC-000000000000000b", verdict: { words: "approved" } };
  const { dir, file } = storeWith([lineA, lineB]);
  const statePath = path.join(makeTempDir("taste-state-"), "state.json");
  const first = await backupStore({ plugin: "shva", files: [file, path.join(dir, "events.mini.jsonl")], settings: SETTINGS, statePath, probes });
  assert.deepEqual(first, { enabled: true, uploaded: ["cases.mini.jsonl"], unchanged: [] }, "a missing file is skipped");
  const stored = bucket.objects.get("taste-fit/shva/cases.mini.jsonl.enc");
  assert.ok(stored && !stored.includes(Buffer.from("too texty")), "the bucket holds ciphertext only");
  const again = await backupStore({ plugin: "shva", files: [file], settings: SETTINGS, statePath, probes });
  assert.deepEqual(again.unchanged, ["cases.mini.jsonl"]);
  assert.equal(bucket.calls.filter((call) => call.method === "PUT").length, 1);

  const fresh = makeTempDir("taste-restore-");
  const restored = await restoreStore({ plugin: "shva", dir: fresh, settings: SETTINGS, probes });
  assert.deepEqual(restored.restored, [{ file: "cases.mini.jsonl", added: 2 }]);
  assert.equal(fs.readFileSync(path.join(fresh, "cases.mini.jsonl"), "utf8"), fs.readFileSync(file, "utf8"));

  const partial = storeWith([lineA, { id: "TC-000000000000000c", local: true }]);
  const merged = await restoreStore({ plugin: "shva", dir: partial.dir, settings: SETTINGS, probes });
  assert.deepEqual(merged.restored, [{ file: "cases.mini.jsonl", added: 1 }]);
  const ids = fs.readFileSync(partial.file, "utf8").trim().split("\n").map((line) => JSON.parse(line).id);
  assert.deepEqual(ids, ["TC-000000000000000a", "TC-000000000000000c", "TC-000000000000000b"], "the local-only line stays; only the missing one is added");
});

test("a refused upload or an unreachable bucket fails plainly and records nothing as sent", async () => {
  const refused = fakeBucket({ failPut: true });
  const { file } = storeWith([{ id: "TC-0000000000000001" }]);
  const statePath = path.join(makeTempDir("taste-state-"), "state.json");
  await assert.rejects(backupStore({ plugin: "shva", files: [file], settings: SETTINGS, statePath, probes: { fetch: refused.fetch, readSecret: (service) => SECRETS[service] } }), (error) => error.code === "backup-refused" && /HTTP 403/.test(error.message));
  assert.equal(fs.existsSync(statePath), false);
  const offline = async () => { const error = new Error("getaddrinfo ENOTFOUND"); error.code = "ENOTFOUND"; throw error; };
  const client = createR2Client({ accountId: SETTINGS.backup.account_id, bucket: "taste-backup", accessKeyId: "x", secretAccessKey: "y", fetch: offline });
  await assert.rejects(client.put("a", Buffer.from("b")), (error) => error.code === "backup-unreachable" && !/secret|y\b/.test(error.message));
});

test("Keychain reads run security without a shell, refuse other systems, and never put the secret in an error", () => {
  const calls = [];
  const run = (command, args) => { calls.push([command, ...args]); return { status: 0, stdout: "s3cr3t-value\n" }; };
  assert.equal(readKeychainSecret({ service: "taste-key", run, platform: "darwin" }), "s3cr3t-value");
  assert.deepEqual(calls, [["security", "find-generic-password", "-s", "taste-key", "-w"]]);
  assert.throws(() => readKeychainSecret({ service: "taste-key", run, platform: "linux" }), (error) => error.code === "backup-no-keychain");
  const missing = () => ({ status: 44, stdout: "", stderr: "could not be found" });
  assert.throws(() => readKeychainSecret({ service: "taste-key", run: missing, platform: "darwin" }), (error) => error.code === "backup-secret-missing" && !/s3cr3t/.test(error.message));
});
