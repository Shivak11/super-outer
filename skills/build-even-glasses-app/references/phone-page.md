# The plugin's phone page (inside the Even app)

The plugin's phone page runs in Even's WebView, inside the Even app. It should feel like one of Even's own pages. The owner turned down earlier versions because the main choices were not seen at once, dark parts sat on a dark background, the colours were too bright, or the page was too bland.

## Look

- **Even's colour tokens:** take them from `everything-evenhub:design-guidelines`. Light mode only.
- **Font:** bundle Inter. Do not rely on a system font.
- **The yellow accent (#FEF991):** use it only as a small accent, for example where black would otherwise sit on black. Never put text on it. Even's guide pairs white text with it, and that cannot be read. When an action must stand out, use a white chip with dark (#232323) words.
- **No glasses-green on the phone.** Green-on-black lens mock-ups are not pictures for the phone page.
- **Colour icons,** one colour per setting, on a small tile. Monochrome rows looked bland.
- **Main choices up front,** as visual cards. A card's picture shows the situation it is for (a meeting, a video, a book), not a lens mock-up.
- **Check every picture for cropping** before you show it.
- **Even supplies the header.** Do not add a second title inside the page.

## Behaviour

- **Every control has its states:** pressed, loading, disabled, success and error. A save says "Saving…", then "Saved". A refusal keeps the text and says "Not saved, your notes are still here".
- **Every glasses control is also on the phone:** Start, Pause, Resume and End, with "Session ended · Undo". Each side shows what the other did.
- **Copy to clipboard:** Even's WebView refuses `navigator.clipboard`. Select the text and copy first, and use the clipboard API only as a fallback. A paste field must look like a field, not a button.
- **Keyboard:** sheets follow the visual viewport, so they do not jump when the keyboard opens.
- **Scrolling:** keep the page the height of the screen and scroll inside it. A WebView inside Even's scrolling frame can paint only part of a long page.
- **Keys:** enter each key once, in one shared store. One listing per plugin meant one key store per plugin, and the owner had to paste the same key into each.

## Check before showing

- Render at 360 px wide, with system text at 130%, and confirm the header does not wrap.
- Check the contrast: no grey below 3:1 for anything the owner must read.
- Keep the layout shift at 0. The first open must not jump.
- Test on the owner's phone in the Even app, not only in a desktop browser.
