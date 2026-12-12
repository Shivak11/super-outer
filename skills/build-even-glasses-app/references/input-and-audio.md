# Input and the microphone

## Gestures

- Read `eventType ?? CLICK`, because an undefined event type means a click (Even's `handle-input` skill says this too).
- **Sound is not a touch.** An `audioEvent` arrives through the same handler. Return on it before any gesture logic. Otherwise speech wakes the lens as if the wearer had tapped.
- Even's list sends **no event on a swipe**, so a pick timed from a swipe can take the wrong row. If the choice matters, draw the list as text rows with your own marker and move the marker yourself.
- Guard against double handling. A double tap once un-kept two cues, and a second quick tap cancelled listening.
- The owner does not use the ring and should never need to touch the glasses (SKILL.md rule 3). Gestures are a convenience, never the only way.

## Head movement

If you use the motion sensor:

- Calibrate "ahead" and "up" once from the phone, because Even does not document the axes.
- Only a quick look up and back (within about 3 s) counts. Holding the head up does nothing.
- A small movement must not trigger it. Before the fix, it woke 32 times in 35 minutes.
- Pause the sensor while pictures are being sent. With it running, pictures slowed from under 1 s to over 4 s.

## The microphone

- Open it through one gate (one function, such as `openMic`) and nowhere else.
- On close or Pause, ask the glasses to stop the mic and retry until they confirm.
- Do not trust `speakerRole`. Even labelled the owner's own reading as "other" 97% of the time.
- Expect gaps during a background handover (see lifecycle.md). Mark them, and never invent the missing words.

## Speech to text

- Most speech models write Hindi in Devanagari even when asked for Latin letters, and the glasses cannot show Devanagari. Convert to Latin letters before the glasses.
- Keep the speech provider's cost and a monthly cap visible. When the cap is reached, the app says so instead of charging more.
