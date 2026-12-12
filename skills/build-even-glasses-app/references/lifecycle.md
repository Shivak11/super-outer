# Opening, closing, background and copies

This took the most rounds of anything on the owner's plugins: about 150 commits. Even's `background-state` skill covers snapshot and restore. It does not cover the rest of this page.

## Where the open came from

- Read the launch source from **both** `bridge.onLaunchSource` and the `evenAppLaunchSource` window event. It can arrive in the same turn the bridge becomes ready, so a single listener misses it.
- `glassesMenu`, or a voice open such as "Hey Even, open <plugin>": start at once, as Conversate does.
- `appMenu` (opened in the Even app on the phone): show the phone page idle, with past sessions, search and Start. The glasses say "<plugin> · not listening" and nothing records.
- A source of "unknown" from a second open is often a second copy (below). Treat it as idle.
- If a session is already running, join it and never restart it.

## Two live copies

- Opening the app from the phone while it already runs from the glasses can start a **second live copy**.
- The copies do **not** share app storage, so a lock kept in storage never works.
- When both draw, pictures go from 0.2 s to 4 s or more and then fail, and the mic can open twice.
- What worked: the first copy keeps the glasses. A later copy shows phone screens only and draws nothing. It takes over only if the first stops checking in, for example for 12 s. The copies check in with your backend, because they cannot see each other's storage.
- A developer prototype loaded by link in Even's Developer hub is another copy. Remove it once the real listing is installed.

## Background and the phone locking

- When the phone locks or the app goes to the background, Even snapshots the page, loads a hidden copy and hands the snapshot over.
- During that handover the mic is off. Queue any gestures and mark the gap ("Words missing here") rather than losing it.
- 15 s with no audio usually means the phone is asleep, not that the session ended. Do not end on it.
- Timers in a background page fire late and all at once. Re-check the real time when they run.

## Foreground events

On the owner's glasses, foreground event 4 arrived when the "Hey Even" card came up over the app, and event 5 when Even's card closed. That is the reverse of what the app had assumed. Even's own answer card stays about 10 s after an answer (its shortest setting), and anything you draw in that time sits under it. Log these events from the real glasses before you build on them.

## Closing

- A double tap opens Even's close dialog. Count an exit within 60 s of a double tap as the wearer's choice.
- On close, turn the mic off and **retry** until the glasses confirm it. The assistant retries five times over 30 s.
- Every mic start goes through one gate, so nothing else can open it after Pause or close.

## What to test

- Every way in: the glasses menu, the voice open, the Even app, and for a helper also the side key, the app drawer, search and the home icon. Test each on the owner's real phone.
- Opening from the phone while a session runs: the session continues and no second copy draws.
- Locking the phone mid-session for 60 s: the session continues and the gap is marked.
- Pause, close and reopen: the mic stays off until the wearer starts again.
