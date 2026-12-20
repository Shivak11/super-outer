# Decision kinds

Classify each decision, not an entire discipline.

## Invariant

A condition must hold: authorization boundaries, data integrity, accessible
semantics, truthful evidence, or safe rollback. Apply it and report the proof;
do not ask permission to be correct.

## Evidence-led trade-off

Several mechanisms are valid and measurable consequences differ. Research and
recommend a mechanism. Propose a router question only when product thresholds
such as acceptable latency, loss, cost, availability, or recovery time remain
unknown.

## Interpretive

The answer depends on the company's product character, user expectation,
content language, or interaction grammar. Inspect explicit and observed local
evidence first. Propose a question only when that evidence cannot resolve the
choice, and never import another company's taste.

Three interpretive choices on a design job always go to the owner: the look,
the reference app it should feel like, and the critical journeys. Inside an
existing product, its own design system sets the look, so the owner's question
is the layout. The router asks them after the
[design research](design-research.md), through the
[intake card](product-intent.md#the-intake-card) and drawn options, each with
a recommendation and its chain of reasons. Local evidence shapes that
recommendation, and the question is still asked. Benchmarks and references
inform the recommendation and never override the product's own character.

A module may return all three kinds in one review. No kind changes a module's
rank, because the twelve modules are peers.

## Confirming a recommended stack

Never ask the user to select frameworks, libraries, queues, caches, databases,
hosting or other mechanisms from scratch. Recommend the simplest safe
mechanism yourself and explain its trade-off plainly.

Confirming a recommended stack is the one stack decision that belongs to the
owner. After the [story walk](story-walk.md), show one recommended stack and
one runner-up. For each, say what it means for customers, the monthly cost at
the brief's scale and at ten times that scale, and how hard it would be to move
away later. The owner accepts the recommendation or picks the runner-up. Never
offer an open choice among tools. Record the answer, with its reason, in the
product brief's Stack section.

## Owner choices with a stated cost

"Upgrade now or later" and "pin now or migrate now" are the owner's choices.
Each side has a cost the owner pays: an upgrade takes work and can break
things now; waiting or pinning keeps today's version working and makes later
fixes harder. State the cost of each side, recommend one, and ask. Never
assume the answer, and never read a general go-ahead as an answer to a
question the owner was not shown.

Show the row before recording it. The [tool check](tool-check.md) keeps what
the owner saw and said, and both reach it on stdin:

```bash
super-outer tool-check shown <<'JSON'
{"rows": [
  {"label": "Expo: pin now or migrate now",
   "ids": ["upgrade:expo:54-to-55"],
   "fingerprints": {"upgrade:expo:54-to-55": "3f9a1c0e5b7d2a46"},
   "kind": "choice", "options": ["migrate now", "pin now"],
   "recommended": "pin now"}
]}
JSON
super-outer tool-check answer --row "Expo: pin now or migrate now" <<'REPLY'
pin for now
REPLY
```

The command reads the answer from the owner's words. A bare "yes" to a
choice records nothing; ask which option the owner means. What is stored is
caller-supplied, since the command cannot see the conversation.
