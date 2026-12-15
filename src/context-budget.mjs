/**
 * Keeps the text the prompt hook hands to the assistant within a budget.
 *
 * Claude Code replaces a hook's added context with a file path and a
 * 2,000-character preview once it passes 10,000 characters. Everything after
 * the preview is then lost, and the lines that hold a build or name a dependency sat near
 * the end. With 6.8.0 a realistic CRITICAL request reached 10,935 characters
 * from a 120-character install folder.
 *
 * Text within the budget is handed over exactly as it was assembled: the same
 * lines, in the same order, in the same words. Text over the budget is
 * changed in three steps, each only as far as needed:
 *
 * 1. the references folder is stated once and every file under it is named
 *    relative to it, because that folder's path was repeated up to thirty
 *    times;
 * 2. the lines are put in the priority order below, so the route header and
 *    the lines that permit or hold a build come first and sit inside the
 *    part a host would preview;
 * 3. if the text is still too long, whole lines are dropped from the end of
 *    that order and one sentence says the rest is in the skill. The hook has
 *    by then marked a due deferral as said for the session, so when a ledger
 *    line is dropped the same sentence names the command that lists them.
 *
 * Steps 1 and 2 are taken together: the hold line of the request the review
 * found sat 9,300 characters in, and compact paths alone would have left it
 * 6,000 characters in.
 *
 * The result is never longer than the budget, whatever the lines hold and
 * wherever Super-outer is installed. This module only measures and orders
 * text. It reads nothing and never changes a line's words.
 */
import path from "node:path";

/** The longest text the prompt hook hands over, with room to spare under the hosts' 10,000. */
export const CONTEXT_BUDGET = 9_500;

/**
 * The order lines are kept in once the text is over the budget, most
 * important first. Lines are dropped from the end of this order, so a line is
 * only left out after every line below it has gone. Lines of the same kind
 * keep the order they were assembled in.
 */
export const PRIORITY = Object.freeze([
  // The route header: the depth, or the task this message continues, the
  // skill to use, and where its reference files are.
  "route",
  "skill",
  "plugins",       // the plugins this message needs that are not open yet (7.1)
  "outage",        // Jev has stopped answering (7.1)
  "folder",
  // Lines that permit or hold a build. Losing one changes what the assistant
  // may do, so they come before everything else.
  "ambiguity",     // the one question that settles what the request means
  "plan",          // the brief or story walk: wait for the owner, or the granted wording
  "assumptions",   // the assumption block: reply 'ok' first, or proceed on delegated choices
  "design",        // the design path: render before a screen is built, or build this turn
  "scope",         // a scope change or "can we include": affected parts wait for the owner
  "approval",      // the owner tried to waive the approval phrase: what a general yes cannot replace
  // The dependency lines.
  "investigation", // a failure to trace before anything is fetched or changed
  "adoption",      // a new dependency or integration
  // The rest, roughly by how much the turn loses without them. The skill
  // holds the procedures behind most of these.
  "tier",          // the review tier, the checks it pays for and any short walk (7.0)
  "named",         // protected words the request only names, so no protected floor
  "allowance",     // the question allowance
  "specialists",   // the specialists selected
  "prototype",     // the experiment track
  "walk-due",      // a plan asked for with no story walk recorded
  "libraries",     // the failure-mode libraries
  "brief-offer",   // the offer of a brief, which never holds up the change
  "scale",         // the scale specialist the brief's numbers add
  "approach",      // the engineering approach stage
  "correction",    // a correction to trace to its source
  "jev",           // lines Jev's reading adds
  "other",         // a line of a kind this list does not name
  "ledger",        // deferred parts now due: the longest lines, and the ledger still holds them
]);

const rankOf = (kind) => {
  const rank = PRIORITY.indexOf(kind);
  return rank < 0 ? PRIORITY.indexOf("other") : rank;
};
const joined = (lines) => lines.map(({ text }) => text).join(" ");

/**
 * The text to hand over, from the assembled lines.
 *
 * @param {({ kind: string, text: string } | string)[]} lines The lines in the order they were
 *   assembled. A bare string is a line of no named kind.
 * @param {{ limit?: number, referencesDir?: string, skillName?: string }} [options]
 *   `referencesDir` is the absolute folder the reference files sit in, and
 *   `skillName` is the skill the closing sentence points at.
 * @returns {string} At most `limit` characters.
 */
export function budgetContext(given, { limit = CONTEXT_BUDGET, referencesDir = "", skillName = "super-outer" } = {}) {
  const lines = given.map((line) => (typeof line === "string" ? { kind: "other", text: line } : line));
  const assembled = joined(lines);
  if (assembled.length <= limit) return assembled;

  // 1. State the references folder once and name its files relative to it.
  const prefix = referencesDir ? `${referencesDir}${path.sep}` : "";
  let working = lines;
  if (prefix && assembled.includes(prefix)) {
    const folder = { kind: "folder", text: `Reference files below are named relative to ${referencesDir}.` };
    const compact = [...lines.map((line) => ({ ...line, text: line.text.split(prefix).join("") })), folder];
    if (joined(compact).length < assembled.length) working = compact;
  }

  // 2. Put the lines in priority order.
  const ranked = working
    .map((line, index) => ({ text: line.text, rank: rankOf(line.kind), index }))
    .sort((left, right) => left.rank - right.rank || left.index - right.index);
  const ordered = joined(ranked);
  if (ordered.length <= limit) return ordered;

  // 3. Drop whole lines from the end and say where the rest is. The ledger
  // lines rank last, so if anything is dropped a ledger line is.
  const dropsLedger = ranked.some(({ rank }) => rank === rankOf("ledger"));
  const closing = `Further guidance for this route is in the ${skillName} skill${dropsLedger ? ", and `super-outer ledger check` lists the deferred parts that are due" : ""}.`;
  const kept = [];
  let length = closing.length;
  for (const { text } of ranked) {
    if (length + text.length + 1 > limit) break;
    kept.push(text);
    length += text.length + 1;
  }
  // The cut only matters when the limit is shorter than the closing sentence.
  return [...kept, closing].join(" ").slice(0, limit);
}
