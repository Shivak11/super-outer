# Choosing the cabinet

The cabinet is the skill. A cabinet of similar, capable people finds little; a cabinet that spans the real user base finds where each kind of person gets lost.

## Size and groups

Four to seven people. Give every user group at least one person, and put more people in the group whose experience the owner cares about most. A quiz app's cabinet might have two teachers and five students, because student friction has the most ways to go wrong.

## The spread

Across the cabinet, cover both ranges:

- **Technical comfort:** from someone who barely uses software beyond WhatsApp and email, through someone who uses ChatGPT and writes good prompts but has never heard of skills or MCP, to someone who builds with these tools.
- **Care and sharpness:** from the careless skimmer who types one word and hands in, through the impatient expert who wants it done in two minutes, the careful reader who fills in every field, and the weak user who gets stuck and guesses, to the sharp user who notices every inconsistency.

No two people share both their place on each range and their goal. Each person is a believable member of the real user base, in that base's own language, places and references: for example a business-school teacher at an established or a newer school, or a student who reads on an Android phone.

## What to record for each person

Four lines, saved in `.engineering/super-outer/cabinet/cabinet.md`:

- **Name and role**, with where they work or study.
- **Technical comfort and sharpness**, in plain words.
- **Goal**: the concrete thing they came to do.
- **Under friction**: how they behave when the thing is slow, unclear or wrong (gives up, retries, guesses, complains, reads the help).

Add at the top of the file the thing being tested, the user groups and the owner's goal for each, with the date.

## Who covers which part of the product

A follow-up run re-runs only the people whose part of the product changed, so the surface map, `.engineering/super-outer/review-surfaces.json`, names them: each surface lists in `seats` the people who use it, by a short id made from their name (for example `asha-teacher`). Write or update the map when the cabinet is first chosen and whenever a person or a surface is added. The map's shape is in Super-outer's [review runs](../../super-outer/references/review-runs.md).

## The model for each person

Every person runs on the model the plan names for the change's tier: Sonnet 5.5 for T0 and T1 changes, Opus 5.5 for T2, T3 and protected changes, and Codex's own model when the run is on Codex. A careless, impatient or weak user is written into the brief, not given a smaller model, so what the report calls a defect is the product's, not a small model's misreading.

## Reusing a saved cabinet

If `.engineering/super-outer/cabinet/cabinet.md` exists, use its people. If only the older `.shva/cabinet/cabinet.md` exists, use its people and save them to the new place. Change the cabinet only when the owner asks, or when the thing being tested has gained a user group nobody in the cabinet belongs to; then add one person for that group and say so in the report.
