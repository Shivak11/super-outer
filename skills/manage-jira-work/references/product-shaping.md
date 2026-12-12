# From an idea to useful work

## Understand the intended change

Start with context already supplied. Ask only missing questions that affect the work, in plain language: who struggles today, what should become possible, what success looks like, or what belongs in the first release. Usually one to three questions are enough. A capture request does not need an interview. Do not make a nontechnical PM choose databases, frameworks or message queues.

Express the product brief as user, problem, desired outcome, success signal, scope and exclusions. Unknown measurements remain unknown. Keep evidence separate from assumptions. A suggested implementation is a hypothesis, even when it came from the owner.

## Walk the user's journey

Describe the smallest useful end-to-end experience. Include entry and prerequisites, the important action, feedback, completion and a later return. Include interruptions, empty/error states, permission boundaries or recovery only where they change the experience. Consider affected supporting roles such as a teacher or operator when relevant.

| Moment | Person's goal/action | Expected visible result | Failure or recovery | First release or later |
|---|---|---|---|---|
| Relevant journey step | Plain language | Observable behavior | Relevant exception | Scope decision |

Walk a real task across the rows. Check that a person can finish it and return later without a missing handoff. Do not produce a customer-acquisition funnel when the request concerns a feature inside a product. Keep the map proportional to the change.

## Slice by usable outcomes

Use one issue for a small outcome. Use an Epic only for an outcome large enough to need separately trackable stories or releases. Stories should deliver an understandable part of the journey, including the minimum UI, backend and data work needed for that behavior. Do not default to separate frontend, backend and database stories.

Separate technical enablers when they have a genuine owner, dependency or verification gate; link them to the outcome they enable. Keep inseparable implementation steps as a checklist. Multiple repositories do not automatically require multiple product stories, but their required changes must all be tracked before closure. Record real sequencing; do not promise every story can run independently.

Give each story a reason to exist, observable acceptance criteria and scope exclusions where confusion is likely. Acceptance describes behavior and relevant quality constraints, not a favoured algorithm. Use Given/When/Then only when it clarifies a scenario. Include one meaningful failure or recovery case when applicable. Do not invent a fixed quota of stories or criteria.

## Prepare the developer conversation

Inspect actual repository documentation, configuration and code when available. Name verified interfaces, dependencies and constraints with their evidence. Treat paths, component choices and architecture ideas as suggestions unless a real maintained contract requires them. When access is absent, write a technical discovery question; do not fabricate an endpoint, schema or estimate.

The developer validates feasibility, chooses the approach and records useful trade-offs. The PM owns the outcome and scope. Technical research may alter the proposed breakdown; keep the approved outcome traceable through that change. If the owner supplied a complete plan, use it as context rather than repeating an interview, but retain this distinction between product requirements and implementation suggestions.

Show a compact proposed hierarchy with outcomes, known dependencies, acceptance and unresolved decisions before bulk creation. Existing authorization may cover creation: ask only when a genuinely unresolved product choice changes what would be created. Search and reuse existing work through the continuity procedure. Read back the complete hierarchy after writing.
