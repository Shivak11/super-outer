/**
 * A doctor stand-in for installer tests. The stand-in hosts (fake-hosts.mjs)
 * do not lay files out as real hosts do, so the real doctor cannot judge
 * them. `outcomes` maps each host to "running", "configured",
 * "pending-review" or "failed".
 */
import { CODEX_REVIEW_LINE } from "../../src/doctor.mjs";

export const doctorSaying = (outcomes) => async ({ mode }) => {
  const hosts = Object.entries(outcomes).map(([host, outcome]) => ({
    host,
    name: { claude: "Claude Code", codex: "Codex", cursor: "Cursor" }[host],
    present: true,
    outcome: outcome === "running" ? "ok" : outcome === "configured" ? "ok" : outcome,
    level: outcome === "running" ? (mode === "live" ? "running" : "configured") : outcome === "failed" ? null : "configured",
    next_step: outcome === "pending-review" ? CODEX_REVIEW_LINE : null,
    findings: outcome === "failed" ? [{ code: "hook-file-missing", message: `${host}: the hook file is missing at /somewhere. Reinstall Super-outer.` }] : [],
  }));
  const outcome = hosts.some((host) => host.outcome === "failed") ? "failed" : hosts.some((host) => host.outcome === "pending-review") ? "pending-review" : "ok";
  return { mode, outcome, exit_code: { ok: 0, failed: 1, "pending-review": 3 }[outcome], summary: `Super-outer doctor: ${outcome}.`, hosts };
};
