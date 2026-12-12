# Review instructions

Reviews read this file from `main`, never from the change under review,
so a change cannot edit its own checks. An edit here counts once it is merged.

## What Important means here

Important means a problem the owner would meet in about one session in a
hundred or more often, or any of these at any frequency:

- work or data lost, or something saved that cannot be found again
- private data shown to the wrong person, or logged or sent where it should
  not go, including anything sent to an outside model
- a safety check, hook or permission step skipped without saying so,
  including a hook installed but never run by a host
- a protected action allowed without the approval phrase, or an approved one
  that can never run
- an item stuck so that it blocks others, or that cannot be retried or deleted
- a test or script that writes into the real home

Everything else is a Nit at most. A problem that was there before this change
is Pre-existing, never Important.

## Cap the nits

Report at most five Nits per review.

## Do not report

- Anything CI already enforces (see `.github/workflows/`): final newlines,
  JSON and syntax checks, version consistency
- The pinned payload digest in `developer-update/runtime/developer-upgrade.mjs`
  and `harness-kit/manifest.json`, which commands regenerate
- Committed raw records in `docs/architecture/raw/` and past `CHANGELOG.md`
  entries, which are history and never edited

## Triggered checks

Each line reads: trigger → check → the incident it comes from. Match the change
against every trigger; a trigger may name paths in backticks, which
`super-outer repo-files triggers` matches against the changed files. Run each
matched check and say which ran. Add a line after the same kind of miss
happens twice; remove a line that has caught nothing for a long time.

- Safety or permission hook `hooks/**`, `src/critical-commands.mjs`, `src/tool-check*.mjs`, `src/build-grant.mjs` → the old readings run first unchanged, then old against new on the recorded command set, and every spelling, launcher and variable form of a stopped command → a rewrite dropped a rule nobody had written a test for, and the safety stop was bypassed by other spellings
- Approval or deploy rules `src/approval*.mjs`, `src/critical-commands.mjs` → tests send only the fields a real host sends, never a field added by hand → approved deploys were always blocked because tests added a field no host sends
- Install, package or host discovery `scripts/install*.mjs`, `scripts/build-package.mjs`, `developer-update/**`, `.codex-plugin/**`, `.claude-plugin/**`, `hooks/hooks.json` → `npm run -s ci:hosts -- --scratch` proves the hooks run in every host before any install → the package sent Codex to a loader without hooks for several releases
- Router or prompt hook `src/router.mjs`, `src/change-shape.mjs`, `src/constants.mjs`, `src/archetypes.mjs` → the router probes and a replay of recorded prompts; text the host adds and `!` shell commands are never routed as the owner's words → host text and a shell command were routed as requests
- Prompt hook timing `hooks/super-outer-hook.mjs`, `src/hook-deadline.mjs` → time the whole path on a realistic input under load, inside one shared deadline → the route was lost under load
- Anything sent to an outside model `src/jev/**` → the credential filter is tested on variant spellings, and nothing about the repository or the session leaves the machine → a filter missed variant spellings of a key
- Launchers and scripts `bin/**`, `scripts/**` → run through a symlinked path as an installed copy does → scripts exited silently when started through a symlink
- Harness kit `harness-kit/**` → the kit's tests, `kit check-copy` and a regenerated manifest; the copy stays byte-identical in every repository → a rewrite dropped the rule that a delete reaches every copy
- Stored record or ledger shape `schemas/**`, `harness-kit/schemas/**`, `src/completion*.mjs`, `src/sequencing.mjs` → records written by the previous release still load → <none yet>
- Shipped text `skills/**`, `commands/**`, `agents/**` → no personal names or private values (the public copy is synced from here), and word caps hold → a personal name reached shared text
- Release `package.json`, `.claude-plugin/plugin.json`, `CHANGELOG.md` → versions consistent, a new raw record, the digest synced after the last change, and `super-outer release check` for a major version → a commit that added a file no longer matched its own pinned digest

## Always check

- Tests and scripts that start the hook use `tests/helpers/isolated-env.mjs` or
  set `SUPER_OUTER_JEV=off`, and write only into temporary folders.
- A new test names the behaviour it protects; no test file is named after a
  release.
- Runtime code stays dependency-free Node ESM.
- A fix comes with a check that fails on the old behaviour, where feasible.
