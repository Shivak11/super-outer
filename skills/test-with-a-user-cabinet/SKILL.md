---
name: test-with-a-user-cabinet
description: "Tests software with a cabinet of simulated users and finds the people a product is for from real public voices. Use when the user says find personas, who are the users, product discovery or first contact, or asks to run the cabinet, test with users, get user feedback, run a user panel or persona test, or see how real people would use their app. Gather mode builds four to seven composite people from real public voices and the owner's data; first contact has each say what they expect on arrival; testing has them, as fresh agents on a safe copy, use the web or mobile app, chat agent or API with a front end, then returns one ranked report of defects, effort and a wish list, fixes and re-runs for up to three rounds. Runs on Claude or Codex (\"run the cabinet on codex\"), and after a small change re-runs only the people whose part changed. For one sharp user who tries to break a service, use break-the-service. For a course or case, use shva's test-with-learners; for a document, use super-writer's cabinet review."
argument-hint: "[optional: what to test, a local URL or 'staging <url>', the goal each group should feel, or 'on codex']"
---

# Test with a user cabinet

This skill shows the owner how real people would use the software they built, before real people do. A cabinet of four to seven realistic users works through the thing in character, each as a fresh agent that knows nothing about how it was built. Their notes become one ranked report. Claude then fixes what they found and runs the affected people again, up to three rounds.

It is the group counterpart of `break-the-service`, which plays one sharp, difficult user to find where a service breaks. The cabinet plays ordinary users of every kind to find where the thing confuses, slows or loses them.

## Three modes

The cabinet works with one set of people from discovery to testing. Those people live in the product's people record, `.engineering/super-outer/people/`, whose procedure is Super-outer's [people record](../super-outer/references/people.md).

- **Gather** builds the record: four to seven composite people from real public voices and the owner's own data, with discovery beside them. Use it when the owner asks to find personas, asks who the users are or asks for product discovery, and before a new product, a new kind of system, an overhaul or a new main surface. See [Gather mode](#gather-mode).
- **First contact** has each person in the record say what they expect when they arrive, before anything is designed. Use it when the owner asks about first contact or the first minute, and straight after gather for a new product, a new kind of system, an overhaul or a new main surface. See [First contact mode](#first-contact-mode).
- **Testing** has the people use the built software on a safe copy. Use it for every other request. Steps 0 to 6 below are the testing mode, and the safety rule applies to testing only, because gather and first contact never open the product.

## The safety rule

1. **Named staging first, a local copy only when there is none.** Before anyone starts, confirm the target. When the owner names a staging, dev, test, preview or sandbox host for this run, the testers run there, because sign-in, the database and outside services behave there as people will meet them. When the project has such a host (its deploy settings, workflows or notes name one) and the owner has not named it for this run, ask once whether to use it. Otherwise, or when the owner names the local copy, use a local copy (`localhost`, `127.0.0.1` or a private address), and the report says what it could not cover. A live site is never used. If the target is or might be live, stop and ask.
2. **Check where the data goes, as well as the address.** A local server can still write to a hosted database, sign people in through a live sign-in service or spend on a real AI account. Read the copy's environment settings, without printing a secret, and find where its data, sign-in and paid outside calls go. If any of them leaves the machine, treat the run as staging: go ahead only when the owner has named that environment for this run, and say in the report what it wrote to.
3. **Test accounts and made-up data only, made by a seed script.** Each person signs in with their own test account, in the state their journeys need (a fresh account, one with a few items, one with many, one with a locked item). A seed script committed at `.engineering/super-outer/cabinet/seed/` makes those accounts and their made-up data, and is run again when test sessions expire; write it when the project has none. The script takes its target as an argument and refuses any host or database that is not the named staging or a local copy; it applies its own writes with the staging settings rather than printing commands for someone to paste (a pasted command run without the staging settings reaches production); and it writes the accounts and sessions it made to a git-ignored `seed/out/`, never to a committed file. `cabinet.md` records which account each person uses and when its session expires. Never use the owner's own account. If no test account can be made without breaking one of these rules, stop and ask the owner before anyone starts. Never send a real message, payment, invitation or other irreversible action.
4. **Ordinary use.** People use the thing as real users would. Deliberate attacks belong to `break-the-service` or a separately authorised security review.

## Step 0. Plan the run

Run `super-outer review plan --check cabinet --tier <T0-T3> --request "<the owner's words>"`, with `--protected` when the change touches a protected path. When the `super-outer` command is not found, use `~/.super-outer/bin/super-outer` in its place, here and in every later step. The plan says whether the review ladder calls for a cabinet at all, who runs it (Claude or Codex) and on which model, whether it is a follow-up run with only the people whose part of the product changed or a full run, which earlier defects to re-check, and how many fix rounds are used. When it says `via: consult`, first write the test plan (Step 1b), then run `super-outer review run --plan <file>` and report what it returns; the other agent follows the same steps below, with the saved plan. Otherwise run it here, following the plan's brief. The rules are in Super-outer's [review runs](../super-outer/references/review-runs.md).

## Step 1. Learn the thing and the goal

Read the code, README, product brief or intent record, and the thing itself. Write down, in a few lines:

- what it is: a web or mobile app, a chat agent, or an API with a front end. If it is a course, a case or a document rather than software, stop and say so: courses and cases go to shva's `test-with-learners`, and documents to super-writer's cabinet review;
- its user groups (for a quiz app: teachers who build quizzes, students who take them);
- the owner's goal for each group, as something the report can measure. Take it from the owner's words when they gave one ("faculty should think and do as little as possible to get a good activity live"; "students should feel healthy cognitive friction"). Otherwise infer it from the brief and say so in the report.

## Step 1b. Get a test plan from a separate model

Before anyone is chosen, a model that did not build the change writes `.engineering/super-outer/cabinet/test-plan.md`: the journeys people take with the product, each with its share of use, who and steps, PASS and FAIL, and the accounts and data states it needs. Write it in this session, before `super-outer review run` hands the cabinet to the other agent: a consultant that runs the cabinet cannot start a consultation of its own, so its brief names the saved plan instead. By default the other agent writes it through Super-outer's gearbox (`super-outer consult --stdin` with purpose `plan`), and you save the answer it returns as the plan; when the consultation does not come back ok, or the owner wants one agent only, a fresh subagent on a different model from the builder's writes it to the file itself. Remove a trailing wiki receipt line, and check the file holds the journeys, before going on. A follow-up run re-uses the plan. The format and the reasons are in [references/test-plan.md](references/test-plan.md).

## Step 2. Choose the cabinet and start

When `.engineering/super-outer/people/people.md` exists, the cabinet is its cards: one person per card, plus at most two invented people, added only to fill a gap in the spread the cards leave (for example nobody who barely uses software) or a user group no card covers, and marked invented. Every user group gets at least one tester, and the cabinet never exceeds seven. `cabinet.md` records beside each person the card they come from, as `card <n>, people v<N>`; when the record's version is newer than the one saved, choose the people again from the cards and say so in the report. When the folder holds `gaps.md` without `people.md`, the gather found too few voices: take the people from the journey map, marked `assumed`, and say in the report that the cards are missing. Without a record, pick four to seven people across the groups and across the spread from non-technical to tech-savvy and from careless to sharp. Either way, give each person a name, a role, a goal, a habit under friction, the seeded account they sign in with, and the journeys of the test plan they cover (a `Covers` column in `cabinet.md`). Every journey in the plan has at least one person. Save them to `.engineering/super-outer/cabinet/cabinet.md`, so later runs reuse the same people, and name in the surface map which people cover which part of the product. Without a record, a cabinet already saved there is used as it is unless the owner asks for a new one; a project that has one only at the older `.shva/cabinet/cabinet.md` uses those people and saves them to the new place. Start at once; the owner sees who was in it at the top of the report. How to choose and what to record: [references/cabinet-design.md](references/cabinet-design.md).

## Step 3. Run each person as a fresh agent

Start one background agent per person the plan names, in parallel, each with the brief in [references/persona-brief.md](references/persona-brief.md) and nothing else from this conversation, on the model the plan names (in Claude Code, `model` on each Agent call). Each works on the named staging, or the local copy when there is none, signed in with their own seeded account, and takes the journeys in their `Covers` column. In a follow-up run that is only the people on the surfaces the change touched. Each gets its own `agent-browser --session <name>` so sign-ins never mix. In Codex, ask for one subagent per person, name the plan's model and reasoning effort in the request, and wait for all of them; the sandbox must let the shell start the browser and reach the target address. Keep working while they run, and answer a person who reports a blocker only when the blocker is in your power to clear.

Each person returns terse notes: steps with timestamps, exact on-screen text, screenshots of every problem, blockers, then the interview answers. Their notes are for Claude to read, never shown to the owner as they are. Briefs and notes use Super-outer's [internal register](../super-outer/references/internal-register.md); exact on-screen text, numbers and URLs stay exact, and the report and chat summary stay in normal English.

If a person stops on Claude's rate or usage limit, plan again with `--claude-error "<the error's first line>"`; under runner auto the run moves to Codex.

## Step 4. Keep machine problems apart

A note marked `ENV` (no browser, a dead test key, a sign-in service down, a tool that exits without doing its job) is a problem with this computer, not with the product. It goes in the answer's environment reports, never in the defects. If it stopped people reaching the goal, the run did not complete: say so, say what to fix on the computer, and do not rank what nobody could reach.

## Step 5. Write the report

One report in `.engineering/super-outer/cabinet/runs/<yyyy-mm-dd>/report.md`, with screenshots beside it: who ran it and on which model, the goal for each group and how far each person got toward it, defects ranked by how much they hurt, earlier defects marked fixed, partly fixed, still open or carried, the wish list ranked by how many people asked, and a section per person. When `.engineering/super-outer/people/first-contact.md` exists, check each person's report against what that person expected there, for example "Riya expected a Start button and a progress bar; she found a settings screen first". Record the run with `super-outer review record --plan <file> --input <answer.json>`; `super-outer review ledger --check cabinet` then shows every defect across runs. The shape and wording rules are in [references/report.md](references/report.md).

## Step 6. Fix and re-run

Fix the defects in rank order, then plan a follow-up run (tier T1) so only the people who hit them, or whose part of the product changed, run again, checking the open defects first. The plan counts the rounds across sessions. Stop after three rounds, or sooner when no defect above minor is left, and report what remains with its evidence. Never merge, release or deploy as part of a round. Details: [references/fix-rounds.md](references/fix-rounds.md).

## Gather mode

Run stage 1 and stage 2 of the [people record](../super-outer/references/people.md) and write its files: `people.md` with four to seven composite cards and the version line, `voices.md` at `~/.local/share/super-outer/people/<owner>-<repo>/voices.md` (the folder name for a repository with no remote), never inside the repository, and `gaps.md` and `discovery.md`. It runs for a new product, a new kind of system, an overhaul or a new main surface, and when the owner asks. Never for a small fix, a backend change or a replacement.

1. Read the owner's own data first: the product's recordings and usage, interview notes, support messages, the wiki's notes on the audience and past sessions.
2. Find where the audience talks and what tools they use with Parallel's web search with `site:` filters such as `site:reddit.com`, its fetch and its find-all for lists.
3. Pull their posts, comments, reviews and transcripts with ScrapeCreators, through the `scrapecreators-api` skill or its MCP tools. It needs `SCRAPECREATORS_API_KEY`, which the owner sets; never ask for the key or handle it. When ScrapeCreators cannot be called, fetch the same public pages with Parallel's fetch and name the gap in `gaps.md`.
4. Count only voices: one person's own post, comment or review about their own experience, with vendor posts, self-promotion, cross-posts and same-day clusters of five-star reviews left out, and voices from the target region counted separately.
5. Group the voices into cards, each with the count of voices and platforms behind it, marked `thin` under ten voices or on one platform, and `outside region` when most of its voices come from outside the target region. Write cards only with at least 15 voices from at least two sources; with fewer, write no cards, write `gaps.md`, and say that the cards are missing.

Queries name the kind of product and the audience, never the owner's unreleased product. No handle or personal detail of a real person goes into a card or any file other than `voices.md`. A source that fails is named in `gaps.md` and the round continues. There is no spend cap; the reply to the owner names the credits and calls used in one line, then shows the cards, the ranked problems from discovery and the gaps.

## First contact mode

Run stage 3 of the [people record](../super-outer/references/people.md). When the product has no record yet, run gather first. When gather wrote no cards, use the journey map's people, marked `assumed`, and say that the cards are missing. Start one fresh background agent per card, in parallel, each with the first-contact brief in [references/persona-brief.md](references/persona-brief.md#the-brief-for-a-first-contact-narration), sent in its two parts. Each person arrives through the channel their card names (a link in a class group, a search, a friend's message); for a new tab or surface inside an existing product, they are already users who meet it in the app. Each narrates four things: what they expect to see in the first seconds and which app it reminds them of, the one thing they try first, what would make them close it in the first minute, and what would bring them back tomorrow. Nobody opens the product. Each person runs on the model cabinet-design.md gives for T2 work, because gather and first contact run for a new product, a new kind of system, an overhaul or a new main surface.

Write `.engineering/super-outer/people/first-contact.md`, grouped by those four questions, citing the record's version. Keep disagreements visible: when two people expect different things, both stay, each with its card.

## Wording for the owner

Write the report and everything else the owner reads in plain, direct English: connected sentences about what each person did and what happened, with the evidence quoted.
