# The 7.0 test suite still catches what the 6.11.3 suite caught

The plan for every major version says: replay the answer keys and run mutation
testing on the old and the slimmed suite, and remove a test only when the
slimmed suite still catches every answer key and kills at least as many
mutants. This is that proof for Super-outer 7.0, run on 11 December 2026.

| Proof | Old suite (6.11.3, `5bc1e13`) | New suite (`3f9807d`) | Final suite (new, minus 52 removed tests) |
|---|---|---|---|
| Super-outer's own recorded misses put back in the code | 11 of 11 caught | 11 of 11 caught (one, SO06, only by tests that were listed for removal) | 11 of 11 caught |
| Sampled mutants of the modules both suites test, killed | 84 of 119 | 84 of 119 | 84 of 119 |
| Every answer key's router replay | reaches its tier for 5 of 25 | 21 of 25 from the words, 23 of 25 with the files | as new: no router test was removed |

No mutant was killed only by a removed test, and no recorded miss was caught
only by one. So 52 of the 57 listed tests were removed, and the 5 that are the
only catchers of SO06 stay.

## How it was measured

`scripts/mutation.mjs` does both checks with no dependencies. It copies the
commit into clones of its own, so the working copy is never touched, and runs
every test with a throwaway home, Jev off, no keys and its temp folders outside
the signed-in home.

**Mutants.** Five operators: negate a condition, swap a comparison, drop a
return value, replace a constant (a boolean, number, string or regular
expression) and remove a call statement. The modules are the router, the
safety stop (`src/critical-commands.mjs`), the approval, the hook's decision
paths (the safety decision for a tool call and the routing decision for a
prompt), review runs and the kit's doctor and self-update (`ci/mutation.json`).
A site is sampled when a hash of its module, operator and line text falls under
that operator's rate, so the same line is sampled in both commits and the two
runs are compared mutant by mutant.

**Which tests run.** Every suite file runs once on the unchanged code with V8
coverage, which records which mutation sites each file executes, including in
the hook processes the tests start. A mutant runs only the files that execute
its site, fastest first, until a test that passed on the unchanged code fails.
A sentinel (a comment added to the module) finds tests that fail on any change
of bytes, such as the pinned payload digest; they never count as kills. A file
that runs past its time limit counts as a kill only if it does so again with
three times as long: the first runs counted every timeout, and on a computer
with a load average between 30 and 70 that let three timeouts in the old run
look like kills (below).

**Answer keys.** `ci/answer-key-mutants.json` puts each of Super-outer's own
eleven recorded misses back as a small edit (SO01 to SO11, one per fix in the
changelog). Each replay runs every suite file that imports, starts or names a
changed file, the file that held the fix's own regression test first, and
stops at the first catch by a test outside the removal list. A second clone
carries only a comment in the same files, so a test that fails on any change
of bytes is told apart. The runner's own tests (`tests/mutation.test.mjs`,
which checks that every key still fits the code) never count: that check
fails whenever a key is put back, so it would look like a catch of every key.
The replays above ran at `5bc1e13` and `3f9807d`, before that test existed;
the final review found the gap on 11 December and the runner now leaves such
files out. The fourteen keys from the owner's other projects are
private and cannot be put back into Super-outer's code; they are replayed
through the router by `tests/answer-key-replay.test.mjs`, which is never
removed.

## Mutants

The modules both commits have, compared on the 119 mutants both runs
sampled (the same lines in both):

| Module | Sites (old, new) | Shared mutants | Old suite killed | New suite killed | Final suite killed |
|---|---|---|---|---|---|
| `src/router.mjs` | 964, 993 | 29 | 25 | 25 | 25 |
| `src/critical-commands.mjs` | 2,565, 2,565 | 30 | 18 | 18 | 18 |
| `src/approval.mjs` | 381, 381 | 25 | 15 | 15 | 15 |
| `hooks/super-outer-hook.mjs` (decision paths) | 1,497, 1,511 | 35 | 26 | 26 | 26 |
| Total | | 119 | 84 | 84 | 84 |

No mutant was killed by one suite and not the other. The new suite kills
the same 84, with the release-named files renamed or merged and the
wall-clock speed checks replaced by CPU-time ones. Each commit also has two
router lines the other lacks (lines the 7.0 router changed), and each suite
kills its own two. Of the 35 shared mutants neither suite kills, 12 run in no
test at all (error branches and fallbacks). Most of the other 23 drop one word
from a list of command options or tool names, or remove one of two calls that
do the same thing (the approval record's folder and file permissions are each
set twice, so removing one changes nothing). A few change an answer no test
asks for, such as the hook's reading of a Supabase command on a local
database (hook line 1041). These are gaps both suites share; none is new.

The modules that are new in 7.0 have no old suite to compare with; their
counts are the floor from now on:

| Module | Sites | Sampled | Killed | Survived | Run by no test |
|---|---|---|---|---|---|
| `src/review-runs.mjs` | 885 | 20 | 9 | 6 | 5 |
| `harness-kit/lib/doctor.mjs` | 1,159 | 33 | 19 | 8 | 6 |
| `harness-kit/lib/self-update.mjs` | 456 | 31 | 25 | 2 | 4 |

Timeouts. The first runs counted every file that passed its time limit as a
kill. The old run had 12 such kills and the new run 9; each was run again
with three times as long. All 9 in the new run held (8 were failing tests that
the busy computer had slowed, 1 an endless loop at router line 192 that both
suites catch). In the old run 9 held, and 3 passed when run again: router line
484 and hook lines 222 and 2020, which no other old test kills. Counted as
first recorded, the old suite would have shown 87 against the new suite's 84,
and all of the difference was the computer's load. The runner now confirms
every timeout this way.

## Answer keys put back

| Key | Fixed in | What it was | Old suite | New suite | Final suite |
|---|---|---|---|---|---|
| SO01 | 6.3.1 | The installed package carried the Agent Plugins root manifest, so Codex loaded the plugin without its hooks | caught: `codex-hook-discovery` | caught: `codex-hook-discovery` | caught: `codex-hook-discovery` |
| SO02 | 6.11.1 | A critical shell command's scope was read only from a field the hosts never send, so every approved deploy was stopped | caught: `hooks` | caught: `hooks` | caught: `hooks` |
| SO03 | 6.8.0 | `super-outer route` read only the description field and routed other input QUICK | caught: `cli` | caught: `cli` | caught: `cli` |
| SO04 | 6.8.0 | Scripts started through a linked folder exited 0 having done nothing | caught: `v68-entry-through-symlink` | caught: `entry-through-symlink` | caught: `entry-through-symlink` |
| SO05 | 6.8.0 | The critical-action stop knew only the spellings it was tested with | caught: `v68e-safety-spellings` | caught: `safety-hook-spellings` | caught: `safety-hook-spellings` |
| SO06 | 6.7.1 | A rewrite of the skill kit dropped the rule that a delete reaches every copy the app keeps | caught: `created-item-lifecycle` | caught only by listed tests: `created-item-lifecycle` | caught: `created-item-lifecycle` |
| SO07 | 5.6.3 | The prompt hook routed text the host adds as the owner's words | caught: `hooks` | caught: `hooks` | caught: `hooks` |
| SO08 | 5.19.1 | A shell command run from the prompt with `!`, and its output, were routed as a request | caught: `hooks`, `host-blocks` | caught: `hooks`, `host-blocks` | caught: `hooks`, `host-blocks` |
| SO09 | 5.20.1 | The prompt hook's optional steps had no shared deadline, so a busy computer lost the route | caught: `prompt-hook-deadline` | caught: `jev-hook`, `prompt-hook-deadline` | caught: `jev-hook`, `prompt-hook-deadline` |
| SO10 | 5.8.1 | The filter in front of the outside model matched credential words only in plain spellings | caught: `jev-filter-sets`, `jev-judge` | caught: `jev-filter-sets`, `jev-prompt-filter` | caught: `jev-filter-sets`, `jev-prompt-filter` |
| SO11 | 6.8.0 | The prompt hook held a build the owner's own request had authorised | caught: `v68-build-grant-hook`, `v68b-grant-hook` | caught: `build-grant-hook` | caught: `build-grant-hook` |

SO06 is the miss a wording test exists for: a rewrite of the skill kit
dropped the rule that a delete reaches every copy the app keeps, and only the
lifecycle tests read that rule. Part 1 had listed those five tests as
wording-only. The replay shows they are the only catchers, so they stay and
their file joined the classes that are never removed.

### Every catcher on the merged suite, with the runner's own check left out

The final review found that the runner's own test (`tests/mutation.test.mjs`,
added after the replays above) fails whenever a key is put back, so a replay
at a later commit counted it as a catch of 9 of the 11 keys (all but SO05 and
SO10, whose edits keep the text they find). The runner now leaves that file
out. On 12 December every key was replayed again at `c475ba1`, the merged 7.0
line after the routing, p99 and kit 1.0.6 merges, running every file it
reaches (`--all-catchers`). Every key is still caught by its own regression
tests, so no removed test had to come back:

| Key | Files whose tests catch it | Tests |
|---|---|---|
| SO01 | `codex-hook-discovery`, `temp-cleanup` | 3 |
| SO02 | `hooks` | 4 |
| SO03 | `cli` | 2 |
| SO04 | `entry-through-symlink`, `package-sync-digest` | 9 |
| SO05 | `hooks`, `safety-hook-spellings` | 19 |
| SO06 | `created-item-lifecycle` | 1 |
| SO07 | `hooks` | 6 |
| SO08 | `hooks`, `host-blocks` | 4 |
| SO09 | `jev-hook`, `prompt-hook-deadline` | 11 |
| SO10 | `jev-filter-sets`, `jev-prompt-filter` | 28 |
| SO11 | `build-grant-hook`, `product-brief-hook`, `prompt-hook-budget`, `prompt-hook-new-scope` | 16 |

The two digest tests (`version-consistency` and `developer-upgrade`) also
fail on each code key, and on the comment alone, so they are not counted.

## Router replay of all 25 keys

The keys file on the owner's machine holds 25 keys: these 11, and 14 from the
owner's phone apps, glasses plugins and web prototypes. Each has a one-line
description of the change that let the miss in and the review tier that change
should have had. The 6.11.3 router's depth reached that tier for 5 keys (6 by
the lowest tier that would have caught it). The 7.0 router reaches it for 21
from the words alone and 23 with the changed files, and no key the old router
reached is missed by the new one. `tests/answer-key-replay.test.mjs` holds this
when `SUPER_OUTER_ANSWER_KEYS` names the keys file; it passed with the 6.11.3
checkout as its baseline.

## What was removed

`tests/removal-candidates.json` records each of the 52 removed tests and the 5
kept. Three files held nothing else and are gone (`build-grant-references`,
`owner-facing-route-text`, `observer-maintenance`). Of the files that lost
tests, only two run any of the measured modules: `modules-content` and
`prompt-hook-investigation`. Running the mutants against those two files alone,
before and after the removal, gives the same kills (8 router mutants, the rest
not run by these files). The final suite's own answer-key replay caught 11 of
11.

## Limits

- **Code mutants cannot judge the removed tests.** Every operator changes
  JavaScript, and a mutant runs only the files that execute its line. All 52
  removed tests only read files as text: 43 read only Markdown (skill
  references, the README, AGENTS.md and docs), and 9 also read the text of
  other files (the hook's owner-facing lines and the router's comments as
  source text, a skill's scripts, the Codex agent file, the version
  constant); the appendix lists them by file. None calls a measured module.
  Eleven of the thirteen files that lost tests execute no measured module (the
  baseline coverage of `3f9807d`), so their tests never ran against a mutant; in the other two (`modules-content` and
  `prompt-hook-investigation`) the removed tests read files only, so no code
  mutant could make them fail. "The same kills" therefore holds by
  construction for these removals and says nothing about them. Their removal
  rests on the part-1 classification (each pins wording that is not a frozen
  contract: no code, host or package reads the words it checks;
  `tests/removal-candidates.json` holds the rule and each test's reason) and
  on the answer-key replay. Of the eleven keys only SO06 puts back a change
  to text, and its five catchers were kept.
- One instruction a removed test pinned is now pinned by no test: the
  README's install command, `npm run install:github -- --ref main` (in the
  removed "flow-first guidance" test).
- Sampled, not exhaustive: 205 mutants of 7,950 sites. A survivor is not
  judged for equivalence; the floor is a count to hold, not a score to chase.
- Coverage is per file. A test process started with an environment of its own
  writes no coverage, so a file that reaches a module only that way is not run
  for its mutants. This affects both suites the same way.
- The two kit tests that check a refusal of the real home cannot run with a
  throwaway home, so they were left out of both counts.
- The hosts proof (SO01 and the other host-proof keys) is caught here by the
  package and hook tests; the proof that the hooks run in real Claude Code and
  Codex stays in the Hosts jobs, which nothing here replaces.
- The runs were made on a shared 12-core computer with a load average between
  30 and 70. The kills do not depend on time except through timeouts, which
  are confirmed as described above.

## Running it again

The nightly lane runs `node scripts/mutation.mjs keys` (every key must be
caught) and `node scripts/mutation.mjs run`, then compares the kills with
`ci/mutation-floor.json`, the final suite's run recorded here. The comparison
holds only when the new run kills at least as many on every shared module and
ran every module the floor measured, with at most 5% of each module's mutants
left not run (a run stopped by its time cap); otherwise it prints "Does not
hold", exits 1 and the step fails. To compare two commits by hand: `run --rev
<old> --out a`, `run --rev <new> --out b`, then `compare a/summary.json
b/summary.json`.

## Appendix: the 52 removed tests

By file, as `tests/removal-candidates.json` records them (the file holds each
one's reason). Each reads only Markdown unless its line says what else it
reads; none calls a measured module. Only the files `modules-content` and
`prompt-hook-investigation` load a measured module at all.

`tests/agent-tool-review.test.mjs`

- agent-tool-review: the ten checks are in the skill and explained in the reference
- agent-tool-review: the reference names its sources and overrules full API coverage
- agent-tool-review: scope hands wording and closed decisions to the finders

`tests/build-grant-references.test.mjs`

- story walk: the section names both branches and when each applies
- product brief: skipping the questions still waits, and an authorised build proceeds
- journey map: the map is shown on both branches, and only the waiting branch waits
- product intent: the assumption block waits for a reply, or proceeds on delegated choices
- a grant never accepts a rendered design or approves a protected action, said once
- the references and the hook say the same thing. Also reads the hook's source, as text.

`tests/edge-cases-skill.test.mjs`

- edge-cases: the reference holds all 14 families, each with signals and handling

`tests/engineering-approach.test.mjs`

- <reference> uses direct, literal prose (one test for each of the three approach references)
- the gate table keeps one row for each size of the stage
- the Tools line points to the tool check and the record template has a Tools heading
- the references keep nothing from the stage's trial as a separate plugin
- the stage keeps its trigger, inventory command, record, reply order and design rules

`tests/eval-design-skill.test.mjs`

- eval-design: references open with contents when long and link only from SKILL.md
- eval-design: a run that stops at step 5 needs nothing from the setup, calibration or dashboard files
- eval-design: no em or en dashes anywhere in the skill. Reads every file in the skill's folder, its scripts and eval fixtures included.

`tests/finished-product-walk.test.mjs`

- walk: the experience review names the journey map and links its file with no anchor
- walk: each launch row is performed for each person in three states
- walk: each launch row is marked PASS, FAIL or UNPROVED with evidence, and nothing is blocked
- walk: work with no journey map keeps the primary journey
- walk: the verdict rules say what a failed or unperformed launch row does
- walk: a product with no screens is walked by its builder and recorded as a journey result
- walk: the completion contract says Done when lists the Launch rows
- walk: the changed files use one name per thing, no dash punctuation, and LF endings. Also reads the Codex agent file `.codex/agents/experience-reviewer.toml`.

`tests/journey-map.test.mjs`

- journey map: it names the eleven phases in order
- journey map: the people include the one running the product and someone misusing it
- journey map: the interview goes through every phase with the owner before anything is built
- journey map: it produces the data list, the access list, the launch list and the dependencies
- journey map: the story walk, scope changes, intent, security and phases all read it

`tests/modules-content.test.mjs`

- specialist references reserve all user interviewing for the router
- flow-first guidance stays plain, narrow, and consistent across public docs. Also reads the version constant in `src/constants.mjs`.

`tests/observer-maintenance.test.mjs`

- requested tools receive an early fit verdict without replacing the objective
- provider selection checks native capability and setup prerequisites
- repository inspection detects independent sibling work before writing
- release guidance compares enabled source and preserves historical versions
- questions exclude unusable credential options
- verification requires recorded component inputs and private-safe old/new replay
- the historical comments retain the actual original release. Reads comments in `src/router.mjs`, `hooks/super-outer-hook.mjs` and `tests/router.test.mjs`, as text.

`tests/opportunity-finders.test.mjs`

- jev-opportunities reads live docs and names all four outcomes
- caveman-opportunities names both levels and the internal register
- the router calls every finder when work touches an agent, chain, skill or MCP server

`tests/owner-facing-route-text.test.mjs`

- a permitted build still asks who will use it and where, when the request leaves that open. Also reads one of the hook's owner-facing lines, as source text.
- version facts come from the vendor's pages through the web tools before anything is called unverified. Also reads two of the hook's owner-facing lines, as source text.
- every deeper route says to record a new library and the start command that was tested. Reads two of the hook's owner-facing lines, as source text.
- the reply matches the person's own words and is signed as them
- the person is shown the result, not told how to show it
- new work that waits also asks first where it will be used, even after a go-ahead. Reads one of the hook's owner-facing lines, as source text.

`tests/prompt-hook-investigation.test.mjs`

- the tool check's failure step teaches the same order and leaves an upgrade unproved as a cause
- the versions sub-playbook keeps the order in one line and links the tool check's step

`tests/router-skill-text.test.mjs`

- one notice rule remains: no shipped instruction asks for a large warning panel
