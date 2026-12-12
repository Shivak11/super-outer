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
