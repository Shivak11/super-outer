# Making text fit the lens

About 60 commits on the owner's plugins went to text that clipped, wrapped or was refused. These are the limits found on the real G2, including where Even's docs are wrong.

## Limits

| Thing | Real limit | Even's docs say |
|---|---|---|
| A row in Even's list | **56 bytes** or less, counted in UTF-8 bytes. A page with 63-character rows was refused whole; 56 was accepted. | 64 characters |
| A line of lens text | One line is 27 px of lettering. Measure at the box's inner width. | |
| A text box | Make it taller than one 27 px line plus its padding, or the glasses draw a scroll bar at its edge | |
| Widget text | Size 20, line height 28; an expanded line fits 528 px; 32 bytes initial, 512 bytes on refresh | |
| Script | The G2 font has no Devanagari. Show Hindi in Latin letters on the glasses, and the original script on the phone. | |

## Measuring

- Measure with `@evenrealities/pretext` on the phone. In Mac tests use the repo's stand-in measurer, built from `design/g2-fontdata.json`. Never guess character widths.
- Check every string you ship against the font's glyphs (with a test such as `tests/lensglyphs.test.ts`). A character the font lacks draws as nothing.
- No glyph fills the full line height, so do not plan on edge-to-edge letters.

## Never pad with spaces

The glasses draw a space wider than pretext measures it. Text right-aligned with spaces runs into whatever is on its right, such as the status dots or a time. Even's design guide suggests centring by padding with spaces. That does not work on the glasses.

To line things up, put each piece in its own text container and place the container where the words should start. For a time at the end of a list row, use a separate container, or put it first.

## Cutting text

1. Fit as many whole sentences as the box holds.
2. If the first sentence alone is too long, ask the model for a shorter one, once.
3. If it is still too long, drop it, and say so on the strip if it matters.
4. Never cut mid-word or mid-sentence. If one word is wider than the lens, leave it for the glasses to wrap.

Do this for every rewrite too, because a shorter-looking rewrite can still be wider.

## Before you show it

- Render the screen and look for wrapping, clipping, overlap and scroll bars.
- For a text change, render every screen that shows that text, not only the one you were thinking of.
- Look at the real glasses. The simulator wraps a little differently.
