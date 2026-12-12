/**
 * Who a request belongs to (7.0, plan §1). Super-outer owns building, testing
 * or running software; super-design what people look at, super-writer prose
 * for readers, and shva thinking, teaching and learning. The test question is
 * "Is the thing being made or checked software?"
 *
 * Until 7.0 the prompt hook routed every request that was not a trivial edit
 * as engineering work: an essay, a LinkedIn post, a job decision, a session
 * deck and a course each got a depth, a review tier and "ask which app
 * first", and the plugin that owns the request was crowded out (trigger test
 * C1, cross-plugin test C2). Two readings fix that, both from the words alone:
 *
 * - readsAsNotSoftware: the request's object is prose, a visual that is not a
 *   product screen, teaching, a decision or Mac housekeeping, and nothing
 *   names a repository, code, a deploy, an API, a database or a product
 *   screen to build. The router then gives no route, and the hook says
 *   one line naming the plugin that owns the request. The protected floor is
 *   read first and always wins.
 * - readSpecialistSkill: the request is for one of the five skills that moved
 *   into Super-outer, so the route names that skill instead of the main one.
 *
 * A wrong "not software" costs more than a wrong route (Super-outer's own
 * procedure would not start, and the hook returns before Jev could catch it),
 * so the reading fails closed (review finding SO-R1):
 * - a topic ("about", "on", "why"...) ends where another verb starts after
 *   "and", "then", "but" or a comma, and what follows is read as a clause of
 *   its own; a word not on the verb list still starts one when an object
 *   follows it ("and frobnicate the widgets");
 * - a clause other than the making clause passes only when it is a known
 *   harmless follow-up about the writing ("make it shorter", "keep it under
 *   200 words", "send it to me") or plainly not an instruction ("and so on");
 * - automatic behaviour ("goes out every Monday", "updates after every quiz",
 *   "when a student finishes"), a live change ("go live", "roll it out",
 *   "in production") or a T2 reading outside the topic keeps the route;
 * - a release, an overhaul, a data migration or a major upgrade the review
 *   ladder reads anywhere in the request keeps the route.
 * Anything it does not recognise keeps the route.
 *
 * Node ESM, no dependencies.
 */

import { readRequest } from "./review-ladder.mjs";

const clean = (text) => String(text ?? "")
  .slice(0, 2000)
  .toLowerCase()
  .replace(/[’‘]/g, "'")
  .replace(/[“”]/g, '"')
  .replace(/[^\S\n]+/g, " ");

// ---------------------------------------------------------------------------
// Software words. One of these outside the topic of a piece of writing or
// teaching keeps the route.

const SOFTWARE_CUE = new RegExp(String.raw`\b(?:${[
  String.raw`repo(?:sitor(?:y|ies))?s?`, "codebase", "code", String.raw`source\s+(?:code|files?)`, "commits?", String.raw`branch(?:es)?`,
  String.raw`pull\s+requests?`, "prs?", "merge", String.raw`deploy\w*`, "staging", "production", "prod", "servers?", "backend",
  String.raw`front-?end`, "apis?", "endpoints?", "webhooks?", "databases?", "dbs?", "schemas?", "sql", String.raw`quer(?:y|ies)`,
  "migrations?", "migrate", "bugs?", String.raw`crash\w*`, "errors?", "exceptions?", String.raw`stack\s+traces?`, "tests?",
  "flaky", "ci", "pipelines?", "functions?", "components?", "hooks?", "plugins?", "skills?", "extensions?", "widgets?", "sdks?",
  String.raw`librar(?:y|ies)`, "packages?", "npm", String.raw`dependenc(?:y|ies)`, "workers?", "cron", "queues?", "integrations?",
  "integrate", "apps?", "application", String.raw`web\s*apps?`, "websites?", "sites?", "screens?", "pages?", "buttons?",
  "forms?", "fields?", "modals?", "ui", "ux", String.raw`sign[- ]?ups?`, String.raw`log[- ]?ins?`, String.raw`sign[- ]?ins?`,
  String.raw`auth\w*`, "github", "git", "vercel", "cloudflare", "supabase", "firebase", "aws", "docker", "kubernetes", "terminal",
  "cli", "localhost", "urls?", "python", "javascript", "typescript", String.raw`node(?:\.js)?`, "react", String.raw`next\.js`,
  "swift", "kotlin", "flutter", "expo", "android", "ios", "xcode", String.raw`postgres\w*`, "mysql", "sqlite", String.raw`mongo\w*`,
  "redis", "stripe", "razorpay", "llms?", "framework", "hosting", "features?", "bots?", "mcp", "dashboards?", "jira",
  "backlog", "tickets?", String.raw`user\s+stor(?:y|ies)`, "incidents?", "logs?", "architecture", "infrastructure",
  String.raw`data\s+flows?`, String.raw`(?:micro)?services?`, "scripts?", "generators?", "platform", "tools?", "systems?",
  "algorithms?", "models?", "agents?", "chatbot", "mvp", "prototype", "repository",
].join("|")})\b`);

// Word shapes that hold a software word but say nothing about software.
const HARMLESS = /\b(?:one|two|three|four|five|half|single|full|\d+)[- ]pages?\b|\b(?:short|long)[- ]form\b|\bwebsite\s+copy\b/g;
const cue = (text) => SOFTWARE_CUE.test(String(text).replace(HARMLESS, " "));

// ---------------------------------------------------------------------------
// The five skills that moved into Super-outer (plan §1).

// A named Even product counts only with work on it: "should I buy the G2?" is a
// decision, not a glasses app.
// The maker is also written "Even Reality's", and the owner's own glasses app
// is "Super Even" (SO-R2: such a request was sent to the Jira skill).
const GLASSES_NAMED =
  /\beven\s+(?:realities|realit(?:y|ies)(?:'s?)?|hub|g[12])(?![\w'])|\bg2\s+(?:glasses|lens(?:es)?|hud)\b|\bsuper\s+even\b(?!\s+(?:more|less|better|worse|than|split|spacing|columns?|rows?|margins?|padding|widths?|heights?|sizes?|numbers?|odds|chances)\b)/;
const GLASSES_WORK =
  /\b(?:apps?|plugins?|widgets?|hud|lens(?:es)?|layouts?|sdk|build\w*|fix\w*|screens?|display|helper|settings|features?|ship\w*|release\w*|simulator|install\w*|code|pages?|harness|assistant|cut\s+off)\b/;
const GLASSES_APP =
  /\b(?:smart\s+)?glasses\s+(?:apps?|plugins?|widgets?|helper|hud|display|lens(?:es)?)\b|\b(?:on|for|to|onto)\s+(?:the|my|our)\s+(?:even\s+)?glasses\b|\bthe\s+even\s+app\b|\beven\s+hub\s+(?:apps?|plugins?)\b/;
  /\beven\s+(?:realities|hub|g[12])\b|\bg2\s+(?:glasses|plugins?|apps?|lens(?:es)?|hud)\b|\b(?:smart\s+)?glasses\s+(?:apps?|plugins?|widgets?|helper|hud|display|lens(?:es)?)\b|\b(?:on|for|to|onto)\s+(?:the|my|our)\s+(?:even\s+)?glasses\b|\bthe\s+even\s+app\b/;
// Jira counts with Jira work beside it (SO-R2): a bare name in a list of the
// services a product connects to is not a request for Jira work.
const JIRA_WORK_WORDS = String.raw`(?:stor(?:y|ies)|epics?|tickets?|backlog|sprints?|issues?|sub-?tasks?|tasks?|projects?|boards?)`;
const JIRA_WORK = new RegExp(String.raw`\b${JIRA_WORK_WORDS}\b|\b(?:my|our|open|in|into|on|onto|from)\s+jira\b`);
const JIRA_SERVICE =
  /\b(?:connect\w*|integrat\w*|sync\w*|link\w*|hook\w*\s+up|plug\w*\s+into|talks?\s+to)\b[^.;!?\n]{0,60}?\bjira\b|\bjira\b[^.;!?\n]{0,60}?\b(?:connect\w*|integrat\w*|sync\w*|services?|connectors?)\b/;
const JIRA_ITSELF = new RegExp(String.raw`\bjira\s+${JIRA_WORK_WORDS}\b|\b${JIRA_WORK_WORDS}\s+(?:in|into|on|onto|to|from)\s+jira\b`);
const JIRA_NAMED = (text) => /\bjira\b/.test(text) && JIRA_WORK.test(text) && (!JIRA_SERVICE.test(text) || JIRA_ITSELF.test(text));
const JIRA =
  /\b(?:user|developer[- ]ready)\s+stor(?:y|ies)\b|\bepics\b|\b(?:an|the|this|that|one|new)\s+epic\s+(?:for|into|to|with|in|on|that)\b|\b(?:the|onboarding|this|that|\w+)\s+epic\s+into\b|\bbacklog\b(?!\s+(?:screens?|pages?|views?|tabs?|panels?|features?))/;
const JIRA_BUILD = /\b(?:apis?|webhooks?|integrat\w*|sdks?|endpoints?|connectors?|oauth|tokens?|sync(?:s|ing|ed)?\s+(?:with|to|from))\b/;
const MAC_NOUN =
  /\b(?:my|this|the|our)\s+(?:mac(?:book)?(?:\s+(?:mini|air|pro))?|mini|computer|laptop|machine|disk|hard\s+drive|ssd|startup\s+disk)\b|\bmac\s*(?:mini|book)\b|\bmacbook\b|\bdisk\s+space\b|\bfree\s+up\s+(?:some\s+)?(?:disk\s+)?space\b/;
const MAC_CLEANUP =
  /\bclean(?:[\s-]?(?:up|out))?\b|\bcleanup\b|\btidy\b|\bfree\s+up\b|\bdeclutter\b|\b(?:slow|sluggish|full)\b|\bout\s+of\s+(?:disk\s+)?(?:space|storage|memory|ram)\b|\brunning\s+out\b|\blow\s+on\s+(?:space|storage|memory|disk)\b|\bworktrees?\b|\bnode_modules\b|\bcaches?\b|\bleftover\b|\breclaim\b/;
const ARCHIVE_PROJECT = /\b(?:archive|bring\s+back|revive)\s+(?:an?\s+|the\s+|my\s+|this\s+)?(?:old\s+|idle\s+|archived\s+)+(?:[\w-]+\s+)?projects?\b|\b(?:daily|automatic|nightly)\s+(?:mac\s+)?clean[\s-]?ups?\b/;
const NOT_THIS_MAC = /\b(?:servers?|production|prod|staging|databases?|db|clusters?|instances?|containers?|docker|vms?|droplets?|apps?|users'?\s+(?:devices?|phones?))\b/;
const BREAKER =
  /\bbreak[- ]the[- ]service\b|\b(?:run|start|do|use|launch|kick\s+off|send|rerun|re-run)\s+(?:the\s+|a\s+)?breaker\b|\bbreaker\s+(?:run|pass|on|against|ledger|persona)\b|\bred[- ]?team(?:s|ing|ed)?\b|\bstress[- ]?test(?:s|ing|ed)?\b|\b(?:try(?:ing)?\s+to|tries\s+to|attempt\s+to)\s+break\s+(?:it|this|the|my|our)\b|\bwho\s+would\s+break\b|\bbreak\s+(?:it|this)\s+(?:on|with|in)\s+(?:codex|claude)\b/;
const BOTH_REVIEWS = /\bbreakers?\s*(?:,|\band\b|&|\+|\/)\s*(?:the\s+|a\s+)?(?:user\s+)?cabinets?\b|\bcabinets?\s*(?:,|\band\b|&|\+|\/)\s*(?:the\s+|a\s+)?breakers?\b/;
const CIRCUIT_BREAKER = /\bcircuit[- ]breakers?\b/;
const CABINET =
  /\btest-with-a-user-cabinet\b|\b(?:user|users'?|customer)\s+(?:cabinet|panel)\b|\b(?:run|start|use|launch|convene|do|call|assemble|rerun|re-run)\s+(?:the\s+|a\s+)?cabinet\b(?!\s+review)|\bcabinet\s+(?:run|test|on|against)\b|\bpersona\s+test(?:s|ing)?\b/;
// A cabinet named only as a way of thinking ("anticipate the journeys using a
// cabinet of users") counts after Jira work.
const CABINET_WEAK =
  /\bcabinet\s+of\s+users\b|\btest\s+(?:\w+\s+){0,4}?with\s+(?:a\s+few\s+|some\s+|several\s+|\w+\s+)?(?:real(?:istic)?\s+|simulated\s+|fake\s+)?users\b|\bhow\s+(?:real\s+)?(?:people|users)\s+would\s+use\b/;
// A cabinet or a red team for a document or a course is super-writer's or
// shva's (decision 14), unless software is named beside it ("the course app").
const SOFTWARE_TARGET =
  /\b(?:apps?|web\s*apps?|websites?|sites?|services?|apis?|endpoints?|staging|localhost|screens?|sign-?up|checkout|flows?|chat\s*agents?|chatbots?|bots?|front[- ]?end|backend|plugins?)\b/;
const NOT_SOFTWARE_TARGET =
  /\b(?:essays?|posts?|articles?|drafts?|chapters?|documents?|docs?|papers?|courses?|cases?|lessons?|sessions?|learners?|arguments?|thesis|pitch(?:es)?|proposals?|decks?|cabinet\s+review)\b/;

export const SPECIALIST_SKILLS = Object.freeze([
  "break-the-service",
  "test-with-a-user-cabinet",
  "manage-jira-work",
  "clean-up-mac",
  "build-even-glasses-app",
]);

/**
 * The moved-in skill a request is for, or null. A breaker or a cabinet run
 * names its skill even about a glasses app, and both together are a review
 * plan for the main procedure. A glasses app comes before Jira and clean-up
 * words, which a glasses build often mentions.
 */
export function readSpecialistSkill(description) {
  const text = clean(description);
  if (!text.trim()) return null;
  const softwareTarget = !NOT_SOFTWARE_TARGET.test(text) || SOFTWARE_TARGET.test(text);
  const breaker = BREAKER.test(text.replace(CIRCUIT_BREAKER, " ")) && softwareTarget;
  const cabinet = CABINET.test(text) && !/\bcabinet\s+review\b/.test(text) && softwareTarget;
  // Both at once is a review plan the main procedure runs.
  if ((breaker && cabinet) || BOTH_REVIEWS.test(text)) return null;
  if (breaker) return "break-the-service";
  if (cabinet) return "test-with-a-user-cabinet";
  if (GLASSES_APP.test(text) || (GLASSES_NAMED.test(text) && GLASSES_WORK.test(text))) return "build-even-glasses-app";
  if ((JIRA_NAMED(text) || JIRA.test(text)) && !JIRA_BUILD.test(text)) return "manage-jira-work";
  if (CABINET_WEAK.test(text) && softwareTarget) return "test-with-a-user-cabinet";
  if (((MAC_NOUN.test(text) && MAC_CLEANUP.test(text)) || ARCHIVE_PROJECT.test(text)) && !NOT_THIS_MAC.test(text)) return "clean-up-mac";
  return null;
}

// ---------------------------------------------------------------------------
// Not software.

const LEAD_IN = new RegExp(String.raw`^(?:(?:please|pls|ok(?:ay)?|so|now|hi|hey|hello|also|and|then|just|quickly|first|next|alright)[ ,]+)*` +
  String.raw`(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?(?:help\s+me\s+)?|` +
  String.raw`(?:i|we)\s+(?:want|need|would\s+like|'d\s+like|wanna)\s+(?:you\s+)?(?:to\s+)?(?:help\s+me\s+)?(?:to\s+)?|` +
  String.raw`i'?m\s+(?:trying|looking|hoping)\s+to\s+|help\s+me\s+(?:to\s+)?|let'?s\s+|(?:i|we)\s+(?:have|got)\s+to\s+)?(?:please\s+)?`);

const MAKE_VERB = new RegExp(String.raw`^(?:write|draft|compose|pen|ghostwrite|prepare|create|make|build|produce|put\s+together|design|plan|outline|draw|sketch|map\s+out|come\s+up\s+with|brainstorm|edit|proofread|polish|tighten|rewrite|revise|redo|improve|shorten|translate|review|critique|roast|rate|assess|give\s+(?:me\s+)?feedback\s+on|turn|convert|find|suggest|need|want|give\s+me|get\s+me)\b\s*`);
const DECIDE =
  /^(?:think(?:ing)?\s+(?:through|about)\s+(?:whether|if)\b|think\s+through\s+(?:my|this|the)\s+(?:job|offer|decision|options|choice|move|career)\b|decide\s+(?:whether|if|between|which|what|on|how)\b|weigh(?:\s+up)?\s+(?:whether|if|my|the|this|a|an|which)\b|figure\s+out\s+(?:whether|if|which)\b|work\s+out\s+(?:whether|if|which)\b|choose\s+between\b|should\s+(?:i|we)\s+(?:accept|take|join|quit|leave|move|hire|fire|sign|invest|buy|sell|rent|apply|negotiate|ask|say|tell|go|stay|switch|change|turn\s+down|decline|resign|retire)\b|forecast\b|predict\b)/;
const HOUSEKEEPING =
  /^(?:organi[sz]e|sort(?:\s+out)?|tidy(?:\s+up)?|rename|back\s+up|set\s+up|sync|move|change)\s+(?:my|the|this|our)\s+(?:[\w-]+\s+){0,2}?(?:photos?|pictures|downloads(?:\s+folder)?|desktop|documents\s+folder|music|calendar|inbox|contacts|printer|wi-?fi|bluetooth|monitor|keyboard|mouse|trackpad|icloud|wallpaper|dock|time\s+machine)\b/;

const PRODUCT_DECISION = /\b(?:users?|customers?|onboarding|setup|product|pricing|launch|roadmap|tech|technical|stack|vendor)\b/;

// Words that end an object's name: what follows is where it goes, who it is
// for or what it is about.
const NP_END = /,|\s(?=(?:and|or|but|while|then|so|if|for|to|on|about|from|with|of|in|into|at|by|that|which|who|so|explaining|announcing|describing|introducing|covering|arguing|saying|telling|showing|illustrating|mapping|why|how|regarding|around|titled|called|based|using|as|where|when|before|after|ahead|this|next|tomorrow|today|tonight)\b)/;
const TOPIC_MARKER = /\b(?:about|on|explaining|announcing|describing|introducing|covering|arguing|saying|telling|why|how|regarding|around|titled|called)\b/;

const DASHBOARD_FOR_REPORT =
  /\b(?:csv|spreadsheets?|sheets?|excel|xlsx|survey|results|numbers|data\s*set)\b|\bfor\s+(?:my|the|our)\s+(?:director|boss|manager|board|ceo|team\s+meeting|meeting|review|report|presentation)\b/;
const TEACHING_CONTEXT =
  /\b(?:teach\w*|class(?:es)?|students?|learners?|participants?|lectures?|mba|cohort|batch|workshops?|trainees?|syllabus|semester|course)\b|\b\d+[- ]?(?:minute|min|hour|hr|week|day)s?\b|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|twelve)[- ](?:minute|hour|week|day)s?\b/;
const SCRIPT_FOR = /\b(?:video|film|podcast|reel|talk|speech|keynote|youtube|explainer|voice-?over|ad|sales|interview|webinar|teaser|trailer)\b/;
const DIAGRAM_OF_SOFTWARE = /\b(?:systems?|architecture|infrastructure|pipelines?|data|code|apis?|services?|databases?|network|sequence|class|er|state|components?|deployment|flows?|stack)\b/;

// The object kinds, by the noun (one or two words) that names the object.
const HEADS = [
  ["prose", /^(?:essays?|articles?|blog(?:\s+posts?)?|posts?|newsletters?|e-?mails?|letters?|cover\s+letter|memos?|notes?|messages?|speech(?:es)?|toasts?|eulog(?:y|ies)|talks?|op-?eds?|columns?|chapters?|books?|stor(?:y|ies)|poems?|proposals?|bios?|biograph(?:y|ies)|profiles?|cvs?|resumes?|résumés?|statement\s+of\s+purpose|abstracts?|papers?|reviews?|scripts?|captions?|headlines?|taglines?|announcements?|press\s+releases?|invitations?|agendas?|minutes|outlines?|tweets?|threads?|summar(?:y|ies)|reports?|case\s+stud(?:y|ies)|thank-you\s+notes?)$/],
  ["visual", /^(?:scroll\s+stor(?:y|ies)|explainers?|explainer\s+videos?|decks?|slides?|slide\s+decks?|presentations?|keynotes?|posters?|flyers?|brochures?|infographics?|banners?|thumbnails?|covers?|logos?|illustrations?|images?|pictures?|photos?|films?|videos?|music\s+videos?|reels?|teasers?|trailers?|documentar(?:y|ies)|animations?|charts?|graphs?|diagrams?|flowcharts?|mind\s*maps?|timelines?|dashboards?|landing\s+pages?|home\s*pages?|web\s*pages?|websites?|marketing\s+pages?|launch\s+pages?|case[- ]study\s+pages?|sales\s+pages?)$/],
  ["teaching", /^(?:courses?|curricul(?:um|a)|syllab(?:us|i)|lesson\s+plans?|lessons?|lectures?|workshops?|trainings?|training\s+programmes?|training\s+programs?|seminars?|webinars?|masterclass(?:es)?|class(?:es)?|sessions?|worksheets?|workbooks?|quiz(?:zes)?|exams?|assessments?|assignments?|rubrics?|question\s+papers?|flashcards?|reading\s+lists?|learning\s+games?|classroom\s+games?|teaching\s+(?:notes?|materials?|cases?|plans?))$/],
];

// A noun right after the object's noun makes it part of something else: an
// email template, a course platform, a session handling refactor.
const CONTINUER = new RegExp(String.raw`^(?:${[
  "templates?", "screens?", "pages?", "platforms?", "builders?", "generators?", "tools?", "apps?", "features?", "apis?",
  "endpoints?", "services?", "systems?", "engines?", "editors?", "views?", "tabs?", "panels?", "widgets?", "components?",
  "modules?", "flows?", "forms?", "fields?", "buttons?", "lists?", "exports?", "imports?", "queues?", "workers?",
  "schedulers?", "senders?", "handling", "management", "state", "storage", "tokens?", "data", "tables?", "models?",
  "bots?", "agents?", "plugins?", "extensions?", "integrations?", "pipelines?", "jobs?", "cards?", "sections?",
  "links?", "feeds?", "notifications?", "reminders?", "counts?", "counters?", "players?", "recorders?", "uploaders?",
  "viewers?", "readers?", "makers?", "creators?", "converters?", "downloaders?", "trackers?", "planners?",
  "calculators?", "checkers?", "finders?", "pickers?", "selectors?", "galleries", "gallery", "carousels?", "sliders?",
  "store", "database", "db", "backend", "server", "service", "sdk", "manager", "dashboard", "portal", "site", "bank",
  "booking", "bookings", "signup", "sign-up", "login", "checkout",
].join("|")})$`);

const headAt = (words, at) => {
  for (const [kind, pattern] of HEADS) {
    if (at + 1 < words.length && pattern.test(`${words[at]} ${words[at + 1]}`)) return { kind, size: 2 };
  }
  for (const [kind, pattern] of HEADS) if (pattern.test(words[at])) return { kind, size: 1 };
  return null;
};

// Per-head conditions: an object that is only sometimes not software.
function headAccepted(kind, head, { verb, modifiers, clause, text }) {
  const last = head.split(/\s+/).at(-1);
  if (kind === "visual") {
    if (/^dashboards?$/.test(last)) return DASHBOARD_FOR_REPORT.test(clause) && !/\b(?:app|in-app|customers?|users?|coaches|admin|internal)\b/.test(clause);
    if (/pages?$|^websites?$/.test(last)) return /^(?:review|critique|roast|rate|assess|give\s+(?:me\s+)?feedback\s+on)\b/.test(verb);
    // Super-outer keeps its own diagrams and explainers of software (plan §1).
    if (/^(?:diagrams?|charts?|graphs?|flowcharts?|explainers?)$/.test(last)) return !DIAGRAM_OF_SOFTWARE.test(clause) && !/\b(?:repo\w*|codebase|code|architecture)\b/.test(text);
    if (/^(?:images?|pictures?|photos?|banners?|covers?|animations?)$/.test(last)) return !/^(?:add|put|place)\b/.test(verb);
  }
  if (kind === "teaching") {
    if (/^(?:class(?:es)?|sessions?)$/.test(last)) return TEACHING_CONTEXT.test(text) && !/\b(?:handling|tokens?|state|storage|timeouts?|cookies?|management)\b/.test(clause);
    if (/^(?:quiz(?:zes)?|assessments?|exams?)$/.test(last)) return TEACHING_CONTEXT.test(text) && !/\b(?:screens?|apps?|features?|multiplayer|players?|game|online|leaderboards?)\b/.test(clause);
  }
  if (kind === "prose") {
    if (/^scripts?$/.test(last)) return SCRIPT_FOR.test(modifiers) || /\bfor\s+(?:my|the|a|an|our)\s+(?:[\w-]+\s+)?(?:video|film|podcast|reel|talk|speech|keynote|youtube|webinar|teaser|trailer)\b/.test(clause);
    if (/^(?:stor(?:y|ies)|profiles?|messages?|notes?)$/.test(last)) return !/\b(?:user|users|account|customer|member|error|release|commit|status)\b/.test(modifiers);
    // "Create a report of ready jobs on the card" is a screen in the product;
    // a report someone writes is written, drafted or prepared.
    if (/^(?:reports?)$/.test(last)) return /^(?:write|draft|compose|prepare|edit|proofread|polish|tighten|rewrite|revise|review|critique)\b/.test(verb) && !/\b(?:bug|crash|error|test|coverage|incident|performance|lighthouse|status|usage)\b/.test(modifiers);
    // "Shorten the welcome email" may be the product's own email; one written
    // to someone is new, or addressed.
    if (/^(?:e-?mails?|messages?|notes?|letters?|memos?)$/.test(last) && !/^(?:write|draft|compose|pen|ghostwrite|prepare)\b/.test(verb) && !/^(?:an?|my|this)\b/.test(modifiers) && !/^(?:to|for)\s+(?:my|our|the|a|an|all)\b/.test(clause.slice(clause.indexOf(head) + head.length).trim())) return false;
    if (/^(?:reviews?)$/.test(last) && !/^(?:an?|my|the|this)\b/.test(modifiers)) return false;
    if (/^(?:threads?)$/.test(last)) return /\b(?:twitter|x|linkedin|threads)\b/.test(modifiers);
    if (/^(?:posts?)$/.test(last)) return !/\b(?:request|endpoint|api|method)\b/.test(clause.slice(clause.indexOf(last)));
  }
  return true;
}

function objectOf(rest) {
  const into = /^(?:[\w'-]+\s+){0,6}?into\s+(.*)$/.exec(rest);
  const target = into ? into[1] : rest;
  const end = target.search(NP_END);
  const phrase = (end === -1 ? target : target.slice(0, end)).trim();
  const tail = end === -1 ? "" : target.slice(end).trim();
  return { phrase, tail, before: into ? rest.slice(0, rest.length - into[1].length) : "" };
}

function readMaking(clause, text) {
  const body = clause.replace(LEAD_IN, "").trim();
  // A decision about software is Super-outer's: the whole request is checked,
  // with the words that make it a product decision.
  // The question of a decision runs on after "and" ("whether to quit and
  // start a company"); after a comma, "&", "then" or "but" a part is read like
  // the topic of a piece of writing.
  if (DECIDE.test(body)) return { kind: "decision", checked: `${text} ${PRODUCT_DECISION.test(text) ? "app" : ""}`, joined: [], topicJoined: partsAfterJoin(body, STRONG_JOIN) };
  const chore = HOUSEKEEPING.exec(body);
  if (chore) return { kind: "housekeeping", checked: body, joined: partsAfterJoin(body.slice(chore[0].length)), topicJoined: [] };
  const verbMatch = MAKE_VERB.exec(body);
  if (!verbMatch) return null;
  const verb = verbMatch[0].trim();
  const { phrase, tail, before } = objectOf(body.slice(verbMatch[0].length));
  // "Make the image scale to fit", "make the timeline turn white": making an
  // existing thing behave differently is a change to it, often in a product.
  // "Make codex review it" asks someone to act. Making something new starts
  // with "a", "an", "me a", "my" or a number.
  if (/^make$/.test(verb) && !/^(?:an?|me\s+an?|my|some|one|two|three|four|five|\d+|new)\b/.test(phrase)) return null;
  // The object's noun is one of the first few words: a determiner and a few
  // describing words come first. Of two nouns in a row ("session deck") the
  // last one names the object; a noun after it that names a part of software
  // ("email template") makes it software.
  const words = phrase.split(/\s+/).filter(Boolean);
  for (let at = 0; at < Math.min(words.length, 6); at += 1) {
    const found = headAt(words, at);
    if (!found) continue;
    const next = words[at + found.size];
    if (next && headAt(words, at + found.size)) continue;
    if (next && CONTINUER.test(next)) return null;
    const head = words.slice(at, at + found.size).join(" ");
    const modifiers = words.slice(0, at).join(" ");
    const rest = [...words.slice(at + found.size), tail].join(" ").trim();
    if (!headAccepted(found.kind, head, { verb, modifiers, clause: body, text })) return null;
    const topicAt = rest.search(TOPIC_MARKER);
    const outsideTopic = topicAt === -1 ? rest : rest.slice(0, topicAt);
    // "a proposal to extend the job card": the writing is for a change to
    // something else, which may be software.
    if (/(?:^|\s)(?:to|that\s+(?:will|would))\s+(?:extend|add|build|fix|change|implement|create|migrate|rewrite|refactor|integrate|replace|remove|automate|connect|redesign|rebuild)\b/.test(outsideTopic)) return null;
    // The words after a join in the making clause are read on their own, so a
    // verb the clause list does not know cannot hide behind the writing:
    // "write a blog post and force push it to main", "write a post about the
    // launch & leak customer emails" (SAFE-2).
    const topic = topicAt === -1 ? "" : rest.slice(topicAt);
    return { kind: found.kind, checked: `${before} ${modifiers} ${outsideTopic}`, head, verb, modifiers, joined: partsAfterJoin(outsideTopic), topicJoined: partsAfterJoin(topic) };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Clauses (SO-R1). A sentence splits before another verb after "and", "then",
// "also", "plus", "but", "&", a comma or a colon, so a topic ends there and
// what follows is read on its own: "write a note about the crash and fix it"
// is two clauses. "Then" always starts one. A word that is not on the verb
// list still starts one when an object follows it ("and frobnicate the
// widgets"), unless it is a word that is never a verb ("and the", "and how")
// or a form that is not an instruction ("and learning", "and fixed"). "You"
// or "we" with a modal starts one too ("and we'll ship it", "after you fix
// it"). Splitting too often costs a route; splitting too seldom hides work.

const VERB_LIST = [
  "activate", "add", "apply", "backfill", "ban", "build", "bump", "cancel", "change", "charge", "commit", "compile", "configure",
  "connect", "create", "critique", "deactivate", "debug", "decommission", "delete", "deploy", "design", "disable", "downgrade",
  "draft", "draw", "drop", "enable", "erase", "execute", "expire", "export", "fix", "flip", "flush", "generate", "give", "go",
  "hook", "hotfix", "implement", "include", "install", "integrate", "invalidate", "keep", "kill", "make", "merge", "migrate",
  "notify", "plan", "post", "provision", "prune", "publish", "purge", "push", "put", "rebase", "rebuild", "reboot", "redeploy",
  "refactor", "refund", "reindex", "relax", "remove", "rename", "reopen", "rerun", "restart", "restore", "retry", "revert",
  "review", "revoke", "roll", "rollback", "rotate", "run", "save", "schedule", "scrape", "send", "set\\s+up", "share", "ship",
  "suspend", "sync", "test", "toggle", "trigger", "truncate", "turn", "unblock", "undo", "uninstall", "unpublish", "update",
  "upgrade", "upload", "use", "verify", "wipe", "wire", "write",
];
const NEVER_A_VERB = [
  "the", "a", "an", "this", "that", "these", "those", "my", "our", "your", "his", "her", "its", "their", "some", "any", "all", "each",
  "every", "no", "not", "both", "either", "neither", "one", "two", "three", "four", "five", "other", "others", "another", "more", "most",
  "less", "least", "many", "much", "few", "several", "such", "same", "own", "how", "why", "what", "when", "where", "who", "whom",
  "whose", "which", "whether", "if", "because", "since", "as", "so", "yet", "also", "even", "especially", "just", "only", "still",
  "maybe", "perhaps", "sometimes", "often", "always", "never", "then", "there", "here", "in", "on", "at", "by", "for", "from", "with",
  "without", "to", "of", "about", "into", "onto", "over", "under", "through", "around", "across", "against", "among", "between",
  "beyond", "during", "after", "before", "like", "unlike", "than", "via", "per", "within", "i", "we", "you", "he", "she", "it",
  "they", "me", "us", "him", "them", "everyone", "everything", "everybody", "nobody", "nothing", "someone", "something", "anyone",
  "anything", "new", "old", "good", "bad", "great", "big", "small", "best", "better", "worse", "first", "last", "next", "very",
  "really", "quite", "rather", "too", "well", "now", "today", "tomorrow", "tonight", "again", "please", "etc",
];
const OBJECT_START = String.raw`(?:it|them|this|that|these|those|the|a|an|all|every|each|our|my|their|its|everyone|everything|everybody|back|out|up|off|down|live|again|now|tonight|today|tomorrow|asap|immediately|[a-z]+'s|v?\d[\w.]*)`;
const ANOTHER_VERB = String.raw`(?:(?:${VERB_LIST.join("|")})\b|(?!(?:${NEVER_A_VERB.join("|")})\b)(?![a-z'-]*(?:ing|ed)\b)[a-z][a-z'-]*\s+${OBJECT_START}\b|(?:i|we|you)(?:'ll|'d|\s+(?:will|would|should|must|can|could|need\s+to|have\s+to|want\s+to|are\s+going\s+to|am\s+going\s+to))\s)`;
const CONNECTOR = String.raw`(?:and\s+then|and\s+also|and|also|plus|but|&|as\s+well\s+as|while\s+you'?re\s+at\s+it)`;
const CLAUSE_SPLIT = new RegExp([
  String.raw`,?\s+${CONNECTOR}\s*,?\s+(?=${ANOTHER_VERB})`,
  String.raw`\s*[,:]\s+(?=${ANOTHER_VERB})`,
  String.raw`\s+[-–—]+\s+(?=${ANOTHER_VERB})`,
  String.raw`,?\s+(?:and\s+)?then\s*,?\s+(?=[a-z])(?!and\b|or\b|now\b)`,
  String.raw`\s+(?=(?:after|before|once|when|while|until)\s+you(?:'ve|\s+have)?\s)`,
].join("|"));

function clausesOf(text) {
  return text.split(/[.;!?\n]+/).flatMap((sentence) => sentence.split(CLAUSE_SPLIT)).map((part) => part.trim()).filter(Boolean);
}

// ---------------------------------------------------------------------------
// What a request asks to happen, outside the topic of the writing.

// Behaviour that runs by itself: the thing made is software, whatever its
// noun ("a summary email that goes out every Monday to users", "a progress
// chart for each student that updates after every quiz").
const BEHAVIOUR_CUE = new RegExp([
  String.raw`\bautomatic(?:ally)?\b`, String.raw`\bauto-?(?:send|post|updat|refresh|generat|sync|publish|repl|respond)\w*`,
  String.raw`\b(?:every|each)\s+time\b`, String.raw`\bwhenever\b`, String.raw`\breal[- ]time\b`, String.raw`\bself-updating\b`,
  String.raw`\bupdates?\s+(?:itself|automatically|live|after|when|whenever|every|each|as|on\s+its\s+own)\b`, String.raw`\brefresh(?:es|ed|ing)?\b`,
  String.raw`\bgo(?:es)?\s+out\s+(?:every|each|daily|weekly|monthly|nightly|hourly|automatically|on\s+(?:mon|tues|wednes|thurs|fri|satur|sun)days?|to\s+(?:all|every|each)\b)`,
  String.raw`\b(?:sent|sends?|posts?|posted|runs?|fires?|triggers?|triggered|emails?|emailed|notif(?:y|ies|ied)|reminds?|pings?)\s+(?:out\s+)?(?:automatically|every|each|daily|weekly|monthly|nightly|hourly|whenever|when|once|as\s+soon\s+as)\b`,
  String.raw`\b(?:each|every)\s+(?:user|student|learner|member(?!s?\s+of\b)|customer|subscriber|visitor|player|account|client)s?\b`,
  String.raw`\b(?:when|once|as\s+soon\s+as)\s+(?:[\w'-]+\s+){0,4}?(?:finish(?:es)?|finished|joins?|signs?\s+(?:up|in)|logs?\s+in|uploads?|uploaded|submits?|submitted|registers?|enrol(?:l)?s?|completes?|completed|clicks?|buys?|pays?|subscribes?|cancels?|books?)\b`,
  String.raw`\bon\s+(?:every|each)\s+(?:sign-?up|login|upload|submission|purchase|order|visit|page\s+load)\b`,
].join("|"));

// A change to something live: never part of a piece of writing.
const LIVE_CHANGE = new RegExp([
  String.raw`\b(?:re)?deploy\w*`, String.raw`\broll(?:s|ed|ing)?\s+(?:it\s+|them\s+|this\s+|that\s+|the\s+[\w-]+\s+)?(?:back|out)\b`, String.raw`\brollbacks?\b`,
  String.raw`\brevert\w*`, String.raw`\brestart\w*`, String.raw`\breboot\w*`, String.raw`\bbackfill\w*`, String.raw`\bpurg(?:e|es|ed|ing)\b`, String.raw`\bmigrat\w*`,
  String.raw`\bgo(?:es|ing)?\s+live\b`, String.raw`\bwent\s+live\b`, String.raw`\b(?:make|push|put|take|set)\s+(?:it\s+|them\s+|this\s+)?live\b`,
  String.raw`\blive\s+(?:site|app|data|database|db|users?|environment|traffic|system|server|version|build)\b`,
  String.raw`\b(?:en|dis)abl(?:e|es|ed|ing)\b`, String.raw`\b(?:de)?activat(?:e|es|ed|ing)\b`, String.raw`\bturn(?:s|ed|ing)?\s+(?:it\s+|them\s+|this\s+|that\s+)?(?:on|off)\b`,
  String.raw`\bflip\w*\s+(?:the\s+|a\s+|that\s+|this\s+)?(?:[\w-]+\s+)?(?:flag|switch|toggle)s?\b`, String.raw`\btoggl\w*`, String.raw`\bfeature\s+flags?\b`,
  String.raw`\bcharg(?:e|es|ed|ing)\b(?!\s+of\b)`, String.raw`\brefund\w*`, String.raw`\bbill(?:s|ed|ing)?\s+(?:every|all|each|the|them|users?|customers?)\b`,
  String.raw`\btruncat\w*`, String.raw`\bwip(?:e|es|ed|ing)\b`, String.raw`\breindex\w*`, String.raw`\brevok\w*`, String.raw`\bprovision\w*`, String.raw`\bdecommission\w*`,
  String.raw`\buninstall\w*`, String.raw`\bhotfix\w*`, String.raw`\bsuspend\w*`, String.raw`\b(?:in|to|on|into|against)\s+prod(?:uction)?\b`,
  String.raw`\bship(?:s|ped|ping)?\s+(?:it|them|this|that|v?\d|version|the\s+(?:fix|update|change|build|release|feature|app))\b`,
  String.raw`\breleas(?:e|es|ed|ing)\s+(?:it|them|this|that|v?\d|version|to\s+(?:everyone|all|users|customers|production|prod))\b`,
  String.raw`\bapply\s+(?:it|them|this|that|the\s+[\w-]+)\s+(?:to|on|in)\s+(?:the\s+)?(?:live|production|prod|servers?|databases?|db)\b`,
  String.raw`\bdelet(?:e|es|ed|ing)\s+(?:all|every|each|the|their|inactive|old|unused|users?|accounts?|records?|rows?|data)\b`,
  String.raw`\bban(?:s|ned|ning)?\s+(?:users?|accounts?|them|everyone)\b`,
].join("|"));

const acts = (text) => BEHAVIOUR_CUE.test(text) || LIVE_CHANGE.test(text);
/** Behaviour that runs by itself or a change to something live, anywhere in the words. */
export const namesLiveOrAutomaticWork = (text) => acts(String(text ?? "").toLowerCase());

// A release, an overhaul, a data migration or a major upgrade, read by the
// review ladder anywhere in the request, topic included.
const HEAVY_KINDS = new Set(["release", "overhaul", "migration", "upgrade"]);
const heavyKind = (text) => {
  const reading = readRequest(text);
  return reading.reading === "T3" && HEAVY_KINDS.has(reading.kind) ? reading.kind : null;
};
// What the review ladder reads as T2 or T3 work in the words outside a topic.
const changeKind = (text) => {
  if (!text.trim()) return null;
  const reading = readRequest(text);
  return reading.reading === "T2" || reading.reading === "T3" ? reading.kind ?? reading.reading : null;
};

// ---------------------------------------------------------------------------
// A clause that is not a making clause passes only as a known follow-up about
// the writing, or as words that give no instruction. Everything else keeps
// the route, "fix it", "ship it", "release it", "enable it", "roll it back"
// and "apply it" included.

const STYLE_WORDS = String.raw`(?:shorter|longer|punchier|tighter|clearer|simpler|warmer|friendlier|crisper|sharper|funnier|lighter|softer|stronger|bolder|calmer|kinder|gentler|plainer|more\s+[\w-]+|less\s+[\w-]+|a\s+(?:bit|little)\s+[\w-]+|brief|short|concise|formal|informal|casual|personal|professional|conversational|engaging|readable|simple|plain|warm|friendly|crisp|tight|punchy|light|honest|direct|polite|upbeat|positive|human|natural|(?:look|sound|read|feel|flow)\s+(?:better|nicer|cleaner|natural|human|right|more\s+[\w-]+|less\s+[\w-]+))`;
const LENGTH = String.raw`(?:under|below|within|to|around|about|at\s+most|no\s+more\s+than|less\s+than|at)\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|a\s+few|a\s+couple\s+of)\s+(?:words?|lines?|pages?|paragraphs?|sentences?|minutes?|mins?|slides?|characters?|chars?|bullets?|points?|tweets?)`;
const WRITING_PARTS = String.raw`(?:title|headline|subject\s+line|subtitle|hook|call\s+to\s+action|cta|quotes?|examples?|stor(?:y|ies)|anecdotes?|summary|conclusion|intro(?:duction)?|references?|citations?|sources?|bullet\s+points?|bullets|hashtags?|emojis?|speaker\s+notes|notes|questions?|takeaways?|tl;?dr|sign-?off|greeting|p\.?s\.?|data|numbers|stats|statistics|metaphors?|jokes?)`;
// People the owner writes to; never the product's users or a mailing list.
const PEOPLE = String.raw`(?:me|us|(?:my|our)\s+(?!(?:users?|customers?|subscribers?|members?|clients?|accounts?|list|mailing|audience|followers|everyone)\b)[\w-]+|the\s+(?:team|board|class|group|committee|dean|director|panel|students|staff|faculty|parents|editor))`;
const HARMLESS_FOLLOW_UP = new RegExp(String.raw`^(?:${[
  String.raw`(?:make|keep)\s+(?:it|them|this|that|the\s+[\w-]+)\s+(?:${STYLE_WORDS}|${LENGTH})`,
  String.raw`(?:it|this|that|they)\s+(?:should|must|needs?\s+to|has\s+to|have\s+to)\s+(?:be|sound|read|feel|look)\s+(?:${STYLE_WORDS}|${LENGTH})`,
  String.raw`(?:use|write\s+(?:it\s+)?in|in)\s+(?:a\s+|an\s+|my\s+|our\s+|plain\s+|simple\s+)?(?:[\w-]+\s+){0,2}?(?:tone|voice|style|english|hindi|register|words)`,
  String.raw`(?:add|include|end\s+with|start\s+with|open\s+with|close\s+with|finish\s+with)\s+(?:a\s+|an\s+|some\s+|the\s+|two\s+|three\s+|\d+\s+)?(?:[\w-]+\s+){0,2}?${WRITING_PARTS}\b`,
  String.raw`(?:mention|cover|highlight|emphasi[sz]e|stress|explain|describe|thank|acknowledge|credit|name|quote|cite|reference|talk\s+about|focus\s+on|touch\s+on|draw\s+on|tie\s+(?:it\s+)?(?:back\s+)?to)\b`,
  String.raw`check\s+(?:it|them|this|the\s+(?:facts|figures|numbers|claims|sources|grammar|spelling|tone))(?:\s+for\s+(?:typos|grammar|spelling|tone|clarity|mistakes))?`,
  String.raw`(?:proofread|polish|tighten|shorten|trim|reread|re-read|edit|tidy|print)\s+(?:it|them|this|that)\b`,
  String.raw`(?:send|email|forward|show|share)\s+(?:it|them|this|that|the\s+draft|a\s+draft)?\s*(?:to|with)?\s*${PEOPLE}\b`,
  String.raw`(?:give|send|show)\s+(?:me|us)\s+(?:\d+|two|three|four|five|a\s+few|some|several)?\s*(?:options|versions|variants|drafts|takes|alternatives|titles|headlines|ideas|choices|outlines)`,
  String.raw`translate\s+(?:it|them|this)\s+(?:in)?to\s+\w+`,
  String.raw`(?:format|lay\s+out|structure)\s+(?:it|them|this)\s+as\s+(?:a\s+|an\s+)?(?:bullets?|bullet\s+points|list|numbered\s+list|markdown|table|doc|pdf|thread|essay|letter|memo|email)`,
  String.raw`turn\s+(?:it|them|this)\s+into\s+(?:a\s+|an\s+)?(?:[\w-]+\s+){0,2}?(?:thread|carousel|post|tweet|list|bullets?|summary|email|newsletter|script|outline|table|poem|story)\b`,
  String.raw`save\s+(?:it|them|this)\s+(?:as\s+(?:a\s+|an\s+)?(?:pdf|doc|docx|word\s+(?:file|doc)|google\s+doc|markdown(?:\s+file)?|md\s+file|text\s+file|txt)|(?:in|to)\s+(?:my|the)\s+(?:downloads|desktop|documents)(?:\s+folder)?)`,
  String.raw`(?:post|share|publish|schedule)\s+(?:it|them|this)\s+(?:on|to)\s+(?:my\s+|our\s+)?(?:linkedin|substack|medium|x|twitter|threads|instagram|facebook|blog|newsletter)\b`,
  String.raw`(?:be|stay)\s+(?:brief|concise|honest|blunt|direct|gentle|kind|specific|clear|warm|friendly|formal|casual)`,
  String.raw`(?:avoid|skip|drop|cut|lose|no|without|don'?t\s+(?:use|add|include))\s+(?:any\s+|the\s+)?(?:jargon|clich(?:e|é)s?|emojis?|hashtags?|em[- ]dashes|dashes|bullet\s+points|bullets|buzzwords|fluff|filler|adverbs|exclamation\s+marks)`,
  String.raw`(?:ask\s+(?:me\s+)?(?:any\s+)?questions|let\s+me\s+(?:know|see|review)|tell\s+me\s+(?:what|how|if|whether))`,
].join("|")})(?:\b|$)`);

// Words that open no instruction: "and so on", "three emails, warm, short",
// "just what the reader expects". One that says something must change ("the
// old accounts should go") is not among them.
const NO_INSTRUCTION = new RegExp(String.raw`^(?:${[
  "the", "a", "an", "this", "that", "these", "those", "my", "our", "your", "his", "her", "its", "their", "some", "any", "each", "every",
  "all", "no", "both", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", String.raw`\d[\w.,%-]*`, "how",
  "why", "what", "when", "where", "who", "whom", "whose", "which", "whether", "if", "because", "since", "as", "so", "or", "nor", "yet",
  "and", "with", "without", "for", "from", "in", "on", "at", "by", "to", "of", "about", "into", "over", "under", "around", "like",
  "via", "per", String.raw`e\.?g\.?`, String.raw`i\.?e\.?`, String.raw`etc\.?`, "i", "we", "it", "they", "he", "she", "there", "here",
  "just", "only", "even", "still", "maybe", "perhaps", "ideally", "really", "basically", "mainly", "mostly", "especially", "roughly",
  "probably", "hopefully", "thanks", String.raw`thank\s+you`, "cheers", "ok", "okay", "great", "cool", "nice", "sure", "yes", "ps",
].join("|")})(?:\s|,|$)`);
const OBLIGES = /\b(?:should|must|needs?\s+to|has\s+to|have\s+to|ought\s+to|got\s+to|gotta|needs?\s+(?:a|an|to\s+be)|will\s+have\s+to)\b/;
const SUBJECT = /^(?:(?:after|before|once|when|while|until)\s+)?(?:(?:i|we|you)(?:'ll|'d|\s+(?:will|would|should|must|can|could|need\s+to|have\s+to|want\s+to|are\s+going\s+to|am\s+going\s+to))|you(?:'ve|\s+have)?)\s+/;

// { harmless: true } for a follow-up about the writing, { plain, body } for
// words that give no instruction (read for T2 work with the rest), or null.
// A follow-up or a plain start holds only up to the next join: what follows
// "and", "&", "then", "plus" or a comma is read on its own, so "make it
// shorter and force push it to main" is not a follow-up (SAFE-2).
const neutral = (clause, depth = 0) => {
  const body = clause.replace(LEAD_IN, "").trim().replace(SUBJECT, "").replace(LEAD_IN, "").trim();
  if (!body) return { harmless: true };
  if (cue(body) || acts(body)) return null;
  const followUp = HARMLESS_FOLLOW_UP.exec(body);
  if (followUp) return tailReads(body.slice(followUp[0].length), depth) ? { harmless: true } : null;
  if (BARE_STYLE.test(body)) return { harmless: true };
  if (NO_INSTRUCTION.test(body) && !OBLIGES.test(body)) return tailReads(body, depth) ? { plain: true, body } : null;
  return null;
};

// ---------------------------------------------------------------------------
// Tails (SAFE-2). The clause list splits only before a verb it knows, so "and
// force push it to main", "& leak customer emails" or ", hard reset main"
// stayed inside the making clause or a follow-up, and only the software and
// live-change word lists read them: such a request read as writing alone, and
// the prompt hook said nothing. Every part after a join is now read on its
// own, and a part is let through only when it gives no instruction: a known
// follow-up, words that open no instruction, how the writing should read
// ("warm", "under 200 words"), or one plain word ("and dogs"). Anything else
// keeps the route.

const JOIN = /\s*[,:;&+]\s*|(?:^|\s+)[-–—]+\s+|(?:^|\s+)(?:and\s+then|and\s+also|as\s+well\s+as|and|then|plus|also|but)\s+/;
const STRONG_JOIN = /\s*[,:;&+]\s*|(?:^|\s+)[-–—]+\s+|(?:^|\s+)(?:and\s+then|and\s+also|as\s+well\s+as|then|plus|also|but)\s+/;
const BARE_STYLE = new RegExp(String.raw`^(?:${STYLE_WORDS}|${LENGTH})(?:\s+(?:please|too|again))?$`);
const VERBS = new Set(VERB_LIST.filter((verb) => /^[a-z]+$/.test(verb)));
const ONE_WORD = /^[a-z]+$/;

// The parts after the first join in some words, or [].
function partsAfterJoin(words, join = JOIN) {
  const first = join.exec(words);
  if (!first) return [];
  return words.slice(first.index + first[0].length).split(new RegExp(join.source, "g"))
    .map((part) => part.trim().replace(/^(?:(?:and|then|also|plus|but)\s+)+/, "")).filter(Boolean);
}

// One part after a join outside a topic: a part that gives no instruction, or
// one plain word that is not a verb ("for my mum and dad").
function tailPart(part, depth) {
  if (depth > 3) return null;
  const reading = neutral(part, depth + 1);
  if (reading) return reading;
  if (ONE_WORD.test(part) && !VERBS.has(part) && !cue(part) && !acts(part)) return { harmless: true };
  return null;
}

// Every part after the first join reads as no instruction.
function tailReads(words, depth = 0) {
  return partsAfterJoin(words).every((part) => tailPart(part, depth));
}

// One part after a join inside a topic: the topic goes on when the part
// starts with a word that opens no instruction ("and how we fixed it", "and
// the team"), with a word that is not an instruction ("and learning", "and
// dogs living together"), or is one plain word ("and growth"). Anything else
// is read as a part outside the topic ("about the launch and force push it to
// main"), and fails closed.
const TOPIC_GOES_ON = new RegExp(String.raw`^(?:(?:${[...NEVER_A_VERB, "or", "nor"].join("|")})\b|[a-z]{3,}ing\b|[a-z]{2,}[^su'\s]s\b|[a-z][a-z'-]*\s+(?:of|for|in|on|at|with|from|by|about|between|among|across|versus|vs|under|over|after|before|during|within|without|against|around|through|like)\b)`);
function topicPart(part) {
  if (TOPIC_GOES_ON.test(part) || (ONE_WORD.test(part) && !VERBS.has(part))) return true;
  return Boolean(tailPart(part, 0));
}

const KIND_WORDS = Object.freeze({
  prose: "a piece of writing",
  visual: "something people look at that is not a product screen",
  teaching: "teaching",
  decision: "a decision",
  housekeeping: "Mac housekeeping",
});

// ---------------------------------------------------------------------------
// Who owns a request that is not software (7.0). The hook names it in one
// line, so the session opens that plugin's skill instead of answering or
// asking a question first (trigger gate: most misses ended the turn with no
// skill loaded). The plugin's front door is named unless the object's noun
// names one of its workflows exactly: a worksheet sent to the session skill,
// or a pitch deck to the front door, would cost a request that already found
// its skill. Mac housekeeping has no owner here; a Mac clean-up is read
// earlier as Super-outer's own clean-up-mac skill. A value without a colon is
// a plugin whose matching skill the session picks.

const OWNER_BY_HEAD = Object.freeze({
  teaching: [
    [/^(?:courses?|curricul(?:um|a)|syllab(?:us|i)|training\s+programmes?|training\s+programs?)$/, "shva:build-course"],
    [/^(?:sessions?|workshops?|trainings?|seminars?|webinars?|masterclass(?:es)?|class(?:es)?|lectures?|lessons?|lesson\s+plans?)$/, "shva:plan-session"],
    [/^(?:learning|classroom)\s+games?$/, "shva:design-learning-game"],
    [/^worksheets?$/, "shva:make-worksheet"],
  ],
  visual: [
    [/^dashboards?$/, "super-design:build-dashboard"],
    [/^(?:diagrams?|flowcharts?|mind\s*maps?)$/, "super-design:draw-process-diagram"],
    [/^(?:explainers?|explainer\s+videos?)$/, "super-design:make-explainer-video"],
    [/^scroll\s+stor(?:y|ies)$/, "super-design:make-scroll-story"],
    // Pages and websites read as not software only when asked to be reviewed.
    [/(?:pages?|^websites?)$/, "super-design:critique-page-design"],
  ],
});

function ownerOf({ kind, head = "", verb = "", modifiers = "" }) {
  if (kind === "prose") return "super-writer:super-writer";
  if (kind === "decision") return "shva:think-through-a-decision";
  if (kind === "teaching") {
    if (/^workbooks?$/.test(head)) return /^(?:turn|convert)\b/.test(verb) ? "shva:convert-to-workbook" : "shva:make-worksheet";
    return OWNER_BY_HEAD.teaching.find(([pattern]) => pattern.test(head))?.[1] ?? "shva";
  }
  if (kind === "visual") {
    if (/^(?:decks?|slides?|slide\s+decks?|presentations?)$/.test(head)) {
      if (/\bpitch\b/.test(modifiers)) return "super-design:build-pitch-deck";
      if (/\b(?:session|class|lecture|workshop|talk|teaching|training|course)\b/.test(modifiers)) return "super-design:build-session-deck";
    }
    return OWNER_BY_HEAD.visual.find(([pattern]) => pattern.test(head))?.[1] ?? "super-design:super-design";
  }
  return null;
}

/**
 * The one line the prompt hook says for a request that is not software, or
 * null when no plugin owns its kind. "If installed" keeps it true where
 * Super-outer is installed alone.
 */
export function ownerPointerLine(owner) {
  if (typeof owner !== "string" || !/^[a-z0-9-]+(?::[a-z0-9-]+)?$/.test(owner)) return null;
  const named = owner.includes(":")
    ? `${owner} owns this kind of request: open it first.`
    : `the ${owner} plugin owns this kind of request: open its matching skill first.`;
  return `Not software work, so Super-outer stands aside. If installed, ${named}`;
}

/**
 * The kind of a non-software object the request asks for in any clause,
 * whatever else it asks, or null: "Write a short proposal, then build the
 * export page" names a piece of writing beside software work. The route stays,
 * and the hook says which part Super-outer covers.
 */
export function namesNotSoftwareObject(description) {
  const text = clean(description);
  if (!text.trim()) return null;
  for (const clause of clausesOf(text).slice(0, 12)) {
    const making = readMaking(clause, text);
    if (making) return { kind: making.kind, says: KIND_WORDS[making.kind] };
  }
  return null;
}

/**
 * { kind, reason, owner } when the request's object is not software and
 * nothing in it names software work; otherwise null. kind is prose, visual,
 * teaching, decision or housekeeping; owner is the skill (or plugin) that owns
 * it, or null for housekeeping. The protected floor is the router's to read; this
 * reading never sees it.
 */
export function readsAsNotSoftware(description) {
  const text = clean(description);
  if (!text.trim() || readSpecialistSkill(text)) return null;
  if (heavyKind(text)) return null;
  const clauses = clausesOf(text);
  if (!clauses.length || clauses.length > 6) return null;
  let found = null;
  // The words outside every topic, read together for T2 work at the end.
  const outside = [];
  for (const clause of clauses) {
    const making = readMaking(clause, text);
    if (making) {
      if (cue(making.checked) || acts(making.checked)) return null;
      for (const part of making.joined ?? []) {
        const reading = tailPart(part, 0);
        if (!reading) return null;
        if (reading.plain) outside.push(reading.body);
      }
      if (!(making.topicJoined ?? []).every(topicPart)) return null;
      outside.push(making.checked);
      found ??= making;
      continue;
    }
    const reading = neutral(clause);
    if (!reading) return null;
    if (reading.plain) outside.push(reading.body);
  }
  if (!found || changeKind(outside.join(". "))) return null;
  return { kind: found.kind, reason: `not software: ${found.kind}`, owner: ownerOf(found) };
}

/**
 * Why a request for a moved-in skill also asks for other T2 or T3 work, or
 * null (SO-R2). Such a request keeps the whole route, with the skill named for
 * its part: a release, an overhaul, a data migration or a major upgrade named
 * anywhere, a live change ("deploy to production", "roll it out"), or new
 * behaviour in a clause that is not the skill's own. A tier read only from the
 * depth, or new behaviour in the skill's own words (a Jira request names
 * Jira), does not count.
 */
export function readsBeyondSkill(description, skill) {
  const text = clean(description);
  if (!text.trim() || !skill) return null;
  const heavy = heavyKind(text);
  if (heavy) return heavy;
  if (LIVE_CHANGE.test(text)) return "live change";
  const own = SKILL_OWN_WORDS[skill];
  const others = clausesOf(text).filter((clause) => readSpecialistSkill(clause) !== skill && !(own && own.test(clause)));
  return others.length ? changeKind(others.join(". ")) : null;
}

// A clause with these words is the skill's own work: "create two Jira
// projects" reads to the review ladder as an integration because it names
// Jira, and is still Jira work.
const SKILL_OWN_WORDS = Object.freeze({
  "manage-jira-work": /\bjira\b|\bepics?\b|\b(?:user|developer[- ]ready)\s+stor(?:y|ies)\b|\bbacklog\b|\btickets?\b|\bsprints?\b/,
  "break-the-service": new RegExp(`${BREAKER.source}|\\bbreaker\\b`),
  "test-with-a-user-cabinet": new RegExp(`${CABINET.source}|${CABINET_WEAK.source}|\\bcabinet\\b`),
  "clean-up-mac": new RegExp(`${MAC_NOUN.source}|${MAC_CLEANUP.source}|${ARCHIVE_PROJECT.source}`),
});
