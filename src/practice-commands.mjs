/**
 * Command-line entry points for the repository practices (7.0, plan §6-§9):
 *
 *   super-outer repo-files status|draft|triggers [dir] [--base <ref>]
 *   super-outer approach check [dir] (--request <text> | --request-file <file> | --stdin) [--base <ref>]
 *   super-outer stamp [dir] [--trailer]
 *   super-outer release check [dir] [--base <ref>]
 *
 * Each prints JSON (stamp --trailer prints one line). Exit 0 when the command
 * ran, 1 when an enforced gate stops the work or the command failed, 2 for a
 * usage mistake. Gates in observe mode never change the exit code.
 */

import path from "node:path";

export const PRACTICE_HELP = [
  "super-outer repo-files status [dir]          which of the verify skill, REVIEW.md, steward rules and CLAUDE.md are missing",
  "super-outer repo-files draft [dir] [--force] draft the missing ones; never overwrites a file; refuses outside a git repository or at the home folder unless forced",
  "super-outer repo-files triggers [dir] [--base <ref>]   the REVIEW.md triggers (read from main) this change meets, and any boundary test it changed",
  "super-outer approach check [dir] (--request <text> | --request-file <file> | --stdin) [--base <ref>]   differential, property and boundary test obligations",
  "super-outer stamp [dir] [--trailer]          how the work as it is now was verified, or \"none\", and any boundary test it changed",
  "super-outer release check [dir] [--base <ref>]   a major version adds the CI overhaul to the release record",
].join("\n");

const VALUE_FLAGS = new Set(["base", "request", "request-file"]);
const BOOLEAN_FLAGS = new Set(["stdin", "trailer", "help", "force"]);

class UsageError extends Error {}

function parse(argv) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h") { flags.help = true; continue; }
    if (!arg.startsWith("--")) { positionals.push(arg); continue; }
    const [name, inline] = arg.slice(2).split(/=(.*)/s);
    if (BOOLEAN_FLAGS.has(name)) { flags[name] = true; continue; }
    if (!VALUE_FLAGS.has(name)) throw new UsageError(`Unknown option --${name}.`);
    const value = inline ?? argv[i + 1];
    if (inline === undefined) i += 1;
    if (typeof value !== "string" || !value || value.startsWith("--")) throw new UsageError(`--${name} needs a value.`);
    flags[name] = value;
  }
  return { flags, positionals };
}

const readAll = async (stream) => {
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return Buffer.concat(chunks).toString("utf8");
};

const blocked = (result) => (result.gates ?? []).some((gate) => gate.blocks);

export async function practiceCommand(argv, { cwd = process.cwd(), env = process.env, stdin = process.stdin, stdout = process.stdout, stderr = process.stderr } = {}) {
  const [command, ...rest] = argv;
  let parsed;
  try { parsed = parse(rest); } catch (error) {
    stderr.write(`${error.message}\n${PRACTICE_HELP}\n`);
    return 2;
  }
  const { flags, positionals } = parsed;
  if (flags.help) { stdout.write(`${PRACTICE_HELP}\n`); return 0; }
  const print = (value) => stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  // `stamp` takes the folder first; the others take an action first.
  const action = command === "stamp" ? null : positionals[0];
  const dir = path.resolve(cwd, (command === "stamp" ? positionals[0] : positionals[1]) ?? ".");
  try {
    if (flags.base) {
      const { mainRef } = await import("./gates.mjs");
      if (!mainRef(dir, { base: flags.base })) throw new UsageError(`--base ${flags.base} is not a commit in ${dir}.`);
    }
    if (command === "repo-files") {
      const files = await import("./repo-files.mjs");
      if (action === "status") { print(files.repoFilesStatus(dir)); return 0; }
      if (action === "draft") { print(files.draftRepoFiles(dir, { force: Boolean(flags.force) })); return 0; }
      if (action === "triggers") {
        const result = files.matchTriggers(dir, { base: flags.base, env });
        print(result);
        return blocked(result) ? 1 : 0;
      }
      throw new UsageError(`Unknown repo-files action: ${action ?? "missing"}.`);
    }
    if (command === "approach") {
      if (action !== "check") throw new UsageError(`Unknown approach action: ${action ?? "missing"}.`);
      const sources = ["request", "request-file", "stdin"].filter((name) => flags[name]);
      if (sources.length !== 1) throw new UsageError("Give the request once: --request <text>, --request-file <file> or --stdin.");
      let request = flags.request;
      if (flags["request-file"]) request = (await import("node:fs")).readFileSync(path.resolve(cwd, flags["request-file"]), "utf8");
      if (flags.stdin) request = await readAll(stdin);
      const { approachCheck } = await import("./test-obligations.mjs");
      const result = approachCheck(dir, { request, base: flags.base, env });
      print(result);
      return blocked(result) ? 1 : 0;
    }
    if (command === "stamp") {
      const { stampWork } = await import("./verification-stamp.mjs");
      const result = stampWork(dir, { env });
      if (flags.trailer) stdout.write(`${result.trailer}\n`);
      else print(result);
      return blocked(result) ? 1 : 0;
    }
    if (command === "release") {
      if (action !== "check") throw new UsageError(`Unknown release action: ${action ?? "missing"}.`);
      const { releaseCheck } = await import("./major-version.mjs");
      print(releaseCheck(dir, { base: flags.base }));
      return 0;
    }
    throw new UsageError(`Unknown command: ${command}.`);
  } catch (error) {
    if (error instanceof UsageError || error?.usage === true) {
      stderr.write(`${error.message}\n${PRACTICE_HELP}\n`);
      return 2;
    }
    stderr.write(`${JSON.stringify({ error: error.code ?? "failed", message: error.message }, null, 2)}\n`);
    return 1;
  }
}
