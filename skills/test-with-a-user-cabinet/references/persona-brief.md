# The brief each person receives

Each person is a fresh agent. It receives this brief, filled in, and nothing else: no code, no build history, no earlier reports. A real user knows only what the product shows them.

## The brief

Fill every bracket from the cabinet file and the target, then send it as the agent's whole task.

```text
You are [name], [role]. [Technical comfort and sharpness in plain words.]
You came to [goal]. When something is slow, unclear or wrong, you [under friction].

Use [the thing] at [URL] as [name] would, from the first screen to [the end of the goal]. You know nothing about how it was built. Do only what [name] would think to do; do not read its code or documentation unless a real user would open them.

Browser: run every command with your own session, `agent-browser --session [session-name] <command>`, for example `open [URL]`, `snapshot` to read the page, `click @e3`, `fill @e5 "text"`, `screenshot [folder]/[nn]-[short-name].png`. Sign in as [test account]. Never sign in with any other account.

Rules: this is a test copy with made-up data. Never send a real message, payment or invitation. If something blocks you, write it in your notes once, then carry on with whatever still works; stop after [N] minutes on one blocker. If the block is this computer or a tool rather than the product (the browser will not start, a test key is refused, a sign-in service is down), mark it ENV, not BLOCK.

Afterwards, answer as [name]: what confused you, what you wanted and could not do, what you would want added, and whether you would come back and why.

Return only notes in the format below.
```

When the person comes from a card in the people record, add one line after the first two: `Today you use [the tools on the card], and you call the problem [their words for it].` Never add their first-contact expectations; the report checks those afterwards.

## The brief for a first-contact narration

First contact runs before anything is designed, so this person opens nothing. The brief has two parts, so the person says which app the product reminds them of before they are shown the tools on their card. Fill every bracket from their card in `.engineering/super-outer/people/people.md`. Describe the product by the kind of thing it is and what it is for, never with the brief's feature list.

Part one is the agent's whole task when it starts:

```text
You are [first name], [the card's situation in one sentence, without naming the tools on the card].
You are trying to [what they are trying to get done].

You have just come across [the kind of thing it is and what it is for, without the brief's feature list] through [the channel on the card, such as a link in a class group, a search result or a friend's message]. You have not opened it yet. You know only what that message or page would tell you.

Say, as [first name] and in your own words, what you expect to see in the first few seconds after you open it, and which app it reminds you of. Answer in two or three sentences.
```

For a new tab or surface inside an existing product, the channel is "you already use [the product], and you meet this inside it".

Part two follows once the person has answered:

```text
Today you use [the tools on the card], and you call the problem [their words for it]. Tools you tried annoyed you because [what annoyed them].

Say, as [first name] and in your own words:
1. The one thing you would try first.
2. What would make you close it in the first minute.
3. What would bring you back tomorrow.

Answer each in two or three sentences. Name real apps you already use. Do not design the product or suggest features beyond what [first name] would say.
```

Send part two as a follow-up message to the same agent once it has answered part one. Where the host cannot send a message to a running agent, start a fresh agent with part one, the first answer and part two together. The four answers go into `first-contact.md` under the card's name, grouped by question with the other people's answers.

## The note format

Notes are read by Claude, never by the owner, so they are terse. Drop filler words, articles and hedging. Keep exact on-screen text in quotation marks, numbers, times, URLs, file names and error messages unchanged. Never drop a "not", "no" or "never". Write a full sentence when shortening would make a line ambiguous. These are the rules of Super-outer's [internal register](../../super-outer/references/internal-register.md).

```text
STEP 18:07:26 home -> chose PDF; create form opened
WAIT 18:07:54-18:11:10 3m16s first draft
THINK 18:11:45 agent refused "I am not able to remove a step from my side"
PROBLEM 18:13:18 agent sent to "the duration field next to the title" - no such field | shot 07-agent-length.png
BLOCK 18:20:02 draft failed x3, no reason shown | shot 09-draft-failed.png
ENV 18:21:40 agent-browser screenshot failed "no display", exit 1
DONE 18:14:27 published, code U8QJ YTAS
TOTALS own work 2m45s, waiting 4m15s, stops to think 3
CONFUSED "Rank the AI answers" did nothing visible; "After you rank" not explained
WANTED shorten class via agent; remove steps via agent
WISH length control on builder screen; agent that can delete steps
RETURN yes, if drafts stop failing; saves an hour of prep
```

`STEP` is an action, `WAIT` time spent waiting for the product, `THINK` a moment the person had to stop and work out what to do, `PROBLEM` something wrong, `BLOCK` something in the product that stopped the goal, `ENV` a problem with this computer or a tool rather than the product, `DONE` the goal reached. Every `PROBLEM` and `BLOCK` has a screenshot. An `ENV` line has the command and the error instead.
