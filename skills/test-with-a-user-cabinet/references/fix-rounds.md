# Fix and re-run

After the report, Claude fixes what the cabinet found and runs the affected people again.

## One round

1. Take the defects in rank order. Fix each in the code with a check that fails on the old behaviour where one is feasible, following the repository's own rules for branches, tests and commits.
2. Plan a follow-up run: `super-outer review plan --check cabinet --tier T1` (`~/.super-outer/bin/super-outer` when `super-outer` is not found). It names the people whose part of the product the fixes touched and the defects to re-check. Run only them, with the same brief, the same account and a new browser session name. Each person checks the open defects first, then completes the goal again.
3. Record the run, then update the report with the across-rounds section: each defect fixed, partly fixed, still open or carried.

## Limits

- **At most three rounds** for the same task, counted across sessions, agents and hand-offs: the plan's `fix_rounds.used` is the count, read from the review ledger. Stop sooner when no defect above minor is left.
- After the third round, stop and report what remains, with its evidence, the risk to each group and the recommended next step, for the owner to decide.
- A defect that needs a product decision (what the thing should do, not how) is not fixed in a round. It goes to the owner as a question.
- A round never merges, releases, deploys or touches a live site. Those stay with the owner and the repository's own release rules.
