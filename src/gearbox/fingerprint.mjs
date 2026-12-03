/**
 * Failure fingerprints (6.9). A fingerprint names one failing test and why it
 * failed, with the volatile parts of the message removed, so the same failure
 * on the next run has the same fingerprint even when addresses, temp paths,
 * timings or line numbers move. Meaningful numbers such as status codes and
 * assertion values are kept: "expected 200, got 500" and "expected 200, got
 * 404" are different failures.
 */

import { sha } from "./store.mjs";

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

export function normaliseMessage(text, root = "") {
  let value = String(text ?? "").replace(ANSI, "");
  if (root) value = value.split(root).join("<repo>");
  return value
    .replace(/\bthread '([^']*)' \(\d+\)/g, "thread '$1'")
    .replace(/0x[0-9a-f]{4,}/gi, "<addr>")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uuid>")
    .replace(/(?:\/private)?\/(?:tmp|var\/folders)\/[^\s'"):]+/g, "<tmp>")
    .replace(/[A-Za-z]:\\(?:Users|Temp)\\[^\s'"):]+/g, "<tmp>")
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g, "<time>")
    .replace(/\b\d+(?:\.\d+)?\s?(?:ms|s|sec|seconds|µs|us|ns)\b/g, "<dur>")
    .replace(/:\d+:\d+\b/g, ":<line>")
    .replace(/\bline \d+\b/g, "line <n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
}

const ERROR_TYPE = /\b([A-Z][A-Za-z0-9_.]*(?:Error|Exception|Failure|Panic)|panic|AssertionError|assert(?:ion)? failed)\b/;

const errorType = (text) => (String(text).match(ERROR_TYPE)?.[1] ?? "failure");

/**
 * Parse failing tests from the output of common runners. Each failure is
 * { test, type, message }. Unknown formats return [], and the caller falls
 * back to a fingerprint of the output's error lines.
 */
export function parseFailures(output) {
  const text = String(output ?? "").replace(ANSI, "");
  const lines = text.split(/\r?\n/);
  const failures = [];
  const seen = new Set();
  const add = (test, message) => {
    const id = String(test).trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    failures.push({ test: id, type: errorType(message), message: String(message ?? "").trim() });
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    let m;
    // pytest summary: FAILED tests/test_x.py::test_a - AssertionError: boom
    if ((m = line.match(/^(?:FAILED|ERROR)\s+(\S+::\S+|\S+\.py)(?:\s+-\s+(.*))?$/))) { add(m[1], m[2] ?? ""); continue; }
    // go test: --- FAIL: TestName (0.00s)
    if ((m = line.match(/^\s*--- FAIL: (\S+)/))) { add(m[1], nearbyMessage(lines, i)); continue; }
    // cargo test: test module::name ... FAILED
    if ((m = line.match(/^test (\S+) \.\.\. FAILED$/))) { add(m[1], ""); continue; }
    // TAP (node --test, tap): not ok 3 - name
    if ((m = line.match(/^\s*not ok \d+ - (.+?)(?:\s+#.*)?$/))) { add(m[1], tapMessage(lines, i)); continue; }
    // jest / vitest: ● Suite › test name   or   × / ✕ test name
    if ((m = line.match(/^\s*●\s+(.+›.+)$/))) { add(m[1], nearbyMessage(lines, i)); continue; }
    if ((m = line.match(/^\s*(?:✕|×|✗)\s+(.+?)(?:\s+\d+\s?ms)?$/))) { add(m[1], nearbyMessage(lines, i)); continue; }
    // node --test spec reporter: ✖ name (12.3ms)
    if ((m = line.match(/^\s*✖\s+(.+?)(?:\s+\([\d.]+m?s\))?$/)) && !/^failing tests:?$/i.test(m[1])) { add(m[1], nearbyMessage(lines, i)); continue; }
  }
  // cargo prints the reason later, in a "---- name stdout ----" block.
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(/^---- (\S+) stdout ----$/);
    if (!m) continue;
    const failure = failures.find((f) => f.test === m[1]);
    if (!failure || failure.message) continue;
    const body = [];
    for (let j = i + 1; j < lines.length && !/^---- \S+ stdout ----$|^failures:$/.test(lines[j]); j += 1) {
      if (lines[j].trim() && !/^note: run with/.test(lines[j])) body.push(lines[j].trim());
    }
    failure.message = body.slice(0, 6).join(" ");
    failure.type = errorType(failure.message) === "failure" && /panicked/.test(failure.message) ? "panic" : errorType(failure.message);
  }
  return failures;
}

function nearbyMessage(lines, index) {
  for (let j = index + 1; j < Math.min(lines.length, index + 12); j += 1) {
    if (ERROR_TYPE.test(lines[j]) || /expected|received|assert/i.test(lines[j])) return lines[j].trim();
  }
  return "";
}

function tapMessage(lines, index) {
  // node --test and tap put the details in a YAML block between "---" and "...".
  const block = [];
  for (let j = index + 1; j < Math.min(lines.length, index + 60); j += 1) {
    if (/^\s*\.\.\.\s*$/.test(lines[j]) || /^\s*(?:not )?ok \d+/.test(lines[j])) break;
    block.push(lines[j]);
  }
  const field = (name) => {
    const at = block.findIndex((line) => new RegExp(`^\\s*${name}:`).test(line));
    if (at < 0) return "";
    const inline = block[at].replace(new RegExp(`^\\s*${name}:\\s*`), "").trim();
    if (inline && !/^[|>][-+]?$/.test(inline)) return inline.replace(/^['"]|['"]$/g, "");
    const indent = block[at].match(/^\s*/)[0].length;
    const body = [];
    for (let k = at + 1; k < block.length; k += 1) {
      const line = block[k];
      if (line.trim() && line.match(/^\s*/)[0].length <= indent) break;
      if (line.trim()) body.push(line.trim());
    }
    return body.slice(0, 3).join(" ");
  };
  const parts = [field("name"), field("error") || field("message")];
  const expected = field("expected");
  const actual = field("actual");
  if (expected || actual) parts.push(`expected ${expected} actual ${actual}`);
  const message = parts.filter(Boolean).join(": ");
  return message || nearbyMessage(lines, index);
}

/** When no runner format matched, the error lines of the output stand in for a test. */
export function fallbackFailure(output) {
  const text = String(output ?? "").replace(ANSI, "");
  const errorLines = text.split(/\r?\n/).filter((line) => ERROR_TYPE.test(line) || /\berror\b/i.test(line)).slice(-3);
  if (!errorLines.length) return [];
  return [{ test: "(unparsed output)", type: errorType(errorLines.join(" ")), message: errorLines.join(" | ") }];
}

export function fingerprint(failure, root = "") {
  return sha(`${failure.test}|${failure.type}|${normaliseMessage(failure.message, root)}`).slice(0, 20);
}

const ENVIRONMENT = /command not found|is not recognized as an internal or external command|ECONNREFUSED|Connection refused|EADDRINUSE|address already in use|EACCES|Permission denied|ENOSPC|No space left on device|Cannot connect to the Docker daemon|could not translate host name|getaddrinfo ENOTFOUND/i;

export const environmentHint = (output) => String(output ?? "").match(ENVIRONMENT)?.[0] ?? null;

/**
 * Compare this run's failure set with the previous comparable run of the same
 * command. Incomplete evidence is never counted as progress.
 */
export function trajectory({ exitCode, fingerprints, complete, previous, comparable = true }) {
  if (!complete) return "unknown";
  if (exitCode === 0) return previous && previous.exit_code !== 0 ? "fixed" : "passed";
  if (!previous || previous.exit_code === 0 || !previous.complete) return "first";
  const now = new Set(fingerprints);
  const before = new Set(previous.fingerprints ?? []);
  if (now.size === before.size && [...now].every((f) => before.has(f))) return comparable === false ? "unknown" : "repeated";
  if (now.size < before.size && [...now].every((f) => before.has(f))) return "improved";
  return "changed";
}
