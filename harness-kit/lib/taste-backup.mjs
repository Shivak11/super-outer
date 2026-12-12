/**
 * Encrypted backup of taste stores to Cloudflare R2 (DESIGN.md §17.6).
 *
 * Off unless the machine config says `taste.backup.enabled: true`, and then
 * only for the person who set up the bucket and the key: nothing here has a
 * default bucket, account or key. Every file is encrypted on this machine
 * with AES-256-GCM before it leaves; the object name is bound into the
 * ciphertext as additional data, so a blob renamed in the bucket fails to
 * decrypt. The key and the bucket credentials come from the macOS Keychain
 * (`security find-generic-password -s <service> -w`) into memory only; they
 * are never printed, logged or written.
 *
 * R2 speaks the S3 API at https://<account>.r2.cloudflarestorage.com with
 * region "auto" and AWS Signature Version 4 (Cloudflare R2 docs, checked
 * 11 Dec 2026). Requests go through an injectable `fetch`, so the tests run
 * against a fake bucket and never reach the network.
 *
 * Node >= 20, ESM, no dependencies.
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { EXIT, KitError, readJson, writeJsonAtomic } from "./util.mjs";

export const BLOB_MAGIC = Buffer.from("HKTB1", "ascii");
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** A 32-byte key from base64 or hex text. Throws KitError("backup-key-invalid") for anything else (the text is never echoed). */
export function parseKey(text) {
  const raw = String(text ?? "").trim();
  let key = null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) key = Buffer.from(raw, "hex");
  else if (/^[A-Za-z0-9+/_-]{42,44}={0,2}$/.test(raw)) key = Buffer.from(raw.replaceAll("-", "+").replaceAll("_", "/"), "base64");
  if (!key || key.length !== 32) throw new KitError("backup-key-invalid", "The backup key in the Keychain is not 32 bytes of base64 or hex, so nothing was encrypted or sent.");
  return key;
}

/** MAGIC | iv (12) | tag (16) | ciphertext. `aad` (the object name) is authenticated, not stored. */
export function encrypt({ key, plaintext, aad = "" }) {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(String(aad), "utf8"));
  const body = Buffer.concat([cipher.update(Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(String(plaintext), "utf8")), cipher.final()]);
  return Buffer.concat([BLOB_MAGIC, iv, cipher.getAuthTag(), body]);
}

/** The plaintext of a blob from encrypt(). Throws KitError("backup-decrypt-failed") on a wrong key, a wrong name or any change. */
export function decrypt({ key, blob, aad = "" }) {
  const data = Buffer.isBuffer(blob) ? blob : Buffer.from(blob);
  if (data.length < BLOB_MAGIC.length + IV_BYTES + TAG_BYTES || !data.subarray(0, BLOB_MAGIC.length).equals(BLOB_MAGIC)) {
    throw new KitError("backup-decrypt-failed", "A backup object is not in the taste backup format.");
  }
  const iv = data.subarray(BLOB_MAGIC.length, BLOB_MAGIC.length + IV_BYTES);
  const tag = data.subarray(BLOB_MAGIC.length + IV_BYTES, BLOB_MAGIC.length + IV_BYTES + TAG_BYTES);
  const body = data.subarray(BLOB_MAGIC.length + IV_BYTES + TAG_BYTES);
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(Buffer.from(String(aad), "utf8"));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    throw new KitError("backup-decrypt-failed", "A backup object could not be decrypted: the key differs or the object was changed or renamed.");
  }
}

// ---------------------------------------------------------------------------
// AWS Signature Version 4 (the S3 API R2 speaks).

const hmac = (key, text) => crypto.createHmac("sha256", key).update(text, "utf8").digest();
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const encodeSegment = (text) => encodeURIComponent(text).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

/** "20261211T090000Z" and "20261211" for a Date. */
export function amzDates(date) {
  const iso = date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  return { amzDate: iso, shortDate: iso.slice(0, 8) };
}

/**
 * Headers for one signed request: host, x-amz-date, x-amz-content-sha256 and Authorization.
 * `url` is a URL whose path is already encoded segment by segment.
 */
export function signV4({ method, url, body = Buffer.alloc(0), accessKeyId, secretAccessKey, region = "auto", service = "s3", now = new Date(), headers = {} }) {
  const { amzDate, shortDate } = amzDates(now);
  const payloadHash = sha256(body);
  const all = { ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()])), host: url.host, "x-amz-date": amzDate, "x-amz-content-sha256": payloadHash };
  const names = Object.keys(all).sort();
  const canonicalHeaders = names.map((name) => `${name}:${all[name]}\n`).join("");
  const signedHeaders = names.join(";");
  const query = [...url.searchParams.entries()]
    .map(([k, v]) => [encodeSegment(k), encodeSegment(v)])
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`).join("&");
  const canonicalRequest = [method, url.pathname, query, canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${shortDate}/${region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonicalRequest)].join("\n");
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, shortDate), region), service), "aws4_request");
  const signature = crypto.createHmac("sha256", signingKey).update(stringToSign, "utf8").digest("hex");
  return { ...all, authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}` };
}

/**
 * A minimal R2 client: put, get and list for one bucket.
 *   fetch: Probe<(url, { method, headers, body }) => Promise<{ status, arrayBuffer(), text() }>>   (globalThis.fetch)
 */
export function createR2Client({ accountId, bucket, accessKeyId, secretAccessKey, fetch: fetchImpl = globalThis.fetch, now = () => new Date() }) {
  if (typeof fetchImpl !== "function") throw new KitError("backup-no-fetch", "This Node has no fetch, so the backup cannot run.");
  const base = `https://${accountId}.r2.cloudflarestorage.com`;
  const objectUrl = (key) => new URL(`${base}/${encodeSegment(bucket)}/${key.split("/").map(encodeSegment).join("/")}`);
  const send = async (method, url, body) => {
    const headers = signV4({ method, url, body: body ?? Buffer.alloc(0), accessKeyId, secretAccessKey, now: now() });
    delete headers.host;
    let response;
    try {
      response = await fetchImpl(url.href, { method, headers, body: body ?? undefined });
    } catch (error) {
      throw new KitError("backup-unreachable", `The backup bucket could not be reached (${error?.code ?? error?.name ?? "network error"}). Nothing was changed there.`);
    }
    return response;
  };
  const fail = (what, status) => new KitError("backup-refused", `The backup bucket refused the ${what} (HTTP ${status}). Check the bucket name and the access key's permissions.`);
  return {
    async put(key, body) {
      const response = await send("PUT", objectUrl(key), body);
      if (response.status < 200 || response.status >= 300) throw fail("upload", response.status);
      return true;
    },
    async get(key) {
      const response = await send("GET", objectUrl(key));
      if (response.status === 404) return null;
      if (response.status < 200 || response.status >= 300) throw fail("download", response.status);
      return Buffer.from(await response.arrayBuffer());
    },
    async list(prefix) {
      const keys = [];
      let token = null;
      for (let page = 0; page < 100; page += 1) {
        const url = new URL(`${base}/${encodeSegment(bucket)}`);
        url.searchParams.set("list-type", "2");
        url.searchParams.set("prefix", prefix);
        if (token) url.searchParams.set("continuation-token", token);
        const response = await send("GET", url);
        if (response.status < 200 || response.status >= 300) throw fail("listing", response.status);
        const xml = await response.text();
        for (const match of xml.matchAll(/<Key>([^<]*)<\/Key>/g)) keys.push(unescapeXml(match[1]));
        const next = /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)?.[1];
        if (!/<IsTruncated>true<\/IsTruncated>/.test(xml) || !next) break;
        token = unescapeXml(next);
      }
      return keys;
    },
  };
}

const unescapeXml = (text) => text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&apos;", "'").replaceAll("&amp;", "&");

/**
 * The secret in a Keychain service, read without a shell. Never printed or logged.
 *   run: Probe<spawnSync>; platform: process.platform
 */
export function readKeychainSecret({ service, run = spawnSync, platform = process.platform }) {
  if (platform !== "darwin") throw new KitError("backup-no-keychain", "The taste backup reads its key from the macOS Keychain, and this is not a Mac, so nothing was sent.");
  if (!service) throw new KitError("backup-config", "A Keychain service for the taste backup is not named in the machine config.", { exit: EXIT.usage });
  const result = run("security", ["find-generic-password", "-s", service, "-w"], { encoding: "utf8", input: "", timeout: 15_000 });
  const value = String(result?.stdout ?? "").replace(/\r?\n$/, "");
  if (result?.error || result?.status !== 0 || !value) {
    throw new KitError("backup-secret-missing", `The Keychain has no readable entry for the service ${service}, so nothing was sent.`);
  }
  return value;
}

/** True only when the machine config switches the backup on. */
export function backupEnabled(settings) {
  return settings?.backup?.kind === "r2" && settings.backup.enabled === true;
}

const objectPrefix = (settings, plugin) => `${String(settings.backup.prefix ?? "taste-fit").replace(/\/+$/, "")}/${plugin}/`;

function clientFrom(settings, probes) {
  const secret = probes.readSecret ?? ((service) => readKeychainSecret({ service }));
  const key = parseKey(secret(settings.backup.key_keychain_service));
  const client = probes.client ?? createR2Client({
    accountId: settings.backup.account_id,
    bucket: settings.backup.bucket,
    accessKeyId: secret(settings.backup.access_key_keychain_service),
    secretAccessKey: secret(settings.backup.secret_keychain_service),
    fetch: probes.fetch ?? globalThis.fetch,
    now: probes.now ?? (() => new Date()),
  });
  return { key, client };
}

/**
 * Uploads this machine's store files of one plugin, each encrypted, when its
 * bytes changed since the last upload (sha256 kept in `statePath`).
 *   files: [absolute path] (this machine's own files only)
 * Returns { enabled, uploaded: [name], unchanged: [name] }. With the backup
 * off it returns { enabled: false } and touches nothing: no Keychain read,
 * no request.
 */
export async function backupStore({ plugin, files, settings, statePath, probes = {} }) {
  if (!backupEnabled(settings)) return { enabled: false, uploaded: [], unchanged: [] };
  const { key, client } = clientFrom(settings, probes);
  const state = readJson(statePath, null) ?? { uploaded: {} };
  const uploaded = [];
  const unchanged = [];
  for (const file of files) {
    let bytes;
    try { bytes = fs.readFileSync(file); } catch (error) { if (error.code === "ENOENT") continue; throw error; }
    const objectKey = `${objectPrefix(settings, plugin)}${path.basename(file)}.enc`;
    const digest = sha256(bytes);
    if (state.uploaded[objectKey] === digest) { unchanged.push(path.basename(file)); continue; }
    await client.put(objectKey, encrypt({ key, plaintext: bytes, aad: objectKey }));
    state.uploaded[objectKey] = digest;
    uploaded.push(path.basename(file));
  }
  if (uploaded.length) writeJsonAtomic(statePath, state);
  return { enabled: true, uploaded, unchanged };
}

/**
 * Brings a plugin's store back from the bucket into `dir`. Nothing local is
 * lost: a file missing here is written whole; for a file present here, only
 * the lines whose id it lacks are added. Returns { restored: [{ file, added }] }.
 */
export async function restoreStore({ plugin, dir, settings, probes = {} }) {
  if (!backupEnabled(settings)) throw new KitError("backup-off", "The taste backup is off on this machine, so there is nothing to restore from. Set taste.backup in the machine config first.", { exit: EXIT.usage });
  const { key, client } = clientFrom(settings, probes);
  const prefix = objectPrefix(settings, plugin);
  const restored = [];
  for (const objectKey of await client.list(prefix)) {
    const name = objectKey.slice(prefix.length).replace(/\.enc$/, "");
    if (!/^(events|cases|cycles)\.[a-z0-9][a-z0-9-]{0,30}\.jsonl$/.test(name)) continue;
    const blob = await client.get(objectKey);
    if (!blob) continue;
    const text = decrypt({ key, blob, aad: objectKey }).toString("utf8");
    const target = path.join(dir, name);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    let local = null;
    try { local = fs.readFileSync(target, "utf8"); } catch (error) { if (error.code !== "ENOENT") throw error; }
    const idOf = (line) => { try { return JSON.parse(line)?.id ?? null; } catch { return null; } };
    const have = new Set((local ?? "").split("\n").map(idOf).filter(Boolean));
    const lines = text.split("\n").filter((line) => line.trim() && idOf(line) && !have.has(idOf(line)));
    if (!lines.length) { restored.push({ file: name, added: 0 }); continue; }
    const prefixNewline = local && !local.endsWith("\n") ? "\n" : "";
    fs.appendFileSync(target, `${prefixNewline}${lines.join("\n")}\n`, { mode: 0o600 });
    restored.push({ file: name, added: lines.length });
  }
  return { restored };
}
