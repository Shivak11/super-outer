import {
  ARCHETYPE_ROOM_THRESHOLD,
  CLAUSE_FILTERED_MODULES,
  CONTRACT_VERSION,
  PROTECTED_DOMAIN_PATTERNS,
  QUESTION_BUDGETS,
  SCORE_DIMENSIONS,
  SPECIALIST_BY_ID,
  SPECIALIST_MODULES,
} from "./constants.mjs";
import { detectArchetypes, isMaintenanceOnly, loadArchetypes } from "./archetypes.mjs";
import { classifyChangeShape, applyDepthFloor, namesNewProduct } from "./change-shape.mjs";
import { MODE_FLOOR_FOR_TIER, namedOnlyDomains, readRequest, TIER_NAMES, walkFor } from "./review-ladder.mjs";
import { namesLiveOrAutomaticWork, namesNotSoftwareObject, readSpecialistSkill, readsAsNotSoftware, readsBeyondSkill } from "./request-owner.mjs";

const RISK_WORDS = Object.freeze({ low: 1, medium: 3, high: 5 });
// The change shapes in which a visible surface brings in the product UI specialist.
const VISIBLE_SURFACE_SHAPES = new Set(["new_feature", "major_overhaul", "replacement", "coordinated_cross_system_change"]);
const SAFE_FILE_PATTERN = /(?:^|\/)(?:readme|changelog|license)(?:\.[^/]*)?$|\.(?:md|mdx|txt)$/i;

const escapePattern = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A trigger also matches its plural. "Add background queues" is the same
// request as "add a background queue", and before 5.10 only the singular
// reached the specialist. Two triggers keep only their singular, because their
// plurals usually name people: "support agents" are staff, and "clients can
// download their invoices" are customers.
const SINGULAR_ONLY = new Set(["agent", "client"]);

function pluralTail(phrase) {
  if (!/[a-z]$/i.test(phrase) || SINGULAR_ONLY.has(phrase.toLowerCase())) return "";
  return /[^aeiou]y$/i.test(phrase) ? "" : "(?:e?s)?";
}

function phrasePattern(phrase) {
  let escaped = escapePattern(phrase).replaceAll("\\ ", "[\\s_-]+");
  if (/[^aeiou]y$/i.test(phrase)) escaped = `${escaped.slice(0, -1)}(?:y|ies)`;
  return new RegExp(`(?:^|[^a-z0-9])${escaped}${pluralTail(phrase)}(?=$|[^a-z0-9])`, "i");
}

/**
 * Stated demand, in the words a product owner uses. The specialist trigger
 * lists hold engineering vocabulary ("throughput", "concurrency"), so "a chat
 * app for 50k users" reached no specialist before 5.10. A phrase counts only
 * when it is not named as the place of a change ("fix the typo in our chat
 * app"), and a user count counts only from 1,000 or with a unit such as k, lakh
 * or million: "our app has 2 users" states no demand.
 */
const USER_COUNT =
  /\b(\d[\d,.]*)\s*(k|m|mn|lakhs?|crores?|millions?|thousands?)?\+?\s+(?:daily\s+|active\s+|monthly\s+|concurrent\s+|paying\s+|registered\s+)?(?:users|people|customers|students|players|sellers|buyers|members|visitors|subscribers|learners)\b/gi;
const STATED_SCALE = Object.freeze([
  /\b(?:millions|lakhs|crores|thousands)\s+of\s+(?:users|people|customers|students|players|visitors|learners)\b/i,
  /\bscal(?:e|ing)\s+(?:up\s+)?to\s+(?:\d|millions?|lakhs?|crores?|thousands?|many|more|lots|a\s+lot)\b/i,
  /\bat\s+scale\b/i,
  /\b(?:traffic\s+spikes?|spikes?\s+in\s+traffic|lots\s+of\s+traffic|heavy\s+traffic|launch\s+day|go(?:es|ing)?\s+viral|product\s+hunt)\b/i,
  /\b(?:getting\s+slow(?:er)?|(?:app|site|website|page|server|api)\s+(?:is|feels|gets)\s+(?:really\s+|very\s+|so\s+)?slow|loads?\s+slowly)\b/i,
  /\b(?:lots\s+of|many|thousands\s+of)\s+concurrent\b/i,
  /\bconcurrent\s+users\b/i,
  /\b(?:students|players|people|users)\s+at\s+once\b/i,
]);
// Kinds of system that need their architecture walked before building. Each
// counts only as the thing being built: a build verb governs it in the same
// clause, and the clause reports no fix, test or cosmetic change.
const LIVE_SYSTEM = Object.freeze([
  /\breal[- ]?time\b/i,
  /\blive\s+(?:chat|feeds?|updates?|scores?|location|tracking|collaboration|cursors?)\b/i,
  /\bupdates?\s+(?:live|instantly|in\s+real[- ]?time)\b/i,
  /\b(?:chat|messaging)\s+apps?\b/i,
  /\bmultiplayer\b/i,
]);
const REMEMBERING_AGENT = Object.freeze([
  /\bagent\s+memory\b/i,
  /\bmemory\s+(?:to|for|in)\s+(?:my|our|the|this)\s+(?:[\w-]+\s+)?(?:agents?|bots?|chatbots?|assistants?|tutors?)\b/i,
  /\blong[- ]running\s+agents?\b/i,
  /\bremembers?\s+(?:what\s+|how\s+|which\s+)?(?:each|every|the|all|its)\s+(?:users?|students?|customers?|players?|person|people|learners?)\b/i,
]);
const SIMULATION = Object.freeze([/\bsimulations?\b/i]);
const BUILD_VERB =
  /\b(?:build|building|create|creating|make|making|add|adding|develop|developing|design|designing|implement|implementing|introduce|introducing|set\s+up|setting\s+up|need|needs|want|wants)\b/i;
// "Players should see each other's moves in real time" asks for a live system
// without a build verb.
const NEED_VERB = /\b(?:should|must|needs?\s+to|has\s+to|have\s+to)\b/i;
// A system named only to describe something else ("make the chat app icon
// bigger", "our live scores widget") is not the thing being built.
const DESCRIBES_NEXT = /^\s+(?:icons?|buttons?|badges?|banners?|logos?|fonts?|colou?rs?|labels?|widgets?|toggles?|screenshots?|lobby)(?![\w-])/i;
/**
 * A routine task named as the object of a verb: "make a fix to the website
 * footer", "create a ticket about the app crash", "create a PR for the app",
 * "develop a test for the app login", "make a screenshot of the website".
 */
const TASK_OBJECT =
  /\b(?:build|create|make|develop|write|open|file|raise|add|do|take)\s+(?:me\s+|us\s+)?(?:a|an|the)\s+(?:quick\s+|small\s+|new\s+)?(?:fix|fixes|ticket|pr|pull\s+request|tests?|release\s+build|screenshot|backup|copy|commit|branch)\b(?=\s+(?:for|to|about|of|on|in|that|which|with)\b|\s*$|[.,;])/i;
const ROUTINE_TASK = /\b(?:tests?\s+for|write\s+tests?|release\s+build)\b/i;
// Words that report a problem with something that exists.
const PROBLEM =
  /\b(?:fix|fixing|bugs?|broken|crash(?:es|ing)?|wrong|misaligned|regression|typo|cut\s+off|overlaps?|not\s+working|(?:does|is)n'?t\s+working)\b/i;
// A symptom in ordinary product language warrants inspecting the failing path.
// The explorer verifies whether that path crosses a dependency boundary.
const RUNTIME_SYMPTOM = /\b(?:(?:go(?:es|ing)?|went|turn(?:s|ed|ing)?|remain(?:s|ed)?|stay(?:s|ed)?)\s+blank|(?:reports?|reported|reporting|complain(?:s|ed|ing)?\s+(?:of|about))\s+(?:that\s+)?(?:intermittent(?:ly)?|occasional(?:ly)?|random(?:ly)?|frequent(?:ly)?)\s+(?:blank|missing|broken|frozen)\s+\w+|(?:keeps?|sometimes|repeatedly|intermittently)\s+(?:crashing|freezing|hanging|crashes|hangs|freezes|times?\s+out)|stops?\s+(?:loading|responding|rendering|updating|working)|performance\s+regression)\b/i;
// The forms owners used in the 6.7 audits that the list above missed: "returns
// an error for every new member", "flashes white", "photos go missing".
const OBSERVED_FAILURE = /\b(?:(?:returns?|returned|returning|gives?|gave|giving|throws?|threw|throwing)\s+(?:(?:an?|the|this|that|some|another|me|us|them)\s+){0,2}(?:[\w-]+\s+){0,2}?errors?|(?:fails?|failed|failing)\s+for\s+(?:every|all|some|new|each|many|most|several)\b(?!\s+reason)|no\s+longer\s+work(?:s|ing)?|stopped\s+(?:loading|responding|rendering|updating|working)|flash(?:es|ing|ed)\s+white|(?:go|goes|going|went|gone)\s+missing)\b/i;
// "Adding the Stripe SDK broke the build": a change that broke a named part of
// the product. "Broke the news" names no part, and "broke the build into two
// steps" divided it.
const BROKE_SOMETHING = /\b(?:broke|(?:has|have|had)\s+broken|(?:is|are|keeps?)\s+breaking|breaks)\s+(?:the|our|my|their|every|all)\s+(?:[\w-]+\s+){0,2}?(?:builds?|apps?|site|website|pages?|screens?|tests?|deploy(?:ment)?s?|pipeline|ci|log-?in|sign-?in|sign-?up|checkout|uploads?|downloads?|exports?|imports?|sync|search|api|server|backend|layout|release|install(?:ation)?|features?|flows?|forms?|gallery|dashboard|editor|player|notifications?)\b(?!\s+(?:into|up|down|apart|in\s+(?:two|half|three))\b)/i;
const SYMPTOM_FORMS = Object.freeze([RUNTIME_SYMPTOM, OBSERVED_FAILURE, BROKE_SOMETHING]);
const VISUAL_STATE_CHANGE = /\b(?:(?:turns?|go(?:es)?|becomes?)\s+(?:white|black|empty)|vanish(?:es)?|disappears?)\b/i;
const OBSERVED_CONDITION = /\b(?:after|when(?:ever)?|while|during|until|sometimes|intermittently|unexpectedly)\b/i;
const CONTENT_REQUEST = /\b(?:replace|edit|rewrite|change|translate|draft|write|summari[sz]e|retell|proofread)\s+(?:(?:an?|the|this|our|that)\s+)?(?:wording|text|copy|tooltip|caption|label|message|story|article|transcript|document)\b/i;

/**
 * What a clause does (6.8). Three readings share the helpers below: whether a
 * request reports a live failure, whether it adopts or changes a dependency,
 * and whether an integration trigger word is evidence.
 *
 * All three are still a word reader. They look at the words beside a word and
 * never at its meaning, so each has look-alikes it gets wrong in both
 * directions: "we fixed the header to the top and it disappears" reads as
 * resolved, "add a charting tool" adopts something and raises nothing, and
 * "do not install the Sentry SDK, upgrade the Slack SDK or add a plugin" is
 * read as two requests after the comma. The lists hold the boundaries the 6.7
 * audits, the plan's review and the code review named. They are not a measure
 * of how often the reader is right, and Jev, when on, adds the design reading
 * only: it does not decide adoption or a symptom.
 *
 * Each part of a request is read on its own (repair round, review finding
 * 16): a copy edit quiets only itself, a typo fix beside a reported failure or
 * a dependency change is not a trivial edit, and a negation covers the verbs
 * joined to the one it stands before.
 */

// Wording inside quotation marks is quoted, not reported or requested. A
// straight single quote opens only after a space or bracket and closes only
// before one, so the apostrophes in "don't" and "users'" are left alone.
const QUOTED = Object.freeze([
  /"[^"\n]{1,400}"/g,
  /“[^”\n]{1,400}”/g,
  /‘[^‘\n]{1,400}?’(?=$|[\s.,;:!?)\]])/g,
  /`[^`\n]{1,400}`/g,
  /(?<=^|[\s(\[:,])'[^\n]{1,400}?'(?=$|[\s.,;:!?)\]])/g,
]);
const withoutQuotes = (text) =>
  QUOTED.reduce((current, pattern) => current.replace(pattern, " "), String(text ?? ""));

// Sentences end at a full stop followed by a space, so "package.json" and
// "2.14.4" stay whole. A sentence can hold two requests ("rewrite the readme
// and install the sdk"), so it is cut again where a comma or a joining word is
// followed by a verb that starts a request.
// Runs of blanks of every kind (a no-break space is one too) are folded to one
// space first: a pattern that starts with "\s+" would otherwise rescan a long
// blank run from every position in it.
const sentencesOf = (text) =>
  String(text ?? "").toLowerCase().replace(/[^\S\n]+/g, " ").split(/[;!?\n]+|\.(?=\s|$)/);
const REQUEST_VERB =
  "(?:proofread|translate|summari[sz]e|explain|list|label|polish|reword|rephrase|describe|write|rewrite|draft|make|create|build|add|install|adopt|integrate|connect|switch|upgrade|migrate|set\\s+up|hook\\s+up|wire\\s+up|bump|downgrade|use|fix|update|change|check|test|tell|show)";
const REQUEST_VERB_AT = new RegExp(`${REQUEST_VERB}\\b`, "y");
// A part can end at a comma or at one of the joining words. The lead-in words
// may stand between the break and the verb: ", and then please fix".
const JOINING = new Set(["and", "then", "but", "also", "plus"]);
const LEAD_IN = new Set(["and", "then", "also", "please", "but", "just", "now"]);
const PART_TOKEN = /,|[^\s,]+/g;
const isBlank = (character) => character !== undefined && /\s/.test(character);

/**
 * The parts of a sentence, cut in one pass from left to right. Each part has
 * its text, where it starts in the sentence and the words that joined it to
 * the part before (a comma, a joining word and any lead-in words).
 *
 * Until the repair round this was one pattern split, which tried the lead-in
 * words again from every joining word in a run of them, so a long run took
 * time in proportion to the square of its length. Here a run that leads to no
 * verb is passed over once: every break inside it would reach the same word.
 */
function partsOf(sentence) {
  const words = [];
  const starts = [];
  for (const token of sentence.matchAll(PART_TOKEN)) {
    words.push(token[0]);
    starts.push(token.index);
  }
  const parts = [];
  let partStart = 0;
  let joinedBy = [];
  let index = 0;
  while (index < words.length) {
    const comma = words[index] === ",";
    // A joining word breaks a part only after a blank: "x,and fix" breaks at the comma.
    if (!comma && !(JOINING.has(words[index]) && isBlank(sentence[starts[index] - 1]))) {
      index += 1;
      continue;
    }
    let next = index + 1;
    while (next < words.length && LEAD_IN.has(words[next]) && isBlank(sentence[starts[next] + words[next].length])) next += 1;
    REQUEST_VERB_AT.lastIndex = starts[next] ?? sentence.length;
    if (next < words.length && REQUEST_VERB_AT.test(sentence)) {
      let end = starts[index];
      if (!comma) while (end > 0 && isBlank(sentence[end - 1])) end -= 1;
      parts.push({ text: sentence.slice(partStart, end), start: partStart, joinedBy });
      partStart = starts[next];
      joinedBy = words.slice(index, next);
      index = next + 1;
    } else {
      // No verb follows this run, so no break inside it can end a part either.
      index = next;
    }
  }
  parts.push({ text: sentence.slice(partStart), start: partStart, joinedBy });
  return parts;
}
/** Exposed only so a test can compare the single pass with the pattern split it replaced. */
export const partsOfForTest = (sentence) => partsOf(String(sentence)).map((part) => part.text);

// Words that end the phrase a verb governs. "Add a button that opens the
// plugin directory" adds a button; the plugin belongs to another phrase.
const PHRASE_END = new Set([
  "that", "which", "who", "whose", "where", "when", "whenever", "while", "if", "so", "because", "and", "or", "but",
  "for", "in", "on", "at", "with", "from", "into", "onto", "about", "of", "by", "as", "than", "to", "via", "through",
  "using", "after", "before", "until", "since",
]);
const bare = (word) => word.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
// How far a reading looks around a word. A megabyte prompt with no
// punctuation is one clause, so every look is bounded.
const NEARBY = 200;

/**
 * The nearest object a verb governs: at most `maxGap` words after the verb,
 * none of which ends the phrase (apart from those in `through`), up to a word
 * where `objectAt` matches and `accept` agrees. Returns the match, the words
 * in between and the word after, or null.
 */
function governedObject(after, objectAt, { maxGap = 6, through = null, accept = () => true } = {}) {
  // A word starts at a letter or digit, so an opening bracket is skipped.
  const words = [...after.slice(0, NEARBY).matchAll(/[a-z0-9@]\S*/g)];
  for (let index = 0; index < words.length && index <= maxGap; index += 1) {
    objectAt.lastIndex = words[index].index;
    const object = objectAt.exec(after);
    if (object) {
      const rest = after.slice(object.index + object[0].length, object.index + object[0].length + NEARBY);
      const found = { object, gap: words.slice(0, index).map((word) => bare(word[0])), next: bare(rest.match(/\S+/)?.[0] ?? "") };
      if (accept(found)) return found;
    }
    const word = bare(words[index][0]);
    if (PHRASE_END.has(word) && !through?.has(word)) return null;
    // A comma or colon after the word ends the phrase too.
    if (/[,:]$/.test(words[index][0])) return null;
  }
  return null;
}

/**
 * A content request asks for words about a thing, not a change to it:
 * "proofread the plugin directory listing", "write a blog post about the
 * SDK", "make a list of SDK examples", "add an FAQ entry about the error".
 * Some verbs are content on their own. The rest (write, make, add and so on)
 * are content only when a piece of writing is their object.
 */
const POLITE =
  "(?:(?:please|kindly|can\\s+you|could\\s+you|would\\s+you|will\\s+you|i\\s+(?:want|need)\\s+you\\s+to|i'd\\s+like\\s+you\\s+to|i\\s+would\\s+like\\s+you\\s+to|we\\s+need\\s+to|let'?s|help\\s+me(?:\\s+to)?|also|then|and|now|first|next|finally|just)[,\\s]+)*";
const CONTENT_VERB = new RegExp(
  `^\\s*${POLITE}(?:proofread|translate|summari[sz]e|explain|list|label|polish|reword|rephrase|describe)\\b`,
);
const WRITING_VERB =
  /\b(?:write|rewrite|draft|edit|update|change|replace|make|create|add|prepare|compose|put\s+together|send|post|publish|set|fix|correct)\b/g;
const WRITING_AT =
  /(?:blog\s+posts?|posts?|articles?|essays?|guides?|tutorials?|e-?mails?|newsletters?|notes?|memos?|letters?|announcements?|faqs?|release\s+notes?|changelog|summar(?:y|ies)|lists?|glossar(?:y|ies)|entr(?:y|ies)|help\s+(?:text|articles?|pages?)|headings?|headlines?|captions?|tooltips?|labels?|wording|text|copy|paragraphs?|sentences?|taglines?|descriptions?|stor(?:y|ies)|transcripts?|documents?|docs|documentation|slides?|decks?|presentations?|listings?|translations?|messages?|tweets?|typos?|spelling|grammar)(?![\w-])/y;
// The piece of writing has to head its phrase: "the docs panel plugin" and "a
// description field" name other things.
const HEADS_PHRASE = ({ next }) =>
  next === "" || PHRASE_END.has(next) || ["saying", "explaining", "describing", "covering"].includes(next);

function isContentPart(part) {
  if (CONTENT_VERB.test(part) || CONTENT_REQUEST.test(part)) return true;
  for (const verb of part.matchAll(WRITING_VERB)) {
    if (governedObject(part.slice(verb.index + verb[0].length), WRITING_AT, { maxGap: 5, accept: HEADS_PHRASE })) return true;
  }
  return false;
}

/**
 * The request read once: each sentence outside quotation marks, with its parts
 * (each marked as a content request or not), the text of the parts that ask
 * for work, and whether any part asks for copy.
 */
function readSentences(text) {
  return sentencesOf(withoutQuotes(text)).map((sentence) => {
    const parts = partsOf(sentence).map((part) => ({ ...part, content: isContentPart(part.text) }));
    const work = parts.filter((part) => !part.content).map((part) => part.text);
    return { sentence, parts, work, asksForCopy: work.length < parts.length };
  });
}

// "Use the existing SDK to sort the list" names the tool for the job. Nothing
// about the SDK changes, so the word is a mention there, not evidence.
const USE_VERB = /\b(?:use|uses|using)\b/g;
function useGoverns(before) {
  let last = null;
  for (const match of before.matchAll(USE_VERB)) last = match;
  if (!last) return false;
  const gap = before.slice(last.index + last[0].length).split(/\s+/).map(bare).filter(Boolean);
  return gap.length <= 4 && !gap.some((word) => PHRASE_END.has(word));
}

/**
 * Whether a trigger of a clause-filtered specialist is evidence: it appears in
 * a part of the request that asks for work, and "use" alone does not govern it.
 * `workText` holds those parts one per line, so the text is read once per term.
 */
function isWorkedOn(term, workText) {
  for (const match of workText.matchAll(globalOf(phrasePattern(term)))) {
    const nearby = workText.slice(Math.max(0, match.index + 1 - NEARBY), match.index + 1);
    if (!useGoverns(nearby.slice(nearby.lastIndexOf("\n") + 1))) return true;
  }
  return false;
}

// A failure that is over, wanted, hypothetical or about an office machine is
// not a live report.
// "The header is fixed at the top" is pinned there, not repaired: a place or a
// measure straight after the word. "Fixed on Friday", "fixed in the last
// release" and "fixed at the weekend" name no place on the screen.
const FIXED =
  "fixed(?!\\s+(?:(?:at|to|on|in|along|across|above|below)\\s+(?:the\\s+|its\\s+|a\\s+|that\\s+|this\\s+)?(?:very\\s+)?(?:top|bottom|left|right|sides?|edges?|corners?|cent(?:re|er)|middle|place|position|spot|viewport|window)|(?:position|width|height|size))\\b)";
const RESOLVED = new RegExp(
  `\\b(?:(?:we|i|they|he|she|team|someone|somebody)\\s+(?:have\\s+|has\\s+|had\\s+|'ve\\s+)?(?:already\\s+|just\\s+|now\\s+|since\\s+)?(?:${FIXED}|resolved|patched|repaired)|(?:was|were|is|are|been|got|gets)\\s+(?:now\\s+|already\\s+|since\\s+|finally\\s+)?(?:${FIXED}|resolved|patched|repaired|restored)|(?:now|already)\\s+(?:${FIXED}|resolved)|resolved|works?\\s+again|working\\s+again)\\b`,
);
// "We fixed the cache last week but photos still go missing" is live.
const STILL_LIVE = /\b(?:still|again|but|yet|however|anyway|came\s+back|and\s+now)\b/;
function isResolved(sentence) {
  const resolved = RESOLVED.exec(sentence);
  return Boolean(resolved) && !STILL_LIVE.test(sentence.slice(resolved.index + resolved[0].length));
}
// "The export stopped working last week. We fixed it on Friday."
const followedByItsFix = (next) =>
  typeof next === "string"
  && /^\s*(?:and\s+)?(?:we|i|they|it|this|that|the\s+team|the\s+(?:bug|issue|problem|fix))\b/.test(next)
  && isResolved(next);

const FEW_ADVERBS = "(?:(?:always|never|only|then|also|still|just|ever|simply|now|not)\\s+){0,2}";
// Intended behaviour: a modal, an instruction or a purpose directly governs
// the failure verb ("should return an error when", "make the importer throw an
// error", "to return an error"). "Started to", "seems to", "proceeds to" and
// the like report what happened.
const INTENDED_BEFORE = new RegExp(
  "(?:"
    + "\\b(?:should|must|shall|ought\\s+to|needs?\\s+to|ha(?:s|ve)\\s+to|supposed\\s+to|expected\\s+to|meant\\s+to|designed\\s+to)(?:n't)?\\s+"
    + "|(?:^\\s*|[,:]\\s*|\\b(?:please|and|then|you|to)\\s+)make\\s+(?:[\\w'’-]+\\s+){1,4}?"
    + "|\\b(?:make\\s+sure|ensure|ensures|so\\s+that)\\s+(?:that\\s+)?(?:[\\w'’-]+\\s+){1,4}?"
    + "|\\b(?:want|wants|expect|expects)\\s+(?:[\\w'’-]+\\s+){1,4}?to\\s+"
    + "|(?<!\\b(?:start|starts|started|starting|began|begin|begins|begun|beginning|continue|continues|continued|continuing|tend|tends|tended|seem|seems|seemed|appear|appears|appeared|proceed|proceeds|proceeded|happen|happens|happened|keeps)\\s)\\bto\\s+"
  + ")" + FEW_ADVERBS + "$",
);
// A conditional or future failure: "if the sync ever stops working", "should
// it ever fail", "when the upload returns an error, show a retry button". A
// "when" clause counts only when an instruction follows; "when the app stops
// responding I have to restart" is a report.
const IF_BEFORE = /\b(?:if|in\s+case|unless)\s+(?:[\w'’-]+\s+){1,4}?(?:ever\s+|then\s+|somehow\s+|also\s+)?$/;
const EVER_BEFORE = /\bever\s+$/;
const WHEN_BEFORE = /\b(?:when(?:ever)?|once|as\s+soon\s+as|every\s+time)\s+(?:[\w'’-]+\s+){1,4}?$/;
const INSTRUCTION_AFTER =
  /^[^.]{0,80}?(?:,|\bthen\b)\s*(?:please\s+)?(?:(?:we|it|the\s+[\w-]+)\s+)?(?:show|display|retry|log|send|tell|notify|redirect|fall\s+back|offer|let|give|should|must|needs?\s+to|i\s+want|we\s+want)\b/;
// "If the page stops loading I have to refresh" describes what happens now: a
// person, then what they are left to do about it each time. "If the export
// fails for some customers we need to notify them" asks for behaviour, and
// "ever" keeps any case hypothetical.
const COPING_AFTER =
  /^[^.,;:]{0,60}?,?\s*(?:then\s+)?\b(?:i|we|they|he|she|users?|customers?|people|members?|everyone|staff|students?|players?|visitors?)\s+(?:always\s+|usually\s+|often\s+|then\s+|just\s+|all\s+)?(?:ha(?:ve|s|d)\s+to|need(?:s|ed)?\s+to|must|ends?\s+up|ended\s+up|keeps?\s+having\s+to)\s+(?:manually\s+|completely\s+|having\s+to\s+|force[- ])?(?:refresh|reload|restart|reopen|re-open|relaunch|reboot|reinstall|re-install|log\s+(?:back\s+)?(?:out|in)|sign\s+(?:back\s+)?(?:out|in)|close|quit|kill|wait|start\s+(?:over|again|from\s+scratch)|go\s+back|try\s+again|do\s+it\s+(?:all\s+)?again|re-?enter|re-?upload|re-?type|redo)(?:ing)?\b/;
const isConditional = (before, after) =>
  EVER_BEFORE.test(before)
  || (IF_BEFORE.test(before) && !COPING_AFTER.test(after))
  || (WHEN_BEFORE.test(before) && INSTRUCTION_AFTER.test(after));
// Office and household machines, as the subject of the failure: at most three
// words sit between the machine and the failure verb. "The label printer
// integration stopped working" is software, so a software word straight after
// rules the machine out.
const PHYSICAL_SUBJECT =
  /\b(?:printers?|photocopiers?|copiers?|projectors?|microwaves?|kettles?|fridges?|refrigerators?|freezers?|coffee\s+machines?|vending\s+machines?|washing\s+machines?|dishwashers?|air\s+condition(?:er|ing)s?|heaters?|thermostats?|lifts?|elevators?|escalators?|doorbells?|intercoms?|televisions?|tvs?|shredders?|laminators?|fax(?:\s+machines?)?|water\s+coolers?|light\s+bulbs?|toasters?|ovens?|boilers?)(?!\s+(?:apps?|pages?|screens?|features?|integrations?|drivers?|queues?|apis?|sdks?|plugins?|setup|settings?|services?|modules?|views?|tabs?|icons?|buttons?|dialogs?|previews?|jobs?|support|connections?|status)\b)(?:\s+[\w'’-]+){0,3}\s*$/;

// Words that make what follows the subject of some writing, in a part that is
// not itself a content request: "add a line saying the page stops loading",
// "tell customers the gallery no longer goes blank", "a section about what to
// do when the app keeps crashing". "The About page" is a place, not a subject.
const REPORTED_BEFORE =
  /\b(?:say(?:s|ing)?|said|stat(?:es|ing)|read(?:s|ing)|explain(?:s|ing)?|mention(?:s|ing)?|announc(?:e|es|ing)|tell(?:s|ing)?|told|inform(?:s|ing)?|warn(?:s|ing)?|about(?!\s+(?:us\s+)?(?:pages?|screens?|sections?|tabs?|links?|menu|us)\b))\b/;

// A clause of its own inside a part that asks for copy: a comma or a joining
// word, a subject of a few words, then the failure. "Proofread the FAQ and the
// gallery keeps freezing" asks for one thing and reports another.
const OWN_CLAUSE_BEFORE = /(?:,|\s(?:and|but|also|plus|so))\s+(?:[\w'’-]+\s+){1,5}$/;
// A word that makes what follows part of what the copy is about: "list the
// screens where the app keeps crashing and the gallery goes blank".
const SUBORDINATE_BEFORE = /\b(?:that|which|who|where|when|whenever|while|if|why|how|what|whether|because|unless|until)\b/;

/**
 * Whether the wording at `at` is a report in a sentence that also asks for
 * copy. Nothing before it in its part may make it the subject of some writing.
 * In a part that asks for work that is enough. In the part that asks for copy
 * it also needs a clause of its own; otherwise that part stays quiet whatever
 * the copy says: an FAQ entry, a release email, a label.
 */
function reportedBesideCopy(parts, sentence, at) {
  // The last part that starts at or before `at`, by halving: a sentence can hold thousands of parts.
  let low = 0;
  let high = parts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (parts[middle].start <= at) low = middle;
    else high = middle - 1;
  }
  const part = parts[low];
  if (!part || part.start > at) return false;
  const before = sentence.slice(Math.max(part.start, at - NEARBY), at);
  if (REPORTED_BEFORE.test(before)) return false;
  if (!part.content) return true;
  // Everything from the start of the part has to be in view to rule the copy out.
  return at - part.start <= NEARBY && OWN_CLAUSE_BEFORE.test(before) && !SUBORDINATE_BEFORE.test(before);
}

function reportsRuntimeSymptom(sentences) {
  return sentences.some(({ sentence, parts, asksForCopy }, index) => {
    if (isResolved(sentence) || followedByItsFix(sentences[index + 1]?.sentence)) return false;
    // Until the repair round one copy request quieted its whole sentence, so
    // "proofread the FAQ and fix the gallery that keeps freezing" lost the
    // failure. Now the copy part quiets only itself.
    const reported = asksForCopy ? (at) => reportedBesideCopy(parts, sentence, at) : () => true;
    for (const form of SYMPTOM_FORMS) {
      for (const match of sentence.matchAll(globalOf(form))) {
        if (!reported(match.index)) continue;
        const end = match.index + match[0].length;
        const before = sentence.slice(Math.max(0, match.index - NEARBY), match.index);
        if (INTENDED_BEFORE.test(before) || PHYSICAL_SUBJECT.test(before)) continue;
        if (isConditional(before, sentence.slice(end, end + NEARBY))) continue;
        return true;
      }
    }
    let change = null;
    for (const match of sentence.matchAll(globalOf(VISUAL_STATE_CHANGE))) {
      if (reported(match.index)) {
        change = match;
        break;
      }
    }
    if (!change || !OBSERVED_CONDITION.test(sentence)) return false;
    // An intended transition ("make the panel disappear when closed") is a
    // feature. A transition the owner observed is worth diagnosing.
    return !/\b(?:make|should|must|want)\b[^.!?;]{0,80}$/.test(sentence.slice(0, change.index));
  });
}

/**
 * Dependency adoption (6.8): a request that adds or changes a dependency, a
 * version or a connection. An adoption verb has to govern an integration
 * object in a part of the request that asks for work.
 *
 * - Change verbs: add, install, adopt, integrate, connect, switch to, upgrade,
 *   migrate to, set up, and five that mean the same (hook up, wire up for
 *   connect; bump, downgrade for a version change; move to for switch to).
 * - Update counts only with the version it goes to: "update the Expo SDK to
 *   54", "update the dependencies to the latest". "Update the SDK docs" and
 *   "update the webhook to 3 retries" change no version.
 * - Make, build and create count only when the object is itself an integration
 *   artefact: an MCP app or server, a connector, a plugin, a webhook, an API or
 *   SDK client. "Make a welcome package" builds no integration.
 * - "Use" alone never counts.
 * - Library, package and dependency are everyday words too. After add, connect,
 *   set up or move to they count only with a software cue in the same part
 *   ("the lodash package from npm"); after install, upgrade and the other
 *   change verbs they count unless an everyday word sits beside them ("the
 *   premium package").
 * - Install also counts with a package named by its package name straight
 *   after it: "install react-query", "install @tanstack/react-query".
 * - A negation, a question or a condition before one verb covers the verbs
 *   joined to it by "or" or "nor", and a list of verbs that share one object:
 *   "do not install the Sentry SDK or upgrade the Slack SDK", "do not install,
 *   upgrade or add any SDK".
 */
const ADOPTION_VERB =
  /\b(?:(add(?:ing)?|connect(?:ing)?|set(?:ting)?\s+up|hook(?:ing)?\s+up|wir(?:e|ing)\s+up|mov(?:e|ing)\s+(?:over\s+)?to)|(install(?:ing)?|adopt(?:ing)?|integrat(?:e|ing)|switch(?:ing)?\s+(?:over\s+)?to|upgrad(?:e|ing)|migrat(?:e|ing)\s+(?:over\s+)?to|bump(?:ing)?|downgrad(?:e|ing))|(mak(?:e|ing)|build(?:ing)?|creat(?:e|ing))|(updat(?:e|ing)))\b/g;
// Group 1 is an integration artefact, group 2 another software-only object,
// group 3 a word with an everyday sense. "package.json" is a filename.
const INTEGRATION_OBJECT_AT =
  /(?:(mcp\s+(?:apps?|servers?|connectors?)|connectors?|plug-?ins?|webhooks?|(?:api|sdk)\s+clients?)|(sdks?|oauth\s+apps?)|(librar(?:y|ies)|packages?|dependenc(?:y|ies)))(?![\w.-]*\w)/y;
// "Connect the page to the calendar plugin", "upgrade expo to sdk 54".
const THROUGH = Object.freeze({
  connect: new Set(["to", "with", "into"]),
  version: new Set(["to"]),
});
// The object names something else when one of these follows it: "the plugin
// directory", "the library opening hours", "the SDK docs".
const NAMES_SOMETHING_ELSE = new Set([
  "page", "pages", "screen", "screens", "setting", "settings", "list", "directory", "listing", "doc", "docs",
  "documentation", "glossary", "help", "guide", "icon", "logo", "name", "title", "description", "heading", "label",
  "text", "copy", "example", "examples", "test", "tests", "tab", "menu", "section", "banner", "card", "cards", "photo",
  "picture", "image", "hour", "hours", "opening", "book", "books", "building", "staff", "fines", "membership",
  "tracking", "deal", "holiday", "tour", "injection",
]);
const EVERYDAY_BEFORE = Object.freeze({
  package: /^(?:welcome|care|gift|pay|salary|compensation|benefits?|severance|holiday|travel|tour|vacation|premium|basic|starter|pro|pricing|price|subscription|membership|onboarding|sponsorship|training|support|service|insurance|press|media|info|information|orientation|hospitality|wedding|party|meal|food|aid|relief|rescue)$/,
  librar: /^(?:public|school|city|town|local|college|university|campus|village|county|municipal|community|children's|lending|toy|branch)$/,
  dependenc: /^(?:task|schedule|milestone|team|cross-team)$/,
  connector: /^(?:hdmi|usb|usb-c|power|cable|audio|video|electrical|pipe|hose|wall|ethernet|battery|charging|vga|dvi|displayport|lightning|plug|pin)$/,
});
const everydaySense = (objectText, wordBefore) =>
  Object.entries(EVERYDAY_BEFORE).some(([stem, pattern]) => objectText.startsWith(stem) && pattern.test(wordBefore));
const SOFTWARE_CUE =
  /\b(?:npm|pnpm|yarn|pip|pypi|conda|cargo|composer|nuget|maven|gradle|cocoapods|homebrew|lockfile|node_modules|package\.json|requirements\.txt|pyproject|gemfile|go\.mod|monorepo|semver|open[- ]source|third[- ]party|project-local|javascript|typescript|node\.?js|python|kotlin|flutter|golang|php|version\s+\d|v\d+(?:\.\d+)+|(?:charting|chart|date|time|ui|component|pdf|auth|logging|testing|http|orm|markdown|animation|validation|parsing|crypto|i18n|maps?|analytics|csv|json|xml|client|helper|utility)\s+librar(?:y|ies))\b/;
// Not a request to adopt: negated, a question about how, something already
// done, or a condition.
const NOT_ADOPTING_BEFORE = new RegExp(
  "(?:"
    + "\\b(?:don'?t|do\\s+not|does\\s+not|doesn'?t|never|without|not|no\\s+need\\s+to|avoid|instead\\s+of|rather\\s+than|can'?t|cannot|won'?t|shouldn'?t|should\\s+not|must\\s+not|mustn'?t)\\s+(?:[\\w'’-]+\\s+){0,2}"
    + "|\\bhow\\s+(?:to|do\\s+(?:i|we|you)|does\\s+[\\w'’-]+|can\\s+(?:i|we|you)|should\\s+(?:i|we))\\s+(?:[\\w'’-]+\\s+){0,2}"
    + "|\\b(?:did|didn'?t)\\s+(?:[\\w'’-]+\\s+){1,3}"
    + "|\\b(?:if|in\\s+case|unless)\\s+(?:[\\w'’-]+\\s+){1,4}"
  + ")$",
);

// The verb before is joined to this one: "... or upgrade", "... nor to install".
const JOINED_BY_OR = /\s(?:or|nor)\s+(?:(?:to|even|ever|also|just)\s+)?$/;
// The version an update goes to, straight after its object: "to 54", "from 14
// to the latest version", "to v5 before the release", or the number alone in
// "update expo to sdk 54". The number has to end its phrase: "to 3 retries"
// counts something else.
const VERSION_TARGET =
  /^\s*(?:versions?\s+)?(?:(?:from\s+\S+\s+)?(?:up\s+)?to\s+(?:the\s+|its\s+)?(?:(?:(?:very\s+)?(?:latest|newest)|current|new(?:er|est)?\s+(?:versions?|releases?))\b|(?:(?:version|release|sdk)\s+)?v?\d+(?:\.\d+)*(?:\.x)?(?![\w.])\s*([a-z'-]*))|v?\d+(?:\.\d+)*(?:\.x)?(?![\w.])\s*([a-z'-]*))/;
const namesVersionTarget = (after) => {
  const target = VERSION_TARGET.exec(after);
  if (!target) return false;
  const next = target[1] ?? target[2];
  return next === undefined || next === "" || PHRASE_END.has(next);
};
// A package named by its package name: a scope ("@tanstack/query"), lower-case
// words joined by a hyphen or a slash ("react-query", "expo/skills"), or a
// name ending in .js or .io ("socket.io"), with nothing after it in its
// phrase. A file name is not one ("install Setup.command"). Household things
// are written the same way ("wall-mounted shelves", "a walk-in shower"), so
// the name has to follow the verb with no article and head the phrase, and the
// commonest everyday names of that shape are listed.
const PACKAGE_NAME_AFTER =
  /^\s+(@[a-z0-9][\w.-]*\/[a-z0-9][\w.-]*|[a-z][a-z0-9]*(?:[-\/][a-z0-9]+)+(?:\.(?:js|io))?|[a-z][a-z0-9]*\.(?:js|io))(?:@[\w.^~-]+)?(?![\w@\/-]|\.\w)\s*([a-z'-]*)/;
const EVERYDAY_NAME =
  /^(?:wi-fi|anti-virus|air-con(?:ditioning|ditioners?)?|double-glazing|built-ins?|e-mail|e-commerce|sat-nav|set-top|cat-flaps?|add-ons?|start-up|back-ups?|follow-ups?|real-time|sign-ins?|sign-ups?|log-ins?|check-ins?|opt-ins?|drop-downs?|pop-ups?|v\d.*)$/;
function namesPackage(after) {
  const named = PACKAGE_NAME_AFTER.exec(after.slice(0, NEARBY));
  if (!named || EVERYDAY_NAME.test(named[1])) return false;
  return named[2] === "" || PHRASE_END.has(named[2]);
}

/**
 * Whether a part of the request adopts or changes a dependency. `covered` says
 * the part before ended in a verb under a negation with no object of its own
 * ("do not install, upgrade or add any SDK"), so the verb this part opens with
 * is under it too. Returns whether the part adopts, and whether it ends the
 * same way for the part after it.
 */
function readAdoption(part, covered = false) {
  // The software cue is looked for once per part, however many verbs ask.
  let cue = null;
  const hasCue = () => (cue ??= SOFTWARE_CUE.test(part));
  let previous = null;
  for (const verb of part.matchAll(ADOPTION_VERB)) {
    const [, weakChange, , make, update] = verb;
    const end = verb.index + verb[0].length;
    const notAdopting = NOT_ADOPTING_BEFORE.test(part.slice(Math.max(0, verb.index - NEARBY), verb.index))
      || (previous === null && covered && !/\S/.test(part.slice(0, verb.index)))
      || (previous?.notAdopting === true && JOINED_BY_OR.test(part.slice(Math.max(previous.end, verb.index - NEARBY), verb.index)));
    previous = { end, notAdopting };
    if (notAdopting) continue;
    const after = part.slice(end);
    const through = make ? null
      : /^(?:connect|integrat|hook|wir)/.test(verb[0]) ? THROUGH.connect
        : /^(?:upgrad|bump|downgrad|updat)/.test(verb[0]) ? THROUGH.version : null;
    const found = governedObject(after, INTEGRATION_OBJECT_AT, {
      through,
      // "The plugin page" is a page; keep looking past it.
      accept: ({ next }) => !NAMES_SOMETHING_ELSE.has(next),
    });
    if (!found) {
      if (/^install/.test(verb[0]) && namesPackage(after)) return { adopts: true, open: false };
      continue;
    }
    const [objectText, artefact, , everydayWord] = found.object;
    if (everydaySense(objectText, found.gap.at(-1) ?? "")) continue;
    if (make && !artefact) continue;
    if (weakChange && everydayWord && !hasCue()) continue;
    if (update && !namesVersionTarget(after.slice(found.object.index + objectText.length, found.object.index + objectText.length + NEARBY))) continue;
    return { adopts: true, open: false };
  }
  // "Do not install" ends at its verb: the object is shared with the verbs after it.
  return { adopts: false, open: previous?.notAdopting === true && !/\S/.test(part.slice(previous.end)) };
}

// A list of verbs sharing one object is joined by commas and "and": "install,
// upgrade and add". "But", "then" and the rest turn to something else.
const LISTS_VERBS = new Set([",", "and"]);

function adoptsDependency(sentences) {
  for (const { parts } of sentences) {
    let open = false;
    for (const part of parts) {
      if (part.content) {
        open = false;
        continue;
      }
      const read = readAdoption(part.text, open && part.joinedBy.every((word) => LISTS_VERBS.has(word)));
      if (read.adopts) return true;
      open = read.open;
    }
  }
  return false;
}

// A new thing being built: a build verb followed by "a" or "an". Its name may
// hold a problem word ("a bug tracker", "a crash reporting dashboard").
const NEW_THING =
  /\b(?:build|create|make|develop|design|start|set\s+up)\s+(?:me\s+|us\s+)?(?:a|an)\s+(?!(?:quick\s+|small\s+)?(?:fix|fixes)\b)/i;
/**
 * A screen element a customer uses is the thing being changed in "add a filter
 * to the orders page", even though the page is only where it goes. Before 5.10
 * such a change reached no product specialist, so nobody asked what the empty
 * list shows or which sort comes first. An element aimed at something on the
 * server ("a filter to the orders API", "a sort option to the search endpoint")
 * stays out.
 */
const SCREEN_ELEMENT =
  /\b(?:add|adding|show|showing|reorder|reordering|change|changing|redesign|redesigning)\b[^.]{0,30}?\b(?:filters?|search\s+(?:box|bar|field)e?s?|sort(?:ing)?\s+options?|empty\s+states?|forms?|onboarding\s+steps?|tabs?)\b([^.]{0,30})/gi;
const SERVER_SIDE_TARGET =
  /\b(?:apis?|endpoints?|quer(?:y|ies)|database|db|sql|backend|server|logs?|cli|scripts?|jobs?|webhooks?)\b/i;

function changesScreenElement(text) {
  for (const match of text.matchAll(SCREEN_ELEMENT)) {
    // "Change the filter label" edits wording, not the filter.
    if (/^\s+(?:labels?|text|copy|wording)\b/i.test(match[1] ?? "")) continue;
    if (!SERVER_SIDE_TARGET.test(match[1] ?? "")) return true;
  }
  return false;
}

const NAMED_AS_PLACE =
  /(?:^|\s)(?:on|in|at|inside|within|into)\s+(?:the|this|that|our|my|your|its|their)\s*$/i;
const NAMED_AS_PLACE_INSIDE =
  /\s(?:on|in|at|inside|within|into)\s+(?:the|this|that|our|my|your|its|their)\s*$/i;
// Only the words straight before `index` can name it as a place, so only they
// are read: reading from the start of the clause for every match took time in
// proportion to the square of a long clause.
function namedAsPlace(text, index) {
  const from = Math.max(0, index - NEARBY);
  return (from > 0 ? NAMED_AS_PLACE_INSIDE : NAMED_AS_PLACE).test(text.slice(from, index));
}
/** Where the first match of `pattern` in `text` ends, or Infinity. A match lies before a later word exactly when the first one does. */
const firstEnd = (pattern, text) => {
  const match = pattern.exec(text);
  return match ? match.index + match[0].length : Infinity;
};

const clausesOf = (text) => String(text ?? "").toLowerCase().split(/[.;!?\n]+/);
// The global form of a pattern, made once per pattern: a request of many short
// sentences asked for the same few thousands of times. It is only ever handed
// to matchAll, which works on its own copy, so the shared one keeps no position.
const GLOBAL_FORMS = new WeakMap();
function globalOf(pattern) {
  let global = GLOBAL_FORMS.get(pattern);
  if (!global) {
    global = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
    GLOBAL_FORMS.set(pattern, global);
  }
  return global;
}

/**
 * True when the request reports a problem with something that exists, or names
 * a routine developer task, rather than asking for something new.
 */
export function readsAsFixOrTask(description) {
  const text = String(description ?? "");
  if (TASK_OBJECT.test(text)) return true;
  // "Build a typing test for school kids" builds a product; "tests for the
  // payment webhook" is a developer task.
  return clausesOf(text).some((clause) =>
    (ROUTINE_TASK.test(clause) || PROBLEM.test(clause)) && !NEW_THING.test(clause));
}

/**
 * True when a phrase is the thing being built: a build verb governs it with no
 * definite word in between, or, for something that must update live, a need
 * verb comes before it. A clause that reports a problem never counts.
 */
function builtInClause(text, patterns, { needVerb = false } = {}) {
  for (const clause of clausesOf(text)) {
    if (PROBLEM.test(clause) && !NEW_THING.test(clause)) continue;
    if (TASK_OBJECT.test(clause)) continue;
    // Where the first build verb and the first need verb end, found once per clause.
    let built = null;
    let needed = null;
    for (const pattern of patterns) {
      for (const match of clause.matchAll(globalOf(pattern))) {
        if (namedAsPlace(clause, match.index)) continue;
        if (DESCRIBES_NEXT.test(clause.slice(match.index + match[0].length))) continue;
        if ((built ??= firstEnd(BUILD_VERB, clause)) <= match.index) return true;
        if (needVerb && (needed ??= firstEnd(NEED_VERB, clause)) <= match.index) return true;
      }
    }
  }
  return false;
}

// Cosmetic objects that a demand phrase can only describe: "a Product Hunt
// badge", "the launch day banner colour".
const COSMETIC_AFTER = /^\s+(?:badges?|banners?|buttons?|logos?|icons?|links?|colou?rs?|fonts?|labels?|text)\b/i;

function statesDemand(text) {
  for (const clause of clausesOf(text)) {
    if (PROBLEM.test(clause) && !NEW_THING.test(clause)) continue;
    for (const match of clause.matchAll(USER_COUNT)) {
      if (namedAsPlace(clause, match.index)) continue;
      if (COSMETIC_AFTER.test(clause.slice(match.index + match[0].length))) continue;
      const value = Number.parseFloat(match[1].replace(/,/g, ""));
      if (match[2] || value >= 1000) return true;
    }
    for (const pattern of STATED_SCALE) {
      for (const match of clause.matchAll(globalOf(pattern))) {
        if (namedAsPlace(clause, match.index)) continue;
        if (COSMETIC_AFTER.test(clause.slice(match.index + match[0].length))) continue;
        // "200 students at once" is concurrency; "3 students at once in the grid" is a layout.
        const count = clause.slice(Math.max(0, match.index - NEARBY), match.index).match(/(\d[\d,]*)\s*$/);
        if (count && Number.parseInt(count[1].replace(/,/g, ""), 10) < 100) continue;
        return true;
      }
    }
  }
  return false;
}

/**
 * Whether a request names a kind of system that needs its architecture walked
 * before building: something that updates live, an agent that remembers people,
 * or a simulation, each as the thing being built.
 */
export function namesNewKindOfSystem(description) {
  return builtInClause(description, LIVE_SYSTEM, { needVerb: true })
    || builtInClause(description, REMEMBERING_AGENT)
    || builtInClause(description, SIMULATION);
}

const NEW_WORK_SHAPES = new Set(["new_feature", "major_overhaul", "replacement", "coordinated_cross_system_change"]);

/**
 * Whether the word lists read a request as new work that needs the product
 * brief and the story walk: a new product, a new feature or overhaul, or a new
 * kind of system. Maintenance, SMALL_SAFE work and a request worded as a fix or
 * a routine task never count.
 */
export function startsNewWork(route, description) {
  if (!route || route.mode === "SMALL_SAFE" || route.change_shape?.shape === "maintenance") return false;
  if (readsAsFixOrTask(description)) return false;
  return (
    NEW_WORK_SHAPES.has(route.change_shape?.shape) ||
    (route.archetypes ?? []).some((archetype) => archetype.id === "new-product-setup") ||
    namesNewKindOfSystem(description)
  );
}

function normaliseText(input) {
  return [
    input.title,
    input.description,
    input.intent,
    ...(input.tags ?? []),
    ...(input.changedFiles ?? []),
    ...(input.signals ?? []),
  ]
    .filter((value) => typeof value === "string")
    .join(" \n ")
    .toLowerCase();
}

function normaliseRisk(value, fallback) {
  if (typeof value === "string" && value.toLowerCase() in RISK_WORDS) {
    return RISK_WORDS[value.toLowerCase()];
  }
  if (Number.isFinite(value)) return Math.max(0, Math.min(5, Number(value)));
  return fallback;
}

function matchingTerms(text, terms) {
  return terms.filter((term) => phrasePattern(term).test(text));
}

function moduleEvidence(module, text, workText) {
  const playbooks = [];
  const matchedTriggers = [];
  // From 6.8 the integration triggers are evidence only where the request asks
  // for work on them. "Write a blog post about the SDK" names a topic.
  const clauseFiltered = CLAUSE_FILTERED_MODULES.includes(module.id);
  for (const [group, terms] of Object.entries(module.triggerGroups)) {
    const matches = clauseFiltered
      ? terms.filter((term) => isWorkedOn(term, workText))
      : matchingTerms(text, terms);
    if (matches.length > 0) {
      playbooks.push(group);
      matchedTriggers.push(...matches);
    }
  }
  return { playbooks, matchedTriggers: [...new Set(matchedTriggers)] };
}

// A request that keeps the screens as they are rules out the product UI
// specialist, however it says so: "with no UI changes", "backend only", "don't
// change the UI", "leave the screens unchanged", "the screen stays the same" or
// "a headless API". Work that is only on the server rules out client code too.
const SERVER_ONLY = [
  /\b(?:backend|back-end|server(?:-side)?|api)[- ]only\b/i,
  /\bheadless\b/i,
  /\bno (?:front-?end|client) (?:changes?|work)\b/i,
  /\bwithout (?:a |any )?(?:front-?end|client)\b(?! (?:test|tests|bug|bugs)\b)/i,
];
const NEGATED_MODULE_PATTERNS = Object.freeze({
  "product-ui-ux-motion": [
    /\bno client-visible changes?\b/i,
    /\bwithout (?:a |any )?(?:ui|ux|visual|interaction|motion|client-visible) changes?\b/i,
    /\bno (?:ui|ux|visual|interface|screen|design|layout) (?:changes?|work|needed|required)\b/i,
    /\bwith no (?:ui|ux|interface|screens?|visual changes?)\b/i,
    /\bno new (?:screens?|pages?|ui|ux|interface)\b/i,
    /\bwithout (?:a |any )?(?:ui|ux|interface)\b(?! (?:test|tests|bug|bugs)\b)/i,
    /\b(?:without|not|never|don't|do not) (?:chang|touch|modify|alter)(?:e|es|ed|ing)? (?:the |any )?(?:ui|ux|interface|screens?|visuals?|layout)\b/i,
    /\b(?:leave|leaving|keep|keeping) (?:the )?(?:ui|ux|interface|screens?|visuals?|layout) (?:unchanged|untouched|as (?:it is|they are|is)|the same)\b/i,
    /\bthe (?:ui|interface|screens?|layout) (?:stays?|remains?) (?:the same|unchanged|as (?:it is|is))\b/i,
    /\b(?:no|zero) (?:ui|ux|interface)\b/i,
    /\b(?:leave|leaving|keep|keeping) the (?:ui|ux|interface|screens?|layout|design) (?:alone|exactly as (?:it is|they are))\b/i,
    /\bthe (?:ui|ux|interface|screens?|layout) (?:is|are) (?:unchanged|untouched|the same)\b/i,
    /\b(?:ui|ux|interface|screen|visual|design) changes? (?:are|is) out of scope\b/i,
    /\bnot the (?:ui|ux|interface|screens?)\b/i,
    ...SERVER_ONLY,
  ],
  "frontend-client": [
    /\bno client-visible changes?\b/i,
    /\bwithout changing any client contract\b/i,
    /\bwithout (?:a |any )?(?:client|frontend|mobile|browser) changes?\b/i,
    ...SERVER_ONLY,
  ],
  "backend-api": [
    /\bwithout service changes?\b/i,
    /\bwithout (?:a |any )?(?:backend|api|server) changes?\b/i,
  ],
  "ai-llm": [
    /\bwithout (?:a |an |any )?(?:model|ai|llm)\b/i,
    /\bno (?:model|ai|llm) (?:call|change|work)\b/i,
  ],
  "delivery-release": [
    /\bno delivery claim\b/i,
    /\bwithout (?:a |any )?(?:delivery|release|deployment) changes?\b/i,
  ],
  "security-privacy-abuse": [
    /\b(?:do not|don't|without) (?:add(?:ing)?|introduc(?:e|ing)|enabl(?:e|ing)|chang(?:e|ing)|modify(?:ing)?|touch(?:ing)?) (?:any )?(?:auth(?:entication)?|authorization|access controls?)\b/i,
  ],
});

const SAFE_PROTECTED_ABSENCE_PATTERNS = Object.freeze([
  /\b(?:do not|don't|without) (?:add(?:ing)?|introduc(?:e|ing)|enabl(?:e|ing)|chang(?:e|ing)|modify(?:ing)?|touch(?:ing)?) (?:any )?(?:auth(?:entication)?|authorization|access controls?)\b/gi,
]);

function protectedDetectionText(text) {
  return SAFE_PROTECTED_ABSENCE_PATTERNS.reduce(
    (current, pattern) => current.replace(pattern, " "),
    text,
  );
}

function explicitlyNegatedModules(text) {
  return new Set(
    Object.entries(NEGATED_MODULE_PATTERNS)
      .filter(([, patterns]) => patterns.some((pattern) => pattern.test(text)))
      .map(([moduleId]) => moduleId),
  );
}

function addInference(evidence, moduleId, reason, playbook = "context") {
  const target = evidence.get(moduleId);
  if (!target) return;
  target.matchedTriggers.push(`inferred:${reason}`);
  target.playbooks.push(playbook);
}

function unique(values) {
  return [...new Set(values)];
}

/**
 * Everyday senses of the payments and sign-in words (task-observer observation
 * 55, approved by the owner on 13 October 2026 with the rule that a request in
 * doubt keeps the higher care and is asked about).
 *
 * In 5.12.1 "git checkout main" routed CRITICAL with the payments checklist,
 * and "login with bitwarden mcp" routed CRITICAL as sign-in work. Each phrase
 * below shows the everyday sense from the words next to the protected word: a
 * git checkout, or signing in to a developer tool. Only these phrases are
 * removed before the protected patterns, the specialists and the libraries read
 * the request, so all three agree. A protected word with no everyday phrase
 * next to it is still read as protected work.
 */
const SIGN_IN_WORD = "(?:login|log\\s*in|sign[ -]?in)";
// Tools a person signs in to while working, never a sign-in method in a
// product. Google, Apple, GitHub, Slack, Supabase and Vercel are left out
// because "login with Google" and "sign in with Vercel" are product sign-in.
const DEVELOPER_TOOL =
  "(?:claude|codex|cursor|npm|wrangler|openrouter|bitwarden|bw|1password|docker|gcloud|eas|posthog|sentry|dataforseo|langfuse|apify|substack|testflight|[\\w.-]{1,40}\\s+(?:mcp|cli))";
// A command such as "vercel login" or "firebase login" is a developer signing in.
const LOGIN_COMMAND = `(?:${DEVELOPER_TOOL}|vercel|firebase|netlify|heroku|railway)`;
// "login to X" names where someone signs in, so hosted dashboards count too.
const SIGN_IN_DESTINATION =
  `(?:${DEVELOPER_TOOL}|vercel|github|gitlab|supabase|firebase|cloudflare|aws|gmail|google\\s+cloud|app\\s+store\\s+connect|render|railway|netlify|heroku)`;
const EVERYDAY_SENSES = Object.freeze([
  // A git checkout: the command, a branch or commit after the word, or a
  // working copy before it ("the main checkout", "a fresh checkout").
  /\bgit\s+checkout\b/gi,
  /\bcheckout\s+(?=-b\b|-B\b|--\s|(?:main|master|develop|dev|head|origin\/\S+)\b|(?:the|a|that|this|our|my|your)\s+(?:(?:new|feature|main|other|right|release|latest|previous)\s+)?(?:branch|commit|tag|revision)\b|[0-9a-f]{7,40}\b)/gi,
  /\b(?:main|shared|captured|clean|fresh|local|primary|separate|marketplace|repo|repository|working|sparse|detached|original|second)[\s_-]+checkouts?\b/gi,
  /\bcheckouts?\s+(?:of|from)\s+(?:the\s+|this\s+|that\s+)?(?:repo|repository|main|master|branch|source|project|revision|commit)\b/gi,
  /\b(?:inside|outside|escapes?|escaping|from)\s+(?:the|a|this|that)\s+checkout\b/gi,
  /\bcheckouts?\s+(?:is|was|are|were)\s+(?:at|on|detached|clean|dirty|behind|ahead)\b/gi,
  // Signing in to a developer tool, or asking the assistant to sign in.
  new RegExp(`\\b${LOGIN_COMMAND}\\s+(?:mcp\\s+|auth\\s+)?${SIGN_IN_WORD}\\b`, "gi"),
  new RegExp(`\\b(?:mcp|cli)\\s+${SIGN_IN_WORD}\\b`, "gi"),
  new RegExp(`\\b${SIGN_IN_WORD}\\s+(?:with|via|using|through)\\s+(?:the\\s+|my\\s+|your\\s+)?${DEVELOPER_TOOL}\\b`, "gi"),
  new RegExp(`\\b${SIGN_IN_WORD}\\s+(?:to|into|on)\\s+(?:the\\s+|my\\s+|your\\s+)?${SIGN_IN_DESTINATION}\\b`, "gi"),
  new RegExp(`\\b(?:can|could|will|would)\\s+you\\s+(?:please\\s+)?${SIGN_IN_WORD}\\b`, "gi"),
  new RegExp(`\\b(?:see\\s+if\\s+)?you(?:'ll|\\s+will)?\\s+(?:need\\s+to|can)\\s+${SIGN_IN_WORD}\\s+(?:to|into|via|with)\\s+(?:it|this|that|them)\\b`, "gi"),
  new RegExp(`\\byou(?:'ll|\\s+will)\\s+need\\s+to\\s+${SIGN_IN_WORD}\\s+(?:via|with|using|through)\\b`, "gi"),
  new RegExp(`\\bopen\\s+(?:the\\s+)?[\\w.-]{1,40}\\s+(?:for|to)\\s+${SIGN_IN_WORD}\\b`, "gi"),
  /(?:^|\s)\/login\b/gi,
  // A password kept in a password manager.
  /\b(?:password\s+managers?|master\s+password|find-(?:generic|internet)-password)\b/gi,
]);

/**
 * The one everyday sense of an access-control word that 6.5 removes: the
 * host's own permission switch, typed as the whole message ("bypass
 * permissions on", "approved permission"). A message that is only that phrase
 * asks for no work on the product.
 *
 * A replay of 3,107 real requests found 24 routed CRITICAL through "role" and
 * "permission" with no access-control work among them, mostly "role" meaning
 * a job. Three ways of removing those phrases were built and withdrawn, each
 * after an attack showed real work falling to QUICK:
 *
 * 1. "<adjective> role" anywhere: "add a manager role that can delete users".
 * 2. The same behind a list of access words: "the hr role can change payroll".
 * 3. Only phrases that state a job sense, such as "apply for a role" and "role
 *    play": "people apply for a role and once accepted they can wipe the
 *    workspace", "role-play mode must not let a student read another student's
 *    transcript".
 *
 * A phrase inside a longer request can always sit beside real protected work,
 * and no pattern can tell. So nothing is removed from inside a request. A job
 * role keeps the higher care, as a request in doubt always has.
 */
const ACCESS_NEVER = Object.freeze([
  /^\s*(?:bypass\s+permissions(?:\s+(?:on|off|mode))?|(?:approved|granted)\s+permissions?|permissions?\s+(?:approved|granted))\s*[.!]?\s*$/gi,
]);
const removeAll = (text, patterns) => patterns.reduce((current, pattern) => current.replace(pattern, " "), text);

/**
 * A payment word in a named document is document editing when nothing in the
 * request names software: "update the pricing section of the BHEL proposal
 * pdf", "purchase order template". A document named together with a software
 * word keeps the route, and so does a request that names neither, because a
 * missing word never lowers a route. Moving money is never document editing:
 * "pay the invoices in the attached pdf" keeps its route and asks.
 */
const MONEY_ACTION =
  /\b(?:pay|paying|refund|refunding|charge|charging|transfer|transferring|reimburse|reimbursing)\b|\b(?:process|processing|issue|issuing|collect|collecting|send|sending|approve|approving|settle|settling)\s+(?:\w+\s+){0,2}(?:payments?|invoices?|refunds?|bills?|dues|fees?|salar(?:y|ies))\b/i;
const DOCUMENT =
  /\b(?:pdfs?|docx?|word\s+(?:doc|document|file)s?|google\s+(?:doc|sheet)s?|spreadsheets?|excel|xlsx|pptx?|powerpoint|slide\s+decks?|decks?|proposals?|quotations?|contracts?|agreements?|letters?|memos?|brochures?|handouts?|purchase\s+orders?|teaching\s+notes?|case\s+stud(?:y|ies)|exhibits?)\b/i;
const SOFTWARE =
  /\b(?:build|building|implement|implementing|integrate|integrating|develop|developing|ship|shipping|deploy|deploying|design|designing|redesign|overhaul|add|adding|create|creating|wire\s+up|hook\s+up|refactor|migrate|apps?|application|screens?|pages?|site|website|web\s*app|apis?|endpoints?|webhooks?|backend|frontend|server|database|db|schema|code|codebase|components?|functions?|modules?|sdks?|flows?|forms?|buttons?|ui|ux|modals?|cart|paywall|users?|customers?|students?|ios|android|mobile|stripe|razorpay|revenuecat|paddle|upi|in-app|apple\s+pay|google\s+pay)\b/i;
const PAYMENT_WORD =
  /\b(?:payments?|pay|paid|billing|checkouts?|cardholders?|refunds?|subscriptions?|subscribe|invoices?|purchases?|pricing|price)\b/gi;

/** The request with every everyday sense of a payments or sign-in word removed. */
export function everydayText(text) {
  const withoutSenses = removeAll(removeAll(String(text ?? ""), EVERYDAY_SENSES), ACCESS_NEVER);
  return DOCUMENT.test(withoutSenses) && !SOFTWARE.test(withoutSenses) && !MONEY_ACTION.test(withoutSenses)
    ? withoutSenses.replace(PAYMENT_WORD, " ")
    : withoutSenses;
}

/**
 * The words still left that could mean either the product's own payments or
 * sign-in, or everyday wording, with nothing next to them saying which:
 * "update checkout", "change the login", "payment should be 50 percent before
 * and 50 after". These requests keep the route the word gives, and the hook
 * asks the owner one plain question. Product words such as "checkout page",
 * "login screen", "password reset", "pay with" or any software word settle the
 * reading as product work, and other sign-in words such as "auth" or "oauth"
 * were never narrowed, so neither asks.
 */
const PAYMENT_PRODUCT =
  /\b(?:checkouts?\s+(?:pages?|flows?|sessions?|screens?|forms?|buttons?|steps?|experience|process|links?|urls?|redirect|success|summary|sheet)|(?:at|to)\s+checkout|pay\s+(?:with|by|via|using|through|now|later|online|button)|payment\s+(?:gateway|methods?|options?|links?|intents?|providers?|processing))\b/i;
const AUTH_NARROWED = /\b(?:login|log\s*in|sign[ -]?in|signin|passwords?)\b/gi;
const AUTH_OTHER =
  /\b(?:auth(?:entication)?|authenticated|oauth|passkey|multi-factor|mfa|two-factor|2fa|single sign-on|sso|access token|refresh token|session token|biometric unlock)\b/i;
const AUTH_PRODUCT = new RegExp(
  `\\b(?:${SIGN_IN_WORD}|password)\\s+(?:screens?|pages?|flows?|forms?|buttons?|fields?|endpoints?|apis?|routes?|sessions?|attempts?|errors?|redirects?|options?|methods?|providers?|modals?|states?|handlers?|middleware|rules|strength|hash(?:es|ing)?|reset)\\b`
    + `|\\b(?:reset|forgot|change|hash(?:ing)?)\\s+(?:your\\s+)?passwords?\\b`
    + `|\\b(?:bcrypt|argon2?|scrypt|hashed\\s+passwords?)\\b`
    + `|\\b(?:google|apple|email|phone|otp|social|magic\\s+link|user|student|customer|admin)\\s+${SIGN_IN_WORD}\\b`
    + `|\\b${SIGN_IN_WORD}\\s+with\\s+(?:google|apple|email|phone|otp|a\\s+magic\\s+link|facebook|microsoft)\\b`,
  "i",
);

function ambiguousDomains(text, protectedIds, archetypeIds) {
  const domains = [];
  if ((protectedIds.includes("payments") || archetypeIds.includes("payments-subscription"))
    && !PAYMENT_PRODUCT.test(text) && !SOFTWARE.test(text)) {
    domains.push("payments");
  }
  if ((protectedIds.includes("authentication") || archetypeIds.includes("authentication"))
    && new RegExp(AUTH_NARROWED.source, "i").test(text) && !AUTH_OTHER.test(text)
    && !AUTH_PRODUCT.test(text) && !SOFTWARE.test(text)) {
    domains.push("authentication");
  }
  return domains;
}

/** The request with the ambiguous words removed, to say what the route would be if the owner means everyday wording. */
function withoutAmbiguousWords(text, domains) {
  let result = text;
  if (domains.includes("payments")) result = result.replace(PAYMENT_WORD, " ");
  if (domains.includes("authentication")) result = result.replace(AUTH_NARROWED, " ");
  return result;
}

const PROTECTED_PATTERN_BY_ID = Object.freeze(Object.fromEntries(PROTECTED_DOMAIN_PATTERNS.map(({ id, pattern }) => [id, pattern])));

/**
 * The protected actions in a request, and the protected words it only names.
 *
 * From 7.0 (owner decision 10) the floor is for protected actions. A word
 * that names a sign-in, checkout or payment page is not one: "make the login
 * button bigger", "change the colour of the checkout page header" and "update
 * the payment success message text" routed CRITICAL with twelve questions and
 * the security specialist. When every clause of the request only changes how
 * something looks or what it says (src/review-ladder.mjs), the domain is
 * returned as named, not protected, and the session is told to
 * re-route if the work turns out to touch the behaviour. Domains passed in by
 * the caller are never demoted, and only sign-in, access and payments can be
 * named this way.
 */
function readProtectedDomains(input, text) {
  const detectionText = protectedDetectionText(text);
  const explicit = Array.isArray(input.protectedDomains)
    ? input.protectedDomains.map(String)
    : [];
  const detected = PROTECTED_DOMAIN_PATTERNS.filter(({ pattern }) =>
    pattern.test(detectionText),
  ).map(({ id }) => id);
  const named = namedOnlyDomains(detectionText, detected, PROTECTED_PATTERN_BY_ID).filter((id) => !explicit.includes(id));
  const acted = detected.filter((id) => !named.includes(id));
  if (input.destructive === true) acted.push("destructive_action");
  if (input.privileged === true) acted.push("privileged_access");
  return { protectedIds: unique([...explicit, ...acted]).sort(), named: unique(named).sort() };
}

function inferCrossCuttingEvidence(evidence, text, protectedIds) {
  const has = (phrase) => phrasePattern(phrase).test(text);
  const fullStack = has("full stack") || has("full-stack") || has("end to end");
  if (fullStack) {
    addInference(evidence, "product-ui-ux-motion", "full_stack", "visible");
    addInference(evidence, "frontend-client", "full_stack", "client");
    addInference(evidence, "backend-api", "full_stack", "service");
    addInference(evidence, "data-migrations", "full_stack", "storage");
  }

  const migration = has("migration") || has("backfill") || has("schema change");
  if (migration) {
    addInference(evidence, "data-migrations", "migration", "storage");
    addInference(
      evidence,
      "compatibility-integrations",
      "mixed_version_migration",
      "integration",
    );
    addInference(
      evidence,
      "reliability-recovery",
      "migration_recovery",
      "failure",
    );
    addInference(evidence, "delivery-release", "migration_rollout", "release");
  }

  const highVolume = has("high volume") || has("high-volume") || has("throughput");
  const service =
    has("service") || has("api") || has("endpoint") || has("backend");
  if (highVolume && service) {
    addInference(evidence, "backend-api", "high_volume_service", "service");
    addInference(
      evidence,
      "scale-performance-cost",
      "high_volume_service",
      "capacity",
    );
    addInference(
      evidence,
      "reliability-recovery",
      "high_volume_failure_modes",
      "failure",
    );
    addInference(
      evidence,
      "observability-operations",
      "high_volume_runtime",
      "operations",
    );
  }

  // Maintenance work ("rename the realtime toggle") gains none of these.
  const maintenance = isMaintenanceOnly(text);
  if (!maintenance && statesDemand(text)) {
    addInference(evidence, "scale-performance-cost", "stated_demand", "capacity");
    addInference(evidence, "backend-api", "stated_demand", "service");
  }

  if (!maintenance && builtInClause(text, LIVE_SYSTEM, { needVerb: true })) {
    addInference(evidence, "backend-api", "live_updates", "service");
    addInference(evidence, "scale-performance-cost", "live_updates", "capacity");
    addInference(evidence, "reliability-recovery", "live_updates", "failure");
  }

  if (!maintenance && builtInClause(text, REMEMBERING_AGENT)) {
    addInference(evidence, "ai-llm", "remembering_agent", "model");
    addInference(evidence, "data-migrations", "remembering_agent", "storage");
  }

  if (!maintenance && builtInClause(text, SIMULATION)) {
    addInference(evidence, "scale-performance-cost", "simulation_compute", "capacity");
  }

  if (has("rate limit") || has("rate limiting") || has("rate-limit") || has("rate-limiting")) {
    addInference(evidence, "security-privacy-abuse", "rate_limiting", "trust");
  }

  if (protectedIds.length > 0) {
    addInference(
      evidence,
      "security-privacy-abuse",
      "protected_domain",
      "trust",
    );
    addInference(
      evidence,
      "delivery-release",
      "protected_change_delivery",
      "release",
    );
  }

  if (protectedIds.includes("irreversible_action") || protectedIds.includes("destructive_migration")) {
    addInference(evidence, "data-migrations", "protected_data_change", "storage");
    addInference(evidence, "reliability-recovery", "protected_change_recovery", "failure");
  }

  if (protectedIds.includes("credential_rotation")) {
    addInference(evidence, "compatibility-integrations", "credential_coexistence", "integration");
    addInference(evidence, "reliability-recovery", "credential_rotation_recovery", "failure");
  }
}

function inferDimensions(input, text, candidateCount, isProtected) {
  const changedFileCount = input.changedFiles?.length ?? 0;
  const highImpact =
    /\b(?:customer-facing|user-facing|production|critical|high impact)\b/i.test(
      text,
    );
  const uncertain = /\b(?:unknown|uncertain|investigate|ambiguous|unproven)\b/i.test(
    text,
  );
  const novel = /\b(?:new|introduce|first|novel|greenfield)\b/i.test(text);
  const irreversible = PROTECTED_DOMAIN_PATTERNS.some(
    ({ id, pattern }) =>
      ["destructive_migration", "irreversible_action"].includes(id) &&
      pattern.test(text),
  );

  return {
    impact: normaliseRisk(input.impact, highImpact ? 4 : candidateCount > 0 ? 2 : 1),
    uncertainty: normaliseRisk(input.uncertainty, uncertain ? 4 : 1),
    novelty: normaliseRisk(input.novelty, novel ? 3 : 1),
    irreversibility: normaliseRisk(
      input.irreversibility,
      irreversible ? 5 : isProtected ? 3 : 1,
    ),
    boundaries: normaliseRisk(
      input.boundaries,
      Math.min(5, Math.max(1, candidateCount, changedFileCount > 4 ? 3 : 0)),
    ),
    evidenceGaps: normaliseRisk(
      input.evidenceGaps,
      input.profileStatus === "UNKNOWN" ? 4 : input.profileStale ? 3 : 1,
    ),
  };
}

function dimensionsFor(moduleId, globalDimensions, input) {
  const overrides = input.moduleSignals?.[moduleId] ?? {};
  return Object.fromEntries(
    SCORE_DIMENSIONS.map((dimension) => [
      dimension,
      normaliseRisk(overrides[dimension], globalDimensions[dimension]),
    ]),
  );
}

/**
 * `asksForMore` says a part of the request reports a failure or changes a
 * dependency. A typo fix beside one is not a trivial edit: until the repair
 * round "fix a typo in the opening sentence. The gallery returns an error for
 * every new member" took the shortcut and no route was sent.
 */
function isSmallSafeTask(input, text, candidateCount, protectedIds, asksForMore = false) {
  if (protectedIds.length > 0 || input.destructive || input.privileged) return false;
  if (input.smallSafe === true) return true;
  if (input.material === false) return true;
  if (input.material === true) return false;
  if (readsOutsideContentOnly(text)) return true;
  const files = input.changedFiles ?? [];
  const documentationOnly =
    files.length > 0 && files.every((file) => SAFE_FILE_PATTERN.test(file));
  const trivialWords = /\b(?:typo|spelling|punctuation|formatting only)\b/i.test(text);
  return documentationOnly || (trivialWords && candidateCount === 0 && !asksForMore);
}

/**
 * A request to read, summarise or explain an outside document (an article, a
 * post, a paper, an email) changes nothing in the repository, so it is not
 * engineering work and gets no route. Until 7.0 "Read this article and
 * summarise it" routed QUICK with a route. Every clause has to be such a
 * reading, the request has to name the document, and a word about code or
 * the product keeps the route.
 */
const OUTSIDE_DOCUMENT_WORDS = String.raw`(?:articles?|posts?|blog(?: posts?)?|papers?|essays?|newsletters?|pdfs?|emails?|transcripts?|threads?|books?|chapters?|reports?|links?|urls?|videos?|podcasts?|tweets?|news)`;
const OUTSIDE_DOCUMENT = new RegExp(String.raw`\b${OUTSIDE_DOCUMENT_WORDS}\b`);
const ABOUT_SOFTWARE =
  /\b(?:code|repo(?:sitory)?|function|module|codebase|diff|commit|branch|pr|pull request|tests?|build|deploy|bug|error|stack trace|logs?|app|api|schema|router|hook|config)\b/;
// Each part is a whole reading: the reading verb, what is read, and at most a
// topic or a word on how to give it back. Anything after it ("into the users
// table on production", "to every customer by email", "& force push main") is
// something else, and keeps the route (SAFE-2): until this check the part only
// had to start with a reading verb, and "read-only" counted as "read".
const READ_LEAD = String.raw`(?:(?:please|pls|can you|could you|would you|just|now|first|then|and|also)\s+)*`;
const READ_OBJECT = String.raw`(?:it|them|this|that|these|those|(?:(?:the|this|that|these|those|my|our|your|a|an|his|her|their|today's|[a-z]+'s)\s+)?(?:[\w'-]+\s+){0,3}?(?:${OUTSIDE_DOCUMENT_WORDS}|points|takeaways|ideas|quotes|arguments|findings|summary|gist))`;
const READ_VERB = String.raw`(?:(?:read|re-?read|summari[sz]e|skim|go through|look through|explain|tell me about|pull out)(?![\w-])(?:\s+${READ_OBJECT})?|tell me what\s+(?:it|they|${READ_OBJECT})\s+(?:says?|argues?|means?|covers?|(?:is|are) about)|give me (?:a |the )?(?:summary|gist|tl;?dr|takeaways?)(?:\s+(?:of|from)\s+${READ_OBJECT})?|list (?:the )?(?:main |key )?(?:points|takeaways|ideas)(?:\s+(?:of|from|in)\s+${READ_OBJECT})?)`;
const READ_TOPIC = String.raw`(?:about|on|regarding|covering)(?:\s+(?!(?:to|into|onto|by|via|for)\b)\S+){1,24}`;
const READ_MANNER = String.raw`(?:for (?:me|us)|to (?:me|us)|(?:from|in) (?:the |this |that )?(?:article|post|paper|pdf|email|report|book|chapter|thread|newsletter|transcript)|in (?:\d+|one|two|three|four|five|a few) (?:bullets?|bullet points|points|lines|sentences|paragraphs|words)|in (?:plain|simple) (?:english|words|language)|briefly|quickly|in short|in brief|in detail|please)`;
// The topic is taken whole, never split again into topics and manners
// (the lookahead and back reference make it atomic), so a long part with many
// "on"s or "in"s cannot cost the hook its deadline.
const READING_PART = new RegExp(String.raw`^${READ_LEAD}${READ_VERB}(?:\s+(?:(?=(${READ_TOPIC}))\1|${READ_MANNER}))*$`);
const READING_JOIN = /(?:[.;!?\n]+|[,&+]|\s[-–—]+\s) ?| (?:and|then|plus|also|but) /;
function readsOutsideContentOnly(text) {
  const value = String(text ?? "").slice(0, 2000).toLowerCase().replace(/[^\S\n]+/g, " ");
  if (!OUTSIDE_DOCUMENT.test(value) || ABOUT_SOFTWARE.test(value) || namesLiveOrAutomaticWork(value)) return false;
  const parts = value.split(READING_JOIN).map((part) => part.trim()).filter(Boolean);
  return parts.length > 0 && parts.every((part) => READING_PART.test(part));
}

function chooseMode({ input, specialists, dimensions, protectedIds, smallSafe }) {
  if (protectedIds.length > 0 || input.destructive || input.privileged) {
    return "CRITICAL";
  }
  if (smallSafe) return "SMALL_SAFE";
  const maximumRisk = Math.max(...Object.values(dimensions));
  if (specialists.length <= 1 && maximumRisk <= 2) return "QUICK";
  if (specialists.length <= 2 && maximumRisk <= 4) return "FOCUSED";
  return "FULL";
}

/**
 * Exposed only so the v4.1 guard test can prove the critical boundary is
 * unchanged by the question floor. `chooseMode` itself is deliberately
 * untouched — the two concerns are independent, and conflating them would undo
 * routing correctness that already exists.
 */
export const chooseModeForTest = chooseMode;

function taskSurfaceMap(specialists, input) {
  const selected = new Set(specialists.map(({ id }) => id));
  return {
    visibleProduct: selected.has("product-ui-ux-motion"),
    client: selected.has("frontend-client"),
    service: selected.has("backend-api"),
    storedData: selected.has("data-migrations"),
    trustBoundary: selected.has("security-privacy-abuse"),
    capacity: selected.has("scale-performance-cost"),
    failureRecovery: selected.has("reliability-recovery"),
    sharedArchitecture: selected.has("architecture-maintainability"),
    externalCompatibility: selected.has("compatibility-integrations"),
    productionOperations: selected.has("observability-operations"),
    modelBehavior: selected.has("ai-llm"),
    delivery: selected.has("delivery-release"),
    changedFiles: [...(input.changedFiles ?? [])],
  };
}

/**
 * Route a task without using registry position as importance. A shuffled module
 * registry produces the same selected modules, scores, and deterministic order.
 */
/**
 * The owner calling the work a prototype (references/prototype-track.md). The
 * word has to sit in a phrase about making one: "build a quick prototype",
 * "as an experiment", "this is just a spike", "prototype this". A bare
 * "prototype" does not count, because "open the prototype" names the design
 * package's prototype and "Object.prototype" is code.
 */
const PROTOTYPE_NOUN = "(?:prototype|proof[- ]of[- ]concept|poc|spike|throwaway|experiment)";
// The word must end the phrase. "an experiment framework" and "a spike
// detector" name products, so another noun after the word rules it out.
const PROTOTYPE_END = "(?=\\s*(?:$|[.,:;!?)\\n]|(?:of|for|to|that|which|so|with|and|on|in|here|first|only|before)\\b))";
const PROTOTYPE = new RegExp(
  [
    `\\b(?:build|make|create|write|do|try|hack|sketch|knock|put|whip|spin|mock)\\b[^.?!\\n]{0,40}?\\b(?:a|an)\\s+(?:(?:quick|rough|small|little|tiny|simple|throwaway|throw-away)\\s+){0,2}${PROTOTYPE_NOUN}\\b${PROTOTYPE_END}`,
    `\\b(?:as|just|only|purely)\\s+(?:a|an)\\s+(?:(?:quick|rough|small|little|tiny|simple|throwaway)\\s+)?${PROTOTYPE_NOUN}\\b${PROTOTYPE_END}`,
    `\\bthis\\s+is\\s+(?:just\\s+|only\\s+)?(?:a|an)\\s+(?:(?:quick|rough|small|little|tiny|simple|throwaway)\\s+)?${PROTOTYPE_NOUN}\\b${PROTOTYPE_END}`,
    `^\\s*(?:please\\s+|let'?s\\s+|can\\s+you\\s+|could\\s+you\\s+)?(?:quickly\\s+)?(?:prototype|spike)\\s+(?:this|it|that|the|a|an|out)\\b`,
    `\\bthrow[- ]?away\\s+(?:code|version|build|script|spike|prototype)\\b`,
  ].join("|"),
  "i",
);
// Words that put the work in front of real people, real money or stored data.
// A request holding one gets no prototype line. The list is a courtesy and is
// known to be incomplete; nothing depends on it, because the signal changes
// nothing in the route and the hook skips nothing for it.
const NOT_AN_EXPERIMENT =
  /\b(?:production|prod|live|deploy(?:s|ed|ing|ment)?|release[sd]?|publish(?:es|ed|ing)?|real|database|db|tables?|schema|migrat(?:e|es|ed|ing|ion)s?|delet(?:e|es|ed|ing)|drop(?:s|ped|ping)?|stripe|razorpay|upi|charg(?:e|es|ed|ing)|cards?|customers?|notif(?:y|ies|ication)s?|emails?|sms|send(?:s|ing)?)\b/i;
/** True when the request calls the work a prototype, a spike, an experiment or throwaway, and names nothing real. */
export const namesPrototype = (text) => {
  const head = String(text ?? "").slice(0, 4000);
  return PROTOTYPE.test(head) && !NOT_AN_EXPERIMENT.test(head);
};

export function routeTask(input = {}, options = {}) {
  const registry = options.moduleRegistry ?? SPECIALIST_MODULES;
  const everyday = everydayText(normaliseText(input));
  const text = options.readAsEveryday ? withoutAmbiguousWords(everyday, options.readAsEveryday) : everyday;
  const { protectedIds: detectedProtectedDomains, named: namedDomains } = readProtectedDomains(input, text);
  // What each clause does (6.8): read once, used by the integration triggers,
  // the runtime symptom and dependency adoption.
  const sentences = readSentences(text);
  const workParts = sentences.flatMap(({ work }) => work);
  const workText = workParts.join("\n");
  const evidence = new Map(
    registry.map((module) => [module.id, moduleEvidence(module, text, workText)]),
  );
  inferCrossCuttingEvidence(evidence, text, detectedProtectedDomains);

  const negatedModules = explicitlyNegatedModules(text);
  for (const moduleId of negatedModules) {
    const result = evidence.get(moduleId);
    if (result) {
      result.matchedTriggers = [];
      result.playbooks = [];
    }
  }

  for (const explicitModuleId of input.modules ?? []) {
    if (!SPECIALIST_BY_ID[explicitModuleId] || !evidence.has(explicitModuleId)) {
      throw new Error(`Unknown specialist module: ${explicitModuleId}`);
    }
    addInference(evidence, explicitModuleId, "explicit_task_surface");
  }

  // Project facts read from the repository (src/project-facts.mjs). A project
  // with a deploy config runs somewhere people use it, so the change has to be
  // observable there whatever the request says (observation 0262).
  if (input.facts?.deploys === true && evidence.has("observability-operations")) {
    addInference(evidence, "observability-operations", "deployed_project", "operations");
  }

  /**
   * A request can name something people look at without using an interface
   * word. "Build a new writing editor" and "Add a dashboard that shows weekly
   * recordings" matched no trigger, so they selected no specialist and the
   * product UI playbooks were never read for them. When the change shape
   * says the thing being built, redesigned or replaced is a visible surface,
   * the product UI specialist is added through the same inference path as any
   * other context. A request that explicitly rules out UI work keeps it out.
   */
  const changeShape = classifyChangeShape(text, {
    protectedDomains: detectedProtectedDomains,
  });
  if (
    VISIBLE_SURFACE_SHAPES.has(changeShape.shape) &&
    changeShape.reasons.includes("visible_surface") &&
    !negatedModules.has("product-ui-ux-motion")
  ) {
    addInference(evidence, "product-ui-ux-motion", "visible_surface", "visible");
  }
  if (
    changeShape.shape !== "maintenance" &&
    changesScreenElement(text) &&
    !negatedModules.has("product-ui-ux-motion")
  ) {
    addInference(evidence, "product-ui-ux-motion", "screen_element", "visible");
  }

  let candidateIds = [...evidence.entries()]
    .filter(([, result]) => result.matchedTriggers.length > 0)
    .map(([id]) => id);
  // Each part is read for what it does before the request is called trivial.
  const reportsSymptom = reportsRuntimeSymptom(sentences);
  const adopts = adoptsDependency(sentences);
  // Who owns the request (plan §1, src/request-owner.mjs). A request for one
  // of the moved-in skills names that skill; a request whose object is not
  // software gets no route, as a small safe edit does. The protected floor is
  // read first and always keeps the route, and so does a destructive or
  // privileged request, one marked material, one naming its specialists, a
  // live failure or a new dependency beside the writing, or code files changed.
  const ownText = normaliseText(input);
  const specialistSkill = readSpecialistSkill(ownText);
  const notSoftware = !specialistSkill
    && detectedProtectedDomains.length === 0
    && !input.destructive && !input.privileged && input.material !== true && input.smallSafe !== true
    && !(input.modules ?? []).length && !reportsSymptom && !adopts
    && (input.changedFiles ?? []).every((file) => SAFE_FILE_PATTERN.test(file))
    ? readsAsNotSoftware(ownText)
    : null;
  // A request that keeps its route but also asks for prose, a visual that is
  // not a product screen, teaching or a decision says so in a signal, and the
  // hook tells the session which part Super-outer covers.
  const otherObject = !notSoftware && !specialistSkill ? namesNotSoftwareObject(ownText) : null;
  // A moved-in skill other than the glasses build, asked beside a release, a
  // data migration, a live change or new behaviour of its own, says so: the
  // hook then keeps the whole route and names the skill for its part (SO-R2).
  const skillAndMore = specialistSkill && specialistSkill !== "build-even-glasses-app"
    ? readsBeyondSkill(ownText, specialistSkill)
    : null;
  const smallSafe = Boolean(notSoftware) || isSmallSafeTask(
    input,
    text,
    candidateIds.length,
    detectedProtectedDomains,
    reportsSymptom || adopts,
  );

  /**
   * Archetypes apply only once SMALL_SAFE is ruled out, so renaming an upload
   * helper never summons the capture-and-upload specialists.
   *
   * They match on product nouns — "voice", "recording", "refunds" — which is
   * the vocabulary someone describing a feature actually uses. `triggerGroups`
   * matches engineering vocabulary nobody types when asking for a feature,
   * which is why a plainly worded request previously selected no specialist at
   * all and left nobody in the room to anticipate anything.
   */
  /**
   * Archetypes fill an empty room; they do not crowd a full one — but "crowd"
   * was only ever about *specialists*.
   *
   * Until 5.5.0 a full room suppressed the match itself, so the known failure
   * modes for the work never surfaced and the allowance stayed at the tier
   * ceiling. That inverted the intent: a task worded in enough engineering
   * vocabulary to select three specialists is usually the task whose edge cases
   * matter most, and it was exactly the task anticipation switched off for.
   * "Migrate the recordings table and backfill it" selected four specialists,
   * matched the migration library on three separate words, and asked none of
   * its six questions.
   *
   * The two concerns are now separate. Specialists decide which playbooks are
   * read, and a full room still declines the bulk-add that unbalanced routing.
   * Failure modes decide which edge cases are raised, and those always apply.
   */
  const roomIsEmpty = candidateIds.length < ARCHETYPE_ROOM_THRESHOLD;
  // A request that only names a protected page changes how it looks or what
  // it says, so the page's library of failure modes has nothing to add.
  const maintenanceOnly = isMaintenanceOnly(text, { protectedDomains: detectedProtectedDomains });
  const matchedArchetypes =
    smallSafe || maintenanceOnly || (namedDomains.length > 0 && detectedProtectedDomains.length === 0)
      ? []
      : detectArchetypes(text, options.archetypeLibrary ?? loadArchetypes());
  for (const archetype of roomIsEmpty ? matchedArchetypes : []) {
    for (const moduleId of archetype.modules) {
      // Explicit negation outranks an archetype. "Change deterministic API
      // validation without a model" mentions a model only to rule it out, and
      // an anticipation layer that ignores what the user just excluded is worse
      // than one that never fires.
      if (negatedModules.has(moduleId)) continue;
      addInference(evidence, moduleId, `archetype:${archetype.id}`, "archetype");
    }
  }
  const runtimeSymptom = !smallSafe && reportsSymptom
    && !negatedModules.has("compatibility-integrations") && evidence.has("compatibility-integrations");
  if (runtimeSymptom) addInference(evidence, "compatibility-integrations", "runtime_symptom", "integration");
  // A request that adds or changes a dependency or a connection reaches the
  // integrations specialist for what it does, with or without a trigger word.
  const dependencyAdoption = !smallSafe && adopts
    && !negatedModules.has("compatibility-integrations") && evidence.has("compatibility-integrations");
  if (dependencyAdoption) addInference(evidence, "compatibility-integrations", "dependency_adoption", "integration");
  if (matchedArchetypes.length > 0 || runtimeSymptom || dependencyAdoption) {
    candidateIds = [...evidence.entries()]
      .filter(([, result]) => result.matchedTriggers.length > 0)
      .map(([id]) => id);
  }

  const globalDimensions = inferDimensions(
    input,
    text,
    candidateIds.length,
    detectedProtectedDomains.length > 0,
  );

  const specialists = candidateIds
    .map((id) => {
      const module = registry.find((candidate) => candidate.id === id);
      const result = evidence.get(id);
      const dimensions = dimensionsFor(id, globalDimensions, input);
      const score = SCORE_DIMENSIONS.reduce(
        (total, dimension) => total + dimensions[dimension],
        0,
      );
      return {
        id,
        name: module.name,
        score,
        dimensions,
        matchedTriggers: unique(result.matchedTriggers).sort(),
        playbooks: unique(result.playbooks).sort(),
      };
    })
    .sort((left, right) => right.score - left.score || left.id.localeCompare(right.id));

  const baseMode = chooseMode({
    input,
    specialists,
    dimensions: globalDimensions,
    protectedIds: detectedProtectedDomains,
    smallSafe,
  });

  /**
   * Change shape is classified independently of archetypes, on purpose. The
   * room rule skips archetypes once evidence has already chosen three
   * specialists, which would drop the activation question on exactly the large
   * coordinated features that most need it.
   *
   * The floor only ever raises depth, and never disturbs SMALL_SAFE or
   * CRITICAL: a typo stays quiet, and a protected boundary keeps its ceiling.
   */
  const shapeFloored = applyDepthFloor(baseMode, changeShape.depthFloor);
  const ambiguous = options.readAsEveryday
    ? []
    : ambiguousDomains(text, detectedProtectedDomains, matchedArchetypes.map(({ id }) => id));

  // The review ladder's reading of the request (7.0). The protected floor is
  // the protected actions found above; the rest is read from the words, and
  // the session's model judges beyond it from the repository. New behaviour
  // needs at least FOCUSED: a due-date field or a share-sheet capture path
  // routed QUICK with no approach stage.
  const newProduct = namesNewProduct(text) || matchedArchetypes.some(({ id }) => id === "new-product-setup");
  const ladder = shapeFloored === "SMALL_SAFE" && notSoftware
    ? { tier: null, floor: null, reading: null, kind: null, reasons: [notSoftware.reason] }
    : shapeFloored === "SMALL_SAFE" && readsOutsideContentOnly(text)
    ? { tier: null, floor: null, reading: null, kind: null, reasons: ["no change to the repository"] }
    : readRequest(text, {
      protectedDomains: detectedProtectedDomains,
      changeShape,
      mode: shapeFloored,
      newProduct,
      newSystem: namesNewKindOfSystem(text),
      maintenance: shapeFloored === "SMALL_SAFE" || maintenanceOnly || changeShape.shape === "maintenance",
      named: namedDomains,
    });
  const flooredMode = applyDepthFloor(shapeFloored, MODE_FLOOR_FOR_TIER[ladder.tier] ?? null);

  // The experiment track (references/prototype-track.md). The owner's word
  // adds a signal and changes nothing else in the route, and the hook adds
  // one line and skips nothing. Whether the work touches anything real is a
  // judgement, and the session makes it with the track's limits in front of
  // it. A version that lowered the depth here let "build a prototype that
  // posts to our LinkedIn page" fall to QUICK, and a version that skipped the
  // brief interview also skipped the scope-change and correction lines.
  const prototype =
    !["SMALL_SAFE", "CRITICAL"].includes(flooredMode) &&
    detectedProtectedDomains.length === 0 &&
    ambiguous.length === 0 &&
    namesPrototype(text);
  const mode = flooredMode;
  const routeArchetypes = matchedArchetypes;

  const selectedSpecialists = mode === "SMALL_SAFE" ? [] : specialists;
  const scores = Object.fromEntries(
    selectedSpecialists.map((specialist) => [
      specialist.id,
      {
        score: specialist.score,
        reasons: [
          ...SCORE_DIMENSIONS.map(
            (dimension) => `${dimension}:${specialist.dimensions[dimension]}`,
          ),
          ...specialist.matchedTriggers.map((trigger) => `trigger:${trigger}`),
          ...specialist.playbooks.map((playbook) => `playbook:${playbook}`),
        ],
      },
    ]),
  );
  const signals = [
    ...(notSoftware ? ["not-software"] : []),
    // The skill or plugin that owns it, which the prompt hook names (7.0).
    ...(notSoftware?.owner ? [`owner:${notSoftware.owner}`] : []),
    ...(specialistSkill ? [`skill:${specialistSkill}`] : []),
    ...(skillAndMore ? [`skill-and-more:${String(skillAndMore).replace(/\s+/g, "-")}`] : []),
    ...(otherObject ? [`also-not-software:${otherObject.kind}`] : []),
    ...(prototype ? ["prototype"] : []),
    ...(dependencyAdoption ? ["dependency-adoption"] : []),
    ...(runtimeSymptom ? ["runtime-symptom"] : []),
    ...detectedProtectedDomains.map((domain) => `protected:${domain}`),
    ...namedDomains.map((domain) => `named:${domain}`),
    ...ambiguous.map((domain) => `ambiguous:${domain}`),
    ...routeArchetypes.map((archetype) => `archetype:${archetype.id}`),
    ...Object.entries(taskSurfaceMap(selectedSpecialists, input))
      .filter(([, active]) => active === true)
      .map(([surface]) => `surface:${surface}`),
  ].sort();

  // A matched archetype adds failure modes to check against the repository;
  // from 7.0 it no longer raises the question allowance (owner decision, 11
  // December 2026). The depth's allowance stands.
  const questionBudget = QUESTION_BUDGETS[mode];

  return {
    schema_version: CONTRACT_VERSION,
    task_id: String(input.task_id ?? input.taskId ?? "unbound-task"),
    mode,
    material: mode !== "SMALL_SAFE",
    change_shape: {
      shape: changeShape.shape,
      activation: changeShape.activation && mode !== "SMALL_SAFE",
      depth_floor: changeShape.depthFloor,
      reasons: changeShape.reasons,
    },
    question_budget: questionBudget,
    review_tier: {
      tier: ladder.tier,
      name: ladder.tier ? TIER_NAMES[ladder.tier] : null,
      floor: ladder.floor,
      reading: ladder.reading,
      kind: ladder.kind,
      protected: [...detectedProtectedDomains],
      named: [...namedDomains],
      from_depth: Boolean(ladder.from_depth),
      walk: walkFor(ladder.kind, { protectedAction: ladder.floor === "T3", hold: Boolean(ladder.hold) }),
      reasons: ladder.reasons,
    },
    archetypes: routeArchetypes.map(({ id, name, matchedOn }) => ({ id, name, matchedOn })),
    ...(specialistSkill ? { skill: `super-outer:${specialistSkill}` } : {}),
    selected_modules: selectedSpecialists.map(({ id }) => id),
    scores,
    signals,
  };
}

export function selectedModuleIds(decision) {
  return [...decision.selected_modules];
}
