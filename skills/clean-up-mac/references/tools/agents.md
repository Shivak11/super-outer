# AI agents and editors

## Codex (the ChatGPT app and the CLI)

- **Memory.** Each Codex chat starts its own copy of every configured tool server (MCP), and the copies stay running while the app is open. After two days of heavy use this reached 479 processes and about 21 GB on one Mac. Quitting and reopening the app releases them. The memory job notifies the user when the app has been open two days. Suggest removing tool servers they rarely use from `~/.codex/config.toml`, because fewer servers per chat means less memory.
- **Space.**
  - `~/.codex/sessions` holds conversation logs, and single files can pass 100 MB. Logs older than 60 days are compressed into the cloud folder. Codex cannot reopen those chats afterwards, but they can still be read.
  - `~/.codex/visualizations` holds pages and small sites Codex built. Folders unopened for 30 days are removed.
  - `~/.codex/.tmp/marketplaces` looks temporary, but Codex uses it as the live copy of each plugin marketplace. Never remove it. If it was removed, `codex plugin marketplace upgrade <name>` restores it.
  - `~/.codex/worktrees` holds Codex's own worktrees, handled like any other worktree.

## Claude Code and the Claude app

- **Memory.** Each Claude Code session runs its own set of tool servers. Sessions left open for days keep them running. Suggest closing sessions that are finished. Servers left running after a session ends are stopped by the memory job.
- **Space.**
  - `~/.claude/projects` holds conversation logs. Logs older than 90 days are compressed into the cloud folder.
  - `~/Library/Caches/claude-cli-nodejs` holds tool-server logs. Folders older than 30 days are removed.
  - `~/Library/Application Support/Claude` holds the desktop app's data. Its `vm_bundles` folder (about 10 GB) is the virtual machine for Cowork, and the app downloads it again if needed. Mention it only if the user does not use Cowork, and never delete it automatically.
  - The app's simulator builds folder holds iOS builds made from the app. List it under caches when large.
- **Plugins.** A plugin that copies every conversation, such as an episodic-memory archive, can grow to tens of gigabytes. If `~/.config/superpowers/conversation-archive` or a similar folder is large, tell the user how big it is and that disabling the plugin stops the growth. Do not delete it without a yes.

## Cursor, Hermes and editors

- `~/.cursor/projects` and `~/.hermes/sessions` conversations older than 90 days are compressed into the cloud folder.
- `~/Library/Application Support/Cursor`, `Code` (VS Code) and `Windsurf` hold editor caches and extension data. Their `Cache`, `CachedData` and `logs` folders are safe to clear while the editor is closed. List them under caches and suggest closing the editor first.

## Worktrees and branches in general

Agents create a worktree per task and rarely remove it. The weekly job removes worktrees idle for 7 days that have no unsaved changes and no session inside. The branch stays, so the work is never lost. Worktrees with unsaved changes need a yes, and their changes are stashed in the project first.
