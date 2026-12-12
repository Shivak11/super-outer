---
name: clean-up-mac
description: "Cleans up a Mac used for coding with AI agents, on demand or every day, without losing work: old worktrees, merged branches, node_modules and other rebuildable folders, explainer pages, screenshots, caches, old conversations, unused Codex chats and leftover tool servers. Archives idle projects to GitHub and iCloud and brings them back. Use whenever the user says the Mac is slow, is running out of space or memory, wants to clean up any of these, archive or revive an old project, or set up an automatic or daily cleanup, even if they do not say 'clean up'. Not for tidying the code or files inside one project: Super-outer's main workflow handles that."
argument-hint: "[optional: 'quick', 'memory', 'schedule', 'bring back <project>', or what is wrong]"
---

# Mac clean-up

Coding agents leave clutter on a Mac and nothing removes it: worktrees, branches, explainer pages, screenshots, build folders, very long conversation logs, and tool servers that keep running after their session ends. This skill finds that clutter, tells the user in plain English what it would free and how long it takes, removes only what they choose, and keeps every project recoverable.

## The safety rule

Something leaves the Mac without the user's yes only when one of these is true:

1. It can be rebuilt with one command (installed packages, build folders, caches).
2. An exact copy was verified first (a branch already merged or on GitHub, a project bundle in the cloud folder).
3. It belongs to a throwaway category with a time limit (an explainer unopened for 30 days, a screenshot older than 14 days).

Everything else needs the user's yes, item by item or by category. All deletion goes through the bundled script, which checks every path against the home folder and the protected list, refuses anything else, and logs a restore step for each change. Never write your own `rm`, `git branch -D` or `git worktree remove` commands for this work. The script already handles the cases that hand-written commands get wrong: busy worktrees, branches that moved since the scan, unsaved changes and protected folders.

## The script

Run it with the Python that ships with macOS:

```bash
/usr/bin/python3 "${CLAUDE_PLUGIN_ROOT}/skills/clean-up-mac/scripts/mac_clean_up.py" --json <command>
```

If `CLAUDE_PLUGIN_ROOT` is not set, use `scripts/mac_clean_up.py` next to this file. Below, `SCRIPT` means that command. It writes everything to `~/.mac-clean-up/`: the scan, plans, checklists, the ledger with restore steps, and the archive index.

## Step 1: Work out what the user wants

Read the request and pick one path. Ask only when it is unclear.

| The user wants | Path |
|---|---|
| A faster Mac, more space, or a clean-up now | Clean now (Step 3) |
| Only memory freed, or "the Mac is slow right now" | Clean now with the memory depth |
| Automatic or daily cleaning, a different clean-up time, or to switch the schedule live | Set up the schedule: read `references/schedule.md` |
| An old project back | Bring back: read `references/archive-and-revive.md` |
| To act on the weekly checklist | Do the checklist (Step 6) |

If none fits, ask one question with these four choices: "Clean up now", "Free up memory only", "Set up a daily clean-up", "Bring back an archived project".

## Step 2: First run on this Mac

If `~/.mac-clean-up/config.json` does not exist, read `references/setup.md` and run its short setup: where the projects live, which GitHub accounts to use, which cloud folder, and which folders must never be touched. Do this before the first scan, because protected folders must be known before anything is listed.

## Step 3: Scan, then offer choices

Tell the user the scan is read-only and takes one to three minutes. Then run `SCRIPT scan --depth deep` (or `--depth memory` for a memory-only request, which takes seconds).

The result has `options.depths`, `options.categories`, `options.prerequisites`, `options.health` and `options.info`. Read `references/options.md` for how to word the questions, then ask up to three questions in one question card:

1. **How deep?** Four options from `options.depths`. Each label states what it frees on disk and in memory, how long it takes, and how many items need a yes. Recommend the smallest depth that meets what the user asked for.
2. **What to include?** "Everything in that depth (Recommended)", "Only the automatic items", or "Let me choose" (then list the categories with sizes and let them name the ones to skip).
3. **Before starting**, only if `options.prerequisites` is not empty: say what is missing and what it blocks, and offer "Continue without those parts" or "Fix it first". If an agent app has been open for days (`options.health.agent_apps`), add that restarting it frees memory.

Mention anything in `options.info` that the user should know: work that exists only on this Mac, or a busy worktree that was left alone.

## Step 4: Plan and confirm the items that need a yes

Run `SCRIPT plan --depth <depth> [--include <categories>]`. Automatic items are approved already. `needs_your_yes` arrives grouped by category, with a count, a total size and the five largest items. A real Mac can have hundreds of these items (Downloads alone often has over 200), so show one short table per category instead of every line. Then ask, for each category with a single question card: approve the whole category, name the items to approve, or leave it. Run `SCRIPT approve <plan> --categories <names>` for whole categories and `--ids <ids>` for named items. To take an automatic item out, such as a page the user wants to keep, run `SCRIPT approve <plan> --reject <ids>`. The full list stays in the plan file if the user wants to see it.

For projects to archive, read `references/archive-and-revive.md` first and confirm the prerequisites hold: GitHub signed in, cloud folder present, no live session inside.

## Step 5: Apply and report

Record free space and swap first: `df -h ~` and `sysctl vm.swapusage`. Then run `SCRIPT apply <plan>`.

Claude Code's safety check sometimes blocks deletions even after the user approved them. If the call is denied, do not try another way of deleting. Show the user the exact command in a `bash` block so they can run it with one click. Mention that `references/setup.md` explains a permission rule allowing only this command.

Report in plain English, outcome first:
- what is now true: space and memory freed, measured before and after
- what stayed and why: failures from `failed`, and items waiting for a yes
- where the restore steps are: `~/.mac-clean-up/ledger.jsonl`

## Step 6: The weekly checklist

The schedule writes `~/.mac-clean-up/checklists/checklist-<date>.md`, with one line per item that needs a yes. When the user asks to act on it, read the newest checklist, show its items briefly, and ask which to approve. Then edit the file, changing `[ ]` to `[x]` on the approved lines. Ticked lines run that night, or right away with `SCRIPT apply --checklist`.

## Tool-specific advice

The scan detects each tool installed on the Mac. When the user asks why a tool uses so much space or memory, or how to keep it lean, read the matching file:

- `references/tools/agents.md`: Claude Code, the Claude app, Codex, Cursor, Hermes and editors
- `references/tools/mobile.md`: Xcode, simulators, Android and Expo
- `references/tools/packages.md`: Homebrew, npm, pnpm, yarn, bun, uv, pip, Go and CocoaPods
- `references/tools/containers-models.md`: Docker, OrbStack, LM Studio and Ollama
- `references/tools/media-cloud.md`: screen recordings, videos, browsers, iCloud and OneDrive

## Writing for the user

Use plain English. Say what happens to their work, not how the script does it: "your three unmerged branches stay; the twelve merged ones go", not "deleting refs". Give sizes in GB and times in minutes. Never call something deleted unless the script reported it done.
