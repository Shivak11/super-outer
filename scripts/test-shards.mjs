/**
 * Which tests run where. The full suite is every test file in tests/,
 * developer-update/tests/ and harness-kit/tests/. CI splits a run into
 * shards that run side by side; each file goes to exactly one shard, chosen
 * by its measured time (ci/test-weights.json) so the shards finish together.
 *
 *   node scripts/test-shards.mjs [--shard 2/3] [files...]   runs one shard of the files (default: the full suite)
 *   node scripts/test-shards.mjs --plan [--shard 2/3]       prints the plan as JSON and runs nothing
 *   node scripts/test-shards.mjs --weigh [--jobs 4]         times each file alone and rewrites ci/test-weights.json
 *
 * The shard also comes from SUPER_OUTER_TEST_SHARD ("2/3"), which is how the
 * harness kit's lanes pass it (kit.config.json ci.commands). No shard means
 * every file. SUPER_OUTER_TEST_CONCURRENCY caps the files run at once.
 * Node >= 20, no dependencies.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isMainModule } from "../src/is-main.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const TEST_FOLDERS = Object.freeze(["tests", "developer-update/tests", "harness-kit/tests"]);
export const WEIGHTS_FILE = "ci/test-weights.json";
/** Seconds assumed for a file the weights do not list yet: about the median file. */
export const UNWEIGHED_SECONDS = 1;

/** Every test file of the full suite, repo-relative with "/", sorted. */
export function suiteFiles(root = ROOT) {
  const files = [];
  for (const folder of TEST_FOLDERS) {
    let names = [];
    try { names = fs.readdirSync(path.join(root, folder)); } catch { continue; }
    for (const name of names) if (name.endsWith(".test.mjs")) files.push(`${folder}/${name}`);
  }
  return files.sort();
}

/** { index, total } from "2/3"; null for no shard; throws on anything else. */
export function parseShard(value) {
  if (value === undefined || value === null || String(value).trim() === "") return null;
  const match = /^(\d+)\/(\d+)$/.exec(String(value).trim());
  const index = match ? Number(match[1]) : NaN;
  const total = match ? Number(match[2]) : NaN;
  if (!match || total < 1 || index < 1 || index > total) {
    throw new Error(`A shard is written as <index>/<total>, such as 2/3, with 1 <= index <= total: ${JSON.stringify(value)}`);
  }
  return { index, total };
}

/** The measured seconds per file, or {} when the file is missing or unreadable. */
export function readWeights(root = ROOT) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(root, WEIGHTS_FILE), "utf8"));
    return parsed && typeof parsed.seconds === "object" ? parsed.seconds : {};
  } catch {
    return {};
  }
}

/**
 * Splits `files` into `total` shards, longest first onto the shard with the
 * least time so far (ties: the lower shard), so every file lands in exactly
 * one shard and the same input always gives the same split.
 */
export function assignShards(files, total, weights = {}) {
  const shards = Array.from({ length: total }, () => ({ files: [], seconds: 0 }));
  const weight = (file) => (Number.isFinite(weights[file]) && weights[file] >= 0 ? weights[file] : UNWEIGHED_SECONDS);
  const ordered = [...new Set(files)].sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : a > b ? 1 : 0));
  for (const file of ordered) {
    let target = 0;
    for (let index = 1; index < total; index += 1) if (shards[index].seconds < shards[target].seconds) target = index;
    shards[target].files.push(file);
    shards[target].seconds += weight(file);
  }
  for (const shard of shards) {
    shard.files.sort();
    shard.seconds = Math.round(shard.seconds * 10) / 10;
  }
  return shards;
}

/** The files one shard runs: all of `files` when `shard` is null. */
export function filesForShard(files, shard, weights = {}) {
  if (!shard) return [...files].sort();
  return assignShards(files, shard.total, weights)[shard.index - 1].files;
}

/**
 * Runs the files with the tests' temp folder inside one this run owns, so
 * nothing a test leaves outlives the run (scripts/verify-all.mjs does the same).
 */
const runTests = (files, env) => new Promise((resolve) => {
  if (!files.length) {
    process.stdout.write("This shard has no test files.\n");
    resolve(0);
    return;
  }
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "super-outer-tests-"));
  const finish = (code) => {
    const left = fs.readdirSync(temporary).length;
    if (left) process.stdout.write(`Temporary folders the tests left behind: ${left}; see tests/helpers/temp-dir.mjs.\n`);
    fs.rmSync(temporary, { recursive: true, force: true });
    resolve(code);
  };
  // SUPER_OUTER_TEST_CONCURRENCY caps how many files run at once, to time a
  // run the way a smaller CI machine would; by default Node picks.
  const concurrency = Number(env.SUPER_OUTER_TEST_CONCURRENCY);
  const flags = Number.isInteger(concurrency) && concurrency > 0 ? [`--test-concurrency=${concurrency}`] : [];
  const child = spawn(process.execPath, ["--test", ...flags, ...files], { cwd: ROOT, env: { ...env, TMPDIR: temporary }, stdio: "inherit" });
  child.on("close", (code, signal) => finish(code ?? (signal ? 1 : 0)));
  child.on("error", () => finish(1));
});

/** Times each suite file alone, `jobs` at a time, and writes the weights file. */
async function weigh({ jobs }) {
  const files = suiteFiles();
  const seconds = {};
  const queue = [...files];
  const env = { ...process.env, LC_ALL: "C" };
  delete env.NODE_TEST_CONTEXT;
  const worker = async () => {
    while (queue.length) {
      const file = queue.shift();
      const started = Date.now();
      await new Promise((resolve) => {
        const child = spawn(process.execPath, ["--test", "--test-reporter=dot", file], { cwd: ROOT, env, stdio: "ignore" });
        child.on("close", resolve);
        child.on("error", resolve);
      });
      seconds[file] = Math.round((Date.now() - started) / 100) / 10;
      process.stdout.write(`${seconds[file]}s ${file}\n`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, jobs) }, worker));
  const sorted = Object.fromEntries(Object.keys(seconds).sort().map((file) => [file, seconds[file]]));
  const record = {
    $comment: "Seconds each test file took when run alone, used only to balance CI shards (scripts/test-shards.mjs). Rewrite with `node scripts/test-shards.mjs --weigh` when files are added or grow; a missing file counts as 1 second.",
    measured: new Date().toISOString().slice(0, 10),
    jobs,
    seconds: sorted,
  };
  fs.writeFileSync(path.join(ROOT, WEIGHTS_FILE), `${JSON.stringify(record, null, 2)}\n`);
  process.stdout.write(`Wrote ${WEIGHTS_FILE} for ${files.length} files.\n`);
}

async function main(argv) {
  const options = { shard: process.env.SUPER_OUTER_TEST_SHARD, plan: false, weigh: false, jobs: Math.max(1, Math.floor(os.availableParallelism() / 2)), files: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--shard") options.shard = argv[++index];
    else if (arg.startsWith("--shard=")) options.shard = arg.slice(8);
    else if (arg === "--plan") options.plan = true;
    else if (arg === "--weigh") options.weigh = true;
    else if (arg === "--jobs") options.jobs = Number(argv[++index]);
    else if (arg.startsWith("-")) throw new Error(`Unknown option ${arg}`);
    else options.files.push(arg.split(path.sep).join("/"));
  }
  if (options.weigh) return weigh(options);
  const shard = parseShard(options.shard);
  const files = options.files.length ? options.files : suiteFiles();
  const weights = readWeights();
  if (options.plan) {
    const shards = shard ? [assignShards(files, shard.total, weights)[shard.index - 1]] : assignShards(files, 1, weights);
    process.stdout.write(`${JSON.stringify({ shard: shard ? `${shard.index}/${shard.total}` : null, files: files.length, shards }, null, 2)}\n`);
    return 0;
  }
  const mine = filesForShard(files, shard, weights);
  if (shard) process.stdout.write(`Shard ${shard.index}/${shard.total}: ${mine.length} of ${files.length} test files.\n`);
  return runTests(mine, { ...process.env, LC_ALL: "C" });
}

if (isMainModule(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code ?? 0; }, (error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  });
}
