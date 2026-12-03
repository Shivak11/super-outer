# Super-outer v__SUPER_OUTER_VERSION__ developer update

This package switches Super-outer on for Claude Code, Codex and Cursor on this
computer. If you have the repository cloned instead, you do not need this
package at all: run `npm run install:github -- --ref <branch-or-tag>` in the
clone and stop reading here.

Super-outer installs only a version whose checks passed on GitHub. The
installer in this package looks up the exact commit this package was built
from, refuses unless its checks passed, and installs the copy GitHub built.
It needs the `gh` command, signed in to an account that can see
`Shivak11/super-outer`.

## Install

1. Quit Claude Code and Codex.
2. Double-click `Install Super-outer.command`.
3. Choose 1 for the optional learning skills, or 2 for no optional part.
4. Type `YES` once.
5. Restart Claude Code and Codex when the installer finishes.
6. Open Codex and type `/hooks`. After an update that changes hook scripts,
   Codex skips them until you review them once: review and trust the
   Super-outer entries, then start a new session. The installer says
   "installed, pending your review" until you have.

`super-outer doctor` tells you at any time, in one line, whether the hooks
would run.

If macOS blocks the first launch, Control-click the file, choose **Open**, and
confirm once.

## What changes

- Super-outer v__SUPER_OUTER_VERSION__ becomes the only active OUTER version.
- Any earlier OUTER 2.1 and v3 installation is deactivated and moved into a
  separate recovery archive. The old versions are not deleted.
- A Super-outer section is added to `~/.claude/CLAUDE.md` and
  `~/.codex/AGENTS.md`. The section states the version that is actually
  installed, and it is rewritten on every install.
- Everything outside that section is yours and is kept byte for byte. A section
  a previous installer wrote is removed only when it still matches that
  installer's exact text. If you edited it, or wrote your own section headed
  `## Super-outer`, it is left alone and named in the receipt so you can remove
  it yourself. Everything else still installs.
- Ordinary engineering work receives visible notices without repeated approval
  phrases. Approval is reserved for a concrete extreme consequence.
- Missing, stale, branch-mismatched, or multiple OUTER task records may produce
  a warning, but do not block ordinary tools, commits, integration merges, or CI.
- Cursor, where present, gets the Super-outer bridge and skills, and rollback
  puts its files back.

## Optional parts

- The learning skills are Brief me and Meditate, for Claude Code and Codex.
  Brief me gives you the vocabulary of a field before you build in it, with
  each term's source page and an example request. Meditate turns a finished
  stretch of work into a short visual study that starts with a map of how the
  thing you built works.
- Your choice is saved. A later update keeps it unless you choose again.

Repositories that still contain the old v3 `outer-delivery-gate` have a
separate, repository-local legacy rule. This global update does not silently
rewrite project files. That old rule should be amended in the repository so
record-count findings warn instead of block.

## Your repository's design system still wins

Super-outer does not replace a repository's design system with generic taste.
For user-facing work it follows that repository's own instructions, components,
tokens, typography, spacing, accessibility rules, motion language, content
style, and journey contracts. It first reuses established local patterns and
uses external examples only when the repository genuinely has no direction.

UI/UX and motion remain first-class, but they do not dominate backend, data,
security, scale, reliability, architecture, integrations, operations, AI, or
delivery. The task decides the emphasis.

## Check or undo

- Double-click `Verify Super-outer.command` to confirm the installed state.
- Double-click `Roll Back Super-outer.command` to restore the managed files from
  before the latest update.
- If the installer is closed or stops part-way, it has already written down
  what it changed. Roll Back undoes exactly that, and running Install again
  puts those files back first and then installs afresh.

The installer saves its receipt, with the branch, commit, GitHub run and what
each host still needs, to:

`~/.super-outer/install-receipt.json`

Recovery archives live under:

`~/.super-outer/legacy-archives/`
