# Design research before drawing

Read this for every design job before anything is drawn: a new product, a new
screen, a feature inside an existing product, a redesign, and a fix to a screen
the owner called ugly. It names the people and their critical journeys, the
kind of surface and its host, and the sources that fit that kind, then writes
`research.md`. The [intake card](product-intent.md#the-intake-card), the
design questions, the drawn options, the design-prototyper's brief and the
experience review all read that file.

In the design sessions of September to December 2026, the first round was
rejected in nearly every case, and in 8 of 12 the turn came only when the owner
named a reference app. One agent applied a StyleRef look, chosen for product
launch videos, to a film of a product that runs inside Telegram. The skills
were loaded in most of those sessions; the brief they ran on held no people, no
journeys, no reference and not the last approved version.

Contents:

- [When it runs](#when-it-runs)
- [1. People and critical journeys](#1-people-and-critical-journeys)
- [2. Kind of surface, host and sources](#2-kind-of-surface-host-and-sources)
- [3. Write research.md](#3-write-researchmd)
- [4. A source that cannot be reached](#4-a-source-that-cannot-be-reached)
- [What research.md feeds](#what-researchmd-feeds)

## When it runs

| Work | Research |
|---|---|
| New product, new main screen, overhaul, redesign | All of it |
| Feature inside an existing product | All of it, shorter: the product's own design system settles the components and the look, so the options are layouts |
| Fix to a screen whose look or layout the owner rejected | All of it, with references found before any frame is drawn |
| A change of words only, a typo, one misaligned control | No research file. Keep the design exactly as it is |

When it is unclear whether a stage applies, run it. Research also runs when the
owner's request says to go ahead; only the wait for the owner's reply changes.

## 1. People and critical journeys

Name each person who uses the surface and the three to five critical journeys
that must work without anyone teaching them. For a learning harness: start a
lesson, get unstuck in the middle of a lesson, and come back the next day and
continue.

- Take the people from the product's [people record](people.md) when one
  exists, and the critical journeys from its `discovery.md` and
  `first-contact.md`: the jobs people most often try to get done, and what
  they expect and try first when they arrive. Each `[P1]` entry names the
  card it comes from and the record's version in the form
  `card <n>, people v<N>`, for example
  `[P1] First-time team lead (card 2, people v3)`. The apps the cards name
  as what people use today, or as what the product reminds them of, are the
  first candidates for the benchmarks in part 4 and the familiar patterns in
  part 8. For a new product, a new kind of system, an overhaul or a new main
  surface with no record, gather it first. When the gather found too few voices and wrote no
  cards, take the people from the journey map, marked `assumed`, and say in
  `research.md` that the cards are missing.
- Otherwise take the people and journeys from the product's
  [journey map](journey-map.md) when one exists. Otherwise draft only the
  phases the work touches and mark each line `assumed`.
- Organise everything after this by journey. The scripted journeys that run
  before the owner sees anything test these journeys, never a generic first
  visit, main task and next day.
- When the owner corrects a person or a journey on the intake card, run parts
  1 to 3 again before any option is drawn. Never reuse research written for a
  different person.

## 2. Kind of surface, host and sources

Name what kind of thing the surface is and where it runs. The kind decides who
sets the look and where research starts. Write the kind, the host and the
reason in `research.md`, with the sources you ruled out.

The table holds examples, not a closed list. For a kind it does not name, apply
the same test: who sets the look, and which sources show how this kind of
surface is normally built.

| Kind of surface | What sets the look | Research comes first from |
|---|---|---|
| A harness or agent workspace (chat, tool calls, side panels, a Claude Code mod) | The host and the conventions of agent interfaces | UI kits built for agent interfaces (for example Vercel AI Elements), the host's own extension kit, and the leading agent products (Claude, ChatGPT, Cursor) |
| An MCP app (screens inside Claude or ChatGPT) | The host's app guidelines | The MCP Apps specification and its component kits, the OpenAI Apps SDK guidelines, apps already in those directories |
| A bot or app inside a messenger (Telegram, WhatsApp) | The messenger's own interface | Real captures of the messenger today, its bot and mini-app guidelines |
| A phone app or web product | The platform and the category | Apple and Material guidelines, the standard web component library (for example shadcn/ui on Radix), Mobbin, the category's best apps |
| A dashboard | The reader's decision | build-dashboard's gallery and chart libraries |
| A signed-out page, brand piece or poster, where the look is free | Mood and audience | StyleRef, references the owner named, the owner's saved links |
| A film or video of a product | The product's real screens | Captures of the real product in a real frame, the owner's saved links to films they like |

StyleRef sets the look only where the look is free. On a surface whose host
sets the look, StyleRef may supply only the brand touches that host allows,
such as a colour or a logo treatment, and never the layout or the components.
When the kind is unclear, put it at the top of the intake card as a question
with your recommended kind.

## 3. Write research.md

Write `research.md` in the design package folder of the version being drafted,
`.engineering/super-outer/design/<surface>/v<N>/research.md`. When no package
is required, as for a screen fix, the same folder holds it beside the before
and after frames. For a feature inside an existing product, keep parts 5 and 7
short, because the product's own design system settles the components and the
look; the people, the journeys and the benchmarks stay in full.

Write it in the format super-design's journeys check reads, so the same file
passes in both kits. Give each part a `## ` heading with exactly these names:
`Audience, purpose and host`, `People and critical journeys`, `Kind of
surface`, `Benchmarks`, `Component library`, `The owner's references`,
`Looks`, `Familiar first`, `Recommendation` and `Sources not reached`.
`Kind of surface`, `People and critical journeys` and `Recommendation` are
required. Write each entry as a list item that starts with an id in square
brackets: `[P1]` a person, `[J1]` a journey (three to five of them), `[B1]` a
benchmark, `[C1]` a component library, `[R1]` one of the owner's references,
`[L1]` a look, `[F1]` a difference from the familiar pattern. Write these
parts in this order:

1. **Audience, purpose and host.** Who uses it and in what situation, what
   they come to do, what the product needs from them, and the host's limits.
2. **People and critical journeys,** from part 1.
3. **Kind of surface and sources,** from part 2, with the reason and the
   sources ruled out.
4. **Benchmarks per journey.** Three to five products that do this job for
   this audience on this host, captured today at each critical journey: Mobbin
   when its connector is callable, the products themselves, and the
   `super-outer:benchmark-researcher` agent. Outside queries name the kind of
   product, never this product. Write down the pattern the benchmarks share as
   the standard for this kind of product.
5. **Component library.** The established library for this kind of surface,
   and a runner-up, each checked against its current documentation that day,
   with the date and the page. This is a recommendation you make; never ask
   the owner to choose a library.
6. **The owner's own references.** A search of the owner's saved links on the
   topic (a collection such as Raindrop, when its connector is callable), the
   owner's recorded taste notes, this product's past rulings, and the last
   version the owner approved. Look up the last approved version in this
   order: the intent record, the product's `decisions.md` when it keeps one,
   and the design package; earlier versions of the page or artifact and their
   git history; the taste store; then a search of this project's past
   sessions for the owner's approval words
   ("approved", "looks good", "this works", "finalized"). When nothing was
   approved, write "nothing approved yet".
7. **Looks,** from the sources part 2 chose. StyleRef appears here only where
   the look is free.
8. **Familiar first, with a small difference.** Start from patterns people
   already know and change only what this product needs, so the result feels
   new and needs next to no learning. List each part
   that differs from the familiar pattern as an `[F1]` entry with three
   labelled parts: `Familiar:` the pattern it starts from, `Changes:` what
   changes, and `Why:` why this product needs it. A part with no familiar pattern behind it is an invented interaction
   and is not drawn unless the owner asks for one. Copying a benchmark without
   the product's own difference is the opposite failure: in October 2026 an
   agent told to look at one app reproduced it, and the owner rejected the
   result as a copy.
9. **The recommendation as a chain of reasons,** one list item per link,
   each citing the ids it rests on. For a learning harness:
   - People learning a skill inside Claude Code, in short sessions between
     work, need to see progress and pick up where they stopped [P1] [J1] [J3].
   - Coursera, Duolingo and NotebookLM all use a progress rail with one next
     action [B1] [B2] [B3].
   - This is a harness, so its parts come from the kits built for agent
     interfaces and from Claude Code's own extension surface, and it follows
     how Claude and Cursor lay out a chat beside a working panel [C1] [B4].
   - The host already supplies the chat, so the harness adds a progress panel
     beside it [F1].

   A recommendation without the chain is not shown to the owner.
10. **Sources not reached,** one line each, as part 4 below describes.

## 4. A source that cannot be reached

When a source cannot be reached, because a connector is missing, signed out or
blocked by the project's settings, write one line in `research.md` naming it
and continue with the rest. The intake card repeats that line, so the gap is
visible to the owner. Never stop the work for a missing source, and never
present research as complete when a source was skipped.

## What research.md feeds

- **The [intake card](product-intent.md#the-intake-card):** its lines on
  people, journeys, kind of surface, host and the apps it should feel like come
  from this file, with captured screens of the benchmarks.
- **Drawn options:** each option's recommendation names the entry it rests on
  ([plain-English questions](plain-english-questions.md#reasons-for-recommendations)).
- **The design-prototyper:** every brief carries the path of `research.md`,
  and the prototyper draws only from its sources
  ([design package](design-package.md#research-travels-with-the-package)).
- **The checks before the owner sees anything:** a reviewer who drew nothing
  asks whether someone who used the benchmark apps could get through each
  critical journey without being taught, and whether any part comes from a
  source part 2 ruled out.
