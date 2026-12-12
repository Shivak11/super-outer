# Archiving and bringing back projects

A project untouched for 90 days is listed for archiving. Archiving keeps everything and frees all of its space on the Mac. It always needs the user's yes.

## What archiving does

`SCRIPT archive <project folder>` runs these steps in order and stops at the first failure, leaving the project in place:

1. **Git history.** Writes every branch, tag and stash into one git bundle, then verifies the bundle.
2. **Other files.** Writes files git does not track and uncommitted edits into `working-files.tar.gz`, minus rebuildable folders such as `node_modules`. This keeps `.env` files, outputs and notes. It then checks that the archive holds every file.
3. **GitHub copy.** If an account is configured and GitHub CLI is signed in, pushes all branches and tags to a private repo named `archive-<project>` under that account, and checks that GitHub has every branch.
4. **Removal.** Writes `archive.json` beside the files, removes the project folder, and adds the project to `~/.mac-clean-up/archive-index.md` and to the cloud folder's `archive-index.json`.
5. **Cloud space.** Asks iCloud to keep the files in the cloud only, so they stop taking space on the Mac.

The cloud folder copy is the complete record. The GitHub copy is a second copy that makes the code easy to browse.

Before archiving, check:
- GitHub is signed in, or the user accepts a cloud-only archive
- the cloud folder has room, about the size of the project without its packages
- no session or app is working in the project
- the project has no other worktrees (the script refuses otherwise)

## Bringing a project back

When the user names a project that is missing, or asks for an old project back:

1. Run `SCRIPT index` and find the project. If several match, ask which one.
2. Tell the user it downloads from the cloud folder, which can take a few minutes for a large project.
3. Run `SCRIPT revive <name>`, with `--install` if the user wants packages reinstalled straight away. The script:
   - downloads the bundle and working files from iCloud
   - clones the project back to its original folder with every branch
   - points `origin` back at its original remote
   - restores `.env` files and other loose files
4. Report where the project is and the install command (`install` in the result), for example `npm install`.

If the original folder is now used by something else, the script refuses. Ask the user where to put the project, move that folder aside with their yes, and run revive again.
