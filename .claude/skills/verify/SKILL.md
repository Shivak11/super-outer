---
name: verify
description: Start and drive Super-outer for real (its hook, its command line and its install into both hosts) to confirm a change works, then report the evidence. Use before calling any change to this repository done. Tests alone are not this.
---

# Verify Super-outer

Super-outer is a hook every host runs, a command line, and an installer. Run
the part the change touches the way a host or the owner meets it, then report
what you saw. The test suite is the floor, not the proof.

Work from a checkout whose path has no spaces: three or four tests fail in a
path with a space. Never install into the real home, and never run
`npm run setup` by hand.

## Checks the machine runs

- full gate (source, tests, package, isolated staging), about 3 minutes:
  `super-outer test -- npm run verify`
- the harness kit's own tests and copy check, which CI runs beside it:
  `super-outer test -- node --test harness-kit/tests/*.test.mjs` and
  `super-outer test -- node harness-kit/bin/kit.mjs check-copy`

While working, run one file with `node --test tests/<file>.test.mjs`. The speed
tests (credential words, hook wait) can fail when the machine is heavily
loaded: run that file alone before treating a failure as a regression, and
say so in the report.

## Drive it for real

Give every run a throwaway world: `SUPER_OUTER_JEV=off`, and
`SUPER_OUTER_DATA_DIR`, `SUPER_OUTER_CONFIG_DIR`, `HARNESS_KIT_DATA_HOME` and
`HARNESS_KIT_CONFIG_HOME` pointed at temporary folders (tests use
`tests/helpers/isolated-env.mjs`), so nothing reaches OpenRouter or the real
home.

1. The hook, as a host calls it: pipe the event a host would send into
   `node hooks/super-outer-hook.mjs <Event>` (`UserPromptSubmit` with a real
   prompt, `PreToolUse` with the command the change is about) and read the
   route line or the decision it prints.
2. The command line: `node bin/super-outer.mjs <command>` with a real input
   and one wrong input; keep each output and exit code.
3. Hooks, the installer or the doctor: `npm run -s ci:hosts -- --scratch`
   builds the bundle and installs it into the pinned Claude Code and Codex in
   throwaway homes, and proves the hooks run there. It needs no key and makes
   no paid call. A test of the hook script alone does not prove a host runs it.
4. A change that installs: the install itself comes only from a GitHub
   branch whose CI passed, on the owner's word; report it as not run.

## Evidence to report

- Each command, its exit code and the last lines of its output.
- For the hook: the event sent and the line or decision printed.
- For the hosts: the ci:hosts result per host.
- What could not be run, and why. Say "not verified" for it; never guess.
- The stamp line from `super-outer stamp`, or "Verified: none" with the reason.

## Flake-proofing

Trust this recipe once it has run 5 times in a row, clean, on the same code;
`super-outer stamp` shows that as flake-proofed. Do that when this file is
written and whenever its steps change. After that, one clean run per change is
enough. A failure is either the change or a flaky step: find which before
calling the work done. No retries or sleeps to hide it; the speed tests above
are the one known load-sensitive step.

## Keep this file true

When the way to start or drive Super-outer changes, update this file in the
same change.
