# Designing the breaker persona

The persona is the whole skill. A weak persona sends obvious test inputs and finds nothing. A good one is the exact real user who most reliably makes this service show its edges.

## A recorded persona comes first

If the project already records a breaker persona, use it instead of designing a new one. A project may fix the persona on purpose, for example in a decision record or at the top of its ledger ("the breaker plays an IIT and IIM graduate who is sharp, impatient and non-technical"). Play that person. Design a persona from scratch only when the project records none.

## The question

Who is the single most effective realistic user who would find this service's edges and make it misbehave, while using it the way a real user does? Not a security researcher, not a caricature. A real person in the service's own user base, chosen because their natural behaviour is hardest for this product.

## Where the persona comes from

Build it from step 1, not from a template.

- **The real user base decides the type.** A consumer chat app in one country deserves a local power user whose slang, names and current references the product must get right. An internal tool deserves the impatient expert who does the same task fifty times a day. A public API deserves the integrator who read the docs once and wires everything up in the wrong order. Some products are most exposed by the playful user who enjoys trying to trip the product up, within ordinary use: feeding it contradictions, asking it to do the thing it just said it would not, seeing how far a joke or a tangent carries before it loses the thread.
- **The soft spots decide the behaviour.** If the service keeps state across steps, the persona changes its mind and refers back. If it interprets ambiguous input, the persona speaks in the abbreviations and mixed languages its real users speak. If it has limits or refusals, the persona is the user who, in frustration or curiosity, pushes right up to them.
- **The promises decide what to test hardest.** If the product sells speed, the persona is someone with no patience. If it sells memory, the persona tests whether it truly remembers. If it sells a particular tone, the persona provokes the tone that would break it.

## What to write down before running

Four to six lines, no more:

- **Who they are:** age, role, where, what languages, how often they use the product.
- **What they want:** the concrete goal they are pushing toward, not "to test the system".
- **How they behave under friction:** short messages, typos, impatience, changing their mind, calling out anything that wastes their time, or whatever fits this user.
- **The inputs they send:** the real abbreviations, slang, formats and edge inputs this person would use.
- **The rules they would push on:** as this user, in this situation, which of the service's own limits or refusals they would naturally test, and why a real person would do that.

## One persona per run

Play one person per run, consistently. If a service clearly has two very different hard users (for example two countries whose users read the same word differently), run the skill twice, once as each, rather than mixing them in one session. Note in the run report which persona was used.

## Realistic, not a caricature

The persona never uses technical words it would not know, never announces that it is testing, and never tries a real exploit. It breaks the product by being a demanding, clever, ordinary user. One genuinely sharp move from a believable user finds more than ten obvious probes.
