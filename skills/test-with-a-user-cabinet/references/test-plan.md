# The test plan, written by a separate model before the cabinet

A cabinet tests what someone decided to test. When the agent that built the change also chooses the journeys, it tests the paths it already thought of. So before anyone is chosen, a model that did not build the change writes the plan: what people do with this product, how often, and what passing and failing look like. The cabinet's people are then given the journeys to cover.

This step came from the cabinet of a page-publishing project, 21 December 2026: a plan written by a separate model (twelve journeys, weighted by share of use) decided which of six testers covered which journeys, and the run found eleven defects, two of them major.

## Who writes it

- **By default, the other agent.** Run `super-outer consult --stdin` (Super-outer's gearbox) with purpose `plan` and a question that asks for the plan in the format below, naming the change, the product's main screens and the people record when there is one. The other agent works in its own copy of the project. Its answer is read from the answer file the consultation names, never from its last message, and comes back as the result's `answer`: save that text as the plan.
- **When the consultation does not come back ok** (the gearbox is off, the budget is spent, a sign-in or rate limit stops it), **or the owner wants one agent only**, a fresh subagent on a different model from the one that built the change (in Claude Code, Opus when Sonnet built it and the other way round; in Codex, another model or reasoning effort), given only the product, the change and this format, writing the plan to the file itself.
- **Never** the agent that built the change, and never one of the testers.
- **Before the run is planned.** Write the plan in the owner's session before `super-outer review plan` sends the cabinet anywhere. When the run goes to the other agent, that agent cannot start a consultation of its own; its brief names the saved plan and it uses that.

Whoever writes it, the result is saved as `.engineering/super-outer/cabinet/test-plan.md` and read from that file. A run of `codex exec` or `claude -p` whose output is taken from its last message (`codex exec -o`, or the printed reply) can lose the plan: the owner's own wiki hook asks every finished reply to end with a wiki receipt, and blocks a reply that lacks one, so the run either appends the receipt to its answer or writes one more message that replaces it. On 21 December 2026 a Codex run's output file was overwritten by the receipt, and the cabinet's test plan of that day came back with the receipt appended. Ask the run to write the plan to the named file, read the file, delete a trailing "Wiki disposition:" line and the no-write sentence before it, and check the file holds the journeys before going on. Super-outer's lesson "A run's last message can be the wiki receipt" ([lessons](../../super-outer/references/lessons.md)) holds the detail.

## What the plan holds

A first paragraph with the test target (the named staging), the accounts and data states it needs (for example a fresh account, one with fifty saved items, one with a locked item), and whether the weights are estimates. Then one section per journey:

```markdown
### J01 · <what the person does, in a few words> · <who: human, agent, or agent with a human handoff> · <share of use>%

**Who and steps.** The kind of person, their device, and the steps in the order a real person takes them, with the exact controls named as the product names them.

**PASS.** What must appear, word for word where the product's text matters, and what must be true afterwards (the item saved, the link opening signed out).

**FAIL.** The specific outcomes that count as failure: the wrong item, a second copy, private data shown to someone else.
```

The shares of use are planning estimates and add up to at least 90 per cent. Every journey names the account or data state it needs, so the seed script can make it.

## How the cabinet uses it

- **Coverage.** `cabinet.md` gives each person a `Covers` column listing the journeys they take. Every journey has at least one person; a journey with more than a tenth of use has two people of different kinds.
- **Accounts.** The seed script (`.engineering/super-outer/cabinet/seed/`) makes every account and data state the plan names, with made-up data only, and prints what it made. `cabinet.md` records which account each person uses and when its session expires; the script is run again when sessions expire.
- **The report.** Each defect names the journey it broke. A journey nobody reached is listed as not tested, with the reason, never as passed.
- **Follow-up runs.** A follow-up run re-uses the plan. The plan is written again only when the product gains a journey or a user group, or the owner asks.
