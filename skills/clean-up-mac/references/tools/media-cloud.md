# Recordings, videos, browsers and cloud storage

## Screenshots and recordings

- Screenshots and screen recordings on the Desktop and in Downloads go to the Bin after 14 days. They stay recoverable until the Bin is emptied.
- Debugging captures inside projects are removed after 21 days, unless git tracks them: `.playwright-mcp`, `test-results`, `playwright-report`, Maestro output and agent `outputs/screenshots` folders.
- Screen Studio projects (`~/Screen Studio Projects`) older than 60 days need a yes. Each one holds the raw camera and screen recordings and can pass 1 GB. If the user wants to keep a finished one, suggest exporting the final video first.

## Video projects

Working files in film projects are listed after 60 days for a yes. Examples are intermediate cuts, render segments, motion-graphics outputs and look tests. Final renders are never listed. The patterns live in `video_work_patterns` in the config, and the user can add their own.

## Writing drafts

Drafts in `drafts_roots` are never removed automatically. After 90 days, the checklist offers to remove a draft's side files and keep the text: rendered images, fonts, review pages and videos. Approve this only for drafts that are already published.

## Browsers and testing tools

- Playwright keeps one copy of each browser per version in `~/Library/Caches/ms-playwright`. Older versions are removed and the newest stays.
- Puppeteer keeps browsers in `~/.cache/puppeteer`. Suggest removing old versions when large.
- Browser caches (Chrome, Dia, Arc) are best cleared from the browser's own settings. The skill does not delete them, because doing so while the browser runs can corrupt its profile.

## Cloud storage

- **iCloud Drive** is the default cloud folder (`Mac Archive`). With "Optimise Mac Storage" turned on, macOS keeps archived files in the cloud and downloads one only when it is opened. The script also asks iCloud to evict new archive files straight away.
- **Never put live git repos in iCloud Drive.** Syncing changes git's internal files one at a time and can damage the repo. Archives are single bundle and zip files, which sync safely.
- **Space:** project archives and compressed conversations usually take 10 to 20 GB. A 50 GB iCloud plan holds that. Moving large video folders needs a bigger plan, an external drive, or OneDrive or Google Drive if the user has space there (`~/Library/CloudStorage/`).
