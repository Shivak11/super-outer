---
name: steward
description: House rules for looking after pull requests in this repository
user-invocable: false
disable-model-invocation: true
---

- Target branch: `main`. Never merge, approve or turn on auto-merge; the owner merges, and installs come only from a branch whose CI passed, on the owner's word.
- Push as an account with write access to Shivak11/super-outer; check `gh auth status` first, because the default account may not be that one.
- Commits: one-line Conventional Commit subjects (`fix: ...`, `feat: ...`), as in this repository's history. Never amend or force-push commits someone else made.
- Lockfile: this repository has none; do not add one in a pull request.
- After a change to shipped files: `git add` any new file, run `npm run -s sync:digest`, and commit the digest it updates. The command refuses while a new file is untracked.
- Before each push, run `npm run verify` and the verify skill (`.claude/skills/verify/SKILL.md`), from a checkout path with no spaces.
- Work on failing checks, merge conflicts and Important findings. Leave design-level review comments to the author.
- Flaky checks: the speed tests (credential words, hook wait) fail when the runner is heavily loaded. Re-run that test file once, alone; if it fails again, treat it as real. Re-run any other failed job once only when it failed before any test ran; otherwise find the cause. Record each new flaky job here with its cause.
- Three pushes for the same failure without it passing: stop and bring it to the owner.
