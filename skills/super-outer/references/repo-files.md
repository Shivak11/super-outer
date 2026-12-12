# Repository files and the checks that read them

Four files in a project let an agent check its own work. Super-outer offers
to draft the missing ones; the project keeps and owns them.

| File | Holds | Read by |
|---|---|---|
| `.claude/skills/verify/SKILL.md` | How to start and drive the project for real, the evidence to report, and the rule of five clean runs in a row | Claude Code's `/verify` (at the repository root it replaces the bundled one), and any agent before it calls work done |
| `REVIEW.md` | What Important means here, at most five Nits, and triggered checks written as trigger → check → incident | `/code-review` and Code Review, from the default branch; `super-outer repo-files triggers` |
| `.claude/skills/steward/SKILL.md` | House rules for a pull request: target branch, commit style, account, lockfile, flaky checks | `/ship` and `/steward` watches, and PR Steward |
| `CLAUDE.md` | Code conventions only | Every session |

The steward file's name is the one Claude Code's documentation gives for a
repository's watch instructions. Claude Code reserves `steward` for its
built-in command, and this one file is the documented exception: it is read as
instructions, never loaded as a custom `/steward`, so the two do not collide.

## Offer to draft them

When `super-outer inventory` lists "Repo files missing" for the project you
are working in, offer once, in one line, to draft them. On the owner's yes:

```text
super-outer repo-files draft <directory>
```

It writes only the files that are missing and never changes one that exists.
It refuses a folder outside a git repository and the home folder, where a
verify skill would apply to every project. Fill the parts in angle brackets
from the repository, show the owner the drafts, and commit them with the work.
`super-outer repo-files status` lists what is missing without writing.

## Before calling work done

1. When the project has a verify skill, follow it: start and drive the project
   as it says, and run its checks as `super-outer test -- <command>` so each
   run is recorded against the exact content it ran on.
2. Run `super-outer stamp <directory>`. End the report with its line, for
   example "Verified: `npm test` passed (1 run)", or "Verified: none" with the
   reason. Put the same line in the commit message as a trailer
   (`super-outer stamp --trailer`).
3. A stamp of "none" is reported as unverified work, never as done.
4. The stamp checks the boundary tests again, because a builder's edit comes
   after the approach check. When its line names a boundary test that
   changed, restore it from main, or tell the owner it changed and why. Never
   call work done on an edited boundary test.

A run counts only for the content it ran on: an edit after it makes the stamp
"none" again, and committing the same content does not.

## Match the REVIEW.md triggers

Before a review or a push, run:

```text
super-outer repo-files triggers <directory>
```

It reads `REVIEW.md` from the main branch, never from the change, and lists
the triggers whose paths the change touches, plus the triggers that name no
paths. Judge those against the change yourself. Run each matched check and say
which ran. It also reports any boundary test the change edited. An edit to `REVIEW.md` on the branch counts only after it is merged.
When the same kind of miss happens twice, propose a new trigger line to the
owner.

## Gates start in observe mode

Two gates read their mode from the main branch's
`.engineering/super-outer/gates.json`:

- `boundary-tests`: the branch edited or removed a boundary test listed on main.
- `verify-before-done`: the stamp is "none".

The approach check, the stamp and `repo-files triggers` all apply the
boundary gate; the stamp applies both. In observe mode a gate says what it
would have stopped and keeps a private note (ids and counts only, with one
event id however many commands saw it) under Super-outer's data folder, and
the work goes on. It stops work only when main sets it to `enforce`. Suggest enforcing a
gate once its notes show it catches real problems, and never set a gate on a
branch: the branch's copy is not read.

## Releases: a major version is a CI overhaul

At a release, run `super-outer release check <directory>`. When the project's
own version, a direct dependency or a runtime crosses a major version against
main (under 1.0, the minor number; for Python and Ruby themselves, the minor
number), it adds the CI overhaul to the release record as a required step. It
reads the lockfiles, manifests and runtime pins of npm, pnpm, yarn, Python,
Rust, Go, Ruby, PHP, Swift, CocoaPods, Dart, Gradle and Android. A version
file that changed but could not be read is named: check it by hand before
calling the release free of an overhaul. The required step is an open proof
obligation in `.engineering/super-outer/proof-obligations.json` that keeps the
release from closing as proved until the overhaul is evidenced. The steps are listed in the
obligation: inventory the tests, regroup them by behaviour, remove a test only
with answer-key and mutation proof, set the lanes, and fix flaky tests at the
root.
