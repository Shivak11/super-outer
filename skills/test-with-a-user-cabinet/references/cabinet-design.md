# Choosing the cabinet

The cabinet is the skill. A cabinet of similar, capable people finds little; a cabinet that spans the real user base finds where each kind of person gets lost.

## Choosing people from the record

When the product has a people record, `.engineering/super-outer/people/people.md`, the cabinet comes from it ([people record](../../super-outer/references/people.md)). These people are drawn from real voices; invented ones are a fallback.

- **One person per card.** Each card becomes one person. Give them a first name that fits the card, and take their role, goal and habit under friction from the card's situation, what they are trying to get done, and what annoyed them in tools they tried.
- **Fill gaps with at most two invented people.** Lay the cards on the two ranges below and against the user groups. When the cards leave a gap in the spread, such as nobody who barely uses software or nobody careless, add at most two invented people to fill it, each marked `invented` with the gap it fills. Every user group gets at least one tester: when no card covers a group, an invented person fills it. Never add an invented person for any other reason.
- **Record the source.** At the top of `cabinet.md`, write the record's version. Beside each person, write the card they come from as `card <n>, people v<N>`, or `invented: <gap>`. A card marked `thin` or `outside region` keeps its mark in the cabinet file.
- **When the record changes.** When the record's version is newer than the one in `cabinet.md`, choose the people again from the current cards, keep the names of people whose card is unchanged, and say in the report what changed.
- **Seven at most.** The cabinet never exceeds seven. When seven cards leave a gap in the spread, no invented person is added; name the gap in the report instead. When seven cards leave a user group with no tester, the invented person for that group takes the seat of the card with the fewest voices, and the report names the card left out.

Without a record, choose the cabinet as the rest of this file describes.

## Size and groups

Four to seven people. Give every user group at least one person, and put more people in the group whose experience the owner cares about most. A quiz app's cabinet might have two teachers and five students, because student friction has the most ways to go wrong.

## The spread

Across the cabinet, cover both ranges:

- **Technical comfort:** from someone who barely uses software beyond WhatsApp and email, through someone who uses ChatGPT and writes good prompts but has never heard of skills or MCP, to someone who builds with these tools.
- **Care and sharpness:** from the careless skimmer who types one word and hands in, through the impatient expert who wants it done in two minutes, the careful reader who fills in every field, and the weak user who gets stuck and guesses, to the sharp user who notices every inconsistency.

No two people share both their place on each range and their goal. Each person is a believable member of the real user base, in that base's own language, places and references: for example a business-school teacher at an established or a newer school, or a student who reads on an Android phone.

## What to record for each person

Six lines, saved in `.engineering/super-outer/cabinet/cabinet.md`:

- **Name and role**, with where they work or study.
- **Technical comfort and sharpness**, in plain words.
- **Goal**: the concrete thing they came to do.
- **Under friction**: how they behave when the thing is slow, unclear or wrong (gives up, retries, guesses, complains, reads the help).
- **Account**: the seeded test account they sign in with, in the state their journeys need.
- **Covers**: the journeys of the test plan they take ([test-plan.md](test-plan.md)).

Add at the top of the file the thing being tested, the target (the named staging, or the local copy and why), the user groups and the owner's goal for each, the seed script and when the test sessions expire, with the date.

## Who covers which part of the product

A follow-up run re-runs only the people whose part of the product changed, so the surface map, `.engineering/super-outer/review-surfaces.json`, names them: each surface lists in `seats` the people who use it, by a short id made from their name (for example `asha-teacher`). Write or update the map when the cabinet is first chosen and whenever a person or a surface is added. The map's shape is in Super-outer's [review runs](../../super-outer/references/review-runs.md).

## The model for each person

Every person runs on the model the plan names for the change's tier: Sonnet 5.5 for T0 and T1 changes, Opus 5.5 for T2, T3 and protected changes, and Codex's own model when the run is on Codex. A careless, impatient or weak user is written into the brief, not given a smaller model, so what the report calls a defect is the product's, not a small model's misreading.

## Reusing a saved cabinet

If `.engineering/super-outer/cabinet/cabinet.md` exists, use its people. If only the older `.shva/cabinet/cabinet.md` exists, use its people and save them to the new place. Change the cabinet only when the owner asks, or when the thing being tested has gained a user group nobody in the cabinet belongs to; then add one person for that group and say so in the report. The cabinet still never exceeds seven: when it already has seven, the new group's person takes the seat of the person whose card has the fewest voices, or of an invented person, and the report names who was left out.
