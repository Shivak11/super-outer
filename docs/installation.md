# Installation and recovery

## Switching Super-outer on

Super-outer installs only from a branch or tag on GitHub whose checks passed.
The first time, from a clone of this repository:

```sh
node bin/super-outer.mjs install --ref main
```

After that the installed launcher runs the same command, with no clone:

```sh
~/.super-outer/bin/super-outer install --ref <branch-or-tag>
```

This is the install to use. It runs through the shared harness kit, which
wraps Super-outer's own installer in a transaction and then adds Super-outer
to the daily self-update (see [Updates](#updates)).

`npm run install:github -- --ref <branch-or-tag>` runs Super-outer's own
installer directly. It installs the same checked bundle, in the same way, but
does not add Super-outer to the self-update, so the copy it installs is never
updated for you, and the doctor notes that the daily self-update does not list
Super-outer. Keep it for what the kit command does not cover: choosing the
optional status mod with `--components mod` or `none` (see below), and
installing from a downloaded bundle with `--from-bundle`. A later kit install
adds the copy to the self-update. After an install this way the doctor reads
the commit Super-outer's own installer recorded, so it does not report the
new files as changed against the kit's record of the install before.

Both need `gh`, signed in to an account that can see
`Shivak11/super-outer`. If that is not your default account, name it:
`SUPER_OUTER_GH_USER=<account>` (and `SUPER_OUTER_GH_HOST=<host>` for a host
other than github.com).

What the command does, in order. It stops with one plain reason at the first
step that is not true, and until step 5 has passed it writes nothing to your
home folder:

1. It turns the branch or tag into one exact commit.
2. It finds the CI run for that commit and checks the workflow file, what
   started the run, the repository and the run attempt.
3. It requires each required check to have passed: the three quick Required
   checks, the full suite in three parts on macOS and on Ubuntu (the release
   checks), and the hosts proof on macOS and on Ubuntu. A push to the default
   branch or a tag runs all of them. A push to any other branch runs only the
   quick checks, so start the full ones before installing from it:
   `gh workflow run CI --ref <branch> -f lane=release`. The optional keyed job
   and the nightly runs against the newest host releases and the newest Node
   are not required.
4. It downloads the bundle that run built. Nothing is installed from a
   rebuild.
5. It checks the bundle and the zip inside it against the bundle's manifest
   (commit, payload digest, sha256) before running any code from it.
6. It installs into Claude Code and Codex where present, keeping what was
   there so it can be put back.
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

With `npm run install:github`:

| Exit code | Meaning |
|---|---|
| 0 | Installed, and every host reached the strongest proof this run asked for |
| 3 | Installed, pending your review in Codex `/hooks` |
| 6 | Installed, but a host start or the live prompt did not prove the hooks run; the install is kept and the receipt says what failed |
| 1 | A real installation failure; the previous state was put back |
| 5 | Refused before anything changed, for example checks failed, still running or missing, the branch moved, or the bundle did not match |

Through the kit (`super-outer install --ref`), the kit's exit codes apply
instead: 0 installed with no fault found, 3 installed and waiting for your
review in Codex `/hooks`, 1 refused or failed (nothing changed, or the
previous copy put back), 2 a mistake in the command, 4 neither Claude Code nor
Codex found.

### Checking and undoing

- `super-outer doctor` says in its first line whether Super-outer would work.
  If `super-outer` is not on your PATH, run `~/.super-outer/bin/super-outer doctor`.
  See [doctor](reference.md#doctor) for what each first line means.
- `npm run setup:verify` reports the installed state, and
  `npm run setup:rollback` (or `npm run install:github -- rollback`) restores
  everything the last install or update changed, and the previous receipt.
  Both work offline from the bundle the install kept, and both undo a kit
  install as well, because the kit runs the same installer. Without a clone,
  the bundle's `Roll Back Super-outer.command` does the same.

### Removing Super-outer

There is no single uninstall command. To remove Super-outer from a computer:

1. Claude Code: `claude plugin uninstall super-outer@super-outer-developer-update --scope user`,
   then `claude plugin marketplace remove super-outer-developer-update --scope user`.
2. Codex: `codex plugin remove super-outer@super-outer-developer-update`, then
   `codex plugin marketplace remove super-outer-developer-update`.
3. Delete the Super-outer section the installer wrote in `~/.claude/CLAUDE.md`
   and `~/.codex/AGENTS.md`. Everything else in those files is yours.
4. Optionally delete `~/.super-outer`. That removes the receipts, the kept
   bundles and the staged copy the daily self-update reads, so rollback is no
   longer possible and the self-update stops listing Super-outer. Local
   records under `~/.local/share/super-outer/` (the review ledger, answer keys,
   private notes) are left for you to keep or delete.

### Local builds are for development only

`npm run setup` no longer installs a local build for you. Run by hand it
refuses and names the GitHub command. Two cases remain, for contributors and
tests: `npm run setup -- --from-local-dev`, and `npm run setup -- --home
<throwaway folder>` for a folder that is not your real home. Both record
`"provenance": "local-development"` in the receipt, with no CI run behind it.
`npm run setup -- --ref
<branch-or-tag>` is the GitHub install under another name.

`super-outer install --home <throwaway folder>` still stages a copy to prove
safe copying, and never switches anything on. With neither `--ref` nor
`--home` it refuses and names the GitHub install.

The same verified path serves someone without a clone. CI's bundle unzips to a
folder with `Install Super-outer.command`; on macOS a double-click looks up
the commit that bundle was built from, requires its checks to have passed,
and installs the copy GitHub built.

## Updates

An install through the kit adds Super-outer to the registry the daily
self-update reads (`~/.local/share/harness-kit/registry.json`). Each run, for
each plugin there, it finds the newest commit on GitHub `main` whose required
checks passed and compares it with the installed copy:

| What it finds | What it does |
|---|---|
| GitHub has a newer commit that passed its checks | Live: installs it the same verified way as `install --ref`. Report-only: says a newer version exists and installs nothing |
| The same commit, or the installed copy is ahead | Nothing |
| The two have moved apart, cannot be compared, or no commit passed | Nothing, and it says why |
| GitHub cannot be reached | Skips this run |

It never makes a first install, and an update that fails part way puts the
previous copy back.

**Report-only for the first 7 days.** The first scheduled or manual
self-update run on a computer starts a 7-day report-only period. After it, the
mode switches to live, and that day's run leaves one notice. A doctor run never
starts the period. `~/.config/harness-kit/machine.json` can fix the mode
(`self_update.mode`: `report-only`, `live` or `off`).

**The daily job.** The kit never loads a background job itself. On macOS,
run once:

```sh
~/.super-outer/bin/super-outer self-update schedule --write ~/Library/LaunchAgents/local.harness-kit.self-update.plist
```

It writes the job and prints the one `launchctl bootstrap` line that starts
it, which you run yourself. The job runs at 07:30 unless `machine.json` sets
`self_update.schedule`, and covers every plugin installed through the kit.

**By hand.** `~/.super-outer/bin/super-outer self-update` runs a check now;
`--report-only` or `--live` sets the mode for that run, and
`self-update notices` lists what it has told you. Once the self-update has
started on a computer, the doctor runs it first unless it ran in the last six
hours or `--no-self-update` is given.

After an update that changes hook scripts, Codex needs the `/hooks` review
again (above).

## Choosing the optional part

The package also carries one optional plugin: `shva-status`, the status mod for
Claude Code. The `.command` file asks whether to install it. From a clone, pass
`--components mod` or `none` after
`npm run install:github -- --ref <branch-or-tag>`. A first install with no
choice brings the mod. The choice is saved in `~/.super-outer/components.json`;
an update with no choice keeps it, and rollback restores the file as it was.
The word `skills`, which chose the learning skills before 7.0, is still
accepted and brings nothing.

`super-outer install --ref` takes no `--components`: it keeps the saved
choice, and a first install through it brings the mod. To change the choice,
install once with `npm run install:github -- --ref main --components <mod|none>`,
then go back to the kit command, which keeps it and re-adds Super-outer to the
self-update.

Choosing the mod removes any `shva-status` installed from another marketplace
first, so only one strip draws, and records its folder so rollback restores it.
Not choosing it removes only the copy this package installed.

The learning plugin, `super-outer-learning`, retired in 7.0: shva now holds
Meditate, and Brief me as `learn-the-vocabulary`. An install removes the copy an
earlier Super-outer package installed in Claude Code and Codex, and leaves a
copy from any other marketplace alone. Rollback puts the removed copy back.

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

Super-outer is a private plugin. Before installation, run exact-version source
checks and record the independent review result. For QUICK, FOCUSED, and FULL,
a review concern is advisory and remains visible. A CRITICAL or explicit
production-delivery claim still requires independent PASS and live remote
checks for the exact version.

## Safe preparation

`super-outer install --home <throwaway folder>` stages the source in that
temporary home. This proves safe copying and repeatability. It does not claim that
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
promotion.

## Cursor (no longer supported)

From 7.0 Super-outer runs in Claude Code and Codex only. The installer, the
doctor and CI no longer touch Cursor. A machine that had Super-outer in Cursor
before keeps that older copy, which nothing updates. To remove it, delete the
Super-outer entries (the ones naming `super-outer-bridge.mjs`) from
`~/.cursor/hooks.json`, then `~/.cursor/hooks/super-outer-bridge.mjs`, the
Super-outer skill folders under `~/.cursor/skills/` (listed in
`~/.super-outer/latest-cursor-install.json`), `~/.super-outer/cursor-runtime`
and `~/.super-outer/cursor-activations`, and restart Cursor. Rolling back an
install made before 7.0 still puts back the Cursor files that install changed.

Installation is transactional. If copying, host discovery, hook execution, v3
containment, or final verification fails, every recorded target is restored.
Rollback is repeatable and returns a versioned result showing what was restored
and whether v4 remains active.

`super-outer install --promote` deliberately refuses a real user-home
promotion. That staged promotion path remains a later, separately authorised
step after clean exact-head, cross-host, and rollback proof. It is a different
thing from `super-outer install --ref` and `npm run install:github`, which
install the bundle CI built through each host's own plugin commands and are
the supported route. From 6.8
an install requires the required checks (from 7.0, the Required and Release
lanes and the hosts proof) to have passed for the exact commit; a review concern stays advisory for ordinary work and becomes blocking
only at the CRITICAL or explicit production-delivery boundary.
