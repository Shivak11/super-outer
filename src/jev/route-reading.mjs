/**
 * Jev's reading of a typed request, for every place a route is made.
 *
 * The prompt hook asks Jev whether the design path applies. From 7.2 the
 * skill's fallback command, `super-outer route --stdin`, asks the same
 * question with the same settings, off switches, refusals and 2.5-second
 * limit, so a session without hooks (Codex before the owner reviews them, or
 * the skill on its own) gets the same route. Everything that decides whether
 * a prompt is sent lives in judge.mjs; this module only decides which routes
 * are read at all and how the CLI states the result.
 *
 * This module is imported by the hook at start, so it loads nothing heavy:
 * judge.mjs is imported only when a reading is asked for.
 */

/** The glasses skill keeps the whole route, so it is read like any other request. */
export const GLASSES_SKILL = "super-outer:build-even-glasses-app";

/**
 * True when the route hands the request to a skill that follows its own steps
 * (a breaker, cabinet, Jira or clean-up request) and nothing beside it keeps
 * the whole route. Such a route gets no Jev reading in the hook or the CLI.
 */
export function followsOwnSkill(route) {
  if (!route || typeof route !== "object" || !route.skill) return false;
  const skillAndMore = (route.signals ?? []).some((signal) => String(signal).startsWith("skill-and-more:"));
  return route.skill !== GLASSES_SKILL && route.mode !== "CRITICAL" && !skillAndMore;
}

/**
 * The route-decision shape has no field for Jev, so its reading travels in
 * `signals`, which the schema leaves open:
 *   jev:used        Jev's reading decided whether the design path applies
 *   jev:design      Jev said yes; the route carries the design path (combine.mjs)
 *   jev:no-design   Jev said no; the design path does not apply, whatever the
 *                   specialists and change shape say (the hook drops its design line)
 *   jev:new-work    Jev reads the request as starting new work
 *   jev:line:<name> a line asking for more care (library_false_match,
 *                   protected_missed, depth_higher)
 *   jev:not-asked   added by `super-outer route` when its input has no `typed`
 *                   field: only the owner's typed words are sent, never the
 *                   agent's description, so Jev was not asked (src/cli.mjs)
 */
export function signalsForReading(judged) {
  const signals = ["jev:used", judged.design?.shown ? "jev:design" : "jev:no-design"];
  if (judged.newWork === true) signals.push("jev:new-work");
  for (const line of judged.lines ?? []) if (line?.name) signals.push(`jev:line:${line.name}`);
  return signals;
}

/**
 * The route with Jev's reading added when Jev is on and its reading was used,
 * and the word route unchanged otherwise. Never throws.
 */
export async function routeWithJev({ typed, route, env = process.env, cwd = process.cwd(), budgetMs } = {}) {
  if (typeof typed !== "string" || !typed.trim() || followsOwnSkill(route)) return route;
  let judged = null;
  try {
    const { judgeRoute } = await import("./judge.mjs");
    judged = await judgeRoute({ typed, route, env, cwd, ...(Number.isFinite(budgetMs) ? { budgetMs } : {}) });
  } catch {
    return route;
  }
  if (judged?.status !== "used" || !judged.route || typeof judged.route !== "object") return route;
  return { ...judged.route, signals: [...new Set([...(judged.route.signals ?? []), ...signalsForReading(judged)])].sort() };
}
