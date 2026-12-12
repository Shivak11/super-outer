# Breaker and cabinet runs

How `break-the-service` and `test-with-a-user-cabinet` decide whether to run,
who runs them, on which model, over which part of the product, and what they
keep between runs. Both skills read this file; Super-outer's `review` command
does the bookkeeping.

## Contents
- When a run is called for
- Plan the run
- Who runs it
- Which model
- Follow-up or full
- The answer and the ledger
- Problems with the machine, not the product
- A problem a run missed

## When a run is called for

The tier comes from what the change touches, not from how the request was
worded.

| Tier | The change | Breaker and cabinet |
|---|---|---|
| T0 | Wording, style, a rename, a config value, docs | None. Run one only when the owner asks. |
| T1 | A fix or tweak inside scope already reviewed | A follow-up run: only the seats and probes on the surfaces the change touched, and the earlier findings on them. |
| T2 | New behaviour: a state, action, setting, queue, capture path, data field, integration or agent tool | A run on the new or changed surface. Add a new surface to the surface map first. |
| T3 | A release candidate, milestone, overhaul or migration, or anything touching sign-in, payments, private data, destructive data changes, safety hooks, or install and CI | A full run on the other agent's model. |

A protected path is always T3. A T1 change that adds behaviour is T2. No rule
makes every release run the breaker first. The tier is the route's review tier,
or `super-outer ladder` reads it from the diff and prints the flags for the
plan below ([review-ladder.md](review-ladder.md)).

## Plan the run

When the `super-outer` command is not found, use `~/.super-outer/bin/super-outer`
in its place for this and every `super-outer review` command below.

```
super-outer review plan --check breaker|cabinet --tier T0|T1|T2|T3 --request "<the owner's words>"
```

Add `--protected` for a protected path, and `--full` when the owner asks for a
full run. The plan also reads the files the change touches: a protected path
among them makes the run T3 whatever tier was given, and the plan shows the
tier given beside that floor. With no earlier run, those files are the
branch's own commits since it left the main branch plus anything
uncommitted, the same change `super-outer ladder` reads. The plan says whether the ladder calls for this run, who runs it and
on which model, follow-up or full, the surfaces to test, the earlier findings
to re-check and how many fix rounds are used. It writes a brief: follow it,
whoever runs.

## Who runs it

`--runner auto` is the default:

- Claude, unless the owner said Claude is low: in their words ("run the cabinet
  on codex", "Claude is low today"), or with the one-line setting
  `"claude_budget": "low"` in `~/.config/harness-kit/machine.json`.
- Codex when Claude returns a rate or usage limit.
- In a Codex session, Codex.
- A T3 run goes to the other agent, so a different model checks the work. When
  that is Codex and Codex is out of usage, `review run` moves it once to a fresh
  Claude session and records that the other-agent rule was waived for quota.

`--runner claude` or `--runner codex` is the owner's choice and is never
switched. A run stopped by a usage limit says which agent ran out and how to
run it again; it is not a machine problem.

When the plan says `via: consult`, run `super-outer review run --plan <file>`.
Super-outer gives the brief to the other agent in a throwaway copy of the
checkout, reads its answer from a file, keeps its report and records the run.
When it says `via: this-session`, run it here and record it (below).

If a seat or the persona stops on Claude's rate or usage limit during a run in
this session, plan again with `--claude-error "<the error's first line>"`.
Under auto the run moves to Codex. Any other error is a machine problem
(below).

Every report names the runner and the model.

## Which model

Seats and the breaker persona run on Sonnet 5.5 for T0 and T1 changes, and on
Opus 5.5 for T2, T3 and protected changes. On Codex they use Codex's own model,
at medium effort for T0 and T1 and high effort for T2 and T3. Every seat runs
on the tier's model: a careless or impatient person comes from the brief, not
from a smaller model.

## Follow-up or full

Super-outer reads the last completed run of this check from the review ledger,
the changes since that run's commit (uncommitted ones included) and the
project's surface map, `.engineering/super-outer/review-surfaces.json`:

```json
{
  "surfaces": [
    { "id": "checkout", "name": "Checkout", "paths": ["src/checkout/**"], "seats": ["careless-phone-user"], "probes": ["double-pay"], "journeys": ["buy-a-ticket"] }
  ],
  "shared_core": ["src/lib/**", "package.json"],
  "ignore": ["docs/**"]
}
```

A follow-up run tests only the surfaces the change touched and re-checks the
earlier findings on them. Every other earlier finding is reported as carried,
not re-tested, and never as fixed.

The run is full when:
- there is no earlier run;
- the tier is T3;
- the change touches shared core or the surface map;
- a changed path belongs to no surface;
- history was rewritten since the last run;
- three follow-up runs have passed since the last full run;
- the owner asks.

With no surface map yet, the run is full. Draft the map in the answer's
`surface_map_draft`, then save and commit it, so later runs can be follow-ups.
Give every finding its surface id: a finding without one is re-checked only on
full runs.

## The answer and the ledger

Answer in the brief's JSON. Each earlier finding the brief lists gets fixed,
partly-fixed or open, with one line saying what was re-run. Then record it:

```
super-outer review record --plan <file> --input <answer.json>
```

A finding keeps the same id from run to run. The review ledger,
`~/.local/share/super-outer/reviews/ledger.jsonl`, stays on this computer and
holds one line per run: tier, check, runner, model, host, findings, minutes and
cost. `super-outer review ledger --check cabinet` lists every finding with its
latest status. That is the cabinet's lasting ledger across rounds and sessions.

The cabinet's fix rounds are follow-up runs. The plan's `fix_rounds.used`
counts them since the last full run; stop at three.

## Problems with the machine, not the product

A missing browser or tool, a dead key, a failed sign-in, or a tool that exits
without doing its job goes in the answer's `env_reports`, never in its
findings. Super-outer files each one apart from the product's problems. A run
one stopped is recorded as environment-blocked, and the next follow-up run
builds on the last run that finished. Tell the owner in one line what is
broken on the computer and how to fix it.

## A problem a run missed

When a problem turns up that a run should have caught:

```
super-outer review escaped --check breaker|cabinet --title "<one line>" --surface <id>
```

The ledger marks it escaped against the run that missed it, and the next run
on that surface re-checks it.

To measure how often each check catches the owner's real misses, replay it
on the answer keys and grade it: [grading the checks on past misses](review-grade.md).
