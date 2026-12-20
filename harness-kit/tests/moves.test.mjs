/**
 * harness-kit/moves.json against a frozen answer key (handover §1, 11 Dec 2026)
 * and the rules the schema cannot express.
 *
 * Why an answer key: the schema alone passed a manifest that retired a skill
 * §1 keeps, moved build-dashboard to shva, emptied retired_plugins and named
 * no plugin in a not-for sentence (A1 adversarial check, finding 6). The key
 * below is fixed data copied from §1; changing it is a plan change, not a
 * manifest edit. Every rule has a planted fault further down that must make
 * that rule, by id, report a problem.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { loadSchema, validate } from "../lib/schema.mjs";

const KIT_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MOVES_FILE = path.join(KIT_DIR, "moves.json");
const readMoves = () => JSON.parse(fs.readFileSync(MOVES_FILE, "utf8"));

// ---------------------------------------------------------------------------
// ANSWER KEY: handover §1 "Where each of shva's 41 skills goes", frozen.
// ---------------------------------------------------------------------------

/** shva skill -> the plugin that owns it after the overhaul (§1 table). */
const SHVA_OWNER = Object.freeze({
  // Super-outer: software.
  "break-the-service": "super-outer",
  "test-with-a-user-cabinet": "super-outer", // software targets; split, see SPLITS
  "build-even-glasses-app": "super-outer",
  "clean-up-mac": "super-outer",
  "manage-jira-work": "super-outer",
  // super-design: anything people look at.
  "build-dashboard": "super-design",
  "critique-page-design": "super-design",
  "build-pitch-deck": "super-design",
  "build-session-deck": "super-design",
  "build-interactive-brain": "super-design",
  "draw-system-diagram": "super-design", // the non-software part; split, see SPLITS
  // super-writer: prose for readers (routes behind one front door, §4.5).
  "write-linkedin-post": "super-writer",
  "write-substack-post": "super-writer",
  "write-essay": "super-writer",
  "write-book-chapter": "super-writer",
  "turn-session-into-article": "super-writer",
  "publish-to-medium": "super-writer",
  "find-post-ideas": "super-writer",
  "review-paper": "super-writer",
  "profile-from-text": "super-writer",
  // Stays in shva: thinking, teaching and learning.
  "build-course": "shva",
  "plan-session": "shva",
  "make-worksheet": "shva",
  "convert-to-workbook": "shva",
  "find-teaching-material": "shva",
  "design-learning-game": "shva",
  "combine-weak-signals": "shva",
  "think-through-a-decision": "shva",
  "prioritise-ai-use-cases": "shva",
  "handle-office-politics": "shva",
  "spot-hidden-agendas": "shva",
  "choose-a-book": "shva",
  "search-my-books": "shva",
  "search-highlights": "shva",
  "premise-led-work": "shva",
  "learn-the-vocabulary": "shva",
  "help": "shva",
  "meditate": "shva", // shva's own copy stays; super-outer-learning's merges into it
});

/**
 * shva skills added after the handover, each with the plugin that owns it. §1
 * stays frozen at 41; a skill added later is listed here, by name, so the
 * same coverage and owner rules apply to it.
 */
const SHVA_ADDED = Object.freeze({
  "bullshit-or-real-shit": "shva", // JaipuriaAILabs/shva-marketplace PR #2, 14 December 2026
  "find-the-say-do-gap": "shva", // added 15 December 2026
  "disarm-resistance": "shva", // Shivak11/shva-marketplace PR #21, 15 December 2026
});

/** §1 "retired" row: these skills, and only these, are retired. */
const RETIRED_SKILLS = Object.freeze(["jira-inbox", "jira-outer-dev-ticketing", "aip-pilot"]);
/** §1 "retired" row: the one whole plugin that is retired. */
const RETIRED_PLUGINS = Object.freeze(["super-outer-learning"]);
/** shva holds 41 SKILL.md files on main d9b8f0f, including the nested write-book-chapter/aip-pilot. */
const SHVA_SKILL_COUNT = 41;

/** §1 splits: the parts each split must have, by plugin, with the names §1 fixes (null: §1 gives no name). */
const SPLITS = Object.freeze({
  "test-with-a-user-cabinet": [
    { plugin: "super-outer", name: "test-with-a-user-cabinet" },
    { plugin: "shva", name: "test-with-learners" },
    { plugin: "super-writer", name: "cabinet" },
  ],
  "draw-system-diagram": [
    { plugin: "super-design", name: null },
    { plugin: "super-outer", name: "draw-system-diagram" },
  ],
});

/** §1 "moves into shva" row and the document half of the cabinet: the only merges. */
const MERGES = Object.freeze({
  "super-outer-learning.meditate": { plugin: "shva", name: "meditate" },
  "super-outer-learning.brief-me": { plugin: "shva", name: "learn-the-vocabulary" },
  "super-writer.cabinet": { plugin: "super-writer", name: "cabinet" },
});

/** §1 "Testing a course, case or document" paragraph: the only new skill. */
const NEW_SKILLS = Object.freeze({ "shva.test-with-learners": { plugin: "shva", name: "test-with-learners" } });

/** Targets that are not skill folders, so they sit outside the plugin's skills_root. */
const NON_SKILL_TARGETS = Object.freeze([{ plugin: "super-writer", name: "cabinet", path: "shared/review-kinds.json" }]);

/** The plugins whose own cached versions the clean-up may remove (A1 check, finding 2). */
const CACHE_CLEANUP_PLUGINS = Object.freeze(["shva", "super-outer-learning", "super-outer"]);
/** The only folders where uninstall names are matched. */
const HOST_SKILL_FOLDERS = Object.freeze(["~/.claude/skills", "~/.agents/skills", "~/.codex/skills"]);

/**
 * Old names each entry may remove besides its own skill name, checked against
 * shva's CHANGELOG and git history and found on the mini (A1 check, 11 Dec).
 * A name outside this key is an invented name, and invented names delete folders.
 */
const ALIASES = Object.freeze({
  "shva.build-dashboard": ["so-what-dashboard", "vid", "visual-intelligence-designer"],
  "shva.write-linkedin-post": ["linkedin-post"],
  "shva.write-substack-post": ["substack-post-writer"],
  "shva.write-essay": ["essay"],
  "shva.write-book-chapter": ["book-chapter"],
  "shva.turn-session-into-article": ["session-to-article"],
  "shva.publish-to-medium": ["medium-publish"],
  "shva.find-post-ideas": ["skill-to-linkedin"],
  "shva.review-paper": ["paper-review"],
  "shva.profile-from-text": ["persona-profile"],
  "shva.build-course": ["teaching-programme"],
  "shva.plan-session": ["teaching-session"],
  "shva.make-worksheet": ["teaching-worksheet"],
  "shva.convert-to-workbook": ["skill-to-workbook"],
  "shva.find-teaching-material": ["teaching-sources"],
  "shva.design-learning-game": ["teaching-game", "game-design-theory"],
  "shva.think-through-a-decision": [
    "strategic-inquiry", "decision-rehearsal",
    // the 18 second-order methods it holds in methods/ (A1 check, finding 1)
    "assess-constraints", "clarify-values", "compare-actor-positions", "compare-alternatives", "evidence-curation",
    "frame-the-issue", "judgement-review", "map-causality", "map-dependencies", "preserve-options",
    "stress-test-a-plan", "test-an-analogy", "trace-feedback", "use-reference-cases",
    "explore-scenarios", "update-a-forecast", "test-explanations", "trace-incentives",
  ],
  "shva.prioritise-ai-use-cases": ["use-case-portfolio"],
  "shva.spot-hidden-agendas": ["hidden-agendas"],
  "shva.choose-a-book": ["book-taste", "book-taste-curator"],
  "shva.search-my-books": ["book-search"],
});

/** The four plugins a not-for sentence may name. */
const FOUR_PLUGINS = Object.freeze(["Super-outer", "super-design", "super-writer", "shva"]);
const NAMES_A_PLUGIN = new RegExp(`(?<![\\w-])(${FOUR_PLUGINS.map((name) => name.toLowerCase()).join("|")})(?![\\w-])`, "i");
const ONE_SENTENCE = /^[A-Z][^.!?]*\.$/;

/** sha256 of lower-cased words that must never appear in shared text (decision 7); hashed so this file names no one. */
const PRIVATE_WORD_HASHES = Object.freeze([
  "eba6fd0e1aec9c8bda8e4b8f7e4e540bf0bdd03a1e95217a2f096ac66a7fa1ae",
  "120e510d821debf8e1491194d1754607aa5c6a2278086fc093230ea8d32fe67c",
  "a0ae308305ddf7fd7a24b4f75b211f48cff2fb2c0ce4d90cb6a2620d701c0d1a",
]);

// ---------------------------------------------------------------------------
// Rules. checkMoves returns { ruleId: [problem, ...] }; every list empty = pass.
// ---------------------------------------------------------------------------

const sameSet = (a, b) => a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");
const targetsOf = (entry) => (entry.action === "split" ? entry.split_parts ?? [] : entry.target ? [entry.target] : []);
const pathOf = (target) => target.path_in_target_repo;

/** Every string in the document with its JSON path, for text rules. */
const strings = (value, at = "$", out = []) => {
  if (typeof value === "string") out.push({ at, text: value });
  else if (Array.isArray(value)) value.forEach((item, index) => strings(item, `${at}[${index}]`, out));
  else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) strings(item, `${at}.${key}`, out);
  return out;
};

const RULES = {
  schema: (doc) => validate(loadSchema("moves"), doc),

  ids: (doc) => {
    const problems = [];
    const seen = new Set();
    for (const entry of doc.entries) {
      if (seen.has(entry.id)) problems.push(`duplicate id ${entry.id}`);
      seen.add(entry.id);
      const asSkill = `${entry.source?.plugin}.${entry.skill}`;
      const asPart = entry.target ? `${entry.target.plugin}.${entry.target.name}` : null;
      if (entry.id !== asSkill && !(entry.source?.skill_md === null && entry.id === asPart)) {
        problems.push(`${entry.id}: id must be ${asSkill} (or <owning plugin>.<name> for a part that is not a skill)`);
      }
      if (entry.source?.skill_md && entry.source.skill_md !== `${entry.source.path}/SKILL.md`) {
        problems.push(`${entry.id}: skill_md is not ${entry.source.path}/SKILL.md`);
      }
    }
    return problems;
  },

  "key-coverage": (doc) => {
    const problems = [];
    const shvaSkills = doc.entries.filter((entry) => entry.source?.plugin === "shva" && entry.source?.skill_md).map((entry) => entry.skill);
    const expected = [...Object.keys(SHVA_OWNER), ...RETIRED_SKILLS];
    if (expected.length !== SHVA_SKILL_COUNT) problems.push(`answer key holds ${expected.length} skills, not ${SHVA_SKILL_COUNT}`);
    for (const skill of [...expected, ...Object.keys(SHVA_ADDED)]) {
      const count = shvaSkills.filter((name) => name === skill).length;
      if (count !== 1) problems.push(`shva skill ${skill} is accounted for ${count} times`);
    }
    for (const skill of new Set(shvaSkills)) if (!expected.includes(skill) && !(skill in SHVA_ADDED)) problems.push(`${skill} is not a shva skill in §1`);
    return problems;
  },

  "key-owner": (doc) => {
    const problems = [];
    for (const [skill, owner] of [...Object.entries(SHVA_OWNER), ...Object.entries(SHVA_ADDED)]) {
      const entry = doc.entries.find((item) => item.id === `shva.${skill}`);
      if (!entry) { problems.push(`no entry shva.${skill}`); continue; }
      if (entry.target?.plugin !== owner) problems.push(`shva.${skill} goes to ${entry.target?.plugin ?? "nowhere"}, §1 says ${owner}`);
      const action = SPLITS[skill] ? "split" : owner === "shva" ? "stay" : "move";
      if (entry.action !== action) problems.push(`shva.${skill} is a ${entry.action}, §1 makes it a ${action}`);
      if (owner === "shva" && entry.target?.name !== skill) problems.push(`shva.${skill} must keep its name`);
      if (owner === "super-writer" && entry.target?.route_only !== true) problems.push(`shva.${skill} must become a super-writer route (§4.5)`);
    }
    for (const [skill, parts] of Object.entries(SPLITS)) {
      const entry = doc.entries.find((item) => item.id === `shva.${skill}`);
      const got = entry?.split_parts ?? [];
      if (got.length !== parts.length) problems.push(`shva.${skill} has ${got.length} split parts, §1 gives ${parts.length}`);
      for (const part of parts) {
        const match = got.find((item) => item.plugin === part.plugin && (part.name === null || item.name === part.name));
        if (!match) problems.push(`shva.${skill} lacks the ${part.plugin}${part.name ? `:${part.name}` : ""} part`);
      }
    }
    return problems;
  },

  "key-retire": (doc) => {
    const problems = [];
    const retired = doc.entries.filter((entry) => entry.action === "retire");
    if (!sameSet(retired.map((entry) => entry.skill), RETIRED_SKILLS)) {
      problems.push(`retired skills are [${retired.map((entry) => entry.skill).join(", ")}], §1 retires [${RETIRED_SKILLS.join(", ")}]`);
    }
    for (const entry of retired) if (entry.source?.plugin !== "shva") problems.push(`${entry.id}: only shva skills are retired`);
    if (!sameSet(doc.retired_plugins ?? [], RETIRED_PLUGINS)) {
      problems.push(`retired_plugins is [${(doc.retired_plugins ?? []).join(", ")}], §1 retires [${RETIRED_PLUGINS.join(", ")}]`);
    }
    for (const plugin of doc.plugins ?? []) {
      const status = RETIRED_PLUGINS.includes(plugin.id) ? "retired" : "live";
      if (plugin.status !== status) problems.push(`plugin ${plugin.id} is ${plugin.status}, must be ${status}`);
    }
    return problems;
  },

  "key-merges-and-new": (doc) => {
    const problems = [];
    const merges = doc.entries.filter((entry) => entry.action === "merge");
    if (!sameSet(merges.map((entry) => entry.id), Object.keys(MERGES))) {
      problems.push(`merges are [${merges.map((entry) => entry.id).join(", ")}], the key allows [${Object.keys(MERGES).join(", ")}]`);
    }
    const added = doc.entries.filter((entry) => entry.action === "new");
    if (!sameSet(added.map((entry) => entry.id), Object.keys(NEW_SKILLS))) {
      problems.push(`new skills are [${added.map((entry) => entry.id).join(", ")}], §1 adds [${Object.keys(NEW_SKILLS).join(", ")}]`);
    }
    for (const entry of [...merges, ...added]) {
      const want = MERGES[entry.id] ?? NEW_SKILLS[entry.id];
      if (want && (entry.target?.plugin !== want.plugin || entry.target?.name !== want.name)) {
        problems.push(`${entry.id} goes to ${entry.target?.plugin}:${entry.target?.name}, the key says ${want.plugin}:${want.name}`);
      }
    }
    return problems;
  },

  "uninstall-scope": (doc) => {
    const problems = [];
    const scope = doc.uninstall_scope ?? {};
    if (!sameSet(scope.host_skill_folders ?? [], HOST_SKILL_FOLDERS)) problems.push(`host_skill_folders must be exactly ${HOST_SKILL_FOLDERS.join(", ")}`);
    const cachePlugins = (scope.cache_cleanup ?? []).map((item) => item.plugin);
    if (!sameSet(cachePlugins, CACHE_CLEANUP_PLUGINS)) {
      problems.push(`cache_cleanup covers [${cachePlugins.join(", ")}], only the source plugins [${CACHE_CLEANUP_PLUGINS.join(", ")}] may be cleaned`);
    }
    const sources = new Set(doc.entries.map((entry) => entry.source?.plugin));
    for (const plugin of cachePlugins) if (!sources.has(plugin)) problems.push(`cache_cleanup names ${plugin}, which is no entry's source plugin`);
    for (const item of scope.cache_cleanup ?? []) {
      const want = RETIRED_PLUGINS.includes(item.plugin) ? "all-after-uninstall" : "older-than-installed";
      if (item.versions !== want) problems.push(`cache_cleanup for ${item.plugin} must be ${want}`);
    }
    const ids = new Set((doc.plugins ?? []).map((plugin) => plugin.id));
    for (const collision of scope.known_collisions ?? []) {
      const entry = doc.entries.find((item) => item.id === collision.entry);
      if (!entry?.uninstall_names?.includes(collision.name)) problems.push(`known collision ${collision.name} is not an uninstall name of ${collision.entry}`);
      if (ids.has(collision.served_by)) problems.push(`known collision ${collision.name} names ${collision.served_by}, one of this manifest's own plugins`);
    }
    return problems;
  },

  "not-for-one-sentence": (doc) => doc.entries
    .filter((entry) => entry.not_for !== null && entry.not_for !== undefined)
    .filter((entry) => typeof entry.not_for !== "string" || !ONE_SENTENCE.test(entry.not_for))
    .map((entry) => `${entry.id}: not_for is not one sentence: ${JSON.stringify(entry.not_for)}`),

  "not-for-names-a-plugin": (doc) => doc.entries
    .filter((entry) => typeof entry.not_for === "string" && !NAMES_A_PLUGIN.test(entry.not_for))
    .map((entry) => `${entry.id}: not_for names none of ${FOUR_PLUGINS.join(", ")}`),

  "target-paths": (doc) => {
    const problems = [];
    const roots = new Map((doc.plugins ?? []).map((plugin) => [plugin.id, plugin.skills_root]));
    for (const entry of doc.entries) {
      for (const target of targetsOf(entry)) {
        const exempt = NON_SKILL_TARGETS.some((item) => item.plugin === target.plugin && item.name === target.name && item.path === pathOf(target));
        if (exempt) continue;
        const root = roots.get(target.plugin);
        if (!root) { problems.push(`${entry.id}: target plugin ${target.plugin} has no skills_root`); continue; }
        if (!pathOf(target)?.startsWith(`${root}/`)) problems.push(`${entry.id}: ${pathOf(target)} is not under ${target.plugin}'s skills_root ${root}`);
        if (!pathOf(target)?.endsWith(`/${target.name}`)) problems.push(`${entry.id}: ${pathOf(target)} does not end in the skill name ${target.name}`);
      }
    }
    return problems;
  },

  "uninstall-names": (doc) => {
    const problems = [];
    const owner = new Map();
    for (const entry of doc.entries) {
      const names = entry.uninstall_names ?? [];
      const local = new Set();
      for (const name of names) {
        if (local.has(name)) problems.push(`${entry.id}: ${name} is listed twice`);
        local.add(name);
        if (owner.has(name) && owner.get(name) !== entry.id) problems.push(`${name} is in both ${owner.get(name)} and ${entry.id}`);
        owner.set(name, entry.id);
      }
      if (entry.source?.plugin === "shva" && entry.source?.skill_md && !names.includes(entry.skill)) {
        problems.push(`${entry.id}: its own name ${entry.skill} is missing from uninstall_names`);
      }
      const aliases = names.filter((name) => name !== entry.skill);
      const allowed = ALIASES[entry.id] ?? [];
      for (const name of aliases) if (!allowed.includes(name)) problems.push(`${entry.id}: ${name} is not a known old name of this skill`);
      for (const name of allowed) if (!names.includes(name)) problems.push(`${entry.id}: known old name ${name} is missing`);
    }
    for (const id of Object.keys(ALIASES)) if (!doc.entries.some((entry) => entry.id === id)) problems.push(`alias key names a missing entry ${id}`);
    return problems;
  },

  "one-review-term": (doc) => {
    const problems = [];
    for (const { at, text } of strings(doc)) {
      if (/\.settled_by$/.test(at)) continue; // settled_by quotes the handover word for word
      if (/reader cabinet/i.test(text)) problems.push(`${at}: says "reader cabinet"; the term is "super-writer's cabinet review"`);
      if (/super-writer's\s+cabinet(?!\s+review\b)/i.test(text)) problems.push(`${at}: "super-writer's cabinet" without "review"`);
      if (/super-writer's\s+(?!cabinet\s+review\b)(?:[\w-]+\s+){1,3}cabinet\b/i.test(text)) problems.push(`${at}: another name for super-writer's cabinet review`);
    }
    return problems;
  },

  "cross-field": (doc) => {
    const problems = [];
    const ids = new Set(doc.entries.map((entry) => entry.id));
    const plugins = new Set((doc.plugins ?? []).map((plugin) => plugin.id));
    const finals = new Set();
    for (const entry of doc.entries) for (const target of targetsOf(entry)) finals.add(`${target.plugin}:${target.name}`);
    for (const entry of doc.entries) {
      const used = [entry.source?.plugin, entry.target?.plugin, ...(entry.split_parts ?? []).map((part) => part.plugin), entry.replaced_by?.plugin];
      for (const plugin of used) if (plugin && !plugins.has(plugin)) problems.push(`${entry.id}: plugin ${plugin} is not in the plugins list`);
      for (const target of targetsOf(entry)) {
        if (target.route_only && target.plugin !== "super-writer") problems.push(`${entry.id}: route_only outside super-writer`);
      }
      if (entry.action === "stay" && (entry.target?.plugin !== entry.source?.plugin || entry.target?.name !== entry.skill)) problems.push(`${entry.id}: a stay keeps its plugin and name`);
      if (entry.action === "split") {
        const first = entry.split_parts?.[0];
        if (!first || first.plugin !== entry.target?.plugin || first.name !== entry.target?.name) problems.push(`${entry.id}: target must equal the first split part`);
        for (const part of entry.split_parts ?? []) if (part.entry && !ids.has(part.entry)) problems.push(`${entry.id}: split part points at a missing entry ${part.entry}`);
      }
      if (entry.action !== "split" && entry.split_parts !== undefined) problems.push(`${entry.id}: split_parts only on a split`);
      if (entry.action !== "retire" && entry.replaced_by !== undefined && entry.replaced_by !== null) problems.push(`${entry.id}: replaced_by only on a retire`);
      if (entry.action === "retire" && entry.replaced_by && !finals.has(`${entry.replaced_by.plugin}:${entry.replaced_by.name}`)) {
        problems.push(`${entry.id}: replaced by ${entry.replaced_by.plugin}:${entry.replaced_by.name}, which no entry puts there`);
      }
    }
    const owners = new Map();
    for (const entry of doc.entries) {
      if (entry.action === "merge") continue;
      for (const target of targetsOf(entry)) {
        if (target.route_only) continue;
        const set = owners.get(target.name) ?? new Set();
        set.add(target.plugin);
        owners.set(target.name, set);
      }
    }
    for (const [name, set] of owners) if (set.size > 1) problems.push(`${name} ends up in ${[...set].join(" and ")}`);
    return problems;
  },

  "shared-text": (doc) => {
    const problems = [];
    for (const { at, text } of strings(doc)) {
      if (/(?:^|[\s"'(])\/(?:Users|home)\/[^/\s]+/.test(text)) problems.push(`${at}: holds an absolute home path; use ~/`);
      for (const word of text.toLowerCase().split(/[^a-z]+/).filter(Boolean)) {
        if (PRIVATE_WORD_HASHES.includes(crypto.createHash("sha256").update(word).digest("hex"))) problems.push(`${at}: holds a personal name (decision 7)`);
      }
    }
    return problems;
  },
};

function checkMoves(doc) {
  const result = {};
  for (const [id, rule] of Object.entries(RULES)) {
    try { result[id] = rule(doc); } catch (error) { result[id] = [`rule crashed: ${error.message}`]; }
  }
  return result;
}

// ---------------------------------------------------------------------------
// The real manifest passes every rule.
// ---------------------------------------------------------------------------

test("moves.json passes the schema, the §1 answer key and every rule", () => {
  const result = checkMoves(readMoves());
  for (const [id, problems] of Object.entries(result)) assert.deepEqual(problems, [], `rule ${id}`);
});

test("the answer key itself matches §1's counts", () => {
  const owners = Object.values(SHVA_OWNER);
  const count = (plugin) => owners.filter((owner) => owner === plugin).length;
  assert.equal(count("super-outer"), 5);
  assert.equal(count("super-design"), 6);
  assert.equal(count("super-writer"), 9);
  assert.equal(count("shva"), 18); // 17 that stay, plus meditate
  assert.equal(owners.length + RETIRED_SKILLS.length, SHVA_SKILL_COUNT);
});

// ---------------------------------------------------------------------------
// Planted faults: each must make its rule, by id, fail.
// ---------------------------------------------------------------------------

const entryOf = (doc, id) => {
  const entry = doc.entries.find((item) => item.id === id);
  if (!entry) throw new Error(`fixture needs entry ${id}`);
  return entry;
};

const PLANTED = [
  ["schema", "an unknown action", (doc) => { entryOf(doc, "shva.help").action = "keep"; }],
  ["ids", "a duplicate id", (doc) => { entryOf(doc, "shva.help").id = "shva.meditate"; }],
  ["ids", "an id that is not <plugin>.<skill>", (doc) => { entryOf(doc, "shva.help").id = "shva.help-me"; }],
  ["key-coverage", "a shva skill left out", (doc) => { doc.entries = doc.entries.filter((entry) => entry.id !== "shva.search-highlights"); }],
  ["key-coverage", "a phantom shva skill", (doc) => {
    const copy = structuredClone(entryOf(doc, "shva.help"));
    Object.assign(copy, { id: "shva.invented", skill: "invented", uninstall_names: ["invented"] });
    Object.assign(copy.source, { path: "shva/skills/invented", skill_md: "shva/skills/invented/SKILL.md" });
    Object.assign(copy.target, { name: "invented", path_in_target_repo: "shva/skills/invented" });
    doc.entries.push(copy);
  }],
  ["key-owner", "build-dashboard moved to shva", (doc) => {
    const entry = entryOf(doc, "shva.build-dashboard");
    entry.target = { plugin: "shva", name: "build-dashboard", path_in_target_repo: "shva/skills/build-dashboard", route_only: false };
  }],
  ["key-owner", "review-paper sent to super-design", (doc) => {
    entryOf(doc, "shva.review-paper").target = { plugin: "super-design", name: "review-paper", path_in_target_repo: "plugin/skills/review-paper", route_only: false };
  }],
  ["key-owner", "a writing skill that is not a route", (doc) => { entryOf(doc, "shva.write-essay").target.route_only = false; }],
  ["key-owner", "a split that loses its course part", (doc) => {
    const entry = entryOf(doc, "shva.test-with-a-user-cabinet");
    entry.split_parts = entry.split_parts.filter((part) => part.plugin !== "shva");
  }],
  ["key-retire", "a §1 stay retired (handle-office-politics)", (doc) => {
    Object.assign(entryOf(doc, "shva.handle-office-politics"), {
      action: "retire", target: null, not_for: null,
      replaced_by: { plugin: "shva", name: "spot-hidden-agendas", why: "planted fault" },
    });
  }],
  ["key-retire", "retired_plugins emptied", (doc) => { doc.retired_plugins = []; }],
  ["key-retire", "a live plugin marked retired", (doc) => { doc.plugins.find((plugin) => plugin.id === "shva").status = "retired"; }],
  ["key-merges-and-new", "brief-me merged into the wrong skill", (doc) => {
    Object.assign(entryOf(doc, "super-outer-learning.brief-me").target, { name: "make-worksheet", path_in_target_repo: "shva/skills/make-worksheet" });
  }],
  ["key-merges-and-new", "an extra new skill", (doc) => {
    const copy = structuredClone(entryOf(doc, "shva.test-with-learners"));
    Object.assign(copy, { id: "shva.test-with-parents", skill: "test-with-parents" });
    Object.assign(copy.target, { name: "test-with-parents", path_in_target_repo: "shva/skills/test-with-parents" });
    doc.entries.push(copy);
  }],
  ["uninstall-scope", "another plugin's cache in scope", (doc) => { doc.uninstall_scope.cache_cleanup.push({ plugin: "super-design", versions: "older-than-installed" }); }],
  ["uninstall-scope", "the retired plugin's cache left out", (doc) => {
    doc.uninstall_scope.cache_cleanup = doc.uninstall_scope.cache_cleanup.filter((item) => item.plugin !== "super-outer-learning");
  }],
  ["uninstall-scope", "names matched in a plugin cache", (doc) => { doc.uninstall_scope.host_skill_folders.push("~/.claude/plugins/cache"); }],
  ["uninstall-scope", "a collision blamed on one of our own plugins", (doc) => { doc.uninstall_scope.known_collisions[0].served_by = "super-design"; }],
  ["not-for-one-sentence", "a not-for of two sentences", (doc) => {
    entryOf(doc, "shva.help").not_for = "For help with another plugin, ask it. This lists shva's skills only.";
  }],
  ["not-for-names-a-plugin", "a not-for that names no plugin", (doc) => {
    entryOf(doc, "shva.help").not_for = "Not for anything outside this list of skills.";
  }],
  ["target-paths", "a target outside the plugin's skills_root", (doc) => {
    entryOf(doc, "shva.build-pitch-deck").target.path_in_target_repo = "skills/build-pitch-deck";
  }],
  ["target-paths", "a target path that ends in another name", (doc) => {
    entryOf(doc, "shva.clean-up-mac").target.path_in_target_repo = "skills/tidy-mac";
  }],
  ["target-paths", "a split part outside its skills_root", (doc) => {
    entryOf(doc, "shva.draw-system-diagram").split_parts[0].path_in_target_repo = "shva/skills/draw-process-diagram";
  }],
  ["uninstall-names", "an invented uninstall name", (doc) => { entryOf(doc, "shva.help").uninstall_names.push("helper-classic"); }],
  ["uninstall-names", "a name listed twice in one entry", (doc) => { entryOf(doc, "shva.help").uninstall_names.push("help"); }],
  ["uninstall-names", "a name in two entries", (doc) => { entryOf(doc, "shva.meditate").uninstall_names.push("clean-up-mac"); }],
  ["uninstall-names", "a second-order method dropped", (doc) => {
    const entry = entryOf(doc, "shva.think-through-a-decision");
    entry.uninstall_names = entry.uninstall_names.filter((name) => name !== "stress-test-a-plan");
  }],
  ["uninstall-names", "a skill's own name dropped", (doc) => {
    const entry = entryOf(doc, "shva.choose-a-book");
    entry.uninstall_names = entry.uninstall_names.filter((name) => name !== "choose-a-book");
  }],
  ["one-review-term", "the old term in a not-for", (doc) => {
    entryOf(doc, "shva.test-with-learners").not_for = "For software, use Super-outer's test-with-a-user-cabinet; for a document, use super-writer's reader cabinet.";
  }],
  ["one-review-term", "a bare \"super-writer's cabinet\" in notes", (doc) => { entryOf(doc, "shva.help").notes += " Documents go to super-writer's cabinet."; }],
  ["cross-field", "split_parts on a move", (doc) => {
    entryOf(doc, "shva.clean-up-mac").split_parts = structuredClone(entryOf(doc, "shva.draw-system-diagram").split_parts);
  }],
  ["cross-field", "a stay that targets another plugin", (doc) => {
    entryOf(doc, "shva.help").target = { plugin: "super-outer", name: "help", path_in_target_repo: "skills/help", route_only: false };
  }],
  ["cross-field", "a retirement replaced by a skill nobody owns", (doc) => { entryOf(doc, "shva.jira-inbox").replaced_by.name = "jira-desk"; }],
  ["shared-text", "an absolute home path", (doc) => { entryOf(doc, "shva.help").notes += " Found at /Users/someone/.agents/skills/help."; }],
];

for (const [rule, label, plant] of PLANTED) {
  test(`planted fault is caught by rule ${rule}: ${label}`, () => {
    const doc = readMoves();
    plant(doc);
    const result = checkMoves(doc);
    assert.ok(Object.hasOwn(result, rule), `no rule named ${rule}`);
    assert.ok(result[rule].length > 0, `rule ${rule} passed a manifest with ${label}`);
  });
}

test("every rule has at least one planted fault", () => {
  const planted = new Set(PLANTED.map(([rule]) => rule));
  for (const rule of Object.keys(RULES)) assert.ok(planted.has(rule), `rule ${rule} has no planted fault`);
});

test("the schema refuses split_parts on a move and replaced_by on a stay", () => {
  const schema = loadSchema("moves");
  const doc = readMoves();
  entryOf(doc, "shva.clean-up-mac").split_parts = structuredClone(entryOf(doc, "shva.draw-system-diagram").split_parts);
  assert.ok(validate(schema, doc).some((error) => error.includes("split_parts")));
  const other = readMoves();
  entryOf(other, "shva.help").replaced_by = { plugin: "shva", name: "meditate", why: "planted fault" };
  assert.ok(validate(schema, other).some((error) => error.includes("replaced_by")));
});

test("the schema's sentence shape refuses two sentences", () => {
  const schema = loadSchema("moves");
  const doc = readMoves();
  entryOf(doc, "shva.help").not_for = "For help with Super-outer, ask it. This lists shva's skills only.";
  assert.ok(validate(schema, doc).length > 0);
});
