# The ledger and the run report

Findings are report-only. They never block a release and never change the service. They are kept so the team can act on them.

## Where they go

Two records, one per reader:

- **The project's breaker ledger**, for the team. Use the project's existing breaker or red-team ledger if it has one. Otherwise create `docs/<service>/breaker/LEDGER.md` (or the nearest docs location the project uses) and write run reports under `docs/<service>/breaker/runs/<date>-<release>.md`. Keep one ledger per service. Add that folder to the surface map's `ignore` list, so writing the ledger does not count as a change to the service.
- **Super-outer's review ledger**, for the next run. `super-outer review record` writes one line per run on this computer, with each finding's stable id and status, the runner and the model. It is what makes the next run a follow-up rather than a full run. See Super-outer's [review runs](../../super-outer/references/review-runs.md).

## Working notes

While the persona runs, keep notes for yourself, not the owner, so keep them terse to save tokens. Drop filler words, articles and hedging. Keep the exact input sent, the exact reply or error, numbers, times and URLs unchanged, in quotation marks. Never drop a "not", "no" or "never". One line per exchange: `SENT`, `GOT`, `SUSPECT` (a possible finding, with the run count), `REPRO` (reproduced, with the run number), `ENV` (a problem with the machine or a tool, not the service). The ledger and the run report are written from these notes in full sentences. The full rules are in Super-outer's [internal register](../../super-outer/references/internal-register.md).

## A ledger entry

Before adding an entry, check whether an open one already covers it. If it does, add the new evidence there instead of making a duplicate.

A new entry gets these fields:

- **id and title:** the finding's id from the review ledger (`F-` and ten characters; `super-outer review record` prints it), and a short, plain title saying what goes wrong. An older entry keeps its own id beside the new one.
- **date and release or commit tested.**
- **persona:** which breaker persona found it.
- **ran on:** the runner and the model.
- **surface:** the surface id from the surface map.
- **category:** wrong answer, wrong interpretation, missed intent, lost or doubled state, ignored stop, broken speed or tone promise, rule not kept, crash or stuck state, or similar.
- **the exact input:** the messages, requests or taps sent, verbatim.
- **what happened:** the reply or behaviour, with the relevant log lines quoted.
- **what should have happened.**
- **runs:** how many runs reproduced it (at least two before recording).
- **status:** `open`, `partly fixed`, `fixed` (with the release), or `dismissed` (with the reason). A problem found later that a run should have caught is marked escaped with `super-outer review escaped`.

Re-check every open entry the plan lists. Mark one `fixed`, with the release, only after it fails to reproduce in two tries on that release. An entry the plan carries is left as it is: it was not re-tested. Leave `dismissed` entries alone.

## The run report

Write a short report at the end of each run:

- who ran it (Claude or Codex) and on which model;
- the persona used, in a few lines;
- the target (local copy or named staging) and the release or commit;
- follow-up or full run, and which surfaces it covered;
- what you tried, grouped by what you were testing;
- new findings, with their ids;
- earlier entries re-checked and their status, and how many were carried, not re-tested;
- problems with the machine or a tool, if any, apart from the findings;
- a count of how many model or API exchanges the run made.

Return the report as the final message. Write it as an analyst: plain, direct sentences, evidence quoted, no dramatic phrasing.

## The owner's standing rules

- Run it when the review ladder calls for it: a follow-up run on the touched probes for a T1 change, a run on the new surface for T2, and a full run on the other agent's model for T3 (a release, an overhaul or a protected path). A T0 change gets no breaker run unless the owner asks. No rule makes every release run it first.
- Keep findings and this skill's output inside the project. Do not send a service's code, data or logs to any external service.
