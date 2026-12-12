/**
 * Which helper agents a task starts, and on which model. Pure; no I/O.
 *
 * From 7.0 (owner decision 5) nothing here is a fixed count or a fixed model
 * pin. Scouts and builders are started only for the independent pieces the
 * session found (`task.scouts`, `task.builders`; none by default). The review
 * tier (skills/super-outer/references/review-ladder.md) chooses the reviewers
 * and every role's model: the session's own at T0, sonnet for T1 reading and
 * review, opus for T2, T3 and anything protected; builders inherit the
 * session's model. T3 adds the independent verifier. The one fixed number is
 * the cap of 6, and the verifier is never the one it cuts. The internal
 * register applies from FOCUSED.
 *
 * When no tier was read, the depth stands in for one: CRITICAL is T3 (a
 * protected domain), FULL T2, FOCUSED T1, QUICK T0.
 */

export const AGENT_CAP = 6;
const TIERS = new Set(["T0", "T1", "T2", "T3"]);
const TIER_FOR_DEPTH = Object.freeze({ QUICK: "T0", FOCUSED: "T1", FULL: "T2", CRITICAL: "T3" });
const clamp = (value, low, high, fallback) => (Number.isInteger(value) ? Math.max(low, Math.min(high, value)) : fallback);

/** The model a role runs on at this tier; builders always inherit the session's. */
export function modelForTier(tier) {
  if (tier === "T2" || tier === "T3") return "opus";
  if (tier === "T1") return "sonnet";
  return "inherit";
}

/** The reviewers a review tier calls for; null when no tier is given. */
export function reviewersForTier(tier, task = {}) {
  if (!TIERS.has(tier)) return null;
  const t = task && typeof task === "object" ? task : {};
  if (tier === "T0") return [];
  if (tier === "T1") return [{ role: "reviewer", model: modelForTier(tier) }];
  const reviewers = Array.from({ length: clamp(t.reviewers, 1, AGENT_CAP, 1) }, () => ({ role: "reviewer", model: modelForTier(tier) }));
  if (tier === "T3") reviewers.push({ role: "independent-verifier", model: modelForTier(tier) });
  return reviewers;
}

export function planAgents({ depth, tier, task = {} } = {}) {
  const t = task && typeof task === "object" ? task : {};
  const known = Object.hasOwn(TIER_FOR_DEPTH, depth ?? "");
  const effective = TIERS.has(tier) ? tier : known ? TIER_FOR_DEPTH[depth] : null;
  const agents = [];
  const add = (role, model, count) => { for (let i = 0; i < count; i += 1) agents.push({ role, model }); };
  if (known) {
    add("scout", modelForTier(effective), clamp(t.scouts, 0, AGENT_CAP, 0));
    add("builder", "inherit", clamp(t.builders, 0, AGENT_CAP, 0));
  }
  const byTier = reviewersForTier(effective, t) ?? [];
  // The verifier is never the one cut by the cap.
  const verifier = byTier.filter((agent) => agent.role === "independent-verifier");
  agents.push(...byTier.filter((agent) => agent.role !== "independent-verifier"));
  agents.splice(AGENT_CAP - verifier.length);
  agents.push(...verifier);
  return { depth: depth ?? null, tier: TIERS.has(tier) ? tier : null, effectiveTier: effective, agents, cap: AGENT_CAP, internalRegister: ["FOCUSED", "FULL", "CRITICAL"].includes(depth) };
}
