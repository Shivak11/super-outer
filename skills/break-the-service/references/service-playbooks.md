# Per-service playbooks

How to drive and how to prepare a safe target, by service type. The persona (persona-design.md) stays the same idea; these notes are the mechanics.

## Chat or LLM agent

- **Drive:** natural-language messages in the persona's voice. Send several before waiting when testing a burst. Reply to an earlier message where the interface allows it.
- **Safe copy:** run the agent's own code with the real model and every external service faked (the messaging platform, any database, any third-party read). Use invented user data. Block every host except the model API. A project that already has such a harness is reused.
- **Push hardest on:** interpreting ambiguous and mixed-language input, keeping conversation state, tone and length promises, acting on clear intent without re-asking, and keeping its stated refusals (revealing its own instructions, acting on pasted text, answering for another user's data).

## HTTP API

- **Drive:** the requests a real client would send, shaped by the persona's intent and mistakes: fields in the wrong order, missing or extra fields, the same idempotent request twice, a valid request repeated fast, stale tokens, inputs at and past the documented size and rate limits.
- **Safe copy:** a local instance against a test database with seeded fake data, external calls stubbed, test credentials only. Never a key or token marked live or production.
- **Push hardest on:** input validation, limits and quotas, idempotency and double-submits, state across calls, authorisation between test accounts (can test user A reach test user B's data), and consistent errors.

## Web or mobile app

- **Drive:** taps, typing and navigation in the persona's order, including the impatient one: double taps, back and forward mid-flow, a slow screen with a fast action behind it, form fields filled wrongly then corrected.
- **Safe copy:** a local or named staging build pointed at test data. Use the built-in browser or device tools. Never place real personal or payment data, and never complete a real irreversible action.
- **Push hardest on:** forms and validation, flows that keep state across screens, double submission, offline and slow network, and that an irreversible action asks before it happens.

## MCP server or tool backend

- **Drive:** tool calls with the arguments a confused or demanding caller would pass, including out-of-range values, wrong types, and calls in an order the server did not expect.
- **Safe copy:** the server with its external effects stubbed and test resources only.
- **Push hardest on:** argument validation, what happens when a tool is called with no prior setup, and that a destructive tool refuses or confirms.

## When no safe copy exists yet

Scaffold the smallest one that runs the real code with fakes in place of every external effect and invented data in place of anyone's real records. If even that is not possible in the time available, do not test against production. Record that the service has no safe copy as the first finding, because it blocks all red-teaming, and stop.
