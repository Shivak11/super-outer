<p align="center">
  <img src="docs/assets/banner.png" alt="Super-outer. Outcome, Unacceptable, Trade-offs, Evidence, Recovery. Plain-English engineering for builders who do not write code." width="100%">
</p>

<p align="center">MIT licence · Claude Code and Codex</p>

Version: `7.4.0`. Platform support is macOS and Linux. Windows is unsupported.

> **About this text.** This README follows the writing rules of ASD-STE100
> Simplified Technical English. Sentences are short and use the active voice.
> Each instruction is one sentence. One term has one meaning.

## What Super-outer is

Super-outer is a plugin for coding agents. It plans and checks engineering work
for people who do not write code.

You tell the agent what the product must do. Super-outer reads your project
first. It decides how deep the work is. It selects the engineering specialists
that the work needs. It asks you only the questions that are yours to answer.
It requires evidence before the agent says "done". It asks you to type an
approval phrase only before an action that is very hard to undo.

**Who it is for:** product owners, founders, designers, teachers and other
builders who direct Claude Code or Codex but do not read code.

## OUTER

Super-outer asks five things about every material change.

| Letter | Word | The question |
|---|---|---|
| **O** | **Outcome** | What must be true for the people who use the product? |
| **U** | **Unacceptable** | What must never happen, for example lost data or a double charge? |
| **T** | **Trade-offs** | What do you give up for each choice, in cost, speed or risk? |
| **E** | **Evidence** | What proof shows that the change works, and where did someone see it work? |
| **R** | **Recovery** | How do we undo the change if it goes wrong? |

## How a request flows

![Dynamic view: the eleven steps after the request "Add Google sign-in to my app"](docs/architecture/views/04-dynamic-one-request.png)

1. **Routing by depth.** A hook reads each request before the agent acts. It
   gives the request one of five depths: `SMALL_SAFE`, `QUICK`, `FOCUSED`,
   `FULL` or `CRITICAL`.
2. **Specialists.** The router selects only the specialists that the work
   touches. There are twelve: product UI, frontend, backend, data, security,
   scale and cost, reliability, architecture, integrations, operations, AI and
   delivery.
3. **Question allowance.** Each depth has a limit. A small safe edit gets no
   questions. A `QUICK` task gets one or two. A `FOCUSED` task gets up to four.
   A `FULL` task gets up to seven. A `CRITICAL` task gets one consolidated
   interview. Each question comes with a recommended answer.
4. **Evidence.** Super-outer keeps each kind of proof separate. A test that
   someone wrote is not a test that someone ran. A passing local check is not
   a working live product. The final report tells you what was seen working and
   what nobody has run yet.
5. **Approval phrase.** Ordinary work never waits for you. Edits, tests,
   commits and pull requests continue. Before a very hard-to-undo action, such
   as a production release or a data deletion, the agent shows the exact change.
   Then it asks you to type `APPROVE SUPER-OUTER <token>`. The phrase works once,
   for 15 minutes.

![Components on the routing path: host-block filter, work under way, router, optional Jev reading, allowance and specialists, route context](docs/architecture/views/03-components-routing.png)

## Install

You need [Node.js](https://nodejs.org/) 22 or newer, Git, the
[GitHub CLI](https://cli.github.com/) signed in to any GitHub account, and
Claude Code or Codex.

### Claude Code and Codex (recommended)

This route installs Super-outer for each host that it finds on your computer.
It installs only a version whose automatic checks passed on GitHub.

1. Clone the repository and open its folder:

```sh
git clone https://github.com/Shivak11/super-outer.git
cd super-outer
```

2. Sign in to the GitHub CLI, if you have not already:

```sh
gh auth login
```

3. Install the `main` branch:

```sh
npm run install:github -- --ref main
```

4. Restart Claude Code and Codex after the install finishes.
5. Run `super-outer doctor` to see whether the hooks run in each host. The
   command is in `~/.super-outer/bin/`.
6. In Codex, type `/hooks` once, and trust the Super-outer entries. Codex asks
   you to do this again after an update that changes the hooks.
7. Run `npm run setup:rollback` to restore every file that the install changed.

The installer refuses a branch whose checks did not all pass. It installs the
exact package that those checks tested. The `main` branch runs all the checks.
Another branch runs only the quick checks, so start its full checks before you
install from it:

```sh
gh workflow run CI --ref <branch> -f lane=release
```

This release has no optional part. The learning skills of earlier releases
retired in 7.0, and the installer removes the copy that an earlier release
installed.

### Claude Code only, from the plugin marketplace

Type these two commands in Claude Code:

```text
/plugin marketplace add Shivak11/super-outer
/plugin install super-outer@super-outer
```

Then restart Claude Code. This route installs the plugin, its hook and its
skills. It does not change `~/.claude/CLAUDE.md`.

Cursor is not supported from 7.0. [docs/installation.md](docs/installation.md)
tells you how to remove an older copy.

## First use

1. Open a project in Claude Code or Codex.
2. Type a request in your own words. For example: `Add Google sign-in to my app`.
3. Read the first reply. It names what the agent found in your project. It
   asks a small number of product questions, each with a recommendation.
4. Answer the questions, or reply `ok` to accept the recommendations.
5. Let the agent build and test the change.
6. Read the final report. It lists what was proven and what is still open.

You do not have to call Super-outer by name. The hook brings it in when the
work needs it. To call it directly, type `/super-outer:super-outer <request>` in
Claude Code or `$super-outer <request>` in Codex.

If you call the work a prototype, Super-outer keeps it light. It asks one
question at most and uses made-up data in a scratch folder.

## Companion skills

Fourteen skills ship with Super-outer.

| Skill | What it does |
|---|---|
| `draw-system-diagram` | Draws architecture, pipeline and code-flow diagrams, and keeps them true to the code. |
| `edge-cases` | Lists the common ways a change can break, ranked by how often each breaks real software. |
| `jev-opportunities` | Finds AI calls that only pick from fixed answers and can run cheaper. It also finds decisions that an agent lacks or has switched off. |
| `caveman-opportunities` | Finds text that only machines read and can be shorter. |
| `agent-tool-review` | Checks an MCP server, or the tools of an app's own agent, as an agent meets them. |
| `gearbox` | Notices when the agent keeps hitting the same failing test, and gets a second view from the other agent. |
| `eval-design` | Finds what an AI product must evaluate. It sets up the evals in Langfuse and checks each judge against your labels. It runs only when you ask. |
| `break-the-service` | Plays the one sharp, difficult user who is most likely to break your service. It works on a safe copy, never on production, and records what breaks. |
| `test-with-a-user-cabinet` | Gives your app to four to seven realistic users on a safe copy. It ranks what confused or stopped them, fixes it and tries again, for up to three rounds. |
| `build-even-glasses-app` | Builds and releases apps for Even Realities G2 glasses. |
| `clean-up-mac` | Frees space and memory on a Mac used for coding with agents, without losing work. |
| `manage-jira-work` | Turns product ideas into user journeys and developer-ready Jira work. It follows issues through rework and release. Your Jira site and projects stay in a private note on your computer. |
| `harness-fit` | Checks whether a plugin's prompts and hooks still fit the current models, and plans how to measure each proposed cut. |
| `taste-fit` | Learns from your own verdicts on what you were shown, case by case. |

The first five are read-only. They change nothing until you approve an item.
The breaker and the cabinet run on Claude Code or on Codex. After a small
change, they test again only the parts that changed. Every finding goes into
one review ledger on your computer. They are for software only.

## Checks that fit the change

From 7.0, every change gets a review tier from what it touches.

| Tier | Kind of change | Example |
|---|---|---|
| T0 | A tidy: wording, style, a rename, a setting or docs | "Make the login button bigger" |
| T1 | A fix or a follow-up | "The total is wrong after a refund" |
| T2 | New behaviour | "Let people save a draft" |
| T3 | A release, an overhaul or a protected action | "Add Google sign-in to my app" |

The tier decides the reviews, the walk and the proof. Sign-in, access,
payments, private data, destructive data changes, safety hooks, and install and
CI paths are always T3. Run `super-outer ladder` to read the tier of a change.

A request that is not about software, such as a post, a slide deck or a
course, gets no route. Super-outer stays out of the way.

## When the agent is stuck: the gearbox

From 6.9.0, the agent that you start stays in charge of the task. Super-outer
helps it notice when it is stuck, and helps it get a second view.

1. **Super-outer runs the tests.** The agent runs each test command as
   `super-outer test -- <command>`. Super-outer records the real result. A host
   that shortens the output cannot hide a failure.
2. **It notices a loop.** When the same failure comes back three runs in a row,
   the agent gets one line of advice. The advice tells it to think again about
   the cause, to give the bug to a helper that thinks harder, or to ask the
   other agent.
3. **One agent asks the other.** Claude Code can ask Codex, and Codex can ask
   Claude Code, with `super-outer consult`. The other agent diagnoses a
   failure, reviews a change, or proposes different designs. It works in its
   own temporary copy of your project. It can write mockups and prototypes
   there. It does not change your files.
4. **It names gamed tests.** When tests pass after test files were deleted or
   skipped, Super-outer names each change and asks for a reason.

Each task can have at most three consultations and thirty minutes of
consultation. Consultations use your own Claude and ChatGPT subscriptions, so
they count against the usage limits of those plans. Run
`super-outer gearbox mode consult` if you want the agent to ask you first. Run
`super-outer gearbox mode solo` to stop consultations.

## What it never asks you

- It never asks you to choose a library, a framework or an algorithm.
- It never asks a question that your project files already answer.
- It never asks again for a rule that you stated once in the project.
- It never asks for approval of edits, tests, commits or pull requests.
- It never asks you to paste a password or a key into the chat.
- It never shows you specialist names, scores, hashes or branch mechanics,
  unless you ask for the technical detail.

## Results

![Recorded eval scores with and without Super-outer for twelve behaviour cases](docs/assets/eval-results.png)

| Run | Cases | Mean score with Super-outer | Mean score without |
|---|---|---|---|
| Version 5.10.0, 12 October 2026 | 7 behaviour cases | 0.82 | 0.57 |
| Version 6.6.0, 18 November 2026 | 5 journey-map cases | 0.79 | 0.55 |

On 12 October 2026, the routing model chose the design path correctly for 118
of 120 held-out requests. The method notes, all scores and the raw result files
are in [evals/reports/](evals/reports/README.md). Run `npm run eval:check` to
check the eval suite offline.

## How it differs from developer workflows

Many agent workflows are written for developers. They expect the user to read
code, choose tools and judge test output. Super-outer expects the owner to
judge outcomes, risk and recovery, and it keeps the engineering detail in its
own records.

## Architecture

Views 1 and 2 show release 6.9.0. Views 3, 4 and 5 show release 6.6.0; the
parts that they show did not change after that release, and view 5 lists what
the 6.6.0 release proved. Each view has an SVG source and a PNG copy. The
picture in [docs/diagrams/](docs/diagrams/super-outer-architecture.png) shows
every part at release 7.4.0.

| View | Shows |
|---|---|
| [1. System context](docs/architecture/views/01-system-context.png) | Who and what Super-outer works with |
| [2. Containers](docs/architecture/views/02-containers.png) | The parts that run, and where they live |
| [3. Components](docs/architecture/views/03-components-routing.png) | How one typed request gets its route |
| [4. Dynamic view](docs/architecture/views/04-dynamic-one-request.png) | The steps of one request |
| [5. Evidence and status](docs/architecture/views/05-evidence-status.png) | How proof stays apart, and what this release has proven |

![System context: the product owner, the coding host, Super-outer, the working repository, public registries, the optional Jev model and GitHub CI](docs/architecture/views/01-system-context.png)

Read [docs/architecture/index.md](docs/architecture/index.md) for the views and
the decisions. Read [docs/reference.md](docs/reference.md) for every command.

## What stays on your computer

Your code, your file contents and your private package names stay on your
computer. The tool check sends only public package and vendor names to public
registries such as npm and skills.sh.

Jev is an optional routing model. It is off by default. It starts only when you
put your own OpenRouter key in `~/.config/super-outer/jev.env`. Then it receives
only the words that you type: each request, and up to four earlier requests
from the same session. [docs/installation.md](docs/installation.md)
gives the steps.

A consultation is different. When one agent asks the other with
`super-outer consult`, the other agent reads your project, as it does when you
use it yourself. It runs with your own sign-in to Claude or ChatGPT. Super-outer
does not send the project anywhere else. It keeps a private history of test
runs and consultations in `~/.local/share/super-outer/gearbox/`, without code,
prompts or file contents.

The breaker and the cabinet keep their findings in a review ledger on your
computer, in `~/.local/share/super-outer/reviews/`. `super-outer doctor` asks
GitHub whether a newer version passed its checks. It sends nothing about your
projects.

## Licence

Super-outer is released under the [MIT licence](LICENSE). Third-party material
and its licences are listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## Report a problem

1. Open an issue at
   [github.com/Shivak11/super-outer/issues](https://github.com/Shivak11/super-outer/issues).
2. Write what you typed, what you expected, and what happened.
3. Add the output of `npm run setup:verify`.
4. Remove keys, passwords and private data before you send the issue.

## More detail

- [Installation and recovery](docs/installation.md)
- [Reference](docs/reference.md)
- [Proof boundaries](docs/evidence-boundaries.md)
- [Recorded eval results](evals/reports/README.md)
- [What changed in each version](CHANGELOG.md)
- Predecessor: [OUTER engineering loop](https://github.com/Shivak11/outer-engineering-loop)
