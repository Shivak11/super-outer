# harness-fit: the shape of what it hands back

One per plugin per run. Keep private material out: reference gold sets and
past prompts by path.

## 0. Assumptions and scope map

- Plugin, version, branch and commit audited; host and model the audits ran on;
  target model judged against.
- Scope map: every part of the plugin, the audit it went to, or "not audited"
  with the reason.

| Part | Files | Audit |
|---|---|---|
| Skills and their always-read references | `skills/<name>/SKILL.md`, … | prompt-audit |
| Agents, commands, shipped instruction files | `agents/*.md`, … | prompt-audit |
| Hooks and injected text | `hooks/hooks.json`, the hook script, session-start text, route lines | harness-audit |
| Dispatch, retries, caps, budgets, runners | sizing code, consult runner, task budgets | harness-audit |
| Codex-only files, non-Anthropic routes | `agents/openai.yaml`, `.codex/agents/*.toml`, … | not audited |

## 1. Summary

The two or three changes with the biggest likely payoff, in plain words: what
the owner would notice (fewer questions, faster answers, lower cost), not the
mechanism. Then counts per audit group.

## 2. Findings, ranked by likely payoff

Each: location (`file:line`), pattern, what it was written or tuned for (model
and commit), why it no longer fits, confidence, action (`remove`, `rewrite`,
`add`, `re-set`, `measure`, `flag`), and how to measure it.

## 3. KEPT

| Kept | Where | Basis (boundary, approval rule, safety guard, tested limit, incident, trigger text, output contract) |
|---|---|---|

## 4. Not audited

The Codex-only files and other routes, and what would need checking there
before a shared-text change ships.

## 5. Proposed diff

One finding per hunk, labelled **mechanical** (no behaviour change expected) or
**behavioural** (measured one at a time). Name the tests that assert old wording
and change with the hunk. Nothing here is applied.

## 6. Measurement plan

| Finding | Evals | Metric (score holds; cost or turns drop) | Before | After | Cost |
|---|---|---|---|---|---|

Fill "Before" for every free deterministic check now; leave "After" empty until
the owner picks the finding.

## 7. What needs the owner

One decision at a time, each with a recommendation.
