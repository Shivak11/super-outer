# Internal register

A short register for text that only agents and the coordinator read. It saves
tokens on agent work. Everything the owner reads stays in OUTER English. These
rules are copied here from the caveman "full" level, so Super-outer does not
depend on a separately installed skill.

## When it applies

Use it only when agents run, which means `FOCUSED` work and above. Reading
these rules costs a fixed amount, which `QUICK` work does not recover. The
`break-the-service` and `test-with-a-user-cabinet` skills always run agents,
so they always use it, and link to this one copy.

It applies to:

- briefs sent to agents;
- agent reports and specialist results;
- scout output;
- sweep receipt notes, suggestion records and ledger notes;
- the breaker's working notes and the cabinet persons' notes.

It never applies to:

- anything shown to the owner, including questions, warnings, reports and the
  plan they approve;
- the finished work itself, such as the breaker's ledger and the cabinet's
  report;
- commit messages, pull requests, CHANGELOG entries and raw records;
- security warnings and confirmations before an irreversible action, which
  keep full sentences.

## Rules

1. Drop articles, filler, pleasantries and hedging words.
2. Fragments are fine. One fact per line.
3. Keep every number, path, error message, command, identifier, code
   block, quotation, URL and on-screen text exactly as written. Never shorten
   or paraphrase them.
4. Keep negation and conditions explicit: write `not`, `only if`, `unless`.
5. Use the arrow `->` for a cause or a next step, and `=` for a definition.
6. State uncertainty once, as `unverified:` or `assumed:`, never through soft
   wording.
7. Name each file with its path and line where known.
8. Write a full sentence when shortening would make a line ambiguous.

Example, for an agent report:

```text
done: skills/super-outer/references/lessons.md created, 2 lessons.
check: python docs/architecture/check_docs.py -> PASS.
unverified: Codex copy not loaded in host.
```

## Translation

The coordinator translates every internal result into plain English before
the owner sees it, following "Act as the owner's translation layer" in
[SKILL.md](../SKILL.md#act-as-the-owners-translation-layer). An
internal-register line is never pasted into a reply to the owner.
