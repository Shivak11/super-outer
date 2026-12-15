/**
 * Opening the right plugin without being told (7.1).
 *
 * A line in the prompt naming the skill was followed less than half the time
 * on larger work, so the choice made at the prompt is checked again at the
 * call that delivers the work. This module holds the session's notes (what was
 * chosen, which plugins were opened, what was refused), says which calls
 * deliver which plugin's work, and decides whether a call is refused.
 *
 * Notes are one JSON line per event in a file for the session, appended so
 * that hooks running side by side never overwrite each other. They hold plugin
 * names, readings, depths and times, and never any typed text.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { typedText } from "./host-blocks.mjs";
import { isPlanFile } from "./work-under-way.mjs";

export const SWITCH = "SUPER_OUTER_PLUGIN_CHECK";
export const isOn = (env = process.env) => !/^(?:off|0|false)$/i.test(String(env?.[SWITCH] ?? "").trim());

const PLUGINS = ["super-outer", "super-writer", "super-design", "shva"];
/** What to open when the choice names a plugin and not one skill. */
const OPEN = Object.freeze({
  "super-outer": "super-outer:super-outer",
  "super-writer": "super-writer:super-writer",
  "super-design": "super-design:super-design",
  shva: "the matching shva skill",
});
const WORK = Object.freeze({
  "super-outer": "software work",
  "super-writer": "writing for a reader",
  "super-design": "something people look at",
  shva: "teaching, the owner's library or a decision",
});

// ------------------------------------------------------------------ which plugins this host can open

const readText = (file) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

/** The plugins of the four that are switched on in this host. Super-outer is running, so it always is. */
export function openablePlugins({ isCodex = false, env = process.env, home = os.homedir() } = {}) {
  const found = new Set(["super-outer"]);
  if (isCodex) {
    const config = readText(path.join(env.CODEX_HOME || path.join(home, ".codex"), "config.toml"));
    for (const block of config.split(/^(?=\[)/m)) {
      const name = /^\[plugins\."([a-z0-9-]+)@[^"\]]+"\]/.exec(block)?.[1];
      if (name && /^\s*enabled\s*=\s*true\b/m.test(block)) found.add(name);
    }
  } else {
    try {
      const settings = JSON.parse(readText(path.join(env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"), "settings.json")));
      for (const [id, on] of Object.entries(settings?.enabledPlugins ?? {})) if (on === true) found.add(id.split("@")[0]);
    } catch {
      // Settings that cannot be read name no plugin, so nothing is asked of one.
    }
  }
  return PLUGINS.filter((plugin) => found.has(plugin));
}

// ------------------------------------------------------------------ the session's notes

const NOTES_LIMIT = 512 * 1024;
const notesFile = (session) => {
  if (!session) return null;
  const key = createHash("sha256").update(JSON.stringify([session, "plugin-choice"])).digest("hex");
  const stateRoot = process.env.SUPER_OUTER_STATE_DIR || path.join(os.tmpdir(), "super-outer-state");
  return path.join(path.resolve(stateRoot), "plugin-choice", `${key}.jsonl`);
};

/** Appends one note and says whether it was kept. A refusal that cannot be noted is not given, or every repeat would be refused too. */
export function note(session, event, { now = Date.now() } = {}) {
  try {
    const file = notesFile(session);
    if (!file) return false;
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.appendFileSync(file, `${JSON.stringify({ ...event, at: now })}\n`, { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

/**
 * The notes folded into what matters now: the number of the current message,
 * its choice, the message each plugin was last opened in (forgotten at a
 * compaction), whether another skill was opened for this message, and when
 * each plugin was first refused in it.
 */
export function readNotes(session) {
  const state = { message: 0, choice: [], depth: null, larger: false, opened: {}, otherSkill: false, refused: {} };
  try {
    const file = notesFile(session);
    if (!file || fs.statSync(file).size > NOTES_LIMIT) return state;
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event.kind === "message") Object.assign(state, { message: state.message + 1, choice: [], depth: null, larger: false, otherSkill: false, refused: {} });
      else if (event.kind === "choice") Object.assign(state, { choice: (event.plugins ?? []).filter(({ plugin }) => PLUGINS.includes(plugin)), depth: event.depth ?? null });
      else if (event.kind === "larger") state.larger = true;
      else if (event.kind === "opened" && PLUGINS.includes(event.plugin)) state.opened[event.plugin] = state.message;
      else if (event.kind === "opened") state.otherSkill = true;
      else if (event.kind === "refused" && PLUGINS.includes(event.plugin)) state.refused[event.plugin] ??= event.at;
      else if (event.kind === "compacted") state.opened = {};
    }
  } catch {
    // No notes yet.
  }
  return state;
}

// ------------------------------------------------------------------ which skill a call or a message opens

const SHELL_TOOLS = new Set(["bash", "shell", "exec", "exec_command", "command"]);
// Codex can hand a command over as a list whose last item is the script.
const commandOf = (args) => {
  const value = args.command ?? args.cmd ?? args.script ?? "";
  return String(Array.isArray(value) ? value.at(-1) ?? "" : value);
};

// Opened by standing instructions at set moments, so they say nothing about
// whether a skill was chosen for the work in hand.
const ROUTINE = new Set(["task-observer", "using-superpowers", "update-config", "wiki-capture", "wiki-update", "wiki-expertise", "wiki-ingest", "wiki-synthesize", "wiki-query"]);

/** The plugin a skill name belongs to, "other" for another deliberate choice, or null for a routine one. */
export function pluginOfSkill(name) {
  const value = String(name ?? "").trim().replace(/^\//, "").toLowerCase();
  if (!/^[a-z0-9][\w:.-]*$/.test(value)) return null;
  const [prefix, rest] = value.includes(":") ? value.split(/:(.*)/s) : [value, value];
  if (PLUGINS.includes(prefix)) return prefix;
  return ROUTINE.has(rest) ? null : "other";
}

const SKILL_FILE = /(?:^|\/)([^/\s]+)\/SKILL\.md$/;
// A shell command opens a skill only by printing its file. A path that is
// added, compared, searched or listed has not been read.
const PRINTS = /^(?:cat|head|tail|less|more|bat|nl|sed\s+-n)\s/;
const pluginOfFile = (file) => {
  const skill = SKILL_FILE.exec(file)?.[1];
  if (!skill) return null;
  return PLUGINS.find((one) => file.split("/").slice(0, -2).includes(one)) ?? pluginOfSkill(skill);
};

/** The plugins a tool call opens: the Skill tool, or a SKILL.md read by path, as Codex opens one. */
export function openedBy(tool, args = {}) {
  const name = String(tool ?? "").toLowerCase();
  if (name === "skill") return [pluginOfSkill(args.skill ?? args.name)].filter(Boolean);
  if (name === "read") return [pluginOfFile(String(args.file_path ?? args.path ?? ""))].filter(Boolean);
  if (!SHELL_TOOLS.has(name)) return [];
  const found = new Set();
  for (const part of commandOf(args).slice(0, 20_000).split(/&&|\|\||[;|\n]/).map((one) => one.trim())) {
    // Printing into a file is writing one, not reading it; 2>/dev/null is neither.
    if (!PRINTS.test(part) || /(?<![0-9&])>/.test(part)) continue;
    for (const [, quoted, plain] of part.matchAll(/["']([^"']+)["']|(\S+)/g)) {
      const plugin = pluginOfFile(quoted ?? plain);
      if (plugin) found.add(plugin);
    }
  }
  return [...found];
}

/** The plugins a Codex mention opens, such as $super-writer or $shva:plan-session: Codex adds the skill's text itself. */
export const openedByMention = (text) => [...new Set(
  [...String(text ?? "").slice(0, 4000).matchAll(/(?:^|\s)\$([a-z][\w.-]*(?::[\w.-]+)?)(?=$|[\s,.;:!?])/g)].map(([, name]) => pluginOfSkill(name)).filter(Boolean),
)];

/** The plugin a typed slash command opens, such as /super-writer:super-writer, or null. */
export const openedByCommand = (text) => {
  const name = /^\s*\/([A-Za-z][\w.-]*:[\w.-]+|[A-Za-z][\w.-]*)(?=\s|$)/.exec(String(text ?? ""))?.[1]
    ?? /<command-name>\/?([\w:.-]+)<\/command-name>/.exec(String(text ?? ""))?.[1];
  const plugin = name ? pluginOfSkill(name) : null;
  // A bare host command such as /model is not a skill.
  return plugin === "other" && !name.includes(":") ? null : plugin;
};

// ------------------------------------------------------------------ the earlier typed requests

const TAIL_BYTES = 2 * 1024 * 1024;

/**
 * The last typed requests before this one, oldest first, from the end of the
 * host's own transcript. Only a person's messages are returned: tool results,
 * host text, summaries and helper agents' turns are left out.
 */
export function earlierRequests(transcript, current, { count = 4 } = {}) {
  const found = [];
  let descriptor;
  try {
    if (!transcript || !fs.statSync(transcript).isFile()) return [];
    descriptor = fs.openSync(transcript, "r");
    const { size } = fs.fstatSync(descriptor);
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    fs.readSync(descriptor, buffer, 0, length, size - length);
    const lines = buffer.toString("utf8").split("\n");
    if (size > length) lines.shift();
    const now = String(current ?? "").trim();
    for (let index = lines.length - 1; index >= 0 && found.length < count; index -= 1) {
      const typed = typedIn(lines[index]);
      if (typed && typed !== now && typed !== found[0]) found.unshift(typed);
    }
  } catch {
    return found;
  } finally {
    if (descriptor !== undefined) try { fs.closeSync(descriptor); } catch {}
  }
  return found;
}

const textParts = (content) => typeof content === "string"
  ? content
  : Array.isArray(content) && !content.some((part) => part?.type === "tool_result")
    ? content.filter((part) => part?.type === "text" || part?.type === "input_text").map((part) => part.text ?? "").join("\n")
    : "";

// Text a host puts in a person's turn under no tag of its own, and any text that opens with a tag.
const HOST_WRITTEN = /^(?:\[Request interrupted|# (?:Files mentioned by the user|AGENTS\.md instructions|Context from my IDE)|<\/?[a-z])/i;

function typedIn(line) {
  if (!/"user|"UserMessage"/.test(line) || line.length > 200_000) return "";
  let row;
  try {
    row = JSON.parse(line);
  } catch {
    return "";
  }
  let raw = "";
  if (row.type === "user" && !row.isMeta && !row.isSidechain && !row.isCompactSummary && !row.toolUseResult) raw = textParts(row.message?.content);
  // Codex marks what a person typed as a user message event. Its other items
  // with the role "user" also carry AGENTS.md, skill files and file lists.
  else if (row.type === "event_msg" && row.payload?.item?.type === "UserMessage") raw = textParts(row.payload.item.content);
  else if (row.type === "event_msg" && row.payload?.type === "user_message") raw = String(row.payload.message ?? "");
  const typed = raw ? String(typedText(raw) ?? "").trim() : "";
  return HOST_WRITTEN.test(typed) ? "" : typed;
}

// ------------------------------------------------------------------ the choice

const LARGER = new Set(["FOCUSED", "FULL", "CRITICAL"]);

/**
 * The plugins this message needs, best first. Jev's readings decide when there
 * are any; otherwise the word route stands in with what it is sure of: the
 * owner of a request that is not software, or super-outer for larger work.
 */
export function choosePlugins({ readings, route, openable, cut }) {
  const chosen = readings
    ? Object.entries(readings).filter(([, reading]) => reading >= cut).map(([plugin, reading]) => ({ plugin, reading }))
    : wordChoice(route);
  return chosen.filter(({ plugin }) => openable.includes(plugin)).sort((a, b) => (b.reading ?? 0) - (a.reading ?? 0));
}

function wordChoice(route) {
  const owner = route?.signals?.find((signal) => signal.startsWith("owner:"))?.slice("owner:".length);
  if (owner && route.signals.includes("not-software")) return [{ plugin: owner.split(":")[0], reading: null }];
  return LARGER.has(route?.mode) ? [{ plugin: "super-outer", reading: null }] : [];
}

/** How many typed messages an opened plugin keeps covering. Software work is one long piece, so super-outer covers until a compaction. */
const COVERS = Object.freeze({ "super-outer": Infinity, "super-writer": 8, "super-design": 8, shva: 8 });

export const isOpen = (notes, plugin) => Number.isInteger(notes.opened[plugin]) && notes.message - notes.opened[plugin] < COVERS[plugin];

/** The line that names the chosen plugins not open yet, or null. */
export function choiceLine(notes) {
  const missing = notes.choice.filter(({ plugin }) => !isOpen(notes, plugin)).map(({ plugin }) => plugin);
  if (missing.length === 0) return null;
  return `This message needs ${missing.map((plugin) => `${OPEN[plugin]} (${WORK[plugin]})`).join(" and ")}, not open yet: open ${missing.length === 1 ? "it" : "them"} before starting. Work delivered without it is stopped once.`;
}

// ------------------------------------------------------------------ the check at delivery

const PROSE_FILE = /\.(?:mdx?|txt|docx?|rtf|odt)$/i;
const DOCUMENT_FILE = /\.(?:mdx?|txt|docx?|pptx?|pdf|html?)$/i;
const EDIT_TOOLS = new Set(["write", "edit", "multiedit", "notebookedit", "apply_patch", "applypatch"]);
const SHOWS_A_PAGE = /(?:^|__)(?:publish_files|publish_version|edit_version|senduserfile)$/i;
const SENDS_WORDS = /(?:^|_)(?:create|update|save|add|send|post|publish|reply)(?:_[a-z]+)*_(?:draft|drafts|message|messages|mail|email|post|page|note|comment|document|doc)s?$|drafts?_save$|linkedin_(?:post|comment)$/i;
const COMMITS = /(?:^|[;&|(]\s*|\n\s*)(?:[A-Z_]+=\S+\s+)*(?:git\s+(?:-[Cc]\s+\S+\s+)*commit|gh\s+pr\s+create)\b/;

const insideRepository = (file, cwd) => {
  for (let folder = path.dirname(path.resolve(cwd || ".", file)); ; folder = path.dirname(folder)) {
    if (fs.existsSync(path.join(folder, ".git"))) return true;
    if (path.dirname(folder) === folder) return false;
  }
};

/** What this call would deliver of the plugin's kind of work, in plain words, or null. `paths` are the files it writes. */
export function delivers(plugin, { tool, args = {}, paths = [], cwd, depth }) {
  const name = String(tool ?? "");
  const lower = name.toLowerCase();
  const edits = EDIT_TOOLS.has(lower);
  if (plugin === "super-outer") {
    if (/^exit_?plan_?mode$/i.test(name) || (edits && paths.some(isPlanFile))) return "saving the plan";
    if (!LARGER.has(depth)) return null;
    if (SHELL_TOOLS.has(lower) && COMMITS.test(commandOf(args))) return "committing the work";
    return edits && paths.some((file) => !PROSE_FILE.test(file) && insideRepository(file, cwd)) ? "changing the code" : null;
  }
  if (plugin === "super-writer") {
    if (edits && paths.some((file) => PROSE_FILE.test(file) && !isPlanFile(file))) return "saving the writing";
    return lower.startsWith("mcp__") && SENDS_WORDS.test(name) ? "sending the writing" : null;
  }
  if (plugin === "shva") {
    if (edits && paths.some((file) => DOCUMENT_FILE.test(file) && !isPlanFile(file))) return "saving the document";
    return SHOWS_A_PAGE.test(name) ? "showing the document" : null;
  }
  // Super-design's own gate covers what people look at.
  return null;
}

/** Calls the host runs side by side are all refused; a repeat after this long goes ahead. */
const SAME_BATCH_MS = 1500;

const mustOpen = (notes, plugin) => !isOpen(notes, plugin) && !(plugin !== "super-outer" && notes.otherSkill);

const listed = (plugins, of) => plugins.map((plugin) => of[plugin]).join(" and ");

/**
 * { plugins, reason } when this call is refused, else null. One refusal names
 * every plugin the call needs, so the same call is never refused a second time
 * for another of them. The caller notes the refusal before it is shown.
 */
export function checkDelivery(notes, call, { now = Date.now() } = {}) {
  const depth = notes.larger ? "FULL" : notes.depth;
  const due = notes.choice.map(({ plugin }) => plugin)
    .filter((plugin) => mustOpen(notes, plugin) && !(now - notes.refused[plugin] > SAME_BATCH_MS))
    .map((plugin) => ({ plugin, doing: delivers(plugin, { ...call, depth }) }))
    .filter(({ doing }) => doing);
  if (due.length === 0) return null;
  const plugins = due.map(({ plugin }) => plugin);
  return {
    plugins,
    reason: `Super-outer stopped ${due[0].doing} because this is ${listed(plugins, WORK)} and ${listed(plugins, OPEN)} ${plugins.length === 1 ? "has" : "have"} not been opened for it. Open ${plugins.length === 1 ? "it, follow it" : "them, follow them"}, then deliver. If this is not that kind of work, repeat the same call and it goes ahead.`,
  };
}

const LONG_REPLY_WORDS = 150;

/**
 * { plugins, reason } when a long reply in the chat is itself the writing or
 * the teaching, else null. The owner has already seen the reply, so this needs
 * a surer reading, and a reply that ends by asking the owner is left alone.
 */
export function checkReply(notes, reply, { cut }) {
  const text = String(reply ?? "").trim();
  if (text.split(/\s+/).length < LONG_REPLY_WORDS || /\?["'”’)*_\s]*$/.test(text)) return null;
  const prose = notes.choice.filter(({ plugin }) => plugin === "super-writer" || plugin === "shva");
  // Sent back once for a message, whichever of the two it was for.
  if (prose.some(({ plugin }) => notes.refused[plugin] !== undefined)) return null;
  const plugins = prose.filter(({ plugin, reading }) => reading !== null && reading >= cut && mustOpen(notes, plugin)).map(({ plugin }) => plugin);
  if (plugins.length === 0) return null;
  return {
    plugins,
    reason: `The last message asked for ${listed(plugins, WORK)}, and the reply was given without opening ${listed(plugins, OPEN)}. Open ${plugins.length === 1 ? "it, check the reply against it" : "them, check the reply against them"}, and give the owner the corrected version with one line saying so. If the reply was not that kind of work, or already meets it, say so in one line and stop.`,
  };
}
