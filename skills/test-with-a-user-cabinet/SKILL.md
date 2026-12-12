---
name: test-with-a-user-cabinet
description: "Tests software (a web or mobile app, a chat agent, or an API with a front end) with a cabinet of four to seven realistic users, from non-technical to tech-savvy and careless to sharp, each run as a fresh agent on a safe copy. Returns one ranked report of defects, effort and a wish list, then fixes and re-runs for up to three rounds. Use when the user asks to run the cabinet, test with users, get user feedback, run a user panel or persona test, or see how real people would use their app. Runs on Claude or Codex (\"run the cabinet on codex\"), and after a small change re-runs only the people whose part changed. For one sharp user who tries to break a service, use break-the-service. For a course or case, use shva's test-with-learners; for a document, use super-writer's cabinet review."
argument-hint: "[optional: what to test, a local URL or 'staging <url>', the goal each group should feel, or 'on codex']"
---

# Test with a user cabinet

This skill shows the owner how real people would use the software they built, before real people do. A cabinet of four to seven realistic users works through the thing in character, each as a fresh agent that knows nothing about how it was built. Their notes become one ranked report. Claude then fixes what they found and runs the affected people again, up to three rounds.

It is the group counterpart of `break-the-service`, which plays one sharp, difficult user to find where a service breaks. The cabinet plays ordinary users of every kind to find where the thing confuses, slows or loses them.

## The safety rule

1. **Local copy or named staging only.** Before anyone starts, confirm the target is `localhost`, `127.0.0.1`, a private address, or a staging, dev, test, preview or sandbox host the owner named for this run. A live site is never used. If the target is or might be live, stop and ask.
2. **Check where the data goes, as well as the address.** A local server can still write to a hosted database, sign people in through a live sign-in service or spend on a real AI account. Read the copy's environment settings, without printing a secret, and find where its data, sign-in and paid outside calls go. If any of them leaves the machine, treat the run as staging: go ahead only when the owner has named that environment for this run, and say in the report what it wrote to.
3. **Test accounts and made-up data only.** Each person signs in with their own test account, made in the safe copy when the app cannot create one. Never use the owner's own account. If no test account can be made without breaking one of these rules, stop and ask the owner before anyone starts. Never send a real message, payment, invitation or other irreversible action.
4. **Ordinary use.** People use the thing as real users would. Deliberate attacks belong to `break-the-service` or a separately authorised security review.

## Step 0. Plan the run

Run `super-outer review plan --check cabinet --tier <T0-T3> --request "<the owner's words>"`, with `--protected` when the change touches a protected path. When the `super-outer` command is not found, use `~/.super-outer/bin/super-outer` in its place, here and in every later step. The plan says whether the review ladder calls for a cabinet at all, who runs it (Claude or Codex) and on which model, whether it is a follow-up run with only the people whose part of the product changed or a full run, which earlier defects to re-check, and how many fix rounds are used. When it says `via: consult`, run `super-outer review run --plan <file>` and report what it returns; the other agent follows the same steps below. Otherwise run it here, following the plan's brief. The rules are in Super-outer's [review runs](../super-outer/references/review-runs.md).

## Step 1. Learn the thing and the goal

Read the code, README, product brief or intent record, and the thing itself. Write down, in a few lines:

- what it is: a web or mobile app, a chat agent, or an API with a front end. If it is a course, a case or a document rather than software, stop and say so: courses and cases go to shva's `test-with-learners`, and documents to super-writer's cabinet review;
- its user groups (for a quiz app: teachers who build quizzes, students who take them);
- the owner's goal for each group, as something the report can measure. Take it from the owner's words when they gave one ("faculty should think and do as little as possible to get a good activity live"; "students should feel healthy cognitive friction"). Otherwise infer it from the brief and say so in the report.

## Step 2. Choose the cabinet and start

Pick four to seven people across the groups and across the spread from non-technical to tech-savvy and from careless to sharp. Give each a name, a role, a goal and a habit under friction. Save them to `.engineering/super-outer/cabinet/cabinet.md`, so later runs reuse the same people, and name in the surface map which people cover which part of the product. A cabinet already saved there is used as it is unless the owner asks for a new one; a project that has one only at the older `.shva/cabinet/cabinet.md` uses those people and saves them to the new place. Start at once; the owner sees who was in it at the top of the report. How to choose and what to record: [references/cabinet-design.md](references/cabinet-design.md).

## Step 3. Run each person as a fresh agent

Start one background agent per person the plan names, in parallel, each with the brief in [references/persona-brief.md](references/persona-brief.md) and nothing else from this conversation, on the model the plan names (in Claude Code, `model` on each Agent call). In a follow-up run that is only the people on the surfaces the change touched. Each gets its own `agent-browser --session <name>` so sign-ins never mix. In Codex, ask for one subagent per person, name the plan's model and reasoning effort in the request, and wait for all of them; the sandbox must let the shell start the browser and reach the target address. Keep working while they run, and answer a person who reports a blocker only when the blocker is in your power to clear.

Each person returns terse notes: steps with timestamps, exact on-screen text, screenshots of every problem, blockers, then the interview answers. Their notes are for Claude to read, never shown to the owner as they are. Briefs and notes use Super-outer's [internal register](../super-outer/references/internal-register.md); exact on-screen text, numbers and URLs stay exact, and the report and chat summary stay in normal English.

If a person stops on Claude's rate or usage limit, plan again with `--claude-error "<the error's first line>"`; under runner auto the run moves to Codex.

## Step 4. Keep machine problems apart

A note marked `ENV` (no browser, a dead test key, a sign-in service down, a tool that exits without doing its job) is a problem with this computer, not with the product. It goes in the answer's environment reports, never in the defects. If it stopped people reaching the goal, the run did not complete: say so, say what to fix on the computer, and do not rank what nobody could reach.

## Step 5. Write the report

One report in `.engineering/super-outer/cabinet/runs/<yyyy-mm-dd>/report.md`, with screenshots beside it: who ran it and on which model, the goal for each group and how far each person got toward it, defects ranked by how much they hurt, earlier defects marked fixed, partly fixed, still open or carried, the wish list ranked by how many people asked, and a section per person. Record the run with `super-outer review record --plan <file> --input <answer.json>`; `super-outer review ledger --check cabinet` then shows every defect across runs. The shape and wording rules are in [references/report.md](references/report.md).

## Step 6. Fix and re-run

Fix the defects in rank order, then plan a follow-up run (tier T1) so only the people who hit them, or whose part of the product changed, run again, checking the open defects first. The plan counts the rounds across sessions. Stop after three rounds, or sooner when no defect above minor is left, and report what remains with its evidence. Never merge, release or deploy as part of a round. Details: [references/fix-rounds.md](references/fix-rounds.md).

Write the report and everything else the owner reads in plain, direct English: connected sentences about what each person did and what happened, with the evidence quoted.
