# Super-outer repository contract

Read `docs/plans/super-outer-v4.0.0.md` and the latest applicable amendment in
`docs/plans/` before material work.

## Product boundary

From 5.7.0, Super-outer is an end-to-end plain-language coding kit for people
who do not write code, covering a product's surfaces from setup to retirement.
Product intent sits at the router above the twelve specialists, beside the
completion contract. Its core path ships every method it needs and depends on no
separately installed skill. See
`docs/plans/super-outer-v5.7-intent-design-lifecycle.md`, approved by Shiva on
7 October 2026.

Super-outer is balanced across twelve peer engineering dimensions. UI/UX is
first-class but not dominant. Frontend engineering is distinct from product
UI/UX. Repository-native rules strengthen the general plugin; no company's
taste becomes universal policy.

Layout: `hooks/super-outer-hook.mjs` is the one hook every host runs; `src/`
holds routing, the work record, Jev and the table of commands the hook stops
(`critical-commands.mjs`); `skills/super-outer/` is the skill with
its references, modules and failure-mode libraries; `skills/draw-system-diagram/`
is the diagram skill that ships beside it; `skills/jev-opportunities/` and
`skills/caveman-opportunities/` are the read-only finders for closed-decision
LLM calls, decisions an agent loop lacks, and machine-only text; `skills/agent-tool-review/` reviews the design
of MCP servers and agent tools as the agent meets them; `skills/edge-cases/`
ranks the common ways a change can break; `skills/eval-design/` plans, sets up
and calibrates evals for an AI product when the owner asks;
`skills/break-the-service/` and `skills/test-with-a-user-cabinet/` are the
software breaker and user cabinet, planned and recorded by
`src/review-runs.mjs` (`super-outer review`) on the harness kit's ledger and
delta formats; `skills/build-even-glasses-app/`,
`skills/clean-up-mac/` and `skills/manage-jira-work/` build Even glasses apps,
clean up the dev Mac and shape Jira work, with workspace values kept in the
owner's private notes under `~/.local/share/super-outer/private/`;
`developer-update/` is the installer package; `optional/` holds the
shva-status mod.

From 7.0, `src/review-grade.mjs` grades the checks on the owner's private
answer keys (`super-outer review grade`); `src/repo-files.mjs` drafts a
project's verify skill, `REVIEW.md`, steward rules and `CLAUDE.md` where
missing and matches `REVIEW.md` triggers read from main;
`src/test-obligations.mjs` and `src/major-version.mjs` (with
`src/version-sources.mjs`, the readers for each lockfile, manifest and runtime
pin) give the approach stage's differential, property and boundary test
obligations and the release check; `src/verification-stamp.mjs` stamps how work was verified from runs
recorded with their content id (`src/content-id.mjs`); `src/gates.mjs` holds
gates that read their rules from main and start in observe mode; and
`src/practice-commands.mjs` is their command line. This repository's own
`.claude/skills/verify/SKILL.md`, `.claude/skills/steward/SKILL.md` and
`REVIEW.md` are repository-only and never ship.

Super-outer is primarily Shiva's English-to-senior-developer translation layer.
Keep deep engineering analysis in the evidence layer. In conversation, explain
the intended product outcome, ordinary-language consequence, genuine decision,
recommendation, proof, and remaining gap. Do not surface specialist names,
scores, schemas, hashes, Git mechanics, or implementation vocabulary unless
Shiva asks for the technical detail.

## Implementation rules

- Keep the router skill concise and progressively load specialist modules.
- The router is the only user interviewer.
- Translate every internal finding before showing it to Shiva; simple language
  must never mean shallow engineering.
- Apply invariants without asking ceremonial questions.
- Research technical trade-offs and ask only for product thresholds.
- Interpretive decisions must begin with company and repository evidence.
- Keep runtime code dependency-free and compatible with Node ESM.
- Store approval state as hashes and allowlisted metadata only.
- Treat profile classifications as indivisible provenance: an observation's
  text and sources cannot inherit a policy label.
- Keep native Codex roles under `.codex/agents/`; installation must preserve
  unrelated roles and refuse unmanaged same-name overwrites.
- Never add outbound telemetry. The routing call to Jev, added in 5.8.0, is not
  telemetry: it sends only the typed request, to the routing model a person
  switched on with a key placed for Super-outer, and nothing about the
  repository, the person or the session. See
  `docs/plans/super-outer-v5.8-jev-routing.md`. From 6.0, decided by Shiva on
  22 October 2026, it may also send one-line summaries of agent activity, such
  as "five timing queries in a row against the live service". A summary never
  contains code, file contents, keys, tokens or customer data, and it passes
  the secret scan and length limit before it is sent. See
  `docs/plans/super-outer-v6.0-jev-activity-summaries.md`. From 7.1, approved
  by Shiva on 15 December 2026, the call that chooses the plugins also sends up
  to four earlier typed requests from the same session, each past the same
  refusals. See `docs/plans/super-outer-v7.1-open-the-right-plugin.md`.
- Tests and scripts that start the hook use `tests/helpers/isolated-env.mjs`
  or set `SUPER_OUTER_JEV=off`, so no check sends a prompt to OpenRouter.

## Multi-agent safety

- Work from a committed plan in a dedicated worktree.
- Before writing, run `git worktree list --porcelain` and `git status --short`
  in each sibling worktree. Compare changed paths with the intended files.
  For an unexpected overlap, snapshot the foreign files and diff at detection,
  read the changes, and establish with the owner which session continues before
  editing those files. Continue disjoint work; a known orchestrator's explicit
  ownership assignment already settles this choice.
- Give parallel agents exhaustive, disjoint ownership.
- Reserve schemas, manifests, shared contracts, integration tests, staging,
  commits, and reconciliation for one orchestrator.
- On unexpected modification, snapshot the foreign version and diff at
  detection, then stop.
- Verify from disk; agent reports are not proof.
- Audit the complete status before and after staging.

## Delivery gates

- A fix needs a check that fails on the old behavior when feasible.
- Run final checks after the last edit.
- Keep source, CI, package, installation, host discovery, hook execution,
  runtime journey, migration, and release evidence separate.
- Treat CI as proved only after rereading a completed successful remote run for
  the exact repository version; a caller-supplied matching version is not proof.
- Preserve the local source-evidence limitation in the durable task record: a
  byte hash binds the artifact, but does not authenticate its producer.
- Before push or PR, finish the exact clean-head source checks and record the
  independent review result. Review concerns are advisory for QUICK, FOCUSED,
  and FULL; they must remain visible rather than silently stopping ordinary
  work.
- A CRITICAL or explicit production-delivery claim requires exact-head
  independent PASS and live terminal CI. Do not tag, release, or promote v3
  ownership without the proof required by that claim.
- Do not modify or remove OUTER v3 during isolated development and testing.

Use one-line Conventional Commit subjects.

## Commands and release

- `npm test` runs `tests/` only. `npm run verify` is the full run CI's release
  lane makes, in shards (`--shard 2/3`): it adds the installer tests in
  `developer-update/tests`, the harness kit's tests, packaging and isolated
  staging. Run it before every push.
- The package is built from committed files. After a change to shipped files,
  commit, run `npm run -s sync:digest`, and commit the digest file it updates.
  The command refuses while a new file is untracked: `git add` it first.
- Speed guards measure this process's computing time, not the wall clock
  (`tests/helpers/cpu-time.mjs`), and tests about one step of the prompt hook
  set `SUPER_OUTER_HOOK_DEADLINE_MS` so a slow start cannot skip that step. A
  failure on a loaded machine is a real failure; do not retry or add sleeps.
- Release: bump the version everywhere except history (`CHANGELOG.md`,
  `docs/architecture/raw/`, `docs/plans/`), add a CHANGELOG entry and a new raw
  record (committed raw records are never edited; `check_docs.py` refuses), sync
  the digest, then run `check_docs.py` and `npm run verify`.
- CI also proves the hosts: it builds the bundle once, and the "Hosts" jobs
  install that bundle into pinned Claude Code and Codex (`ci/host-versions.json`)
  in throwaway homes and run `scripts/ci-hosts.mjs`. Run the same proof locally
  with `npm run -s ci:hosts -- --scratch` before pushing a change to hooks, the
  installer or doctor. It needs no key and makes no paid call.
- CI has three lanes (the harness kit's lean CI, set up in 7.0): Required on
  every push (the tests for the changed area chosen from the diff, boundary
  tests and source checks, in three shards), Release on the default branch,
  tags or a manual run with lane `release` (the full suite on macOS and Ubuntu
  and the hosts proof), and Nightly (newest hosts and Node, keyed tests). A new
  test names what it protects and goes in the behaviour file for it
  (`docs/testing/test-files-7.0.md`); `tests/helpers/temp-dir.mjs` makes every
  temp folder. After adding or renaming test files, run
  `node scripts/test-shards.mjs --weigh` and commit `ci/test-weights.json`.
- A change reaches people only when installed, and every install comes from a
  GitHub branch whose checks passed: push the branch, start its release lane
  (`gh workflow run CI --ref <branch> -f lane=release`), wait for CI, then
  `~/.super-outer/bin/super-outer install --ref <branch>` (from a clone,
  `node bin/super-outer.mjs install --ref <branch>`). This is the install
  route: it runs through the harness kit, installs into Claude Code and Codex
  where present, and adds Super-outer to the daily self-update.
  `npm run -s install:github` installs the same bundle without the
  self-update; keep it for what the kit command does not cover, choosing the
  optional status mod (`--components mod` or `none`) and installing from a
  downloaded bundle (`--from-bundle`). `npm run setup` refuses when
  run by hand; `--from-local-dev` and a throwaway `--home` are for development
  and tests only. The Hermes skill copy is still made by hand.
- After an update that changes hook scripts, the owner reviews them once in
  Codex: open Codex, type `/hooks`, review and trust the Super-outer entries,
  start a new session. Until then the installer and `super-outer doctor`
  report "installed, waiting for your review" (exit code 3), which is not a failed
  install. Run `super-outer doctor` after every install; `--live` proves the
  hooks run with one small prompt per host.

## Diagrams

Keep `docs/diagrams/super-outer-architecture.svg`, `docs/diagrams/request-pipeline.svg`
and `docs/diagrams/tool-check-pipeline.svg` current in the same commit as any
change that makes them untrue, and update the architecture subtitle and its
`version` fact at every release. `tests/super-outer-diagrams.test.mjs` checks
them against the code; see `docs/diagrams/README.md`.

## C4/C5 documentation updates

Read `docs/architecture/CONVENTION.md` and `docs/architecture/index.md` before material changes. Keep README's Mermaid map aligned with service boundaries. Capture non-obvious intent, constraints, rejected alternatives, accepted limits, actual agent/human contributions and validation in a sanitized new raw handoff. Unknown historical attribution stays unknown; planned reviews are not executed reviews. Preserve immutable raw inputs and supersede accepted decisions with new linked records.

Run `python docs/architecture/check_docs.py` and the documentation automation tests before publishing documentation. The main-push workflow runs a Codex documentation agent to reconcile C4 diagrams and C5, then independently validates and opens draft PRs. It requires the GitHub Actions secret CODEX_DOCS_API_KEY; no application secrets or live-service startup are needed. Install the isolated parser dependencies and run checks as documented in docs/architecture/automation.md.

Generated documentation must use LF and exactly one final newline. The automatic
publisher runs this repository's full source, schema, test, package and isolated
staging verification on the committed candidate before pushing it.
