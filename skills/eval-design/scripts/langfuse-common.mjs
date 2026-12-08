// Shared pieces for the eval-design scripts: key redaction, profile names and
// files, the environment handed to the Langfuse CLI, masking of user text, and
// a wrapper that keeps keys out of everything a script prints.
//
// Plain Node, no packages. Every outside effect (network, clipboard, child
// process, home folder) is passed in, so tests can use fakes.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The Langfuse CLI package and major version every script runs. */
export const LANGFUSE_CLI = "@langfuse/cli@1";

/** Langfuse's own cloud addresses, accepted without asking the owner. */
export const CLOUD_ORIGINS = Object.freeze(["https://cloud.langfuse.com", "https://us.cloud.langfuse.com"]);

const KEY_TEXT = [
  /\b(?:pk|sk)-lf-[A-Za-z0-9_-]+/g,
  /\bBasic\s+[A-Za-z0-9+/=]{8,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.?[A-Za-z0-9_-]*/g,
];

/** Replaces anything that looks like a Langfuse key, a Basic or Bearer header, or a signed token. */
export const redact = (value) => {
  let text = String(value ?? "");
  for (const pattern of KEY_TEXT) text = text.replace(pattern, "[hidden]");
  return text;
};

/** True when text holds a Langfuse key. */
export const holdsKey = (value) => /\b(?:pk|sk)-lf-[A-Za-z0-9_-]+/.test(String(value ?? ""));

/** A profile name holds only letters, digits and hyphens, and starts with a letter or digit. */
export const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
export const checkProfileName = (name) => {
  if (!PROFILE_NAME.test(String(name ?? ""))) {
    throw new UserError("A profile name may hold only letters, numbers and hyphens, starting with a letter or number, at most 64 characters.");
  }
  return name;
};

/** A profile name made from a Langfuse project name. */
export const profileNameFor = (projectName) => {
  const slug = String(projectName ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64).replace(/-+$/, "");
  return slug || "langfuse-project";
};

export const profileDirectory = (home) => path.join(home, ".config", "langfuse");
export const profilePath = (home, name) => path.join(profileDirectory(home), `${checkProfileName(name)}.env`);

/** An error whose message is meant for the owner. Exit code 2 unless given. */
export class UserError extends Error {
  constructor(message, code = 2) {
    super(message);
    this.exitCode = code;
  }
}

/** Reads KEY=VALUE lines, ignoring comments, and strips one pair of matching quotes. */
export const parseEnvText = (text) => {
  const values = {};
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.startsWith('"') ? JSON.parse(value) : value.slice(1, -1);
    }
    values[match[1]] = value;
  }
  return values;
};

/** The text of a profile file. The project name is quoted so a shell can read it too. */
export const profileText = ({ projectId, projectName, host, publicKey, secretKey }) => [
  "# Langfuse keys for one project, written by eval-design. Readable only by you.",
  `LANGFUSE_PROJECT_ID=${JSON.stringify(String(projectId))}`,
  `LANGFUSE_PROJECT_NAME=${JSON.stringify(String(projectName))}`,
  `LANGFUSE_HOST=${host}`,
  `LANGFUSE_BASE_URL=${host}`,
  `LANGFUSE_PUBLIC_KEY=${publicKey}`,
  `LANGFUSE_SECRET_KEY=${secretKey}`,
  "",
].join("\n");

/** Loads a saved profile by name. The keys stay in the returned object and are never printed. */
export const loadProfile = (name, { home = os.homedir() } = {}) => {
  const file = profilePath(home, name);
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    throw new UserError(`There is no Langfuse profile named ${name}. Connect the project first with connect-langfuse.mjs.`);
  }
  const values = parseEnvText(text);
  const profile = {
    name,
    projectId: values.LANGFUSE_PROJECT_ID ?? null,
    projectName: values.LANGFUSE_PROJECT_NAME ?? null,
    host: (values.LANGFUSE_BASE_URL || values.LANGFUSE_HOST || "").replace(/\/+$/, ""),
    publicKey: values.LANGFUSE_PUBLIC_KEY ?? "",
    secretKey: values.LANGFUSE_SECRET_KEY ?? "",
  };
  if (!profile.publicKey.startsWith("pk-lf-") || !profile.secretKey.startsWith("sk-lf-") || !profile.host) {
    throw new UserError(`The Langfuse profile ${name} is missing a key or an address. Connect the project again with connect-langfuse.mjs.`);
  }
  return profile;
};

/**
 * The environment for one Langfuse CLI run: every inherited LANGFUSE_
 * variable is removed, so keys for another project in the shell can never be
 * used, and this profile's keys are set. Keys travel in the environment, never
 * as arguments, because other programs on the machine can read arguments.
 */
export const cliEnvironment = (baseEnv, profile) => {
  const env = {};
  for (const [key, value] of Object.entries(baseEnv ?? {})) if (!key.startsWith("LANGFUSE_")) env[key] = value;
  env.LANGFUSE_PUBLIC_KEY = profile.publicKey;
  env.LANGFUSE_SECRET_KEY = profile.secretKey;
  env.LANGFUSE_HOST = profile.host;
  env.LANGFUSE_BASE_URL = profile.host;
  return env;
};

/** Starts the real Langfuse CLI. Tests pass their own `run` instead. */
export const spawnLangfuse = ({ args, env }) => {
  const result = spawnSync("npx", ["-y", LANGFUSE_CLI, ...args], { env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: 300_000 });
  return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.error ? result.error.message : (result.stderr ?? "") };
};

/**
 * CLI options that would change where a command goes or which keys it uses.
 * The Langfuse CLI reads --public-key, --secret-key, --host and --env, in the
 * separated form and the --name=value form, and --show-secrets prints the key
 * header when used with --curl. --base-url and --profile are refused as well,
 * in case a later CLI adds them.
 */
export const REFUSED_CLI_OPTIONS = Object.freeze(["host", "base-url", "baseurl", "env", "env-file", "public-key", "secret-key", "profile", "show-secrets"]);

/** Stops when an argument carries a key or names an option that changes the address or the keys. */
export const checkCliArgs = (args) => {
  if (args.some(holdsKey)) throw new UserError("A key was about to be passed as an argument, so nothing was run.");
  for (const arg of args) {
    const text = String(arg);
    if (!text.startsWith("-")) continue;
    const name = text.replace(/^-+/, "").split("=")[0].toLowerCase().replace(/_/g, "-");
    if (REFUSED_CLI_OPTIONS.includes(name)) {
      throw new UserError(`Keys and the address come from the profile only, so --${name} was refused and nothing was run.`);
    }
  }
};

/**
 * Runs one `langfuse api` command for a profile and returns the response body.
 * Any failure becomes a UserError with keys removed from its text.
 */
export const langfuseApi = ({ profile, args, run = spawnLangfuse, env = process.env }) => {
  checkCliArgs(args);
  const result = run({ args: ["api", ...args, "--json"], env: cliEnvironment(env, profile) });
  let parsed = null;
  try { parsed = JSON.parse(result.stdout); } catch {}
  const httpStatus = parsed && typeof parsed === "object" && "status" in parsed ? Number(parsed.status) : null;
  if (result.status !== 0 || (httpStatus !== null && (httpStatus < 200 || httpStatus >= 300))) {
    const detail = redact(String(result.stderr || result.stdout || "").trim().split(/\r?\n/)[0] ?? "").slice(0, 300);
    throw new UserError(`Langfuse refused or failed "${args.slice(0, 2).join(" ")}"${httpStatus ? ` (HTTP ${httpStatus})` : ""}: ${detail || "no detail given"}`, 4);
  }
  if (parsed && typeof parsed === "object" && "body" in parsed && "status" in parsed) return parsed.body;
  return parsed;
};

/**
 * Reads which project the profile's keys open and checks it against the one
 * the plan file records. Returns the project. Refuses on any mismatch.
 */
export const confirmProject = ({ profile, expectProjectId, run, env }) => {
  const body = langfuseApi({ profile, args: ["projects", "list"], run, env });
  const projects = Array.isArray(body?.data) ? body.data : [];
  if (projects.length !== 1) throw new UserError("These keys do not open exactly one Langfuse project, so nothing was read or written.");
  const project = projects[0];
  if (expectProjectId && project.id !== expectProjectId) {
    throw new UserError(`The profile ${profile.name} opens the Langfuse project "${project.name}" (${project.id}), but the plan file records ${expectProjectId}. Nothing was read or written.`, 3);
  }
  if (profile.projectId && project.id !== profile.projectId) {
    throw new UserError(`The profile ${profile.name} was saved for project ${profile.projectId}, but its keys now open "${project.name}" (${project.id}). Nothing was read or written.`, 3);
  }
  return project;
};

// Masking: emails, phone numbers and tokens are replaced before any user text
// reaches a file or the model. Names and private writing remain, so the
// result is masked, never anonymous.
const MASKS = [
  { kind: "email", pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, replacement: "[email]" },
  { kind: "credential", pattern: /\b(?:pk|sk)-lf-[A-Za-z0-9_-]+/g, replacement: "[token]" },
  { kind: "credential", pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.?[A-Za-z0-9_-]*/g, replacement: "[token]" },
  { kind: "credential", pattern: /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, replacement: "[token]" },
  { kind: "credential", pattern: /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}/g, replacement: "[token]" },
  { kind: "credential", pattern: /\b(?:sk-(?:ant-|proj-)?|ghp_|gho_|github_pat_|xox[abp]-|AKIA)[A-Za-z0-9_-]{12,}/g, replacement: "[token]" },
  { kind: "hex", pattern: /\b[a-f0-9]{32,}\b/gi, replacement: "[token]" },
  { kind: "phone", pattern: /(?<![\w])(?:\+?\d[\d\s().-]{8,}\d)(?![\w])/g, replacement: "[phone]" },
];
const SENSITIVE_KEY = /e-?mail|phone|mobile|token|secret|password|api[-_]?key|authorization|cookie/i;
// The trace, observation and time fields at the top of a record keep their
// value, so a sample still links back to its trace. Emails and credentials in
// them are still replaced; the long-hex and phone rules are skipped there,
// because trace ids are 32 hex characters and some ids and times are long runs
// of digits. A field with one of these names anywhere deeper gets no exemption.
const ROOT_ID_KEY = /^(?:id|traceId|observationId|parentObservationId|datasetItemId|startTime|endTime|createdAt|updatedAt|timestamp)$/;
// User, session, conversation, customer and account identifiers, at any
// depth, are replaced by a salted pseudonym, so rows from one person or one
// conversation still group together and different people never share one.
// Keys are read by their last dotted part, with an optional langfuse or end
// prefix, so userId, end_user_id, langfuse_session_id, user.id and
// langfuse.user.id all count, as does an `id` inside an object named for one
// of them, such as metadata.customer.id.
const PERSON = "(?:(?:langfuse|end)[-_ ]?)?(?:enduser|user|session|conversation|customer|account)";
const PERSON_ID_KEY = new RegExp(`^${PERSON}[-_ ]?ids?$`, "i");
const PERSON_NAME = new RegExp(`^${PERSON}s?$`, "i");
// A number in a field named for a time or a duration stays a number; any
// other number is checked like text, so a phone number stored as digits is
// still masked.
const TIME_KEY = /(?:time|timestamp|date|latency|duration|seconds)$/i;
const TIME_SUFFIX = /(?:At|_at|Ms|_ms)$/;
const ID_KINDS = new Set(["email", "credential"]);
const isDate = (match) => /^\d{4}-\d{2}-\d{2}/.test(match);

/** A salt for pseudonyms, made once for the life of this process when none is given. */
const PROCESS_SALT = randomBytes(16).toString("hex");

/** The pseudonym for one identifier: a salted hash prefix, the same for the same value and salt. */
export const pseudonym = (value, salt = PROCESS_SALT) => `pseudonym-${createHash("sha256").update(`${salt}\u0000${value}`).digest("hex").slice(0, 12)}`;

/** Masks one string and returns the masked text with the number of replacements. */
export const maskText = (value, { idField = false } = {}) => {
  let text = String(value);
  let count = 0;
  for (const { kind, pattern, replacement } of MASKS) {
    if (idField && !ID_KINDS.has(kind)) continue;
    text = text.replace(pattern, (match) => {
      // A run of digits that is a date or a time is left alone.
      if (kind === "phone" && isDate(match)) return match;
      count += 1;
      return replacement;
    });
  }
  return { text, count };
};

/**
 * "id" for a field that always holds a person or conversation identifier,
 * "name" for a field merely named user, session and so on, which may hold an
 * identifier or the user's own words, and null for any other field.
 */
const personField = (field, parent) => {
  if (!field) return null;
  const parts = String(field).split(".");
  const last = parts.at(-1);
  if (PERSON_ID_KEY.test(last)) return "id";
  if (/^ids?$/i.test(last) && ((parts.length > 1 && PERSON_NAME.test(parts.at(-2))) || (parts.length === 1 && parent && PERSON_NAME.test(String(parent).split(".").at(-1))))) return "id";
  if (parts.length === 1 && PERSON_NAME.test(last)) return "name";
  return null;
};

/** True when a value is one word, or wholly an email, phone number or credential. */
const looksLikeIdentifier = (value) => {
  const text = String(value).trim();
  return !/\s/.test(text) || /^\[(?:email|phone|token)\]$/.test(maskText(text).text);
};

const maskEntry = (value, tally, field, parent, depth) => {
  if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) {
    const person = value === "" ? null : personField(field, parent);
    if (person === "id" || (person === "name" && looksLikeIdentifier(value))) {
      tally.count += 1;
      return pseudonym(String(value), tally.salt);
    }
    const masked = maskText(String(value), { idField: depth === 1 && Boolean(field && ROOT_ID_KEY.test(field)) });
    if (typeof value === "number") {
      if (masked.count === 0 || (field && (TIME_KEY.test(field) || TIME_SUFFIX.test(field)))) return value;
    }
    tally.count += masked.count;
    return masked.text;
  }
  // Array entries keep the name of the field that holds the list.
  if (Array.isArray(value)) return value.map((entry) => maskEntry(entry, tally, field, parent, depth));
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      if (/e-?mail/i.test(key) && entry !== null && entry !== "") tally.emailFields += 1;
      const maskedKey = maskText(key);
      let outKey = maskedKey.text;
      tally.count += maskedKey.count;
      for (let copy = 2; Object.hasOwn(out, outKey); copy += 1) outKey = `${maskedKey.text} (${copy})`;
      if (SENSITIVE_KEY.test(key) && entry !== null && entry !== undefined && entry !== "" && typeof entry !== "object") {
        tally.count += 1;
        out[outKey] = "[masked]";
      } else out[outKey] = maskEntry(entry, tally, key, field, depth + 1);
    }
    return out;
  }
  return value;
};

/**
 * Masks every string and number inside a record, and every object key. A
 * field whose name says it holds an email, phone number, token or secret is
 * replaced whole. User, session, conversation, customer and account
 * identifiers become pseudonyms made with `tally.salt`. A list of records is
 * masked record by record.
 */
export const maskValue = (value, tally = { count: 0, emailFields: 0 }) => (Array.isArray(value)
  ? value.map((entry) => maskEntry(entry, tally, null, null, 0))
  : maskEntry(value, tally, null, null, 0));

/**
 * The pseudonym salt kept beside the samples in one folder, so a person keeps
 * the same pseudonym in every batch pulled into that folder. It is made once,
 * at random, and saved readable only by the owner.
 */
export const folderSalt = (directory) => {
  const file = path.join(directory, ".eval-design-salt");
  if (isLink(file)) throw new UserError(`${file} is a link to another place, so it was not read.`, 5);
  try {
    const saved = fs.readFileSync(file, "utf8").trim();
    if (/^[0-9a-f]{32,}$/.test(saved)) return saved;
  } catch {}
  const salt = randomBytes(16).toString("hex");
  writePrivateFile(file, `${salt}\n`);
  return salt;
};

/** True when the path is a symbolic link. */
export const isLink = (target) => {
  try { return fs.lstatSync(target).isSymbolicLink(); } catch { return false; }
};

/**
 * Writes a file readable only by the owner. The text goes into a new
 * temporary file in the same folder, which is then renamed over the target,
 * so an existing file also ends up private. A target that is a link is refused.
 */
export const writePrivateFile = (target, text, { exitCode = 5 } = {}) => {
  if (isLink(target)) throw new UserError(`${target} is a link to another place, so it was not written.`, exitCode);
  const temporary = path.join(path.dirname(target), `.${path.basename(target)}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    fs.writeFileSync(temporary, text, { flag: "wx", mode: 0o600 });
    fs.chmodSync(temporary, 0o600);
    fs.renameSync(temporary, target);
  } catch (error) {
    try { fs.rmSync(temporary, { force: true }); } catch {}
    throw new UserError(`${target} could not be written (${error.code ?? "write failed"}).`, exitCode);
  }
};

/** Escapes text for HTML, so text from a trace can never run as code in a page. */
export const escapeHtml = (value) => String(value ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** A stable short hash, used to place a user or conversation in exactly one set. */
export const stableHash = (value) => createHash("sha256").update(String(value)).digest("hex");

/** Reads JSON, a JSON array, or JSON Lines. */
export const readRows = (file, { readFile = (target) => fs.readFileSync(target, "utf8") } = {}) => {
  const text = readFile(file).trim();
  if (!text) return [];
  if (text.startsWith("[") || text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) return parsed;
      if (Array.isArray(parsed.rows)) return parsed.rows;
      if (Array.isArray(parsed.sample)) return parsed.sample;
      return [parsed];
    } catch {}
  }
  return text.split(/\r?\n/).filter((line) => line.trim()).map((line, index) => {
    try { return JSON.parse(line); } catch { throw new UserError(`Line ${index + 1} of ${path.basename(file)} is not valid JSON.`); }
  });
};

/** Minimal argument reader: --name value, --flag, and repeated options collected in arrays. */
export const parseArgs = (argv, { flags = [], repeat = [] } = {}) => {
  const options = { _: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) { options._.push(arg); continue; }
    const [rawName, inline] = arg.slice(2).split(/=(.*)/s, 2);
    const name = rawName.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    if (flags.includes(rawName)) { options[name] = true; continue; }
    const value = inline ?? argv[++index];
    if (value === undefined) throw new UserError(`--${rawName} needs a value.`);
    if (repeat.includes(rawName)) (options[name] ??= []).push(value);
    else options[name] = value;
  }
  return options;
};

/**
 * Runs a script's main function. Everything it prints, and any error, passes
 * through `redact`, so no key reaches the screen even when an error carries one.
 */
export const runScript = async (main, { argv = process.argv.slice(2), stdout = process.stdout, stderr = process.stderr, deps = {} } = {}) => {
  const out = (line = "") => stdout.write(`${redact(line)}\n`);
  const err = (line = "") => stderr.write(`${redact(line)}\n`);
  try {
    const code = await main({ argv, out, err, ...deps });
    return Number.isInteger(code) ? code : 0;
  } catch (error) {
    if (error instanceof UserError) {
      err(error.message);
      return error.exitCode;
    }
    err(`Stopped on an unexpected error: ${redact(error?.message ?? error)}`);
    return 1;
  }
};

/** True when this module is the script Node was started with, also through a linked folder. */
export const isMain = (importMetaUrl, invoked = process.argv[1]) => {
  if (!invoked) return false;
  try {
    return fs.realpathSync(path.resolve(invoked)) === fs.realpathSync(fileURLToPath(importMetaUrl));
  } catch {
    return false;
  }
};

/** Starts a script from the command line with real effects. */
export const startFromCommandLine = (importMetaUrl, main, deps = {}) => {
  if (!isMain(importMetaUrl)) return;
  runScript(main, { deps }).then((code) => { process.exitCode = code; });
};
