---
name: build-even-glasses-app
description: "Builds, fixes and releases apps for Even Realities G2 glasses (Even Hub plugins, their phone page in the Even app, dashboard widgets and an Android helper) using the lessons from many real-glasses rounds: one lens layout copied from Even's own apps, no touching the glasses, text measured to fit, one live copy of the app, plain words, and a look at the real glasses before anything is called done. Use whenever you design, change, check or ship anything that shows on G2 glasses or in the Even app. Use it together with Even's own everything-evenhub skills, which give the SDK basics; this skill says where those basics go wrong on real hardware. For an app or web page that does not run on the glasses, use Super-outer's main workflow, and super-design's design-product-screens to draw its screens."
argument-hint: "[optional: the plugin, screen or release you are working on]"
---

# Build an Even glasses app

The Even SDK is easy to start with and hard to get right on real glasses. Most of the work on the owner's plugins went into the same mistakes, made again and again. This skill holds the rules that came out of those rounds. Follow them before your first draft, not after the owner's correction.

If `~/.local/share/super-outer/private/build-even-glasses-app.md` exists, read it before you start. It is the owner's private note for this machine: the phone, the apps and repositories, and how the owner spells each product name. It is never copied into a repository, an issue or a public listing.

Load Even's own skills for the mechanics: `everything-evenhub:glasses-ui`, `font-measurement`, `handle-input`, `background-state`, `device-features`, `widgets`, `build-and-deploy` and `simulator-automation`. Where this skill and Even's skills disagree, this skill wins. It records what the real glasses did.

## Rules that always hold

1. **Copy Even first.** Before you design a screen, find the Even screen that does the same job and copy how it looks and behaves. For the glasses this is Conversate, the Even AI card, Teleprompt or the dashboard cards. For the phone it is the Even app's own pages and Even's colour tokens. The owner should have nothing new to learn. Say which Even screen you copied.
2. **One lens layout for every plugin.** All the owner's plugins must look the same.
   - **Top right:** the status. This is the two dots (listening) or a short state, then the time or a count, ending at the box's right edge. Nothing goes at the top left: no title, no "Listening" word, no big dot.
   - **The box:** only spoken words. That means the wearer's words, the answer, and the state line ("Listening…", "Thinking…") with a small animated sign, as in Even AI's card.
   - **The strip under the box:** everything else. That covers sources, hints, "Saved", "Paused" and errors.
   - **Brightness:** current speech is bright, and older turns and the strip are dim.
   - **While just listening:** the lens is empty apart from the status.
   - **Check every plugin:** when you change the layout, check all of them, not only the one you touched.
3. **Never ask the owner to touch the glasses.** The owner does not use the ring. Opening from the glasses (the menu or "Hey Even, open …") starts at once. Start, Pause, Resume and End all work from the phone. A tap may also work, but nothing needs one. A hint like "Tap keeps" shows for 3 seconds at most.
4. **Opening on the phone never records.** An open from the Even app (`appMenu`) shows the idle phone page. Only a glasses launch or a tap starts listening. A running session is joined, never restarted.
5. **Measure every line, cut only whole sentences.** Measure lens text with `@evenrealities/pretext` (or the repo's measuring helper) at the box's inner width. If a sentence does not fit, cut at a sentence end. If one sentence alone does not fit, ask the model for a shorter one, or drop it. Never cut mid-word. The hardware limits that Even's docs get wrong are in [references/text-fit.md](references/text-fit.md).
6. **One copy draws.** A plugin can run as two live copies, for example when it is opened from the phone while it already runs from the glasses. The copies do not share storage. Only one may draw to the glasses and hold the mic. See [references/lifecycle.md](references/lifecycle.md).
7. **Plain words everywhere.** This covers names, setup steps, buttons, saved-note titles, and every error and failure state on the lens and the phone. Say what happened and what to do, as in "Can't reach your notes. Check your phone's internet." Name modes by what they are for. Use the owner's spelling of product names (Even Hub, and the owner's own app names from the private note). Every setting a screen mentions must be reachable from that screen.
8. **Show only real, current frames.** Render the screens from the built code, in Even's simulator or as phone screenshots. Then check every frame for wrapping, cropping, overlap and drift from the approved mock-up, before the owner sees it. Never show an old draft as if it were current. A wording change is a layout change: render it again.
9. **Look at the real glasses before you say it works.** The simulator answers every call in under 4 ms. On a G2 a text update takes about 83 ms, a page rebuild about 165 ms and a picture about 185 ms or more. Swipes on lists, storage limits and image speed cannot be judged in the simulator. Say which checks ran where: tests, simulator, phone, glasses.
10. **Keep the owner's devices and Even Hub clean.** Even Hub carries only the current listings. On every release, list what is on Even Hub, name any retired listing, and ask which ones to remove; back each one up before deleting it. Never quietly leave them there. The owner's phone carries one copy of each app: install with `adb install -r --user 0` and confirm afterwards. Uploading, promoting, installing on the owner's phone and deleting each wait for the owner's go-ahead. Never print a key.
11. **Ship what the owner uses.** The owner's most-used flow goes in the release working, never as a "Coming soon" stub. Ask which flow matters most if you do not know.

## How to work

1. **Find the reference.** Name the Even screen you are copying (rule 1). If the repository keeps its own glasses rules (for example `docs/plugins/glasses-rules.md` with a test such as `plugins/tests/glasses-rules.test.ts`), read them before changing any lens screen.
2. **Design with the layout** in [references/lens-layout.md](references/lens-layout.md). For the phone page use [references/phone-page.md](references/phone-page.md).
3. **Write the text with the limits** in [references/text-fit.md](references/text-fit.md).
4. **Wire opening, closing, background and the mic** with [references/lifecycle.md](references/lifecycle.md) and [references/input-and-audio.md](references/input-and-audio.md).
5. **For an Android helper or anything on a Samsung phone,** read [references/android-helper.md](references/android-helper.md).
6. **Before showing the owner anything,** run the check below.
7. **To release,** follow [references/release-and-testing.md](references/release-and-testing.md).

## The check before you show a screen

Answer each line with what you looked at. "Should be fine" is not an answer.

- [ ] It copies a named Even screen, and it matches the other plugins' layout (rule 2).
- [ ] Nothing sits at the top left. The box holds only speech and the state line.
- [ ] Nothing needs a tap or the ring. Any hint disappears within 3 seconds.
- [ ] Every lens line was measured, and nothing wraps, clips or shows a scroll bar.
- [ ] List rows are 56 bytes or less. No spaces are used for alignment.
- [ ] Every string, errors included, is plain and says what to do. Names are spelled the owner's way.
- [ ] Phone page: Even's tokens, no text on the yellow accent, colour icons, main choices up front, no cropped images. Checked at 360 px wide with text at 130%.
- [ ] The frames come from the current build, not a draft.
- [ ] Real glasses (and the owner's phone, for phone changes) were looked at, or the reply says plainly that they were not.

## What this skill does not do

It does not replace Even's SDK reference: use `everything-evenhub:sdk-reference` for APIs. It does not publish, delete or install anything without the owner's go-ahead.
