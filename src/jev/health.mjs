/**
 * Whether Jev is answering (7.1).
 *
 * From 9 to 13 December 2026 OpenRouter refused 585 calls in a row. The route
 * fell back to the word lists, as designed, and nothing said so. This module
 * keeps one small file with the time of the last answer, the failures in a row
 * since then and the last reason. It holds no prompt, key or repository, so it
 * is kept whether or not the private record is on.
 */
import fs from "node:fs";
import path from "node:path";

/** One slow answer is ordinary; this many failures in a row is an outage. */
export const FAILING_AFTER = 3;
export const healthFile = (dataDir) => path.join(dataDir, "jev-health.json");

// Calls that were never sent say nothing about the service.
const NOT_SENT = new Set(["test_network_refused", "endpoint_refused"]);
const REASON = /^[a-z0-9_]{1,40}$/;
const time = (value) => (Number.isFinite(Date.parse(value)) ? new Date(Date.parse(value)).toISOString() : null);

/** { lastAnswer, failures, since, reason }, or null when nothing is recorded or the file is damaged. */
export function readHealth({ dataDir } = {}) {
  try {
    const saved = JSON.parse(fs.readFileSync(healthFile(dataDir), "utf8"));
    if (!Number.isInteger(saved.failures) || saved.failures < 0) return null;
    return {
      lastAnswer: time(saved.lastAnswer),
      failures: saved.failures,
      since: time(saved.since),
      reason: REASON.test(saved.reason ?? "") ? saved.reason : null,
    };
  } catch {
    return null;
  }
}

/** Updates the file after one call. Never throws, and never changes what the caller decides. */
export function noteHealth({ dataDir, answer, now = new Date() } = {}) {
  try {
    if (!answer || NOT_SENT.has(answer.reason)) return;
    const before = readHealth({ dataDir });
    const at = now.toISOString();
    const next = answer.ok
      ? { lastAnswer: at, failures: 0, since: null, reason: null }
      : {
        lastAnswer: before?.lastAnswer ?? null,
        failures: (before?.failures ?? 0) + 1,
        since: before?.failures ? before.since ?? at : at,
        reason: REASON.test(answer.reason ?? "") ? answer.reason : "failed",
      };
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    // Written whole and then renamed, so two hooks at once never leave half a file.
    const file = healthFile(dataDir);
    const temporary = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
    fs.writeFileSync(temporary, `${JSON.stringify(next)}\n`, { mode: 0o600 });
    fs.renameSync(temporary, file);
  } catch {
    // The health file is an aid.
  }
}

const WHY = Object.freeze({
  http_401: "OpenRouter did not accept the key",
  http_402: "the OpenRouter account has no credit left",
  http_403: "OpenRouter refused the calls, which can mean the key's spending limit was reached",
  http_429: "OpenRouter is limiting how often it may be called",
  network: "OpenRouter could not be reached",
  timeout: "it is not answering in time",
});
const why = (reason) => WHY[reason] ?? (/^http_5/.test(reason ?? "") ? "OpenRouter is having a fault" : "its answers could not be used");
const day = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** The plain sentence for the owner while Jev is failing, or null. */
export function outageLine(health) {
  if (!health || health.failures < FAILING_AFTER) return null;
  const since = health.since ? ` since ${day(health.since)}` : "";
  return `Jev has not answered${since}: ${why(health.reason)}. Super-outer is using its simpler word lists until it does.`;
}
