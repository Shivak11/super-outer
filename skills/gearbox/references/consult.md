# Consulting the other agent

## Contents
- Request fields
- What comes back
- Limits and refusals
- Modes
- Settling a disagreement

## Request fields

`super-outer consult --stdin` (or `--input <file>`) takes one JSON object:

| Field | Meaning | Default |
|---|---|---|
| `to` | `codex` or `claude` | the other agent |
| `purpose` | `diagnose` (an independent root cause), `review` (a fresh check of a finished change), `alternatives` (genuinely different designs, with mockups if useful), `plan` (a plan the question asks for, such as the user cabinet's test plan; no review and no code changes) | required |
| `question` | what the other agent should find out, in plain words | required |
| `acceptance` | list of what must be true when it is right | none |
| `files` | where to start reading | none |
| `stage` | `A`: without your hypotheses, so the other agent is not anchored on them. `B`: adds `hypotheses` | `A` |
| `hypotheses` | what you already tried and believe; used only in stage B | none |
| `effort` | Claude: `low`, `medium`, `high`, `xhigh`, `max`. Codex adds `ultra` | `high` |
| `model` | a specific model, only when there is a reason | the host default |
| `timeout_s` | 60 to 3600 | 900 |
| `owner_asked` | `true` when the owner asked for this consultation | `false` |

Use stage B only when stage A came back without an answer, or when the history
saves the other agent real work. A final independent verifier never sees stage
B hypotheses.

Super-outer adds to the brief the failing tests it recorded and a summary of
the uncommitted change, so do not paste test output into the question.

## What comes back

JSON with `outcome` and, when it worked, `answer` (read from the answer file the
other agent was told to write), `changed_files`, `copy` and `see_changes` (the
command that shows its diff). A copy with no changes is removed; a copy with
changes is kept until you have looked. Remove it when done with
`git worktree remove --force <copy>`.

Outcomes: `ok`, `timeout`, `auth` (the other tool is not signed in; tell the
owner), `rate_limited` (its plan limit is reached; carry on without it),
`failed`, `invalid_output`, `refused`, `budget_exhausted`. Each failure carries
the reason or the last lines of the other tool's errors.

## Limits and refusals

- No consultation from inside a consultation.
- One consultation at a time per repository.
- At most 3 consultations and 30 minutes of consultation per task.
- A time limit ends the other agent and everything it started.

Consultations use the owner's existing Claude and ChatGPT subscriptions and
count against those plans' usage limits.

## Modes

The owner sets one with `super-outer gearbox mode <mode>`; `super-outer gearbox
status` shows it with recent runs and consultations.

- `auto` (default): consult without asking.
- `consult`: ask the owner first, in one line: why, what the other agent would
  do, and the expected benefit.
- `solo`: consult only when the owner asks (`"owner_asked": true`); raise
  effort through subagents.
- `off`: no advice after test runs.

## Settling a disagreement

When the two agents disagree, the tests and the code decide, not the higher
effort level and not either agent's reputation. Run the experiment that
separates the two views. Allow at most one rebuttal round. A consequential
trade-off that evidence cannot settle goes to the owner as two options with the
consequence of each.
