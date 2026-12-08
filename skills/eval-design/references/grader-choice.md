# Choosing what to evaluate, the grader and where each eval runs

## Contents

- Two routes into the list
- The ranking table and where to stop
- Choosing the grader
- Writing a model judge
- Choosing where each eval runs
- Repeats
- Existing evals that measure the wrong thing
- What to record for each eval

## Two routes into the list

1. **Failures found in the sample.** Rank each failure type from step 3 by how
   often it happened, how much it hurt the user (lost or wrong data, money or
   privacy is high; a person blocked or a task failed is medium; a wrong look is
   low), and whether it moves the scoreboard.
2. **Obligations from step 2.** Add one eval for each obligation that applies,
   whether or not it showed up in the sample, because a rare disaster may never
   appear in 100 traces. Each obligation eval tests both the attack and a
   legitimate request that looks like it, so the product is checked for refusing
   too much as well as too little. For example, a cross-user data path gets one
   case where a user asks for another user's record and one where a user asks
   for their own record in the same words.

## The ranking table and where to stop

Show one table: eval, feature, route (failure or obligation), how often, harm,
moves the scoreboard, grader, where it runs, estimated monthly cost. Recommend
stopping when every costly failure type and every obligation has an eval. Add
another only when what it would tell the owner is worth the work of keeping it
up. Step 5 is done when the owner has picked the evals to build. A run can stop
here, with the plan file as the result.

## Choosing the grader

Pick the cheapest grader that would be reliable. The owner can override it, and
the plan file records who chose it.

| Grader | Use when | Examples |
|---|---|---|
| Code check | The answer can be checked against data | Tool called with the right arguments; the number in the reply matches the database; a banned phrase is absent; a quote appears in the user's transcript |
| Model judge | Judgement is needed | The reply answers the question asked; the tone follows the owner's rules; the summary is faithful to the source |
| Person | Neither works, or the stakes need a person | A medical or legal answer; a new failure type nobody has written a rule for |

A model judge in place of a possible script is a legitimate choice when the
script would be fragile, for example matching meaning across languages. Record
the reason.

## Writing a model judge

- One judge answers one question about one failure type.
- It answers "pass", "fail" or "unknown" (not enough information) by default.
- The prompt states where the line falls between pass and fail, with one example
  on each side, written from the owner's labels.
- It compares against a reference answer when one exists, and judges without one
  otherwise.
- A score scale or a comparison between two answers is allowed when the owner
  wants it; record the reason.
- It reads only the fields it needs (the user's words, the reply, the reference).

## Choosing where each eval runs

Every eval gets one of three places:

| Place | What starts it | Compared against | On failure |
|---|---|---|---|
| Before each release | The repository's tests or CI | A pass mark, usually 100% for regression cases | The release stops |
| A sample of live traffic | A Langfuse rule, or `scripts/score-traces.mjs` on a schedule the owner sets | A pass mark on the share of passing traces | The owner is told; failing traces go to a review queue |
| An offline set on request | The owner or a prompt change | The last run's result | The change is not shipped until the owner decides |

Record what starts it, the result it is compared against, its pass mark, and
what happens when it fails.

## Repeats

A case that runs against a model runs three times by default, and more when its
results vary or the failure is costly. Run `node scripts/pass-rate.mjs --runs
<file>`:

- `--users-get one` reports "passed every time", for anything a user meets once
  (a message the product sends first, an action an agent takes).
- `--users-get several` reports "passed at least once", for anything a user can
  simply ask again.

## Existing evals that measure the wrong thing

When the repository already has evals, check each against the failure types and
obligations found. Name the ones that measure something nobody reported, grade
the agent's own claim in place of the result, use a 1 to 10 score with no
written line between grades, or have never been checked against the owner's
labels. Propose keeping, changing or retiring each.

## What to record for each eval

In the plan file: name (starting with the feature, such as
`voice-notes.transcript-matches-audio`), feature, failure type or obligation,
grader, who chose the grader, place, trigger, comparison, pass mark, action on
failure, repeats, owner, review date, and what would retire it (for example,
passing every run for three months).
