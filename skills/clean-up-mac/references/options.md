# Wording the clean-up questions

The user may not know what a worktree or a cache is. Each option says what happens to their Mac and their work, with the size and time taken from the scan. Never invent a number; use the values in `options.depths` and `options.categories`.

## Question 1: How deep?

Use the `label`, `frees_disk`, `frees_memory`, `time` and `needs_your_yes` fields for each depth. Put the size and time in the option description, not in the label.

| Depth | Label | Description to adapt |
|---|---|---|
| memory | Free up memory | Stops tool servers and dev servers left running after their sessions ended. Frees {frees_memory} of memory in {time}. Nothing on disk changes. |
| quick | Quick tidy | Clears developer caches and does the memory step. Frees {frees_disk} of disk in {time}. Tools download what they need again later. |
| standard | Standard clean | Adds old worktrees, merged branches, installed packages in projects idle for a month, old explainer pages and old screenshots. Frees {frees_disk} in {time}. Your code and unmerged work stay. |
| deep | Deep clean | Adds archiving projects untouched for three months, old conversations, Downloads, video working files and backup snapshots. Frees {frees_disk} in {time}. {needs_your_yes} items wait for your yes. |

Mark one option "(Recommended)": the smallest depth that answers the request. If the Mac is slow and swap is high, that is "Free up memory". If space is short, it is "Standard clean". If the user asked for a thorough job, it is "Deep clean".

## Question 2: What to include?

- "Everything in that depth (Recommended)": all categories at or below the chosen depth.
- "Only the automatic items": skips everything that needs a yes. This is the fastest choice.
- "Let me choose": list the categories from `options.categories` with sizes, then ask which to skip.

## Question 3: Before starting

Ask this only when `options.prerequisites` is not empty, or when `options.health.agent_apps` shows an app open for two days or more. Example: "GitHub is not signed in on this Mac, so projects cannot be archived to GitHub yet. Everything else can still run."

## Showing items that need a yes

Show one block per category: a line with the count and total size, then a short table of its five largest items with the columns What, Size and Why it is listed. Offer three choices per category: "Approve all {count} ({size})", "Let me name the ones to approve" and "Leave them". A question card holds four questions, so cover the four largest categories first and ask about the rest in a second card. Shorten paths to `~/…`. For branches, say how many commits exist only on this Mac. For worktrees with unsaved changes, say that the changes are stashed in the project first and can be brought back.

## Category names in plain English

| Category | Say |
|---|---|
| memory | Leftover tool servers and old dev servers |
| caches | Developer caches |
| worktrees | Old worktrees (extra copies of a project that agents make for parallel work) |
| branches | Merged and old branches |
| rebuildable | Installed packages in projects idle for a month |
| explainers | Old explainer pages and visualizations |
| screenshots | Old screenshots and debugging captures |
| conversations | Old Codex and Claude conversations (compressed into the cloud folder) |
| projects | Projects untouched for three months (archived to GitHub and the cloud folder) |
| stashes | Old stashes (saved unsaved changes) |
| recordings | Old screen recordings |
| downloads | Old items in Downloads (moved to the Bin) |
| videos | Video working files |
| drafts | Side files of old writing drafts (images and fonts; the text stays) |
| backups | Old backup snapshots |
