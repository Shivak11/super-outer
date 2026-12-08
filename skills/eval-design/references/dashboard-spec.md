# The eval dashboard

## Contents

- What the page answers
- The order of the page
- House style
- Writing the copy
- Data and safety
- Building it

## What the page answers

The page tells the owner where the next eval should go. It opens with the
features: for each, which costly failure types and obligations have an eval,
how reliable each judge is, and what is still uncovered. Everything below
supports that answer.

## The order of the page

1. **Headline and one line under it.** The headline states the main finding,
   for example "Two of five features have no eval for their costliest failure".
   The line under it says what that means for the owner.
2. **Number row.** Four to six figures: evals live, judges calibrated, judges
   waiting, obligations covered, uncovered costly failures, judge spend this
   week. A figure that is a problem uses the warm colour.
3. **Features.** One card or row per feature: what it is for, its costly
   failure types and obligations, each marked covered or uncovered, and the
   reliability of each judge that covers it ("caught 41 of 45 failures, likely
   range 79 to 96%"). An uncovered costly failure is named in the warm colour.
4. **Next evals to build.** The first five across the whole product, from the
   ranking in the plan file.
5. **Failure ranking.** Failure types by count in the owner's words, with bars.
6. **Results over time.** Pass rate per eval by week. "Passed every time" or
   "passed at least once" is labelled per eval.
7. **Judge agreement.** For each judge and failure type: caught, passed, the
   ranges, and the counts of "not enough information" and unreadable replies,
   shown apart from the rates. A judge below the bar says "not yet calibrated"
   and what it still needs.
8. **Cost and speed.** Cost per successful task, tokens, tool calls, retries,
   timeouts, median wait and the slowest one in twenty.
9. **Judge spend.** Actual spend per week next to the estimate announced at setup.
10. **Gaps.** Anything the page cannot show and why, for example "app-opens per
    user per week live in the analytics database, not in the traces". A gap is
    named, never replaced by a made-up proxy.

## House style

When the dashboard method skill for this host is installed, follow it. Otherwise
use `assets/dashboard-template.html`:

- a light grey page, white cards, one blue accent;
- a warm colour only on problems;
- every chart headline is a finding, written as a sentence;
- one column on a phone;
- system fonts, numbers in tabular figures;
- no label above a headline, no tag line, no decorative icon.

## Writing the copy

Write as in a chat reply: plain, literal, connected sentences. A headline states
the finding. One line under it says what it means. Use the owner's own words for
failure types. Give every rate with its count and its range.

## Data and safety

- The page holds masked data only, produced by `scripts/sample-traces.mjs`.
- Every piece of text from a trace is HTML-escaped before it goes into the page,
  so a trace holding a script tag shows the tag as text. In the template, put
  data into the page only through the `esc()` helper or `textContent`; never
  build HTML from trace text by joining strings without it.
- The data sits in the page as JSON inside
  `<script type="application/json" id="data">`, with every `<` written as
  `\u003c`, so trace text cannot end the script block.
- The page loads nothing from the network.

## Building it

Write the data object to a JSON file first, with the same keys as the
template's sample data. Then run `node scripts/fill-dashboard.mjs --data <data.json>
--out .engineering/super-outer/evals/dashboard.html`, which writes the data into
the template safely. Save the page at that path, which the repository should
ignore, and tell the owner the one step to open it (the file path to open in a
browser). The local file is the finished result.
