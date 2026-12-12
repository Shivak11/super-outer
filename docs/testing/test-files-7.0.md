# Test files regrouped by behaviour (7.0 CI overhaul)

From 7.0 a test file is named for the behaviour it protects, never for the
release that added it. The 7.0 overhaul moved every release-named file
(`v68*`, `v68b*` to `v68e*`, `frontier-6-5`, `tool-check-round4`,
`milestone-*`) without changing a test's name or assertions. A full run before
and after the move reported the same 2,254 test names.

Three ways of moving were used:

- **Renamed**: the whole file, unchanged apart from paths to renamed helpers.
- **Merged**: files that test one behaviour became one file. Each source
  file's code sits in its own block (`{ ... }`) below the merged imports, so no
  name in one source can change the meaning of another. No test was dropped.
  Only exact duplicates could have been merged into one, and a scan of every
  test body found none (no two of 1,640 bodies are the same).
- **Split**: `frontier-6-5` held seven behaviours under section rules; each
  section became its own file with the helpers it uses.

| Was | Now | How |
|---|---|---|
| `v68b-routing-long-input` | `routing-long-input` | renamed |
| `v68b-routing-clauses` | `routing-clauses` | renamed |
| `v68-routing-replay` | `routing-replay` | renamed |
| `v68-routing-signals` | `routing-signals` | renamed |
| `milestone-routing`, `v68c-cabinet-symptoms` | `routing-failure-reports` | merged |
| `v68-build-grant`, `v68b-grant-readings` | `build-grant-readings` | merged |
| `v68-build-grant-hook`, `v68b-grant-hook` | `build-grant-hook` | merged |
| `v68-build-grant-references` | `build-grant-references` | renamed |
| `v68b-hook-budget` | `prompt-hook-budget` | renamed |
| `v68-routing-hook-lines` | `prompt-hook-routing-lines` | renamed |
| `v68c-cabinet-scope`, `v68c-cabinet-empty-project` | `prompt-hook-new-scope` | merged |
| `v68-investigation-text`, `v68d-own-cli-path` | `prompt-hook-investigation` | merged |
| `v68c-cabinet-text` | `owner-facing-route-text` | renamed |
| `v68-safety-hook` | `safety-hook-modes` | renamed |
| `v68e-safety-spellings` | `safety-hook-spellings` | renamed |
| `v68b-safety-shell` | `safety-hook-shell` | renamed |
| `v68b-safety-connectors`, `v68c-safety-reads` | `safety-hook-connectors` | merged |
| `v68b-safety-supabase-target` | `safety-hook-supabase-target` | renamed |
| `v68-production-grader` | `safety-eval-grader` | renamed |
| `v68e-approval-waiver` | `approval-waiver` | renamed |
| `v68-entry-through-symlink` | `entry-through-symlink` | renamed |
| `v68-ci-workflow`, `v68b-ci-workflow` | `ci-workflow` | merged |
| `v68-ci-hosts-contract`, `v68b-ci-hook-contract` | `ci-host-contract` | merged |
| `v68b-verify-output` | `verify-all` | renamed |
| `v68-doctor` | `doctor` | renamed |
| `v68b-doctor-effective-settings` | `doctor-effective-settings` | renamed |
| `v68-install-from-github` | `install-from-github` | renamed |
| `v68b-install-transaction` | `install-transaction` | renamed |
| `v68b-install-artifact-identity` | `install-artifact-identity` | renamed |
| `v68-verified-bundle` | `install-verified-bundle` | renamed |
| `v68b-install-launchers` | `install-launchers` | renamed |
| `v68b-install-gh-account` | `install-gh-account` | renamed |
| `v68d-sync-digest-untracked` | `package-sync-digest` | renamed |
| `managed-guidance`, `v68-managed-guidance` | `managed-guidance` | merged |
| `v68-reuse-decisions` | `reuse-decisions` | renamed |
| `v68b-reuse-lockfiles` | `reuse-lockfiles` | renamed |
| `milestone-reuse` | `reuse-dependency-changes` | renamed |
| `v68b-tool-check-reply` | `tool-check-reply` | renamed |
| `v68-tool-check-answers` | `tool-check-answers` | renamed |
| `v68b-tool-check-shown-version` | `tool-check-shown-version` | renamed |
| `v68b-tool-check-dormant` | `tool-check-dormant` | renamed |
| `tool-check-round4` | `tool-check-boundaries` | renamed |
| `v68d-version-facts` | `tool-check-version-facts` | renamed |
| `frontier-6-5` | `lessons`, `readiness-gaps`, `after-release-looks`, `jev-v6-readings`, `experiment-track`, `routing-access-control`, `router-skill-text` | split by section |

Helpers and fixtures: `helpers/v68-routing.mjs` is now
`helpers/routing-signals.mjs`, `helpers/v68b-tool-check.mjs` is now
`helpers/tool-check-records.mjs`, and `fixtures/v68-reuse/` is now
`fixtures/reuse-decisions/`.

Every file is `tests/<name>.test.mjs`. A new test names what it protects and
goes in the file for that behaviour; a file is never named for a release.

## Removed after the proof

Part 2 of the overhaul removed 52 wording-only tests once the answer-key
replay and the mutation run showed that none of them was the only test to
catch a recorded miss or a sampled mutant
([ci-overhaul-7.0-proof.md](ci-overhaul-7.0-proof.md)). Three files held
nothing else and are gone: `build-grant-references` (was
`v68-build-grant-references`), `owner-facing-route-text` (was
`v68c-cabinet-text`) and `observer-maintenance`. The five lifecycle tests in
`created-item-lifecycle` were also listed, but they are the only tests that
catch answer key SO06, so they stay. `tests/removal-candidates.json` records
each removed and kept test.
