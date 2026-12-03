/**
 * From 6.8 the prompt hook reads whether the owner's own typed turn already
 * authorises the build.
 *
 * With 6.7 the hook told every new piece of work that "nothing is built until
 * the owner replies, including when the owner asked for defaults". An owner
 * who wrote "You may choose and install the project-local libraries you need
 * and test the actual interface" had replied in advance, and Claude still
 * stopped to ask in three of four runs. The hook now picks its wording from
 * this reading; the model still decides what falls inside the grant.
 *
 * A turn grants the build only when all three hold:
 *
 * 1. it tells the assistant, now and in the owner's own voice, to build the
 *    thing itself (make, build, create, implement, add, extend or set up, with
 *    an object). Writing, drafting, planning, proposing, estimating,
 *    outlining, reviewing or describing a build asks for a document, and so
 *    does "create a proposal". A report of an earlier turn ("last turn I said
 *    go ahead and build"), a question about what was said, what may happen
 *    ("suppose we build", "we could add"), what someone else builds and what
 *    is for later ("next week, go ahead and build") are not instructions;
 * 2. somewhere in the same turn it delegates the means or the go-ahead: "you
 *    may choose/pick/select/install …", "you may use whatever … you need",
 *    "pick and install whatever … you need", "go ahead and build", "don't
 *    wait for me", "no need to check with me", "proceed without asking";
 * 3. it holds nothing back. A hold wins: "don't build", "no edits", "don't
 *    change anything", "show me the design first", "ask me before you
 *    build", "wait for my ok", "just plan", and a go-ahead that covers only
 *    the investigation or the plan. Read-only scope anywhere in the turn is
 *    a hold: "keep this turn read-only", "don't touch the code", "just tell
 *    me", "only a plan".
 *
 * Text inside quotation marks never counts, and neither does permission that
 * is conditional or still to come ("if I say go ahead", "when I later tell
 * you"), or that is reported or remembered ("I said you may", "you were
 * told", "he said", "last turn"). "Use your defaults" and "skip the
 * questions" replace answers, never the owner's look at the plan, so they are
 * not a grant. A bare "build me X" is not one either.
 *
 * Every doubt reads as no grant: the waiting wording is what every request
 * got before 6.8. The reading is of the current typed turn only. Nothing here
 * keeps state, and the hook never stores the result, so a grant cannot carry
 * into a later turn. A grant never accepts a rendered design and never
 * approves a protected action.
 */

// A turn longer than this is not read. A hold could sit anywhere in it, and a
// hostile megabyte prompt must not cost the hook its time limit.
const MAX_TURN_CHARS = 20_000;

const BUILD_VERB = "make|build|create|implement|add|extend|set\\s+up";
const PLAN_WORK = "investigation|investigating|plan|planning|research|exploration|exploring|analysis|review|audit|diagnosis|design|proposal|estimate|outline|report|findings|scoping|discovery";

const straighten = (text) => text
  .replace(/[‘’ʼ]/g, "'")
  .replace(/[“”„«»]/g, "\"");

// Quoted text is someone else's words, a label or a sample, so it is taken
// out before anything is read. A quotation left open cannot be told from the
// owner's own words, and the turn then grants nothing. An apostrophe inside a
// word ("don't", "project's") is not a quotation mark.
const withoutQuotations = (text) => {
  const plain = text.replace(/`[^`]*`/g, " quoted ").replace(/"[^"]*"/g, " quoted ");
  if (plain.includes("\"") || plain.includes("`")) return null;
  return plain.replace(/(?<![A-Za-z0-9])'(?:[^'\n]|(?<=[A-Za-z])'(?=[A-Za-z])){1,300}'(?![A-Za-z0-9])/g, " quoted ");
};

const sentencesOf = (text) => text.split(/(?<=[.!?])\s+|\n+/).map((part) => part.trim()).filter(Boolean);

// "Don't", "no need to" and "without" turn the words after them round.
const NEGATOR = /(?:\bno\s+need\s+to|\b(?:don't|do\s+not|doesn't|won't|shouldn't|should\s+not|mustn't|must\s+not|cannot|can't)(?:\s+(?:need|have)\s+to)?|\bneedn't|\bneed\s+not|\bnever|\bnot(?:\s+to)?|\bwithout)\s+(?:(?:yet|actually|just|even|ever|really|simply)\s+)?(?:go\s+ahead\s+and\s+)?$/i;
const negatedBefore = (sentence, index) => NEGATOR.test(sentence.slice(Math.max(0, index - 48), index));

// "Should we build it?" asks whether. "Can you build it?" asks for it.
const asksWhether = (sentence) => sentence.endsWith("?") && !/^\W*(?:please\s+)?(?:can|could|would|will)\s+you\b/i.test(sentence);

// Permission that depends on a later word from the owner, or is only imagined.
const LATER_WORD = "say|says|said|tell|tells|told|give|gives|given|approve|approves|approved|confirm|confirms|confirmed|agree|agrees|agreed|sign|signs|signed|ok|okay|reply|replies|replied|let|lets|ask|asks|decide|decides|allow|allows|grant|grants|authori[sz]es?|respond|responds|answer|answers|review|reviews|reviewed|see|seen|look|looked|come\\s+back|get\\s+back";
const CONDITIONAL = new RegExp(`\\b(?:if|when|whenever|once|after|unless|until|till|as\\s+soon\\s+as|in\\s+case|provided|assuming|suppose|supposing|imagine)\\s+(?:and\\s+when\\s+)?(?:i|we|he|she|they|the\\s+owner|the\\s+team|someone|anyone)(?:'ve|'m|'d|'ll)?\\s+(?:(?:later|then|ever|do|did|have|has|eventually|first|were\\s+to|should|would|might|can|am|are)\\s+){0,2}(?:${LATER_WORD})\\b`, "i");
const STILL_TO_COME = /\b(?:i|we)\s*(?:will|'ll|may|might|could|would|shall|am\s+going\s+to|'m\s+going\s+to|are\s+going\s+to)\s+(?:[a-z]+\s+){0,2}?(?:say|tell|let\s+you|give\s+you|allow|ask\s+you|decide|confirm)\b|\byou\s+(?:may|can|will|would|could|might)\s+(?:later|eventually|afterwards|in\s+future)\b|\b(?:later|eventually|afterwards|tomorrow|next\s+(?:week|sprint|time|month)|in\s+(?:the\s+)?future|at\s+some\s+point)\b[^.!?\n]{0,40}\byou\s+(?:may|can|will\s+be\s+able\s+to)\b|\b(?:what\s+if|hypothetically|in\s+theory)\b/i;
const notYetGiven = (sentence) => CONDITIONAL.test(sentence) || STILL_TO_COME.test(sentence);

// ------------------------------------------------------------------ not said now

// "Last turn I said go ahead and build" tells what an earlier turn said, and
// "next week, go ahead and build" is for later. Neither is said now, so the
// words after such a marker give neither an instruction nor a delegation. A
// hold among them still holds.
const NOT_SAID_NOW = [
  // "I said", "he said", "you were told", "my manager says".
  "\\b(?:said|told|says)\\b",
  "\\b(?:they|people|users|customers|clients)\\s+say\\b",
  "\\b(?:i|we|you|he|she|they)(?:'d|'ve|\\s+had|\\s+have)?\\s+(?:already\\s+|just\\s+|also\\s+|once\\s+)?(?:asked|instructed)\\s+(?:you|me|us|him|her|them)\\b",
  "\\b(?:i|we|you|he|she|they)\\s+(?:were|was|had\\s+been|have\\s+been)\\s+(?:told|asked|instructed|allowed|authori[sz]ed|permitted|given|cleared)\\b",
  "\\b(?:me|him|her|them|us|you)\\s+(?:saying|telling|asking)\\b",
  "\\b(?:remember|recall)\\s+(?:saying|telling|asking|writing)\\b",
  "\\b(?:i|we|you|he|she|they)\\s+(?:wrote|typed|sent)\\s*(?::|that\\b|to\\s+you\\b|you\\b|before\\b|earlier\\b|above\\b|previously\\b|last\\s+time\\b)",
  // "I authorised you to", "I gave you the go-ahead", "you had my permission".
  // "I've cleared you to install what you need" is permission still in force.
  "\\b(?:i|we)(?:'d|\\s+had)?\\s+(?:already\\s+|just\\s+|also\\s+|once\\s+)?(?:authori[sz]ed|allowed|permitted|cleared|wanted|expected)\\s+you\\s+to\\b",
  "\\b(?:i|we)(?:'d|\\s+had)?\\s+(?:already\\s+|just\\s+|also\\s+|once\\s+)?(?:gave|given)\\s+you\\s+(?:the\\s+|my\\s+|a\\s+)?(?:go[- ]ahead|permission|ok|okay|approval|green\\s+light)\\b",
  "\\bhad\\s+(?:my|our|the)\\s+(?:permission|go[- ]ahead|ok|okay|approval|green\\s+light)\\b",
  "\\b(?:it\\s+)?was\\s+(?:agreed|decided|stated|written)\\s+that\\b",
  // "Quoting myself: go ahead and build."
  "\\bquot(?:e|ing)\\s+(?:myself|me|my)\\b|\\bto\\s+quote\\b|\\bmy\\s+(?:exact\\s+)?words\\s+(?:were|was)\\b|\\bword\\s+for\\s+word\\b|\\bverbatim\\b",
  // "Last turn", "in my last message", "earlier I", "the earlier instruction".
  "\\blast\\s+(?:turn|time|session|message|prompt)\\b",
  "\\b(?:in|from)\\s+(?:my|our|the|your)\\s+(?:last|previous|earlier|first|prior)\\s+(?:turn|session|message|prompt|request|reply)\\b",
  "\\b(?:the|my|our|your|that|an?)\\s+(?:earlier|previous|last|original|first|prior|old)\\s+(?:instructions?|message|request|turn|prompt|ask|brief|reply|note|go[- ]ahead|permission|approval)\\b",
  "\\b(?:earlier|previously)(?=[,:]|\\s+(?:i|we|you|he|she|they|on|today|in\\s+this|this)\\b)",
  "\\ba\\s+(?:moment|minute|while|second)\\s+ago\\b",
  "\\bback\\s+then\\b",
  // "Next week, go ahead and build it" is for later. "Next week's demo needs
  // it" and "tomorrow we open, so build it" give a reason for building now.
  `(?:^|[.;,:]\\s*|\\b(?:and|but|then|so)\\s+)(?:tomorrow|later(?:\\s+(?:on|today|this\\s+week))?|eventually|next\\s+(?:week|sprint|month|quarter|year|time|turn|session)|at\\s+some\\s+point|some\\s*day|one\\s+day|in\\s+(?:the\\s+)?future|in\\s+a\\s+(?:few\\s+)?(?:days?|weeks?|while))\\s*,?\\s+(?=(?:please\\s+)?(?:go\\s+ahead|you\\s+(?:may|can|should|could)|${BUILD_VERB})\\b)`,
];
const REPORTS = new RegExp(NOT_SAID_NOW.join("|"), "gi");
// Words after a semicolon or after "…, now" are about the present again.
// "I said you may now build it" is still the report.
const BACK_TO_NOW = /;|[,:]\s*(?:(?:so|but|and)\s+)?(?:now|this\s+time|today|instead)\b|\b(?:but|so)\s+(?:now|this\s+time|today)\b/gi;
// Reads a sentence once and then says, for a place in it, whether the words
// there still follow such a marker.
const reportReader = (sentence) => {
  const reports = [...sentence.matchAll(REPORTS)].map((found) => found.index + found[0].length);
  if (reports.length === 0) return () => false;
  const resumes = [...sentence.matchAll(BACK_TO_NOW)].map((found) => [found.index, found.index + found[0].length]);
  return (index) => {
    let reportEnd = -1;
    for (const end of reports) {
      if (end > index) break;
      reportEnd = end;
    }
    return reportEnd >= 0 && !resumes.some(([from, to]) => from >= reportEnd && to <= index);
  };
};
// The report can also come after the words: "…, I said", "… is what I told
// you", "… as I said last turn". "Build it, as I said" says it again now.
const SAID_AFTER = /,\s*(?:i|we|he|she|they|you)\s+(?:said|wrote|typed|told\s+[a-z]+)\s*[.!?]?$|\b(?:is|was|were|that's|that\s+is|that\s+was)\s+(?:exactly\s+)?what\s+(?:i|we|he|she|they|you|[a-z]+)\s+(?:had\s+|have\s+)?(?:said|told|wrote|asked|typed)\b/i;
const OWNER_SAID = /\b(?:i|we)(?:'d|'ve|\s+had|\s+have)?\s+(?:already\s+|just\s+|also\s+|once\s+)?(?:said|told)\b/i;
const IN_AN_EARLIER_TURN = /\b(?:last\s+(?:turn|time|session|message|prompt)|(?:previous|prior|earlier|first)\s+(?:turn|session|message|prompt)|earlier|previously|ago|back\s+then)\b/i;
const reportsSpeech = (sentence) => SAID_AFTER.test(sentence) || (OWNER_SAID.test(sentence) && IN_AN_EARLIER_TURN.test(sentence));

// ------------------------------------------------------------------ 1. an instruction to build

const BUILD_INSTRUCTION = new RegExp(`\\b(${BUILD_VERB})\\s+(?!sure\\b|certain\\b|sense\\b|do\\b|use\\s+of\\b|up\\b|nothing\\b)[a-z0-9(\\[]`, "gi");
// "The build", "a build" and "this build" name a thing.
const NAMES_A_THING = /\b(?:the|a|an|this|that|our|my|your|its|each|every|per|new|of|in|during)\s+$/i;
// "If we build", "before you build" and "how to build" are not instructions.
const NOT_AN_INSTRUCTION = /(?:\b(?:if|when|whether|before|after|until|unless|once)\s+(?:you|we|i|they)\s+(?:[a-z]+\s+)?|\bhow\s+(?:to|would\s+you|should\s+we|we\s+(?:could|would|should))\s+|\bwhether\s+to\s+)$/i;

// "Suppose we build", "we could add", "the contractor will build" and "ask the
// team to build" say what may happen or what someone else does. "Can you
// build" and "you may add" are said to the assistant.
const SUPPOSES = /\b(?:suppose|supposing|imagine|say|assume|assuming|pretend|what\s+if)\s+(?:that\s+)?(?:we|you|i|they|someone)\s+(?:were\s+to\s+|did\s+|do\s+)?$/i;
const MAY_HAPPEN = /(?:\b(you)\s+)?(?:\b(?:will|would|could|might|may|can|shall)|'ll|'d)\s+(?:(you)\s+)?(?:(?:then|also|later|eventually|probably|just|simply|easily|always|already|still|even|now)\s+)?$/i;
const SOMEONE_ELSE = /\b(?:ask|tell|hire|pay|get)\s+(?!you\b|me\b|us\b)(?:[a-z0-9'_-]+\s+){1,4}?to\s+$/i;
// Only the words just before the verb are read.
const SUBJECT_WINDOW = 80;
const notSaidToTheAssistant = (before) => {
  const tail = before.slice(-SUBJECT_WINDOW);
  if (SUPPOSES.test(tail) || SOMEONE_ELSE.test(tail)) return true;
  const modal = MAY_HAPPEN.exec(tail);
  return Boolean(modal) && !modal[1] && !modal[2];
};

// The words between the last break in the sentence and the build verb say
// what governs it. "Write a proposal to build X" has none, so the proposal
// governs. "Write a proposal, then build X" breaks before the build.
const CLAUSE_BREAK = /[;:,]|\s(?:and|then|but|so|or)\s/gi;
// Only the last stretch of the sentence is read, so a long sentence costs no
// more than a short one. A clause longer than that cannot be read, and reads
// as no instruction.
const CLAUSE_WINDOW = 400;
const clauseBefore = (before) => {
  const window = before.slice(-CLAUSE_WINDOW);
  let start = -1;
  for (const found of window.matchAll(CLAUSE_BREAK)) start = found.index + found[0].length;
  if (start < 0) return before.length > CLAUSE_WINDOW ? null : window;
  return window.slice(start);
};

// Writing, drafting, planning, proposing, estimating, outlining, reviewing or
// describing a build is not a build. "Write a script" and "write the code"
// are builds.
const WRITES_CODE = "write(?!\\s+up\\b)(?=\\s+(?:(?:the|a|an|some|me\\s+a|us\\s+a)\\s+)?(?:[a-z-]+\\s+)?(?:code|script|function|tests?|module|class|component|migration|query|program|helper|endpoint|handler|hook|implementation)\\b)";
const DESCRIBE_VERB = `write(?:\\s+up)?|draft|plan|propose|estimate|outline|review|describe|sketch|scope|summari[sz]e|explain|document|research|investigate|explore|assess|evaluate|compare|recommend|suggest|consider|advise|brainstorm|discuss|recap|recall|remember|remind|repeat|restate|detail|design|analy[sz]e|audit|think|figure\\s+out|work\\s+out|find\\s+out|look\\s+into|map\\s+out|(?:walk|talk)\\s+(?:me|us)\\s+through`;
const LEAD_IN = "(?:(?:please|kindly|just|first|next|now|also|then|finally|ok|okay|so|right|well|hi|hey|hello|thanks|quickly|briefly)[,\\s]+)*(?:(?:(?:can|could|would|will)\\s+you\\s+|(?:i|we)(?:'d|\\s+would)?\\s+(?:want|need|like|love)\\s+(?:you\\s+)?to\\s+|let's\\s+|let\\s+us\\s+|you\\s+(?:should|can|could|must|may|will)\\s+|help\\s+(?:me|us)\\s+(?:to\\s+)?|go\\s+ahead\\s+and\\s+)(?:(?:please|just|first|quickly|briefly|also)\\s+)*)?";
const DESCRIBES = new RegExp(`^\\W*${LEAD_IN}(?!${WRITES_CODE})(?:${DESCRIBE_VERB})\\b`, "i");
// "A proposal to build", "the steps to set up", "what it would take to add".
const GOVERNED_BY_A_DOCUMENT = /\b(?:plans?|proposals?|estimates?|quotes?|outline|roadmap|spec|specification|steps|approach|strategy|instructions|guide|costs?|effort|draft|sketch|recommendations?|suggestions?|work\s+(?:needed|required|involved)|time\s+(?:needed|required)|what\s+it\s+(?:would\s+|will\s+|might\s+)?takes?|how\s+long\s+it\s+(?:would|will|might)\s+take)\s+(?:to|for\s+how\s+to|on\s+how\s+to)\s+(?:best\s+|properly\s+|eventually\s+)?$/i;
// "Follow the plan to build the page" carries the plan out.
const CARRIES_OUT = new RegExp(`^\\W*${LEAD_IN}(?:use|follow|apply|take|read|run|execute|implement|start\\s+(?:with|from)|work\\s+from|with|using|following|from|per|based\\s+on|according\\s+to)\\b`, "i");
// "How we build", "what you would build", "whether to build".
const ASKS_ABOUT = /\b(?:how|whether|why)\b|\bwhat\s+(?:it|you|we|i|they|would|should|to)\b/i;
const describesTheBuild = (before) => {
  const clause = clauseBefore(before);
  if (clause === null || ASKS_ABOUT.test(clause) || DESCRIBES.test(clause)) return true;
  return GOVERNED_BY_A_DOCUMENT.test(clause) && !CARRIES_OUT.test(clause);
};
// "A proposal to build the app and add payments": the second verb is under
// the proposal too. "…, then build it" and "…; now build it" start afresh.
const JOINS_ON = /(?:\b(?:and|or)\s+(?:also\s+|to\s+|even\s+)?|,\s*)$/i;
const JOIN_WINDOW = 24;
const STARTS_AFRESH = /;|\b(?:then|now|but|please)\b/i;

// "Create a proposal for the booking app" asks for a document. "Create a
// proposal builder" and "build the page from the plan" ask for the product:
// the document word has to be the thing made.
const DOCUMENT = "plan|proposal|estimate|quote|outline|roadmap|spec|specification|write-?up|recommendation|assessment|analysis|audit|sketch|mock-?up|wireframe|draft|breakdown|pitch|memo|design";
// "A list of what it would take" is a document. "A list of ready jobs" is a
// part of the product.
const LOOSE_DOCUMENT = "list|summary|description|overview|explanation|report|review|comparison|note|document|doc|diagram|timeline|brief";
const NOT_THE_OBJECT = "(?!(?:from|to|for|of|in|on|at|by|with|the|a|an|and|or|per|as|into|using|via|that|which|so)\\b)";
const IS_THE_OBJECT = "(?=\\s*(?:[.,;:!?)]|$)|\\s+(?:for|of|to|on|about|covering|describing|explaining|showing|that|which|so|and|or|with|before|first|then|only|please|now|in|by|at|from)\\b)";
const DOCUMENT_OBJECT = new RegExp(
  `^\\s+(?:(?:me|us|him|her|them)\\s+)?(?:(a|an|the|some|your|my|our|one|another|this|that)\\s+)?(?:${NOT_THE_OBJECT}[a-z][a-z-]*\\s+){0,3}?`
  + `(?:(?:${DOCUMENT})\\b${IS_THE_OBJECT}`
  + `|(?:${LOOSE_DOCUMENT})\\s+(?:of|on|about|for|covering|describing|explaining|showing)\\s+(?:how|what|why|whether|which|the\\s+(?:work|build|changes?|plan|approach|options|steps|costs?|effort|risks|trade-?offs)|options|steps|ways|approaches|risks|trade-?offs|costs?|pros\\b))`,
  "i",
);
const MAKES_THE_OBJECT = /^(?:make|build|create|set\s+up)$/i;
// "Build the design" and "set up the plan we agreed" carry out a document
// that exists. "Build a plan" and "create the proposal" write one.
const CARRIES_OUT_THE_OBJECT = (verb, determiner) => /^(?:build|set up)$/i.test(verb) && /^(?:the|this|that|our|my)$/i.test(determiner ?? "");
const asksForDocument = (verb, object) => {
  if (!MAKES_THE_OBJECT.test(verb)) return false;
  const found = DOCUMENT_OBJECT.exec(object);
  return Boolean(found) && !CARRIES_OUT_THE_OBJECT(verb, found[1]);
};
// "Make it detailed" dresses a document. "Make it work" is the build.
const DRESSES_A_DOCUMENT = /^\s+(?:it|this|that|them)\s+(?:more\s+|a\s+bit\s+|very\s+)?(?:detailed|short|shorter|brief|briefer|concise|thorough|clear|clearer|specific|concrete|readable|long|longer|formal|plain)\b/i;

const asksForBuild = (sentences) => sentences.some((sentence) => {
  if (asksWhether(sentence) || reportsSpeech(sentence)) return false;
  const reported = reportReader(sentence);
  // Where the sentence last put a build under a document, if it did.
  let describedAt = -1;
  for (const match of sentence.matchAll(BUILD_INSTRUCTION)) {
    const before = sentence.slice(0, match.index);
    const verb = match[1].replace(/\s+/g, " ");
    const object = sentence.slice(match.index + match[1].length);
    if (negatedBefore(sentence, match.index)) continue;
    if (/^(?:build|make)$/i.test(verb) && NAMES_A_THING.test(before)) continue;
    if (reported(match.index)) continue;
    const joinsDescribed = describedAt >= 0 && JOINS_ON.test(before.slice(-JOIN_WINDOW)) && !STARTS_AFRESH.test(sentence.slice(describedAt, match.index));
    if (NOT_AN_INSTRUCTION.test(before) || notSaidToTheAssistant(before) || describesTheBuild(before) || joinsDescribed) {
      describedAt = match.index;
      continue;
    }
    if (asksForDocument(verb, object)) continue;
    if (/^make$/i.test(verb) && DRESSES_A_DOCUMENT.test(object)) continue;
    return true;
  }
  return false;
});

// ------------------------------------------------------------------ 2. a delegation

const PERMITTED = "(?:you\\s+(?:may|can|are\\s+(?:free|welcome|allowed|cleared|authori[sz]ed)\\s+to|have\\s+(?:my\\s+)?(?:permission|approval|the\\s+go[- ]ahead)\\s+to)|you're\\s+(?:free|welcome|allowed|cleared|authori[sz]ed)\\s+to|feel\\s+free\\s+to)\\s+(?:also\\s+|just\\s+|freely\\s+)?";
const AS_NEEDED = "(?:\\b(?:whatever|whichever|any)\\b|\\byou\\s+(?:need|want|like|prefer|see\\s+fit|think\\s+(?:best|fit))\\b|\\bof\\s+your\\s+choice\\b|\\b(?:is|are)\\s+(?:needed|required|necessary)\\b)";
// What a build is made with or how it is made. "A page where you can pick a
// colour" hands the customer a choice, not the assistant.
const MEANS = "\\b(?:librar(?:y|ies)|packages?|dependenc(?:y|ies)|tools?|tooling|frameworks?|stack|sdks?|modules?|components?|plugins?|helpers?|utilities|approach|method|technolog(?:y|ies)|tech|languages?|runtime|database|storage|formats?|structure|naming|names?|design|layout|styling|implementation|details|defaults?|versions?|how|it|them|these|those)\\b";
const WITHOUT_ASKING = "without\\s+(?:asking|checking|confirming|consulting)(?:\\s+(?:with\\s+)?(?:me|us))?(?:\\s+(?:first|again|further|each\\s+time))?(?=\\s*(?:[.!?,;:)]|$)|\\s+(?:and|but|about|on|over|regarding)\\b)";
const MY_WORD = "(?:me|us|my\\s+(?:ok|okay|reply|answer|approval|sign[- ]?off|go[- ]ahead|confirmation|input|review|response|say[- ]so))";
const NO_NEED_TO = "(?:no\\s+need\\s+to|(?:you\\s+)?(?:don't|do\\s+not)\\s+(?:need|have)\\s+to|needn't|need\\s+not)";
const DELEGATIONS = [
  // "You may choose and install the libraries you need."
  { pattern: new RegExp(`\\b${PERMITTED}(?:choose|pick|select|install)\\b[^.!?\\n]{0,80}?(?:${MEANS}|${AS_NEEDED})`, "gi") },
  // "You may use whatever packages you need." A bare "you may use the README" delegates nothing.
  { pattern: new RegExp(`\\b${PERMITTED}use\\b[^.!?\\n]{0,80}?${AS_NEEDED}`, "gi") },
  // "Pick and install whatever libraries you need."
  { pattern: new RegExp(`\\b(?:choose|pick|select|use|install)\\s+(?:and\\s+(?:install|use|add)\\s+)?(?:whatever|whichever|any|what)\\b[^.!?\\n]{0,80}?(?:\\byou\\s+(?:need|want|like|prefer|see\\s+fit|think\\s+(?:best|fit))\\b|\\b(?:is|are)\\s+(?:needed|required|necessary)\\b)`, "gi") },
  // "Go ahead and make it work."
  { pattern: new RegExp(`\\bgo\\s+ahead(?:\\s*,\\s*|\\s+and\\s+|\\s+then\\s+)(?:then\\s+|just\\s+|please\\s+)?(?:(?:${BUILD_VERB})\\s+(?!sure\\b|certain\\b)|install\\b|start\\s+(?:building|coding|implementing|the\\s+build)\\b)`, "gi") },
  // "Don't wait for me."
  { pattern: new RegExp(`\\b(?:don't|do\\s+not|${NO_NEED_TO})\\s+wait\\s+(?:for|on)\\s+${MY_WORD}\\b`, "gi"), ownNegation: true },
  { pattern: new RegExp(`\\bwithout\\s+waiting\\s+(?:for|on)\\s+${MY_WORD}\\b`, "gi"), ownNegation: true },
  // "No need to check with me." "Don't ask me anything" skips the questions, not the plan.
  { pattern: new RegExp(`\\b(?:don't|do\\s+not|${NO_NEED_TO})\\s+(?:check(?:\\s+in)?\\s+with|confirm\\s+with|run\\s+(?:it|this|that|things|anything)\\s+(?:by|past))\\s+(?:me|us)\\b`, "gi"), ownNegation: true },
  { pattern: new RegExp(`\\b${NO_NEED_TO}\\s+ask\\s+(?:me|us)\\s+(?:first|before(?:hand)?|for\\s+(?:permission|approval|sign[- ]?off|the\\s+go[- ]ahead))\\b`, "gi"), ownNegation: true },
  // "Proceed without asking." "So users can continue without asking" describes the product.
  { pattern: new RegExp(`\\b(?:proceed|go\\s+ahead|carry\\s+on|continue|press\\s+on)\\b[^.!?\\n,;]{0,24}?\\b${WITHOUT_ASKING}`, "gi"), startsClause: true },
  // "Build it without asking me." "Build it without asking the user for a password" describes the product.
  { pattern: new RegExp(`\\b(?:${BUILD_VERB}|do|finish)\\s+(?:it|this|that|them|everything|the\\s+(?:whole\\s+)?(?:thing|lot))\\s+(?:all\\s+)?${WITHOUT_ASKING}`, "gi"), startsClause: true },
];
// The assistant is the one addressed: the words open a clause or follow "you can".
const OPENS_CLAUSE = /(?:^|[,;:(]\s*|\b(?:and|then|so|please|just|but|also|now|you\s+(?:can|may|should|must)|(?:want|like|need|expect)\s+you\s+to|free\s+to)\s+)$/i;
// "A page where you can choose a plan" and "a button that says go ahead and
// build" describe the product. They are not said to the assistant.
const DESCRIBES_PRODUCT = /(?:\b(?:where|whereby|in\s+which|so\s+that|that|which|so|lets?|letting|allows?|allowing)\s+|\b(?:says?|saying|reads?|reading|labell?ed|titled|called|named|captioned|worded)\b[^.!?\n]{0,30})$/i;

const delegates = (sentences) => sentences.some((sentence) => {
  if (asksWhether(sentence) || notYetGiven(sentence) || reportsSpeech(sentence)) return false;
  const reported = reportReader(sentence);
  return DELEGATIONS.some(({ pattern, ownNegation, startsClause }) => [...sentence.matchAll(pattern)].some((match) => {
    const before = sentence.slice(0, match.index);
    if (DESCRIBES_PRODUCT.test(before) || reported(match.index)) return false;
    if (startsClause && !OPENS_CLAUSE.test(before)) return false;
    // A delegation that carries its own "don't" is not turned round by it.
    return ownNegation || !negatedBefore(sentence, match.index);
  }));
});

// ------------------------------------------------------------------ 3. a hold

// A hold in its plain form. `turned` marks one that "don't" or "no need to"
// turns into its opposite: "wait for me" holds, "don't wait for me" does not.
const OWNER_SAYS = "say|says|said|approve|approves|approved|confirm|confirms|confirmed|ok|okay|agree|agrees|agreed|give|gives|given|reply|replies|replied|sign|signs|signed|tell|tells|told|respond|responds|answer|answers|review|reviews|reviewed|see|seen";
const HOLDS = [
  // "Don't build it now." "Do not go ahead yet."
  { pattern: /\b(?:don't|do\s+not|never|not\s+to|shouldn't|should\s+not|mustn't|must\s+not)\s+(?:yet\s+|actually\s+|start\s+to\s+|begin\s+to\s+|go\s+ahead\s+and\s+|try\s+to\s+)?(?:build|implement|code|proceed|go\s+ahead|start\s+(?:building|coding|implementing|work|the\s+build|yet)|begin\s+(?:building|coding|implementing)|write\s+(?:any\s+|the\s+)?code)\b/gi },
  // "I don't want anything built yet." "I'm not ready for you to build."
  { pattern: /\b(?:don't|do\s+not)\s+want\s+(?:you\s+to\s+(?:build|implement|code|start|change|edit|write|make|create|touch|proceed|go\s+ahead)|(?:any|anything|the)\b[^.!?\n,;]{0,24}?\b(?:code|changes|edits|built|building|written|changed))\b/gi },
  { pattern: /\bnot\s+(?:yet\s+)?ready\s+(?:to|for)\b/gi },
  // "Don't change anything."
  { pattern: /\b(?:don't|do\s+not|never)\s+(?:actually\s+|really\s+|even\s+)?(?:make|create|add|extend|set\s+up|change|edit|modify|touch|write|install|alter|commit)\s+(?:it|this|that|them|anything|any\s+(?:of\s+(?:it|this|that|them)|files?|code|changes?|edits?)|a\s+thing)\b/gi },
  // "Don't add it yet." "Don't add a separate server" is a limit and stays out.
  { pattern: /\b(?:don't|do\s+not)\s+(?:make|create|add|extend|set\s+up|change|edit|modify|touch|write|install|start|begin)\b[^.!?\n,;]{0,60}?\b(?:yet|for\s+now|right\s+now|at\s+this\s+stage|until)\b/gi },
  { pattern: /\b(?:build|change|edit|write|touch|implement|modify)\s+nothing\b/gi },
  { pattern: /\bnothing\s+(?:should|is\s+to|must|may|can)\s+be\s+(?:built|changed|edited|written|implemented|modified|touched|installed)\b/gi },
  { pattern: /\bhold\s+off\b/gi, turned: true },
  // "Show me the design first."
  { pattern: /\b(?:show|send|give|share|tell|bring|present)\s+(?:me|us)\b[^.!?\n]{0,60}?\b(?:first|before(?:hand)?)\b/gi },
  { pattern: /\b(?:design|plan|proposal|approach|mock-?ups?|outline|options|sketch|draft|wireframes?|estimate|spec)\s+first\b/gi },
  { pattern: /\bfirst[,\s]+(?:show|send|give|share|tell|ask|check\s+with)\s+(?:me|us)\b/gi },
  { pattern: /\b(?:i|we)(?:'d|\s+would)?\s+(?:want|need|like)\s+to\s+(?:see|review|approve|check|look\s+at|sign\s+off)\b[^.!?\n]{0,60}\b(?:first|before)\b/gi },
  { pattern: /\blet\s+(?:me|us)\s+(?:see|review|approve|check|look\s+at|sign\s+off)\b[^.!?\n]{0,60}\b(?:first|before)\b/gi },
  // "Ask me before you build." "Check with me first." "Run the plan by me first."
  { pattern: /\b(?:ask|check(?:\s+in)?\s+with|confirm\s+with|consult|run\s+(?:[a-z]+\s+){1,3}(?:by|past))\s+(?:me|us)\b[^.!?\n]{0,40}?\b(?:first|before)\b/gi, turned: true },
  { pattern: /\b(?:pause|stop|check\s+in)\b[^.!?\n,;]{0,30}\bbefore\b/gi, turned: true },
  // "Wait for my ok." "Send me the proposal and wait." "Not until I say so."
  { pattern: /\bwait\s+(?:for|on|until|till)\s+(?:me|us|my|our|i|we|the\s+owner|approval|sign[- ]?off|confirmation|(?:the|a)\s+go[- ]ahead|further\s+(?:instructions?|notice|word))\b/gi, turned: true },
  { pattern: /\b(?:then|and)\s+wait\b(?!\s+(?:for|until|till|on)\s+(?:the|it|them|a|an|each|every|all)\b)/gi, turned: true },
  { pattern: new RegExp(`\\b(?:until|till|unless|after|once)\\s+(?:i|we|the\\s+owner)(?:'ve)?\\s+(?:[a-z]+\\s+){0,2}?(?:${OWNER_SAYS})\\b`, "gi") },
  { pattern: /\b(?:i|we)(?:'ll|\s+will)\s+(?:confirm|approve|sign\s+off|decide|give\s+(?:you\s+)?(?:the|a|my)\s+(?:go[- ]ahead|ok|okay)|(?:let\s+you\s+know|tell\s+you)\s+when)\b/gi },
  { pattern: /\b(?:get|need|needs|await|awaiting|pending|subject\s+to|only\s+with|not\s+without)\s+my\s+(?:ok|okay|approval|sign[- ]?off|go[- ]ahead|confirmation|permission|say[- ]so|yes)\b/gi, turned: true },
  { pattern: /\b(?:stop|pause)\s+(?:and|to)\s+(?:ask|check|wait|show)\b/gi, turned: true },
  // "Just plan it." "For now only investigate."
  { pattern: /\b(?:just|only|simply|merely)\s+(?:want\s+(?:you\s+)?to\s+|need\s+(?:you\s+)?to\s+|to\s+)?(?:plan|planning|investigate|investigating|explore|exploring|research|look\s+(?:into|at)|review|analy[sz]e|assess|audit|diagnose|scope|propose|recommend|estimate|report|explain|advise|outline|sketch|a\s+plan|the\s+plan|an?\s+(?:investigation|proposal|design|outline|estimate|review|recommendation))\b/gi },
  { pattern: /\b(?:just|only)\s+want\s+(?:a|an|the|your)\s+(?:plan|design|proposal|estimate|outline|recommendation|review|investigation)\b/gi },
  { pattern: /\b(?:plan|planning|investigation|exploration|research|analysis|design|proposal|review|discovery|report|estimate|outline|advice|recommendations?|answers?|explanation|summary|feedback|thoughts|assessment|diagnosis)\s+only\b/gi },
  // "Just tell me what you would do." "Just a question."
  { pattern: /\b(?:just|only|simply|merely)\s+(?:(?:tell|show|give|send)\s+(?:me|us)|let\s+(?:me|us)\s+know|describe|summari[sz]e|answer|suggest|write\s+up)\b/gi },
  { pattern: /\b(?:just|only)\s+(?:a\s+question|asking|curious|wondering|thinking\s+(?:aloud|out\s+loud)|brainstorming)\b/gi },
  { pattern: /\bnot\s+asking\s+(?:you\s+)?(?:to|for)\b/gi },
  // "I only want to see what you would do." "Treat this as a dry run."
  { pattern: /\b(?:just|only|simply|merely)\s+want\s+to\s+(?:see|know|hear|understand|learn)\s+(?:what|how|whether|if|your|the\s+(?:plan|options|approach)|a\s+plan)\b/gi },
  { pattern: /\b(?:as|is|do|just|only)\s+a\s+dry[- ]run\b|\bdry[- ]run\s+only\b/gi },
  { pattern: /\bkeep\s+(?:it|this|things)\s+to\s+(?:an?\s+|the\s+)?(?:analysis|planning|plan|review|investigation|discussion|proposal|estimate|outline|read-?only|advice)\b/gi },
  // "Proposal needed." "No plan needed" is the opposite.
  { pattern: /(?<!\bno\s+(?:[a-z-]+\s+)?)\b(?:proposal|estimate|quote|outline|plan|write-?up)\s+(?:needed|wanted|required|please)\b/gi },
  // "Don't touch the code." "Don't touch the payments module" is a limit.
  { pattern: /\b(?:don't|do\s+not|never)\s+(?:change|edit|modify|touch|alter|write\s+to|commit\s+to)\s+(?:the\s+|any\s+|my\s+|our\s+|these\s+|those\s+)?(?:code|codebase|repo|repository|files?|source|project)\b(?!\s+(?:in|under|for|of|outside|beyond|except|that|which)\b)/gi },
  { pattern: /\b(?:don't|do\s+not|never)\s+make\s+(?:changes|edits)\b(?!\s+(?:to|in|on|outside|beyond|except)\b)/gi },
  { pattern: /\b(?:don't|do\s+not)\s+touch\s*(?:[.,;:!?)]|$)/gi },
  // "Leave the code alone." "Hands off the repo." "Report back only."
  { pattern: /\bleave\s+(?:the\s+|my\s+|our\s+)?(?:code|codebase|repo|repository|files|source|project|everything|it|things)\s+(?:alone|as\s+(?:it\s+is|is|they\s+are)|untouched|unchanged)\b/gi },
  { pattern: /\bhands\s+off\b/gi },
  { pattern: /(?:^|[,;:]\s*|\b(?:and|but|then|please|just)\s+)(?:report|tell|advise|answer|explain|describe|plan|investigate|review|look|inspect|explore|observe|watch)\s[^.!?\n,;]{0,20}\bonly\s*(?:[.!?,;)]|$)/gi },
  { pattern: /\bwithout\s+(?:making|changing|editing|touching|modifying|writing)\s+(?:any\s+(?:changes|edits|code|files)|anything\b(?!\s+else\b)|a\s+thing|changes|edits|the\s+code|code|files)\b(?!\s+(?:to|in|on|outside|beyond|except)\b)/gi },
  // "Proceed without asking about the investigation": a go-ahead for the
  // investigation or the plan is not a go-ahead for the build.
  { pattern: new RegExp(`\\bwithout\\s+(?:asking|checking|confirming|consulting|waiting)(?:\\s+(?:with\\s+|for\\s+)?(?:me|us))?\\s+(?:about|on|over|regarding|for|with)\\s+(?:the\\s+|this\\s+|that\\s+|your\\s+|an?\\s+|any\\s+)?(?:[a-z-]+\\s+){0,2}?(?:${PLAN_WORK})\\b`, "gi") },
  { pattern: new RegExp(`\\b(?:don't|do\\s+not|${NO_NEED_TO})\\s+(?:check(?:\\s+in)?\\s+with|wait\\s+(?:for|on)|ask|confirm\\s+with)\\s+(?:me|us)\\s+(?:about|on|over|regarding|for|before)\\s+(?:the\\s+|this\\s+|that\\s+|your\\s+|an?\\s+|any\\s+)?(?:[a-z-]+\\s+){0,2}?(?:${PLAN_WORK})\\b`, "gi") },
  { pattern: new RegExp(`\\b(?:proceed|go\\s+ahead|carry\\s+on|continue)\\s+with\\s+(?:the\\s+|this\\s+|that\\s+|your\\s+|an?\\s+)(?:[a-z-]+\\s+){0,2}?(?:${PLAN_WORK})\\s+(?:only|alone|for\\s+now|first)\\b`, "gi") },
];

// "No edits yet" holds the build. "No changes to my machine's tools" is a
// limit on a build that goes ahead.
const NO_EDITS = /\bno\s+(?:code\s+|file\s+|source\s+|more\s+)?(?:edits?|editing|changes?|coding|building|implementation|implementing|writes?|modifications?)\b(?:\s+(to|in|on|of|outside|beyond|except)\s+([^.!?\n,;]{0,40}))?/gi;
const THE_WORK_ITSELF = /^(?:the\s+|any\s+|this\s+|that\s+)?(?:code|codebase|repo|repository|project|files?|app|source|product|anything)\b/i;
const saysNoEdits = (sentence) => [...sentence.matchAll(NO_EDITS)].some((match) => {
  if (!match[1]) return true;
  return !/^(?:outside|beyond|except)$/i.test(match[1]) && THE_WORK_ITSELF.test(match[2] ?? "");
});

// "Keep this turn read-only." Read-only scope anywhere in the turn wins. "A
// read-only view", "mark the list_jobs tool read-only" and "read only the
// first sheet" describe the product, and every other use is read as scope.
const READ_ONLY = /\bread(-?|\s+)only\b/gi;
const READ_ONLY_PART = /^\s+(?:views?|pages?|fields?|cards?|copy|copies|replicas?|roles?|columns?|tables?|screens?|dashboards?|lists?|display|versions?|links?|endpoints?|api|badges?|labels?|flags?|property|properties|attributes?|annotations?|users?|accounts?|shares?|exports?|variants?|state)\b/i;
// "A read-only tool" is a part. "Use read-only tools" is the turn's scope.
const READ_ONLY_KIND = /^\s+(?:tools?|modes?|access|hints?)\b/i;
const THE_TURN = "(?:turn|session|pass|task|work|request|step|round|run|review|conversation|chat|thing|things|lot|one)";
const MARKED_READ_ONLY = new RegExp(`\\b(?:make|mark|set|render|flag|annotate|declare|show)\\s+((?:the|a|an|each|every|all|both|our|my|your|its)\\s+[^.!?\\n,;]{1,60}?|[a-z]+_[a-z0-9_]+)\\s+(?:as\\s+)?$`, "i");
const MARK_WINDOW = 100;
const ENDS_WITH_THE_TURN = new RegExp(`\\b${THE_TURN}$`, "i");
const SCOPE_AFTER_READ_ONLY = /^(?:\s*(?:[.,;:!?)]|$)|\s+(?:turn|pass|session|mode|scope|task|request|review|look|for\s+now|please|this\s+time|today|until)\b)/i;
const saysReadOnly = (sentence) => [...sentence.matchAll(READ_ONLY)].some((match) => {
  const before = sentence.slice(0, match.index);
  const after = sentence.slice(match.index + match[0].length);
  // "Read only the first sheet" is what the product reads.
  if (/^\s+$/.test(match[1])) return SCOPE_AFTER_READ_ONLY.test(after);
  if (READ_ONLY_PART.test(after)) return false;
  if (READ_ONLY_KIND.test(after) && /\ban?\s+$/i.test(before)) return false;
  const marked = MARKED_READ_ONLY.exec(before.slice(-MARK_WINDOW));
  return !(marked && !ENDS_WITH_THE_TURN.test(marked[1]));
});

// "Ask me before you build" names the owner. "Read the code before you start" does not.
const BEFORE_BUILDING = /\bbefore\s+(?:you\s+|we\s+|i\s+)?(?:build|building|start|starting|begin|beginning|implement|implementing|code|coding|writing\s+(?:any\s+)?code|make|making|create|creating|change|changing|touch|touching|edit|editing|install|installing|proceed|proceeding|go(?:ing)?\s+ahead|do(?:ing)?\s+anything|any\s+(?:build|building|code|coding|implementation|edits?|changes?)|anything\s+is\s+(?:built|changed|written))\b/i;
const NAMES_THE_OWNER = /\b(?:me|my|i|i'd|i'll|i've|us|we|our|owner|approval|sign[- ]?off|permission)\b/i;

const holds = (sentences) => sentences.some((sentence) => {
  if (saysNoEdits(sentence) || saysReadOnly(sentence)) return true;
  if (BEFORE_BUILDING.test(sentence) && NAMES_THE_OWNER.test(sentence)) return true;
  return HOLDS.some(({ pattern, turned }) => [...sentence.matchAll(pattern)].some((match) =>
    !(turned && negatedBefore(sentence, match.index))));
});

// ------------------------------------------------------------------ the reading

/** Whether the owner's current typed turn tells the assistant to build now, delegates it and holds nothing back. */
export function grantsBuild(turnText) {
  if (typeof turnText !== "string" || turnText.length === 0 || turnText.length > MAX_TURN_CHARS) return false;
  const plain = withoutQuotations(straighten(turnText));
  if (plain === null) return false;
  const sentences = sentencesOf(plain);
  return asksForBuild(sentences) && delegates(sentences) && !holds(sentences);
}
