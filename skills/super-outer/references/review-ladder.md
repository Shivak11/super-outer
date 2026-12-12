# Review ladder

Which checks a change pays for. The tier comes from what the change touches,
not from how the request was worded. It chooses the reviewers and their models:
depth still sets the question allowance and the approach stage, and the tier
sets the reviewers, the walk and the proof. A T2 or T3 is at least FOCUSED, so
its approach stage runs and plans the proof.

## Contents
- The tiers
- The three rules
- Words that only name a protected page
- Who reads the tier
- Walks
- Reviewers by tier
- Reading a diff

## The tiers

| Tier | The change | Checks |
|---|---|---|
| T0 tidy | Wording, style, a rename, a config value, docs. No new behaviour. | Verify it runs; a light code review. |
| T1 follow-up | A fix or tweak, usually inside scope that was already reviewed. | Verify; code review; a follow-up review of the surfaces the change touched and the earlier findings on them. |
| T2 new behaviour | Adds a state, action, setting, queue, capture path, data field, integration or agent tool. | Walk the affected journey, including coming back later; the matched checklist items; the breaker and cabinet on the new surface; property tests where a promise must hold for every input. |
| T3 release, overhaul or protected | A release candidate, milestone, overhaul, migration or major upgrade; or a protected action. | A full breaker and cabinet on the other agent's model; an independent verifier; the real device or real setup; a differential test against the old behaviour. |

Each tier includes verify and code review. The breaker and cabinet runs follow
[review-runs.md](review-runs.md).

## The three rules

- **Protected floor.** A protected action or path is always T3, whatever any
  other reader says: sign-in and sessions, access rules and roles, payments and
  money, private data and secrets, destructive data changes, the device lock
  screen and overlays (and another app's screen or hardware keys), safety
  hooks and approval rules, install and CI paths.
- **Promotion.** A T1 that adds behaviour is T2.
- **Raise only.** A second reader may raise the tier, never lower it below the
  rules.

## Words that only name a protected page

A protected word is not a protected action. "Make the login button bigger",
"change the colour of the checkout page header" and "update the payment success
message text" change how a page looks or what it says, so they are T0. The
route says so in one line. Every part of the request must be a look or a
wording: "make the login button bigger and stop asking for the one-time code"
is T3, and so is wording that depends on who is asking ("tell users whether
their email is registered"). A look word counts only when it is said of a short
name of something on the page: "make the checkout page header red" is a look,
but "make the billing page show other customers' invoices in a wider table" and
"make login skip the one-time code step to be clearer" change what the page
does, so they are T3. A style or wording change counts the same way: nothing
may follow the name but a look value, so "change the checkout header colour to
green" is a look, and "change the login page layout to let anyone in" is T3.
If the work turns out to change how sign-in,
access or payment behaves, it is T3: say so before going on. Only sign-in,
access and payments can be named this way; the other protected words are
actions in themselves.

In a diff, a file in a components, screens, pages or views folder named for
sign-in or checkout draws the page and sets no floor, unless its changed lines
add or remove what the page does (a token, a session, a code, a charge, an
amount, a redirect). On a mobile app that is where the sign-in call lives.

## Who reads the tier

1. **The rules** (deterministic, free) set the floor and a first reading: the
   prompt hook reads the request; `super-outer ladder` reads a diff, its paths
   and file types, schema and migration changes, new routes, tools and
   settings, and the `REVIEW.md` triggers read from the main branch.
2. **The session's model** judges the rest from the repository, and may only
   raise the tier.
3. **Jev**, when switched on, may raise it too and never lowers it.

## Walks

| The work | Walk |
|---|---|
| A new product or an overhaul, also when a release rides with it | The brief, journey map and story walk, and nothing is built until the owner has seen the plan ([story-walk.md](story-walk.md)). |
| New behaviour (including a protected change that adds behaviour) | A short walk: the one journey it changes, including coming back later, shown with the plan. It does not wait ([story-walk.md](story-walk.md#a-short-walk-for-new-behaviour)). |
| A fix, a tidy, a release, a migration or an upgrade | No walk. A release, migration or upgrade is proved by its differential test. |

## Reviewers by tier

| Tier | Reviewers | Model |
|---|---|---|
| T0 | None beyond the light code review | The session's |
| T1 | A follow-up review of the touched surfaces | Sonnet for reading and review |
| T2 | Dimension reviewers for the new surface; breaker and cabinet on it | Opus |
| T3 | Dimension reviewers; the independent verifier; breaker and cabinet in full on the other agent | Opus, and the other agent's model for the breaker and cabinet |

Builders inherit the session's model. At most six agents per task.

## Reading a diff

```
super-outer ladder [--request "<the owner's words>"] [--base <ref>] [--head <ref>] [--follow-up] [--adds-behaviour]
```

It prints the tier, the floor and what set it, the walk, the checks and the
matched `REVIEW.md` triggers. Give its tier to `super-outer review plan --tier`,
with `--protected` when the floor is set. A trigger line in `REVIEW.md` reads
"trigger → check → incident"; a line may name its tier (for example `T3`), and
a matched line without one asks for T2. A trigger with paths in backticks
matches those paths; otherwise its words are matched in the request and the
changed paths.
