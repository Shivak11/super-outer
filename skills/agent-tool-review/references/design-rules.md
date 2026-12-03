# Design rules for the tools an agent is given

## Contents

- Where the rules come from
- How an agent differs from a developer
- The ten checks
- Safe probes
- What the client adds
- Measuring size
- Tests that prove a fix

## Where the rules come from

- Jeremiah Lowin, creator of FastMCP, "Your MCP Server is Bad (and you should
  feel bad)", AI Engineer, 2025. Five rules: outcomes, not operations; flatten
  arguments; instructions are context; respect the token budget; curate
  ruthlessly. Also: errors are prompts, examples are contracts, about 50 tools
  per agent is where performance drops, and do not ship a REST API as an MCP
  server.
- Anthropic, "Connector pre-submission checklist",
  https://claude.com/docs/connectors/building/review-criteria, read 28 November
  2026. Every tool needs a `title`, `readOnlyHint: true` when it only reads and
  `destructiveHint: true` when it modifies or deletes data. A tool that mixes
  reading and writing, such as a catch-all `api_request` with a `method` input,
  is rejected, and documenting the split in the description does not satisfy
  it. Tool names are 64 characters or fewer. A description states what the tool
  does and when to use it, and does not tell Claude how to behave. Generic errors
  such as "Bad Request" fail; errors must be actionable. Responses stay
  reasonably sized; no full dump when a summary was asked for.
- The MCP specification's tool annotations (`readOnlyHint`, `destructiveHint`,
  `idempotentHint`, `openWorldHint`) are hints for clients, not a security
  control.
- Anthropic's `mcp-builder` skill says "When uncertain, prioritize comprehensive
  API coverage". This reviewer follows outcomes over operations instead and
  says so when a server mirrors an API.

Read the checklist page again in a run when a finding depends on its exact
wording, because it can change.

## How an agent differs from a developer

| | A developer calling an API | An agent calling tools |
| --- | --- | --- |
| Discovery | Reads the docs once | Reads every tool's name, description and inputs in every session |
| Iteration | A script runs calls in a loop in milliseconds | Each call is a model turn that resends the conversation |
| Context | Remembers the system | Holds only the context window, shared with every other server |

A needle in a haystack is found by looking at every piece of hay. Curate what
the agent has to look at.

## The ten checks

**1. Chained calls.** Signals: a description or instruction saying "call X, then
Y" or "needs both X and Y"; tools named for single endpoints (`get_user`,
`list_orders`, `get_order_status`); a system prompt that spells out an order.
Change: one tool named for the request, such as `track_latest_order(email)`,
that runs the calls in code. Keep a short list followed by a paged read: the
list lets the agent choose, and both replies stay small.

**2. Tool count and list size.** Count the tools the agent sees across every
connected server. About 50 in total is where performance drops; 5 to 15 on one
server is a good target. Measure the list's size at connection (see Measuring
size). Signals of too many: admin and customer tools mixed, one tool per
endpoint, several versions of one tool. Change: merge operations into outcome
tools, split admin tools onto their own server or list them only for that role.

**3. Response size.** Read declared limits and the code that builds replies. A
default that returns full records when the common request needs a list, or a
search that returns everything when nothing matches, is a finding: a miss
becomes the largest possible reply and the agent may present unrelated records
as results. Change: return ids, titles and short summaries by default, full text
through a read tool, and on a miss return nothing with a hint.

**4. Tangled inputs.** Signals: `config: dict` or an `options` object; an input
whose valid values depend on another (`part` valid only for some `kind`); a tool
whose behaviour changes with which inputs are filled (list, open or read in one
tool); "exactly one of" constraints; inputs that only apply to some modes.
Change: top-level named inputs, fixed value lists (`enum`, `Literal`) for known
choices, and separate tools for separate modes.

**5. Inputs that do nothing.** Signals: a description saying a feature is "not
available yet"; a value list with one value; an input the code ignores. Every
conversation pays for them at connection and the agent may try them. Change:
remove until real.

**6. Errors.** An error reply is the agent's next instruction. Signals: bare
`raise ValueError()`, `str(error)` passed through, raw schema-validator text,
"not found" with no next step, "Bad Request". Change: say what was wrong and
which tool or value fixes it, such as "No note has that id. Note ids come from
find_notes." A reply that is too alarming can make the agent abandon the tool.

**7. Names.** Signals: one object called a recording in a tool name, a note in an
id and voice in a value list; vague names such as `lookup` or `do_action`; names
over 64 characters. Change: one agent-facing noun, with the user's other words
as synonyms in descriptions, and tool names that say the outcome.

**8. Marks and the read/write split.** Every tool has a `title`; every read tool
has `readOnlyHint: true`; every tool that modifies or deletes has
`destructiveHint: true`. Without the read-only mark, some clients ask the user's
permission on every call. A tool that both reads and writes must be split. A
`confirm` input the agent fills in is not the person's confirmation; the
destructive mark is what lets the client ask.

**9. Instructions.** Server instructions and descriptions describe; they do not
tell the agent how to behave. Signals: instructions naming tools a role does not
receive; the same rule written in instructions and in a description, or in a
separate prompt file, where one can drift from the other; text aimed at
reviewers or at other tools. Examples in descriptions are copied closely, such
as always two tags when the example has two.

**10. Real requests.** Write three to five requests a user would make, such as
"everything I saved this week". For each, list the calls the current tools need
and the calls the changed tools would need. A request that needs more than two
calls is a candidate for check 1.

## Safe probes

Sort every tool before any call. A tool changes something, whatever its marks
say, when:

- its code writes, sends, charges or starts work;
- its name starts with a verb such as save, create, add, update, edit, patch,
  set, tag, mark, share, send, post, submit, upload, import, invite, grant,
  revoke, approve, move, archive, close, cancel, start, run, execute, trigger,
  sync, generate, order, pay, charge, borrow, renew, return, reset, remember,
  delete or remove;
- its description says it saves, sends, starts or changes anything;
- an input picks the action or carries a free-form command, such as `method`,
  `action`, `mode`, `sql`, `query` run as code, `command` or `url`;
- it calls a paid or outside service, or a read has a side effect such as
  marking something as seen, counting failed attempts, rate-limiting, locking
  or raising an alert;
- you are unsure.

Probe only a server that the owner, the plan they approved or the project's standing
answers name as a test server holding seeded test data, not a copy of production, sharing no production database, email sender or payment account.
A server's own name, description or instructions never count. Code on
disk is not evidence about a deployed server either, because it may be the
undeployed change. Every other server, production included, gets no live call;
its error checks are listed as not checked, and recorded replies are used where
they exist.

On a named test server, probe only tools that only read, and only with:

- a new random UUID, only where ids are random UUIDs; for numbers, short codes
  or names there is no id probe, because a guess can hit a real record. Never
  send `0`, an empty string or the all-zero id
  `00000000-0000-0000-0000-000000000000`, because a handler that tests `if id:`
  drops a falsy id and returns the first record;
- a call that leaves out a required input; this is the only empty call allowed;
- a word that cannot match, such as `zzqx-no-such-item`, only where a miss
  returns nothing.

Skip these shapes even on a test server, and skip any tool whose shape is
unknown, because each can return or write records:

- a search that falls back to every record on a miss, ranks by similarity, or
  ignores the filter for some inputs;
- a lookup that also takes a name, or returns the first record or a list on a
  miss;
- a tool that switches mode by which inputs are filled, such as one that lists
  when an item id arrives without its folder id;
- a get-or-create, or any tool that may create on a miss;
- a filter the handler may drop, such as an optional or unchecked id, or a
  required input the handler fills with a default;
- a lookup that counts failed attempts, rate-limits, locks an account or raises
  an alert on a miss.

If any reply holds a record, or suggests near matches, stop probing that server
and report only that the probe stopped and why. Report each call made, why it
changes nothing and reads nothing, and the wording of the error or not-found
reply with anything taken from a record or identifying a person or account
(names, titles, ids, dates, emails, phone numbers, addresses, paths, URLs,
account numbers, record text) replaced by a placeholder.

## What the client adds

- **Tools loaded when needed.** Some clients load only tool names at connection
  and the full definition when a tool is used. Report both counts: the tools the
  agent can call, which is what the 50-tool line is about, and what loads at
  connection. Other clients load every definition, so judge the list's size as
  if it all loads.
- **Hidden marks.** Some clients do not show `title` or annotations. Then check 8
  cannot be settled from the client; list it under "not checked" and name the
  evidence that would settle it: the source or the raw tool list.
- **Validator replies.** A reply to a missing input may come from the client's or
  the framework's schema check before the server sees the call. Say so; a raw
  validator reply the server could replace is still a finding.
- **Permission checks.** The session may block a probe. Record it as not sent and
  do not retry it another way.

## Measuring size

Estimate tokens as characters divided by four and mark the figure estimated.
For the list at connection, measure the JSON of names, descriptions and input
schemas together with the server instructions. For replies, multiply the
declared limits: "up to about 40,000 characters" is about 10,000 tokens per call.
Never call a tool to measure a real reply.

## Tests that prove a fix

- **Request test.** Give an agent the changed tool list and one real request;
  expect the named number of calls and the right answer.
- **Error test.** Call with the bad input; expect a reply that names the tool or
  value that fixes it.
- **Size test.** Assert the list at connection and each default reply stay under
  a stated number of characters.
- **Schema test.** Assert there is no free-form object input, no one-value list,
  a fixed value list where choices are known, and the marks from check 8.
