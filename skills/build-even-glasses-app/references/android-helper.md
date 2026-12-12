# An Android helper and the owner's phone

These rules come from a helper app that starts Even's Conversate from the side key of a Samsung phone running One UI and shows setup checks. It took about 175 commits. Even's skills do not cover any of it. The owner's private note (see SKILL.md) names the phone and the helper's package; use `<pkg>` below for that package.

## Installing

- **One copy only.** Samsung has a Dual Apps space (user 95) and a Secure Folder (user 150). A plain `adb install -r` also installs into Dual Apps, which the owner sees as a clone app.
- Always install with `adb install -r --user 0 <apk>`.
- Afterwards, run `adb shell dumpsys package <pkg>` and confirm that only `User 0` has `installed=true`, and that the version name and code are right.
- Remove a stray copy with `adb shell pm uninstall --user 95 <pkg>`.
- **The same signing key, always.** A different key forces an uninstall, which deletes the owner's settings. Never rebuild with a new key.
- **The accessibility list.** Right after an install, Android can drop the helper from its accessibility list once. Check it again after every install.
- **Never force-stop the owner's apps.** Never run `am force-stop` on the owner's phone.
- **Ask first.** Installing on the owner's phone waits for the owner's go-ahead.

## Starting Even's features

- **No `evenapp://` deep links.** Even accepts the scheme, but `evenapp://page/conversate` opens Even's home and shows an "Access required" sheet, which then blocks the next press.
- **What works:** open Even, tap the feature's tile, then Start, through accessibility.
- **What is fragile:** pressing Even's buttons this way. Pages redraw slowly, inner pages and the cover get in the way, and the layout changes between Even versions. Find buttons by their text and role, with a time limit, and report which step failed.
- **Every side-key press ends with the phone locked.**
- **The side key works from a locked phone** without lock-screen access.

## Opening the helper itself

- Opening the helper from the app drawer, search or a home icon must show the app, not act like a side-key press. An earlier build went straight to a dark cover and started Conversate.
- Every setting the helper mentions must be reachable from its screen. A row once promised "the mode you chose" but opened Android's accessibility settings, where no mode can be chosen.

## Testing

- Test against a stand-in Even app on an emulator (the repository may keep one, for example under `test/fake-even`) before the owner's phone.
- Then test on the owner's phone, tapping only the controls the test needs: the side key locked and unlocked, the drawer, search, the home icon, and a reinstall.
- Chromium on the emulator puts a page's `<title>` on the document node inside the WebView. Do not match on it.
