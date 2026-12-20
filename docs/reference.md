# Super-outer reference

The [README](../README.md) says what Super-outer sets out to do. This page holds the detail: how it decides when to stop, what it sends outside your computer, the commands each host uses, and how releases are checked.

## Optional part

Super-outer can install one optional part beside it: the status mod, for Claude
Code only. It draws a strip above the prompt with your context and usage
limits, offers a vocabulary brief (shva's `learn-the-vocabulary`), Meditate
(shva's `meditate`) and a Substack article draft (super-writer's
`turn-session-into-article` route) at the moments they help, hides Claude's
recommended option until you have chosen, and lists the decisions no check has
proven yet. A row whose skill or account is not installed never appears.

The developer package asks whether you want it. With a clone, say so:

```sh
npm run install:github -- --ref <branch-or-tag> --components mod
```

Use `mod` or `none`. A first install with no choice brings the mod, and a later
update keeps the saved choice. If another copy of the status mod is installed,
choosing the mod replaces it so only one strip draws, and rollback puts the old
copy back.

The learning skills, Brief me and Meditate, were a second optional part until
7.0. They now live in shva, and an install removes the copy an earlier
Super-outer package installed.

## Think first; keep ordinary work moving

Super-outer does not ask for code approval merely because an agent will change
files. Brainstorming, video and document analysis, design critique, temporary
analysis files, reversible code changes, tests, builds, formatting, commits,
pushes, pull requests, normal merges, CI inspection, and CI reruns continue
without a Super-outer approval phrase.

Stale recorded context should not disable harmless work. If the recorded branch
does not match the active branch, Super-outer normally warns and continues with
reads, searches, local tests, builds, formatting, and reversible work. An
unfamiliar tool continues unless Super-outer detects a concrete extremely
critical consequence. Unknown does not mean dangerous.
The warning says what it expected, what it found, why the difference matters
for this action, and whether work may continue.

A missing, failed, or incomplete independent review is advisory for QUICK,
FOCUSED, and FULL work and remains visible in the final report. It can block
only an extremely critical action or a CRITICAL production-proof claim.

Extremely critical actions can affect production or private data; identity,
permissions, secrets, payments, privacy, or security; destructive or privileged
production infrastructure; consequential external messages or transactions; or recovery,
rollback, audit, and repository protections. Production deployment,
publication, migration, release, and promotion belong in this category.

A risky-looking command is not automatically an extreme consequence. Local
infrastructure cleanup, feature-branch cleanup, and ordinary installation work
continue unless the live action clearly crosses one of the boundaries above.
Missing host session information also never blocks ordinary work; it matters
only when Super-outer must safely bind a rare critical approval.

Super-outer says a warning in one line: `💡 Heads up` for bookkeeping, `⚠️ Worth
a look` for a risk or a proof gap, and `🛑 Stopping here` for the rare hard
block. Each line states what was expected, what was found, why it matters for
this action and whether work may continue. The emoji stays readable without
colour. Super-outer avoids repeating the same low-risk warning when the host
can remember that it has already been shown.

## Balanced, not UI-heavy

Super-outer treats these as equal engineering dimensions:

- product UI/UX and motion;
- frontend and client engineering;
- backend and APIs;
- data and changes to stored information;
- security, privacy, and misuse;
- scale, speed, and cost;
- reliability and recovery;
- architecture and maintainability;
- compatibility and integrations;
- production visibility and operations;
- AI and model-backed systems;
- delivery and release.

The task determines the emphasis. A backend-only change does not activate a UI
review. A motion-only change does not activate backend or scale review. A
full-stack feature activates the parts it genuinely touches.

## Intent and design before building screens

Super-outer is an end-to-end, plain-language coding kit for people who do not
write code. For a user-facing new feature or redesign it records what the user
is trying to do and what must stay true while they do it, asks only the design
questions that change the result, and has the main working screen rendered as a
near-production design package before any builder starts. Each builder receives
the same versioned package. Before the work can be called done, a reviewer who
did not build it operates the real screens against the recorded intent, and the
owner's acceptance is recorded in the owner's own words. Nothing is blocked
while that evidence is missing; the work simply cannot be closed as proved.

A small visual correction gets a before and after render. Backend-only work
cites an intent that already exists. Maintenance gets nothing new.

Archetypes now cover a product's whole life: starting with no code, analytics,
admin and support tools, people's rights over their data, teams and roles,
public pages and store listings, help and release notes, email delivery, and
retiring a feature or the product.

## Jev, and what leaves your computer

From 5.8.0, Super-outer can ask Jev, TypeSafe's routing model, to read each
request you type. Jev decides whether the request builds or remakes something
people use, and so whether the design path applies. On 120 written requests,
each set frozen before the run that tested it, it chose correctly 118 times and
the word lists 84 times. The word lists still decide everything else, and they decide
alone whenever Jev is switched off, has no key, or does not answer within 2.5
seconds.
From 7.2 the skill's fallback command, `super-outer route --stdin`, asks Jev
the same way, with the same key, switches and limits, so a session that
received no route from the hook (Codex before its hooks are reviewed, or the
skill on its own) gets the same reading. The route it prints carries the
reading in `signals`: `jev:used`, then `jev:design` or `jev:no-design`, and
`jev:new-work` or `jev:line:<name>` when Jev adds them. Only the request's
`description` is sent.

Jev is off until you switch it on with your own OpenRouter key. Create the key
file and make it readable only by you:

```sh
mkdir -p ~/.config/super-outer && touch ~/.config/super-outer/jev.env && chmod 600 ~/.config/super-outer/jev.env
```

Then open that file in any text editor and add one line,
`SUPER_OUTER_OPENROUTER_KEY=` followed by your key, so that the key never sits
in your shell history. An `OPENROUTER_API_KEY` you keep for other tools never switches it on. To stop
the reminder without switching Jev on, put `SUPER_OUTER_JEV=off` in that file.
`super-outer jev status` shows what is switched on, when Jev last answered and
how many calls have failed in a row. After three failures in a row the next
session starts with one line saying so, and the doctor reports it.

When Jev is on, the words you typed in each request, at most the first 1,500
characters, go to OpenRouter and TypeSafe. That includes anything you paste
into the request, such as a file path or an error message. Super-outer adds
nothing about your repository or files. Nothing is sent for a request that
holds text a tool wrote, such as command output or a pasted JSON object, or for
one whose first 1,700 characters mention a password, pass, a passcode, a PIN,
credentials, a secret, a one-time code, a card number or any key, also inside a
name such as `DB_PASSWORD`. The same holds when a login word, a code, a token,
a seed or cred is followed within a few words by a value, or when the text
holds a card number or a key in a known shape. Those requests get the same
route as in 5.7.0. A misspelling or another language that the filter does not
list, a value made only of letters with no credential word next to it, or a
look-alike letter that the filter does not map can still be sent.
From 7.1.0 a second call beside the first asks which plugins the request needs.
It also sends up to four earlier requests you typed in the same session, at
most 400 characters each, because "go ahead" means nothing alone. Each passes
the same checks, and one that fails is left out.
`SUPER_OUTER_JEV_EARLIER=off` in the environment sends the current request alone.
OpenRouter says it stores no prompt text unless
your account opts in. TypeSafe says it does not train on what it receives, and
it names no period for keeping it. Each request costs about a hundredth of a
cent and adds about a second before the reply starts.

From 6.1.0, another plugin may send Jev a typed request with a fixed list of
options through `super-outer jev ask`. The same key and switch apply. The
request is sent only when it is at most 1,500 characters and passes the same
secret check, and only the request, the kind and the option names are sent.

## Opening the right plugin

From 7.1.0, Super-outer chooses which of super-outer, super-writer,
super-design and shva a request needs, among those switched on in the host. The
agent is told at the start, and the work is stopped once if it arrives without
that plugin having been opened:

- for software: a plan, and, on larger work, a change to the code, a commit or
  a pull request;
- for writing: a document, a draft or message through a connector, or a long
  reply in the chat;
- for teaching and decisions: a document, a page shown to you, or a long reply
  in the chat;
- for what people look at: super-design's own check does this.

Repeating the same step goes ahead, so a wrong choice costs one step. A small
change and a helper agent are never stopped. Without Jev, the word lists choose
only what they are sure of. `SUPER_OUTER_PLUGIN_CHECK=off` in the environment
switches the whole check off; `SUPER_OUTER_ENFORCEMENT=advisory` does not.

## The tool check

From 6.3.0, `super-outer tool-check run --write` checks the project's packages
and its vendors' skills and connections. The agent runs it when work plans or
builds something, at the story walk's stack choice and at the milestone sweep,
and follows `skills/super-outer/references/tool-check.md`.

From 6.8.0, `super-outer tool-check versions [directory]` reads the public
registry and prints, for each npm package the project declares, the installed
version, the latest release and the newest stable release in the installed
line, with the registry address as the source. It writes nothing and never
sends a private package's name. An investigation quotes its lines; the fix
for a reported failure still comes from the package's changelog.

- It reads `package.json`, `requirements.txt` and `pyproject.toml` files up to
  three folders deep, with their lock files, and skips sample and test folders.
- Workspace, local, Git and URL packages, and every package behind a private
  registry or index, are never looked up. Public names go to npm or PyPI.
- Expo projects are compared with Expo's own version table for the installed
  and the next version.
- Skills come from skills.sh, searched by the project's own vendors and, with
  `--need "<up to five words>"`, by what new work needs. A skill is shown when
  it still exists in its repository, no safety scanner failed it, and its
  instructions hold no hidden text or download-and-run commands. A scanner
  warning shows it with a note.
- Connections (MCP servers) come from the MCP Registry under the vendor's own
  GitHub account or domain.
- `super-outer tool-check shown` (the rows the owner was shown, as JSON on
  stdin) and `super-outer tool-check answer --row <label>` (the owner's reply
  on stdin) record what the owner saw and said. The command reads the answer
  from the reply and records nothing for a row that was never shown, a reply
  that only asks a question, or a finding that changed since it was shown. A
  declined item is not raised again; "later" returns after 14 days.
- The check prints a fingerprint beside every item. `shown` needs it for
  every id in the block and refuses the whole block when one no longer
  matches the record, so the version the owner saw is the version the answer
  covers. A mismatch's fingerprint includes the version it asks to move to,
  so approval for one target does not carry to another. A new patch release
  of a latest version changes no fingerprint.
- A decision is recorded only where the owner made one. "I haven't approved
  Expo", "maybe", "yes if it is free" and "I'm not saying no" record nothing
  for the row they are about; clear answers to other rows in the same reply
  are still recorded.
- Showing an answered item again leaves its answer with the row it was given
  to, until the owner answers the new row.
- A check that omits an item (a failed lookup, a different `--need`) does
  not forget what the owner said about it. The answer returns when the same
  item returns unchanged.

The command makes read-only GET requests, at most 500 in one run. In
`.engineering/super-outer/tool-check.json` it stores the check's result and
the owner's answers, each with the row it was shown in, the fingerprint it
was shown at and at most 200 characters of the reply. Under `dormant` it
keeps the same for up to 200 items the latest check did not return, each for
at most 365 days. The agent supplies the rows and replies; the command
cannot see the conversation.

## The gearbox: test runs and the other agent

From 6.9.0, the agent you start stays in charge of the task, and Super-outer
helps it notice when it is stuck and get a second view.

- `super-outer test -- <command>` runs your tests and records the real result.
  When the same failure comes back three runs in a row, it says so in one line
  and suggests the next step.
- `super-outer consult --stdin` asks the other agent (Claude Code asks Codex,
  Codex asks Claude) to diagnose, review or propose alternatives. It works in
  its own throwaway copy of the project with your unsaved work applied, with
  your normal setup, and can write mockups or prototypes there. Your files are
  not touched; the first agent decides what to bring across.
- `super-outer gearbox mode auto|consult|solo|off` chooses whether the other
  agent is consulted without asking (default), after asking you, only when you
  ask, or whether the advice is off. `super-outer gearbox status` shows recent
  runs and consultations.

Consultations use your existing Claude and ChatGPT subscriptions through the
installed `claude` and `codex` commands, so they count against those plans'
usage limits. Each task is limited to three consultations and thirty minutes.
Runs and consultations are recorded privately in
`~/.local/share/super-outer/gearbox/history.jsonl`, without code, prompts or
file contents, and nothing is sent anywhere. The `gearbox` skill, which ships beside Super-outer, tells the agent when to
use each.

## How it works

1. Small, safe work stays quiet.
2. Material work is mapped to the relevant engineering dimensions.
3. Only the relevant parts of those specialist playbooks are loaded.
4. The repository's own product, design, backend, security, operating, and
   delivery rules are checked before generic precedent.
5. Specialists return evidence to one router. Only the router speaks to the owner.
6. The router translates technical findings into product consequences and one
   consolidated set of questions.
7. Ordinary implementation continues without approval. A rare extremely
   critical action uses an exact, one-use approval. Delivery claims are checked
   against the exact repository version and the medium where the claim lives.

## Native use

- Claude Code: `/super-outer:super-outer <task>`
- Codex: `$super-outer <task>`
- System diagrams: `/super-outer:draw-system-diagram` in Claude Code and
  `$draw-system-diagram` in Codex draw a light, colourful SVG of how a product's
  parts connect, of how its pipeline turns inputs into results, or of how one
  endpoint or backend flow works for a developer who will open the code, with a
  test that keeps each one in step with the code.
- Opportunity finders: `jev-opportunities` finds LLM calls that only make a
  closed decision and recommends Jev, the OpenAI Decisions API, Claude
  structured output on a small model or keeping the call, and reports a
  decision an agent loop lacks or has switched off when the code shows it;
  `caveman-opportunities` finds text that only machines read and shows a
  shorter register for it. Both are read-only and change nothing until the owner
  approves an item. Super-outer runs them when a plan builds or changes an
  agent, LLM chain, skill, agent tools or MCP server, and at the milestone
  sweep.
- Agent tool review: `agent-tool-review` reviews an MCP server, or the tool list
  an app gives its own agent, the way the agent meets it: calls the agent must
  chain, tool count and list size, reply size, tangled or unused inputs, error
  replies that do not say how to recover, mixed names, read-only and
  destructive marks, and instructions that name tools a role cannot see. It
  probes without asking only a server named as a staging or test server
  holding test data; production and every other server get no live call. It
  never calls a tool that changes anything and stops at the first reply that
  holds a record. It reports at most 7 ranked
  findings with a change and a test for each. Super-outer runs it with the two
  finders.
- Edge cases: `edge-cases` checks a change against 14 families of common
  breakage, keeps those the change can meet, and ranks at most 10 by how often,
  how much harm and whether anyone would notice, each with its evidence and the
  test that would prove it handled. It is read-only. Super-outer runs it on
  `FOCUSED` and deeper plans, at the milestone sweep and inside the failure
  scout.
- Eval design: `eval-design` works out with the owner what an AI product
  should evaluate. It reads the code and a masked, capped sample of the
  product's own Langfuse traces, ranks failure types per feature, adds an eval
  for each obligation such as one user reading another's data, and chooses a
  grader and a place to run each eval. It sets the evals up in Langfuse
  switched off, checks each judge against the owner's labels on a held-back set
  before switching it on, and builds a one-page dashboard. Keys are read from
  the clipboard into a local profile and never printed. Super-outer never
  starts or suggests it; it runs only when the owner asks.
- Breaker and user cabinet: `break-the-service` plays the one sharpest
  realistic difficult user against a local copy or a named staging, never
  production, and writes report-only findings to a ledger, each reproduced at
  least twice. `test-with-a-user-cabinet` runs four to seven realistic users,
  each as a fresh agent with its own browser session and test account, on a
  local copy or a named staging; it ranks their defects, fixes them and runs the
  affected people again, at most three rounds, and never merges, releases or
  deploys. Both are for software. A course or a case goes to shva's
  `test-with-learners`, and a document to super-writer's cabinet review. The
  cabinet keeps its people and reports in `.engineering/super-outer/cabinet/`,
  with the run folders ignored by git.
- Review tier: every routed request carries a review tier from what the
  change touches: T0 for wording, style, a rename, a config value or docs; T1
  for a fix or tweak; T2 for new behaviour (a state, action, setting, queue,
  capture path, data field, integration or agent tool); T3 for a release, an
  overhaul, a migration or a major upgrade, and always for a protected action
  (sign-in, access, payments, private data, destructive data changes, the lock
  screen or overlays, safety hooks, install and CI). A word that only names a
  sign-in or payments page, as in "make the login button bigger", is not a
  protected action. The session may raise the tier from what the repository
  shows, never lower it. New behaviour gets a short walk of the journey it
  changes that does not wait for the owner; a new product or an overhaul still
  waits. `super-outer ladder` reads the tier of a change from its diff, its
  files and the `REVIEW.md` triggers on the main branch. See
  `skills/super-outer/references/review-ladder.md`.
- Breaker and cabinet runs: `super-outer review plan` decides whether the
  review ladder calls for a run (none for wording-only changes, a follow-up
  run for a fix inside reviewed scope, a run on the new surface for new
  behaviour, a full run on the other agent's model for a release, an overhaul
  or a protected path), who runs it and on which model, and whether it is a
  follow-up or a full run. Runner auto uses Claude unless the owner says
  Claude is low, in his words or with `"claude_budget": "low"` in
  `~/.config/harness-kit/machine.json`, or Claude returns a rate or usage
  limit; then Codex, through `super-outer review run`, in a throwaway copy
  with the answer read from a file. Seats run on Sonnet 5.5 for T0-T1 changes
  and Opus 5.5 for T2-T3 and protected ones. A follow-up run tests only the
  surfaces the change touched, from the project's
  `.engineering/super-outer/review-surfaces.json`, re-checks the earlier
  findings there and reports the rest as carried, not re-tested; the run is
  full when shared core or the map changes, a changed path has no surface, or
  three follow-ups have passed. `super-outer review record` writes one line
  per run to the review ledger on this computer, naming the runner and the
  model; machine problems go to a separate environment record and a run they
  stopped is marked environment-blocked. `super-outer review escaped` records
  a problem a run missed, and `super-outer review ledger` lists every finding
  with its latest status.
- Grading the checks: `super-outer review grade` replays the owner's answer
  keys, real past misses kept only on this computer under
  `~/.local/share/super-outer/answer-keys/`, and reports for each check how
  many it caught in its raw findings, after verification and in its final
  report, and where each missed one was lost. Clean merged changes are graded
  too: an important finding on one counts as over-flagging. It reads and
  prints only; tests use invented keys.
- Repository files: `super-outer repo-files draft` writes, only where missing,
  a project's `.claude/skills/verify/SKILL.md` (how to start and drive it for
  real, the evidence to report, five clean runs in a row), `REVIEW.md` (what
  Important means, at most five Nits, triggered checks), the pull-request
  rules in `.claude/skills/steward/SKILL.md` and `CLAUDE.md`. It never
  overwrites a file. `super-outer repo-files triggers` matches a change against
  the `REVIEW.md` triggers read from the main branch.
- Test obligations: `super-outer approach check` names a differential test for
  an overhaul, migration, rewrite, port or upgrade (asked for, or seen as a
  major version in the change), a property test for each promise that must
  hold for every input, and the boundary tests listed on the main branch,
  which a change may not edit.
- How work was verified: `super-outer stamp` says how the work as it is now
  was verified, from the checks run through `super-outer test`, or "Verified:
  none". New gates (an edited boundary test, unverified work) start in observe
  mode: they note what they would have stopped and stop nothing until the main
  branch turns them on.
- Releases: `super-outer release check` sees a major version in the project or
  a direct dependency and adds the CI overhaul to the release record as a
  required step.
- Even glasses apps: `build-even-glasses-app` holds the rules for Even Hub
  plugins, their phone page, dashboard widgets and an Android helper, learned on
  real G2 glasses. It works beside Even's own `everything-evenhub` skills.
  Uploading, promoting, installing on the owner's phone and deleting each wait
  for the owner's go-ahead.
- Mac clean-up: `clean-up-mac` scans a Mac for the clutter coding agents leave,
  removes only what is rebuildable, verified as copied, or approved, and logs a
  restore step for each change. Its optional daily schedule starts in
  report-only mode.
- Jira work: `manage-jira-work` captures ideas, shapes them into journeys and
  developer-ready issues, follows existing issues through rework and
  production, and plans delivery dates from verified events. The Jira site, its
  projects and its field IDs are private to the workspace: the skill reads them
  from `~/.local/share/super-outer/private/manage-jira-work.md`, and the
  delivery-date planner from `jira-delivery-profile.json` beside it. Without
  the profile the planner refuses every packet.
- Plugin fit: `harness-fit` checks whether a plugin's prompts and hooks still
  fit the current models and plans how to measure each proposed cut before
  anything is removed. `taste-fit` runs the taste upgrade cycle for any of the
  owner's plugins from the owner's real verdicts (see [Taste-fit](#taste-fit)).
  Both work on any plugin that carries the harness kit.
- Compatibility: `/outer <task>` continues to route to Super-outer after
  promotion.

The local command interface supports profile, task, repository, package,
installation, verification, migration, and rollback operations. Its structured
output is for the agent's evidence layer; it is not the language the agent
should show the owner.

Other plugins, such as shva, ask Jev one closed question through
`~/.super-outer/bin/super-outer jev ask --kind <slug> --options <a,b,c>`, with
the typed request on stdin. Setup writes that launcher and points it at the
installed version. The command prints one JSON line and always exits 0:
`{"answer":"<option>"|null,"source":"jev"|"local"|"off"|"refused","confident":true|false}`.
The kind and each of the two to eight options are lowercase slugs of up to 40
letters, digits and hyphens. The answer is an option only when Jev reads that
one option at 0.8 or more and every other option at 0.2 or less. `off` means
Jev is switched off or has no key, `refused` means the arguments or the text
were refused and nothing was sent, and `local` means the caller decides.

Promotion makes Super-outer the only active OUTER version. Existing OUTER 2.1
and v3 files are moved out of Claude and Codex discovery into separate hashed
archives under `~/.super-outer/legacy-archives/`; their hooks and global v3
instructions are deactivated, not deleted.

## Installing

Super-outer installs only from a GitHub branch or tag whose checks passed:

```sh
~/.super-outer/bin/super-outer install --ref <branch-or-tag>   # or, from a clone: node bin/super-outer.mjs install --ref <branch-or-tag>
```

The installer resolves the branch to one commit, requires the required
checks on that commit (the quick Required checks, the full suite on macOS and
Ubuntu, and the hosts proof on both; a branch other than the default starts
the full ones with `gh workflow run CI --ref <branch> -f lane=release`),
downloads the bundle that run built, checks it against its manifest before
running any of it, installs into Claude Code and Codex where present, runs
doctor, saves a receipt at `~/.super-outer/install-receipt.json` and adds
Super-outer to the daily [self-update](#self-update).
`npm run install:github -- --ref <branch-or-tag>` installs the same bundle the
same way but does not add it to the self-update; keep it for choosing the
optional status mod (`--components mod` or `none`) and for installing from a
downloaded bundle (`--from-bundle`).
`npm run setup` refuses when run by hand unless given `--from-local-dev` or a
throwaway `--home`; those are for development and are recorded as such.
[Installation and recovery](installation.md) has every step, the exit codes,
rollback and removal.

After an update that changes hook scripts, Codex skips them until you review
them once: open Codex, type `/hooks`, review and trust the Super-outer
entries, then start a new session. Until then the installer and doctor report
"installed, waiting for your review".

## Self-update

The shared harness kit keeps every plugin installed through it up to date
from GitHub `main`, installing only a commit whose required checks passed,
through the same verified install. It is report-only for the first 7 days
after the first scheduled or manual run on a computer, then live; the day it
switches leaves one notice. It never makes a first install, and it changes
nothing when the installed copy is ahead, has moved apart from GitHub or
cannot be compared.

```sh
super-outer self-update                    # check now (--report-only or --live for this run)
super-outer self-update schedule --write ~/Library/LaunchAgents/local.harness-kit.self-update.plist
super-outer self-update notices            # what it has told you (--ack <id> or --ack-all)
```

`schedule --write` writes the macOS launchd job and prints the one
`launchctl bootstrap` line to start it; the kit never runs `launchctl`
itself. The job runs at 07:30 unless `~/.config/harness-kit/machine.json` says
otherwise, and `self_update.mode` there can fix the mode (`report-only`,
`live` or `off`). Its state, log and notices live under
`~/.local/share/harness-kit/self-update/`. [Installation and
recovery](installation.md#updates) has the full decision table.

## Doctor

```sh
super-outer doctor            # or ~/.super-outer/bin/super-outer doctor
super-outer doctor --starts   # also start each host itself, with no key
super-outer doctor --live     # also send one small real prompt per host
super-outer doctor --json     # the detail
```

From 7.0 the doctor is the shared harness kit's, with Super-outer's own hook
checks added. Its first line is the one-line result:

| First line begins | Meaning | Exit code |
|---|---|---|
| `Super-outer doctor: no fault found.` | Nothing required is broken or missing. The line names the level reached in each host and, when the installed copy is the newest commit that passed its checks on GitHub, says so | 0 |
| `Super-outer doctor: installed, waiting for your review in Codex.` | Codex marked the hooks "modified" or "untrusted": open Codex, type `/hooks`, review and trust the Super-outer entries, start a new session | 3 |
| `Super-outer doctor: N problems, so Super-outer would not work fully. First: ...` | A fault: the first is named, each other has its own line | 1 |
| `Super-outer doctor: neither Claude Code nor Codex was found ...` | No supported host for this home | 4 |

A usage mistake ends with 2. "Ready" never appears in output whose exit code
is not 0.

For each host present (Claude Code, Codex) it reads the profile in use and
the project, which plugin is registered and whether it is switched on, the
exact command each hook event runs and its event argument, whether that
command's runtime and hook file exist, and whether anything is registered
twice. It runs the installed hook from its installed path with a recorded
request and checks the answer and the time it took. When the install receipt
names the payload digest, it checks that the installed files are that build.
For Codex it asks Codex which hooks it trusts. It also checks the required
skills, the companion plugin (super-design, optional), the outside commands
(`node` 22 or newer, `git` and `gh` required; `python3`, `agent-browser`,
`adb` and `codex` optional), old copies of skills that moved in 7.0 and the
retired `super-outer-learning` plugin, which are faults, and how the installed
copy relates to GitHub `main`, which is a note.

It names the proof it has and never calls a weaker proof by a stronger name:

| Level | What was shown |
|---|---|
| installed | The files are in place |
| enabled | Installed and switched on in that host |
| trusted | Codex reports every Super-outer hook as trusted |
| starts | The host itself started, with no key, and loaded the installed plugin (`--starts`) |
| running | A fresh, ordinary material prompt reached Super-outer in that host (`--live`) |

`--starts` skips a signed-in Codex profile, because starting it
would send a real prompt; `--live` covers that. Once the daily self-update has
started on this computer, the doctor runs it first unless it ran in the last
six hours or `--no-self-update` is given; `--offline` skips GitHub and the
self-update.

The guidance block the installer writes into `~/.claude/CLAUDE.md` and
`~/.codex/AGENTS.md` tells the host to run doctor once, and report its
one-line result, when material work arrives with no Super-outer route line.
Hosts read that block even when they skip the hooks.

## Moved skills

7.0 cut the owner's four plugins by what the work is about: software to
Super-outer, anything people look at to super-design, prose to super-writer,
and thinking, teaching and learning to shva. The [README](../README.md#skills-that-moved-in-70)
has the table; `harness-kit/moves.json` is the source, with each move's
reason, its uninstall names and the rule for removing old copies. Every moved
skill's description ends with what it is not for and the skill that does it.

## Taste-fit

`taste-fit` learns how a plugin's work lands from the owner's real verdicts.
The kit command behind it is `node <plugin root>/harness-kit/bin/kit.mjs taste`
(`record`, `harvest`, `report`, `status`, `import`, `cycle`).

- **What is recorded.** A plugin's note of what it showed the owner holds file
  paths and hashes, never the content. A harvest reads Claude Code and Codex
  session history for a window, finds the owner's verdict turns (approve,
  reject, correct, or redirect to another plugin), pairs each with what was
  shown, and writes a case with its situation: plugin, skill, product,
  audience, purpose, surface and stage. One case in five is kept back as a
  holdout that is never read while rules are written.
- **Where.** One store per plugin, local by default:
  `~/.local/share/<plugin>/taste/`. `taste.store` in
  `~/.config/harness-kit/machine.json` can name a folder instead
  (`{"kind": "folder", "path": "..."}`), such as a synced notes folder; each
  computer writes only its own files there (`events.<machine>.jsonl`,
  `cases.<machine>.jsonl`, `cycles.<machine>.jsonl`), so a sync tool never
  sees two writers on one file.
- **Backup.** An encrypted backup to a Cloudflare R2 bucket is off by default.
  It runs only when `taste.backup.enabled` is true in `machine.json` and the
  person who set it up has put the encryption key and bucket credentials in
  the macOS Keychain. Every file is encrypted on the computer (AES-256-GCM)
  before it leaves; there is no default bucket, account or key.
- **Cadence.** An upgrade cycle is due after 15 days, twice, then every 30
  days. Nothing in a plugin changes until the owner reads the cycle's one-page
  summary and says go; the change then ships through GitHub, CI and an install.

## Trigger test

`super-outer trigger-test` proves the cut between the plugins routes. Each
case of a corpus runs once per host in a clean, throwaway session with the
plugins under test loaded, and the first skill the model loads is scored
against the case's label. A near-miss that lands on a plugin it must never go
to is a takeover.

The gate, per host: at least 90% of cases pass, no takeover, and errors at or
below 2 cases or 5% of cases, whichever is larger. The corpus needs at least
40 cases with confirmed labels. A run with the owner's own instructions loaded
is report-only; the clean run is the gate. The real corpus stays at
`~/.local/share/harness-kit/trigger/corpus.jsonl`, results go to
`~/.local/share/harness-kit/trigger/runs/`, and result files name cases by id,
never by prompt text. It calls real models, so it runs by hand before a
release; CI does not run it. `super-outer trigger-test validate-corpus` checks
a corpus without running it.

## Verification

Run:

```sh
npm run verify
```

This checks source rules, manifests, public records, all tests, repeatable
packaging, checksums, and isolated staging. It deliberately does not claim live
Claude or Codex discovery. Host discovery, hook execution, live review, CI, and
user-wide promotion remain separate proof layers.

From 6.8 CI also proves the hosts. One job builds the developer-update bundle
once and uploads it with a manifest (commit, payload digest, sha256). The
"Hosts" jobs, on macOS and Ubuntu, install that bundle into the pinned
releases of Claude Code and Codex (`ci/host-versions.json`) in throwaway
homes, with no secret and no model spend, and report three results
separately: a replay of recorded payloads against the installed hook for
every host and event; each host itself starting with no key and running the
installed hooks; and a model receipt on a real prompt, which is skipped, and
reported as skipped, unless keys are set. They then break the installed copy
on purpose four ways and require doctor to fail each one with the named
diagnosis. A fresh Codex profile is expected to be "untrusted", and the
readiness checker must say so; the "modified after an upgrade" state is
checked from a recorded inventory and labelled fixture evidence, because
automation cannot grant trust. The same proof runs locally:

```sh
npm run ci:hosts -- --scratch
```

A host CLI that is not installed makes that host unproved, never passed. A
nightly run repeats the proof against the newest host releases and reports
drift without blocking a branch.

An isolated host check does not copy your Claude or Codex login. It reports
completed plugin-hook activation separately from a completed model response, so
an intentionally logged-out temporary home is described as a proof limit rather
than confused with a broken plugin.

Codex reviewer roles are installed at Codex's native agent location, beside any
unrelated personal roles. Super-outer will not overwrite a same-named role it
does not own, and rollback restores the previous Codex configuration.

For CRITICAL or explicit production delivery, a matching version string is not
CI proof.
Super-outer rereads the named GitHub Actions run and requires it to be complete,
successful, and attached to the exact version being delivered.

Local source evidence is also bound to the exact version and exact evidence
bytes. Its record says plainly that this does not prove who produced those bytes
or rerun the check. The remote CI result is independently reread; the local
artifact limitation is never hidden behind the word “proved.”

See [architecture](architecture.md), [installation and recovery](installation.md),
and [proof boundaries](evidence-boundaries.md).

Implementation follows the committed [v4 plan](plans/super-outer-v4.0.0.md),
its [warn-first amendment](plans/super-outer-v4.0.1-warn-first.md), and the
[flow-first amendment](plans/super-outer-v4.0.2-flow-first.md), followed by
the [single-owner amendment](plans/super-outer-v4.0.3-enforcement-owner.md).
OUTER 2.1 and v3 remain recoverable after complete cross-host verification, but
only the installed Super-outer release remains active.

## Architecture documentation

These pages live in the repository and do not ship with the installed plugin.

Start with the [C4 views](architecture/index.md), [operating constraints](architecture/decisions/0002-operating-constraints.md), and [C5 convention](architecture/CONVENTION.md). Read the constraints before changing ownership, retries, authentication, or service boundaries.

```mermaid
flowchart TB
  goal["Human goal and constraints"] --> coding["Coding agent changes source"]
  coding --> handoff["Record intent, decisions and actual checks"]
  coding --> main["Merge to main"]
  handoff --> prepare["Actions captures source evidence"]
  main --> prepare
  prepare --> agent["Codex documentation agent reads the diff"]
  agent --> c4["Update C4 and Mermaid diagrams"]
  agent --> c5["Reconcile C5 and recorded constraints"]
  c4 --> check["Validate docs and diagrams in a fresh checkout"]
  c5 --> check
  check --> candidate["Check committed source and package candidate"]
  candidate --> draft["Draft documentation PR"]
  draft --> human["Human review and merge"]
```

The [push workflow](architecture/automation.md) launches a Codex agent
to update C4 views, Mermaid diagrams and C5 after relevant main changes, then
opens a validated draft PR that mentions the maintainers listed in
`scripts/c5-documentation/config.json`.
Activation requires the GitHub Actions secret CODEX_DOCS_API_KEY and PR
permission. No application keys are needed. Human review remains pending.

See the [isolated documentation check commands](architecture/automation.md#local-checks).
