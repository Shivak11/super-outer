---
name: taste-fit
description: Runs the taste upgrade cycle for any plugin from the owner's real verdicts. Harvests his approvals, rejections, corrections and redirects from Claude Code and Codex session history into each plugin's taste store, clusters them by situation (product, audience, purpose, surface, stage), proposes rule changes scoped to the situations they came from, replays them on the collected cases including holdouts, and sends a one-page summary. Changes nothing until the owner says go, then ships through GitHub, CI and an install. Use when the doctor says a taste-fit upgrade is due, when asked how a plugin's work is landing with the owner, or to run taste-fit, a taste upgrade or a taste review for a plugin. Not for fitting prompts to a newer model (use harness-fit) or for labelling a static gold set.
---

# Upgrade a plugin's taste from real use

The owner's approvals and rejections depend on the situation: a look he turns
down for one product can suit another, and a rule taken from one product
misfires on the next. So taste is learned from what he actually says during
real work, case by case, each with its situation, and a lesson stays with its
situation until it recurs in two or more different ones.

Every plugin carries the harness kit, which keeps one taste store per plugin
(local, or a folder the machine config names) and does the reading and
counting. Run it from the plugin's root:
`node <plugin root>/harness-kit/bin/kit.mjs taste …` (in Claude Code the root
is `${CLAUDE_PLUGIN_ROOT}`; in Codex it is two folders above this skill's
folder). `kit taste --help` lists every option.

## Hard rules

1. **Nothing in a plugin changes until the owner reads the one-page summary
   and says go.** Then the change goes through a branch, the plugin's tests and
   evals, GitHub CI and an install from GitHub, never a local copy.
2. **His words stay in the stores.** Cases are private: never paste them into a
   repository, a pull request, CI or an outside tool. The summary quotes only a
   few short phrases, and rule text that ships says "the owner".
3. **Scope before generalising.** A lesson seen in one situation becomes a rule
   for that situation only (that product, surface or stage). It becomes a
   plugin-wide rule only when it recurs in two or more different situations.
4. **Holdouts are never read while writing rules.** They are replayed last, to
   check that a change works on cases it was not written from.
5. **Observe, don't ask for labels.** When a case's situation is unknown, keep
   it unknown. Never ask the owner to label sets; one summary per cycle is the
   only thing he reads.
6. **A broken store or harvest is an environment problem**, reported with
   `kit report-env`, never read as taste.

## The cycle

1. **See what is due.** `kit taste status --all` shows each plugin's store,
   its cases, holdouts, cycles and when the next upgrade is due (two cycles
   fifteen days apart, then monthly, from the machine config).
2. **Harvest every store.** `kit taste harvest --all` reads both hosts'
   session history since the last harvest and adds new cases; running it
   again adds nothing. On a first cycle, also seed the stores from any
   labelled sets the owner keeps (paths in his private notes):
   `kit taste import --format labelled <files>` and
   `kit taste import --format routing <corpus>`.
3. **Cluster by situation.** `kit taste report --plugin <id> --split train --json`
   gives first-showing acceptance, rounds to approval, rejection reasons with
   examples, misroutes and lesson candidates with their scope. Read the cases
   themselves, grouped by situation, not just the tags. Low-confidence
   corrections are often product feedback given while testing a build: keep
   only those that say how the work should look, read or behave.
4. **Propose scoped rule changes per plugin.** For each lesson: the change (in
   the plugin's own skill or reference), its scope (one situation, or
   plugin-wide only when it recurs), the case ids it rests on, and what it
   would have changed. Prefer removing or narrowing a rule his rejections trace
   to over adding text. Misroutes go to the plugin's skill descriptions and the
   trigger test (`kit trigger-test`), not to taste rules.
5. **Replay.** Run the plugin with each proposed change on the training cases
   of that situation, then on the holdouts (`--split holdout`): re-render or
   redraft from the case's situation and artifacts, and have a reviewer who did
   not write the rule judge whether each rejection would now be avoided and
   each approval kept. A change ships only if no approved case regresses and
   the holdouts agree. Estimate the cost first; ask before spending beyond the
   plugin's usual eval budget.
6. **Send the one-page summary.** In plain words: how his verdicts went since
   the last cycle (approved at first showing, rounds to approval, misroutes),
   the three to five proposed changes each with its scope and two or three of
   his own short phrases as evidence, the replay results including holdouts,
   and what was left alone and why. Then wait for his go.
7. **Ship or close.** On go: branch, apply, run the plugin's tests and evals,
   push, wait for CI, install from GitHub, then
   `kit taste cycle --plugin <id> --outcome shipped --summary <path>`.
   If he declines: `kit taste cycle --plugin <id> --outcome declined`. Either
   way the next cycle is counted from today.

When the machine config points the stores at the owner's notes folder,
taste-fit writes only its own store files there. Lasting conclusions about his
taste go through that folder's own review, not direct edits.

## For plugins that show work

A plugin that puts something in front of the owner for a verdict records it,
so the verdict pairs with exactly what was shown and its situation:
`kit taste record --plugin <id> --skill <name> --situation '<json>' --artifact <path>`,
or `{ "skill", "situation", "artifacts": [paths], "thread", "round" }` on
stdin. The situation is a few short labels (product, audience, purpose,
surface, stage, and others such as focus); paths and hashes only, never the
content. The kit refuses a label that holds draft text.
