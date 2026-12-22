/**
 * Command-line entry points for the gearbox (6.9):
 *   super-outer test -- <command>
 *   super-outer consult --stdin | --input <file>
 *   super-outer gearbox status | mode [auto|consult|solo|off]
 */

import fs from "node:fs";
import path from "node:path";

import { resolveConfigDir } from "../jev/settings.mjs";
import { consult } from "./consult.mjs";
import { projectRoot, readRun, runTests } from "./runner.mjs";
import { MODES, gearboxDir, gearboxMode, historyFile, indexFile, readJson, repoKey, writeAtomic } from "./store.mjs";

const readAll = async (stream) => {
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return Buffer.concat(chunks).toString("utf8");
};

export async function testCommand(argv, { cwd, env, stdout, stderr }) {
  const rest = argv[0] === "--" ? argv.slice(1) : argv;
  return runTests(rest, { cwd, env, stdout, stderr });
}

export async function consultCommand(argv, { cwd, env, stdin, stdout, stderr }) {
  let raw;
  const inputAt = argv.indexOf("--input");
  if (inputAt >= 0 && argv[inputAt + 1]) raw = fs.readFileSync(path.resolve(cwd, argv[inputAt + 1]), "utf8");
  else if (argv.includes("--stdin")) raw = await readAll(stdin);
  else {
    stderr.write('Use: super-outer consult --stdin with JSON such as {"to":"codex","purpose":"diagnose","question":"..."}. Fields: to (claude|codex), purpose (diagnose|review|alternatives|plan), stage (A|B), effort, question, acceptance[], files[], hypotheses (stage B), timeout_s, owner_asked.\n');
    return 2;
  }
  let input;
  try {
    input = JSON.parse(raw);
  } catch (error) {
    stderr.write(`The consultation request is not valid JSON: ${error.message}\n`);
    return 2;
  }
  const result = await consult(input, { cwd, env });
  stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return result.outcome === "ok" ? 0 : 1;
}

export function gearboxStatus({ cwd, env }) {
  const root = projectRoot(cwd);
  const index = readJson(indexFile(root, env), { commands: {} });
  const recent = Object.values(index.commands ?? {})
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .slice(0, 5)
    .map((entry) => {
      const run = readRun(root, entry.last_run_id, env);
      return run ? { command: run.command, exit_code: run.exit_code, failed: run.failed_count, trajectory: run.trajectory, repeat_count: run.repeat_count, at: run.at } : null;
    })
    .filter(Boolean);
  const budget = readJson(path.join(gearboxDir(env), "budget", `${repoKey(root)}.json`), { tasks: {} });
  let historyLines = 0;
  try { historyLines = fs.readFileSync(historyFile(env), "utf8").split("\n").filter(Boolean).length; } catch {}
  return { mode: gearboxMode(env), repository: root, recent_test_runs: recent, consultations: budget.tasks ?? {}, history_entries: historyLines, history_file: historyFile(env) };
}

export async function gearboxCommand(argv, { cwd, env, stdout, stderr }) {
  const [action, value] = argv;
  if (!action || action === "status") {
    stdout.write(`${JSON.stringify(gearboxStatus({ cwd, env }), null, 2)}\n`);
    return 0;
  }
  if (action === "mode") {
    if (!value) {
      stdout.write(`${gearboxMode(env)}\n`);
      return 0;
    }
    if (!MODES.includes(value)) {
      stderr.write(`Mode must be one of ${MODES.join(", ")}.\n`);
      return 2;
    }
    const file = path.join(resolveConfigDir(env), "gearbox.json");
    writeAtomic(file, { ...readJson(file, {}), mode: value });
    stdout.write(`Gearbox mode set to ${value}${env.SUPER_OUTER_GEARBOX ? ` (note: SUPER_OUTER_GEARBOX=${env.SUPER_OUTER_GEARBOX} in the environment still wins)` : ""}.\n`);
    return 0;
  }
  stderr.write("Use: super-outer gearbox status | mode [auto|consult|solo|off]\n");
  return 2;
}
