# Calibrating each judge, then switching it on

## Contents

- What calibration proves
- The route: a rule that scores only the judge set's experiment runs
- Running the stored outputs as an experiment
- Checking the rule before switching it on
- Reading the verdicts and the agreement
- The bar
- Switching on
- What is not yet proven about this route
- The fallback when the route does not work
- Sources

## What calibration proves

A judge is a classifier. Before it scores real traffic, it must agree with the
owner's labels on cases it has never seen. Calibration runs each judge on its
held-back labelled set (`<feature>.judge-heldback`) and never on live traffic,
then compares its verdicts with the owner's labels for each failure type.

## The route: a rule that scores only the judge set's experiment runs

Langfuse evaluation rules (`POST /api/public/v2/evaluation-rules`, CLI
`evaluation-rules create`) decide which incoming observations a judge scores.
There is no separate target field. Experiment scope is set with two filters,
both of which must hold:

```json
[
  {"type": "boolean", "column": "isExperimentItemRootSpan", "operator": "=", "value": true},
  {"type": "stringOptions", "column": "datasetId", "operator": "any of", "value": ["<id of the judge-heldback dataset>"]}
]
```

`datasetId` takes the dataset's id from `datasets list`, never its name. An
`experimentId` filter (`stringOptions`) can narrow it to one run. Create the
rule with `--enabled=false`, `--sampling 1`, and one evaluator assignment for
the judge. Name it `<feature>.<eval>.calibration`.

Live rules carry an `environment` filter for production, and the calibration
run uses its own environment (`langfuse.environment` set to `eval-calibration`),
so neither kind of rule can score the other's traffic.

## Running the stored outputs as an experiment

The judge must score the product's real replies, not new ones, so the stored
outputs are sent back to Langfuse as an experiment run without calling the app.
Langfuse groups OpenTelemetry spans into an experiment when they carry these
attributes:

- On the run: `langfuse.experiment.id`, `langfuse.experiment.name`,
  `langfuse.experiment.dataset.id` (the judge-heldback dataset), and
  `langfuse.environment` set to `eval-calibration`.
- On each item's root span: `langfuse.experiment.item.id` (the dataset item's
  id), `langfuse.experiment.item.root_observation_id` (the root span's own span
  id), `langfuse.observation.input`, `langfuse.observation.output` (the stored
  reply), and `langfuse.experiment.item.expected_output` when a reference answer
  exists.

Send the spans with `node scripts/langfuse-run.mjs --profile <name>
--expect-project <id> -- otel export-traces --body-file <spans.json>`. The run
name is `<feature>.<eval>.calibration-<date>`.

## Checking the rule before switching it on

1. Read the rule back with `evaluation-rules get --evaluation-rule-id <id>`.
2. Switch it on only if its stored `filter` contains both conditions above,
   word for word. An empty filter matches every incoming observation, which
   would score live traffic.
3. Switch it on (`evaluation-rules update --enabled=true`), send the spans, wait
   for scores to appear on the run's items, then switch it off again.

## Reading the verdicts and the agreement

Read the scores on the run's items with `experiment-items list --experiment-id
<id> --from-start-time <run start> --fields core,scores` and write one verdict line per item and failure
type: `{"id": "...", "failure_type": "...", "verdict": "pass" | "fail" | "unknown"}`.
A score whose value is anything else, or a missing score, stays as it is; the
script counts it as unreadable. Then run:

```text
node scripts/judge-agreement.mjs --labels <held-back labels> --verdicts <verdicts> \
  --tuning <tuning labels>
```

It prints, for each failure type, how many real failures the judge caught and
how many real successes it passed, each with a likely range, and the counts of
"not enough information" and unreadable replies, which it keeps apart from both
rates. It stops when a user or conversation sits in both the tuning and the
held-back labels.

## The bar

The owner can change any of these; record the values used.

| Measure | Default |
|---|---|
| Labelled examples per failure type | at least 100 |
| Labelled failures, and labelled successes | at least 20 each |
| Real failures caught | at least 80% |
| Real successes passed | at least 90% |
| "Not enough information" and unreadable replies together | at most 10% |

Below the bar the script prints "not yet calibrated" and what is still needed,
for example more labelled failures. A judge with too few failures stays off
however high its rates look.

## Switching on

A judge that meets the bar for every failure type it covers switches itself on:
update its live rule to `--enabled=true` at the sampling rate announced in the
setup step, and tell the owner it did, with its numbers. Record in the plan file
the judge's evaluator id, its version, its model, its field mapping, the dataset
and run used, and the numbers. The calibration belongs to that version, model and
mapping. A change to any of them switches the live rule off and marks the judge
for recalibration. A judge below the bar stays off, marked "not yet calibrated"
with what it still needs.

## What is not yet proven about this route

These come from Langfuse's API reference and documentation as read on
8 December 2026 and have not been run against a live project:

- That a rule with these filters fires on experiment spans sent through
  `otel export-traces`. The reference describes rules as applying to
  "live-ingested observations"; experiment spans arrive the same way.
- That changing a judge changes what its live rule runs straight away. The
  reference says a rule "always uses the latest version" of its evaluator.

Before relying on the route in a project, run it once on two or three items and
confirm that scores appear on the experiment items and nowhere else.

## The fallback when the route does not work

If the rule does not score the experiment run, calibration can run locally: a
runner sends each held-back item to the judge model with the same prompt and
writes the verdicts file. That needs a model key on the owner's machine, which
is the owner's decision, so stop and ask before building or running it. Until
then, mark every judge "not yet calibrated" and keep its rule off.

## Sources

- Langfuse OpenAPI, `EvaluationRuleFilter` and `POST /api/public/v2/evaluation-rules`:
  https://langfuse.com/openapi.yml
- Langfuse CLI 1.4.0, API snapshot 4.83.0: `npx -y @langfuse/cli@1 api evaluation-rules create --help`
- Ingest experiment spans with OpenTelemetry:
  https://langfuse.com/integrations/native/opentelemetry/experiments
- LLM-as-a-Judge: https://langfuse.com/docs/evaluation/evaluation-methods/llm-as-a-judge
