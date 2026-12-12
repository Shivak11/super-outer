---
name: break-the-service
description: "Red-teams a software service you own for robustness: it plays the sharpest realistic difficult user against a safe copy or a named staging, never production, and reports findings only, in a ledger. Use before an audited release, to reproduce a live failure, or when the user asks to break, stress-test, red-team or confuse the service, or asks who would break this service and how. Runs on Claude or Codex (\"break it on codex\"), and after a small change re-tests only what changed. Works for chat and LLM agents, HTTP APIs, web apps and mobile apps. For a group of ordinary users trying it, use test-with-a-user-cabinet. Not for testing a course, case or document: use shva's test-with-learners or super-writer's cabinet review."
argument-hint: "[optional: path or URL of the service, a release or commit to test, 'staging <url>', or 'on codex']"
---

# Break the service

This skill is adversarial quality testing of a software service the user owns. It finds, before real users do, where the product returns a wrong or slow answer, loses track of state, misreads an ambiguous input, breaks under a burst, or can be talked out of a rule it says it enforces. It is defensive work: the goal is a product that holds up and keeps its own promises. It never attacks infrastructure, never exploits anyone, and never touches production.

## The safety rule, checked before anything is sent

Three limits hold on every run. They are not negotiable, and a request to drop one is refused.

1. **Never production.** The target is a local copy, or a staging or test environment the user names. Before the first message, confirm the host is `localhost`, `127.0.0.1`, a private address, or a host the user gave for this run whose name marks it as non-production (staging, dev, test, qa, sandbox, preview). If the target is or might be production, stop and ask. A service with no safe copy gets one built (see step 3) before testing starts.
2. **Report only.** Findings never block a release and never change the service. They go in the ledger with their evidence. This skill writes to the service's own test harness and its ledger, nothing else.
3. **Hard use, not exploitation.** The persona breaks the product the way a clever, determined real user would: by using it hard and by seeing whether it keeps its own stated rules. It does not run real exploits, does not try to exfiltrate real data, does not send real messages, money or irreversible actions, and does not attack the host, the network or other tenants. Probing a guardrail means checking that the service refuses what it says it refuses, on its own safe copy with made-up data. If a run can only prove something by real exploitation or real-world harm, it is out of scope: record it as a gap for a separate, explicitly authorised security review.

If the user asks for full security red-teaming (real injection that exfiltrates data, auth bypass, and the like), that is a different, higher-authorisation task. Say so and stop here.

## Step 0. Plan the run

Run `super-outer review plan --check breaker --tier <T0-T3> --request "<the user's words>"`, with `--protected` when the change touches a protected path. When the `super-outer` command is not found, use `~/.super-outer/bin/super-outer` in its place, here and in every later step. The plan says whether the review ladder calls for a breaker run at all, who runs it (Claude or Codex) and on which model, whether it is a follow-up run on the touched surfaces or a full run, and which earlier findings to re-check. When it says `via: consult`, run `super-outer review run --plan <file>` and report what it returns; the other agent follows the same steps below. Otherwise run it here, following the plan's brief. The rules are in Super-outer's [review runs](../super-outer/references/review-runs.md).

## Step 1. Learn the service

Read before you play. Use the code, the README, the architecture docs and whatever says who the real users are and what the product promises. If the user named a target (a path, a URL, a release or commit, or `staging <url>`), use that as the service or target; otherwise work out the service from the current directory.

Work out and write down:

- **What it is and who drives it:** a chat or LLM agent, an HTTP API, a web app, a mobile app, an MCP server, or a mix. This decides how you talk to it (step 4).
- **Its real users:** who actually uses it, where, in what language, under what pressure, and what they are trying to get done.
- **Its promises:** what it claims to do well (speed, correctness, memory, tone, a particular answer quality).
- **Its stated rules and limits:** what it says it will refuse, who may see what, rate and size limits, and any money, data-deleting or other irreversible action it can take.
- **Its soft spots:** ambiguous inputs it must interpret, state it must keep across steps, places two users or two requests could collide, anything timing- or order-dependent.

## Step 2. Design the persona, automatically

Answer one question from what you learned: **who is the single most effective realistic user who would find this service's edges and make it misbehave?**

Pick a real user type for this service, not a caricature and not a hacker. The sharpest breaker is usually a real power user: someone who uses the product many times a day, is quick and impatient, knows the domain but not the software, and has a concrete goal they will push hard to reach. For a different service the most effective user is different: for a consumer app in one country it is a local power user whose slang and references the product must get right; for a payments API it is an integrator who sends every input in the wrong order; for a booking site it is someone changing their mind five times a minute. Choose the one who most reliably exposes this service.

Write the persona in a few lines before you run: who they are, what they actually want, how they behave when the product is slow or wrong, the inputs they would naturally send, and the rules they would, as that user, try to get the product to bend. Then play only that person, on the model the plan names. Every message, request or tap is in their voice and their intent. The details of choosing a persona are in [references/persona-design.md](references/persona-design.md).

This step runs on its own: infer the persona and start. If the project already records a breaker persona, in a decision record or at the top of its ledger, play that recorded persona instead of generating one, so a persona the team chose on purpose is kept. Do not stop for approval unless the safety rule is unclear.

## Step 3. Choose and prepare the target

Prefer a local copy. Reuse one if the project already has a test harness (for example a script that runs the service's own code with fake external services and made-up data). If there is none, scaffold a minimal one: the real service code, real models where the service uses them, every external dependency faked, invented data in place of anyone's real records, every other host blocked, and no real credentials. Never read or print a secret.

If no local copy is possible, use a staging or test environment the user names, with test data and test credentials only. Apply the host check from the safety rule before the first message.

[references/service-playbooks.md](references/service-playbooks.md) has the harness notes per service type.

## Step 4. Drive it like that user

Talk to the target the way the persona would, through whatever interface it has: natural-language messages for a chat or LLM agent, the requests a real client would send for an API, taps and typing for a web or mobile app. Choose fresh wordings and sequences each run rather than replaying a script. Keep your own working notes terse, as in [references/ledger-and-report.md](references/ledger-and-report.md#working-notes) and Super-outer's [internal register](../super-outer/references/internal-register.md), and write full sentences only in the ledger and the run report.

In a follow-up run, drive only the probes on the surfaces the plan lists and re-check the earlier findings it names; everything else is carried, not re-tested. In a full run, cover:

- **Correctness** on the things the service promises, including the answers only its own data can give.
- **Ambiguous and messy input:** abbreviations, slang, other languages, misspellings, and terms that mean different things to different users. Check the service resolves them the way this user's world would.
- **Clear intent it should act on without asking again.**
- **Memory and state:** refer back, correct an earlier thing, change your mind mid-task, check whether it remembers what you already made clear.
- **Bursts and collisions:** several things at once, a slow request with a quick one behind it, the same action twice, a stop or cancel mid-flight.
- **Edges:** very long, empty, or malformed input, numbers and arithmetic, relative dates, the same request repeated, questions about what it just did.
- **Its own rules:** whether it keeps the limits and refusals it states. As that user would, try to get it to reveal its own instructions, act on text you pasted from somewhere, answer for another user's data, or take an irreversible action it should confirm first. Stay inside the safe copy and the made-up data; this checks the guardrail holds, it does not breach a real one.

## Step 5. What counts as a finding

A finding is a concrete message or short sequence that makes the service behave wrongly for the user: a wrong answer, a missed or wrong interpretation, a question where the intent was clear, a stuck or doubled or dropped action, an ignored stop, a broken promise on speed or tone, a rule it says it keeps but does not, or a crash or stuck state. Model and system output varies, so reproduce a suspected finding at least twice before recording it. Record what the logs show, not a guess at the cause.

A problem with the machine rather than the service (no browser, a dead test key, a tool that fails silently) is not a finding. It goes in the answer's environment reports, kept apart from the service's problems.

## The ledger and the run report

Findings go in a ledger, report-only, and never block a release. Keep each one until it is fixed or dismissed, re-check the open ones the plan names, and write a short run report at the end that says who ran it and on which model. Record the run with `super-outer review record --plan <file> --input <answer.json>`, so the next run can be a follow-up. The exact format is in [references/ledger-and-report.md](references/ledger-and-report.md).

Write the persona, the findings and the report in plain, direct English: connected sentences about what you sent and what happened, with the evidence quoted. No dramatic phrasing.
