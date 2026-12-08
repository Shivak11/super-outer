# Researching how others evaluate this kind of product

The goal is to learn how leading teams evaluate products like this one, and to
cite them, without sending anything private out of the machine.

## What a query may contain

- The kind of product and the kind of failure: "how do voice journaling apps
  evaluate transcription quality", "evaluating tool selection in customer
  support agents", "LLM judge for faithfulness to a source document".
- Never the product's name, the company's name, code, prompts, trace text, user
  words, numbers from the sample, or anything from the plan file.

## Where to look

Use a research tool when one is installed (Parallel, Exa or similar), and the
host's own web search otherwise. Prefer, in order: the engineering blogs and
docs of teams that run this kind of product; conference talks with transcripts;
the guides of eval platforms; papers that publish their method. A vendor's
headline benchmark is weak evidence for the owner's product.

## Three to six queries per feature

1. How do teams evaluate <kind of feature>?
2. What failures are common in <kind of feature>?
3. How do teams grade <the costliest failure type found in step 3>?
4. For each obligation that applies, how do teams test for it (for example
   "testing an agent for prompt injection through user content")?

## What to record

For each recommendation taken from outside: the source title, the URL, the date
read, and the one sentence that supports it. Put these in the plan file next to
the eval they shaped. A recommendation with no source stays out of the plan.

Done when each recommendation that came from outside names its source.
