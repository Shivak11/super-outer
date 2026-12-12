# The lens layout

Approved by the owner in December 2026, after five layout versions in one day: every plugin must align, so opening any of them feels the same. A repository can keep these rules in a file such as `docs/plugins/glasses-rules.md`, with a test such as `plugins/tests/glasses-rules.test.ts` that checks every plugin against them.

## Three layers, in the same places on every screen

| Layer | Where | What goes there | What never goes there |
|---|---|---|---|
| Status | Top right, ending at the box's right border | The two dots (alternating while listening, still when paused), then the time and a count ("12:09 · 2 cues"). For a list page: "Bookmarks · 3 found" | A title at the top left, the word "Listening", a big dot |
| Box | The middle | The wearer's words, the answer, a cue's headline and meaning, the intro, "End?". The state line ("Listening…", "Thinking…", "Looking it up…") sits on the box's last row with a small animated sign in front, until the answer replaces it | Actions, sources, hints, errors |
| Strip | One line under the box, dim | The source ("Your wiki"), the kind ("Term"), hints (first 3 seconds only), "Paused", "Saved to your notes", "Kept on your phone", errors, the closing bar | Speech |

- **Session plugins** (listening ones, such as a recorder, a meeting cue or a reading aid): while nothing is on screen, only the two dots at the top right show that it is listening. The box appears only when there are words.
- **List pages** (voice notes, bookmarks): use Even's own list inside the frame, with the status at the top right and no title at the top left.

## Brightness

Text brightness runs from 0 to 4 for each container. The wearer's words are bright while they speak and dim when the answer comes. The answer is bright, an earlier turn is dim, and the strip is dim.

## Motion without flicker

- Build the page once. After that, change only the words and the brightness in place.
- A page rebuild flickers, and a container cannot move or resize in place, so all motion has to come from the order of in-place changes.
- Never rebuild while a cue is on screen.
- Never animate with pictures: each picture takes 185 ms or more and can fail.
- The animated sign is two 5 px points that swap brightness once a second, and only while nothing else is on its way to the glasses.
- Box side walls cannot be drawn with font characters, because they come out dashed. Use the container's own border.

## Pictures vs text

- Text is instant and never fails. Pictures take 0.15 to 0.6 s each when the app is alone, and 2 to 5 s or fail outright when two copies compete or the head sensor is running.
- Use text for words and anything that changes. Use pictures only for real graphics, sent once per change, with solid fills (hatched fills were slow).
- Keep Even's own font for words; the owner approved Even AI's default fonts.

## The dashboard widget

The card view is 352 × 288 and the expanded view is 576 × 288. Text is size 20 with a line height of 28. A container takes at most 32 bytes of initial text and 512 bytes on refresh. In practice an expanded line fits 528 px. Even's phone app fetches the widget's data itself and cannot sign in, so the key travels in the address. The simulator cannot preview widgets. Check them in Even's Widget preview, then on the glasses.

## What went wrong before (so you do not repeat it)

- An old 2 Dec draft was shown next to the new build, and they disagreed. Show only frames from the current build.
- Two plugins were left out of a layout release, so they kept a top-left label, a big "● Listening", and hints that never went away.
- Hints and sources sat inside the box.
- A wording change wrapped "Not connected yet" onto three lines. It was reported as "a fix for later" instead of being caught first. A broken layout is never a fix for later.
