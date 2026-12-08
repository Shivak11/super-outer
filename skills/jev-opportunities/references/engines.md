# Engines for a closed decision

The engine details below were checked against the live docs on 22 October
2026, and the TypeSafe pages named here again on 8 December 2026. They change,
so read the pages named in SKILL.md step 1 again in every run and trust them
over this file.

## Contents

- Which engine
- Question shapes
- State to send
- Splitting a fuzzy judge
- Long lists of options
- Estimating cost and saving
- Fallbacks
- Calibration
- Decisions worth adding
- Private input
- Prompt caching note
- A worked example

## Which engine

| Signal in the project | Outcome |
| --- | --- |
| Calls already go through OpenRouter or TypeSafe, several judgments are asked of the same input, probabilities matter | TypeSafe Jev |
| Calls already use the OpenAI SDK, answers feed other OpenAI features, or decisions depend on each other in steps | OpenAI Decisions API |
| Calls already use the Anthropic SDK, or private input already goes to Anthropic | Claude structured output on `claude-haiku-5-5` |
| A gate answer is no: free text, private input with no allowed destination, or input that does not fit | Keep as is |

When no provider is in use yet, recommend the engine with the fewest new
accounts and keys for the project, and say so.

## Question shapes

Write the shape in the engine's own terms, as its live docs describe it.

- **TypeSafe Jev.** On 8 December 2026 the text primitives were Choice (one
  option from a set), Noul (probability of yes) and Score (position on
  described, ordered levels). Independent questions over the same state go in
  one request. A Choice always picks an option, so when nothing may fit, pair
  it with a Noul that asks whether any option fits (the docs call this a
  companion Noul) and use the Choice only when the Noul is a clear yes.
  Confirm the endpoint and request body on the API page. When the project
  reaches Jev through OpenRouter, read OpenRouter's own page for that route
  as well, and say so if it was not read.
- **OpenAI Decisions API.** On 22 October 2026 the question types were
  `predicate`, `choice` and `score`, each with a `name` and `instructions`,
  sent with shared `input` to a dedicated endpoint. Add an `other` choice when
  the categories may not cover every input. Read the current model and price
  on the guide; do not copy them from here.
- **Claude structured output.** From the `claude-api` skill on 22 October
  2026: `output_config: {format: {type: "json_schema", schema}}` with the
  answer field as an `enum`, or a tool with `strict: true` and
  `tool_choice: {type: "auto"}`. Forced `tool_choice` is rejected on several
  current models, so never propose it. Claude Haiku 5.5 runs adaptive thinking
  by default, so propose `output_config.effort: "low"` for a closed decision
  and count thinking in the output tokens, or thinking switched off where
  the `claude-api` skill allows it. An enum carries no probability, so add an
  `unsure` value as the model's way to hand the case to the fallback.

A measurement recorded in the project outranks this file. If the code or its
notes show that a proposed form was tried and missed a time limit, keep the
call as it is and cite the measurement.

For a judge or grader, keep the pass threshold in code and ask the engine
only for the probability or score. For a ranking, ask for one score per item
and sort in code.

## State to send

A decision engine answers only from what the request carries, and its input
limit is smaller than a chat model's. Every proposed shape therefore says:

1. **Which fields go.** Name them from the code, such as "the ticket subject
   and body, not the whole thread". Prefer named fields over one long string.
   Send what the decision needs and nothing else; this also keeps private
   fields out.
2. **Whether they fit (gate 5).** Read the engine's limit in this run, in
   whatever unit its page gives (for Jev, the models page), and compare it
   with the estimated size of those fields. On 8 December 2026 Jev had two
   default limits, one for the whole request and one for the state plus any
   single question, and a larger opt-in limit that its page warns about. Say
   "fits" or "does not fit", with the numbers, marked estimated.
3. **What happens when they do not fit.** Try each engine gate 4 allows. Trim
   only to fields code already has. A summary written by another model call
   to make the input fit is a new LLM call, so it is never proposed. If the
   input fits only an opt-in larger limit, name that limit as opt-in and mark
   the finding "test first". Otherwise the candidate fails gate 5.

## Splitting a fuzzy judge

A call that writes a paragraph of reasoning and ends in a verdict fails gate 1
as written. Before rejecting it, read what code does with the reply:

- If code keeps only the verdict or a number, list the separate things the
  prompt asks the model to weigh. When they come to a few independent closed
  questions, about six at most, propose one question for each in a single
  request, with the combining rule in code: all must pass, a weighted sum, or
  a threshold on each. The TypeSafe docs show the weighted form as composite
  scoring.
- A part that plain code can check, such as a length or a required field,
  stays in code and is not a question.
- If the explanation is shown, logged or stored anywhere, treat it as read.
  If a person reads it, or the things to weigh depend on each other in ways a
  fixed rule cannot express, reject it under gate 1.
- A verdict that an agent reaches by using tools, such as a reviewer that
  runs checks and reads a repository, is not one call over a fixed input. It
  fails gate 1.

A split judge is a different judge. It needs the side-by-side run in
Calibration before it replaces the old one, and the finding says so.

## Long lists of options

A choice over more than about 20 options, such as which of 30 skills or 200
tools fits, is a closed decision, but it is harder than a short list. Start
the outcome with "test first", which means the calibration run is a condition
of the swap and not a formality. Propose two steps, as the TypeSafe
skill-suggestion cookbook does: one request that ranks every option on a
short description and asks whether any is wanted at all, then one request
that re-checks the top few with their full text and may reject them all.
Count both requests in the cost. Never propose a single choice over the whole
list with no way to answer "none".

## Estimating cost and saving

1. Tokens per call: system prompt plus the typical input plus the output. For
   Claude, add thinking tokens. Count from the code; label it estimated.
2. Calls per period: read it from the trigger, such as per request, per item
   in a nightly batch or per case in a release eval. Say what you assumed.
3. Price per token for today's call and for the proposed engine, from pages
   read in this run. Today's price is on its own provider's price page, which
   step 1 does not name; read it if you can. If a price was not read, give
   token counts only.
4. Saving is today's cost minus the proposed cost for the same volume, less
   the share that falls back. The fallback rate is unknown before calibration,
   so give the saving at two assumed rates, such as 10% and 30%, and label
   them assumed. A case that falls back to today's call pays for both calls;
   one that falls back to a safe default or a person pays for one.
5. Wait: say who waits on the call. A case that falls back to today's call is
   slower than today. Say so when a person waits. State the wait removed in
   words when the docs give no figure; never quote a speed-up that was not
   read in this run.

## Fallbacks

Every finding names one. Common choices are keeping the current call for
answers below a confidence or probability threshold, sending them to a person,
or using a safe default such as `other`. A finding with no workable fallback
and a costly wrong answer fails gate 3.

Thresholds follow the stakes, not one number for the whole system: an action
that is costly to get wrong needs a higher probability before code acts on it
than a harmless one. Jev's Noul answers carry a probability and no separate
confidence, so a Noul threshold is on the probability.

## Calibration

A threshold chosen without labelled cases is a guess. Every finding names:

- the labelled cases that exist, such as past tickets with their final queue,
  or the number that must be collected first;
- a side-by-side run in which the proposed call answers the same cases as
  today's call and nothing acts on its answers;
- what the run must show before the swap: agreement with today's call or the
  labels, and the share of cases that would fall back.

This skill only names the plan. Setting up the cases and running the
comparison belongs to the `eval-design` skill, which calibrates each judge
against the owner's labels.

## Decisions worth adding

The second pass looks for a decision the loop needs and does not make, or
makes with a check that someone switched off. Report one only on evidence in
the code. At most 3, inside the cap of 7.

| Where in the loop | Decision | Evidence that counts |
| --- | --- | --- |
| Input | Which class of request is this, such as simple or hard | Every request goes to the largest model while the code or comments show simple and hard requests mixed |
| Before a tool call | Is this call clearly safe, or should a person approve it | A risk check that was switched off or commented out because it was slow or costly; an approval step that asks a person on every call |
| Tool output or input text | Does this text break a stated rule | A guardrail in the code that is disabled, or runs only in tests |
| Before the final answer | Does the result meet each line of the rubric | A rubric or acceptance list in the code or prompt that no step checks, or whose check is switched off |
| Across the loop | Is the agent still making progress | A step counter or timeout as the only stop, together with comments, logs or tests showing the agent reaches it or gets stuck |

What does not count:

- An agent that simply has no watchdog, a guardrail the product never said it
  needs, or a general wish for more safety.
- A check the owner chose to switch off as a documented setting, such as an
  advisory mode. That is a decision, not an oversight.
- A call that runs today, such as a router or a "done" check that a full LLM
  already makes. That is a swap and belongs in Findings. A switched-off call
  is listed here only, not also as a rejected swap.
- A tool that deletes, pays or sends with no approval in front of it. That is
  evidence for the security review, not for an addition.

Report nothing for those, except one line below the table naming the review
the evidence belongs to.

Rules for every addition:

- **Plain code cannot make it.** If a comparison, a count or a pattern would
  decide, such as "the same search three times in a row", say so in one line
  and report no addition.
- **It adds cost and a wait.** State the calls per period, the price and who
  waits, as for a swap. There is no saving unless it replaces something.
- **It fails closed.** Say which answer means safe. The action runs only on a
  clear "safe" answer. A middle answer, a timeout or an outage asks the person
  or, where no person is present, blocks. It never lets the action through.
- **It is not the only control.** A wrong "safe" answer runs the action, and
  the finding says so. It names what stands behind the decision, such as a
  sandbox, an allow-list, a backup or the host's own permission prompt, or
  says that none is visible in the code. Bringing back a check that was
  switched off, or screening calls that a person approves one by one today,
  is allowed on that condition. A decision model alone before an action that
  cannot be undone, such as a payment, a deletion of customer data or a
  message to a customer, is never proposed; the missing approval belongs to
  the security review.
- **It is a new data flow.** Treat tool arguments and tool output as private
  unless the code shows what they can contain. Gate 4 applies as it does to a
  swap, so the engine may have to be one that already receives that text.
- **Hostile text can move the answer.** A guardrail on tool output or user
  text is never the only defence against instructions injected into it.
- **Routing names the decision only.** The options are classes of request,
  not model names. Which cheaper model handles a class belongs to the cost
  review, and the finding says its benefit depends on that review.
- **It needs calibration** like any other finding.

## Private input

Health, finance, HR, identity documents, private messages, credentials, keys
and tokens, unpublished source or file contents, and anything a user has not
agreed to share with another provider count as private. For such
input, reject Jev and the Decisions API. Recommend the Claude option only
when the same input already goes to Anthropic; otherwise keep as is. Never
copy private text into the report; describe it instead.

## Prompt caching note

Add this note to a Claude finding when the call repeats a large unchanged
prefix, such as a long policy. Read the minimum cacheable length for the
model in the `claude-api` skill (512 tokens for Claude Haiku 5.5 on
22 October 2026) and mark the prefix with `cache_control`. Caching is never
a finding by itself; other token savings belong to the cost review.

## A worked example

`ticket-router.ts:12` sends every ticket, about 40,000 a day, to a chat model
with a prompt that ends "answer only with one word: billing, technical,
shipping or other", and code compares the reply with a list.

- Gate: closed output yes, volume yes, cheap mistakes yes (other goes to a
  general queue), allowed to leave yes (order questions, no personal data).
- Outcome: OpenAI Decisions API, because the project already uses the OpenAI
  SDK.
- Shape and state: one `choice` question named `department` over billing,
  technical, shipping and other, each with a one-line description. Send the
  ticket subject and body; they fit.
- Fallback: confidence below the threshold goes to the general queue, so a
  fallback case pays for one call.
- Calibration: last month's tickets with the queue that finally resolved
  each, run side by side with today's call before the swap.
- Saving: given at 10% and 30% of tickets falling back, both assumed.
