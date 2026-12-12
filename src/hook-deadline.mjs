/**
 * The prompt hook's time plan, from 5.20.1.
 *
 * The host discards everything a prompt hook printed when the hook passes its
 * time limit, so a route that is late is lost whole. Measured on 16 October
 * 2026, the hook's steps each have a limit of their own (Jev 2.5 s, the agent
 * checklist search 1.5 s, the ledger search 0.8 s), but nothing watched their
 * sum. Under load the process also starts late: up to 0.6 s passed before the
 * hook's first line ran with sixteen sessions starting at once, against 20 ms
 * at rest. A planning prompt in a repository with a task record took 5.7 s
 * with no extra load at all.
 *
 * So the optional steps share one deadline, counted from the moment the
 * process launched (performance.now() starts there). Each step is given what
 * is left after keeping a reserve for the steps behind it, up to its own
 * limit, and is skipped when less than its floor is left. The word route needs
 * none of these steps, so it is always delivered. The deadline leaves the
 * host's limit of 10 s room for a start that the process itself cannot see.
 */

export const PROMPT_DEADLINE_MS = 4000;

/**
 * The longest deadline SUPER_OUTER_HOOK_DEADLINE_MS may set. The host stops
 * the prompt hook at 10 s (hooks.json), so this keeps 2 s for a late start.
 */
export const MAX_PROMPT_DEADLINE_MS = 8000;

/**
 * The deadline the prompt hook keeps. SUPER_OUTER_HOOK_DEADLINE_MS can
 * lengthen it up to MAX_PROMPT_DEADLINE_MS and never shortens it; anything
 * else keeps PROMPT_DEADLINE_MS. It exists for tests about one step (Jev, a
 * search) rather than about the deadline: on a loaded test machine the
 * process can start seconds late, the four seconds run out before the step,
 * and the step a test checks is skipped with no fault in the code.
 */
export function promptDeadlineMs(env = process.env) {
  const asked = Number(String(env?.SUPER_OUTER_HOOK_DEADLINE_MS ?? "").trim());
  if (!Number.isInteger(asked) || asked <= PROMPT_DEADLINE_MS) return PROMPT_DEADLINE_MS;
  return Math.min(asked, MAX_PROMPT_DEADLINE_MS);
}

/** Jev answered in 0.6 to 1.2 s in the measurements; below this a call is not worth sending. */
export const JEV_FLOOR_MS = 300;

/** Kept back from Jev for building the output and the two searches behind it. */
export const AFTER_JEV_RESERVE_MS = 300;

/** Starting `git grep` costs about 40 ms at rest; below this a search cannot finish. */
export const SEARCH_FLOOR_MS = 100;

/** Kept back from each search for writing the output. */
export const AFTER_SEARCH_RESERVE_MS = 50;

/**
 * The time a step may take: what is left before the deadline after the
 * reserve, capped by the step's own limit. Zero means there is not enough left
 * for the step to be worth starting, and the caller skips it.
 */
export function stepBudget({ elapsedMs, limitMs, reserveMs = 0, floorMs = 0, deadlineMs = PROMPT_DEADLINE_MS }) {
  const left = Math.floor(deadlineMs - elapsedMs - reserveMs);
  const granted = Math.min(limitMs, left);
  return Number.isFinite(granted) && granted >= floorMs && granted > 0 ? granted : 0;
}
