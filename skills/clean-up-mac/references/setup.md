# First-run setup

Run this once per Mac, before the first scan. It writes `~/.mac-clean-up/config.json`. Ask in one question card where possible, then confirm the saved settings in two or three sentences.

## What to ask

1. **Where do your projects live?** Look first: list the folders in the home folder that contain git repos (`find ~ -maxdepth 3 -name .git -type d`, excluding `Library`). Offer the ones found as the answer, so the user only corrects it. These go in `project_roots`, relative to the home folder.
2. **Which folders must never be touched?** Suggest any knowledge base or notes vault found, such as an Obsidian vault or a folder named `Backups`. The defaults already protect `Documents/Keep`, `Pictures` and the iCloud folder. These go in `protected`.
3. **Where should archived projects go on GitHub?** Run `gh auth status` and offer the signed-in accounts. Ask which one holds personal archives; work projects with their own remote keep that remote as well. This goes in `github.personal_account`. If `gh` is missing, say that archiving still works into the cloud folder alone, and that installing GitHub CLI (`brew install gh`, then `gh auth login`) adds the GitHub copy.
4. **Which cloud folder?** Default: `iCloud Drive/Mac Archive`. If iCloud Drive is off, offer OneDrive or Google Drive when they exist under `~/Library/CloudStorage/`. This goes in `cloud_archive`.
5. **Old conversations:** If the user's own tools read old Codex or Claude conversation logs, for example history-ingest skills or test corpora, set `"conversations": "ask"` so archiving them always needs a yes, or `"off"` to leave them alone. The default `"auto"` compresses logs older than 60 days (Codex) or 90 days (others) into the cloud folder on the weekly run.
6. **Projects on another drive:** If a project folder is a shortcut to an external drive (for example `~/Python Projects` pointing into `/Volumes/...`), add the drive folder to `extra_roots` as an absolute path. Without it the clean-up refuses everything there, because it acts only inside the home folder. Only things inside an extra root can go, never the folder itself, and items sent to the Bin go to that drive's own Bin. Background jobs also need macOS access to the drive (see `references/schedule.md`).
7. **Writing drafts:** If the user writes posts or essays, ask where the drafts live. These go in `drafts_roots` and are only ever listed, never removed automatically.

## Example config

```json
{
  "project_roots": ["Python Projects", "dev", "Documents"],
  "extra_roots": [],
  "protected": ["Documents/Keep", "Pictures", "Library/Mobile Documents", "Python Projects/Obsidian Wiki", "Python Projects/Obsidian Wiki Backups"],
  "cloud_archive": "Library/Mobile Documents/com~apple~CloudDocs/Mac Archive",
  "github": {"personal_account": "your-github-name", "archive_prefix": "archive-"},
  "drafts_roots": ["Python Projects/Writing/LinkedIn Drafts"],
  "conversations": "ask"
}
```

Time limits live under `limits` with the defaults in the script. Change one only when the user asks, for example `"explainer_unopened_days": 45`.

## Let agents find archived projects

Offer to add this line to the user's global agent instructions (`~/.claude/CLAUDE.md`, and `~/.codex/AGENTS.md` if Codex is installed). Show the line and get a yes before editing:

> If a project folder I mention is missing, check `~/.mac-clean-up/archive-index.md`. If the project is listed there, offer to bring it back with the clean-up-mac skill.

## Allowing the apply command

Claude Code's auto-mode safety check can block the script's deletions even after the user approved them. If the user wants, add a permission rule that allows only this script. Use the update-config skill or edit `~/.claude/settings.json` with the user's yes:

```json
{"permissions": {"allow": ["Bash(/usr/bin/python3 */clean-up-mac/scripts/mac_clean_up.py*)", "Bash(/usr/bin/python3 */.mac-clean-up/bin/mac_clean_up.py*)"]}}
```

The scheduled jobs do not need this rule, because macOS runs them directly.
