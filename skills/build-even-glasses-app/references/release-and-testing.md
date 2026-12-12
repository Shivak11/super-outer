# Releasing to Even Hub, and tests that hold

## Even Hub

- **Go-ahead first.** Uploading, promoting and deleting each wait for the owner's go-ahead. Show the owner exactly which listings and versions will change, and how to undo it, for example by promoting the previous version back.
- **index.html.** The build must output `index.html` beside the manifest. Version 0.1.0 of one plugin showed nothing because it did not.
- **Network whitelist.** It needs every scheme the app uses, `wss://` included.
- **Many listings from one codebase.**
  - Raise the version in every listing's manifest together, plus any test that pins it.
  - A test keeps the manifests equal apart from id and name.
  - Pack, upload and promote each listing, then read every one back with `evenhub ls --json --channels` and check its Beta pointer.
- **Only current listings.**
  - Retired apps left on Even Hub confuse the owner, and a dashboard card was once attached to a retired app.
  - On every release, run `evenhub ls --json`, name each listing that is not current, and ask the owner which to remove. Do not leave them there without asking.
  - Before deleting one, download its last build as a backup.
  - `evenhub rm` is permanent: it removes all builds and testers, so ask first.
- **Packages that carry a key.**
  - Delete the `.ehpk` and any build folder that holds the key after uploading.
  - Keep key files mode 600, and never echo them.
- **An improvement loop or second builder.** If one releases the same app (for example a loop script in the repository's `scripts/`), a hand release must follow its rules. Start from the live Beta version, merge back into the main branch, and push. Otherwise the loop stops releasing.

## Who ships what

- Ship the owner's most-used flow working, never as a stub. One most-used flow once shipped only as "Coming".
- After a release, say where each build is: Even Hub Beta, the owner's phone, the owner's glasses. An old version still running has caused confusion before.

## Simulator honesty

- Run the simulator at G2 speeds where you can: text about 83 ms, page rebuild about 165 ms, picture about 185 ms.
- Do not claim timing, list swipes, storage limits, image speed or widgets from the simulator.
- `glasses.sh <port> look` (or the repo's look command) shows the real glasses. Look before you say a screen works.

## Tests that do not lie

- **Pin the clock.** A card test failed at 22:50 because "three hours from now" was after midnight. Test with a fixed time, or run a clock-shift check across the day.
- **No assertions on real timers under about 100 ms.** They fail about 1 run in 10 when the Mac is busy.
- **Never point tests at the live service.**
- **Test the rules.** A rules test such as `glasses-rules.test.ts` checks every plugin for nothing at the top left, no hint or source inside the box, and hints gone after 3 s. Keep such a test, and extend it to every new plugin.
