---
name: gearbox
description: Decides what a coding agent does when it is stuck, from recorded test results rather than its own account. Runs tests through Super-outer so pass or fail and repeated failures are recorded, then chooses the next step - fix at the same effort, check the machine, hand one bug to a higher-effort subagent, or get an independent diagnosis, review or alternative designs from the other agent (Claude Code asks Codex, Codex asks Claude) working in a throwaway copy of the project. Use when the same test keeps failing, when going in circles, before calling a critical change done, when a design is unsettled, or when the user asks for a second opinion or to involve Codex or Claude.
---

# Gearbox: effort, the other agent, and when

The agent the owner started stays in charge of the task. This skill decides how
hard to think on the piece that is hard, and when the other agent should look,
from evidence.

## 1. Run tests through Super-outer

Run every test command as `super-outer test -- <command>`, for example
`super-outer test -- npm test` or `super-outer test -- pytest -q tests/test_api.py`.
It records the real pass or fail and the failing tests, and compares them with
the last run of the same command:

- `first`, `changed`, `improved`, `fixed`, `passed`: carry on.
- `repeated`: the same failures as last time. After two repeats a line of advice
  appears. Act on it.
- `unknown`: the output was too large to read fully. Not progress.

An agent saying tests pass is not evidence; the run record is.

## 2. Choose the next step from the evidence

| Evidence | Do |
|---|---|
| Syntax, import or typing error | Fix it at the same effort. |
| The runner says the machine failed (command not found, connection refused) | Check the setup; do not change code. |
| First functional failure | One more attempt at the same effort. |
| Same failure repeated twice | Re-check the assumption behind the fix; hand this one bug to a higher-effort subagent. |
| Same failure after effort was raised | Switch: independent diagnosis from the other agent. |
| New failures after a fix | Find what the fix broke before trying more. |
| The requirement itself is unclear | Ask the owner. More effort does not help. |
| A rare edge case with little damage | Record it and move on. Data loss, money, security and privacy are never "little damage". |

## 3. Raise effort for one subtask only

Hooks cannot change effort; only the owner's `/effort` (Claude Code) or
`/model` (Codex) changes the session. Raise effort by handing the one hard
subtask to a subagent with a higher effort: in Claude Code an Agent call to a
subagent whose definition sets `effort: high`, `xhigh` or `max`; in Codex a
custom agent role with a higher `model_reasoning_effort`. When it returns, the
rest of the task continues at the session's own effort. Suggest the owner
change session effort only for a whole stretch of hard work, once, in one line.

## 4. Consult the other agent

```sh
super-outer consult --stdin <<'JSON'
{"purpose": "diagnose", "question": "What the other agent should find out, in plain words.",
 "acceptance": ["what must be true when it is right"], "files": ["where to start"]}
JSON
```

It defaults to the other agent, stage A (without your own hypotheses) and high
effort. The other agent works in its own copy of the project with your unsaved
work applied, may write and run anything there, and cannot touch your files.
Bring across only what you have checked with `super-outer test`. A consultation
is advice, never proof.

Read [references/consult.md](references/consult.md) before the first
consultation in a session: request fields, outcomes, limits, modes and how to
settle a disagreement.

Consult without waiting for failures only when it pays:

- `review` before calling a CRITICAL change done (sign-in, payments, personal
  data, destructive migrations);
- `alternatives` before building a new user-facing interaction whose design is
  not settled.

Not for routine features, text changes or ordinary fixes, and never just
because the other agent is available.

## 5. Back to normal, and what to tell the owner

When the hard subtask's tests pass, carry on at the session's own effort with
no consultant; one hard bug does not raise the effort of the rest of the task.
Tell the owner only what changes what they see, in one line: "The same failure
came back three times; Codex is diagnosing it independently." "Codex found the
cause; I applied its fix and the tests pass." Keep routine runs silent.
