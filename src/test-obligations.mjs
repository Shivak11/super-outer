/**
 * The approach stage's test obligations (plan §6):
 *
 *   differential  an overhaul, migration, rewrite, port or upgrade (asked for
 *                 in words, or seen as a major version in the change) is
 *                 checked old against new, with the old system as the oracle
 *   property      a promise that must hold for every input ("every role
 *                 outside the list is refused", "a double tap acts once")
 *                 gets a test that generates inputs
 *   boundary      the tests that state the product's promises from outside
 *                 are listed on the main branch, read from there, and never
 *                 edited by the builder
 *
 *   super-outer approach check [dir] (--request <text> | --request-file <file> | --stdin) [--base <ref>]
 *
 * The boundary list lives in `.engineering/super-outer/boundary-tests.json`
 * on main:
 *
 *   { "schema": "super-outer/boundary-tests@1",
 *     "tests": [{ "path": "tests/refunds.test.mjs", "promise": "a refund never exceeds the charge" }] }
 *
 * A boundary test this branch edits or removes trips the `boundary-tests`
 * gate, which starts in observe mode (src/gates.mjs).
 */

import fs from "node:fs";
import path from "node:path";

import { matchesAny } from "../harness-kit/lib/util.mjs";
import { applyGate, defaultGit, mainRef, readFromRef } from "./gates.mjs";
import { detectMajorBump } from "./major-version.mjs";

const tryGit = (git, root, args) => {
  try { return git(root, args); } catch { return null; }
};

export const BOUNDARY_FILE = ".engineering/super-outer/boundary-tests.json";
export const BOUNDARY_SCHEMA = "super-outer/boundary-tests@1";

/** The request split into clauses a promise could sit in. */
const clauses = (text) => String(text ?? "")
  .split(/(?<=[.!?;])\s+|\n+/)
  .map((clause) => clause.replace(/\s+/g, " ").trim())
  .filter((clause) => clause.length >= 6);

// The request's words are read clause by clause. Word lists miss phrasings,
// so a clause that only hints at an obligation is listed for the agent to
// judge, and the record never says a confident "none".

// A version a framework or runtime might reach: "19", "3.12", "v4". A port
// number, a size or a count is not one.
const VERSION = String.raw`v?\d{1,3}(?:\.\d+){0,2}(?![\d.]|\s*(?:px|pt|em|rem|%|kb|mb|gb|ms|s|secs?|seconds?|minutes?|hours?|days?|items?|rows?|users?|people|students?|times|per)\b)`;
// "the port", "a port", "server port": a port number, not porting code.
const PORT_NOUN = /\b(?:the|a|an|this|that|its|our|your|which|what|default|server|http|https|tcp|udp|serial|usb|debug|dev|local)\s+$/i;

// Work that replaces or moves something that already behaves a certain way.
const REPLACING = [
  /\b(?:overhaul(?:ed|ing|s)?|re-?platform(?:ed|ing)?|re-?architect(?:ed|ing|ure)?)\b/i,
  /\bmigrat(?:e|es|ed|ing|ion|ions)\b/i,
  /\bre-?writ(?:e|es|ing|ten)\b/i,
  /\bport(?:ed|ing)?\s+(?:\w+\s+){0,4}(?:to|onto|over\s+to)\s+(?!v?\d|:)/i,
  /\b(?:refactor(?:ed|ing)?|restructur(?:e|ed|ing))\b[^.!?]*\b(?:same|without\s+changing|no\s+change|unchanged|keep(?:ing)?\s+(?:the\s+)?behaviou?r)\b/i,
  /\bnew\s+major\s+version\b|\bmajor\s+(?:version\s+)?(?:upgrade|bump)\b|\bv\d+\s*(?:→|->|to)\s*v?\d+\b/i,
  /\bre-?build(?:s|ing|t)?\b/i,
  /\bre-?design(?:s|ed|ing)?\b/i,
  /\bre-?implement(?:s|ed|ing|ation)?\b/i,
  /\b(?:revamp(?:s|ed|ing)?|moderni[sz](?:e|es|ed|ing)|remak(?:e|es|ing)|remade|redo(?:es|ing)?|redone)\b/i,
  /\bswap(?:s|ped|ping)?\s+(?:out\s+)?(?:\S+\s+){1,4}(?:for|with)\b/i,
  /\breplac(?:e|es|ed|ing)\s+(?:\S+\s+){1,4}(?:with|by)\b/i,
  new RegExp(String.raw`\b(?:updat|upgrad|bump|mov|go|jump)\w*\s+(?:\S+\s+){0,4}from\s+${VERSION}\s+to\s+${VERSION}`, "i"),
];
// These count only when the clause names a piece of technology or a version:
// "upgrade React to 19" is an upgrade, "let people upgrade their plan" is not.
const REPLACING_TECH = [
  /\bupgrad(?:e|es|ed|ing)\b/i,
  /\bbump(?:s|ed|ing)?\b/i,
  new RegExp(String.raw`\bupdat(?:e|es|ed|ing)\s+(?:\S+\s+){0,4}to\s+(?:the\s+)?(?:${VERSION}|latest|newest|next)`, "i"),
  /\b(?:switch|move|moving|switching|moved|switched)\s+(?:\w+\s+){0,4}from\s+\S+(?:\s+\S+){0,3}\s+to\b/i,
  /\b(?:switch|move|moving|switching|moved|switched|migrat\w*)\s+(?:\S+\s+){0,4}(?:to|onto|over\s+to)\b/i,
  /\bconvert(?:s|ed|ing)?\s+(?:\S+\s+){0,4}(?:to|into)\b/i,
];
const TECH_WORDS = "library|libraries|framework|database|db|backend|back-end|server|api|sdk|engine|parser|tokeni[sz]er|compiler|stack|platform|provider|storage|hosting|runtime|orm|bundler|package|packages|dependency|dependencies|version|node|deno|bun|python|java|kotlin|swift|swiftui|uikit|objective-c|typescript|javascript|rust|golang|ruby|php|elixir|scala|dart|c\\+\\+|c#|\\.net|dotnet|postgres(?:ql)?|mysql|mariadb|sqlite|mongo(?:db)?|redis|dynamodb|firestore|firebase|supabase|prisma|drizzle|sequelize|typeorm|mongoose|graphql|grpc|react(?:\\s+native)?|vue|angular|svelte(?:kit)?|next(?:\\.?js)?|nuxt|remix|astro|gatsby|expo|flutter|django|flask|fastapi|rails|laravel|spring|express|fastify|nest(?:js)?|webpack|vite|esbuild|jest|vitest|playwright|cypress|gradle|xcode|ios|android|tailwind|bootstrap|redux|zustand|mobx|jquery|moment|date-fns|dayjs|lodash|axios|fetch|stripe|razorpay|paypal|twilio|vonage|sendgrid|auth0|clerk|okta|sentry|posthog|aws|gcp|azure|vercel|netlify|cloudflare|heroku|docker|kubernetes|k8s|terraform|celery|sidekiq|kafka|rabbitmq|sqs|electron|tauri|capacitor|ionic|unity|godot";
const TECH = new RegExp(String.raw`\b(?:${TECH_WORDS})\b|\bv?\d+(?:\.\d+)+\b|\bto\s+${VERSION}|\b(?:in|to|into)\s+Go\b`, "i");
// A clause about words alone is a writing job, and one about looks alone is a
// visual job, not a behaviour change.
const WORDS_ONLY = /\b(?:copy|text|wording|words|message|headline|heading|sentence|paragraph|description|title|label|caption|tagline|blurb|post|essay|article|email|letter|bio|readme|docs?|documentation)\b/i;
const LOOKS_ONLY = /\b(?:logo|logos|icons?|favicon|colou?rs?|fonts?|typography|palette|illustrations?|banner|hero\s+image|images?|photos?|pictures?|avatars?|slides?|deck|brochure|flyer|poster|thumbnails?)\b/i;
const NEGATED = /\b(?:no|not|never|without|don't|dont|do\s+not)\s+(?:\w+\s+){0,2}$/i;
// Rebuilding an index or a cache is upkeep, not a replacement.
const ROUTINE_REBUILD = /\bre-?build\w*\s+(?:\w+\s+){0,2}(?:index(?:es)?|cache|caches|images?|containers?|thumbnails?|sitemap)\b/i;
// "users can migrate their data", "let people upgrade their plan": a feature
// for people to use, not a change to how the product is built.
const PERSON = String.raw`(?:users?|people|customers?|students?|teachers?|members?|admins?|staff|someone|anyone|everyone|they|them|clients?|visitors?|owners?|parents?)`;
const FEATURE_SUBJECT = new RegExp(String.raw`\b${PERSON}\s+(?:can|could|may|will|should|must|to)\s+(?:(?:be\s+able|now|also)\s+(?:to\s+)?)?$|\b(?:let|lets|letting|allow|allows|allowing|enable|enables)\s+${PERSON}\s+(?:to\s+)?$`, "i");

// Rules, instructions and deciders: rewriting or reshaping one changes what it
// decides, so the old decisions on recorded cases are the oracle.
const RULE_TEXT = /\b(?:rules?|checklists?|instructions?|prompts?|system\s+prompt|polic(?:y|ies)|guardrails?|skills?|playbooks?|runbooks?|allow-?lists?|deny-?lists?|block-?lists?|validation|regex(?:es)?)\b/i;
const SHRINK = /\b(?:shorten\w*|condens\w*|compress\w*|trim\w*|tighten\w*|simplif\w*|cut(?:s|ting)?|slim\w*|consolidat\w*|merg\w*|collaps\w*|summari[sz]\w*|re-?word\w*|re-?phras\w*|de-?dup\w*|rewrit\w*)\b/i;
const NOT_RULES = /\b(?:readme|documentation|tutorial|blog|newsletter|changelog|release\s+notes)\b/i;
const DECIDER = /\b(?:hooks?|router|classifiers?|guards?|allow-?lists?|deny-?lists?|block-?lists?|safety\s+(?:checks?|stops?|rules?|filters?|net)|(?:secret|credential|content|spam|safety|profanity)\s+filters?|matchers?|permission\s+checks?)\b|\b(?:re-?)?rout(?:e|es|ed|ing)\s+(?:every|all|each|any|more|other|these|those|non-\w+|\w+\s+(?:prompts?|requests?|messages?|commands?|calls?|events?|traffic|text|input))\b/i;
const CODE_HOOK = /\b(?:react|custom|state|effect|use[A-Za-z]+|git|pre-?commit|post-?commit)\s+hooks?\b|\bhooks?\s+(?:for|to)\s+(?:fetch|load|get|read|state)\b/i;
const DECIDER_STAKES = /\b(?:every|all|each|any|safety|secret|credential|permission|block\w*|stop\w*|refus\w*|allow\w*|deny|denied|destructive|dangerous|critical|prompts?|commands?)\b/i;

/** Words in the request that ask to replace or move existing behaviour. */
export function replacingWords(text) {
  const found = [];
  for (const clause of clauses(text)) {
    const tech = TECH.test(clause);
    if ((WORDS_ONLY.test(clause) || LOOKS_ONLY.test(clause)) && !tech) continue;
    for (const pattern of [...REPLACING, ...(tech ? REPLACING_TECH : [])]) {
      const match = clause.match(pattern);
      if (!match) continue;
      const before = clause.slice(0, match.index);
      if (NEGATED.test(before) || FEATURE_SUBJECT.test(before)) continue;
      if (/^port/i.test(match[0]) && PORT_NOUN.test(before)) continue;
      if (/^re-?build/i.test(match[0]) && ROUTINE_REBUILD.test(clause)) continue;
      found.push(match[0].trim());
    }
  }
  return [...new Set(found.map((word) => word.toLowerCase()))];
}

/** Clauses that rewrite rules or change a decider (a hook, router, filter or guard). */
export function decisionChanges(text) {
  const found = [];
  for (const clause of clauses(text)) {
    const shrink = clause.match(SHRINK);
    if (shrink && RULE_TEXT.test(clause) && !NOT_RULES.test(clause) && !NEGATED.test(clause.slice(0, shrink.index))) {
      found.push({ clause, because: "it rewrites rules or instructions that already decide behaviour" });
    } else if (DECIDER.test(clause) && !CODE_HOOK.test(clause) && DECIDER_STAKES.test(clause)) {
      found.push({ clause, because: "it changes what a hook, router, filter or guard decides" });
    }
  }
  return found;
}

// A promise that must hold however the inputs vary.
const UNIVERSAL = /\b(?:every|each|any|all|always|never|whatever|regardless|no\s+matter|none\s+of|no\s+one|nobody|nothing)\b/i;
const DOMAIN = /\b(?:input|inputs|role|roles|user|users|account|accounts|item|items|queue|queued|request|requests|split|splits|time\s*zones?|timezone|amount|amounts|currency|price|cap|caps|limit|limits|retry|retries|tap|taps|click|clicks|file|files|record|records|message|messages|order|orders|value|values|payment|payments|refund|refunds|permission|permissions|tenant|tenants|entry|entries|row|rows|date|dates|combination|size|sizes|data|people|person|customers?|students?|staff|members?|teams?)\b/i;
const PROMISE_VERB = /\b(?:must|can|cannot|can't|never|always|only|at\s+(?:most|least)|holds?|stays?|remains?|exceeds?|sees?|refus\w*|allow\w*|deni\w*|deny|block\w*|reject\w*|accept\w*|keeps?|kept|loses?|lost|retr(?:y|ies|ied)|retriable|delet\w*|survives?|loads?|matches|equals?|adds?\s+up)\b/i;
const ROUND_TRIP = /\bround[- ]?trips?\b|\bsav(?:e|ed|ing)\s+(?:and|then)\s+(?:re)?load|\bexport(?:ed)?\s+(?:and|then)\s+import|\bimport(?:ed)?\s+(?:and|then)\s+export|\bparse[sd]?\b[^.]*\bprint|\bsame\s+result\b/i;

// Who may see or change what.
const ROLE = /\b(?:admins?|administrators?|staff|teachers?|tutors?|students?|pupils?|parents?|owners?|authors?|managers?|members?|guests?|viewers?|editors?|tenants?|roles?|users?|customers?|clients?|employees?|moderators?|reviewers?|instructors?|coaches?|candidates?|recruiters?|volunteers?|donors?|patients?|doctors?|nurses?|reception|anyone|everyone|nobody|no\s+one|people|teams?)\b/i;
const ACCESS_VERB = /\b(?:see|sees|seen|view|views|viewed|read|reads|open|opens|access|accesses|accessed|edit|edits|edited|change|changes|delete|deletes|deleted|remove|removes|download|downloads|export|exports|approve|approves|invite|invites|manage|manages|share|shares|visible|accessible|hid(?:e|es|den|ing))\b/i;
const RESTRICT = /\bonly\b|\bown\b|\b(?:cannot|can't|can\s+not|may\s+not|must\s+not|mustn't|should\s+not|shouldn't|never|no\s+longer)\b|\bnot\s+(?:be\s+)?(?:able|allowed|permitted)\s+to\b|\bno\s+one\b|\bnobody\b|\bexcept\b|\bsomeone\s+else'?s\b|\bother\s+(?:people|users|students|teachers|tenants|accounts|teams|classes|groups)\b|\bhid(?:e|es|den|ing)\b[^.]*\bfrom\b|\brestrict\w*\b|\bpermissions?\b|\brole-?based\b/i;
const MODAL = /\b(?:can|cannot|can't|could|may|might|must|mustn't|should|shouldn't|will|is|are|be|hide|hides)\b/i;
// Money, limits and caps per period.
const LIMIT = /\b(?:limit|limits|limited|cap|caps|capped|quota|quotas|allowance|rate[- ]limit\w*|throttl\w*|maximum|minimum)\b|\b(?:at\s+most|at\s+least|up\s+to|no\s+more\s+than|more\s+than|fewer\s+than|less\s+than)\s+\d|\b(?:allow|allows|allowed|gets?|includes?)\s+\d+\b|\b\d+\s+(?!(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\b)(?:\w+\s+){0,3}(?:a|an|per|each|every)\s+(?:day|week|month|year|hour|minute|session|user|student|member|account|seat|team|plan)\b/i;
const LAYOUT = /\b(?:width|height|padding|margin|font|colou?r|columns?|px|rem|em|lines\s+of\s+text|line\s+height)\b/i;
const MONEY = /\b(?:prices?|pricing|charge[sd]?|refunds?|discounts?|coupons?|credits?|balance|invoices?|payments?|payouts?|fees?|tax|taxes|vat|gst|subtotal|totals?|rounding|currenc(?:y|ies)|wallet|billing|subscriptions?)\b/i;
const MONEY_RULE = /\b(?:never|must|always|equal\w*|exceed\w*|adds?\s+up|round\w*|appl(?:y|ies|ied)|deduct\w*|split\w*|prorat\w*|percent|%)\b/i;
// Queues, outboxes, retries and sending later.
const QUEUE = /\b(?:queues?|queued|queueing|queuing|outbox(?:es)?|retry|retries|retried|retrying|retriable|retryable|re-?send\w*|backoff|back-off|dead[- ]letter|background\s+(?:jobs?|tasks?|workers?|sync)|offline\s+(?:mode|queue|sync|first|edits?|changes?)|try\s+again\s+later|when\s+(?:back\s+)?online)\b|\b(?:send|post|sync|upload|push|deliver)\w*\s+(?:\w+\s+){0,3}later\b|\b(?:send|sent|post|sync|replay|process|deliver|appl(?:y|ied|ies)|run|ran|upload|push)\w*\b[^.]*\bin\s+(?:the\s+)?(?:same\s+|right\s+|correct\s+|original\s+)?order\b/i;
// Import and export, backup and restore, parse and print.
const IMPORT_EXPORT = /\b(?:import\w*|export\w*|backups?|back\s+up|restor\w*|serialis\w*|serializ\w*|deserialis\w*|deserializ\w*|encod\w*|decod\w*)\b/i;
const DATA_NOUN = /\b(?:data|records?|rows?|csv|json|xml|yaml|xlsx|excel|spreadsheets?|files?|backups?|contacts?|notes?|sessions?|students?|users?|accounts?|lists?|calendars?|ics|events?|entries|messages?|tags?|settings|preferences|progress|history|grades?|gradebook|marks?|scores?|transactions?|orders?|invoices?|bookings?)\b/i;
// The same action twice.
const REPEAT = /\b(?:twice|two\s+times|more\s+than\s+once|again\s+and\s+again|re-?submit\w*|idempoten\w*|exactly\s+once|never\s+twice|double[- ]?(?:tap|taps|tapped|click|clicks|clicked|submit\w*|charg\w*|send\w*|book\w*|post\w*|pay\w*)|(?:acts?|charges?|runs?|sends?|happens?)\s+(?:only\s+)?once|duplicate\s+(?:\w+\s+)?(?:charges?|payments?|orders?|entries|records?|emails?|messages?|notifications?|bookings?|submissions?|rows?|sessions?|requests?|events?|notes?|uploads?)|de-?dup\w*)\b/i;
// The shape of stored data.
const STORE_NOUN = /\b(?:schemas?|migrations?|columns?|tables?|database|db|data\s+(?:model|shape|format)|records?|document\s+shape|models?|entit(?:y|ies)|stored|saved|persisted|local\s*storage|async\s*storage|indexeddb|sqlite|firestore|collections?|save\s+files?|file\s+format)\b/i;
const SHAPE_CHANGE = /\b(?:add\w*|remov\w*|renam\w*|chang\w*|split\w*|merg\w*|drop\w*|new|restructur\w*|reshap\w*|nest\w*|flatten\w*|retyp\w*|convert\w*)\b[^.]*\b(?:fields?|columns?|propert(?:y|ies)|keys?|attributes?|shape|format|types?|schemas?)\b|\b(?:fields?|columns?|propert(?:y|ies)|attributes?)\b[^.]*\b(?:add\w*|remov\w*|renam\w*|chang\w*|split\w*|drop\w*)\b|\bmake\s+\w+\s+(?:required|optional)\b/i;
// An action on stored items.
const ITEM_ACTION = /\b(?:add\w*|new)\s+(?:an?\s+)?["'“‘]?(?:delete|remove|archive|undo|retry|cancel|restore|unsend|discard|clear)\b|\b(?:can|could|may|let\s+\w+|lets\s+\w+|allow\s+\w+\s+to|able\s+to)\s+(?:\w+\s+)?(?:delete|remove|archive|undo|retry|cancel|restore|unsend|discard)\b|\b(?:delete|remove|archive|retry|cancel|discard)\s+(?:button|action|option|menu|swipe)\b/i;
const ITEM_NOUN = /\b(?:notes?|items?|entries|records?|files?|uploads?|messages?|posts?|comments?|tasks?|orders?|bookings?|sessions?|recordings?|drafts?|photos?|documents?|cards?|accounts?|subscriptions?|jobs?|invites?|tags?|lists?|events?|interviews?|recipes?|lessons?|projects?)\b/i;
// A new way in for input.
// A file name such as plugin.json is not a new input format.
const INPUT_FORMAT = /(?<!\.)\b(?:json|yaml|yml|toml|csv|tsv|xml|stdin|standard\s+input|query\s+strings?|form\s+data|webhooks?|payloads?|(?:command[- ]line|cli)\s+(?:arguments?|flags?|options?)|aliases|deep\s+links?|url\s+parameters?)\b/i;
const INPUT_VERB = /\b(?:accept\w*|tak(?:e|es|ing)|read(?:s|ing)?|pars\w*|call\w*|receiv\w*|ingest\w*|load\w*|upload\w*|import\w*|pastes?|pasted|pip(?:e|es|ed|ing)|submit\w*|handl\w*|support\w*)\b/i;

const PROPERTY_CATEGORIES = [
  { category: "access", because: "it decides who may see or change something, which must hold for every role and every record", test: (c) => ACCESS_VERB.test(c) && RESTRICT.test(c) && ROLE.test(c) && MODAL.test(c) },
  { category: "queue", because: "it queues, retries or sends later: every item must be retriable and deletable on its own, none may block another, and the order must hold", test: (c) => QUEUE.test(c) },
  { category: "repeat", because: "a repeated action must act once, however it is repeated", test: (c) => REPEAT.test(c) },
  { category: "stored-shape", because: "it changes the shape of stored data: every record saved before the change must still load", test: (c) => STORE_NOUN.test(c) && SHAPE_CHANGE.test(c) },
  { category: "item-action", because: "an action on stored items must work for every item in every state (new, pending, failed, synced) and leave none stuck", test: (c) => ITEM_ACTION.test(c) && ITEM_NOUN.test(c) },
  { category: "round-trip", because: "a round trip must give back what went in, for any input", test: (c) => ROUND_TRIP.test(c) || (IMPORT_EXPORT.test(c) && DATA_NOUN.test(c)) },
  { category: "limits", because: "it sets a limit, cap or money rule, which must hold for any amount, split of the period and time zone", test: (c) => (LIMIT.test(c) && !LAYOUT.test(c)) || (MONEY.test(c) && MONEY_RULE.test(c)) },
  { category: "input", because: "it opens a new way in for input: every valid form must be read the same way, and every malformed one refused", test: (c) => INPUT_FORMAT.test(c) && INPUT_VERB.test(c) },
  { category: "every-input", because: "it promises something for every input, which examples cannot prove", test: (c) => UNIVERSAL.test(c) && DOMAIN.test(c) && PROMISE_VERB.test(c) },
];

/** Each clause of the request that promises something for every input, with the kind of promise. */
export function propertyPromises(text) {
  const found = [];
  for (const clause of clauses(text)) {
    const kind = PROPERTY_CATEGORIES.find((item) => item.test(clause));
    if (kind) found.push({ promise: clause, category: kind.category, because: kind.because });
  }
  return found;
}

// Words that hint at an obligation the lists above did not confirm.
const PROPERTY_HINT = /\b(?:roles?|permissions?|access|admins?|private|visible|visibility|prices?|pricing|payments?|refunds?|discounts?|credits?|billing|subscriptions?|plans?|fields?|import\w*|export\w*|sync\w*|offline|cache\w*|notifications?|reminders?|schedul\w*|time\s*zones?|timezone|deadlines?|expir\w*|every|each|all|any|always|never)\b/i;
const DIFFERENTIAL_HINT = /\b(?:replac\w*|switch\w*|swap\w*|mov(?:e|es|ed|ing)\s+(?:\w+\s+){0,3}(?:to|onto)|updat\w*|upgrad\w*|new\s+version|v\d+|version\s+\d+|refactor\w*|rework\w*|clean\s*up|simplif\w*|consolidat\w*|merg\w*|split\w*|reorgani[sz]\w*|deprecat\w*|retir\w*|sunset\w*|rewir\w*|rout(?:e|es|ed|ing|er)|hooks?|filters?|rules?|checklists?)\b/i;

/**
 * Clauses the word lists could not settle: they name something that often
 * carries an obligation (a role, a price, a field, a switch, a rule) without
 * the words that confirm it. The agent judges each one and records why.
 */
export function obligationsToJudge(text) {
  const property = [];
  const differential = [];
  const promised = new Set(propertyPromises(text).map((item) => item.promise));
  const replacing = (clause) => replacingWords(clause).length > 0 || decisionChanges(clause).length > 0;
  for (const clause of clauses(text)) {
    const propertyHint = clause.match(PROPERTY_HINT);
    if (propertyHint && !promised.has(clause)) property.push({ clause, hint: propertyHint[0].toLowerCase() });
    const differentialHint = clause.match(DIFFERENTIAL_HINT);
    if (differentialHint && !replacing(clause) && !NEGATED.test(clause.slice(0, differentialHint.index))) differential.push({ clause, hint: differentialHint[0].toLowerCase() });
  }
  return { property: property.slice(0, 5), differential: differential.slice(0, 5) };
}

/** The differential obligation from the request's words and from a major version in the change. */
export function differentialObligation({ request = "", bump = null } = {}) {
  const words = replacingWords(request);
  const decisions = decisionChanges(request);
  const because = [];
  if (words.length) because.push(`the request replaces or moves something that already works (${words.slice(0, 3).map((word) => `"${word}"`).join(", ")})`);
  for (const item of decisions.slice(0, 2)) because.push(`${item.because} ("${item.clause}")`);
  for (const item of bump?.project ?? []) because.push(`the project moves to a new major version (${item.from} → ${item.to})`);
  for (const item of bump?.dependencies ?? []) because.push(`${item.name} moves to a new major version (${item.from} → ${item.to})`);
  return {
    required: because.length > 0,
    because,
    ...(because.length ? { oracle: "the old system: the main branch, or the release before the change", compare: "data, permissions and results across every route, command or input the change touches, with a list of approved differences; layout is ignored" } : {}),
  };
}

/**
 * The files a boundary-list entry covers on `ref`: the file itself, every file
 * under a folder, or every file a pattern (`*`, `**`, `?`, `{a,b}`) matches.
 * An entry that covers nothing on `ref` comes back with the reason.
 */
function boundaryFiles(root, ref, entry, { git }) {
  const posix = entry.split(path.sep).join("/").replace(/\/+$/, "");
  if (/[*?{[]/.test(posix)) {
    const all = tryGit(git, root, ["ls-tree", "-r", "--name-only", "-z", ref]);
    const files = (all ?? "").split("\0").filter((file) => file && matchesAny(file, [posix]));
    return files.length ? { files } : { why: `matches no file on ${ref}` };
  }
  const kind = (tryGit(git, root, ["cat-file", "-t", `${ref}:${posix}`]) ?? "").trim();
  if (kind === "blob") return { files: [posix] };
  if (kind === "tree") {
    const under = tryGit(git, root, ["ls-tree", "-r", "--name-only", "-z", ref, "--", `${posix}/`]);
    const files = (under ?? "").split("\0").filter(Boolean);
    return files.length ? { files } : { why: `is an empty folder on ${ref}` };
  }
  return { why: `is not on ${ref}` };
}

/** The working tree's text of a file, null when it is gone, and false when something else (a folder) stands there. */
const workingText = (root, file) => {
  const full = path.join(root, file);
  let stat;
  try { stat = fs.statSync(full); } catch { return null; }
  if (!stat.isFile()) return false;
  try { return fs.readFileSync(full, "utf8"); } catch { return false; }
};

/**
 * The boundary tests listed on main, and any this branch has edited or
 * removed. The list and the tests' text both come from main, so a branch can
 * neither drop a test from the list nor change one to make it pass. An entry
 * may name a file, a folder or a pattern; one that covers no file on main is
 * reported in `problem` and protects nothing.
 */
export function boundaryState(root, { base, ref: givenRef, git = defaultGit } = {}) {
  const ref = givenRef !== undefined ? givenRef : mainRef(root, { base, git });
  const text = readFromRef(root, ref, BOUNDARY_FILE, { git });
  if (!text) {
    return { main: ref, list: null, tests: [], edited: [], says: ref ? `${ref} lists no boundary tests yet (${BOUNDARY_FILE}).` : "This repository has no main branch yet, so no boundary tests can be read from it." };
  }
  let doc;
  try { doc = JSON.parse(text); } catch { doc = null; }
  if (!doc || doc.schema !== BOUNDARY_SCHEMA || !Array.isArray(doc.tests)) {
    return { main: ref, list: `${ref}:${BOUNDARY_FILE}`, tests: [], edited: [], problem: `${ref}:${BOUNDARY_FILE} is not a boundary-test list (${BOUNDARY_SCHEMA} with a tests list).`, says: "The boundary-test list on main cannot be read." };
  }
  const usable = (item) => item && typeof item.path === "string" && item.path && !path.isAbsolute(item.path) && !item.path.split(/[\\/]/).includes("..");
  const tests = doc.tests.filter(usable);
  const unusable = [];
  if (tests.length < doc.tests.length) unusable.push(`${doc.tests.length - tests.length} entr${doc.tests.length - tests.length === 1 ? "y has" : "ies have"} no usable path`);
  const edited = [];
  const seen = new Set();
  for (const item of tests) {
    const covered = boundaryFiles(root, ref, item.path, { git });
    if (!covered.files) { unusable.push(`${item.path} ${covered.why}`); continue; }
    for (const file of covered.files) {
      if (seen.has(file)) continue;
      seen.add(file);
      const onMain = readFromRef(root, ref, file, { git });
      if (onMain === null) continue;
      const here = workingText(root, file);
      if (here === null) edited.push({ path: file, change: "removed" });
      else if (here === false) edited.push({ path: file, change: "replaced by a folder" });
      else if (here !== onMain) edited.push({ path: file, change: "edited" });
    }
  }
  edited.sort((a, b) => a.path.localeCompare(b.path));
  return {
    main: ref,
    list: `${ref}:${BOUNDARY_FILE}`,
    tests: tests.map((item) => ({ path: item.path, ...(typeof item.promise === "string" ? { promise: item.promise } : {}) })),
    edited,
    ...(unusable.length ? { problem: `Some boundary entries on ${ref} protect nothing: ${unusable.join("; ")}.` } : {}),
    says: edited.length
      ? `This branch changes ${edited.length} boundary test${edited.length === 1 ? "" : "s"} listed on ${ref} (${edited.map((item) => `${item.path} ${item.change}`).join(", ")}). A builder never edits one to make it pass: restore it with \`git checkout ${ref} -- <path>\`, or change it on main first with the owner's agreement.`
      : `${tests.length} boundary test${tests.length === 1 ? "" : "s"} listed on ${ref}; none changed on this branch.`,
  };
}

/**
 * The `boundary-tests` gate on the work as it is now. Run by the approach
 * check, the stamp and the trigger match, so an edit made after the approach
 * stage is still caught when the work is called done.
 */
export function boundaryGate(root, { base, ref, git = defaultGit, env = process.env, now } = {}) {
  const boundary = boundaryState(root, { base, ref, git });
  const reasons = boundary.edited.map((item) => `${item.path} ${item.change}`);
  const gate = applyGate({
    root, gate: "boundary-tests", wouldBlock: boundary.edited.length > 0, reasons,
    subject: reasons.join("\n"), ref: boundary.main, git, env, ...(now ? { now } : {}),
  });
  return { boundary, gate };
}

/**
 * The lines for the approach record. Word lists miss phrasings, so a line
 * never says a bare "none": it names the clauses to judge, or the kinds of
 * change to check for before recording none.
 */
export function recordLines({ differential, property, boundary, judge = { property: [], differential: [] }, bump = null }) {
  const quote = (items) => items.map((item) => `"${item.clause}"`).join("; ");
  const unread = [...(bump?.not_read ?? []), ...(bump?.unparsed ?? [])];
  const unreadNote = unread.length ? ` Could not read ${unread.join(", ")} for a version change: check ${unread.length === 1 ? "it" : "them"} for a major upgrade by hand.` : "";
  const differentialLine = differential.required
    ? `required, because ${differential.because.join("; ")}. Oracle: ${differential.oracle}.`
    : judge.differential.length
      ? `not required by the words or a version change, but judge whether this replaces something that already works: ${quote(judge.differential)}. If it does, it is required.${unreadNote}`
      : `not required by the words or a version change; it is still required if the work replaces something that already works.${unreadNote}`;
  const propertyLine = property.length
    ? `${property.map((item) => `"${item.promise}" (${item.category})`).join("; ")}${judge.property.length ? `; also judge ${quote(judge.property)}` : ""}.`
    : judge.property.length
      ? `none certain from the words; judge whether these must hold for every input: ${quote(judge.property)}.`
      : "none seen in the request's words; check the change itself for permissions, money and limits, queues, round trips, repeated actions and stored-record changes before recording none.";
  return [
    `Differential test: ${differentialLine}`,
    `Property tests: ${propertyLine}`,
    `Boundary tests: ${boundary.tests.length ? boundary.tests.map((item) => item.path).join(", ") : "none yet"} (read from ${boundary.main ?? "main"}; the builder never edits them).${boundary.problem ? ` ${boundary.problem}` : ""}`,
  ];
}

/** The approach check: the three obligations, the clauses to judge, and the boundary gate. */
export function approachCheck(dir, { request = "", base, git = defaultGit, env = process.env, now } = {}) {
  const top = tryGit(git, path.resolve(dir), ["rev-parse", "--show-toplevel"]);
  const root = top ? top.trim() : path.resolve(dir);
  const bump = detectMajorBump(root, { base, git });
  const differential = differentialObligation({ request, bump });
  const property = propertyPromises(request);
  const judge = obligationsToJudge(request);
  const { boundary, gate } = boundaryGate(root, { base, git, env, now });
  return {
    root,
    differential,
    property,
    judge,
    boundary,
    major_version: bump,
    gates: [gate],
    record_lines: recordLines({ differential, property, boundary, judge, bump }),
  };
}
