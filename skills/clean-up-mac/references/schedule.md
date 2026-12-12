# The automatic schedule

macOS's own scheduler (launchd) runs three jobs, so no agent session needs to be open. Each job runs a copy of the script in `~/.mac-clean-up/bin/`. The schedule never points at the plugin's install folder, because a plugin update moves that folder. Installing again refreshes the copy. If the Mac is asleep at a job's time, the job runs when it wakes.

| Job | When | What it does |
|---|---|---|
| daily | Every day at `schedule.daily_time` (13:45 unless changed) | Runs every automatic item at deep depth: caches, rebuildable folders, clean old worktrees and broken worktree entries, merged branches, old explainers, screenshots, old conversations, Codex chats unused for 14 days and old agent-run logs. Then sends one notification with what it did and any memory warning: swap over 20 GB, an agent app open two days, three or more Claude Code sessions open over 12 hours, Docker running over 24 hours, tool servers holding over 4 GB, or idle agent-team teammates. It never closes a session or quits Docker. |
| weekly | Saturday, ten minutes after the daily job | Writes the checklist of items that need a yes and sends a notification. |
| checklist | Daily, 23:30 | Runs the lines the user ticked in the newest checklist, once. A ticked line is the user's yes, so it runs in the report-only period too. |

To change the time, set `schedule.daily_time` in `~/.mac-clean-up/config.json` (for example `"18:30"`), then run `SCRIPT schedule install` again.

The schedule starts in report-only mode. Jobs write what they would have done to `~/.mac-clean-up/logs/` and delete nothing. Switch it on in stages: `SCRIPT schedule go-live --categories caches,rebuildable` makes only those categories run for real while every other category keeps reporting. Add categories the same way once their log looks right. `SCRIPT schedule go-live` with no categories switches everything on, and `SCRIPT schedule report-only` switches everything back. Reinstalling keeps whichever mode the user chose.

Installing removes the jobs of older versions (`memory` and `monthly`). Until the schedule is reinstalled, those old jobs still run and use the daily and weekly behaviour.

## What macOS lets the schedule see

macOS privacy protection stops background jobs from reading the Desktop, Documents and Downloads folders, iCloud Drive and external drives (so projects in an `extra_roots` folder on another drive) unless the user grants access. Without that access, the scheduled jobs:
- clean everything else, including project folders such as `~/Python Projects` or `~/dev`, caches, worktrees and branches
- skip those protected folders and list them under `unreadable` in the log
- cannot move old conversations into an iCloud cloud folder, so those items fail with a permission error and wait for the next on-demand run

Two ways to cover the protected folders:
1. **On-demand runs (recommended).** When the user runs the skill from Claude Code or a terminal, it already has access, so a monthly on-demand Standard or Deep clean covers them.
2. **Full Disk Access for the system Python.** In System Settings > Privacy & Security > Full Disk Access, add `/usr/bin/python3`. This lets the schedule see everything, but it also gives every Python script on the Mac the same access. Explain that trade-off and let the user decide. Never change this setting for them.

## Installing

1. Make sure setup has run (`references/setup.md`).
2. Explain the three jobs above in a short table and confirm.
3. Run `SCRIPT schedule install`.
4. Run `SCRIPT schedule status` and report what is installed. Say that nothing is deleted until the user reads a weekly log and asks to go live.
5. Offer to run the daily job once now so the user sees it work: `launchctl kickstart gui/$(id -u)/com.shva.mac-clean-up.daily`, then show `~/.mac-clean-up/logs/daily.log`.

## Changing or removing

- Timing: edit the plists in `~/Library/LaunchAgents/com.shva.mac-clean-up.*.plist`, then reinstall.
- Limits: edit `limits` in `~/.mac-clean-up/config.json`. The next run uses the new values.
- Removing: `SCRIPT schedule remove`. This leaves the state folder, the ledger and the archive index in place.

## The Claude app

The Claude desktop app has its own setting that archives sessions inactive for a chosen number of days (Settings > Claude Code > Archive inactive sessions) and removes their worktrees. Codex has no such setting, which is why the daily job archives unused Codex chats itself. When the Claude app is installed, offer to turn it on through the app's settings. The skill does not change app settings without the user's yes.
