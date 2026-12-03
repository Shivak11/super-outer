# Installation and recovery

## Switching Super-outer on

Super-outer installs only from a branch on GitHub whose checks passed. From a
clone of this repository:

```sh
npm run install:github -- --ref <branch-or-tag>
```

`super-outer install --ref <branch-or-tag>` does the same from an installed
copy. The command needs `gh`, signed in to an account that can see
`Shivak11/super-outer`. If that is not your default account, name it:
`SUPER_OUTER_GH_USER=<account>` (and `SUPER_OUTER_GH_HOST=<host>` for a host
other than github.com).

What the command does, in order. It stops with one plain reason at the first
step that is not true, and until step 5 has passed it writes nothing to your
home folder:

1. It turns the branch or tag into one exact commit.
2. It finds the CI run for that commit and checks the workflow file, what
   started the run, the repository and the run attempt.
3. It requires each of the five required checks to have passed: quality on
   macOS, quality on Ubuntu, Node.js 24, hosts on macOS and hosts on Ubuntu.
   The optional keyed job and the weekly run against the newest host releases
   are not required.
4. It downloads the bundle that run built. Nothing is installed from a
   rebuild.
5. It checks the bundle and the zip inside it against the bundle's manifest
   (commit, payload digest, sha256) before running any code from it.
6. It installs into Claude Code, Codex and Cursor where present, keeping what
   was there so it can be put back.
7. It keeps the verified bundle under `~/.super-outer/verified-bundles/` so
   rollback works with no network.
8. It runs `super-outer doctor`, then prints a receipt and saves it to
   `~/.super-outer/install-receipt.json`: the branch, commit, GitHub run and
   attempt, digests, and for each host the level of proof reached or the one
   step still needed.

At the end of an install on a signed-in machine, doctor sends one small real
prompt to each host to prove the hooks run. `--no-live` skips that.

### After an update: review the hooks once in Codex

After an update that changes hook scripts, Codex skips them until you review
them. Open Codex, type `/hooks`, review and trust the Super-outer entries, then
start a new session. Nothing can do this for you: the review is Codex's safety
control. Until it is done the installer reports "installed, pending your
review" and exits with code 3. That is a normal state, not a failed install,
and nothing is rolled back.

### How the command ends

| Exit code | Meaning |
|---|---|
| 0 | Installed, and every host reached the strongest proof this run asked for |
| 3 | Installed, pending your review in Codex `/hooks` |
| 6 | Installed, but a host start or the live prompt did not prove the hooks run; the install is kept and the receipt says what failed |
| 1 | A real installation failure; the previous state was put back |
| 5 | Refused before anything changed, for example checks failed, still running or missing, the branch moved, or the bundle did not match |

### Checking and undoing

- `super-outer doctor` says in one line whether the hooks would run. If
  `super-outer` is not on your PATH, run `~/.super-outer/bin/super-outer doctor`.
  See [doctor](reference.md#doctor).
- `npm run setup:verify` reports the installed state, and
  `npm run setup:rollback` (or `npm run install:github -- rollback`) restores
  everything the install changed, including Cursor's files and the previous
  receipt. Both work offline from the bundle the install kept.

### Local builds are for development only

`npm run setup` no longer installs a local build for you. Run by hand it
refuses and names the GitHub command. Two cases remain, for contributors and
tests: `npm run setup -- --from-local-dev`, and `npm run setup -- --home
<throwaway folder>` for a folder that is not your real home. Both record
`"provenance": "local-development"` in the receipt, with no CI run behind it,
and leave Cursor to `npm run install:cursor`. `npm run setup -- --ref
<branch-or-tag>` is the GitHub install under another name.

`super-outer install --home <throwaway folder>` still stages a copy to prove
safe copying, and never switches anything on. With neither `--ref` nor
`--home` it refuses and names the GitHub install.

The same verified path serves someone without a clone. CI's bundle unzips to a
folder with `Install Super-outer.command`; on macOS a double-click looks up
the commit that bundle was built from, requires its checks to have passed,
and installs the copy GitHub built.

## Choosing the optional part

The package also carries one optional plugin: `super-outer-learning`, with the
Brief me and Meditate skills for Claude Code and Codex. The `.command` file
asks whether to install it. From a clone, pass `--components skills` or `none`
after `npm run install:github -- --ref <branch-or-tag>`. A first install with no
choice brings it. The choice is saved in `~/.super-outer/components.json`; an
update with no choice keeps it, and rollback restores the file as it was. A part
that is no longer chosen loses only the copy this package installed.

## Switching Jev on or off

Installing never switches Jev on and never sends anything to OpenRouter. Jev
reads typed requests only after its owner places a key for Super-outer:

```sh
mkdir -p ~/.config/super-outer && touch ~/.config/super-outer/jev.env && chmod 600 ~/.config/super-outer/jev.env
```

Then add the line `SUPER_OUTER_OPENROUTER_KEY=` followed by the key to that file
in a text editor. The file may also hold `SUPER_OUTER_JEV=off`, which returns
every route to the word lists and stops the reminder, and
`SUPER_OUTER_JEV_RECORD=on`, which keeps the private record described in
`skills/super-outer/references/jev-routing.md`. The same names work as
environment variables, and the environment wins. Super-outer refuses a key file
that other people on the computer can read. `super-outer jev status` reports
what is switched on without printing the key.

## Verification staging

Before you promote a build, run exact-version source
checks and record the independent review result. For QUICK, FOCUSED, and FULL,
a review concern is advisory and remains visible. A CRITICAL or explicit
production-delivery claim still requires independent PASS and live remote
checks for the exact version.

## Safe preparation

`super-outer install` stages the source in an explicit temporary home by
default. This proves safe copying and repeatability. It does not claim that
Claude Code or Codex discovered or ran the plugin.

Promotion requires a native adapter to prove both hosts independently. The
adapter uses Claude Code's marketplace and plugin commands, and Codex's personal
marketplace and plugin commands. It records command outcomes as hashes without
copying authentication data into evidence.

The temporary home deliberately does not copy either host's account session.
Super-outer therefore records two separate results: whether each host completed
the installed hook, and whether each host could also obtain a model response.
A known “not logged in” response may limit the second result, but it cannot turn
a missing or partly executed hook into a pass.

The adapter also installs Super-outer's three review roles in Codex's native
`agents` directory. It preserves unrelated roles, refuses to overwrite an
unmanaged same-name role, verifies the installed role hashes, and includes the
entire prior Codex configuration in transactional rollback.

Discovery requires an enabled Super-outer v4 listing. Hook completion is bound
to the activation, staged source digest, and plugin version. Authentication,
transport, provider, and executable failures remain distinct; only a narrowly
matched missing-account outcome may be recorded as a model-response limitation
instead of a plugin failure.

## Earlier OUTER versions

Before promotion, Super-outer inventories OUTER 2.1 and v3 and writes separate,
hash-verified archives under `~/.super-outer/legacy-archives/`. Promotion changes
the owner to v4 only after both hosts prove discovery and hook execution. It then
moves the retained 2.1 and v3 skill copies out of Claude and Codex discovery and
removes v3's active hooks and global approval instructions. The files are not
deleted and remain available for exact recovery.

The `/outer` command is changed to point to Super-outer only during a successful
promotion. The GitHub install also installs into Cursor where it is present,
and its rollback puts Cursor's files back. A local development build leaves
Cursor alone; use `node scripts/install-cursor.mjs` for that case.

## Cursor host

The GitHub install covers Cursor. To install native Cursor hooks from a local
checkout without changing Claude or Codex:

```sh
npm run install:cursor
```

This stages `~/.super-outer/cursor-runtime`, installs
`~/.cursor/hooks/super-outer-bridge.mjs`, and merges Super-outer entries into
`~/.cursor/hooks.json`. Restart Cursor afterward. Details live in
`adapters/cursor/README.md`.

Cursor can also load the existing Claude Code hooks from `~/.claude/settings.json`
when third-party hooks are enabled; the native adapter is the supported path.

Installation is transactional. If copying, host discovery, hook execution, v3
containment, or final verification fails, every recorded target is restored.
Rollback is repeatable and returns a versioned result showing what was restored
and whether v4 remains active.

`super-outer install --promote` deliberately refuses a real user-home
promotion. That staged promotion path remains a later, separately authorised
step after clean exact-head, cross-host, and rollback proof. It is a different
thing from `npm run install:github`, which installs the bundle CI built
through each host's own plugin commands and is the supported route. From 6.8
an install requires the five required checks to have passed for the exact
commit; a review concern stays advisory for ordinary work and becomes blocking
only at the CRITICAL or explicit production-delivery boundary.
