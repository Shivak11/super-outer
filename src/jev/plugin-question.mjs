/**
 * Which of the owner's plugins a typed message needs, as Jev reads it (7.1).
 *
 * The four questions are separate from the route's frozen set and have their
 * own call, because this state also carries up to four earlier typed requests
 * from the same session: "go ahead" and "why is this still like this" name no
 * kind of work on their own. Each earlier request passes the same refusals as
 * the current one, and one that fails is left out. Assistant text, file
 * contents and repository names are never part of the state.
 */
import { askJev, resolveEndpoint, resolveTimeout } from "./client.mjs";
import { noteHealth } from "./health.mjs";
import { stateFor, typedRefusal } from "./judge.mjs";
import { loadSettings, resolveDataDir } from "./settings.mjs";

export const PLUGIN_QUESTION_VERSION = "7.1.0-r1";
export const PLUGINS = Object.freeze(["super-outer", "super-writer", "super-design", "shva"]);
export const EARLIER = Object.freeze({ messages: 4, characters: 400 });

/** At or above this reading a plugin is chosen. Set on the development cases. */
export const CHOSEN_AT = 0.6;
/** A long reply in the chat is stopped only at or above this reading, because the owner has already seen it. */
export const REPLY_STOP_AT = 0.7;

const keyOf = (plugin) => plugin.replace(/-/g, "_");
const noul = (instructions, whenTrue, whenFalse) => ({ type: "noul", instructions, criteria: { true: whenTrue, false: whenFalse } });

export function buildPluginQuestions() {
  const now = "Read latest_request as the next message in the conversation that earlier_requests began. ";
  return {
    super_outer: noul(
      `${now}It asks for software work now: planning, building, changing, fixing, testing, reviewing, deploying or installing an app, a website, a service, an agent, a plugin, an automation or a repository, or choosing its technology.`,
      "Answering means doing or planning work on software, including carrying on software work that the earlier requests started",
      "Answering means something else, or only a status, a fact, a thank-you or a plain choice",
    ),
    super_writer: noul(
      `${now}It asks for wording now: a post, essay, email, message, chapter, proposal, script or page copy to be written, rewritten, shortened or improved for someone to read.`,
      "Answering means producing or changing words that a person will read, including another round on a piece of writing the earlier requests started",
      "Answering means something else; a handoff, plan, specification or note about software, and words the assistant writes to report its own work, do not count",
    ),
    super_design: noul(
      `${now}It asks for something people look at to be made or changed now: a screen, mockup, page layout, dashboard, deck, diagram, picture or video.`,
      "Answering means making or changing how something looks, including another round on a visual the earlier requests started",
      "Answering means something else, or a change with no effect on how anything looks",
    ),
    shva: noul(
      `${now}It asks for teaching material, a course, a session, a case or a worksheet; for a search of the writer's own books and highlights; or for help thinking through a decision, a strategy, a negotiation or a problem with people at work.`,
      "Answering means preparing teaching, searching the writer's own books, or reasoning through a decision or a situation with people",
      "Answering means something else, such as a decision only about code or technology",
    ),
  };
}

/** The state sent: the current request and the earlier ones that may be sent, oldest first. */
export function pluginState(text, earlier = []) {
  const kept = earlier
    .map((item) => String(item ?? "").trim())
    .filter((item) => item && typedRefusal(item) === null)
    .slice(-EARLIER.messages)
    .map((item) => stateFor(item.replace(/\s+/g, " ")).slice(0, EARLIER.characters));
  return { earlier_requests: kept, latest_request: stateFor(text) };
}

/** { plugin: probability } for all four, or null when any answer is missing or out of range. */
export function readPlugins(answers) {
  const readings = {};
  for (const plugin of PLUGINS) {
    const value = answers?.[keyOf(plugin)]?.noul;
    if (typeof value !== "number" || !(value >= 0 && value <= 1)) return null;
    readings[plugin] = value;
  }
  return readings;
}

/** Returns { readings, status, reason }. Never throws; readings is null whenever Jev gave no usable answer. */
export async function askPlugins({ typed, earlier = [], env = process.env, budgetMs, now = new Date() } = {}) {
  const none = (status, reason) => ({ readings: null, status, reason });
  try {
    const settings = loadSettings({ env });
    if (settings.state !== "on") return none("skipped", settings.state);
    const text = typeof typed === "string" ? typed.trim() : "";
    const refused = typedRefusal(text);
    if (refused) return none("skipped", refused);
    const ownLimit = resolveTimeout(env);
    const timeoutMs = Number.isFinite(budgetMs) && budgetMs > 0 ? Math.min(ownLimit, Math.floor(budgetMs)) : ownLimit;
    const sendEarlier = !/^(?:off|0|false)$/i.test(String(env?.SUPER_OUTER_JEV_EARLIER ?? "").trim());
    const answer = await askJev({
      key: settings.key,
      state: pluginState(text, sendEarlier ? earlier : []),
      questions: buildPluginQuestions(),
      ...(settings.model ? { model: settings.model } : {}),
      endpoint: resolveEndpoint(env),
      timeoutMs,
    });
    noteHealth({ dataDir: resolveDataDir(env), answer, now });
    if (!answer.ok) return none("failed", answer.reason);
    const readings = readPlugins(answer.answers);
    return readings ? { readings, status: "used", reason: null } : none("failed", "malformed");
  } catch {
    return none("failed", "internal_error");
  }
}
