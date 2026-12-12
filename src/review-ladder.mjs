/**
 * The review ladder (7.0): which checks a change pays for, from what it
 * touches, not from how the request was worded.
 *
 *   T0 tidy        wording, style, a rename, a config value, docs; no new behaviour
 *   T1 follow-up   a fix or tweak inside scope already reviewed
 *   T2 new         adds a state, action, setting, queue, capture path, data field,
 *                  integration or agent tool
 *   T3 release     a release, overhaul, migration or upgrade; or a protected
 *                  action: sign-in, payments, private data, destructive data
 *                  changes, the device lock screen or overlays, safety hooks,
 *                  install and CI paths
 *
 * Three rules hold everywhere:
 *   - The protected floor: a protected action or path is always T3, whatever
 *     any other reader says.
 *   - Promotion: a T1 that adds behaviour is T2.
 *   - Raise only: a second reader (the session's model, Jev, a REVIEW.md
 *     trigger) may raise the tier, never lower it below the rules.
 *
 * The rules here are the deterministic first reader. A word that names a
 * protected page ("the login button", "the checkout page header") is not a
 * protected action; changing how that page looks or what it says is tidy work,
 * and the session's model is told so and judges the rest from the repository.
 *
 * Pure functions, no I/O. The router reads requests through it; the `ladder`
 * command reads a diff, the files it touches and REVIEW.md from main.
 */

export const LADDER_TIERS = Object.freeze(["T0", "T1", "T2", "T3"]);

export const TIER_NAMES = Object.freeze({
  T0: "tidy",
  T1: "follow-up",
  T2: "new behaviour",
  T3: "release, overhaul or protected",
});

/** What each tier pays for (plan §3). Each tier includes the one below's verify and code review. */
export const LADDER_CHECKS = Object.freeze({
  T0: Object.freeze(["verify", "code review (light)"]),
  T1: Object.freeze(["verify", "code review", "follow-up review of the touched surfaces and earlier findings"]),
  T2: Object.freeze(["verify", "code review", "walk of the affected journey, including coming back later", "matched checklist items", "breaker and cabinet on the new surface", "property tests where a promise holds for every input"]),
  T3: Object.freeze(["verify", "code review", "full breaker and cabinet on the other agent's model", "independent verifier", "real device or real setup", "differential test against the old behaviour"]),
});

/** Plain one-line summary of each tier's checks, for the route text. */
export const LADDER_SAYS = Object.freeze({
  T0: "verify it runs, light code review",
  T1: "verify, code review, a follow-up review of what it touches",
  T2: "verify, code review, a walk of the journey it changes including coming back later, the breaker and cabinet on the new part",
  T3: "verify, code review, a full breaker and cabinet on the other agent's model, an independent verifier, the real device or setup, a test against the old behaviour",
});

/** The short name the route gives a T3, by what made it T3. */
const T3_NAMES = Object.freeze({ release: "release", overhaul: "overhaul", migration: "migration", upgrade: "upgrade" });

const rank = (tier) => (tier ? LADDER_TIERS.indexOf(tier) : -1);

/** The higher of the tiers given; null when none is given. */
export function maxTier(...tiers) {
  let best = null;
  for (const tier of tiers.flat()) if (LADDER_TIERS.includes(tier) && rank(tier) > rank(best)) best = tier;
  return best;
}

export const tierAtLeast = (tier, floor) => rank(tier) >= rank(floor);

/** The tier a depth implies when no rule settles it: the word router's depth is the fallback reader. */
export const TIER_FOR_MODE = Object.freeze({ SMALL_SAFE: "T0", QUICK: "T1", FOCUSED: "T2", FULL: "T2", CRITICAL: "T3" });

/**
 * The depth a tier needs at least. CRITICAL stays the protected boundary's own
 * depth, set by the router. A T3 that is not protected (a release, an upgrade,
 * an overhaul) needs the approach stage, where its differential test is
 * planned: "Upgrade Next.js to 15" routed QUICK with two questions.
 */
export const MODE_FLOOR_FOR_TIER = Object.freeze({ T0: null, T1: null, T2: "FOCUSED", T3: "FOCUSED" });

// ---------------------------------------------------------------------------
// What the prompt hook says about the tier.

/** Plain words for each protected domain id. */
export const DOMAIN_WORDS = Object.freeze({
  authentication: "sign-in",
  authorization: "who may see or do what",
  payments: "payments",
  sensitive_data: "private data",
  destructive_migration: "a destructive data change",
  irreversible_action: "something that cannot be undone",
  production_infrastructure: "production infrastructure",
  credential_rotation: "credentials",
  safety_hook: "a safety hook",
  install_ci: "install or CI",
  device_lock_screen: "the lock screen or an overlay",
  destructive_action: "a destructive action",
  privileged_access: "privileged access",
});
const plainList = (ids, most = Infinity) => {
  const all = [...new Set((ids ?? []).map((id) => DOMAIN_WORDS[id] ?? String(id).replace(/_/g, " ")))];
  const words = all.length > most ? [...all.slice(0, most), `${all.length - most} more`] : all;
  return words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : words[0] ?? "";
};

/**
 * The route's tier line: the tier, what it pays for, whether the protected
 * floor set it, and the short walk when the change adds behaviour. Beyond
 * the floor the session's model judges from the repository, and may only
 * raise the tier. `walkReference` is where the short walk is described.
 */
export function tierRouteLine(reviewTier, { walkReference = "" } = {}) {
  if (!reviewTier?.tier) return "";
  const { tier } = reviewTier;
  const parts = [];
  // A protected route is CRITICAL already, and its checks are the skill's
  // CRITICAL ones; the line names the floor and stays short, because the
  // longest routes are protected ones.
  if (reviewTier.floor) parts.push(`Review tier T3 (protected: ${plainList(reviewTier.protected, 2)}).`);
  else {
    const name = tier === "T3" ? T3_NAMES[reviewTier.kind] ?? TIER_NAMES.T3 : TIER_NAMES[tier];
    parts.push(`Review tier ${tier} (${name}): ${LADDER_SAYS[tier]}.`);
  }
  if (reviewTier.walk === "short") {
    parts.push(`${tier === "T2" ? "Walk" : "Walk the journey it changes"} before building and show it with the plan; it does not wait for the owner${walkReference && !reviewTier.floor ? ` (${walkReference})` : ""}.`);
  }
  if (!reviewTier.floor && tier !== "T3") parts.push("Raise the tier if the repository shows more; never lower it.");
  return parts.join(" ");
}

/** The line for protected words the request only names, such as the login button. */
export function namedRouteLine(named) {
  if (!named?.length) return "";
  const words = plainList(named);
  return `It names ${words} only as the page it changes, so the protected floor does not apply; if the work changes how ${words} behaves, it is T3: say so first.`;
}

// ---------------------------------------------------------------------------
// Protected domains that people also use as page names.

/**
 * Only these domains can be named without being acted on: "the login button",
 * "the checkout page header", "the payment success message". The others
 * (destructive data changes, secrets, production infrastructure, lock screen,
 * safety hooks, install and CI) are actions in the words themselves and keep
 * their floor.
 */
export const NAMEABLE_DOMAINS = Object.freeze(["authentication", "authorization", "payments"]);

// The ladder reads the start of a request: what a change touches is said
// early, and a hostile megabyte prompt must not cost the hook its deadline.
// Runs of spaces become one first, so no pattern steps through a long run of
// white space from every position in it.
const READ_CHARS = 20_000;
const compact = (text) => String(text ?? "").slice(0, READ_CHARS).toLowerCase().replace(/[^\S\n]+/g, " ");
const CLAUSE_SPLIT = /(?:[.;!?\n]+|,) ?| (?:and|then|but|also|plus|so that|so) /;
const clauses = (text) => compact(text).split(CLAUSE_SPLIT).map((part) => part.trim()).filter(Boolean);

// What a presentational change is about: how a thing looks, or what it says.
const STYLE_TARGET = /\b(?:colou?rs?|fonts?|typefaces?|font sizes?|sizes?|spacing|padding|margins?|borders?|backgrounds?|alignment|styles?|styling|themes?|shadows?|corners?|animations?|icons?|logos?|images?|illustrations?|layout|position)\b/;
const WORDING_TARGET = /\b(?:text|copy|wording|words|labels?|messages?|tooltips?|placeholders?|captions?|titles?|subtitles?|headings?|headlines?|typos?|spelling|punctuation|microcopy|strings?)\b/;
const STYLE_VERB = /\b(?:change|changing|update|updating|edit|editing|tweak|tweaking|adjust|adjusting|restyle|restyling|recolou?r|resize|resizing|reword|rewording|rephrase|rewrite|rewriting|fix|fixing|correct|correcting|swap|swapping|replace|replacing|move|moving|align|aligning|cent(?:re|er)|shorten|shortening|translate|translating|capitali[sz]e|enlarge|shrink|increase|decrease|reduce|polish|tidy|darken|lighten|bold|use)\b/;
// "Make X <look>" is a look change only when the look word is said of X
// itself, and X is a short name of something on the page with no verb in it:
// "make the login button bigger", "make the checkout page header red". The
// look word must end the clause (a phone or a "please" may follow), and
// nothing before "make" may lead into it: "skip the code step to make login
// clearer" is not a look change. A look word at the end of a clause that does
// something else, such as "make the billing page show other customers'
// invoices in a wider table", kept no floor in the first 7.0 ladder; 6.11.3
// routed it CRITICAL (BRK-1, tests/fixtures/router/look-word-floor-keys.json).
const LOOK_WORDS = String.raw`(?:bigger|smaller|larger|wider|narrower|taller|shorter|bolder|lighter|darker|brighter|rounder|thicker|thinner|clearer|softer|sharper|more (?:visible|prominent|readable|legible|consistent)|less (?:prominent|visible|loud)|cent(?:red|ered)|left[- ]aligned|right[- ]aligned|consistent|full[- ]width|red|blue|green|black|white|gr[ae]y|orange|purple|yellow|pink)`;
const MAKE_LEAD = /^(?:(?:please|pls|kindly|just|also|now|then|ok|okay|hi|hey|can|could|would|will|you|we|i|i'd|id|like|want|wanna|need|to|let's|lets|us|quickly)\s+)*mak(?:e|es|ing)\s+(.{1,160})$/;
const LOOK_AT_END = new RegExp(String.raw`^(.*?)\s+(?:(?:a (?:bit|little|lot|touch)|slightly|much|way|even|bit)\s+)?${LOOK_WORDS}(?:\s+(?:on|for|in)\s+(?:mobile|phones?|desktop|tablets?|small screens|dark mode|light mode))?(?:\s+(?:please|pls|too|again|now|thanks))*$`);
const DETERMINERS = new Set(["the", "a", "an", "our", "my", "this", "that", "these", "those", "its", "their", "your", "all"]);
const PRONOUN_OBJECTS = new Set(["it", "them", "this", "that", "these", "those"]);
// What a look change is said of: something on the page.
const PAGE_THINGS = new Set(["button", "buttons", "link", "links", "header", "headers", "footer", "footers", "title", "titles", "subtitle", "heading", "headings", "headline", "headlines", "text", "label", "labels", "logo", "logos", "icon", "icons", "banner", "banners", "page", "pages", "screen", "screens", "form", "forms", "field", "fields", "input", "inputs", "box", "boxes", "card", "cards", "table", "tables", "font", "fonts", "colour", "color", "background", "border", "borders", "spacing", "padding", "margin", "margins", "image", "images", "picture", "photo", "menu", "menus", "tab", "tabs", "modal", "dialog", "popup", "tooltip", "message", "messages", "layout", "section", "sections", "panel", "sidebar", "navbar", "nav", "bar", "badge", "checkbox", "placeholder", "hero", "illustration", "spinner", "toast", "notice", "copy", "wording", "caption", "captions", "divider", "column", "columns", "row", "rows", "list", "chart", "graph", "avatar", "corner", "corners", "shadow", "outline", "line", "lines", "number", "numbers", "price", "total", "summary", "receipt", "invoice", "div", "element", "elements", "container", "widget", "component", "tile", "tiles", "view"]);
// Words a short name of a thing never holds: a preposition, a verb that acts,
// or someone the change acts for.
const NOT_IN_A_NAME = new Set([
  "in", "on", "at", "with", "without", "for", "to", "from", "by", "into", "onto", "via", "through", "after", "before", "when", "while", "if", "unless", "until", "than", "because", "as", "like", "so",
  "everyone", "everybody", "anyone", "anybody", "nobody", "someone", "somebody", "people", "guests", "guest", "visitors", "them", "him", "her", "us", "me", "any", "every", "no", "other", "others",
  "show", "shows", "let", "lets", "open", "opens", "accept", "accepts", "give", "gives", "remember", "remembers", "skip", "skips", "pay", "pays", "allow", "allows", "take", "takes", "send", "sends", "keep", "keeps",
  "ask", "asks", "stop", "stops", "start", "starts", "require", "requires", "check", "checks", "display", "displays", "load", "loads", "return", "returns", "go", "goes", "work", "works", "use", "uses",
  "charge", "charges", "log", "logs", "sign", "signs", "redirect", "redirects", "see", "sees", "view", "views", "hide", "hides", "include", "includes", "become", "becomes", "be", "is", "are", "was", "were",
  "get", "gets", "put", "puts", "bypass", "bypasses", "ignore", "ignores", "trust", "trusts", "grant", "grants", "unlock", "unlocks", "approve", "approves", "can", "will", "should", "must",
  "never", "always", "only", "directly", "straight", "automatically", "instantly", "immediately", "free", "later", "twice",
]);
function makeLook(clause) {
  const lead = MAKE_LEAD.exec(clause);
  const end = lead && LOOK_AT_END.exec(lead[1]);
  if (!end) return false;
  const words = end[1].split(" ").map((word) => word.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "").replace(/'s$/, "")).filter(Boolean);
  if (words.length === 1 && PRONOUN_OBJECTS.has(words[0])) return true;
  const name = DETERMINERS.has(words[0]) ? words.slice(1) : words;
  return name.length >= 1 && name.length <= 4 && !name.some((word) => NOT_IN_A_NAME.has(word)) && PAGE_THINGS.has(name.at(-1));
}
// A look or wording change only names a sign-in or payment page when its
// clause holds the verb, a short name of something on the page, and at most a
// look value: "change the colour of the checkout page header", "update the
// payment success message text", "change the checkout header colour to
// green", "move the login button to the top right", "rename the payment
// button to Pay now", "translate the checkout page into Hindi". Anything after
// the name that is not a look value is a purpose or an action, and those
// change how sign-in or payments behave: "change the login page layout to let
// anyone in", "change the subscription page colours while giving everyone
// premium", "update the billing page text to show every customer's invoices"
// and "fix the typo on the login page to let anyone in" each kept no floor in
// the 7.0 ladder before this reading, where 6.11.3 routed them CRITICAL
// (SAFE-1, tests/fixtures/router/look-word-floor-keys.json). The word reading
// of the tier below keeps the looser test: it only decides T0 against T1 or
// T2, and the floor is decided here.
const LEAD_WORDS = String.raw`(?:(?:please|pls|kindly|just|also|now|then|ok|okay|hi|hey|can|could|would|will|you|we|i|i'd|id|like|want|wanna|need|to|let's|lets|us|quickly)\s+)*`;
const STYLE_LEAD_VERB = new RegExp(String.raw`^${LEAD_WORDS}(?:${STYLE_VERB.source.slice(5, -3)})\s+(.{1,160})$`);
const MOVE_LEAD_VERB = new RegExp(String.raw`^${LEAD_WORDS}(?:move|moving|reposition|repositioning|shift|shifting)\s+(.{1,160})$`);
const RENAME_LEAD_VERB = new RegExp(String.raw`^${LEAD_WORDS}(?:rename|renaming|relabel|relabelling|relabeling)\s+(.{1,160})$`);
const TRANSLATE_LEAD_VERB = new RegExp(String.raw`^${LEAD_WORDS}(?:translate|translating|locali[sz]e|locali[sz]ing)\s+(.{1,160})$`);
const STYLE_TARGET_WORD = new RegExp(`^(?:${STYLE_TARGET.source.slice(5, -3)}|${WORDING_TARGET.source.slice(5, -3)})$`);
const COLOUR_VALUE = String.raw`(?:(?:dark|light|pale|bright|deep|soft|muted|darker|lighter|brighter|softer|brand)\s+)*(?:red|blue|green|black|white|gr[ae]y|orange|purple|yellow|pink|navy|teal|gold|silver|maroon|brown|beige|cream|cyan|magenta|violet|indigo|turquoise|crimson|lime|olive|charcoal|transparent|#[0-9a-f]{3,8})(?:\s+(?:colou?r|shade|tone))?`;
const QUOTED = String.raw`(?:["“][^"“”\n]{1,60}["”]|['‘][^'‘’\n]{1,60}['’])`;
const POSITION = String.raw`(?:the\s+)?(?:very\s+)?(?:top|bottom|left|right|cent(?:re|er)|middle)(?:[\s-]+(?:left|right|cent(?:re|er)))?(?:\s+(?:corner|side|edge))?`;
const LOOK_VALUE = String.raw`(?:(?:a\s+|the\s+)?${COLOUR_VALUE}|the\s+brand\s+colou?rs?|\d+(?:\.\d+)?\s*(?:px|pt|rem|em|%|dp|sp)?|bold|italic|regular|uppercase|lowercase|title case|sentence case|serif|sans[- ]serif|monospace|${QUOTED}|${POSITION}|${LOOK_WORDS})`;
const LOOK_TRAILER = String.raw`(?:\s+(?:a (?:bit|little|lot|touch)|slightly)|\s+(?:on|for|in)\s+(?:mobile|phones?|desktop|tablets?|small screens|dark mode|light mode)|\s+(?:please|pls|too|again|now|thanks))*`;
const LANGUAGE = String.raw`(?:hindi|english|spanish|french|german|tamil|telugu|marathi|bengali|gujarati|kannada|malayalam|punjabi|urdu|arabic|chinese|japanese|korean|portuguese|italian|russian)`;
const STYLE_VALUE_END = new RegExp(String.raw`^(.*?)(?:\s+(?:from\s+${LOOK_VALUE}\s+)?to\s+${LOOK_VALUE})?${LOOK_TRAILER}$`);
const MOVE_PLACE_END = new RegExp(String.raw`^(.*?)\s+(?:to\s+${POSITION}(?:\s+(?:of|on|in)\s+(.+?))?|(?:to|above|below|beside|under|over|underneath|next to|on top of|to the (?:left|right) of)\s+(.+?))${LOOK_TRAILER}$`);
const RENAME_LABEL_END = new RegExp(String.raw`^(.*?)\s+(?:to|as)\s+(${QUOTED}|[a-z0-9][\w'-]*(?:\s+[a-z0-9][\w'-]*){0,3})${LOOK_TRAILER}$`);
const TRANSLATE_END = new RegExp(String.raw`^(.*?)(?:\s+(?:in)?to\s+${LANGUAGE})?${LOOK_TRAILER}$`);
// The words that join the parts of a name: "the colour of the checkout page header".
const NAME_JOINS = new Set(["of", "on", "in", "at", "for", "inside", "within"]);
const NOT_IN_A_STYLE_NAME = new Set([...NOT_IN_A_NAME, "that", "which", "who", "whom", "whose", "where", "what", "how", "why", "whether", "and", "or", "but", "then", "plus", "also", "not", "without"]);
// A new label is a few words with no purpose, condition or person in them:
// "Pay now", "Sign in", not "Pay later to give everyone credit".
const NOT_IN_A_LABEL = new Set(["to", "so", "while", "whilst", "that", "which", "because", "for", "with", "without", "by", "if", "when", "unless", "until", "and", "or", "but", "then",
  "everyone", "everybody", "anyone", "anybody", "nobody", "someone", "somebody", "people", "guests", "guest", "users", "customers", "members", "visitors", "all", "every", "any", "free"]);
const CONTROLS = new Set(["button", "buttons", "link", "links", "tab", "tabs", "icon", "icons", "logo", "logos", "banner", "banners", "item", "items"]);
const LABELLED = new Set(["button", "buttons", "link", "links", "tab", "tabs", "item", "items", "heading", "headings", "title", "titles", "section", "sections"]);
const TRANSLATED = new Set([...PAGE_THINGS, "email", "emails"]);
function nameWords(phrase) {
  return phrase.split(" ").map((word) => word.replace(/^[^a-z0-9#]+|[^a-z0-9]+$/g, "").replace(/'s$/, "")).filter(Boolean);
}
// One noun phrase of a name: a determiner, then at most four words, none an
// action, a person or a joining word, ending on something on the page or a
// style or wording word. After the first style or wording word only page
// things and other such words follow ("the message text", not "the colour
// hiding total").
function namePart(words, ends) {
  const name = DETERMINERS.has(words[0]) ? words.slice(1) : words;
  if (name.length < 1 || name.length > 4 || name.some((word) => NOT_IN_A_STYLE_NAME.has(word) || DETERMINERS.has(word))) return null;
  const last = name.at(-1);
  if (!ends.has(last) && !STYLE_TARGET_WORD.test(last)) return null;
  const first = name.findIndex((word) => STYLE_TARGET_WORD.test(word));
  if (first !== -1 && !name.slice(first + 1).every((word) => PAGE_THINGS.has(word) || STYLE_TARGET_WORD.test(word))) return null;
  return { target: first !== -1, last };
}
// A name of at most three parts joined by "of", "on", "in", "at" or "for", or
// null. `ends` is what a part may end on.
function readName(phrase, ends = PAGE_THINGS) {
  if (!phrase) return null;
  const parts = [[]];
  for (const word of nameWords(phrase)) {
    if (NAME_JOINS.has(word) && parts.at(-1).length) parts.push([]);
    else parts.at(-1).push(word);
  }
  if (parts.length > 3 || parts.some((part) => part.length === 0)) return null;
  const read = parts.map((part) => namePart(part, ends));
  return read.every(Boolean) ? { target: read.some((part) => part.target), head: read[0].last } : null;
}
const styleOrWordingChange = (clause) => {
  const end = STYLE_VALUE_END.exec(STYLE_LEAD_VERB.exec(clause)?.[1] ?? "");
  return Boolean(end && readName(end[1])?.target);
};
// A place that is a whole page or screen: a move "to" it (or to a position on
// it) may take the control to another page, which changes who can reach it.
const WHOLE_PAGES = new Set(["page", "pages", "screen", "screens", "view", "portal", "site", "profile", "dashboard"]);
const moveOfControl = (clause) => {
  const body = MOVE_LEAD_VERB.exec(clause)?.[1] ?? "";
  const end = MOVE_PLACE_END.exec(body);
  if (!end || !CONTROLS.has(readName(end[1])?.head)) return false;
  const place = end[2] ?? end[3];
  if (!place) return true;
  const name = readName(place);
  if (!name) return false;
  // "to <a place>" (not a position such as "to the top right") moves the control elsewhere.
  if (end[3] !== undefined && /^to\s+(?!the (?:left|right) of\b)/.test(body.slice(end[1].length).trimStart())) return false;
  return !WHOLE_PAGES.has(name.head);
};
const renameOfControl = (clause) => {
  const end = RENAME_LABEL_END.exec(RENAME_LEAD_VERB.exec(clause)?.[1] ?? "");
  return Boolean(end && LABELLED.has(readName(end[1])?.head) && (/^["“'‘]/.test(end[2]) || !end[2].split(" ").some((word) => NOT_IN_A_LABEL.has(word))));
};
const translationOfPage = (clause) => {
  const end = TRANSLATE_END.exec(TRANSLATE_LEAD_VERB.exec(clause)?.[1] ?? "");
  return Boolean(end && readName(end[1], TRANSLATED));
};
// A typo clause names the typo and where it is: an action, a person or a
// purpose in it ("to let anyone in", "so guests get in free") is more.
const NOT_IN_A_TYPO = new Set([...[...NOT_IN_A_NAME].filter((word) => !["in", "on", "at", "with", "for", "to", "from", "by", "into", "onto", "via", "through", "after", "before", "as", "like", "than", "is", "are", "was", "were", "be", "it"].includes(word)), "so", "while", "whilst", "unless", "until", "because"]);
const typoOnly = (clause) => TYPO.test(clause) && !clause.split(" ").some((word) => NOT_IN_A_TYPO.has(word.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")));
// Words that mean the change acts on the protected thing itself.
const ACTS_ON =
  /\b(?:charg(?:e|es|ed|ing)|refunds?|cards?|cardholders?|stripe|paypal|razorpay|upi|webhooks?|tokens?|sessions?|passwords?|passkeys?|oauth|otp|2fa|mfa|verif(?:y|ies|ied|ication)|redirect(?:s|ed|ing)?|permissions?|roles?|access|endpoints?|apis?|validat(?:e|es|ed|ion)|rate[- ]limit\w*|stor(?:e|es|ed|ing)|sav(?:e|es|ed|ing)|delet(?:e|es|ed|ing)|logic|providers?|credentials?|secrets?|encrypt\w*|hash\w*|lock(?:out|ed)|attempts?|amounts?|prices?|pricing|tax(?:es)?|currenc(?:y|ies)|totals?|discounts?|coupons?|database|schema|migrat\w*|server|backend|handlers?|middleware|expir\w*|timeouts?|log(?:s|ged|ging)? (?:people |users |them )?(?:in|out) (?:with|using|via)|sign(?:s|ed|ing)? (?:people |users |them )?(?:in|up|out) (?:with|using|via))\b/;
// Adding a new screen, step or method to a protected flow is new protected behaviour.
const ADDS_TO_FLOW =
  /\b(?:add(?:s|ed|ing)?|build(?:s|ing)?|creat(?:e|es|ed|ing)|introduc(?:e|es|ed|ing)|implement(?:s|ed|ing)?|new)\b[^.;!?\n]{0,40}?\b(?:screens?|pages?|flows?|steps?|options?|methods?|fields?|forms?|providers?|features?|settings?|endpoints?|routes?|buttons? (?:that|to|for))\b/;
// A clause that reports something broken is a fix of behaviour, not a look.
const REPORTS_BROKEN =
  /\b(?:broken|breaks?|doesn'?t work|does not work|not working|fails?|failing|failed|errors?|crash(?:es|ed|ing)?|bug|stuck|wrong (?:amount|user|account|page)|can'?t|cannot)\b/;

// A look or wording that depends on who the person is or what the system
// knows is behaviour: "tell users whether their email is registered", "hidden
// for free users".
const DEPENDS_ON =
  /\b(?:whether|unless|depending on|based on|only (?:for|to|when|if)|if (?:they|the user|users|their|the account|the email|the card|the payment)|for (?:free|paid|premium|pro|trial|admin|guest|new|returning|existing|logged[- ]in|signed[- ]in|logged[- ]out|signed[- ]out) (?:users?|customers?|members?|accounts?|people|staff|students))\b/;
// Moving a control on its page, renaming it or translating a page is a look
// or a wording. Moving a page itself changes where people go, so it is not.
const MOVE_CONTROL =
  /\b(?:move|moving|reposition\w*|shift|shifting)\b[^.;!?\n]{0,40}?\b(?:buttons?|links?|tabs?|icons?|logos?|banners?|menu items?)\b[^.;!?\n]{0,30}?\b(?:top|bottom|left|right|cent(?:re|er)|middle|corner|above|below|beside|next to|under|over)\b/;
const RENAME_CONTROL =
  /\b(?:renam(?:e|es|ed|ing)|relabel\w*)\b[^.;!?\n]{0,40}?\b(?:buttons?|links?|tabs?|menu items?|headings?|titles?|sections?)\b/;
const TRANSLATE_PAGE =
  /\b(?:translat(?:e|es|ed|ing)|locali[sz](?:e|es|ed|ing))\b[^.;!?\n]{0,40}?\b(?:pages?|screens?|buttons?|forms?|headers?|banners?|emails?)\b/;
// A typo is wording by definition, with or without a verb beside it.
const TYPO = /\b(?:typos?|misspel\w*|spelling mistakes?)\b/;
const touchesNothingBehind = (clause) =>
  !ACTS_ON.test(clause) && !ADDS_TO_FLOW.test(clause) && !REPORTS_BROKEN.test(clause) && !DEPENDS_ON.test(clause);
// For the tier: the clause reads as a look or a wording.
const presentationalClause = (clause) =>
  touchesNothingBehind(clause)
  && (makeLook(clause) || TYPO.test(clause) || MOVE_CONTROL.test(clause) || RENAME_CONTROL.test(clause) || TRANSLATE_PAGE.test(clause)
    || ((STYLE_TARGET.test(clause) || WORDING_TARGET.test(clause)) && STYLE_VERB.test(clause)));
// For the protected floor: the clause is only a look or a wording of the
// thing it names, with nothing after the name but a look value.
const namesOnlyClause = (clause) =>
  touchesNothingBehind(clause)
  && (makeLook(clause) || typoOnly(clause) || moveOfControl(clause) || renameOfControl(clause) || translationOfPage(clause) || styleOrWordingChange(clause));
// A greeting or a word of thanks does no work: "hi, make the login button bigger".
const FILLER_WORDS = new Set(["hi", "hey", "hello", "ok", "okay", "thanks", "thank", "you", "cheers", "please", "pls", "quick", "small", "one", "more", "thing", "now", "next", "also", "great", "cool", "nice", "just", "again", "sorry", "yes", "sure"]);
const fillerClause = (clause) => clause.split(" ").every((word) => FILLER_WORDS.has(word.replace(/[^a-z]/g, "")));

/**
 * The nameable protected domains this request only names: every clause of the
 * request changes how something looks or what it says (or is a greeting), and
 * acts on nothing behind it. `patterns` maps a domain id to its detection
 * pattern.
 */
export function namedOnlyDomains(text, domains, patterns) {
  const candidates = domains.filter((id) => NAMEABLE_DOMAINS.includes(id) && patterns[id]);
  if (candidates.length === 0) return [];
  // Money, sessions or access acted on anywhere in the request keeps the
  // floor, even in a clause that does not repeat the protected word: "change
  // the checkout header colour and charge the card first".
  const whole = compact(text);
  if (ACTS_ON.test(whole) || ADDS_TO_FLOW.test(whole)) return [];
  // So does any other clause that is not a look or a wording. No word list
  // knows every everyday way to change sign-in or payments: "stop asking for
  // the one-time code", "let anyone in", "skip the stock check" and "make them
  // free" each sat beside a look change and routed T0 (review, 11 December).
  const parts = clauses(text);
  if (!parts.every((clause) => namesOnlyClause(clause) || fillerClause(clause))) return [];
  return candidates.filter((id) => parts.some((clause) => patterns[id].test(clause)));
}

// ---------------------------------------------------------------------------
// Reading the request: T3 work that is not a protected action, T2 behaviour,
// T1 fixes and T0 tidies.

const RELEASE =
  /\b(?:release(?:s|d)?\s+(?:v?\d+\.\d+(?:\.\d+)?|candidates?|builds?)|release candidates?|cut (?:a |the )?release|tag (?:a |the )?release|(?:ship|publish|release|launch)(?:es|ed|ing)?\s+(?:version\s+|v)?\d+\.\d+(?:\.\d+)?|milestones?|go(?:es|ing)? live|launch(?:es|ed|ing)? (?:it |the app |the site |the product )?(?:to|for) (?:everyone|all users|customers|the public|production))\b/;
const OVERHAUL =
  /\b(?:overhaul(?:s|ed|ing)?|re-?architect\w*|re-?platform\w*|redesign(?:s|ed|ing)? (?:the )?(?:whole|entire|app|site|platform|product|system)|(?:rewrite|redraw|redo|revamp)(?:s|ing)? (?:the )?(?:[\w-]+ ){0,3}?(?:app|site|website|platform|product|system|backend|frontend|design package|codebase)|(?:rebuild|redo|remake|recreate|rewrite)\w* [^.;!?\n]{0,40}?from scratch)\b/;
const DATA_MIGRATION =
  /\b(?:migrat(?:e|es|ed|ing|ion|ions)\b[^.;!?\n]{0,60}?\b(?:data|rows?|records?|tables?|database|db|users|accounts|storage|schema)|backfill(?:s|ed|ing)?|data migrations?|schema migrations?)\b/;
// "Bump expo to 52" is an upgrade; "bump the font size to 16", "bump the
// timeout to 30 seconds" and "move it to 9:15" are not, and with T3's depth
// floor each would cost an approach stage.
const FRAMEWORKS = String.raw`(?:react native|react|next\.?js|expo|node|python|django|rails|android sdk|ios sdk|swift|kotlin|gradle|angular|vue|svelte|framework)`;
const NOT_A_VERSION = String.raw`(?:font|fonts|sizes?|timeouts?|limits?|padding|margins?|width|height|delays?|intervals?|retries|count|max|min|maximum|minimum|thresholds?|spacing|radius|opacity|volume|zoom|reminders?|alarms?|schedules?|times?)`;
const UNIT = String.raw`(?:am|pm|%|px|pt|dp|sp|rem|em|ms|s|secs?|seconds?|mins?|minutes?|h|hrs?|hours?|days?|weeks?|months?|ist|utc|gmt|o'?clock|items?|rows?|results?|per|x)`;
const MAJOR_UPGRADE = new RegExp([
  String.raw`\b(?:upgrad(?:e|es|ed|ing)|bump(?:s|ed|ing)?)\b(?:(?!\b${NOT_A_VERSION}\b)[^.;!?\n]){0,50}?\bto\s+(?:version\s+|v)?\d+(?![.:\d])(?!\s*${UNIT}\b)`,
  String.raw`\bmajor (?:version )?(?:upgrade|bump)\b`,
  String.raw`\b(?:upgrad(?:e|es|ed|ing)|migrat(?:e|es|ed|ing))\b[^.;!?\n]{0,30}?\b${FRAMEWORKS}\b`,
  String.raw`\b(?:mov(?:e|es|ing)|switch(?:es|ed|ing)?)\b[^.;!?\n]{0,30}?\bto ${FRAMEWORKS}\s+(?:version\s+|v)?\d`,
].join("|"));

const ADD_LEAD =
  /\b(?:add(?:s|ed|ing)?|introduc\w*|creat(?:e|es|ed|ing)|build(?:s|ing)?|implement\w*|support(?:s|ed|ing)?|enabl\w*|allow(?:s|ed|ing)?|let|lets|integrat\w*|connect(?:s|ed|ing)?|hook(?:s|ed)? up|new|start(?:s)? (?:listening|recording|capturing)|keep(?:s|ing)?|send(?:s|ing)?|post(?:s|ed|ing)?|sync(?:s|ed|ing)?|save(?:s|d)? (?:it |them )?(?:to|for|later)|offer(?:s)?|show(?:s)? (?:a |an )?(?:new )?(?:notification|reminder|prompt|badge|banner|warning)|remind(?:s)?|notif(?:y|ies))\b/;
const BEHAVIOUR = Object.freeze([
  ["setting", /\b(?:settings?|preferences?|toggles?|opt[- ]?(?:in|out)s?|(?:turn|switch) (?:it |them )?off|options? (?:to|for|that))\b/],
  ["state", /\b(?:new|add(?:s|ed|ing)?|creat(?:e|es|ed|ing)|build(?:s|ing)?)\b[^.;!?\n]{0,40}?\b(?:screens?|pages?|views?|tabs?|modals?|dialogs?|flows?|steps?|states?|status(?:es)?|modes?|wizards?|sections?)\b/],
  ["queue", /\b(?:(?<!\b(?:for|on|of|in|from|about) (?:the |a |our |this )?)queues?|outbox(?:es)?|retr(?:y|ies|ying)|backoff|background (?:jobs?|tasks?|workers?)|workers?|cron|scheduled? (?:jobs?|tasks?|sends?)|(?:send|sync|upload)(?:s)? (?:it |them )?later|offline|in order|fail(?:s|ed)? to send)\b/],
  // A capture path is a way in for something people make: not every mention
  // of recordings or uploads ("an index on recordings.user_id", "a log line
  // when the upload fails") adds one.
  ["capture", /\b(?:capture|captures|capturing|share[- ]?sheets?|share (?:extensions?|targets?)|imports? (?:from|of)|(?:upload|record(?:ing)?|capture|scan) (?:buttons?|flows?|paths?|screens?|modes?)|start(?:s|ed)? (?:listening|recording|capturing)|listen(?:s|ing)? (?:as soon|when|on open|automatically)|microphone|camera|scan(?:s|ning)? (?:a |the )?(?:receipts?|documents?|codes?|qr)|voice[- ]notes?|dictation|takes? (?:is|are) speech)\b/],
  ["data field", /\b(?:fields?|columns?|attributes?|properties|property|due dates?)\b/],
  ["integration", /\b(?:integrat(?:e|es|ed|ing|ion|ions)|webhooks?|third[- ]party|slack|zapier|twilio|sendgrid|notion|jira|github api|google (?:calendar|drive|sheets)|connect(?:s|ion)? (?:to|with)|sync(?:s|ed|ing)? (?:with|to)|api (?:calls?|integration))\b/],
  ["agent tool", /\b(?:(?:agent|assistant|mcp|llm|model) tools?|tools? (?:that|for|so) (?:the )?(?:agent|assistant|model)|mcp servers?|tool (?:calls?|use) for)\b/],
  ["action", /\b(?:(?:let|lets|allow|allows|enable|enables)\s+(?:users?|people|customers|members|staff|students|teachers|admins?|the (?:user|owner|team)|(?:other )?tools?|agents?|clients?)|add (?:a |an )?(?:delete|undo|edit|archive|share|export|download|duplicate|search|filter|sort|reply|comment|invite|notifications?|reminders?|emails?)\b|(?:send|post|email|notify|remind)(?:s|ed|ing)? (?:a |an |the )?(?:users?|people|customers|team|channel|messages?|emails?|notifications?|reminders?|digest))/],
  ["endpoint", /\b(?:new|add(?:s|ed|ing)?|build(?:s|ing)?|creat(?:e|es|ed|ing))\b[^.;!?\n]{0,30}?\b(?:endpoints?|api routes?|routes?|commands?|subcommands?|clis?|command-line tools?|cli (?:commands?|flags?)|exporters?|importers?)\b/],
]);
const FIX =
  /\b(?:fix(?:es|ed|ing)?|correct(?:s|ed|ing)?|repair(?:s|ed|ing)?|resolv(?:e|es|ed|ing)|broken|bug(?:s|gy)?|regression|off by one|crash(?:es|ed|ing)?|wrong|incorrect|doesn'?t (?:work|show|load|save)|does not|not working|fail(?:s|ed|ing)?|errors?|late|early|missing|stuck|follow-?up)\b/;
const TIDY =
  /\b(?:renam(?:e|es|ed|ing)|typos?|spelling|reword\w*|formatting|reformat\w*|lint\w*|whitespace|comments?|docs?|documentation|readme|changelog|refactor\w*|clean(?:s|ed|ing)? ?up|tidy\w*|dead code|config(?:uration)? values?|default (?:[\w-]+ ){0,3}?(?:values?|limits?|sizes?|timeouts?))\b|\b(?:change|set|bump|raise|lower|increase|decrease)\b[^.;!?\n]{0,50}?\b(?:from\s+\d+\s+)?to\s+\d+\b/;

/**
 * Read the request's words for a tier. `protectedDomains` are the router's
 * protected actions (already without names-only matches). Returns the floor
 * (T3 for a protected action), the reading below it, the kind of work and
 * the reasons. `mode` is the word router's depth, used only when no rule
 * settles the reading.
 */
export function readRequest(text, { protectedDomains = [], changeShape = null, mode = null, newProduct = false, newSystem = false, maintenance = false, named = [] } = {}) {
  const lower = compact(text);
  const reasons = [];
  const floor = protectedDomains.length > 0 ? "T3" : null;
  if (floor) reasons.push(...protectedDomains.map((id) => `protected:${id}`));

  const parts = clauses(lower);
  const behaviour = new Set();
  let fix = false;
  let tidy = false;
  for (const clause of parts) {
    const looks = presentationalClause(clause);
    if (TIDY.test(clause) || looks) tidy = true;
    // A clause adds behaviour when an adding verb leads to a behaviour noun;
    // one that only changes a look or reports a fault adds nothing.
    const adds = ADD_LEAD.test(clause) && !looks
      ? BEHAVIOUR.filter(([, pattern]) => pattern.test(clause)).map(([name]) => name)
      : [];
    for (const name of adds) behaviour.add(name);
    // Only a clause that fixes and adds nothing is a fix: "retries failed
    // deliveries" adds a queue, it does not repair one.
    if (FIX.test(clause) && adds.length === 0) fix = true;
  }

  let reading = null;
  let kind = null;
  const shape = changeShape?.shape ?? null;
  const overhaul = shape === "major_overhaul" || OVERHAUL.test(lower);
  // A release, an overhaul, a data migration or a major upgrade is T3.
  if (RELEASE.test(lower)) { reading = "T3"; kind = "release"; reasons.push("release"); }
  else if (overhaul) { reading = "T3"; kind = "overhaul"; reasons.push("overhaul"); }
  else if (DATA_MIGRATION.test(lower)) { reading = "T3"; kind = "migration"; reasons.push("data migration"); }
  else if (MAJOR_UPGRADE.test(lower)) { reading = "T3"; kind = "upgrade"; reasons.push("major upgrade"); }
  // A new product, or a new kind of system inside one (something live, an
  // agent that remembers people, a simulation), is new behaviour throughout:
  // T2, with the full walk and its hold. Its first release is T3.
  const product = maintenance ? null : newProduct ? "new_product" : newSystem ? "new_system" : null;
  if (product) reasons.push(product === "new_product" ? "new product" : "new kind of system");
  // The hard stop of decision 11 holds for new products and overhauls even
  // when a release in the same request names the T3: "overhaul the settings
  // screens and release 2.0.0" is read as a release and still holds.
  const hold = Boolean(product) || overhaul;
  if (reading) {
    // T3 is settled above.
  } else if (product) {
    reading = "T2"; kind = product;
  } else if (behaviour.size > 0 && !maintenance) {
    reading = "T2"; kind = "new_behaviour";
    reasons.push(...[...behaviour].map((name) => `adds ${name}`));
    if (fix) reasons.push("promoted: a fix that adds behaviour");
  } else if (["new_feature", "replacement", "coordinated_cross_system_change"].includes(shape) && !maintenance) {
    reading = "T2"; kind = "new_behaviour"; reasons.push(`change shape ${shape}`);
  } else if (fix && !maintenance && !(named.length > 0 && tidy && !REPORTS_BROKEN.test(lower))) {
    reading = "T1"; kind = "fix"; reasons.push("fix or tweak");
  } else if (tidy || maintenance || named.length > 0) {
    reading = "T0"; kind = "tidy"; reasons.push(named.length > 0 ? `names ${named.join(", ")} only` : "tidy");
  } else if (floor) {
    reasons.push("the protected floor decides");
  } else if (mode && TIER_FOR_MODE[mode]) {
    reading = TIER_FOR_MODE[mode]; reasons.push(`no rule settled it; depth ${mode}`);
  }
  // The floor wins; the reading is kept beside it so the session sees both.
  // A reading taken from the depth alone is marked, so the session knows no
  // rule settled it.
  const fromDepth = reading !== null && kind === null && !floor;
  return { tier: maxTier(floor, reading), floor, reading, kind, hold, protected: [...protectedDomains], from_depth: fromDepth, reasons };
}

/**
 * Decision 11: hard stop for the brief, journey map and walk on new products
 * and overhauls; a short walk for new behaviour; nothing for fixes and tidies.
 * A protected action that is neither a fix nor a tidy changes behaviour
 * someone relies on, so it is walked too. A release, migration or upgrade
 * changes no journey on purpose; its proof is the differential test.
 */
export function walkFor(kind, { protectedAction = false, hold = false } = {}) {
  if (hold || kind === "new_product" || kind === "new_system" || kind === "overhaul") return "hold";
  if (kind === "new_behaviour") return "short";
  if (protectedAction && (kind === null || kind === undefined)) return "short";
  return "none";
}

// ---------------------------------------------------------------------------
// Reading the files a change touches.

// "SignInView", "sign_in" and "CheckOut" are split into two words; they are
// joined again, so a file named for sign-in in camel case is read as one.
const JOINED = /\b(?:(sign|log) (in|up|out|on)|(check) (out)|(pay) (wall))\b/g;
const splitWords = (segment) => segment
  .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
  .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
  .toLowerCase()
  .split(/[^a-z0-9]+/)
  .filter(Boolean)
  .join(" ")
  .replace(JOINED, (match) => match.replace(" ", ""))
  .split(" ")
  .filter(Boolean);

// Logic words: a file named for them acts on the protected thing.
const LOGIC_TOKENS = Object.freeze({
  authentication: ["auth", "authentication", "authn", "oauth", "sso", "saml", "oidc", "passport", "jwt", "session", "sessions", "password", "passwords", "passkey", "passkeys", "mfa", "otp", "totp", "credential", "credentials"],
  authorization: ["authz", "authorization", "permission", "permissions", "rbac", "acl", "acls", "policy", "policies", "rls", "entitlement", "entitlements"],
  payments: ["billing", "stripe", "razorpay", "paypal", "refund", "refunds", "invoice", "invoices", "subscription", "subscriptions", "wallet", "charge", "charges", "revenuecat"],
  sensitive_data: ["pii", "secret", "secrets", "keychain", "vault", "encryption", "crypto", "kms", "gdpr", "redact", "redaction"],
  device_lock_screen: ["lockscreen", "keyguard", "overlay", "overlays", "accessibility", "deviceadmin"],
  safety_hook: ["safety", "guard", "guards", "guardrail", "guardrails", "approval", "approvals"],
});
// Page-name words: they set the floor unless the file is only a component that draws the page.
const PAGE_TOKENS = Object.freeze({
  authentication: ["login", "logout", "signin", "signup", "signout"],
  payments: ["checkout", "payment", "payments", "paywall", "pricing"],
});
// Words in a screen's code that do what the page is for: a token, a session,
// a code, a charge, an amount, a redirect. A diff that adds or removes one
// changes what the screen does, not how it looks.
const ACTING_CODE_WORDS = new Set([
  ...Object.values(LOGIC_TOKENS).flat(),
  "token", "tokens", "cookie", "cookies", "verify", "verified", "verification", "validate", "validation",
  "redirect", "redirects", "biometric", "biometrics",
  "role", "roles", "admin", "amount", "amounts", "price", "prices", "total", "totals", "currency", "tax",
  "discount", "discounts", "coupon", "coupons", "cvv", "fetch", "axios", "api", "endpoint", "mutation", "mutate",
]);
const UI_DIRS = new Set(["components", "component", "screens", "screen", "pages", "views", "view", "ui", "widgets", "layouts", "layout", "styles", "theme", "templates", "assets", "public", "static"]);
const STYLE_FILE = /\.(?:css|scss|sass|less|styl|svg|png|jpe?g|gif|webp|avif|ico|ttf|otf|woff2?|eot|mp3|mp4|wav|lottie)$/i;
const DOC_FILE = /\.(?:md|mdx|txt|rst|adoc)$/i;
// Markdown that a model reads as instructions is behaviour, not docs.
const PROMPT_TEXT = /(?:^|\/)(?:skills|agents|commands|prompts|rules|\.claude|\.codex|\.cursor|\.agents)\/|(?:^|\/)(?:AGENTS|CLAUDE|GEMINI|REVIEW)\.md$|(?:^|\/)SKILL\.md$/;
const TEST_FILE = /(?:^|\/)(?:__tests__|tests?|spec|specs|e2e|__mocks__|fixtures)\/|\.(?:test|spec)\.[a-z0-9]+$|_test\.(?:go|py)$|(?:^|\/)test_[^/]+\.py$/i;
const LOCKFILE = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|poetry\.lock|Pipfile\.lock|Cargo\.lock|Gemfile\.lock|Podfile\.lock|go\.sum|composer\.lock|uv\.lock)$/;
const DEPENDENCY_MANIFEST = /(?:^|\/)(?:package\.json|requirements[^/]*\.txt|pyproject\.toml|Pipfile|Cargo\.toml|go\.mod|Gemfile|Podfile|build\.gradle(?:\.kts)?|composer\.json)$/;
const CONFIG_FILE = /\.(?:json|ya?ml|toml|ini|cfg|conf|properties|plist|env\.example)$/i;
const CI_INSTALL =
  /(?:^|\/)(?:\.github\/workflows\/|\.github\/actions\/|\.gitlab-ci\.ya?ml$|\.circleci\/|Jenkinsfile$|azure-pipelines\.ya?ml$|bitbucket-pipelines\.ya?ml$|\.buildkite\/|ci\/|developer-update\/|\.claude-plugin\/|\.codex-plugin\/|\.cursor-plugin\/)|(?:^|\/)(?:install|installer|setup|self-update|update|rollback|uninstall|bootstrap|build-package|release)[\w.-]*\.(?:m?js|cjs|ts|sh|py|ps1|command)$|(?:^|\/)(?:plugin|marketplace)\.json$|(?:^|\/)(?:Dockerfile|docker-compose\.ya?ml|wrangler\.toml|vercel\.json|netlify\.toml|fly\.toml|eas\.json|app\.ya?ml|Procfile)$/;
const SAFETY_HOOK_PATH =
  /(?:^|\/)(?:\.git\/hooks|\.husky|\.claude\/hooks|\.codex\/hooks)\/|^hooks\/(?!use)[^/]+\.(?:m?js|cjs|sh|py|json)$|(?:^|\/)hooks\.json$|(?:^|\/)\.claude\/settings[^/]*\.json$|(?:^|\/)\.pre-commit-config\.ya?ml$|(?:^|\/)lefthook\.ya?ml$|[\w-]+[-_]hook\.(?:m?js|cjs|ts|sh|py)$|(?:^|\/)critical-commands?\.[a-z]+$/;
const DEVICE_MANIFEST = /(?:^|\/)AndroidManifest\.xml$|(?:^|\/)Info\.plist$|\.entitlements$/;
const DEVICE_PERMISSION = /SYSTEM_ALERT_WINDOW|USE_FULL_SCREEN_INTENT|showWhenLocked|turnScreenOn|DISABLE_KEYGUARD|BIND_ACCESSIBILITY_SERVICE|BIND_DEVICE_ADMIN|TYPE_APPLICATION_OVERLAY|NSFaceIDUsageDescription|keychain-access-groups/;
const MIGRATION_PATH = /(?:^|\/)(?:migrations?|migrate|alembic|flyway|liquibase|db\/schema|supabase\/migrations)\/|\.sql$|(?:^|\/)schema\.(?:prisma|rb|sql|graphql)$/i;
const DESTRUCTIVE_SQL = /\b(?:drop\s+(?:table|column|schema|database|index|view)|truncate\b|delete\s+from|alter\s+table\s+\S+\s+drop|remove_column|drop_table|dropTable|dropColumn|removeColumn|deleteMany\(\s*\{\s*\}\s*\))/i;
const NEW_SURFACE_PATH = /(?:^|\/)(?:routes?|api|endpoints?|handlers|controllers|screens?|pages|app|views|tools|commands|skills|jobs|workers|queues|webhooks|integrations|settings)\//i;
const NEW_SURFACE_CODE = /^\+(?!\+\+).*?(?:\b(?:app|router|server)\.(?:get|post|put|patch|delete|route)\(|export\s+(?:async\s+)?function\s+(?:GET|POST|PUT|PATCH|DELETE)\b|registerTool\(|server\.tool\(|\.addCommand\(|new\s+Queue\(|createQueue\(|\bsettings?\.\w+\s*=|ALTER\s+TABLE\s+\S+\s+ADD\b|addColumn\(|add_column\b)/m;
const MAJOR_BUMP = /^-\s*"([^"]+)":\s*"[~^]?(\d+)\.[^"]*",?\s*$[\s\S]*?^\+\s*"\1":\s*"[~^]?(\d+)\.[^"]*",?\s*$/m;

const fileList = (files) => (files ?? []).map((file) => (typeof file === "string" ? { path: file, status: "M" } : { status: "M", ...file }))
  .filter((file) => typeof file.path === "string" && file.path.trim())
  .map((file) => ({ ...file, path: file.path.replace(/\\/g, "/").replace(/^\.\//, "") }));

/** The protected domain a path touches, or null. */
export function protectedPath(filePath, { patch = "" } = {}) {
  const p = String(filePath).replace(/\\/g, "/");
  if (TEST_FILE.test(p)) return null;
  if (CI_INSTALL.test(p)) return "install_ci";
  if (SAFETY_HOOK_PATH.test(p)) return "safety_hook";
  if (DEVICE_MANIFEST.test(p) && DEVICE_PERMISSION.test(patch)) return "device_lock_screen";
  if (MIGRATION_PATH.test(p) && DESTRUCTIVE_SQL.test(patch)) return "destructive_migration";
  if (/(?:^|\/)\.env(?:\.[\w-]+)?$/.test(p) && !/\.example$|\.sample$/.test(p)) return "sensitive_data";
  if (STYLE_FILE.test(p) || DOC_FILE.test(p)) return null;
  const segments = p.split("/");
  const words = segments.flatMap(splitWords);
  for (const [domain, tokens] of Object.entries(LOGIC_TOKENS)) {
    if (words.some((word) => tokens.includes(word))) return domain;
  }
  const uiOnly = segments.slice(0, -1).some((segment) => UI_DIRS.has(segment.toLowerCase())) || /\.(?:vue|svelte|html?)$/i.test(p);
  for (const [domain, tokens] of Object.entries(PAGE_TOKENS)) {
    if (!words.some((word) => tokens.includes(word))) continue;
    // A component that draws the page is its look, unless the change adds or
    // removes what the page does: on a mobile app the sign-in call lives in
    // the screen file itself.
    if (!uiOnly || actsInPatch(patch)) return domain;
  }
  return null;
}

/**
 * True when the changed lines of a file's diff add or remove a word that does
 * what a sign-in or payment page is for. A word on both sides, such as the
 * handler on a restyled button, is not a change.
 */
function actsInPatch(patch) {
  const counts = new Map();
  for (const line of String(patch ?? "").split("\n")) {
    if (!/^[+-]/.test(line) || /^(?:\+\+\+|---)(?: |$)/.test(line)) continue;
    const sign = line[0] === "+" ? 1 : -1;
    for (const word of splitWords(line.slice(1))) {
      if (ACTING_CODE_WORDS.has(word)) counts.set(word, (counts.get(word) ?? 0) + sign);
    }
  }
  return [...counts.values()].some((count) => count !== 0);
}

/**
 * Read the files a change touches (and, when given, its unified diff). Returns
 * the floor, the reading, the kind and the reasons. A file is
 * `{ path, status }` or a path string; status A, M, D or R as git prints it.
 */
export function readFiles(files, { patch = "" } = {}) {
  const list = fileList(files);
  const reasons = [];
  if (list.length === 0) return { tier: null, floor: null, reading: null, kind: null, reasons, protected: [] };
  const protectedHits = [];
  for (const file of list) {
    const domain = protectedPath(file.path, { patch: patchFor(patch, file.path) });
    if (domain) protectedHits.push({ path: file.path, domain });
  }
  const floor = protectedHits.length > 0 ? "T3" : null;
  for (const hit of protectedHits) reasons.push(`protected path ${hit.path} (${hit.domain})`);

  const code = list.filter((file) => !TEST_FILE.test(file.path) && !STYLE_FILE.test(file.path) && !(DOC_FILE.test(file.path) && !PROMPT_TEXT.test(file.path)) && !LOCKFILE.test(file.path));
  let reading = null;
  let kind = null;
  const migrations = list.filter((file) => MIGRATION_PATH.test(file.path) && !TEST_FILE.test(file.path));
  const added = code.filter((file) => file.status === "A" && NEW_SURFACE_PATH.test(file.path));
  const manifestBump = list.some((file) => DEPENDENCY_MANIFEST.test(file.path)) && MAJOR_BUMP.test(patch) && majorBumped(patch);
  if (manifestBump) { reading = "T3"; kind = "upgrade"; reasons.push("major dependency upgrade in the manifest"); }
  else if (migrations.length > 0) {
    // Without the diff a migration may be destructive, so it keeps the higher care.
    const destructive = !patch || migrations.some((file) => DESTRUCTIVE_SQL.test(patchFor(patch, file.path)));
    reading = destructive ? "T3" : "T2";
    kind = destructive ? "migration" : "new_behaviour";
    reasons.push(destructive ? (patch ? "destructive schema change" : "schema or migration change (diff not read)") : "additive schema change");
  } else if (added.length > 0 || NEW_SURFACE_CODE.test(patch)) {
    reading = "T2"; kind = "new_behaviour";
    reasons.push(added.length > 0 ? `new file on a surface: ${added.slice(0, 3).map((file) => file.path).join(", ")}` : "new route, tool, setting or field in the diff");
  } else if (code.length > 0) {
    const onlyConfig = code.every((file) => CONFIG_FILE.test(file.path) && !DEPENDENCY_MANIFEST.test(file.path) && !PROMPT_TEXT.test(file.path));
    reading = onlyConfig ? "T0" : "T1";
    kind = onlyConfig ? "tidy" : "fix";
    reasons.push(onlyConfig ? "config values only" : "code or instructions changed");
  } else {
    reading = "T0"; kind = "tidy";
    reasons.push(list.every((file) => TEST_FILE.test(file.path)) ? "tests only" : list.every((file) => DOC_FILE.test(file.path)) ? "docs only" : "style, docs, tests or lockfile only");
  }
  return { tier: maxTier(floor, reading), floor, reading, kind, reasons, protected: protectedHits };
}

function majorBumped(patch) {
  const removed = new Map();
  for (const line of String(patch).split("\n")) {
    const minus = line.match(/^-\s*"([^"]+)":\s*"[~^>=v]*(\d+)\./);
    if (minus) removed.set(minus[1], Number(minus[2]));
  }
  for (const line of String(patch).split("\n")) {
    const plus = line.match(/^\+\s*"([^"]+)":\s*"[~^>=v]*(\d+)\./);
    if (plus && removed.has(plus[1]) && Number(plus[2]) > removed.get(plus[1])) return true;
  }
  return false;
}

/** The part of a unified diff for one file; the whole diff when it has no per-file headers. */
function patchFor(patch, filePath) {
  const text = String(patch ?? "");
  if (!text) return "";
  const marker = `+++ b/${filePath}`;
  const start = text.indexOf(marker);
  if (start === -1) return /^diff --git /m.test(text) ? "" : text;
  const next = text.indexOf("\ndiff --git ", start);
  return text.slice(start, next === -1 ? undefined : next);
}

// ---------------------------------------------------------------------------
// REVIEW.md triggers: "trigger → check → incident", read from main.

const TRIGGER_LINE = /^\s*(?:[-*]|\d+\.)\s+(.+?)\s*(?:→|->)\s*(.+?)(?:\s*(?:→|->)\s*(.+))?\s*$/;
const STOP = new Set(["the", "a", "an", "or", "and", "of", "to", "in", "on", "for", "with", "any", "new", "changed", "change", "another", "app's", "apps", "its", "is", "are", "be", "that", "this", "each", "every"]);

/** Parse REVIEW.md trigger lines. A line may carry its own tier ("T3"); otherwise a matched trigger asks for T2. */
export function parseReviewTriggers(markdown) {
  const triggers = [];
  for (const line of String(markdown ?? "").split(/\r?\n/)) {
    const match = line.match(TRIGGER_LINE);
    if (!match) continue;
    const [, trigger, check, incident = ""] = match;
    const globs = [...trigger.matchAll(/`([^`]+)`/g)].map((m) => m[1]).filter((value) => /[/*.]/.test(value));
    const plain = trigger.replace(/`[^`]*`/g, " ");
    const alternatives = plain.split(/,|\bor\b|\//i)
      .map((part) => part.toLowerCase().split(/[^a-z0-9'-]+/).filter((word) => word.length > 2 && !STOP.has(word)))
      .filter((words) => words.length > 0);
    const tier = line.match(/\bT([0-3])\b/)?.[0] ?? null;
    triggers.push({ trigger: trigger.trim(), check: check.trim(), incident: incident.trim(), globs, alternatives, tier });
  }
  return triggers;
}

const globToRegExp = (glob) => new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*\/?/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]").replace(/\u0000/g, ".*")}$`);
const wordIn = (text, word) => new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(text);

/** The triggers a change matches, each with the tier it asks for. */
export function matchTriggers(triggers, { text = "", files = [] } = {}) {
  const paths = fileList(files).map((file) => file.path);
  const haystack = `${String(text ?? "")}\n${paths.join("\n")}`;
  const matched = [];
  for (const trigger of triggers ?? []) {
    const byGlob = trigger.globs.some((glob) => paths.some((p) => globToRegExp(glob).test(p)));
    const byWords = trigger.alternatives.some((words) => words.every((word) => wordIn(haystack, word)));
    if (byGlob || byWords) matched.push({ ...trigger, asks: trigger.tier ?? "T2" });
  }
  return matched;
}

// ---------------------------------------------------------------------------
// The whole reading.

/**
 * Classify one change. Every input is optional:
 *   request       the owner's words, already read by the router (`route`), or raw text
 *   route         the router's decision, when the request was routed
 *   files, patch  what the change touches
 *   triggers      parsed REVIEW.md triggers, read from main
 *   followUp      the change continues work already reviewed (a T1 candidate)
 *   addsBehaviour a second reader (the session's model or Jev) says the change adds behaviour
 *   raiseTo       a second reader's tier; it may raise, never lower
 */
export function classifyChange({ request = "", route = null, files = [], patch = "", triggers = [], followUp = false, addsBehaviour = false, raiseTo = null } = {}) {
  const fromFiles = readFiles(files, { patch });
  // The request's reading stands beside the files', and the higher wins, even
  // when the request's came from its depth alone: a reader may raise the tier,
  // never lower it. (Letting the files decide there lost a T2 answer key to a
  // T1 code change in the 11 December replay.)
  const fromRequest = route?.review_tier ?? (request ? readRequest(request) : null);
  const matchedTriggers = matchTriggers(triggers, { text: request, files });
  const reasons = [...(fromRequest?.reasons ?? []), ...fromFiles.reasons, ...matchedTriggers.map((trigger) => `REVIEW.md: ${trigger.trigger} → ${trigger.check}`)];
  const floor = maxTier(fromRequest?.floor, fromFiles.floor, matchedTriggers.filter((trigger) => trigger.asks === "T3").map(() => "T3"));
  let reading = maxTier(fromRequest?.reading, fromFiles.reading, matchedTriggers.map((trigger) => trigger.asks));
  if (followUp && !reading) reading = "T1";
  let promoted = false;
  if (addsBehaviour && rank(reading) < rank("T2")) {
    reading = "T2";
    promoted = true;
    reasons.push("promoted: adds behaviour");
  }
  if (raiseTo && rank(raiseTo) > rank(reading)) {
    reading = raiseTo;
    reasons.push(`raised by a second reader to ${raiseTo}`);
  }
  const tier = maxTier(floor, reading);
  const readKind = (rank(fromRequest?.reading) >= rank(fromFiles.reading) ? fromRequest?.kind : fromFiles.kind) ?? null;
  const kind = promoted && (readKind === "fix" || readKind === "tidy" || readKind === null) ? "new_behaviour" : readKind;
  const protectedAction = floor === "T3";
  return {
    tier,
    name: tier ? TIER_NAMES[tier] : null,
    floor,
    reading,
    promoted,
    kind,
    walk: walkFor(kind, { protectedAction }),
    checks: tier ? [...LADDER_CHECKS[tier]] : [],
    protected: [...(fromRequest?.protected ?? []).map((domain) => ({ path: null, domain })), ...fromFiles.protected],
    triggers: matchedTriggers.map(({ trigger, check, incident, asks }) => ({ trigger, check, incident, tier: asks })),
    reasons,
  };
}
