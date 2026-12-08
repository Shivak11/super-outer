# Setting up the evals in Langfuse

## Contents

- Before anything is created
- The setup announcement
- How every object is created
- Datasets
- Score definitions, judges, rules and review queues
- Code checks
- Cost and speed
- What users do next
- Coming back later
- Changing a judge, retiring an eval, and what cannot be deleted

## Before anything is created

1. Run `node scripts/check-langfuse-cli.mjs`. It reads the Langfuse CLI's own
   command list without keys. When a needed command is missing it says so and
   nothing is created; tell the owner in its words.
2. Run every Langfuse command in this file through
   `node scripts/langfuse-run.mjs --profile <name> --expect-project <id> -- <resource> <action> ...`.
   It loads only the keys of the profile the plan file records, ignores any
   Langfuse keys in the shell, checks that the keys open the recorded project,
   prints the project name before any command that changes something, and
   stops if the project differs. Never run the CLI with keys any other way.

## The setup announcement

Before creating anything, tell the owner in one block, and wait for their
go-ahead:

- Which judges will switch on once calibrated, and the share of traffic each
  will score.
- The estimated monthly cost of each: traces per day, times the announced share
  of traffic, times tokens per judgement, times the judge model's price. Take
  traces per day from a separate count, because the sample is capped and does
  not show real volume. Count the last seven days with
  `node scripts/count-traces.mjs --profile <name> --expect-project <id> --environment <the environment the live rules will score>`,
  which asks Langfuse's Metrics API v2 for the number of root observations in
  those seven days and prints the daily average. This is the same set the
  live rule's root filter selects, so the count and the bill match. A trace
  whose code marks several app roots counts more than once, so the figure can
  be a little high.
  Take the price from the model's public price list. Say in the block that
  traces per day comes from this seven-day count.
- Where user text goes: the Langfuse project it came from; the model behind the
  coding assistant, which read the masked sample in step 3 and may run on
  another company's servers; and, once a judge is on, the judge model.
- What is needed first: a model connection in Langfuse (Settings, then LLM
  Connections) and a budget limit with the model provider.

The announced rate is the only rate a judge may switch on at. A higher rate
needs a new announcement.

## How every object is created

Create one object at a time, and write its Langfuse id into the plan file as
soon as the reply arrives. Names are not unique in Langfuse, so the id is what
prevents duplicates. If a reply is lost, search for the object by name and
prefix before creating it again, and adopt it if it exists. Nothing is switched
on during setup, so a half-finished setup costs nothing. Every name starts with
the feature's name, such as `voice-notes.transcript-matches-audio`.

## Datasets

Four kinds, kept separate, each created with `datasets create` and filled with
`dataset-items create`:

1. `<feature>.normal`: a sample that represents normal traffic.
2. `<feature>.regression`: past failures to protect.
3. `<feature>.hard`: hard and adversarial cases, including each obligation's
   attack and its look-alike legitimate request.
4. `<feature>.judge-set`: the owner's labels, split with
   `node scripts/split-sets.mjs` by user or conversation into
   `<feature>.judge-tuning`, used to write the judge's prompt, and
   `<feature>.judge-heldback`, used only to test it. One user's or one
   conversation's traces go into only one set.

Mark made-up cases in item metadata (`"made_up": true`). Link real items to
their source with `"sourceTraceId"` in the `--body-json` body, because
`dataset-items create` takes its fields only as a JSON body.

## Score definitions, judges, rules and review queues

- **Score definitions** (`score-configs create`): one per eval, categorical
  with the values pass, fail and unknown for judges, boolean for code checks.
- **Judges** (`evaluators create`, with `"type": "llm_as_judge"` in the
  `--body-json` body): the prompt from the
  grader choice, a categorical output with the values pass, fail and unknown,
  and a field mapping that sends only the fields the judge needs. Record the
  evaluator id and version.
- **Rules** (`evaluation-rules create`): always `--enabled=false`. Live rules
  carry two filters. The first is the production environment, for example
  `{"type":"stringOptions","column":"environment","operator":"any of","value":["production"]}`,
  so they never score calibration runs. The second is
  `{"type":"boolean","column":"isRootObservation","operator":"=","value":true}`,
  so the judge scores the top of each trace once. A rule without it scores
  every step inside every trace, and the bill can be many times the
  announced cost. Add the sampling rate from the announcement. The calibration rule is set up as the calibration step
  describes.
- **Review queues** (`annotation-queues create`): one per feature, with the
  score definitions a person marks. Failing traces from live checks go there.

## Code checks

- **Before each release**: write regression code checks into the repository's
  own tests, so CI runs them. They must pass on the fixtures before step 7 is done.
- **On live traffic**: write the checks into a file in the product's repository
  that exports `checks`, and run
  `node scripts/score-traces.mjs --profile <name> --expect-project <id> --checks <file>`
  on request or on a schedule the owner sets. Each score's id is made from the
  check and the trace, so a second run updates the same score. Langfuse also
  offers code evaluators that run inside Langfuse (`evaluators create` with
  `"type": "code"` in the `--body-json` body);
  use them only when the owner prefers that, and record the choice.

## Cost and speed

Read from the traces: cost per successful task, tokens, tool calls, retries,
timeouts, and how long users wait (the median and the slowest one in twenty).
Count judge spend separately from the product's own spend.

## What users do next

List the signals of what users do next: they come back, retry, edit an answer,
ask for a person, or go quiet. Add any that are missing as a code change shown to
the owner first.

## Coming back later

Read the plan file, then look up each recorded object by its id before creating
anything. A later run for one feature adds that feature without touching the
others. On each return: turn new real failures into regression cases; add a
fresh random sample for the owner to label beside the flagged traces, which
keeps a held-back view nobody tuned against; and recheck each judge whose
prompt, model or the product's own prompt has changed. Each eval records its
owner, its review date and what would retire it.

## Changing a judge, retiring an eval, and what cannot be deleted

- A Langfuse rule always runs the latest version of its judge. Before changing a
  judge's prompt, model or field mapping, switch its rule off
  (`evaluation-rules update --enabled=false`), make the change, and mark the
  judge "not yet calibrated" until it passes calibration again.
- Retiring an eval switches its rule off and keeps its labels and datasets,
  because the labels took the owner's time.
- The API can delete judges and rules but not whole datasets or review queues.
  List anything the owner would have to remove by hand in Langfuse.
